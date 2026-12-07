import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { AcpDisplayBlock } from '../canvas-runtime/acpSessionTimeline';
import {
  ACP_CARD_WINDOW_DEFAULT,
  ACP_CARD_WINDOW_STEP,
  ACP_DEFAULT_VIRTUAL_VIEWPORT_HEIGHT,
  ACP_FOCUS_ITEM_GAP_PX,
  ACP_FOCUS_VIRTUALIZE_THRESHOLD,
  computePrependScrollTop,
  computeVirtualBottomAnchorRange,
  computeVirtualLayout,
  computeVirtualRange,
  isNearTimelineBottom,
  sliceTimelineWindow,
  type TimelineWindowSlice,
  type VirtualTimelineLayout,
  type VirtualTimelineRange,
} from '../canvas-runtime/acpTimelineWindow';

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
}

export interface UseAcpTimelineScrollResult {
  scrollRef: React.RefObject<HTMLDivElement | null>;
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
  scrollToBottom: (options?: { smooth?: boolean }) => void;
}

export function useAcpTimelineScroll({
  sessionId,
  mode,
  blocks,
  tailContentSignature,
}: UseAcpTimelineScrollParams): UseAcpTimelineScrollResult {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const virtualListRef = useRef<HTMLDivElement | null>(null);

  const [prevSessionKey, setPrevSessionKey] = useState(`${sessionId}:${mode}`);
  const [prevTotalBlocks, setPrevTotalBlocks] = useState(blocks.length);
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

  const measuredHeightsRef = useRef<Map<string, number>>(new Map());
  const pendingPrependAnchorRef = useRef<{
    scrollTop: number;
    scrollHeight: number;
  } | null>(null);
  const programmaticScrollRef = useRef<'instant' | 'smooth' | null>(null);
  const lastScrollTopRef = useRef(0);
  const lastViewportWidthRef = useRef(0);
  const prevTailSignatureRef = useRef('');

  const currentSessionKey = `${sessionId}:${mode}`;
  if (currentSessionKey !== prevSessionKey) {
    setPrevSessionKey(currentSessionKey);
    setPrevTotalBlocks(blocks.length);
    setExpandedHistoryCount(0);
    setTailPinOffset(0);
    setIsStickyBottom(true);
    setHasUnreadBelow(false);
    setVirtualRangeState(null);
  } else if (blocks.length !== prevTotalBlocks) {
    const delta = blocks.length - prevTotalBlocks;
    setPrevTotalBlocks(blocks.length);
    if (mode === 'card' && delta > 0 && !isStickyBottom && prevTotalBlocks > 0) {
      setTailPinOffset((prev) => prev + delta);
    } else if (blocks.length < prevTotalBlocks) {
      setTailPinOffset(0);
    }
  }

  useEffect(() => {
    measuredHeightsRef.current.clear();
    pendingPrependAnchorRef.current = null;
    programmaticScrollRef.current = null;
    lastScrollTopRef.current = 0;
    lastViewportWidthRef.current = 0;
    prevTailSignatureRef.current = '';
  }, [sessionId, mode]);

  const isCardMode = mode === 'card';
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

  const clearInstantScrollFlagNextFrame = useCallback(() => {
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      return;
    }
    window.requestAnimationFrame(() => {
      if (programmaticScrollRef.current === 'instant') {
        programmaticScrollRef.current = null;
      }
    });
  }, []);

  useIsomorphicLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    if (isVirtualized && el.clientHeight > 0 && Math.abs(el.clientHeight - viewportHeight) >= 1) {
      setViewportHeight(el.clientHeight);
    }

    if (pendingPrependAnchorRef.current) {
      const anchor = pendingPrependAnchorRef.current;
      pendingPrependAnchorRef.current = null;
      const nextTop = computePrependScrollTop(anchor.scrollTop, anchor.scrollHeight, el.scrollHeight);
      if (Math.abs(el.scrollTop - nextTop) > 0.5) {
        programmaticScrollRef.current = 'instant';
        el.scrollTop = nextTop;
        clearInstantScrollFlagNextFrame();
      }
      lastScrollTopRef.current = el.scrollTop;
      return;
    }

    if (isVirtualized && virtualListRef.current) {
      const children = virtualListRef.current.querySelectorAll<HTMLElement>('[data-block-index]');
      let anyChanged = false;
      let deltaAboveViewport = 0;
      const currentScrollTop = el.scrollTop;

      for (const child of children) {
        const idxAttr = child.getAttribute('data-block-index');
        if (idxAttr == null) continue;
        const idx = Number(idxAttr);
        const block = blocks[idx];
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
        lastScrollTopRef.current = el.scrollTop;
        clearInstantScrollFlagNextFrame();
      }

      if (anyChanged) {
        setMeasureVersion((v) => v + 1);
      }
    }

    if (isStickyBottomRef.current) {
      const maxScrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
      if (programmaticScrollRef.current === 'smooth') {
        if (isNearTimelineBottom(el) && Math.abs(el.scrollTop - maxScrollTop) > 1) {
          programmaticScrollRef.current = 'instant';
          el.scrollTop = el.scrollHeight;
          lastScrollTopRef.current = el.scrollTop;
          clearInstantScrollFlagNextFrame();
        } else if (typeof el.scrollTo === 'function') {
          el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
        } else {
          el.scrollTop = el.scrollHeight;
        }
      } else if (Math.abs(el.scrollTop - maxScrollTop) > 1) {
        programmaticScrollRef.current = 'instant';
        el.scrollTop = el.scrollHeight;
        lastScrollTopRef.current = el.scrollTop;
        clearInstantScrollFlagNextFrame();
      } else {
        lastScrollTopRef.current = el.scrollTop;
      }
    }
  }, [
    blocks,
    clearInstantScrollFlagNextFrame,
    isVirtualized,
    measureVersion,
    renderedBlocks,
    tailContentSignature,
    viewportHeight,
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

    const handleScrollEnd = () => {
      if (programmaticScrollRef.current !== 'smooth') return;
      programmaticScrollRef.current = null;
      if (isStickyBottomRef.current) {
        const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
        if (Math.abs(el.scrollTop - maxTop) > 1) {
          programmaticScrollRef.current = 'instant';
          el.scrollTop = el.scrollHeight;
          lastScrollTopRef.current = el.scrollTop;
          clearInstantScrollFlagNextFrame();
        }
        setTailPinOffset(0);
      }
    };

    el.addEventListener('scrollend', handleScrollEnd);

    if (typeof ResizeObserver === 'undefined') {
      return () => {
        el.removeEventListener('scrollend', handleScrollEnd);
      };
    }

    const observer = new ResizeObserver(() => {
      const width = el.clientWidth;
      const height = el.clientHeight;
      if (isVirtualizedRef.current) {
        if (lastViewportWidthRef.current > 0 && Math.abs(width - lastViewportWidthRef.current) >= 1) {
          measuredHeightsRef.current.clear();
          setMeasureVersion((v) => v + 1);
        }
        lastViewportWidthRef.current = width;
        if (height > 0 && Math.abs(height - viewportHeightRef.current) >= 1) {
          setViewportHeight(height);
        }
      }

      if (isStickyBottomRef.current) {
        if (programmaticScrollRef.current !== 'smooth') {
          const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
          if (Math.abs(el.scrollTop - maxTop) > 1) {
            programmaticScrollRef.current = 'instant';
            el.scrollTop = el.scrollHeight;
            lastScrollTopRef.current = el.scrollTop;
            clearInstantScrollFlagNextFrame();
          }
        }
      } else if (isNearTimelineBottom(el)) {
        setIsStickyBottom(true);
        setHasUnreadBelow(false);
      }
    });

    observer.observe(el);
    return () => {
      observer.disconnect();
      el.removeEventListener('scrollend', handleScrollEnd);
    };
  }, [clearInstantScrollFlagNextFrame, sessionId, mode]);

  const handleWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    const el = scrollRef.current;
    if (e.deltaY < 0 && el && el.scrollHeight - el.clientHeight > 1) {
      programmaticScrollRef.current = null;
      if (isStickyBottomRef.current) {
        setIsStickyBottom(false);
      }
    }
  }, []);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;

    const { scrollTop, scrollHeight, clientHeight } = el;
    const nearBottom = isNearTimelineBottom({ scrollTop, scrollHeight, clientHeight });
    const scrolledUp = scrollTop < lastScrollTopRef.current - 2;
    lastScrollTopRef.current = scrollTop;

    if (programmaticScrollRef.current === 'instant') {
      programmaticScrollRef.current = null;
      if (!scrolledUp) {
        if (nearBottom) {
          setIsStickyBottom(true);
          setHasUnreadBelow(false);
        }
        if (isVirtualizedRef.current) {
          const nextRange = nearBottom
            ? computeVirtualBottomAnchorRange(virtualLayoutRef.current, clientHeight)
            : computeVirtualRange(virtualLayoutRef.current, scrollTop, clientHeight);
          setVirtualRangeState((prev) =>
            prev && prev.startIndex === nextRange.startIndex && prev.endIndex === nextRange.endIndex
              ? prev
              : { startIndex: nextRange.startIndex, endIndex: nextRange.endIndex },
          );
        }
        return;
      }
    }

    if (programmaticScrollRef.current === 'smooth') {
      if (nearBottom) {
        programmaticScrollRef.current = null;
        setIsStickyBottom(true);
        setHasUnreadBelow(false);
        setTailPinOffset(0);
      } else if (scrolledUp) {
        programmaticScrollRef.current = null;
        setIsStickyBottom(false);
      }
      return;
    }

    if (scrolledUp && !nearBottom) {
      setIsStickyBottom(false);
    } else {
      setIsStickyBottom(nearBottom);
      if (nearBottom) {
        setHasUnreadBelow(false);
      }
    }

    if (isVirtualizedRef.current) {
      const nextRange = computeVirtualRange(virtualLayoutRef.current, scrollTop, clientHeight);
      setVirtualRangeState((prev) =>
        prev && prev.startIndex === nextRange.startIndex && prev.endIndex === nextRange.endIndex
          ? prev
          : { startIndex: nextRange.startIndex, endIndex: nextRange.endIndex },
      );
    }
  }, []);

  const handleLoadEarlier = useCallback(() => {
    const el = scrollRef.current;
    if (el) {
      pendingPrependAnchorRef.current = {
        scrollTop: el.scrollTop,
        scrollHeight: el.scrollHeight,
      };
    }
    setExpandedHistoryCount((prev) => prev + ACP_CARD_WINDOW_STEP);
  }, []);

  const scrollToBottom = useCallback(
    (options?: { smooth?: boolean }) => {
      const el = scrollRef.current;
      const wantsSmooth = options?.smooth ?? true;
      const reducedMotion =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const useSmooth = wantsSmooth && !reducedMotion;

      isStickyBottomRef.current = true;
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
      if (Math.abs(el.scrollTop - maxScrollTop) <= 1) {
        programmaticScrollRef.current = null;
        setTailPinOffset(0);
        return;
      }

      if (useSmooth && typeof el.scrollTo === 'function') {
        programmaticScrollRef.current = 'smooth';
        el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
      } else {
        programmaticScrollRef.current = 'instant';
        setTailPinOffset(0);
        el.scrollTop = el.scrollHeight;
        lastScrollTopRef.current = el.scrollTop;
        clearInstantScrollFlagNextFrame();
      }
    },
    [clearInstantScrollFlagNextFrame],
  );

  const showScrollToBottom = !isStickyBottom && blocks.length > 0;

  return {
    scrollRef,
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
    scrollToBottom,
  };
}
