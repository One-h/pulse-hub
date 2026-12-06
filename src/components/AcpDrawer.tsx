import React, { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { RuntimeInfo } from '../generated/protocol';
import {
  resolveActiveAgentSpec,
  type AgentPreference,
  type DetectedAcpAgent,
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
  onChangeAgentPref: (pref: AgentPreference) => void;
  onOpenSettings: () => void;
  onClose: () => void;
}

export const AcpDrawer: React.FC<AcpDrawerProps> = ({
  open,
  runtime,
  agents,
  agentPref,
  onChangeAgentPref,
  onOpenSettings,
  onClose,
}) => {
  const [connState, setConnState] = useState<'idle' | 'connecting' | 'ready' | 'error'>('idle');
  const [connectedAgentId, setConnectedAgentId] = useState<string | null>(null);
  const [promptText, setPromptText] = useState('');
  const [sending, setSending] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const connectPromiseRef = useRef<Promise<boolean> | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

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
            text: `无法连接 ${activeSpec.label}：${err instanceof Error ? err.message : String(err)}`,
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
        setMessages((prev) => [...prev, { role: 'system', text: `错误：${payload.message}` }]);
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

  if (!open) return null;

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = promptText.trim();
    if (!trimmed || sending) return;

    setMessages((prev) => [...prev, { role: 'user', text: trimmed }]);
    setPromptText('');

    if (!runtime) {
      setMessages((prev) => [
        ...prev,
        { role: 'system', text: '请在桌面端窗口内使用本地 ACP Agent 对话。' },
      ]);
      return;
    }

    setSending(true);
    try {
      const ok = await ensureConnected(false);
      if (!ok) return;
      await invoke<unknown>('acp_prompt', { text: trimmed });
    } catch (err) {
      setConnState('idle');
      setMessages((prev) => [
        ...prev,
        { role: 'system', text: `调用失败：${err instanceof Error ? err.message : String(err)}` },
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
          {connState === 'connecting' && <span className="acp-state-tag">连接中…</span>}
        </div>
        <div className="acp-header-right">
          <button
            type="button"
            className="icon-btn"
            title="Agent 设置"
            onClick={onOpenSettings}
          >
            ⚙
          </button>
          <button type="button" className="icon-btn" onClick={onClose}>
            ✕
          </button>
        </div>
      </div>

      <div className="acp-messages">
        {messages.length === 0 ? (
          <div className="acp-empty-state">
            <div className="acp-empty-title">直接告诉 Agent 你想在画布上看到什么</div>
            <div className="acp-empty-hint">
              已自动接入本地 MCP 工具，无需手动连接。例如：
            </div>
            <div className="acp-suggestions">
              {[
                '创建一个监控本地服务的动态脉冲卡片',
                '把 Pulse Radar 卡片改成圆环仪表盘动效',
                '查看当前画布上的所有卡片和主题数据',
              ].map((s) => (
                <button
                  key={s}
                  type="button"
                  className="chip-btn"
                  onClick={() => setPromptText(s)}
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
          value={promptText}
          onChange={(e) => setPromptText(e.target.value)}
          placeholder={sending ? 'Agent 处理中…' : '输入指令，回车直接执行…'}
          disabled={sending}
        />
        <button type="submit" className="primary-btn" disabled={sending || !promptText.trim()}>
          {sending ? '…' : '发送'}
        </button>
      </form>
    </aside>
  );
};
