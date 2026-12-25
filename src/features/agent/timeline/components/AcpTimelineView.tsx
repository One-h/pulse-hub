import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AcpPermissionDecision, AcpPromptAttachment, AcpPromptCapabilities } from '@contracts';
import {
  ACP_COMPOSER_MAX_HEIGHT_PX,
  computeComposerTargetHeightPx,
  shouldStopComposerWheelPropagation,
  shouldSubmitComposerKeyDown,
} from '../../composer/model/acpComposer';
import {
  ACP_TIMELINE_PAGE_LIMIT,
  extractCwdName,
  formatDispatchSourceLabel,
  getAcpEngineMeta,
  getPendingPermissions,
  groupTimelineItems,
  type AcpDisplayBlock,
  type AcpSessionRuntimeState,
} from '../model/acpSessionTimeline';
import {
  partitionTimelineBlocks,
  stabilizeDisplayBlocks,
} from '../model/acpTimelineWindow';
import type {
  ResolvedTimelineArtifact,
  ResolveTimelineArtifactFn,
} from '../model/acpTimelineArtifactLink';
import { useAcpComposerAttachments } from '../../composer/hooks/useAcpComposerAttachments';
import { useAcpContextComposer } from '../../composer/hooks/useAcpContextComposer';
import { buildCanvasContextWirePrompt } from '../../composer/model/canvasContextPacker';
import type { CanvasMentionCandidate } from '../../composer/model/canvasContextChips';
import type { RunQueuedPromptOptions } from '../../session/model/acpTypes';
import { useAcpTimelineScroll } from '../hooks/useAcpTimelineScroll';
import { getDictionary, useI18n } from '@shared/i18n';
import { useDeveloperMode } from '@shared/lib/developerMode';
import { stripInjectedAcpPromptContext } from '../../model/agentConfig';
import { AcpAttachmentPreviewBar } from '../../composer/components/AcpAttachmentPreviewBar';
import { AcpContextChipsBar } from '../../composer/components/AcpContextChipsBar';
import { AcpMentionMenu } from '../../composer/components/AcpMentionMenu';
import { AcpImageLightbox, type AcpImageLightboxState } from './AcpTimelineAttachments';
import { AcpTimelineBlock, AcpTimelineHistoryList } from './AcpTimelineBlock';
import { InfoTip } from '@shared/ui/InfoTip';
import '../../composer/components/acp-attachments.css';
import './acp-drawer-timeline.css';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export interface AcpTimelineViewProps {
  sessionId: string;
  canvasId?: string;
  activeCanvasId?: string;
  activeCanvasName?: string;
  engine: string;
  cwd: string;
  promptCapabilities?: AcpPromptCapabilities | null;
  parentSessionId?: string | null;
  systemPrompt?: string | null;
  autoDeliverArtifacts?: boolean;
  mentionCandidatesOverride?: readonly CanvasMentionCandidate[];
  hideEmptySpawnSource?: boolean;
  runtime: AcpSessionRuntimeState;
  mode: 'card' | 'focus' | 'drawer';
  offscreenCulled?: boolean;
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
  onSendPrompt: (
    sessionId: string,
    text: string,
    attachments?: AcpPromptAttachment[],
    wireText?: string,
  ) => void | Promise<void>;
  onCancelTurn: (sessionId: string) => void | Promise<void>;
  onRespondPermission: (
    sessionId: string,
    requestId: string,
    decision: AcpPermissionDecision,
  ) => void | Promise<void>;
  onRunQueuedPrompt?: (
    sessionId: string,
    index: number,
    options?: RunQueuedPromptOptions,
  ) => void | Promise<void>;
  onRemoveQueuedPrompt: (sessionId: string, index: number) => void;
  onLoadEarlierHistory?: (sessionId: string) => void | Promise<void>;
  resolveTimelineArtifact?: ResolveTimelineArtifactFn;
  onLocateTimelineArtifact?: (resolved: ResolvedTimelineArtifact) => void | Promise<void>;
}

export const AcpTimelineView: React.FC<AcpTimelineViewProps> = React.memo(
  function AcpTimelineView({
    sessionId,
    canvasId,
    activeCanvasId,
    activeCanvasName,
    engine,
    cwd,
    promptCapabilities,
    parentSessionId,
    systemPrompt,
    autoDeliverArtifacts,
    mentionCandidatesOverride,
    hideEmptySpawnSource = false,
    runtime,
    mode,
    offscreenCulled = false,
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
    onLoadEarlierHistory,
    resolveTimelineArtifact,
    onLocateTimelineArtifact,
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
    const [lightbox, setLightbox] = useState<AcpImageLightboxState | null>(null);
    const [forceRunBusyKey, setForceRunBusyKey] = useState<string | null>(null);
    const forceRunBusyRef = useRef(false);
    const forceRunTimerRef = useRef<number | null>(null);
    const forceRunBaselineUserCountRef = useRef(0);
    const handleOpenImageLightbox = useCallback(
      (attachment: AcpPromptAttachment, url: string) => {
        setLightbox({ attachment, url });
      },
      [],
    );
    const handleCloseImageLightbox = useCallback(() => {
      setLightbox(null);
    }, []);
    const containerRef = useRef<HTMLDivElement | null>(null);
    const composerWrapRef = useRef<HTMLDivElement | null>(null);
    const inputRef = useRef<HTMLTextAreaElement | null>(null);
    const isComposingRef = useRef(false);
    const prevComposerSessionRef = useRef(sessionId);
    const lastComposerWidthRef = useRef(0);

    const composerAttachments = useAcpComposerAttachments({
      sessionId,
      cwd,
      locale: resolvedLocale,
      containerRef,
    });
    const resolvedActiveCanvasId = activeCanvasId ?? canvasId ?? 'default';
    const contextComposer = useAcpContextComposer({
      sessionId,
      activeCanvasId: resolvedActiveCanvasId,
      activeCanvasName,
      draft,
      locale: resolvedLocale,
      inputRef,
      setDraft,
      mentionCandidatesOverride,
    });
    const submittingContextRef = useRef(false);

    const prevBlocksSessionRef = useRef<string>(sessionId);
    const prevBlocksRef = useRef<readonly AcpDisplayBlock[]>([]);
    const prevSettledRef = useRef<readonly AcpDisplayBlock[]>([]);

    const onRespondPermissionRef = useRef(onRespondPermission);
    onRespondPermissionRef.current = onRespondPermission;
    const onLocateTimelineArtifactRef = useRef(onLocateTimelineArtifact);
    onLocateTimelineArtifactRef.current = onLocateTimelineArtifact;
    const handleLocateTimelineArtifact = useMemo(() => {
      if (!onLocateTimelineArtifact) return undefined;
      return (resolved: ResolvedTimelineArtifact) => {
        void onLocateTimelineArtifactRef.current?.(resolved);
      };
    }, [onLocateTimelineArtifact]);

    const engineMeta = useMemo(
      () => getAcpEngineMeta(engine, resolvedLocale),
      [engine, resolvedLocale],
    );
    const dirName = useMemo(() => extractCwdName(cwd), [cwd]);

    const isRunning = runtime.status === 'running';
    const isWaiting = runtime.status === 'waiting';
    const userMessageCount = useMemo(
      () => runtime.items.reduce((acc, item) => (item.kind === 'user' ? acc + 1 : acc), 0),
      [runtime.items],
    );

    const blocks = useMemo(() => {
      if (prevBlocksSessionRef.current !== sessionId) {
        prevBlocksSessionRef.current = sessionId;
        prevBlocksRef.current = [];
        prevSettledRef.current = [];
      }
      const grouped = groupTimelineItems(runtime.items, resolvedLocale, {
        isSessionRunning: isRunning,
      });
      const stabilized = stabilizeDisplayBlocks(prevBlocksRef.current, grouped);
      prevBlocksRef.current = stabilized;
      return stabilized;
    }, [isRunning, resolvedLocale, runtime.items, sessionId]);

    const hasPendingPermission = useMemo(
      () => getPendingPermissions(runtime).length > 0,
      [runtime],
    );

    const lastBlock = blocks[blocks.length - 1];
    let tailDetailSig: string | number = '';
    if (lastBlock) {
      if (lastBlock.kind === 'assistant') {
        tailDetailSig = lastBlock.text.length;
      } else if (lastBlock.kind === 'process_group') {
        const lastEntry = lastBlock.entries[lastBlock.entries.length - 1];
        const entryTail = lastEntry
          ? lastEntry.kind === 'thought'
            ? lastEntry.text.length
            : lastEntry.kind === 'tool'
              ? `${lastEntry.status}:${lastEntry.detail?.length ?? 0}`
              : (lastEntry.resolution ?? '')
          : 0;
        tailDetailSig = `${lastBlock.entries.length}:${lastBlock.thoughtCount}:${lastBlock.toolCount}:${lastBlock.failedToolCount}:${lastBlock.summaryText}:${lastBlock.activePreview ?? ''}:${lastBlock.isRunning}:${lastBlock.hasFailure}:${entryTail}`;
      } else if (lastBlock.kind === 'permission') {
        tailDetailSig = lastBlock.resolution ?? 'pending';
      } else {
        tailDetailSig = lastBlock.ts;
      }
    }
    const tailContentSignature = lastBlock
      ? `${blocks.length}:${lastBlock.id}:${tailDetailSig}:${runtime.status}`
      : `0:${runtime.status}`;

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

    // Resize the composer textarea BEFORE timeline layout alignment runs so clearing a
    // multi-line draft shrinks the composer first and the scroll viewport measures its final height.
    useIsomorphicLayoutEffect(() => {
      syncComposerHeight();
    }, [draft, mode, sessionId, syncComposerHeight]);

    const scroll = useAcpTimelineScroll({
      sessionId,
      mode,
      blocks,
      tailContentSignature,
      offscreenCulled,
    });
    const { prepareLoadEarlierHistory } = scroll;
    const handleClickLoadEarlierHistory = useCallback(() => {
      if (!onLoadEarlierHistory) return;
      prepareLoadEarlierHistory();
      void onLoadEarlierHistory(sessionId);
    }, [onLoadEarlierHistory, prepareLoadEarlierHistory, sessionId]);

    const { settledBlocks, activeBlock } = useMemo(() => {
      if (scroll.isVirtualized) {
        return { settledBlocks: [] as readonly AcpDisplayBlock[], activeBlock: null };
      }
      const next = partitionTimelineBlocks(scroll.renderedBlocks, prevSettledRef.current);
      prevSettledRef.current = next.settledBlocks;
      return next;
    }, [scroll.isVirtualized, scroll.renderedBlocks]);

    useEffect(() => {
      if (!autoFocusInput && focusInputNonce <= 0) return;
      const focusEl = () => {
        const el = inputRef.current;
        if (!el || !el.isConnected) return;
        try {
          el.focus({ preventScroll: true });
        } catch {
          el.focus();
        }
      };
      focusEl();
      if (
        focusInputNonce <= 0 ||
        typeof window === 'undefined' ||
        typeof window.requestAnimationFrame !== 'function'
      ) {
        return;
      }
      const frameId = window.requestAnimationFrame(() => {
        if (inputRef.current && document.activeElement !== inputRef.current) {
          focusEl();
        }
      });
      return () => window.cancelAnimationFrame(frameId);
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

    const clearForceRunBusy = useCallback(() => {
      if (forceRunTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(forceRunTimerRef.current);
        forceRunTimerRef.current = null;
      }
      forceRunBusyRef.current = false;
      setForceRunBusyKey(null);
    }, []);

    useEffect(() => {
      clearForceRunBusy();
    }, [clearForceRunBusy, sessionId]);

    useEffect(() => {
      return () => {
        if (forceRunTimerRef.current !== null && typeof window !== 'undefined') {
          window.clearTimeout(forceRunTimerRef.current);
          forceRunTimerRef.current = null;
        }
      };
    }, []);

    useEffect(() => {
      if (forceRunBusyKey === null) return;
      if (userMessageCount > forceRunBaselineUserCountRef.current) {
        clearForceRunBusy();
        scroll.scrollToBottom({ smooth: false });
        return;
      }
      if (!isRunning || runtime.queuedPrompts.length === 0) {
        clearForceRunBusy();
      }
    }, [
      clearForceRunBusy,
      forceRunBusyKey,
      isRunning,
      runtime.queuedPrompts.length,
      scroll,
      userMessageCount,
    ]);

    const handleForceRunQueued = useCallback(
      async (idx: number, itemKey: string) => {
        if (!onRunQueuedPrompt || !isRunning || forceRunBusyRef.current) return;
        forceRunBusyRef.current = true;
        forceRunBaselineUserCountRef.current = userMessageCount;
        setForceRunBusyKey(itemKey);
        scroll.scrollToBottom({ smooth: false });
        try {
          await Promise.resolve(onRunQueuedPrompt(sessionId, idx, { force: true }));
        } catch {
          clearForceRunBusy();
          return;
        }
        if (forceRunBusyRef.current && typeof window !== 'undefined') {
          if (forceRunTimerRef.current !== null) {
            window.clearTimeout(forceRunTimerRef.current);
          }
          forceRunTimerRef.current = window.setTimeout(() => {
            forceRunTimerRef.current = null;
            forceRunBusyRef.current = false;
            setForceRunBusyKey(null);
          }, 1800);
        }
      },
      [clearForceRunBusy, isRunning, onRunQueuedPrompt, scroll, sessionId, userMessageCount],
    );

    const handleRespondPermission = useCallback(
      (sid: string, requestId: string, decision: AcpPermissionDecision) => {
        void onRespondPermissionRef.current(sid, requestId, decision);
      },
      [],
    );

    const submitDraft = useCallback(async () => {
      const clean = draft.trim();
      const pending = composerAttachments.attachments;
      if ((!clean && pending.length === 0) || submittingContextRef.current) return;
      const hasContextChips = contextComposer.chips.length > 0;
      setDraft('');
      composerAttachments.clearAttachments();
      scroll.scrollToBottom({ smooth: false });

      if (!hasContextChips) {
        void onSendPrompt(sessionId, clean, pending.length > 0 ? pending : undefined);
        return;
      }

      submittingContextRef.current = true;
      try {
        const prepared = await contextComposer.preparePromptWithContext(clean);
        let wireText: string | undefined;
        if (prepared.contextBlock) {
          if (mode === 'drawer') {
            wireText = prepared.contextBlock;
          } else {
            const hasPriorUserTurn = runtime.items.some((item) => item.kind === 'user');
            wireText = buildCanvasContextWirePrompt({
              instruction: clean,
              contextBlock: prepared.contextBlock,
              acpContext: {
                activeCanvasId: resolvedActiveCanvasId,
                canvasId: canvasId ?? resolvedActiveCanvasId,
                activeCanvasName,
                sessionId,
                systemPrompt: hasPriorUserTurn ? null : systemPrompt,
                autoDeliverArtifacts: hasPriorUserTurn ? false : Boolean(autoDeliverArtifacts),
                locale: resolvedLocale,
              },
              includeBaseHeader: true,
            });
          }
        }
        void onSendPrompt(
          sessionId,
          prepared.displayText,
          pending.length > 0 ? pending : undefined,
          wireText,
        );
      } finally {
        submittingContextRef.current = false;
      }
    }, [
      activeCanvasName,
      autoDeliverArtifacts,
      canvasId,
      composerAttachments,
      contextComposer,
      draft,
      mode,
      onSendPrompt,
      resolvedActiveCanvasId,
      resolvedLocale,
      runtime.items,
      scroll,
      sessionId,
      setDraft,
      systemPrompt,
    ]);

    const handleSubmit = (e: React.FormEvent) => {
      e.preventDefault();
      void submitDraft();
    };

    const handleComposerKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (contextComposer.handleMentionKeyDown(e, isComposingRef.current)) {
        return;
      }
      if (shouldSubmitComposerKeyDown(e, isComposingRef.current)) {
        e.preventDefault();
        void submitDraft();
      }
    };

    const handleComposerKeyUp = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (
        e.key === 'ArrowUp' ||
        e.key === 'ArrowDown' ||
        e.key === 'Enter' ||
        e.key === 'Tab' ||
        e.key === 'Escape'
      ) {
        return;
      }
      if (
        e.key === 'ArrowLeft' ||
        e.key === 'ArrowRight' ||
        e.key === 'Home' ||
        e.key === 'End'
      ) {
        contextComposer.handleComposerClickOrSelect();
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

    const showLoadEarlierHistory =
      Boolean(onLoadEarlierHistory) &&
      Boolean(runtime.hasMoreHistory) &&
      (!scroll.isCardMode || scroll.hiddenCount === 0);
    const earlierHistoryRemaining = Math.max(
      1,
      (runtime.totalTimelineCount ?? runtime.items.length + ACP_TIMELINE_PAGE_LIMIT) -
        runtime.items.length,
    );
    const earlierHistoryBatch = Math.min(ACP_TIMELINE_PAGE_LIMIT, earlierHistoryRemaining);

    const scrollClassNames = [
      'acp-timeline-scroll',
      `is-${mode}-mode`,
      scrollClassName ?? '',
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <div
        ref={containerRef}
        className={`acp-card-body ${composerAttachments.isDragOver ? 'is-file-drag-over' : ''}${contextComposer.isContextDragOver ? ' is-context-drag-over' : ''}`}
        data-acp-drop-session={sessionId}
        data-drag-active={
          composerAttachments.isDragOver || contextComposer.isContextDragOver ? 'true' : 'false'
        }
        onDragEnter={(e) => {
          contextComposer.handleContextDragEnter(e);
          composerAttachments.handleDragEnter(e);
        }}
        onDragOver={(e) => {
          contextComposer.handleContextDragOver(e);
          composerAttachments.handleDragOver(e);
        }}
        onDragLeave={(e) => {
          contextComposer.handleContextDragLeave(e);
          composerAttachments.handleDragLeave(e);
        }}
        onDrop={(e) => {
          contextComposer.handleContextDrop(e);
          composerAttachments.handleDrop(e);
        }}
        onPointerDown={(e) => {
          if (!e.shiftKey) {
            e.stopPropagation();
          }
        }}
      >
        {composerAttachments.isDragOver && (
          <div className="acp-drop-overlay" data-testid="acp-drop-overlay" aria-hidden="true">
            <span className="acp-drop-overlay-pill">📎 {s.attachDropHint}</span>
          </div>
        )}
        {!composerAttachments.isDragOver && contextComposer.isContextDragOver && (
          <div
            className="acp-drop-overlay is-context-drop"
            data-testid="acp-context-drop-overlay"
            aria-hidden="true"
          >
            <span className="acp-drop-overlay-pill">✦ {t.contextFeed.dropHint}</span>
          </div>
        )}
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
            ) : (
              <div ref={scroll.contentRef} className="acp-timeline-content">
                {scroll.isVirtualized ? (
                  <>
                    {showLoadEarlierHistory && onLoadEarlierHistory && (
                      <div className="acp-load-earlier-wrap">
                        <button
                          type="button"
                          className="acp-load-earlier-btn"
                          data-testid="acp-load-earlier-history-btn"
                          data-remaining-count={earlierHistoryRemaining}
                          disabled={Boolean(runtime.loadingEarlierHistory)}
                          title={s.loadEarlierTitle(earlierHistoryRemaining)}
                          onClick={handleClickLoadEarlierHistory}
                        >
                          {runtime.loadingEarlierHistory
                            ? s.loadingEarlierBtn
                            : s.loadEarlierBtn(earlierHistoryBatch)}
                        </button>
                      </div>
                    )}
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
                            onOpenImageLightbox={handleOpenImageLightbox}
                            resolveTimelineArtifact={resolveTimelineArtifact}
                            onLocateTimelineArtifact={handleLocateTimelineArtifact}
                          />
                        );
                      })}
                    </div>
                  </>
                ) : (
                  <>
                    {showLoadEarlierHistory && onLoadEarlierHistory && (
                      <div className="acp-load-earlier-wrap">
                        <button
                          type="button"
                          className="acp-load-earlier-btn"
                          data-testid="acp-load-earlier-history-btn"
                          data-remaining-count={earlierHistoryRemaining}
                          disabled={Boolean(runtime.loadingEarlierHistory)}
                          title={s.loadEarlierTitle(earlierHistoryRemaining)}
                          onClick={handleClickLoadEarlierHistory}
                        >
                          {runtime.loadingEarlierHistory
                            ? s.loadingEarlierBtn
                            : s.loadEarlierBtn(earlierHistoryBatch)}
                        </button>
                      </div>
                    )}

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
                      onOpenImageLightbox={handleOpenImageLightbox}
                      resolveTimelineArtifact={resolveTimelineArtifact}
                      onLocateTimelineArtifact={handleLocateTimelineArtifact}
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
                        onOpenImageLightbox={handleOpenImageLightbox}
                        resolveTimelineArtifact={resolveTimelineArtifact}
                        onLocateTimelineArtifact={handleLocateTimelineArtifact}
                      />
                    )}
                  </>
                )}
              </div>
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

        <div ref={composerWrapRef} className="acp-composer-wrap">
          {contextComposer.activeMention && (
            <AcpMentionMenu
              sessionId={sessionId}
              anchorRef={composerWrapRef}
              candidates={contextComposer.filteredCandidates}
              activeIndex={contextComposer.activeIndex}
              attachedKeys={contextComposer.attachedKeys}
              onHoverIndex={contextComposer.setActiveIndex}
              onSelect={contextComposer.handleSelectMention}
            />
          )}
          {composerPrefix}
          {runtime.queuedPrompts.length > 0 && (
            <div className="acp-queue-list" aria-label={s.queueAria}>
              {runtime.queuedPrompts.map((queued, idx) => {
                const cleanQueued = stripInjectedAcpPromptContext(queued);
                const queuedSource = runtime.queuedPromptSources?.[idx] ?? null;
                const queuedSourceLabel = formatDispatchSourceLabel(queuedSource, resolvedLocale);
                const queuedAttachments = runtime.queuedPromptAttachments?.[idx] ?? null;
                const queuedAttachmentCount = queuedAttachments?.length ?? 0;
                const queueDisplayText =
                  cleanQueued ||
                  (queuedAttachments ? queuedAttachments.map((a) => a.name).join(', ') : '');
                const itemKey = `${sessionId}:${idx}:${queueDisplayText.slice(0, 24)}`;
                const isForceRunBusy = forceRunBusyKey !== null;
                const isThisForceSwitching = forceRunBusyKey === itemKey;
                return (
                  <div
                    key={`${idx}-${queueDisplayText.slice(0, 12)}`}
                    className={`acp-queue-item${isThisForceSwitching ? ' is-force-switching' : ''}`}
                    data-testid="acp-queue-item"
                  >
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
                    {queuedAttachmentCount > 0 && (
                      <span
                        className="acp-queue-attachments"
                        data-testid="acp-queue-attachments"
                        data-attachment-count={queuedAttachmentCount}
                      >
                        📎 {s.attachQueueCount(queuedAttachmentCount)}
                      </span>
                    )}
                    <span className="acp-queue-text" title={queueDisplayText}>
                      {queueDisplayText}
                    </span>
                    {!isRunning && onRunQueuedPrompt && (
                      <button
                        type="button"
                        className="acp-queue-run"
                        data-testid="acp-queue-run"
                        title={s.runQueuedTitle}
                        onClick={() => {
                          scroll.scrollToBottom({ smooth: false });
                          void onRunQueuedPrompt(sessionId, idx);
                        }}
                      >
                        ▶
                      </button>
                    )}
                    {isRunning && onRunQueuedPrompt && (
                      <button
                        type="button"
                        className={`acp-queue-force-run${isThisForceSwitching ? ' is-switching' : ''}`}
                        data-testid="acp-queue-force-run"
                        data-queue-index={idx}
                        data-force-switching={isThisForceSwitching ? 'true' : undefined}
                        disabled={isForceRunBusy}
                        title={s.forceRunQueuedTitle}
                        aria-label={s.forceRunQueuedTitle}
                        onClick={() => void handleForceRunQueued(idx, itemKey)}
                      >
                        <span className="acp-queue-force-run-icon" aria-hidden="true">
                          ⚡
                        </span>
                        <span>
                          {isThisForceSwitching ? s.forceRunQueuedBusyBtn : s.forceRunQueuedBtn}
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="acp-queue-remove"
                      title={s.removeQueuedTitle}
                      disabled={isThisForceSwitching}
                      onClick={() => onRemoveQueuedPrompt(sessionId, idx)}
                    >
                      ✕
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          <AcpContextChipsBar
            chips={contextComposer.chips}
            skippedBlockedNames={contextComposer.skippedBlockedNames}
            onRemoveChip={contextComposer.handleRemoveChip}
            onClearAll={contextComposer.handleClearAllChips}
          />

          {contextComposer.noticeMessage && (
            <div
              className="acp-attachment-error-banner"
              data-testid="acp-context-notice"
              role="status"
            >
              <span>{contextComposer.noticeMessage}</span>
              <button
                type="button"
                className="acp-attachment-error-dismiss"
                data-testid="acp-context-notice-dismiss"
                onClick={contextComposer.clearNotice}
              >
                ✕
              </button>
            </div>
          )}

          <AcpAttachmentPreviewBar
            attachments={composerAttachments.attachments}
            promptCapabilities={promptCapabilities}
            labels={s}
            locale={resolvedLocale}
            onRemove={composerAttachments.removeAttachment}
          />

          {composerAttachments.errorMessage && (
            <div
              className="acp-attachment-error-banner"
              data-testid="acp-attachment-error"
              role="alert"
            >
              <span>{composerAttachments.errorMessage}</span>
              <button
                type="button"
                className="acp-attachment-error-dismiss"
                data-testid="acp-attachment-error-dismiss"
                onClick={composerAttachments.clearError}
              >
                ✕
              </button>
            </div>
          )}

          <form className="acp-composer-form" onSubmit={handleSubmit}>
            <input
              ref={composerAttachments.fileInputRef}
              type="file"
              multiple
              className="acp-attach-file-input"
              data-testid="acp-attach-file-input"
              tabIndex={-1}
              aria-hidden="true"
              onChange={composerAttachments.handleFileInputChange}
            />
            <button
              type="button"
              className="acp-attach-btn"
              data-testid="acp-attach-btn"
              title={s.attachBtnTitle}
              aria-label={s.attachBtnAria}
              onClick={() => void composerAttachments.handlePickAttachments()}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M21.44 11.05 12.25 20.24a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
              </svg>
            </button>
            <textarea
              ref={inputRef}
              rows={1}
              className="acp-composer-input"
              data-composer-mode={mode}
              value={draft}
              onChange={contextComposer.handleDraftChange}
              onClick={contextComposer.handleComposerClickOrSelect}
              onKeyDown={handleComposerKeyDown}
              onKeyUp={handleComposerKeyUp}
              onPaste={composerAttachments.handlePaste}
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
              disabled={!draft.trim() && composerAttachments.attachments.length === 0}
            >
              {submitLabel}
            </button>
          </form>
        </div>
        <AcpImageLightbox state={lightbox} labels={s} onClose={handleCloseImageLightbox} />
      </div>
    );
  },
);
