import React, { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { RuntimeInfo } from '../generated/protocol';
import {
  buildTargetedAgentPrompt,
  resolveActiveAgentSpec,
  type AgentPreference,
  type DetectedAcpAgent,
  type TargetWidgetContext,
} from '../theme/agentConfig';
import { useDeveloperMode } from '../theme/developerMode';
import { formatErrorFeedback } from '../theme/errorFeedback';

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
              ? `无法连接 ${activeSpec.label}：${err instanceof Error ? err.message : String(err)}`
              : `${formatErrorFeedback(`未能连接 ${activeSpec.label}`, err).summary}。${formatErrorFeedback(`未能连接 ${activeSpec.label}`, err).suggestion}`,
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
        const errorText = isDevMode
          ? `错误：${payload.message}`
          : `${formatErrorFeedback('AI 助手处理异常', payload.message).summary}，${formatErrorFeedback('AI 助手处理异常', payload.message).suggestion}`;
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

  const suggestions = targetWidget
    ? targetWidget.renderer === 'canvas-worker'
      ? [
          '把波形改成柱状图',
          '增加阈值告警呼吸光效',
          '改成圆环仪表盘动效',
        ]
      : targetWidget.renderer === 'svg'
        ? ['添加渐变光环与平滑过渡动效', '增加状态趋势图标与峰值标注']
        : targetWidget.renderer === 'html-sandbox'
          ? ['增加快捷筛选标签并适配当前主题', '添加自定义快捷操作按钮']
          : ['补充峰值统计与告警状态徽章', '优化指标排版与可读性']
    : [
        '创建一个监控本地服务的动态脉冲卡片',
        '把 Pulse Radar 卡片改成圆环仪表盘动效',
        '查看当前画布上的所有卡片和主题数据',
      ];

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = promptText.trim();
    if (!trimmed || sending) return;

    const displayPrompt = targetWidget ? `[@${targetWidget.name}] ${trimmed}` : trimmed;
    const wirePrompt = buildTargetedAgentPrompt(trimmed, targetWidget);

    setMessages((prev) => [...prev, { role: 'user', text: displayPrompt }]);
    setPromptText('');

    if (!runtime) {
      setMessages((prev) => [
        ...prev,
        { role: 'system', text: '请在桌面端应用中使用 AI 助手对话。' },
      ]);
      return;
    }

    setSending(true);
    try {
      const ok = await ensureConnected(false);
      if (!ok) return;
      await invoke<unknown>('acp_prompt', { sessionId: DRAWER_SESSION_ID, text: wirePrompt });
    } catch (err) {
      setConnState('idle');
      const feedback = formatErrorFeedback('消息发送失败', err);
      setMessages((prev) => [
        ...prev,
        {
          role: 'system',
          text: isDevMode
            ? `调用失败：${err instanceof Error ? err.message : String(err)}`
            : `${feedback.summary}，${feedback.suggestion}`,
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
          {connState === 'connecting' && <span className="acp-state-tag">连接中…</span>}
        </div>
        <div className="acp-header-right">
          <button
            type="button"
            className="icon-btn"
            title="AI 助手设置"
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
            <span className="acp-target-badge">定向修改</span>
            <strong className="acp-target-name">{targetWidget.name}</strong>
            {isDevMode && <span className="widget-kind-tag">{targetWidget.renderer}</span>}
          </div>
          <div className="acp-target-row">
            {isDevMode && <code className="acp-target-id">{targetWidget.widgetId}</code>}
            <button
              type="button"
              className="icon-btn"
              title="清除目标卡片"
              aria-label="清除目标卡片上下文"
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
                ? `正在修改「${targetWidget.name}」`
                : '直接说出你想在画布上看到的卡片'}
            </div>
            <div className="acp-empty-hint">
              {targetWidget
                ? '已选中当前卡片，改动前会自动完成安全检查。例如：'
                : '描述用途或样式即可开始生成与调整。例如：'}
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
              ? 'Agent 处理中…'
              : targetWidget
                ? `告诉 Agent 如何修改「${targetWidget.name}」…`
                : '输入指令，回车直接执行…'
          }
          disabled={sending}
        />
        <button type="submit" className="primary-btn" disabled={sending || !promptText.trim()}>
          {sending ? '…' : '发送'}
        </button>
      </form>
    </aside>
  );
};
