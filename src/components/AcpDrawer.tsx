import React, { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type {
  AcpPermissionDecision,
  AcpPermissionMode,
  AcpPermissionOption,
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
import { InfoTip } from './ui/InfoTip';

interface AcpStatusDto {
  connected: boolean;
  command: string | null;
  sessionId: string | null;
  mcpUrl: string;
  permissionMode?: AcpPermissionMode;
}

const DRAWER_SESSION_ID = 'acp-drawer';

type AcpEventPayload = { sessionId?: string } & (
  | { kind: 'textChunk'; text: string }
  | { kind: 'thoughtChunk'; text: string }
  | { kind: 'toolCall'; title: string; status: string }
  | {
      kind: 'permissionRequest';
      requestId: string;
      title: string;
      toolKind?: string | null;
      options?: AcpPermissionOption[];
    }
  | { kind: 'permissionApproved'; title: string }
  | {
      kind: 'permissionResolved';
      requestId: string;
      decision: AcpPermissionDecision;
      title: string;
    }
  | { kind: 'sessionMetaUpdated'; permissionMode?: AcpPermissionMode | null }
  | { kind: 'turnFinished'; stop_reason?: string; stopReason?: string }
  | { kind: 'error'; message: string }
);

type ChatMessage =
  | { role: 'user' | 'agent' | 'system'; text: string }
  | {
      role: 'permission';
      requestId: string;
      title: string;
      toolKind?: string | null;
      resolution?: AcpPermissionDecision | null;
    };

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
  const isDevModeRef = useRef(isDevMode);
  isDevModeRef.current = isDevMode;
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
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const connectPromiseRef = useRef<Promise<boolean> | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const activeSpec = resolveActiveAgentSpec(agents, agentPref);
  const installedAgents = agents.filter((a) => a.installed);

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
      } else if (payload.kind === 'permissionRequest') {
        setMessages((prev) => {
          if (prev.some((m) => m.role === 'permission' && m.requestId === payload.requestId)) {
            return prev;
          }
          return [
            ...prev,
            {
              role: 'permission',
              requestId: payload.requestId,
              title: payload.title,
              toolKind: payload.toolKind ?? null,
              resolution: null,
            },
          ];
        });
      } else if (payload.kind === 'permissionResolved') {
        setMessages((prev) =>
          prev.map((m) =>
            m.role === 'permission' && m.requestId === payload.requestId
              ? { ...m, resolution: payload.decision }
              : m,
          ),
        );
      } else if (payload.kind === 'permissionApproved') {
        const curAcp = getDictionary().acpDrawer;
        setMessages((prev) => [
          ...prev,
          { role: 'system', text: curAcp.permissionApprovedNote(payload.title) },
        ]);
      } else if (payload.kind === 'sessionMetaUpdated') {
        if (payload.permissionMode) {
          setPermissionMode(payload.permissionMode);
        }
      } else if (payload.kind === 'error') {
        const curAcp = getDictionary().acpDrawer;
        const errorText = isDevModeRef.current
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

  const handleChangePermissionMode = async (nextMode: AcpPermissionMode) => {
    setPermissionMode(nextMode);
    setPermissionOverride(true);

    if (!runtime) {
      if (nextMode !== 'ask') {
        const decision: AcpPermissionDecision =
          nextMode === 'auto_session' ? 'allow_session' : 'reject';
        setMessages((prev) =>
          prev.map((m) =>
            m.role === 'permission' && !m.resolution ? { ...m, resolution: decision } : m,
          ),
        );
      }
      return;
    }

    if (connState === 'ready') {
      try {
        await invoke<boolean>('acp_set_session_permission_mode', {
          args: { sessionId: DRAWER_SESSION_ID, permissionMode: nextMode },
        });
      } catch (err) {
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
      }
    }
  };

  const handleRespondPermission = async (
    requestId: string,
    decision: AcpPermissionDecision,
  ) => {
    if (decision === 'allow_session') {
      setPermissionMode('auto_session');
      setPermissionOverride(true);
    }
    if (!runtime) {
      setMessages((prev) =>
        prev.map((m) =>
          m.role === 'permission' && m.requestId === requestId
            ? { ...m, resolution: decision }
            : m,
        ),
      );
      return;
    }
    try {
      await invoke<void>('acp_respond_permission', {
        args: { sessionId: DRAWER_SESSION_ID, requestId, decision },
      });
    } catch (err) {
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
          messages.map((m, i) => {
            if (m.role === 'permission') {
              const resolvedLabel = m.resolution
                ? sessionLabels.permissionDecisions[m.resolution]
                : null;
              return (
                <div
                  key={m.requestId}
                  className={`acp-permission-box ${resolvedLabel ? 'is-resolved' : ''}`}
                >
                  <div className="acp-permission-head">
                    <span>{resolvedLabel ? `✓ ${resolvedLabel}` : sessionLabels.permissionRequired}</span>
                  </div>
                  <div className="acp-permission-title">{m.title}</div>
                  {!resolvedLabel && (
                    <div className="acp-permission-actions">
                      <button
                        type="button"
                        className="acp-perm-btn is-once"
                        onClick={() => void handleRespondPermission(m.requestId, 'allow_once')}
                      >
                        {sessionLabels.allowOnce}
                      </button>
                      <button
                        type="button"
                        className="acp-perm-btn is-session"
                        onClick={() => void handleRespondPermission(m.requestId, 'allow_session')}
                      >
                        {sessionLabels.allowSession}
                      </button>
                      <button
                        type="button"
                        className="acp-perm-btn is-reject"
                        onClick={() => void handleRespondPermission(m.requestId, 'reject')}
                      >
                        {sessionLabels.reject}
                      </button>
                    </div>
                  )}
                </div>
              );
            }
            return (
              <div key={i} className={`acp-msg acp-msg-${m.role}`}>
                <pre>{m.text}</pre>
              </div>
            );
          })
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
