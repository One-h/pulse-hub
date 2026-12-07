import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AcpPermissionDecision } from '../generated/protocol';
import {
  ACP_COMPOSER_MAX_HEIGHT_PX,
  computeComposerTargetHeightPx,
  shouldStopComposerWheelPropagation,
  shouldSubmitComposerKeyDown,
} from '../canvas-runtime/acpComposer';
import {
  extractCwdName,
  formatDispatchSourceLabel,
  getAcpEngineMeta,
  getPendingPermissions,
  groupTimelineItems,
  type AcpDisplayBlock,
  type AcpSessionRuntimeState,
} from '../canvas-runtime/acpSessionTimeline';
import {
  partitionTimelineBlocks,
  stabilizeDisplayBlocks,
} from '../canvas-runtime/acpTimelineWindow';
import { useAcpTimelineScroll } from '../hooks/useAcpTimelineScroll';
import { getDictionary, useI18n } from '../i18n';
import { useDeveloperMode } from '../theme/developerMode';
import { stripInjectedAcpPromptContext } from '../theme/agentConfig';
import { AcpTimelineBlock, AcpTimelineHistoryList } from './AcpTimelineBlock';
import { InfoTip } from './ui/InfoTip';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export interface AcpTimelineViewProps {
  sessionId: string;
  canvasId?: string;
  activeCanvasId?: string;
  activeCanvasName?: string;
  engine: string;
  cwd: string;
  parentSessionId?: string | null;
  hideEmptySpawnSource?: boolean;
  runtime: AcpSessionRuntimeState;
  mode: 'card' | 'focus' | 'drawer';
  autoFocusInput?: boolean;
  scrollTestId?: string;
  scrollClassName?: string;
  inputPlaceholderOverride?: string;
  sendBtnLabelOverride?: string;
  emptyStateContent?: React.ReactNode;
  composerPrefix?: React.ReactNode;
  draftValue?: string;
  onDraftChange?: (next: string) => void;
  focusInputNonce?: number;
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

export const AcpTimelineView: React.FC<AcpTimelineViewProps> = React.memo(
  function AcpTimelineView({
    sessionId,
    canvasId,
    activeCanvasId,
    activeCanvasName,
    engine,
    cwd,
    parentSessionId,
    hideEmptySpawnSource = false,
    runtime,
    mode,
    autoFocusInput = false,
    scrollTestId,
    scrollClassName,
    inputPlaceholderOverride,
    sendBtnLabelOverride,
    emptyStateContent,
    composerPrefix,
    draftValue,
    onDraftChange,
    focusInputNonce = 0,
    onSendPrompt,
    onCancelTurn,
    onRespondPermission,
    onRunQueuedPrompt,
    onRemoveQueuedPrompt,
  }) {
    const { resolvedLocale, t } = useI18n();
    const isDevMode = useDeveloperMode();
    const s = (t ?? getDictionary()).acpSession;
    const [internalDraft, setInternalDraft] = useState('');
    const draft = draftValue !== undefined ? draftValue : internalDraft;
    const setDraft = useCallback(
      (next: string) => {
        if (onDraftChange) {
          onDraftChange(next);
        } else {
          setInternalDraft(next);
        }
      },
      [onDraftChange],
    );
    const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
    const inputRef = useRef<HTMLTextAreaElement | null>(null);
    const isComposingRef = useRef(false);
    const prevComposerSessionRef = useRef(sessionId);
    const lastComposerWidthRef = useRef(0);

    const prevBlocksSessionRef = useRef<string>(sessionId);
    const prevBlocksRef = useRef<readonly AcpDisplayBlock[]>([]);
    const prevSettledRef = useRef<readonly AcpDisplayBlock[]>([]);

    const onRespondPermissionRef = useRef(onRespondPermission);
    onRespondPermissionRef.current = onRespondPermission;

    const engineMeta = useMemo(
      () => getAcpEngineMeta(engine, resolvedLocale),
      [engine, resolvedLocale],
    );
    const dirName = useMemo(() => extractCwdName(cwd), [cwd]);

    const blocks = useMemo(() => {
      if (prevBlocksSessionRef.current !== sessionId) {
        prevBlocksSessionRef.current = sessionId;
        prevBlocksRef.current = [];
        prevSettledRef.current = [];
      }
      const grouped = groupTimelineItems(runtime.items, resolvedLocale);
      const stabilized = stabilizeDisplayBlocks(prevBlocksRef.current, grouped);
      prevBlocksRef.current = stabilized;
      return stabilized;
    }, [resolvedLocale, runtime.items, sessionId]);

    const hasPendingPermission = useMemo(
      () => getPendingPermissions(runtime).length > 0,
      [runtime],
    );

    const lastBlock = blocks[blocks.length - 1];
    const tailContentSignature = lastBlock
      ? `${blocks.length}:${lastBlock.id}:${
          lastBlock.kind === 'assistant' || lastBlock.kind === 'thought_group'
            ? lastBlock.text.length
            : lastBlock.kind === 'tool_group'
              ? `${lastBlock.steps.length}:${lastBlock.summaryText}:${lastBlock.isRunning}:${lastBlock.hasFailure}`
              : lastBlock.kind === 'permission'
                ? (lastBlock.resolution ?? 'pending')
                : lastBlock.ts
        }:${runtime.status}`
      : `0:${runtime.status}`;

    const scroll = useAcpTimelineScroll({
      sessionId,
      mode,
      blocks,
      tailContentSignature,
    });

    const { settledBlocks, activeBlock } = useMemo(() => {
      if (scroll.isVirtualized) {
        return { settledBlocks: [] as readonly AcpDisplayBlock[], activeBlock: null };
      }
      const next = partitionTimelineBlocks(scroll.renderedBlocks, prevSettledRef.current);
      prevSettledRef.current = next.settledBlocks;
      return next;
    }, [scroll.isVirtualized, scroll.renderedBlocks]);

    useEffect(() => {
      if (autoFocusInput || focusInputNonce > 0) {
        inputRef.current?.focus();
      }
    }, [autoFocusInput, focusInputNonce]);

    useEffect(() => {
      if (prevComposerSessionRef.current !== sessionId) {
        prevComposerSessionRef.current = sessionId;
        isComposingRef.current = false;
        if (draftValue === undefined) {
          setInternalDraft('');
        }
      }
    }, [draftValue, sessionId]);

    const syncComposerHeight = useCallback(() => {
      const el = inputRef.current;
      if (!el) return;
      if (!el.value) {
        el.style.height = '';
        el.scrollTop = 0;
        return;
      }
      const prevScrollTop = el.scrollTop;
      el.style.height = 'auto';
      const computed = typeof window !== 'undefined' ? window.getComputedStyle(el) : null;
      const borderTopPx = computed ? Number.parseFloat(computed.borderTopWidth) || 0 : 0;
      const borderBottomPx = computed ? Number.parseFloat(computed.borderBottomWidth) || 0 : 0;
      const cssMaxHeight = computed ? Number.parseFloat(computed.maxHeight) : Number.NaN;
      const maxHeightPx =
        Number.isFinite(cssMaxHeight) && cssMaxHeight > 0
          ? cssMaxHeight
          : ACP_COMPOSER_MAX_HEIGHT_PX[mode];
      el.style.height = computeComposerTargetHeightPx({
        value: el.value,
        scrollHeight: el.scrollHeight,
        borderTopPx,
        borderBottomPx,
        maxHeightPx,
      });
      if (el.scrollHeight > el.clientHeight && el.scrollTop !== prevScrollTop) {
        el.scrollTop = prevScrollTop;
      }
    }, [mode]);

    useIsomorphicLayoutEffect(() => {
      syncComposerHeight();
    }, [draft, mode, sessionId, syncComposerHeight]);

    useEffect(() => {
      const el = inputRef.current;
      if (!el || typeof ResizeObserver === 'undefined') return;
      lastComposerWidthRef.current = el.clientWidth;
      const observer = new ResizeObserver(() => {
        const nextWidth = el.clientWidth;
        if (nextWidth > 0 && nextWidth !== lastComposerWidthRef.current) {
          lastComposerWidthRef.current = nextWidth;
          syncComposerHeight();
        }
      });
      observer.observe(el);
      return () => observer.disconnect();
    }, [syncComposerHeight]);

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

    const handleRespondPermission = useCallback(
      (sid: string, requestId: string, decision: AcpPermissionDecision) => {
        void onRespondPermissionRef.current(sid, requestId, decision);
      },
      [],
    );

    const submitDraft = useCallback(() => {
      const clean = draft.trim();
      if (!clean) return;
      setDraft('');
      scroll.scrollToBottom({ smooth: false });
      void onSendPrompt(sessionId, clean);
    }, [draft, onSendPrompt, scroll, sessionId, setDraft]);

    const handleSubmit = (e: React.FormEvent) => {
      e.preventDefault();
      submitDraft();
    };

    const handleComposerKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (shouldSubmitComposerKeyDown(e, isComposingRef.current)) {
        e.preventDefault();
        submitDraft();
      }
    };

    const handleComposerWheel = (e: React.WheelEvent<HTMLTextAreaElement>) => {
      if (
        shouldStopComposerWheelPropagation({
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          scrollHeight: e.currentTarget.scrollHeight,
          clientHeight: e.currentTarget.clientHeight,
        })
      ) {
        e.stopPropagation();
      }
    };

    const isRunning = runtime.status === 'running';
    const isWaiting = runtime.status === 'waiting';
    const inputPlaceholder =
      inputPlaceholderOverride ??
      (isRunning
        ? s.placeholderRunning
        : isWaiting
          ? hasPendingPermission
            ? s.placeholderPermission
            : s.placeholderWaiting
          : s.placeholderIdle(engineMeta.shortLabel));

    const submitLabel =
      sendBtnLabelOverride && !isRunning && !isWaiting
        ? sendBtnLabelOverride
        : isRunning
          ? s.submitQueue
          : isWaiting
            ? s.submitReply
            : s.submitSend;

    const scrollClassNames = [
      'acp-timeline-scroll',
      `is-${mode}-mode`,
      scrollClassName ?? '',
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <div
        className="acp-card-body"
        onPointerDown={(e) => {
          if (!e.shiftKey) {
            e.stopPropagation();
          }
        }}
      >
        <div className="acp-timeline-viewport">
          <div
            ref={scroll.scrollRef}
            className={scrollClassNames}
            data-testid={scrollTestId}
            data-timeline-mode={mode}
            data-virtualized={scroll.isVirtualized ? 'true' : 'false'}
            data-sticky-bottom={scroll.isStickyBottom ? 'true' : 'false'}
            data-hidden-count={scroll.hiddenCount}
            onScroll={scroll.handleScroll}
            onWheel={(e) => {
              scroll.handleWheel(e);
              if (!e.ctrlKey && !e.metaKey) {
                e.stopPropagation();
              }
            }}
          >
            {blocks.length === 0 ? (
              emptyStateContent ? (
                <>{emptyStateContent}</>
              ) : (
                <div className="acp-timeline-empty">
                  <strong>
                    {engineMeta.label} · {dirName}
                  </strong>
                  <span>{s.emptyHint}</span>
                  {parentSessionId && !hideEmptySpawnSource && (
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
                      <code>acp_list / acp_read</code>
                    </div>
                  )}
                </div>
              )
            ) : scroll.isVirtualized ? (
              <div
                ref={scroll.virtualListRef}
                className="acp-virtual-list"
                style={{
                  paddingTop: scroll.virtualRange.topSpacerHeight,
                  paddingBottom: scroll.virtualRange.bottomSpacerHeight,
                }}
              >
                {scroll.renderedBlocks.map((block, offsetIdx) => {
                  const globalIndex = scroll.virtualRange.startIndex + offsetIdx;
                  return (
                    <AcpTimelineBlock
                      key={block.id}
                      block={block}
                      sessionId={sessionId}
                      mode={mode}
                      expanded={expandedIds.has(block.id)}
                      isActiveStreaming={isRunning && globalIndex === blocks.length - 1}
                      blockIndex={globalIndex}
                      labels={s}
                      locale={resolvedLocale}
                      onToggleGroup={toggleGroup}
                      onRespondPermission={handleRespondPermission}
                    />
                  );
                })}
              </div>
            ) : (
              <>
                {scroll.isCardMode && scroll.hiddenCount > 0 && (
                  <div className="acp-load-earlier-wrap">
                    <button
                      type="button"
                      className="acp-load-earlier-btn"
                      data-testid="acp-load-earlier-btn"
                      data-hidden-count={scroll.hiddenCount}
                      data-batch-count={scroll.nextBatchCount}
                      title={s.loadEarlierTitle(scroll.hiddenCount)}
                      onClick={scroll.handleLoadEarlier}
                    >
                      {s.loadEarlierBtn(scroll.nextBatchCount)}
                    </button>
                  </div>
                )}

                <AcpTimelineHistoryList
                  blocks={settledBlocks}
                  sessionId={sessionId}
                  mode={mode}
                  expandedIds={expandedIds}
                  labels={s}
                  locale={resolvedLocale}
                  onToggleGroup={toggleGroup}
                  onRespondPermission={handleRespondPermission}
                />

                {activeBlock && (
                  <AcpTimelineBlock
                    key={activeBlock.id}
                    block={activeBlock}
                    sessionId={sessionId}
                    mode={mode}
                    expanded={expandedIds.has(activeBlock.id)}
                    isActiveStreaming={isRunning}
                    labels={s}
                    locale={resolvedLocale}
                    onToggleGroup={toggleGroup}
                    onRespondPermission={handleRespondPermission}
                  />
                )}
              </>
            )}
          </div>

          {scroll.showScrollToBottom && (
            <button
              type="button"
              className={`acp-scroll-bottom-btn ${scroll.hasUnreadBelow ? 'has-unread' : ''}`}
              data-testid="acp-scroll-bottom-btn"
              title={s.scrollToBottomTitle}
              onClick={() => scroll.scrollToBottom({ smooth: true })}
            >
              {s.scrollToBottomBtn}
            </button>
          )}
        </div>

        <div className="acp-composer-wrap">
          {composerPrefix}
          {runtime.queuedPrompts.length > 0 && (
            <div className="acp-queue-list" aria-label={s.queueAria}>
              {runtime.queuedPrompts.map((queued, idx) => {
                const cleanQueued = stripInjectedAcpPromptContext(queued);
                const queuedSource = runtime.queuedPromptSources?.[idx] ?? null;
                const queuedSourceLabel = formatDispatchSourceLabel(queuedSource, resolvedLocale);
                return (
                  <div key={`${idx}-${cleanQueued.slice(0, 12)}`} className="acp-queue-item">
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
                    <span className="acp-queue-text" title={cleanQueued}>
                      {cleanQueued}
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
            <textarea
              ref={inputRef}
              rows={1}
              className="acp-composer-input"
              data-composer-mode={mode}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleComposerKeyDown}
              onCompositionStart={() => {
                isComposingRef.current = true;
              }}
              onCompositionEnd={() => {
                isComposingRef.current = false;
              }}
              onWheel={handleComposerWheel}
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
  },
);
