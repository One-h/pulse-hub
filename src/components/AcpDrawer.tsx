import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  appendDrawerFriendlyError,
  appendDrawerNotice,
  appendDrawerUserPrompt,
  createInitialAcpDrawerTimelineState,
  groupDrawerDisplayBlocks,
  reduceAcpDrawerEvent,
  stabilizeDrawerDisplayBlocks,
  type AcpDrawerDisplayBlock,
  type AcpDrawerTimelineState,
} from '../canvas-runtime/acpDrawerTimeline';
import type { AcpStreamEventPayload } from '../canvas-runtime/acpSessionTimeline';
import {
  ACP_STICKY_BOTTOM_THRESHOLD_PX,
  isNearTimelineBottom,
} from '../canvas-runtime/acpTimelineWindow';
import type {
  AcpPermissionDecision,
  AcpPermissionMode,
  AcpSessionCardRecord,
  DefaultAcpPermissionMode,
  RuntimeInfo,
} from '../generated/protocol';
import { getDictionary, useI18n } from '../i18n';
import {
  buildTargetedAgentPrompt,
  resolveActiveAgentSpec,
  type AgentPreference,
  type DetectedAcpAgent,
  type TargetWidgetContext,
} from '../theme/agentConfig';
import { defaultToAcpPermissionMode } from '../theme/desktopConfig';
import { useDeveloperMode } from '../theme/developerMode';
import { formatErrorFeedback } from '../theme/errorFeedback';
import { AcpPermissionModeSegmented } from './AcpPermissionModeSegmented';
import { AcpTimelineBlock } from './AcpTimelineBlock';
import { InfoTip } from './ui/InfoTip';
import '../styles/acp-session-card.css';
import '../styles/acp-drawer-timeline.css';

interface AcpStatusDto {
  connected: boolean;
  command: string | null;
  sessionId: string | null;
  mcpUrl: string;
  permissionMode?: AcpPermissionMode;
}

const DRAWER_SESSION_ID = 'acp-drawer';
const PREVIEW_ACP_EVENT_NAME = 'pulse-hub:preview-acp-event';
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

interface AcpDrawerProps {
  open: boolean;
  runtime: RuntimeInfo | null;
  agents: DetectedAcpAgent[];
  agentPref: AgentPreference;
  defaultPermissionMode?: DefaultAcpPermissionMode;
  sessionResetSeq?: number;
  targetWidget: TargetWidgetContext | null;
  activeCanvasId?: string;
  activeCanvasName?: string;
  acpSessions?: readonly AcpSessionCardRecord[];
  onClearTarget: () => void;
  onChangeAgentPref: (pref: AgentPreference) => void;
  onOpenSettings: () => void;
  onClose: () => void;
}

export const AcpDrawer: React.FC<AcpDrawerProps> = ({
  open,
  runtime,
  agents,
  agentPref,
  defaultPermissionMode = 'ask',
  sessionResetSeq = 0,
  targetWidget,
  activeCanvasId = 'default',
  activeCanvasName,
  acpSessions = [],
  onClearTarget,
  onChangeAgentPref,
  onOpenSettings,
  onClose,
}) => {
  const { resolvedLocale, t } = useI18n();
  const acp = t.acpDrawer;
  const sessionLabels = t.acpSession;
  const isDevMode = useDeveloperMode();
  const globalDefaultPerm = defaultToAcpPermissionMode(defaultPermissionMode);
  const [connState, setConnState] = useState<'idle' | 'connecting' | 'ready' | 'error'>('idle');
  const [connectedAgentId, setConnectedAgentId] = useState<string | null>(null);
  const [permissionMode, setPermissionMode] = useState<AcpPermissionMode>(() => globalDefaultPerm);
  const [permissionOverride, setPermissionOverride] = useState(false);
  const permissionModeRef = useRef(permissionMode);
  permissionModeRef.current = permissionMode;
  const permissionOverrideRef = useRef(permissionOverride);
  permissionOverrideRef.current = permissionOverride;
  const [promptText, setPromptText] = useState('');
  const [sending, setSending] = useState(false);
  const [timelineState, setTimelineState] = useState<AcpDrawerTimelineState>(() =>
    createInitialAcpDrawerTimelineState(),
  );
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [isStickyBottom, setIsStickyBottom] = useState(true);
  const [hasUnreadBelow, setHasUnreadBelow] = useState(false);

  const connectPromiseRef = useRef<Promise<boolean> | null>(null);
  const messagesScrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const prevBlocksRef = useRef<readonly AcpDrawerDisplayBlock[]>([]);
  const isStickyBottomRef = useRef(isStickyBottom);
  isStickyBottomRef.current = isStickyBottom;
  const lastScrollTopRef = useRef(0);
  const prevTailSigRef = useRef('');

  const activeSpec = resolveActiveAgentSpec(agents, agentPref);
  const installedAgents = agents.filter((a) => a.installed);

  const blocks = useMemo(() => {
    const grouped = groupDrawerDisplayBlocks(timelineState, resolvedLocale);
    const stabilized = stabilizeDrawerDisplayBlocks(prevBlocksRef.current, grouped);
    prevBlocksRef.current = stabilized;
    return stabilized;
  }, [resolvedLocale, timelineState]);

  const lastBlock = blocks[blocks.length - 1];
  const tailSignature = lastBlock
    ? `${blocks.length}:${lastBlock.id}:${
        lastBlock.kind === 'assistant' ||
        lastBlock.kind === 'thought_group' ||
        lastBlock.kind === 'notice'
          ? lastBlock.text.length
          : lastBlock.kind === 'tool_group'
            ? `${lastBlock.steps.length}:${lastBlock.summaryText}:${lastBlock.isRunning}:${lastBlock.hasFailure}`
            : lastBlock.kind === 'permission'
              ? (lastBlock.resolution ?? 'pending')
              : lastBlock.ts
      }:${timelineState.runtime.status}`
    : `0:${timelineState.runtime.status}`;

  useEffect(() => {
    if (!permissionOverride) {
      setPermissionMode(globalDefaultPerm);
    }
  }, [globalDefaultPerm, permissionOverride]);

  useEffect(() => {
    if (!sessionResetSeq) return;
    setConnState('idle');
    setConnectedAgentId(null);
    setPermissionOverride(false);
    setPermissionMode(globalDefaultPerm);
  }, [sessionResetSeq]);

  const ensureConnected = async (forceReconnect = false): Promise<boolean> => {
    if (!runtime || !activeSpec) return false;

    if (!forceReconnect && connState === 'ready' && connectedAgentId === activeSpec.id) {
      try {
        const s = await invoke<AcpStatusDto>('acp_status', { sessionId: DRAWER_SESSION_ID });
        if (s.connected) return true;
        if (!permissionOverrideRef.current) {
          setPermissionMode(globalDefaultPerm);
        }
      } catch {
        // Fall through to reconnect
      }
    }

    if (connectPromiseRef.current && !forceReconnect) {
      return connectPromiseRef.current;
    }

    const requestedOverride = permissionOverrideRef.current;
    const requestedMode = permissionModeRef.current;

    const p = (async () => {
      setConnState('connecting');
      try {
        const dto = await invoke<AcpStatusDto>('acp_connect', {
          args: {
            sessionId: DRAWER_SESSION_ID,
            command: activeSpec.command,
            args: activeSpec.args,
            permissionMode: requestedOverride ? requestedMode : undefined,
          },
        });
        setConnectedAgentId(activeSpec.id);
        setConnState('ready');
        if (
          permissionOverrideRef.current &&
          dto.permissionMode &&
          permissionModeRef.current !== dto.permissionMode
        ) {
          await invoke<boolean>('acp_set_session_permission_mode', {
            args: {
              sessionId: DRAWER_SESSION_ID,
              permissionMode: permissionModeRef.current,
            },
          }).catch(() => {});
        } else if (!permissionOverrideRef.current && dto.permissionMode) {
          setPermissionMode(dto.permissionMode);
        }
        return true;
      } catch (err) {
        setConnState('error');
        const detail = err instanceof Error ? err.message : String(err);
        const fb = formatErrorFeedback(
          acp.connectErrorSummary(activeSpec.label),
          err,
          undefined,
          resolvedLocale,
        );
        setTimelineState((prev) =>
          appendDrawerFriendlyError(prev, fb.summary, fb.suggestion, detail),
        );
        return false;
      } finally {
        connectPromiseRef.current = null;
      }
    })();

    connectPromiseRef.current = p;
    return p;
  };

  // Seamless auto-connect when opening drawer or switching active agent
  useEffect(() => {
    if (!open || !runtime || !activeSpec) return;
    const needsSwitch = connectedAgentId !== null && connectedAgentId !== activeSpec.id;
    if (connState === 'idle' || needsSwitch) {
      void ensureConnected(needsSwitch);
    }
  }, [open, runtime, activeSpec?.id]);

  useEffect(() => {
    const handleEvent = (payload: AcpStreamEventPayload | null | undefined) => {
      if (!payload) return;
      if (payload.sessionId && payload.sessionId !== DRAWER_SESSION_ID) return;
      if (payload.kind === 'sessionMetaUpdated') {
        if (payload.permissionMode) {
          setPermissionMode(payload.permissionMode);
        }
        return;
      }
      if (payload.kind === 'permissionApproved') {
        const curAcp = getDictionary().acpDrawer;
        setTimelineState((prev) =>
          appendDrawerNotice(prev, curAcp.permissionApprovedNote(payload.title)),
        );
        return;
      }
      setTimelineState((prev) => reduceAcpDrawerEvent(prev, payload));
    };

    if (!('__TAURI_INTERNALS__' in window)) {
      const onPreviewEvent = (event: Event) => {
        const detail = (
          event as CustomEvent<AcpStreamEventPayload | AcpStreamEventPayload[] | undefined>
        ).detail;
        if (!detail) return;
        const list = Array.isArray(detail) ? detail : [detail];
        for (const item of list) {
          if (item.sessionId !== DRAWER_SESSION_ID) continue;
          handleEvent(item);
        }
      };
      window.addEventListener(PREVIEW_ACP_EVENT_NAME, onPreviewEvent);
      return () => {
        window.removeEventListener(PREVIEW_ACP_EVENT_NAME, onPreviewEvent);
      };
    }

    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listen<AcpStreamEventPayload>('acp-event', (ev) => {
      if (disposed) return;
      handleEvent(ev.payload);
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useIsomorphicLayoutEffect(() => {
    const el = messagesScrollRef.current;
    if (!el) return;
    if (isStickyBottomRef.current) {
      el.scrollTop = el.scrollHeight;
      lastScrollTopRef.current = el.scrollTop;
    }
  }, [tailSignature]);

  useEffect(() => {
    if (prevTailSigRef.current === tailSignature) return;
    const hadPrevious = prevTailSigRef.current !== '';
    prevTailSigRef.current = tailSignature;
    if (hadPrevious && !isStickyBottomRef.current && blocks.length > 0) {
      setHasUnreadBelow(true);
    }
  }, [blocks.length, tailSignature]);

  useEffect(() => {
    if (open) {
      window.requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open, targetWidget?.widgetId]);

  const toggleGroup = useCallback((blockId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(blockId)) {
        next.delete(blockId);
      } else {
        next.add(blockId);
      }
      return next;
    });
  }, []);

  const handleChangePermissionMode = async (nextMode: AcpPermissionMode) => {
    setPermissionMode(nextMode);
    setPermissionOverride(true);

    if (!runtime) {
      if (nextMode !== 'ask') {
        const decision: AcpPermissionDecision =
          nextMode === 'auto_session' ? 'allow_session' : 'reject';
        setTimelineState((prev) => {
          let next = prev;
          for (const item of prev.runtime.items) {
            if (item.kind === 'permission' && !item.resolution) {
              next = reduceAcpDrawerEvent(next, {
                sessionId: DRAWER_SESSION_ID,
                kind: 'permissionResolved',
                requestId: item.requestId,
                decision,
                title: item.title,
              });
            }
          }
          return next;
        });
      }
      return;
    }

    if (connState === 'ready') {
      try {
        await invoke<boolean>('acp_set_session_permission_mode', {
          args: { sessionId: DRAWER_SESSION_ID, permissionMode: nextMode },
        });
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        const feedback = formatErrorFeedback(
          acp.sendFailedSummary,
          err,
          undefined,
          resolvedLocale,
        );
        setTimelineState((prev) =>
          appendDrawerFriendlyError(prev, feedback.summary, feedback.suggestion, detail),
        );
      }
    }
  };

  const handleRespondPermission = useCallback(
    (_sessionId: string, requestId: string, decision: AcpPermissionDecision) => {
      if (decision === 'allow_session') {
        setPermissionMode('auto_session');
        setPermissionOverride(true);
      }
      if (!runtime) {
        setTimelineState((prev) =>
          reduceAcpDrawerEvent(prev, {
            sessionId: DRAWER_SESSION_ID,
            kind: 'permissionResolved',
            requestId,
            decision,
            title: '',
          }),
        );
        return;
      }
      void invoke<void>('acp_respond_permission', {
        args: { sessionId: DRAWER_SESSION_ID, requestId, decision },
      }).catch((err) => {
        const detail = err instanceof Error ? err.message : String(err);
        const fb = formatErrorFeedback(acp.sendFailedSummary, err, undefined, resolvedLocale);
        setTimelineState((prev) =>
          appendDrawerFriendlyError(prev, fb.summary, fb.suggestion, detail),
        );
      });
    },
    [acp.sendFailedSummary, resolvedLocale, runtime],
  );

  const handleMessagesScroll = useCallback(() => {
    const el = messagesScrollRef.current;
    if (!el) return;
    const { scrollTop, scrollHeight, clientHeight } = el;
    const nearBottom = isNearTimelineBottom(
      { scrollTop, scrollHeight, clientHeight },
      ACP_STICKY_BOTTOM_THRESHOLD_PX,
    );
    const scrolledUp = scrollTop < lastScrollTopRef.current - 2;
    lastScrollTopRef.current = scrollTop;

    if (scrolledUp && !nearBottom) {
      setIsStickyBottom(false);
    } else if (nearBottom) {
      setIsStickyBottom(true);
      setHasUnreadBelow(false);
    }
  }, []);

  const scrollToBottom = useCallback(() => {
    const el = messagesScrollRef.current;
    isStickyBottomRef.current = true;
    setIsStickyBottom(true);
    setHasUnreadBelow(false);
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    lastScrollTopRef.current = el.scrollTop;
  }, []);

  if (!open) return null;

  const effectiveCanvasId = activeCanvasId.trim() || 'default';
  const resolvedCanvasName = activeCanvasName?.trim() || effectiveCanvasId;
  const activeCardSessionsCount = acpSessions.filter((s) => !s.archived).length;
  const isRunning = sending || timelineState.runtime.status === 'running';

  const suggestions = targetWidget
    ? targetWidget.renderer === 'canvas-worker'
      ? acp.targetedSuggestions.canvas
      : targetWidget.renderer === 'svg'
        ? acp.targetedSuggestions.svg
        : targetWidget.renderer === 'html-sandbox'
          ? acp.targetedSuggestions.html
          : acp.targetedSuggestions.schema
    : [...acp.generalSuggestions, acp.crossSessionSuggestion];

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = promptText.trim();
    if (!trimmed || sending) return;

    const displayPrompt = targetWidget ? `[@${targetWidget.name}] ${trimmed}` : trimmed;
    const wirePrompt = buildTargetedAgentPrompt(trimmed, targetWidget, {
      activeCanvasId: effectiveCanvasId,
      canvasId: effectiveCanvasId,
      activeCanvasName: resolvedCanvasName,
      sessionId: DRAWER_SESSION_ID,
    });

    scrollToBottom();
    setTimelineState((prev) =>
      appendDrawerUserPrompt(prev, displayPrompt, Date.now(), { keepStatus: !runtime }),
    );
    setPromptText('');

    if (!runtime) {
      setTimelineState((prev) => appendDrawerNotice(prev, acp.desktopOnlyNotice));
      return;
    }

    setSending(true);
    try {
      const ok = await ensureConnected(false);
      if (!ok) return;
      await invoke<unknown>('acp_prompt', {
        sessionId: DRAWER_SESSION_ID,
        text: wirePrompt,
        displayText: trimmed,
      });
    } catch (err) {
      setConnState('idle');
      const detail = err instanceof Error ? err.message : String(err);
      const feedback = formatErrorFeedback(
        acp.sendFailedSummary,
        err,
        undefined,
        resolvedLocale,
      );
      setTimelineState((prev) =>
        appendDrawerFriendlyError(prev, feedback.summary, feedback.suggestion, detail),
      );
    } finally {
      setSending(false);
    }
  };

  return (
    <aside
      className="acp-drawer"
      data-active-canvas-id={effectiveCanvasId}
      data-session-id={DRAWER_SESSION_ID}
      data-permission-mode={permissionMode}
    >
      <div className="drawer-header">
        <div className="acp-header-left">
          <span
            className={`status-dot ${
              connState === 'ready'
                ? 'online'
                : connState === 'connecting'
                  ? 'connecting'
                  : 'offline'
            }`}
          />
          {installedAgents.length > 0 ? (
            <select
              className="agent-select"
              value={activeSpec?.id ?? ''}
              onChange={(e) => onChangeAgentPref({ ...agentPref, selectedId: e.target.value })}
              disabled={sending}
            >
              {installedAgents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </select>
          ) : (
            <strong>Agent</strong>
          )}
          {connState === 'connecting' && <span className="acp-state-tag">{acp.connectingTag}</span>}
        </div>
        <div className="acp-header-right">
          <button
            type="button"
            className="icon-btn"
            title={acp.agentSettingsTitle}
            onClick={onOpenSettings}
          >
            ⚙
          </button>
          <button type="button" className="icon-btn" onClick={onClose}>
            ✕
          </button>
        </div>
      </div>

      <div className="acp-drawer-perm-bar" data-testid="drawer-acp-perm-bar">
        <span className="acp-drawer-perm-label">{acp.permissionModeLabel}</span>
        <AcpPermissionModeSegmented
          value={permissionMode}
          labelMode="short"
          groupTestId="drawer-acp-perm-segmented"
          testIdPrefix="drawer-acp-perm-mode"
          onChange={(mode) => void handleChangePermissionMode(mode)}
        />
      </div>

      <div className="acp-context-strip" data-testid="acp-drawer-context-strip">
        <div className="acp-context-primary">
          <span className="acp-context-pill">
            {acp.contextCanvasLabel}: <strong>{resolvedCanvasName}</strong>
          </span>
          <span className="acp-context-count">
            {acp.contextSessionsCount(activeCardSessionsCount)}
          </span>
          <InfoTip
            text={isDevMode ? acp.contextDevTip : acp.contextSimpleTip}
            label={acp.contextCanvasLabel}
            align="right"
          />
        </div>
        {isDevMode && (
          <div className="acp-context-dev" data-testid="acp-drawer-dev-coords">
            <code>activeCanvasId: {effectiveCanvasId}</code>
            <span>·</span>
            <code>sessionId: {DRAWER_SESSION_ID}</code>
            <span>·</span>
            <code>acp.list / acp.read</code>
          </div>
        )}
      </div>

      {targetWidget && (
        <div className="acp-target-banner" data-testid="acp-target-banner">
          <div className="acp-target-meta">
            <span className="acp-target-badge">{acp.targetedBadge}</span>
            <strong className="acp-target-name">{targetWidget.name}</strong>
            {isDevMode && <span className="widget-kind-tag">{targetWidget.renderer}</span>}
          </div>
          <div className="acp-target-row">
            {isDevMode && <code className="acp-target-id">{targetWidget.widgetId}</code>}
            <button
              type="button"
              className="icon-btn"
              title={acp.clearTargetTitle}
              aria-label={acp.clearTargetAria}
              onClick={onClearTarget}
            >
              ×
            </button>
          </div>
        </div>
      )}

      <div className="acp-messages-viewport">
        <div
          ref={messagesScrollRef}
          className="acp-messages"
          data-testid="acp-drawer-messages"
          onScroll={handleMessagesScroll}
        >
          {blocks.length === 0 ? (
            <div className="acp-empty-state">
              <div className="acp-empty-title">
                {targetWidget
                  ? acp.editingTargetHeading(targetWidget.name)
                  : acp.defaultHeading}
              </div>
              <div className="acp-empty-hint">
                {targetWidget ? acp.editingTargetSubheading : acp.defaultSubheading}
              </div>
              <div className="acp-suggestions">
                {suggestions.map((s) => (
                  <button
                    key={s}
                    type="button"
                    className="chip-btn"
                    onClick={() => {
                      setPromptText(s);
                      inputRef.current?.focus();
                    }}
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            blocks.map((block, idx) =>
              block.kind === 'notice' ? (
                <div key={block.id} className="acp-msg acp-msg-system">
                  <pre>{block.text}</pre>
                </div>
              ) : (
                <AcpTimelineBlock
                  key={block.id}
                  block={block}
                  sessionId={DRAWER_SESSION_ID}
                  mode="focus"
                  expanded={expandedIds.has(block.id)}
                  isActiveStreaming={isRunning && idx === blocks.length - 1}
                  labels={sessionLabels}
                  locale={resolvedLocale}
                  onToggleGroup={toggleGroup}
                  onRespondPermission={handleRespondPermission}
                />
              ),
            )
          )}
        </div>

        {!isStickyBottom && blocks.length > 0 && (
          <button
            type="button"
            className={`acp-scroll-bottom-btn ${hasUnreadBelow ? 'has-unread' : ''}`}
            data-testid="acp-drawer-scroll-bottom-btn"
            title={sessionLabels.scrollToBottomTitle}
            onClick={scrollToBottom}
          >
            {sessionLabels.scrollToBottomBtn}
          </button>
        )}
      </div>

      <form className="acp-input-form" onSubmit={(e) => void handleSend(e)}>
        <input
          ref={inputRef}
          value={promptText}
          onChange={(e) => setPromptText(e.target.value)}
          placeholder={
            sending
              ? acp.processingPlaceholder
              : targetWidget
                ? acp.targetPlaceholder(targetWidget.name)
                : acp.defaultPlaceholder
          }
          disabled={sending}
        />
        <button type="submit" className="primary-btn" disabled={sending || !promptText.trim()}>
          {sending ? '…' : acp.sendBtn}
        </button>
      </form>
    </aside>
  );
};
