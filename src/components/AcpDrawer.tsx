import React, { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { RuntimeInfo } from '../generated/protocol';

interface DetectedAcpAgent {
  id: string;
  label: string;
  command: string;
  args: string[];
  installed: boolean;
}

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
  onClose: () => void;
}

export const AcpDrawer: React.FC<AcpDrawerProps> = ({ open, runtime, onClose }) => {
  const [agents, setAgents] = useState<DetectedAcpAgent[]>([]);
  const [status, setStatus] = useState<AcpStatusDto | null>(null);
  const [command, setCommand] = useState('opencode');
  const [argsText, setArgsText] = useState('acp');
  const [promptText, setPromptText] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      role: 'system',
      text: '已自动检测本机 ACP Agent。点击「按需启动并连接」后，Pulse Hub 会在 session/new 自动注入本地 MCP Server。',
    },
  ]);

  const refreshStatus = async () => {
    try {
      const s = await invoke<AcpStatusDto>('acp_status');
      setStatus(s);
    } catch {
      // Ignore outside Tauri
    }
  };

  useEffect(() => {
    if (!open) return;
    void refreshStatus();
    void invoke<DetectedAcpAgent[]>('acp_detect_agents')
      .then((detected) => {
        setAgents(detected);
        const firstInstalled = detected.find((a) => a.installed);
        if (firstInstalled) {
          setCommand(firstInstalled.command);
          setArgsText(firstInstalled.args.join(' '));
        }
      })
      .catch(() => {});
  }, [open]);

  useEffect(() => {
    if (!('__TAURI_INTERNALS__' in window)) return;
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
          { role: 'system', text: `🔧 工具调用：${payload.title} (${payload.status})` },
        ]);
      } else if (payload.kind === 'permissionApproved') {
        setMessages((prev) => [
          ...prev,
          { role: 'system', text: `✓ 已授权工具：${payload.title}` },
        ]);
      } else if (payload.kind === 'error') {
        setMessages((prev) => [...prev, { role: 'system', text: `错误：${payload.message}` }]);
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, []);

  if (!open) return null;

  const handleConnect = async () => {
    setBusy(true);
    try {
      const args = argsText
        .trim()
        .split(/\s+/)
        .filter((s) => s.length > 0);
      const next = await invoke<AcpStatusDto>('acp_connect', {
        args: { command: command.trim(), args },
      });
      setStatus(next);
      setMessages((prev) => [
        ...prev,
        {
          role: 'system',
          text: `已连接 ${next.command}（session: ${next.sessionId ?? 'default'}），已注入 MCP: ${next.mcpUrl}`,
        },
      ]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        { role: 'system', text: `连接失败：${err instanceof Error ? err.message : String(err)}` },
      ]);
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    setBusy(true);
    try {
      await invoke('acp_disconnect');
      await refreshStatus();
      setMessages((prev) => [
        ...prev,
        { role: 'system', text: '已断开并回收外部 Agent 子进程（空闲内存 0 MB）。' },
      ]);
    } finally {
      setBusy(false);
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = promptText.trim();
    if (!trimmed || !status?.connected || busy) return;

    setMessages((prev) => [...prev, { role: 'user', text: trimmed }]);
    setPromptText('');
    setBusy(true);
    try {
      await invoke<unknown>('acp_prompt', { text: trimmed });
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        { role: 'system', text: `调用失败：${err instanceof Error ? err.message : String(err)}` },
      ]);
    } finally {
      setBusy(false);
    }
  };

  const copyMcpConfig = async () => {
    if (!runtime) return;
    const cfg = JSON.stringify(
      {
        mcpServers: {
          'pulse-hub': {
            type: 'http',
            url: runtime.mcpUrl,
            headers: {
              Authorization: `Bearer ${runtime.token}`,
            },
          },
        },
      },
      null,
      2,
    );
    await navigator.clipboard.writeText(cfg);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <aside className="acp-drawer">
      <div className="drawer-header">
        <div>
          <strong>Agent (ACP + MCP)</strong>
          <span className={`status-dot ${status?.connected ? 'online' : 'offline'}`} />
        </div>
        <button type="button" className="icon-btn" onClick={onClose}>
          ✕
        </button>
      </div>

      <div className="acp-connect-panel">
        <div className="preset-row">
          {agents.map((a) => (
            <button
              key={a.id}
              type="button"
              className="chip-btn"
              style={{
                borderColor: a.installed ? 'rgba(74, 222, 128, 0.5)' : undefined,
                opacity: a.installed ? 1 : 0.55,
              }}
              onClick={() => {
                setCommand(a.command);
                setArgsText(a.args.join(' '));
              }}
            >
              {a.installed ? '● ' : '○ '}
              {a.label}
            </button>
          ))}
        </div>
        <div className="input-row">
          <input
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            placeholder="ACP Agent 命令，如 opencode"
            disabled={busy || Boolean(status?.connected)}
          />
          <input
            value={argsText}
            onChange={(e) => setArgsText(e.target.value)}
            placeholder="参数（如 acp）"
            style={{ maxWidth: 110 }}
            disabled={busy || Boolean(status?.connected)}
          />
        </div>
        <div className="btn-row">
          {status?.connected ? (
            <button type="button" className="danger-btn" onClick={() => void handleDisconnect()} disabled={busy}>
              断开回收进程
            </button>
          ) : (
            <button type="button" className="primary-btn" onClick={() => void handleConnect()} disabled={busy || !command.trim()}>
              {busy ? '连接中…' : '按需启动并连接'}
            </button>
          )}
          <button type="button" className="ghost-btn" onClick={() => void copyMcpConfig()} disabled={!runtime}>
            {copied ? '已复制 MCP 配置' : '复制 MCP 配置'}
          </button>
        </div>
      </div>

      <div className="acp-messages">
        {messages.map((m, i) => (
          <div key={i} className={`acp-msg acp-msg-${m.role}`}>
            <pre>{m.text}</pre>
          </div>
        ))}
      </div>

      <form className="acp-input-form" onSubmit={(e) => void handleSend(e)}>
        <input
          value={promptText}
          onChange={(e) => setPromptText(e.target.value)}
          placeholder={status?.connected ? '例如：帮我创建一个展示当前状态的动态卡片…' : '请先连接本地 ACP Agent'}
          disabled={!status?.connected || busy}
        />
        <button type="submit" className="primary-btn" disabled={!status?.connected || busy || !promptText.trim()}>
          发送
        </button>
      </form>
    </aside>
  );
};
