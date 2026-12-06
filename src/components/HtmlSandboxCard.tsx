import React, { useEffect, useMemo, useRef, useState } from 'react';
import { globalHtmlSandboxPool } from '../canvas-runtime/HtmlSandboxPool';
import {
  buildHtmlSandboxSrcdoc,
  HTML_SANDBOX_ATTRIBUTE,
  parseSandboxInboundMessage,
} from '../canvas-runtime/HtmlSandboxProtocol';
import type { ActionExecutionOutcome, ActionSpec } from '../generated/protocol';
import type { ActionAdoptSignal } from '../hooks/useCardAiActions';
import { useDeveloperMode } from '../theme/developerMode';
import { getThemeCssVariables, type DesignTokens } from '../theme/tokens';
import { UI_COPY } from '../theme/uiCopy';

interface HtmlSandboxCardProps {
  widgetId: string;
  title: string;
  html: string;
  width: number;
  height: number;
  state: Record<string, unknown>;
  tokens: DesignTokens;
  actions: ActionSpec[];
  windowHidden: boolean;
  lowPower: boolean;
  lastActionOutcome: ActionExecutionOutcome | null;
  lastAdoptedAiAction?: ActionAdoptSignal | null;
  developerMode?: boolean;
  onStateUpdate: (widgetId: string, state: Record<string, unknown>, merge: boolean) => void;
  onTriggerActionById: (
    widgetId: string,
    actionId: string,
    payload?: Record<string, unknown>,
  ) => { ok: boolean; error?: string };
}

function safeJsonKey(value: unknown): string {
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '';
  }
}

export const HtmlSandboxCard: React.FC<HtmlSandboxCardProps> = ({
  widgetId,
  title,
  html,
  width,
  height,
  state,
  tokens,
  actions,
  windowHidden,
  lowPower,
  lastActionOutcome,
  lastAdoptedAiAction = null,
  developerMode,
  onStateUpdate,
  onTriggerActionById,
}) => {
  const isDevMode = useDeveloperMode(developerMode);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;
  const tokensRef = useRef(tokens);
  tokensRef.current = tokens;
  const sizeRef = useRef({ width, height });
  sizeRef.current = { width, height };
  const hiddenRef = useRef(windowHidden);
  hiddenRef.current = windowHidden;
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const onStateUpdateRef = useRef(onStateUpdate);
  onStateUpdateRef.current = onStateUpdate;
  const onTriggerActionByIdRef = useRef(onTriggerActionById);
  onTriggerActionByIdRef.current = onTriggerActionById;

  const readyRef = useRef(false);
  const lastSandboxStateJsonRef = useRef('');
  const lastActionSeqRef = useRef(0);
  const lastAdoptSeqRef = useRef(0);

  const [frozen, setFrozen] = useState(false);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);

  const postToSandbox = (payload: Record<string, unknown>) => {
    try {
      iframeRef.current?.contentWindow?.postMessage(payload, '*');
    } catch {
      // Ignore detached frame posts
    }
  };

  const syncInitSnapshot = () => {
    readyRef.current = true;
    const snapshot = stateRef.current;
    lastSandboxStateJsonRef.current = safeJsonKey(snapshot);
    postToSandbox({
      type: 'ph:init',
      widgetId,
      state: snapshot,
      tokens: tokensRef.current,
      cssVars: getThemeCssVariables(tokensRef.current),
      size: sizeRef.current,
      hidden: hiddenRef.current,
    });
  };

  useEffect(() => {
    if (frozen) return;
    readyRef.current = false;
    setRuntimeError(null);

    globalHtmlSandboxPool.register(
      widgetId,
      {
        requestFreeze: () => {
          postToSandbox({
            type: 'ph:visibility',
            hidden: true,
            visibility: 'hidden',
            lowPower: true,
          });
        },
        terminate: () => {
          readyRef.current = false;
        },
      },
      () => {
        setFrozen(true);
      },
    );

    return () => {
      globalHtmlSandboxPool.release(widgetId);
      readyRef.current = false;
    };
  }, [widgetId, html, frozen]);

  useEffect(() => {
    if (frozen) return;

    const handleWindowMessage = (ev: MessageEvent<unknown>) => {
      const win = iframeRef.current?.contentWindow;
      if (!win || ev.source !== win) return;

      const msg = parseSandboxInboundMessage(ev.data);
      if (!msg) return;

      if (msg.type === 'ph:ready') {
        globalHtmlSandboxPool.touch(widgetId);
        syncInitSnapshot();
        return;
      }

      if (msg.type === 'ph:runtime-error') {
        setRuntimeError(msg.error);
        return;
      }

      if (msg.type === 'ph:state-update') {
        globalHtmlSandboxPool.touch(widgetId);
        const nextSnapshot = msg.merge ? { ...stateRef.current, ...msg.state } : msg.state;
        lastSandboxStateJsonRef.current = safeJsonKey(nextSnapshot);
        onStateUpdateRef.current(widgetId, msg.state, msg.merge);
        return;
      }

      if (msg.type === 'ph:action') {
        globalHtmlSandboxPool.touch(widgetId);
        const declared = actionsRef.current.some((a) => a.id === msg.actionId);
        if (!declared) {
          postToSandbox({
            type: 'ph:action-result',
            actionId: msg.actionId,
            ok: false,
            error: `action '${msg.actionId}' is not declared in manifest.actions`,
          });
          return;
        }
        const dispatchRes = onTriggerActionByIdRef.current(widgetId, msg.actionId, msg.payload);
        if (!dispatchRes.ok) {
          postToSandbox({
            type: 'ph:action-result',
            actionId: msg.actionId,
            ok: false,
            error: dispatchRes.error ?? 'failed to trigger action',
          });
        }
      }
    };

    window.addEventListener('message', handleWindowMessage);
    return () => {
      window.removeEventListener('message', handleWindowMessage);
    };
  }, [widgetId, frozen]);

  useEffect(() => {
    if (frozen || !readyRef.current) return;
    postToSandbox({
      type: 'ph:tokens',
      tokens,
      cssVars: getThemeCssVariables(tokens),
    });
  }, [tokens, frozen]);

  useEffect(() => {
    if (frozen || !readyRef.current) return;
    postToSandbox({
      type: 'ph:visibility',
      hidden: windowHidden,
      visibility: windowHidden ? 'hidden' : 'visible',
      lowPower,
    });
  }, [windowHidden, lowPower, frozen]);

  useEffect(() => {
    if (frozen || !readyRef.current) return;
    postToSandbox({
      type: 'ph:resize',
      width,
      height,
    });
  }, [width, height, frozen]);

  useEffect(() => {
    if (frozen || !readyRef.current) return;
    const nextKey = safeJsonKey(state);
    if (nextKey === lastSandboxStateJsonRef.current) return;
    lastSandboxStateJsonRef.current = nextKey;
    globalHtmlSandboxPool.touch(widgetId);
    postToSandbox({
      type: 'ph:state',
      state,
    });
  }, [state, widgetId, frozen]);

  useEffect(() => {
    if (
      frozen ||
      !readyRef.current ||
      !lastActionOutcome ||
      lastActionOutcome.widgetId !== widgetId ||
      lastActionOutcome.seq === lastActionSeqRef.current
    ) {
      return;
    }
    lastActionSeqRef.current = lastActionOutcome.seq;
    postToSandbox({
      type: 'ph:action-result',
      actionId: lastActionOutcome.actionId,
      ok: lastActionOutcome.ok,
      status: lastActionOutcome.status,
      response: lastActionOutcome.response,
      error: lastActionOutcome.error,
    });
  }, [lastActionOutcome, widgetId, frozen]);

  useEffect(() => {
    if (
      frozen ||
      !readyRef.current ||
      !lastAdoptedAiAction ||
      lastAdoptedAiAction.widgetId !== widgetId ||
      lastAdoptedAiAction.seq === lastAdoptSeqRef.current
    ) {
      return;
    }
    lastAdoptSeqRef.current = lastAdoptedAiAction.seq;
    postToSandbox({
      type: 'ph:action-adopt',
      actionId: lastAdoptedAiAction.actionId,
      cwd: lastAdoptedAiAction.cwd,
      text: lastAdoptedAiAction.text,
      structured: lastAdoptedAiAction.structured,
      resultTopic: lastAdoptedAiAction.resultTopic ?? null,
      resultTarget: lastAdoptedAiAction.resultTarget ?? null,
    });
  }, [lastAdoptedAiAction, widgetId, frozen]);

  const srcdoc = useMemo(() => {
    if (frozen) return '';
    return buildHtmlSandboxSrcdoc(html, {
      widgetId,
      state: stateRef.current,
      tokens: tokensRef.current,
      size: sizeRef.current,
      hidden: hiddenRef.current,
      actions: actionsRef.current,
    });
  }, [widgetId, html, frozen]);

  const statusLabel = frozen
    ? 'FROZEN · 0 FPS'
    : windowHidden
      ? 'HIDDEN · 0 FPS'
      : 'SANDBOX · 0 FPS';

  return (
    <div
      className="html-sandbox-wrap"
      data-sandbox-frozen={frozen ? 'true' : 'false'}
      data-sandbox-hidden={windowHidden ? 'true' : 'false'}
      onPointerDown={() => globalHtmlSandboxPool.touch(widgetId)}
    >
      {frozen ? (
        <button
          type="button"
          className="html-sandbox-frozen-card"
          onClick={() => setFrozen(false)}
        >
          <span className="html-sandbox-frozen-title">{title}</span>
          <span className="html-sandbox-frozen-hint">
            {isDevMode
              ? 'HTML 沙箱已休眠（超出活跃上限）· 点击唤醒'
              : UI_COPY.cards.sandboxFrozenHint}
          </span>
        </button>
      ) : (
        <iframe
          ref={iframeRef}
          className="html-sandbox-iframe"
          title={title}
          sandbox={HTML_SANDBOX_ATTRIBUTE}
          referrerPolicy="no-referrer"
          srcDoc={srcdoc}
          onLoad={syncInitSnapshot}
          style={{ width, height }}
        />
      )}
      {runtimeError && (
        <div
          className="html-sandbox-error-pill"
          title={isDevMode ? runtimeError : UI_COPY.cards.sandboxRenderFallbackError}
        >
          ⚠ {isDevMode ? runtimeError : UI_COPY.cards.sandboxRenderFallbackError}
        </div>
      )}
      {isDevMode && (frozen || windowHidden) && (
        <span className="canvas-fps-pill">{statusLabel}</span>
      )}
    </div>
  );
};
