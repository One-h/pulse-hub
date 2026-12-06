import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { AcpPermissionDecision } from '../generated/protocol';
import {
  extractCwdName,
  formatDispatchSourceLabel,
  getAcpEngineMeta,
  getPendingPermissions,
  groupTimelineItems,
  isToolFailedStatus,
  isToolRunningStatus,
  type AcpSessionRuntimeState,
} from '../canvas-runtime/acpSessionTimeline';
import { getDictionary, useI18n, type LocaleDictionary } from '../i18n';
import { useDeveloperMode } from '../theme/developerMode';
import { InfoTip } from './ui/InfoTip';

export interface AcpTimelineViewProps {
  sessionId: string;
  canvasId?: string;
  activeCanvasId?: string;
  activeCanvasName?: string;
  engine: string;
  cwd: string;
  parentSessionId?: string | null;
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

function formatToolStepStatusLabel(status: string, s: LocaleDictionary['acpSession']): string {
  const norm = status.trim().toLowerCase();
  if (isToolRunningStatus(norm)) return s.toolStepStatuses.running;
  if (norm === 'completed' || norm === 'done' || norm === 'succeeded' || norm === 'ok') {
    return s.toolStepStatuses.completed;
  }
  if (norm === 'cancelled' || norm === 'canceled') return s.toolStepStatuses.cancelled;
  if (norm === 'rejected') return s.toolStepStatuses.rejected;
  if (isToolFailedStatus(norm)) return s.toolStepStatuses.failed;
  return status || s.toolStepStatuses.completed;
}

export const AcpTimelineView: React.FC<AcpTimelineViewProps> = ({
  sessionId,
  canvasId,
  activeCanvasId,
  activeCanvasName,
  engine,
  cwd,
  parentSessionId,
  runtime,
  mode,
  autoFocusInput = false,
  onSendPrompt,
  onCancelTurn,
  onRespondPermission,
  onRunQueuedPrompt,
  onRemoveQueuedPrompt,
}) => {
  const { resolvedLocale, t } = useI18n();
  const isDevMode = useDeveloperMode();
  const s = (t ?? getDictionary()).acpSession;
  const [draft, setDraft] = useState('');
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const engineMeta = useMemo(() => getAcpEngineMeta(engine, resolvedLocale), [engine, resolvedLocale]);
  const dirName = useMemo(() => extractCwdName(cwd), [cwd]);
  const blocks = useMemo(
    () => groupTimelineItems(runtime.items, resolvedLocale),
    [resolvedLocale, runtime.items],
  );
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
    ? s.placeholderRunning
    : isWaiting
      ? hasPendingPermission
        ? s.placeholderPermission
        : s.placeholderWaiting
      : s.placeholderIdle(engineMeta.shortLabel);

  const submitLabel = isRunning ? s.submitQueue : isWaiting ? s.submitReply : s.submitSend;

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
            <span>{s.emptyHint}</span>
            {parentSessionId && (
              <span className="acp-spawn-source" data-spawn-parent={parentSessionId}>
                ↳ {s.spawnedBySession(parentSessionId)}
              </span>
            )}
            <div className="acp-awareness-hint-row" data-testid={`acp-awareness-${sessionId}`}>
              <span>{isDevMode ? s.awarenessDevHint : s.awarenessHint}</span>
              <InfoTip
                text={isDevMode ? s.awarenessDevHint : s.awarenessHint}
                label={s.emptyHint}
                align="right"
              />
            </div>
            {isDevMode && (
              <div
                className="acp-timeline-dev-coords"
                data-testid={`acp-dev-coords-${sessionId}`}
              >
                {activeCanvasName && <span>{s.canvasBadge(activeCanvasName)}</span>}
                <code>activeCanvasId: {activeCanvasId ?? canvasId ?? 'default'}</code>
                {canvasId && activeCanvasId && canvasId !== activeCanvasId && (
                  <code>canvasId: {canvasId}</code>
                )}
                <code>sessionId: {sessionId}</code>
                <code>acp.list / acp.read</code>
              </div>
            )}
          </div>
        ) : (
          blocks.map((block) => {
            if (block.kind === 'user') {
              const sourceLabel = formatDispatchSourceLabel(block.source, resolvedLocale);
              if (sourceLabel) {
                return (
                  <div key={block.id} className="acp-msg-user-wrap">
                    <span
                      className="acp-msg-dispatch-source"
                      data-dispatch-source-kind={block.source?.kind ?? undefined}
                      data-dispatch-source-session={block.source?.sessionId ?? undefined}
                      title={block.source?.sessionId ?? block.source?.label ?? undefined}
                    >
                      ↳ {sourceLabel}
                    </span>
                    <div className="acp-msg-user">{block.text}</div>
                  </div>
                );
              }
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
                      <span className="acp-collapse-label">
                        {s.thoughtGroupPrefix(block.preview)}
                      </span>
                    </span>
                    <span className="acp-collapse-meta">
                      <span>{s.thoughtLinesCount(block.lineCount)}</span>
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
                      <span>{s.toolStepsCount(block.steps.length)}</span>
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
                              {formatToolStepStatusLabel(step.status, s)}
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
                ? s.permissionDecisions[block.resolution]
                : null;
              return (
                <div
                  key={block.id}
                  className={`acp-permission-box ${resolvedLabel ? 'is-resolved' : ''}`}
                >
                  <div className="acp-permission-head">
                    <span>{resolvedLabel ? `✓ ${resolvedLabel}` : s.permissionRequired}</span>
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
                        {s.allowOnce}
                      </button>
                      <button
                        type="button"
                        className="acp-perm-btn is-session"
                        onClick={() =>
                          void onRespondPermission(sessionId, block.requestId, 'allow_session')
                        }
                      >
                        {s.allowSession}
                      </button>
                      <button
                        type="button"
                        className="acp-perm-btn is-reject"
                        onClick={() =>
                          void onRespondPermission(sessionId, block.requestId, 'reject')
                        }
                      >
                        {s.reject}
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
                  <summary>{s.technicalDetails}</summary>
                  <pre>{block.detail}</pre>
                </details>
              </div>
            );
          })
        )}
      </div>

      <div className="acp-composer-wrap">
        {runtime.queuedPrompts.length > 0 && (
          <div className="acp-queue-list" aria-label={s.queueAria}>
            {runtime.queuedPrompts.map((queued, idx) => {
              const queuedSource = runtime.queuedPromptSources?.[idx] ?? null;
              const queuedSourceLabel = formatDispatchSourceLabel(queuedSource, resolvedLocale);
              return (
                <div key={`${idx}-${queued.slice(0, 12)}`} className="acp-queue-item">
                  <span className="acp-queue-tag">{s.queueTag(idx + 1)}</span>
                  {queuedSourceLabel && (
                    <span
                      className="acp-queue-source"
                      data-dispatch-source-kind={queuedSource?.kind ?? undefined}
                      title={queuedSourceLabel}
                    >
                      {queuedSourceLabel}
                    </span>
                  )}
                  <span className="acp-queue-text" title={queued}>
                    {queued}
                  </span>
                  {!isRunning && onRunQueuedPrompt && (
                    <button
                      type="button"
                      className="acp-queue-run"
                      title={s.runQueuedTitle}
                      onClick={() => void onRunQueuedPrompt(sessionId, idx)}
                    >
                      ▶
                    </button>
                  )}
                  <button
                    type="button"
                    className="acp-queue-remove"
                    title={s.removeQueuedTitle}
                    onClick={() => onRemoveQueuedPrompt(sessionId, idx)}
                  >
                    ✕
                  </button>
                </div>
              );
            })}
          </div>
        )}

        <form className="acp-composer-form" onSubmit={handleSubmit}>
          <input
            ref={inputRef}
            className="acp-composer-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={inputPlaceholder}
            aria-label={s.inputAria(engineMeta.label)}
          />
          {isRunning && (
            <button
              type="button"
              className="acp-cancel-btn"
              onClick={() => void onCancelTurn(sessionId)}
            >
              {s.cancelBtn}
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
