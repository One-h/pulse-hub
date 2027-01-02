import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { AcpDisplayBlock } from '../model/acpSessionTimeline';
import {
  ACP_CARD_WINDOW_DEFAULT,
  ACP_CARD_WINDOW_STEP,
  ACP_DEFAULT_VIRTUAL_VIEWPORT_HEIGHT,
  ACP_FOCUS_ITEM_GAP_PX,
  ACP_FOCUS_VIRTUALIZE_THRESHOLD,
  classifyTimelineScrollEvent,
  computePrependScrollTop,
  computeVirtualBottomAnchorRange,
  computeVirtualLayout,
  computeVirtualRange,
  isNearTimelineBottom,
  sliceTimelineWindow,
  type TimelineScrollSnapshot,
  type TimelineWindowSlice,
  type VirtualTimelineLayout,
  type VirtualTimelineRange,
} from '../model/acpTimelineWindow';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const EMPTY_VIRTUAL_LAYOUT: VirtualTimelineLayout = {
  offsets: [],
  heights: [],
  totalHeight: 0,
};

const EMPTY_VIRTUAL_RANGE: VirtualTimelineRange = {
  startIndex: 0,
  endIndex: -1,
  topSpacerHeight: 0,
  bottomSpacerHeight: 0,
};

export interface UseAcpTimelineScrollParams {
  sessionId: string;
  mode: 'card' | 'focus' | 'drawer';
  blocks: readonly AcpDisplayBlock[];
  tailContentSignature: string;
  offscreenCulled?: boolean;
}

export interface UseAcpTimelineScrollResult {
  scrollRef: React.RefObject<HTMLDivElement | null>;
  contentRef: React.RefObject<HTMLDivElement | null>;
  virtualListRef: React.RefObject<HTMLDivElement | null>;
  isCardMode: boolean;
  isVirtualized: boolean;
  renderedBlocks: readonly AcpDisplayBlock[];
  hiddenCount: number;
  nextBatchCount: number;
  virtualRange: VirtualTimelineRange;
  isStickyBottom: boolean;
  hasUnreadBelow: boolean;
  showScrollToBottom: boolean;
  handleScroll: () => void;
  handleWheel: (e: React.WheelEvent<HTMLDivElement>) => void;
  handleLoadEarlier: () => void;
  prepareLoadEarlierHistory: () => void;
  scrollToBottom: (options?: { smooth?: boolean }) => void;
}

function captureMetrics(el: HTMLDivElement): TimelineScrollSnapshot {
  return {
    scrollTop: el.scrollTop,
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
  };
}

export function useAcpTimelineScroll({
  sessionId,
  mode,
  blocks,
  tailContentSignature,
  offscreenCulled = false,
}: UseAcpTimelineScrollParams): UseAcpTimelineScrollResult {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const virtualListRef = useRef<HTMLDivElement | null>(null);

  const [prevSessionKey, setPrevSessionKey] = useState(`${sessionId}:${mode}`);
  const [prevTotalBlocks, setPrevTotalBlocks] = useState(blocks.length);
  const [prevFirstBlockId, setPrevFirstBlockId] = useState<string | null>(blocks[0]?.id ?? null);
  const [prevLastBlockId, setPrevLastBlockId] = useState<string | null>(
    blocks[blocks.length - 1]?.id ?? null,
  );
  const [expandedHistoryCount, setExpandedHistoryCount] = useState(0);
  const [tailPinOffset, setTailPinOffset] = useState(0);
  const [isStickyBottom, setIsStickyBottom] = useState(true);
  const [hasUnreadBelow, setHasUnreadBelow] = useState(false);
  const [viewportHeight, setViewportHeight] = useState(ACP_DEFAULT_VIRTUAL_VIEWPORT_HEIGHT);
  const [measureVersion, setMeasureVersion] = useState(0);
  const [virtualRangeState, setVirtualRangeState] = useState<{
    startIndex: number;
    endIndex: number;
  } | null>(null);

  const isStickyBottomRef = useRef(isStickyBottom);
  isStickyBottomRef.current = isStickyBottom;

  const blocksRef = useRef(blocks);
  blocksRef.current = blocks;

  const measuredHeightsRef = useRef<Map<string, number>>(new Map());
  const pendingPrependAnchorRef = useRef<{
    scrollTop: number;
    scrollHeight: number;
  } | null>(null);
  const pendingRemotePrependRef = useRef(false);
  const committedTimelineRef = useRef<{
    sessionKey: string;
    totalBlocks: number;
    firstId: string | null;
    lastId: string | null;
    wasShowingHead: boolean;
    isVirtualized: boolean;
    anchorBlockOffset: number;
  }>({
    sessionKey: `${sessionId}:${mode}`,
    totalBlocks: blocks.length,
    firstId: blocks[0]?.id ?? null,
    lastId: blocks[blocks.length - 1]?.id ?? null,
    wasShowingHead: mode !== 'card' || blocks.length <= ACP_CARD_WINDOW_DEFAULT,
    isVirtualized:
      (mode === 'focus' || mode === 'drawer') && blocks.length > ACP_FOCUS_VIRTUALIZE_THRESHOLD,
    anchorBlockOffset: 0,
  });
  const programmaticScrollRef = useRef<'instant' | 'smooth' | null>(null);
  const lastMetricsRef = useRef<TimelineScrollSnapshot | null>(null);
  const lastViewportWidthRef = useRef(0);
  const prevTailSignatureRef = useRef('');
  const instantFlagRafRef = useRef<number | null>(null);
  const bottomSettleRafRef = useRef<number | null>(null);
  const preservedScrollTopRef = useRef<number | null>(null);
  const offscreenCulledRef = useRef(offscreenCulled);
  offscreenCulledRef.current = offscreenCulled;
  const prevOffscreenCulledRef = useRef(offscreenCulled);

  const currentSessionKey = `${sessionId}:${mode}`;
  const currentFirstBlockId = blocks[0]?.id ?? null;
  const currentLastBlockId = blocks[blocks.length - 1]?.id ?? null;
  if (currentSessionKey !== prevSessionKey) {
    setPrevSessionKey(currentSessionKey);
    setPrevTotalBlocks(blocks.length);
    setPrevFirstBlockId(currentFirstBlockId);
    setPrevLastBlockId(currentLastBlockId);
    setExpandedHistoryCount(0);
    setTailPinOffset(0);
    setIsStickyBottom(true);
    setHasUnreadBelow(false);
    setVirtualRangeState(null);
  } else if (
    blocks.length !== prevTotalBlocks ||
    currentFirstBlockId !== prevFirstBlockId ||
    currentLastBlockId !== prevLastBlockId
  ) {
    const delta = blocks.length - prevTotalBlocks;
    const isPrepended =
      delta > 0 &&
      prevTotalBlocks > 0 &&
      prevFirstBlockId !== null &&
      currentFirstBlockId !== prevFirstBlockId &&
      (blocks.some((b, idx) => idx > 0 && b.id === prevFirstBlockId) ||
        (prevLastBlockId !== null &&
          blocks.some((b, idx) => idx >= prevTotalBlocks - 1 && b.id === prevLastBlockId)));

    setPrevTotalBlocks(blocks.length);
    setPrevFirstBlockId(currentFirstBlockId);
    setPrevLastBlockId(currentLastBlockId);

    if (isPrepended) {
      if (mode === 'card') {
        const currentEffectiveLimit =
          ACP_CARD_WINDOW_DEFAULT + expandedHistoryCount + tailPinOffset;
        if (prevTotalBlocks <= currentEffectiveLimit) {
          setExpandedHistoryCount((prev) => prev + delta);
        }
      }
    } else if (delta !== 0) {
      if (mode === 'card' && delta > 0 && !isStickyBottom && prevTotalBlocks > 0) {
        setTailPinOffset((prev) => prev + delta);
      } else if (blocks.length < prevTotalBlocks) {
        setTailPinOffset(0);
      }
    }
  }

  const cancelInstantFlagRaf = useCallback(() => {
    if (
      instantFlagRafRef.current !== null &&
      typeof window !== 'undefined' &&
      typeof window.cancelAnimationFrame === 'function'
    ) {
      window.cancelAnimationFrame(instantFlagRafRef.current);
    }
    instantFlagRafRef.current = null;
  }, []);

  const clearInstantScrollFlagNextFrame = useCallback(() => {
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      return;
    }
    cancelInstantFlagRaf();
    instantFlagRafRef.current = window.requestAnimationFrame(() => {
      instantFlagRafRef.current = null;
      if (programmaticScrollRef.current === 'instant') {
        programmaticScrollRef.current = null;
      }
    });
  }, [cancelInstantFlagRaf]);

  const cancelBottomSettle = useCallback(() => {
    if (
      bottomSettleRafRef.current !== null &&
      typeof window !== 'undefined' &&
      typeof window.cancelAnimationFrame === 'function'
    ) {
      window.cancelAnimationFrame(bottomSettleRafRef.current);
    }
    bottomSettleRafRef.current = null;
  }, []);

  const alignToBottomInstant = useCallback(
    (el: HTMLDivElement) => {
      const maxScrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
      if (Math.abs(el.scrollTop - maxScrollTop) > 0.5) {
        programmaticScrollRef.current = 'instant';
        el.scrollTop = el.scrollHeight;
        clearInstantScrollFlagNextFrame();
      }
      lastMetricsRef.current = captureMetrics(el);
    },
    [clearInstantScrollFlagNextFrame],
  );

  const scheduleBottomSettle = useCallback(
    (frames = 2) => {
      if (
        frames <= 0 ||
        typeof window === 'undefined' ||
        typeof window.requestAnimationFrame !== 'function'
      ) {
        return;
      }
      cancelBottomSettle();
      let remaining = frames;
      const step = () => {
        bottomSettleRafRef.current = null;
        const el = scrollRef.current;
        if (!el || !isStickyBottomRef.current || programmaticScrollRef.current === 'smooth') {
          return;
        }
        alignToBottomInstant(el);
        remaining -= 1;
        if (remaining > 0) {
          bottomSettleRafRef.current = window.requestAnimationFrame(step);
        }
      };
      bottomSettleRafRef.current = window.requestAnimationFrame(step);
    },
    [alignToBottomInstant, cancelBottomSettle],
  );

  useEffect(() => {
    measuredHeightsRef.current.clear();
    pendingPrependAnchorRef.current = null;
    pendingRemotePrependRef.current = false;
    programmaticScrollRef.current = null;
    lastMetricsRef.current = null;
    lastViewportWidthRef.current = 0;
    prevTailSignatureRef.current = '';
    preservedScrollTopRef.current = null;
    cancelInstantFlagRaf();
    cancelBottomSettle();
  }, [cancelBottomSettle, cancelInstantFlagRaf, sessionId, mode]);

  const isCardMode = mode === 'card';
  const hasBlocks = blocks.length > 0;
  const isVirtualized =
    (mode === 'focus' || mode === 'drawer') && blocks.length > ACP_FOCUS_VIRTUALIZE_THRESHOLD;
  const isVirtualizedRef = useRef(isVirtualized);
  isVirtualizedRef.current = isVirtualized;

  const windowSlice: TimelineWindowSlice<AcpDisplayBlock> = useMemo(() => {
    if (!isCardMode) {
      return {
        visibleBlocks: blocks,
        hiddenCount: 0,
        nextBatchCount: 0,
        startIndex: 0,
        totalCount: blocks.length,
      };
    }
    const effectiveLimit = ACP_CARD_WINDOW_DEFAULT + expandedHistoryCount + tailPinOffset;
    return sliceTimelineWindow(blocks, effectiveLimit, ACP_CARD_WINDOW_STEP);
  }, [blocks, expandedHistoryCount, isCardMode, tailPinOffset]);

  const virtualLayout: VirtualTimelineLayout = useMemo(() => {
    if (!isVirtualized) return EMPTY_VIRTUAL_LAYOUT;
    void measureVersion;
    return computeVirtualLayout(blocks, measuredHeightsRef.current, ACP_FOCUS_ITEM_GAP_PX);
  }, [blocks, isVirtualized, measureVersion]);

  const virtualLayoutRef = useRef(virtualLayout);
  virtualLayoutRef.current = virtualLayout;
  const viewportHeightRef = useRef(viewportHeight);
  viewportHeightRef.current = viewportHeight;

  const virtualRange: VirtualTimelineRange = useMemo(() => {
    if (!isVirtualized || blocks.length === 0) {
      return EMPTY_VIRTUAL_RANGE;
    }
    if (isStickyBottom || !virtualRangeState) {
      return computeVirtualBottomAnchorRange(virtualLayout, viewportHeight);
    }
    const startIndex = Math.max(0, Math.min(blocks.length - 1, virtualRangeState.startIndex));
    const endIndex = Math.max(startIndex, Math.min(blocks.length - 1, virtualRangeState.endIndex));
    const topSpacerHeight = virtualLayout.offsets[startIndex] ?? 0;
    const renderedBottom =
      (virtualLayout.offsets[endIndex] ?? 0) + (virtualLayout.heights[endIndex] ?? 0);
    const bottomSpacerHeight = Math.max(0, virtualLayout.totalHeight - renderedBottom);
    return {
      startIndex,
      endIndex,
      topSpacerHeight,
      bottomSpacerHeight,
    };
  }, [blocks.length, isStickyBottom, isVirtualized, viewportHeight, virtualLayout, virtualRangeState]);

  const renderedBlocks: readonly AcpDisplayBlock[] = useMemo(() => {
    if (!isVirtualized) {
      return windowSlice.visibleBlocks;
    }
    if (virtualRange.endIndex < virtualRange.startIndex) {
      return [];
    }
    return blocks.slice(virtualRange.startIndex, virtualRange.endIndex + 1);
  }, [blocks, isVirtualized, virtualRange.endIndex, virtualRange.startIndex, windowSlice.visibleBlocks]);

  const measureVirtualChildren = useCallback(
    (el: HTMLDivElement) => {
      if (!isVirtualizedRef.current || !virtualListRef.current) return;
      const children = virtualListRef.current.querySelectorAll<HTMLElement>('[data-block-index]');
      const currentBlocks = blocksRef.current;
      let anyChanged = false;
      let deltaAboveViewport = 0;
      const currentScrollTop = el.scrollTop;

      for (const child of children) {
        const idxAttr = child.getAttribute('data-block-index');
        if (idxAttr == null) continue;
        const idx = Number(idxAttr);
        const block = currentBlocks[idx];
        if (!block) continue;
        const actualHeight = child.getBoundingClientRect().height;
        const usedHeight = virtualLayoutRef.current.heights[idx] ?? 0;
        if (actualHeight > 0 && Math.abs(actualHeight - usedHeight) >= 0.5) {
          measuredHeightsRef.current.set(block.id, actualHeight);
          anyChanged = true;
          const itemOffset = virtualLayoutRef.current.offsets[idx] ?? 0;
          if (!isStickyBottomRef.current && itemOffset < currentScrollTop) {
            deltaAboveViewport += actualHeight - usedHeight;
          }
        }
      }

      if (!isStickyBottomRef.current && Math.abs(deltaAboveViewport) >= 0.5) {
        const compensated = Math.max(0, el.scrollTop + deltaAboveViewport);
        programmaticScrollRef.current = 'instant';
        el.scrollTop = compensated;
        lastMetricsRef.current = captureMetrics(el);
        clearInstantScrollFlagNextFrame();
      }

      if (anyChanged) {
        if (measuredHeightsRef.current.size > currentBlocks.length + 120) {
          const validIds = new Set(currentBlocks.map((b) => b.id));
          for (const key of Array.from(measuredHeightsRef.current.keys())) {
            if (!validIds.has(key)) {
              measuredHeightsRef.current.delete(key);
            }
          }
        }
        setMeasureVersion((v) => v + 1);
      }
    },
    [clearInstantScrollFlagNextFrame],
  );

  useIsomorphicLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const wasOffscreenCulled = prevOffscreenCulledRef.current;
    prevOffscreenCulledRef.current = offscreenCulled;

    if (offscreenCulled && (el.clientHeight === 0 || el.scrollHeight === 0)) {
      return;
    }

    if (wasOffscreenCulled && !offscreenCulled && el.clientHeight > 0 && el.scrollHeight > 0) {
      if (!isStickyBottomRef.current && preservedScrollTopRef.current !== null) {
        const clampedTop = Math.min(
          preservedScrollTopRef.current,
          Math.max(0, el.scrollHeight - el.clientHeight),
        );
        if (Math.abs(el.scrollTop - clampedTop) > 0.5) {
          programmaticScrollRef.current = 'instant';
          el.scrollTop = clampedTop;
          clearInstantScrollFlagNextFrame();
        }
        lastMetricsRef.current = captureMetrics(el);
      }
    }

    if (isVirtualized && el.clientHeight > 0 && Math.abs(el.clientHeight - viewportHeight) >= 1) {
      setViewportHeight(el.clientHeight);
    }

    const updateCommittedTimeline = () => {
      committedTimelineRef.current = {
        sessionKey: currentSessionKey,
        totalBlocks: blocks.length,
        firstId: blocks[0]?.id ?? null,
        lastId: blocks[blocks.length - 1]?.id ?? null,
        wasShowingHead: !isCardMode || windowSlice.hiddenCount === 0,
        isVirtualized,
        anchorBlockOffset: isVirtualized ? (virtualLayout.offsets[0] ?? 0) : 0,
      };
    };

    if (pendingPrependAnchorRef.current) {
      const anchor = pendingPrependAnchorRef.current;
      pendingPrependAnchorRef.current = null;
      const nextTop = computePrependScrollTop(anchor.scrollTop, anchor.scrollHeight, el.scrollHeight);
      if (Math.abs(el.scrollTop - nextTop) > 0.5) {
        programmaticScrollRef.current = 'instant';
        el.scrollTop = nextTop;
        clearInstantScrollFlagNextFrame();
      }
      lastMetricsRef.current = captureMetrics(el);
      updateCommittedTimeline();
      return;
    }

    const prevCommitted = committedTimelineRef.current;
    const sameSession = prevCommitted.sessionKey === currentSessionKey;
    const currentFirstId = blocks[0]?.id ?? null;
    const delta = blocks.length - prevCommitted.totalBlocks;
    const anchorShiftIndex =
      sameSession &&
      delta > 0 &&
      prevCommitted.totalBlocks > 0 &&
      prevCommitted.firstId !== null &&
      currentFirstId !== prevCommitted.firstId
        ? blocks.findIndex((b) => b.id === prevCommitted.firstId)
        : -1;
    const commitPrepended =
      sameSession &&
      delta > 0 &&
      prevCommitted.totalBlocks > 0 &&
      prevCommitted.firstId !== null &&
      currentFirstId !== prevCommitted.firstId &&
      (anchorShiftIndex > 0 ||
        (prevCommitted.lastId !== null &&
          blocks.some(
            (b, idx) => idx >= prevCommitted.totalBlocks - 1 && b.id === prevCommitted.lastId,
          )));

    if (commitPrepended) {
      const wasRemoteTrigger = pendingRemotePrependRef.current;
      pendingRemotePrependRef.current = false;
      const shouldPreserveAnchor =
        !isCardMode || prevCommitted.wasShowingHead || wasRemoteTrigger;

      if (shouldPreserveAnchor && (!isStickyBottomRef.current || wasRemoteTrigger)) {
        cancelBottomSettle();
        if (isVirtualized) {
          const targetIndex = anchorShiftIndex > 0 ? anchorShiftIndex : delta;
          const prevScrollTop = lastMetricsRef.current?.scrollTop ?? el.scrollTop;
          const newOffsetOfOldFirst = virtualLayout.offsets[targetIndex] ?? 0;
          const oldOffsetOfOldFirst = prevCommitted.isVirtualized
            ? prevCommitted.anchorBlockOffset
            : 0;
          const nextTop = Math.max(
            0,
            prevScrollTop + Math.max(0, newOffsetOfOldFirst - oldOffsetOfOldFirst),
          );
          const nextRange = computeVirtualRange(
            virtualLayout,
            nextTop,
            el.clientHeight || viewportHeight,
          );
          programmaticScrollRef.current = 'instant';
          el.scrollTop = nextTop;
          clearInstantScrollFlagNextFrame();
          setVirtualRangeState((prev) =>
            prev && prev.startIndex === nextRange.startIndex && prev.endIndex === nextRange.endIndex
              ? prev
              : { startIndex: nextRange.startIndex, endIndex: nextRange.endIndex },
          );
          const nextSticky = isNearTimelineBottom(el);
          if (nextSticky !== isStickyBottomRef.current) {
            isStickyBottomRef.current = nextSticky;
            setIsStickyBottom(nextSticky);
          }
          lastMetricsRef.current = captureMetrics(el);
          updateCommittedTimeline();
          return;
        }

        const anchor = lastMetricsRef.current ?? captureMetrics(el);
        const nextTop = computePrependScrollTop(anchor.scrollTop, anchor.scrollHeight, el.scrollHeight);
        if (Math.abs(el.scrollTop - nextTop) > 0.5) {
          programmaticScrollRef.current = 'instant';
          el.scrollTop = nextTop;
          clearInstantScrollFlagNextFrame();
        }
        const nextSticky = isNearTimelineBottom(el);
        if (nextSticky !== isStickyBottomRef.current) {
          isStickyBottomRef.current = nextSticky;
          setIsStickyBottom(nextSticky);
        }
        lastMetricsRef.current = captureMetrics(el);
        updateCommittedTimeline();
        return;
      }
    }

    measureVirtualChildren(el);

    if (isStickyBottomRef.current) {
      const maxScrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
      if (programmaticScrollRef.current === 'smooth') {
        if (isNearTimelineBottom(el) && Math.abs(el.scrollTop - maxScrollTop) > 0.5) {
          alignToBottomInstant(el);
        } else if (typeof el.scrollTo === 'function') {
          el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
        } else {
          alignToBottomInstant(el);
        }
      } else {
        alignToBottomInstant(el);
        scheduleBottomSettle(2);
      }
    } else {
      lastMetricsRef.current = captureMetrics(el);
    }
    updateCommittedTimeline();
  }, [
    alignToBottomInstant,
    blocks,
    cancelBottomSettle,
    clearInstantScrollFlagNextFrame,
    currentSessionKey,
    isCardMode,
    isVirtualized,
    measureVersion,
    measureVirtualChildren,
    offscreenCulled,
    renderedBlocks,
    scheduleBottomSettle,
    tailContentSignature,
    viewportHeight,
    virtualLayout,
    windowSlice.hiddenCount,
    windowSlice.startIndex,
  ]);

  useEffect(() => {
    if (prevTailSignatureRef.current === tailContentSignature) return;
    const hadPrevious = prevTailSignatureRef.current !== '';
    prevTailSignatureRef.current = tailContentSignature;
    if (hadPrevious && !isStickyBottomRef.current && blocks.length > 0) {
      setHasUnreadBelow(true);
    }
  }, [blocks.length, tailContentSignature]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const contentEl = contentRef.current;

    const handleScrollEnd = () => {
      if (programmaticScrollRef.current !== 'smooth') return;
      programmaticScrollRef.current = null;
      if (isStickyBottomRef.current) {
        alignToBottomInstant(el);
        scheduleBottomSettle(1);
        setTailPinOffset(0);
      }
    };

    el.addEventListener('scrollend', handleScrollEnd);

    if (typeof ResizeObserver === 'undefined') {
      return () => {
        el.removeEventListener('scrollend', handleScrollEnd);
        cancelBottomSettle();
        cancelInstantFlagRaf();
      };
    }

    const observer = new ResizeObserver((entries) => {
      if (offscreenCulledRef.current && (el.clientHeight === 0 || el.scrollHeight === 0)) {
        return;
      }
      if (el.clientHeight === 0 && lastMetricsRef.current && lastMetricsRef.current.clientHeight > 0) {
        return;
      }
      let viewportResized = false;
      let contentResized = false;
      for (const entry of entries) {
        if (entry.target === el) viewportResized = true;
        if (contentEl && entry.target === contentEl) contentResized = true;
      }

      if (
        !isStickyBottomRef.current &&
        preservedScrollTopRef.current !== null &&
        el.clientHeight > 0 &&
        el.scrollHeight > el.clientHeight
      ) {
        const clampedTop = Math.min(
          preservedScrollTopRef.current,
          Math.max(0, el.scrollHeight - el.clientHeight),
        );
        if (Math.abs(el.scrollTop - clampedTop) > 0.5) {
          programmaticScrollRef.current = 'instant';
          el.scrollTop = clampedTop;
          clearInstantScrollFlagNextFrame();
        }
      }

      if (viewportResized && isVirtualizedRef.current) {
        const width = el.clientWidth;
        const height = el.clientHeight;
        if (lastViewportWidthRef.current > 0 && Math.abs(width - lastViewportWidthRef.current) >= 1) {
          measuredHeightsRef.current.clear();
          setMeasureVersion((v) => v + 1);
        }
        lastViewportWidthRef.current = width;
        if (height > 0 && Math.abs(height - viewportHeightRef.current) >= 1) {
          setViewportHeight(height);
        }
      }

      if (contentResized && isVirtualizedRef.current) {
        measureVirtualChildren(el);
      }

      if (isStickyBottomRef.current) {
        if (programmaticScrollRef.current !== 'smooth') {
          alignToBottomInstant(el);
        }
      } else if (viewportResized && isNearTimelineBottom(el)) {
        isStickyBottomRef.current = true;
        setIsStickyBottom(true);
        setHasUnreadBelow(false);
      } else if (contentResized && el.scrollHeight - el.clientHeight <= 1) {
        isStickyBottomRef.current = true;
        setIsStickyBottom(true);
        setHasUnreadBelow(false);
      } else {
        lastMetricsRef.current = captureMetrics(el);
      }
    });

    observer.observe(el);
    if (contentEl) {
      observer.observe(contentEl);
    }

    return () => {
      observer.disconnect();
      el.removeEventListener('scrollend', handleScrollEnd);
      cancelBottomSettle();
      cancelInstantFlagRaf();
    };
  }, [
    alignToBottomInstant,
    cancelBottomSettle,
    cancelInstantFlagRaf,
    hasBlocks,
    measureVirtualChildren,
    mode,
    scheduleBottomSettle,
    sessionId,
  ]);

  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      const el = scrollRef.current;
      if (e.deltaY < 0 && el && el.scrollHeight - el.clientHeight > 1) {
        cancelBottomSettle();
        programmaticScrollRef.current = null;
        if (isStickyBottomRef.current) {
          isStickyBottomRef.current = false;
          setIsStickyBottom(false);
        }
      }
    },
    [cancelBottomSettle],
  );

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;

    const curr = captureMetrics(el);
    if (offscreenCulledRef.current && (curr.clientHeight === 0 || curr.scrollHeight === 0)) {
      return;
    }
    const result = classifyTimelineScrollEvent({
      prev: lastMetricsRef.current,
      curr,
      wasStickyBottom: isStickyBottomRef.current,
      programmaticMode: programmaticScrollRef.current,
    });
    lastMetricsRef.current = curr;
    programmaticScrollRef.current = result.nextProgrammaticMode;
    if (result.nextStickyBottom) {
      preservedScrollTopRef.current = null;
    } else if (curr.clientHeight > 0 && curr.scrollHeight > curr.clientHeight) {
      preservedScrollTopRef.current = curr.scrollTop;
    }

    if (result.userScrolledUp && !result.nextStickyBottom) {
      cancelBottomSettle();
    }

    if (result.nextStickyBottom !== isStickyBottomRef.current) {
      isStickyBottomRef.current = result.nextStickyBottom;
      setIsStickyBottom(result.nextStickyBottom);
    }
    if (result.clearUnread) {
      setHasUnreadBelow(false);
    }
    if (result.resetTailPinOffset) {
      setTailPinOffset(0);
    }

    if (isVirtualizedRef.current && result.nextProgrammaticMode !== 'smooth') {
      const nextRange = result.nextStickyBottom
        ? computeVirtualBottomAnchorRange(virtualLayoutRef.current, curr.clientHeight)
        : computeVirtualRange(virtualLayoutRef.current, curr.scrollTop, curr.clientHeight);
      setVirtualRangeState((prev) =>
        prev && prev.startIndex === nextRange.startIndex && prev.endIndex === nextRange.endIndex
          ? prev
          : { startIndex: nextRange.startIndex, endIndex: nextRange.endIndex },
      );
    }
  }, [cancelBottomSettle]);

  const handleLoadEarlier = useCallback(() => {
    cancelBottomSettle();
    const el = scrollRef.current;
    if (el) {
      pendingPrependAnchorRef.current = {
        scrollTop: el.scrollTop,
        scrollHeight: el.scrollHeight,
      };
    }
    setExpandedHistoryCount((prev) => prev + ACP_CARD_WINDOW_STEP);
  }, [cancelBottomSettle]);

  const prepareLoadEarlierHistory = useCallback(() => {
    cancelBottomSettle();
    pendingRemotePrependRef.current = true;
    const el = scrollRef.current;
    if (el) {
      lastMetricsRef.current = captureMetrics(el);
    }
  }, [cancelBottomSettle]);

  const scrollToBottom = useCallback(
    (options?: { smooth?: boolean }) => {
      const el = scrollRef.current;
      const wantsSmooth = options?.smooth ?? true;
      const reducedMotion =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const useSmooth = wantsSmooth && !reducedMotion;

      cancelBottomSettle();
      isStickyBottomRef.current = true;
      preservedScrollTopRef.current = null;
      setIsStickyBottom(true);
      setHasUnreadBelow(false);

      if (isVirtualizedRef.current) {
        const bottomRange = computeVirtualBottomAnchorRange(
          virtualLayoutRef.current,
          el?.clientHeight || viewportHeightRef.current,
        );
        setVirtualRangeState({
          startIndex: bottomRange.startIndex,
          endIndex: bottomRange.endIndex,
        });
      }

      if (!el) {
        setTailPinOffset(0);
        return;
      }

      const maxScrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
      if (useSmooth && Math.abs(el.scrollTop - maxScrollTop) > 1 && typeof el.scrollTo === 'function') {
        programmaticScrollRef.current = 'smooth';
        el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
        return;
      }

      setTailPinOffset(0);
      alignToBottomInstant(el);
      scheduleBottomSettle(2);
    },
    [alignToBottomInstant, cancelBottomSettle, scheduleBottomSettle],
  );

  const showScrollToBottom = !isStickyBottom && blocks.length > 0;

  return {
    scrollRef,
    contentRef,
    virtualListRef,
    isCardMode,
    isVirtualized,
    renderedBlocks,
    hiddenCount: windowSlice.hiddenCount,
    nextBatchCount: windowSlice.nextBatchCount,
    virtualRange,
    isStickyBottom,
    hasUnreadBelow,
    showScrollToBottom,
    handleScroll,
    handleWheel,
    handleLoadEarlier,
    prepareLoadEarlierHistory,
    scrollToBottom,
  };
}
