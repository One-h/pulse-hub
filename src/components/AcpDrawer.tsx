import React, { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { AcpSessionCardRecord, RuntimeInfo } from '../generated/protocol';
import { getDictionary, useI18n } from '../i18n';
import {
  buildTargetedAgentPrompt,
  resolveActiveAgentSpec,
  type AgentPreference,
  type DetectedAcpAgent,
  type TargetWidgetContext,
} from '../theme/agentConfig';
import { useDeveloperMode } from '../theme/developerMode';
import { formatErrorFeedback } from '../theme/errorFeedback';
import { InfoTip } from './ui/InfoTip';

interface AcpStatusDto {
  connected: boolean;
  command: string | null;
  sessionId: string | null;
  mcpUrl: string;
}

const DRAWER_SESSION_ID = 'acp-drawer';

type AcpEventPayload = { sessionId?: string } & (
  | { kind: 'textChunk'; text: string }
  | { kind: 'thoughtChunk'; text: string }
  | { kind: 'toolCall'; title: string; status: string }
  | { kind: 'permissionApproved'; title: string }
  | { kind: 'turnFinished'; stop_reason?: string; stopReason?: string }
  | { kind: 'error'; message: string }
);

interface ChatMessage {
  role: 'user' | 'agent' | 'system';
  text: string;
}

interface AcpDrawerProps {
  open: boolean;
  runtime: RuntimeInfo | null;
  agents: DetectedAcpAgent[];
  agentPref: AgentPreference;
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
  const isDevMode = useDeveloperMode();
  const [connState, setConnState] = useState<'idle' | 'connecting' | 'ready' | 'error'>('idle');
  const [connectedAgentId, setConnectedAgentId] = useState<string | null>(null);
  const [promptText, setPromptText] = useState('');
  const [sending, setSending] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const connectPromiseRef = useRef<Promise<boolean> | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const activeSpec = resolveActiveAgentSpec(agents, agentPref);
  const installedAgents = agents.filter((a) => a.installed);

  const ensureConnected = async (forceReconnect = false): Promise<boolean> => {
    if (!runtime || !activeSpec) return false;

    if (!forceReconnect && connState === 'ready' && connectedAgentId === activeSpec.id) {
      try {
        const s = await invoke<AcpStatusDto>('acp_status', { sessionId: DRAWER_SESSION_ID });
        if (s.connected) return true;
      } catch {
        // Fall through to reconnect
      }
    }

    if (connectPromiseRef.current && !forceReconnect) {
      return connectPromiseRef.current;
    }

    const p = (async () => {
      setConnState('connecting');
      try {
        await invoke<AcpStatusDto>('acp_connect', {
          args: {
            sessionId: DRAWER_SESSION_ID,
            command: activeSpec.command,
            args: activeSpec.args,
          },
        });
        setConnectedAgentId(activeSpec.id);
        setConnState('ready');
        return true;
      } catch (err) {
        setConnState('error');
        setMessages((prev) => [
          ...prev,
          {
            role: 'system',
            text: isDevMode
              ? acp.connectError(
                  activeSpec.label,
                  err instanceof Error ? err.message : String(err),
                )
              : (() => {
                  const fb = formatErrorFeedback(
                    acp.connectErrorSummary(activeSpec.label),
                    err,
                    undefined,
                    resolvedLocale,
                  );
                  return resolvedLocale === 'zh-CN'
                    ? `${fb.summary}。${fb.suggestion}`
                    : `${fb.summary}. ${fb.suggestion}`;
                })(),
          },
        ]);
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
    if (!('__TAURI_INTERNALS__' in window)) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listen<AcpEventPayload>('acp-event', (ev) => {
      const payload = ev.payload;
      if (payload.sessionId && payload.sessionId !== DRAWER_SESSION_ID) return;
      if (payload.kind === 'textChunk') {
        setMessages((prev) => {
          const last = prev[prev.length - 1];
          if (last && last.role === 'agent') {
            return [...prev.slice(0, -1), { role: 'agent', text: last.text + payload.text }];
          }
          return [...prev, { role: 'agent', text: payload.text }];
        });
      } else if (payload.kind === 'toolCall') {
        setMessages((prev) => [
          ...prev,
          { role: 'system', text: `🔧 ${payload.title} (${payload.status})` },
        ]);
      } else if (payload.kind === 'error') {
        const curAcp = getDictionary().acpDrawer;
        const errorText = isDevMode
          ? curAcp.streamError(payload.message)
          : (() => {
              const fb = formatErrorFeedback(curAcp.streamErrorSummary, payload.message);
              return `${fb.summary} · ${fb.suggestion}`;
            })();
        setMessages((prev) => [...prev, { role: 'system', text: errorText }]);
      }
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

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  useEffect(() => {
    if (open) {
      window.requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open, targetWidget?.widgetId]);

  if (!open) return null;

  const effectiveCanvasId = activeCanvasId.trim() || 'default';
  const resolvedCanvasName = activeCanvasName?.trim() || effectiveCanvasId;
  const activeCardSessionsCount = acpSessions.filter((s) => !s.archived).length;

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

    setMessages((prev) => [...prev, { role: 'user', text: displayPrompt }]);
    setPromptText('');

    if (!runtime) {
      setMessages((prev) => [...prev, { role: 'system', text: acp.desktopOnlyNotice }]);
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
      const feedback = formatErrorFeedback(
        acp.sendFailedSummary,
        err,
        undefined,
        resolvedLocale,
      );
      setMessages((prev) => [
        ...prev,
        {
          role: 'system',
          text: isDevMode
            ? acp.sendFailed(err instanceof Error ? err.message : String(err))
            : `${feedback.summary} · ${feedback.suggestion}`,
        },
      ]);
    } finally {
      setSending(false);
    }
  };

  return (
    <aside
      className="acp-drawer"
      data-active-canvas-id={effectiveCanvasId}
      data-session-id={DRAWER_SESSION_ID}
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
            <code>acp_list / acp_read</code>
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

      <div className="acp-messages">
        {messages.length === 0 ? (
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
          messages.map((m, i) => (
            <div key={i} className={`acp-msg acp-msg-${m.role}`}>
              <pre>{m.text}</pre>
            </div>
          ))
        )}
        <div ref={messagesEndRef} />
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
