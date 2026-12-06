import React, { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { RuntimeInfo } from '../generated/protocol';
import { getDictionary, useI18n } from '../i18n';
import {
  buildTargetedAgentPrompt,
  resolveActiveAgentSpec,
  type AgentPreference,
  type DetectedAcpAgent,
  type TargetWidgetContext,
} from '../theme/agentConfig';

interface AcpStatusDto {
  connected: boolean;
  command: string | null;
  sessionId: string | null;
  mcpUrl: string;
}

type AcpEventPayload =
  | { kind: 'textChunk'; text: string }
  | { kind: 'thoughtChunk'; text: string }
  | { kind: 'toolCall'; title: string; status: string }
  | { kind: 'permissionApproved'; title: string }
  | { kind: 'turnFinished'; stop_reason: string }
  | { kind: 'error'; message: string };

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
  onClearTarget,
  onChangeAgentPref,
  onOpenSettings,
  onClose,
}) => {
  const { t } = useI18n();
  const acp = t.acpDrawer;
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
        const s = await invoke<AcpStatusDto>('acp_status');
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
          args: { command: activeSpec.command, args: activeSpec.args },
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
            text: acp.connectError(
              activeSpec.label,
              err instanceof Error ? err.message : String(err),
            ),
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
        setMessages((prev) => [
          ...prev,
          { role: 'system', text: getDictionary().acpDrawer.streamError(payload.message) },
        ]);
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

  const suggestions = targetWidget
    ? targetWidget.renderer === 'canvas-worker'
      ? acp.targetedSuggestions.canvas
      : targetWidget.renderer === 'svg'
        ? acp.targetedSuggestions.svg
        : targetWidget.renderer === 'html-sandbox'
          ? acp.targetedSuggestions.html
          : acp.targetedSuggestions.schema
    : acp.generalSuggestions;

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = promptText.trim();
    if (!trimmed || sending) return;

    const displayPrompt = targetWidget ? `[@${targetWidget.name}] ${trimmed}` : trimmed;
    const wirePrompt = buildTargetedAgentPrompt(trimmed, targetWidget);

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
      await invoke<unknown>('acp_prompt', { text: wirePrompt });
    } catch (err) {
      setConnState('idle');
      setMessages((prev) => [
        ...prev,
        {
          role: 'system',
          text: acp.sendFailed(err instanceof Error ? err.message : String(err)),
        },
      ]);
    } finally {
      setSending(false);
    }
  };

  return (
    <aside className="acp-drawer">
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

      {targetWidget && (
        <div className="acp-target-banner" data-testid="acp-target-banner">
          <div className="acp-target-meta">
            <span className="acp-target-badge">{acp.targetedBadge}</span>
            <strong className="acp-target-name">{targetWidget.name}</strong>
            <span className="widget-kind-tag">{targetWidget.renderer}</span>
          </div>
          <div className="acp-target-row">
            <code className="acp-target-id">{targetWidget.widgetId}</code>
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
