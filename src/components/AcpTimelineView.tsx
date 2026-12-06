import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { AcpPermissionDecision } from '../generated/protocol';
import {
  extractCwdName,
  getAcpEngineMeta,
  getPendingPermissions,
  groupTimelineItems,
  isToolFailedStatus,
  isToolRunningStatus,
  type AcpSessionRuntimeState,
} from '../canvas-runtime/acpSessionTimeline';

export interface AcpTimelineViewProps {
  sessionId: string;
  engine: string;
  cwd: string;
  runtime: AcpSessionRuntimeState;
  mode: 'card' | 'focus';
  autoFocusInput?: boolean;
  onSendPrompt: (sessionId: string, text: string) => void | Promise<void>;
  onCancelTurn: (sessionId: string) => void | Promise<void>;
  onRespondPermission: (
    sessionId: string,
    requestId: string,
    decision: AcpPermissionDecision,
  ) => void | Promise<void>;
  onRunQueuedPrompt?: (sessionId: string, index: number) => void | Promise<void>;
  onRemoveQueuedPrompt: (sessionId: string, index: number) => void;
}

const PERMISSION_DECISION_LABEL: Record<AcpPermissionDecision, string> = {
  allow_once: '已允许一次',
  allow_session: '已本会话允许',
  reject: '已拒绝',
};

function formatToolStepStatusLabel(status: string): string {
  const s = status.trim().toLowerCase();
  if (isToolRunningStatus(s)) return '执行中';
  if (s === 'completed' || s === 'done' || s === 'succeeded' || s === 'ok') return '完成';
  if (s === 'cancelled' || s === 'canceled') return '已取消';
  if (s === 'rejected') return '已拒绝';
  if (isToolFailedStatus(s)) return '失败';
  return status || '完成';
}

export const AcpTimelineView: React.FC<AcpTimelineViewProps> = ({
  sessionId,
  engine,
  cwd,
  runtime,
  mode,
  autoFocusInput = false,
  onSendPrompt,
  onCancelTurn,
  onRespondPermission,
  onRunQueuedPrompt,
  onRemoveQueuedPrompt,
}) => {
  const [draft, setDraft] = useState('');
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const engineMeta = useMemo(() => getAcpEngineMeta(engine), [engine]);
  const dirName = useMemo(() => extractCwdName(cwd), [cwd]);
  const blocks = useMemo(() => groupTimelineItems(runtime.items), [runtime.items]);
  const hasPendingPermission = useMemo(() => getPendingPermissions(runtime).length > 0, [runtime]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [blocks.length, runtime.items.length, runtime.status]);

  useEffect(() => {
    if (autoFocusInput) {
      inputRef.current?.focus();
    }
  }, [autoFocusInput]);

  const toggleGroup = (blockId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(blockId)) {
        next.delete(blockId);
      } else {
        next.add(blockId);
      }
      return next;
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = draft.trim();
    if (!clean) return;
    setDraft('');
    void onSendPrompt(sessionId, clean);
  };

  const isRunning = runtime.status === 'running';
  const isWaiting = runtime.status === 'waiting';
  const inputPlaceholder = isRunning
    ? '执行中，继续输入将自动排队…'
    : isWaiting
      ? hasPendingPermission
        ? '可先补充说明或直接点上方授权按钮…'
        : '直接输入回复即可继续…'
      : `向 ${engineMeta.shortLabel} 发送指令…`;

  const submitLabel = isRunning ? '排队' : isWaiting ? '回复' : '发送';

  return (
    <div
      className="acp-card-body"
      onPointerDown={(e) => {
        if (!e.shiftKey) {
          e.stopPropagation();
        }
      }}
    >
      <div
        ref={scrollRef}
        className="acp-timeline-scroll"
        onWheel={(e) => {
          if (!e.ctrlKey && !e.metaKey) {
            e.stopPropagation();
          }
        }}
      >
        {blocks.length === 0 ? (
          <div className="acp-timeline-empty">
            <strong>
              {engineMeta.label} · {dirName}
            </strong>
            <span>工作区已就绪，在下方输入指令即可并发执行。</span>
          </div>
        ) : (
          blocks.map((block) => {
            if (block.kind === 'user') {
              return (
                <div key={block.id} className="acp-msg-user">
                  {block.text}
                </div>
              );
            }

            if (block.kind === 'assistant') {
              return (
                <div key={block.id} className="acp-msg-assistant">
                  {block.text}
                </div>
              );
            }

            if (block.kind === 'thought_group') {
              const expanded = expandedIds.has(block.id);
              return (
                <div key={block.id} className="acp-collapse-card acp-thought-group">
                  <button
                    type="button"
                    className="acp-collapse-trigger"
                    aria-expanded={expanded}
                    onClick={() => toggleGroup(block.id)}
                  >
                    <span className="acp-collapse-main">
                      <span>💭</span>
                      <span className="acp-collapse-label">思考过程 · {block.preview}</span>
                    </span>
                    <span className="acp-collapse-meta">
                      <span>{block.lineCount} 行</span>
                      <span>{expanded ? '▾' : '▸'}</span>
                    </span>
                  </button>
                  {expanded && <div className="acp-thought-body">{block.text}</div>}
                </div>
              );
            }

            if (block.kind === 'tool_group') {
              const expanded = expandedIds.has(block.id);
              return (
                <div key={block.id} className="acp-collapse-card acp-tool-group">
                  <button
                    type="button"
                    className="acp-collapse-trigger"
                    aria-expanded={expanded}
                    onClick={() => toggleGroup(block.id)}
                  >
                    <span className="acp-collapse-main">
                      <span>{block.hasFailure ? '⚠' : block.isRunning ? '⏳' : '🔧'}</span>
                      <span className="acp-collapse-label">{block.summaryText}</span>
                    </span>
                    <span className="acp-collapse-meta">
                      <span>{block.steps.length} 步</span>
                      <span>{expanded ? '▾' : '▸'}</span>
                    </span>
                  </button>
                  {expanded && (
                    <div className="acp-tool-step-list">
                      {block.steps.map((step) => {
                        const runningStep = isToolRunningStatus(step.status);
                        const failedStep = isToolFailedStatus(step.status);
                        const icon = runningStep ? '●' : failedStep ? '!' : '✓';
                        const iconClass = runningStep
                          ? 'is-running'
                          : failedStep
                            ? 'is-failed'
                            : 'is-done';
                        return (
                          <div key={step.id} className="acp-tool-step-row">
                            <div className="acp-tool-step-left">
                              <span className={`acp-tool-step-icon ${iconClass}`}>{icon}</span>
                              <div className="acp-tool-step-title">
                                <div>{step.title}</div>
                                {step.detail && (
                                  <div className="acp-tool-step-detail">{step.detail}</div>
                                )}
                              </div>
                            </div>
                            <span className="acp-tool-step-status">
                              {formatToolStepStatusLabel(step.status)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            }

            if (block.kind === 'permission') {
              const resolvedLabel = block.resolution
                ? PERMISSION_DECISION_LABEL[block.resolution]
                : null;
              return (
                <div
                  key={block.id}
                  className={`acp-permission-box ${resolvedLabel ? 'is-resolved' : ''}`}
                >
                  <div className="acp-permission-head">
                    <span>{resolvedLabel ? `✓ ${resolvedLabel}` : '⚠ 需要确认权限'}</span>
                  </div>
                  <div className="acp-permission-title">{block.title}</div>
                  {!resolvedLabel && block.rawInputSummary && mode === 'focus' && (
                    <div className="acp-permission-raw">{block.rawInputSummary}</div>
                  )}
                  {!resolvedLabel && (
                    <div className="acp-permission-actions">
                      <button
                        type="button"
                        className="acp-perm-btn is-once"
                        onClick={() =>
                          void onRespondPermission(sessionId, block.requestId, 'allow_once')
                        }
                      >
                        允许一次
                      </button>
                      <button
                        type="button"
                        className="acp-perm-btn is-session"
                        onClick={() =>
                          void onRespondPermission(sessionId, block.requestId, 'allow_session')
                        }
                      >
                        本会话允许
                      </button>
                      <button
                        type="button"
                        className="acp-perm-btn is-reject"
                        onClick={() =>
                          void onRespondPermission(sessionId, block.requestId, 'reject')
                        }
                      >
                        拒绝
                      </button>
                    </div>
                  )}
                </div>
              );
            }

            return (
              <div key={block.id} className="acp-error-card">
                <div className="acp-error-summary">{block.summary}</div>
                <div className="acp-error-hint">{block.hint}</div>
                <details className="acp-error-details">
                  <summary>技术详情</summary>
                  <pre>{block.detail}</pre>
                </details>
              </div>
            );
          })
        )}
      </div>

      <div className="acp-composer-wrap">
        {runtime.queuedPrompts.length > 0 && (
          <div className="acp-queue-list" aria-label="排队中的指令">
            {runtime.queuedPrompts.map((queued, idx) => (
              <div key={`${idx}-${queued.slice(0, 12)}`} className="acp-queue-item">
                <span className="acp-queue-tag">排队 #{idx + 1}</span>
                <span className="acp-queue-text" title={queued}>
                  {queued}
                </span>
                {!isRunning && onRunQueuedPrompt && (
                  <button
                    type="button"
                    className="acp-queue-run"
                    title="立即发送排队指令"
                    onClick={() => void onRunQueuedPrompt(sessionId, idx)}
                  >
                    ▶
                  </button>
                )}
                <button
                  type="button"
                  className="acp-queue-remove"
                  title="移除排队指令"
                  onClick={() => onRemoveQueuedPrompt(sessionId, idx)}
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}

        <form className="acp-composer-form" onSubmit={handleSubmit}>
          <input
            ref={inputRef}
            className="acp-composer-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={inputPlaceholder}
            aria-label={`${engineMeta.label} 会话输入框`}
          />
          {isRunning && (
            <button
              type="button"
              className="acp-cancel-btn"
              onClick={() => void onCancelTurn(sessionId)}
            >
              取消
            </button>
          )}
          <button
            type="submit"
            className={`acp-send-btn ${isWaiting ? 'is-waiting' : ''}`}
            disabled={!draft.trim()}
          >
            {submitLabel}
          </button>
        </form>
      </div>
    </div>
  );
};
