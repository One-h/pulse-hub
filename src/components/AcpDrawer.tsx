import React, { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { RuntimeInfo } from '../generated/protocol';

interface AcpStatusDto {
  connected: boolean;
  command: string | null;
  sessionId: string | null;
  mcpUrl: string;
}

interface ChatMessage {
  role: 'user' | 'agent' | 'system';
  text: string;
}

interface AcpDrawerProps {
  open: boolean;
  runtime: RuntimeInfo | null;
  onClose: () => void;
}

const PRESETS = [
  { label: 'Claude Code (ACP)', command: 'claude-code-acp', args: '' },
  { label: 'Codex (ACP)', command: 'codex-acp', args: '' },
  { label: 'OpenCode (ACP)', command: 'opencode', args: 'acp' },
];

export const AcpDrawer: React.FC<AcpDrawerProps> = ({ open, runtime, onClose }) => {
  const [status, setStatus] = useState<AcpStatusDto | null>(null);
  const [command, setCommand] = useState('claude-code-acp');
  const [argsText, setArgsText] = useState('');
  const [promptText, setPromptText] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      role: 'system',
      text: '连接本地 ACP Agent 后，Pulse Hub 会通过 session/new 自动注入本地 MCP Server，你可以直接让 Agent 创作或修改画布卡片。',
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
    if (open) {
      void refreshStatus();
    }
  }, [open]);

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
      const res = await invoke<unknown>('acp_prompt', { text: trimmed });
      const formatted = typeof res === 'string' ? res : JSON.stringify(res, null, 2);
      setMessages((prev) => [...prev, { role: 'agent', text: formatted }]);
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
          {PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              className="chip-btn"
              onClick={() => {
                setCommand(p.command);
                setArgsText(p.args);
              }}
            >
              {p.label}
            </button>
          ))}
        </div>
        <div className="input-row">
          <input
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            placeholder="ACP Agent 命令，如 claude-code-acp"
            disabled={busy || Boolean(status?.connected)}
          />
          <input
            value={argsText}
            onChange={(e) => setArgsText(e.target.value)}
            placeholder="参数（可选）"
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
          placeholder={status?.connected ? '例如：创建一个监控本地 Ollama 状态的动态卡片…' : '请先连接本地 ACP Agent'}
          disabled={!status?.connected || busy}
        />
        <button type="submit" className="primary-btn" disabled={!status?.connected || busy || !promptText.trim()}>
          发送
        </button>
      </form>
    </aside>
  );
};
