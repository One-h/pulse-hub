import type { AcpDisplayBlock } from './acpSessionTimeline';

export const ACP_CARD_WINDOW_DEFAULT = 30;
export const ACP_CARD_WINDOW_STEP = 30;
export const ACP_STICKY_BOTTOM_THRESHOLD_PX = 40;
export const ACP_FOCUS_VIRTUALIZE_THRESHOLD = 80;
export const ACP_FOCUS_VIRTUAL_OVERSCAN = 6;
export const ACP_FOCUS_ITEM_GAP_PX = 10;
export const ACP_DEFAULT_VIRTUAL_VIEWPORT_HEIGHT = 560;

export interface TimelineWindowSlice<T> {
  visibleBlocks: readonly T[];
  hiddenCount: number;
  nextBatchCount: number;
  startIndex: number;
  totalCount: number;
}

/**
 * Slices the tail window of timeline blocks for compact canvas cards so only the most recent
 * `windowLimit` blocks mount by default while reporting how many earlier blocks remain.
 */
export function sliceTimelineWindow<T>(
  blocks: readonly T[],
  windowLimit: number,
  batchSize = ACP_CARD_WINDOW_STEP,
): TimelineWindowSlice<T> {
  const totalCount = blocks.length;
  const safeLimit = Math.max(0, Math.floor(windowLimit));
  const startIndex = Math.max(0, totalCount - safeLimit);
  const visibleBlocks = startIndex === 0 ? blocks : blocks.slice(startIndex);
  const hiddenCount = startIndex;
  const nextBatchCount = hiddenCount > 0 ? Math.min(Math.max(1, batchSize), hiddenCount) : 0;
  return {
    visibleBlocks,
    hiddenCount,
    nextBatchCount,
    startIndex,
    totalCount,
  };
}

/**
 * Computes the next window limit after an incremental "Load earlier" click.
 */
export function expandTimelineWindow(
  currentLimit: number,
  totalCount: number,
  step = ACP_CARD_WINDOW_STEP,
): number {
  const safeCurrent = Math.max(0, Math.floor(currentLimit));
  const safeStep = Math.max(1, Math.floor(step));
  return Math.min(Math.max(0, totalCount), safeCurrent + safeStep);
}

/**
 * Reuses previous `process_group` block object references when their contents
 * did not change across streaming updates, preserving `React.memo` shallow equality.
 */
export function stabilizeDisplayBlocks(
  prevBlocks: readonly AcpDisplayBlock[],
  nextBlocks: readonly AcpDisplayBlock[],
): readonly AcpDisplayBlock[] {
  if (prevBlocks.length === 0) return nextBlocks;

  const prevById = new Map<string, AcpDisplayBlock>();
  for (const b of prevBlocks) {
    prevById.set(b.id, b);
  }

  let anyReused = false;
  const stabilized = nextBlocks.map((block) => {
    const prev = prevById.get(block.id);
    if (!prev) return block;
    if (prev === block) {
      anyReused = true;
      return prev;
    }

    if (prev.kind === 'process_group' && block.kind === 'process_group') {
      if (
        prev.summaryText === block.summaryText &&
        prev.activePreview === block.activePreview &&
        prev.isRunning === block.isRunning &&
        prev.hasFailure === block.hasFailure &&
        prev.thoughtCount === block.thoughtCount &&
        prev.toolCount === block.toolCount &&
        prev.noteCount === block.noteCount &&
        prev.resolvedPermissionCount === block.resolvedPermissionCount &&
        prev.failedToolCount === block.failedToolCount &&
        prev.ts === block.ts &&
        prev.entries.length === block.entries.length &&
        prev.entries.every((entry, idx) => {
          const nextEntry = block.entries[idx];
          if (entry === nextEntry) return true;
          if (entry.kind === 'thought' && nextEntry.kind === 'thought') {
            return (
              entry.id === nextEntry.id &&
              entry.text === nextEntry.text &&
              entry.preview === nextEntry.preview &&
              entry.lineCount === nextEntry.lineCount &&
              entry.ts === nextEntry.ts
            );
          }
          return false;
        })
      ) {
        anyReused = true;
        return prev;
      }
      return block;
    }

    return block;
  });

  if (
    stabilized.length === prevBlocks.length &&
    stabilized.every((block, idx) => block === prevBlocks[idx])
  ) {
    return prevBlocks;
  }

  return anyReused ? stabilized : nextBlocks;
}

/**
 * Splits visible blocks into reference-stable settled history (`0..n-2`) and the trailing active
 * block (`n-1`) so high-frequency streaming updates only re-render the last bubble.
 */
export function partitionTimelineBlocks(
  blocks: readonly AcpDisplayBlock[],
  prevSettled?: readonly AcpDisplayBlock[],
): {
  settledBlocks: readonly AcpDisplayBlock[];
  activeBlock: AcpDisplayBlock | null;
} {
  if (blocks.length === 0) {
    const empty = prevSettled && prevSettled.length === 0 ? prevSettled : [];
    return { settledBlocks: empty, activeBlock: null };
  }

  const activeBlock = blocks[blocks.length - 1] ?? null;
  const settledCandidate = blocks.slice(0, -1);

  if (
    prevSettled &&
    prevSettled.length === settledCandidate.length &&
    settledCandidate.every((block, idx) => block === prevSettled[idx])
  ) {
    return { settledBlocks: prevSettled, activeBlock };
  }

  return { settledBlocks: settledCandidate, activeBlock };
}

export interface TimelineScrollMetrics {
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
}

export type TimelineScrollSnapshot = TimelineScrollMetrics;

export interface TimelineScrollClassificationInput {
  prev: TimelineScrollSnapshot | null;
  curr: TimelineScrollSnapshot;
  wasStickyBottom: boolean;
  programmaticMode: 'instant' | 'smooth' | null;
  thresholdPx?: number;
}

export interface TimelineScrollClassificationResult {
  nearBottom: boolean;
  userScrolledUp: boolean;
  nextStickyBottom: boolean;
  clearUnread: boolean;
  nextProgrammaticMode: 'instant' | 'smooth' | null;
  resetTailPinOffset: boolean;
}

/**
 * Returns true when the scroll viewport is within `thresholdPx` (default 40px) of the bottom.
 */
export function isNearTimelineBottom(
  metrics: TimelineScrollMetrics,
  thresholdPx = ACP_STICKY_BOTTOM_THRESHOLD_PX,
): boolean {
  const distanceFromBottom = metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight;
  return distanceFromBottom <= thresholdPx;
}

/**
 * Classifies a timeline `scroll` event into sticky-bottom state transitions while ignoring
 * browser-induced downward `scrollTop` clamping caused by composer shrinkage (`clientHeight`
 * growth) or card sliding-window top trimming (`scrollHeight` shrinkage).
 */
export function classifyTimelineScrollEvent({
  prev,
  curr,
  wasStickyBottom,
  programmaticMode,
  thresholdPx = ACP_STICKY_BOTTOM_THRESHOLD_PX,
}: TimelineScrollClassificationInput): TimelineScrollClassificationResult {
  const nearBottom = isNearTimelineBottom(curr, thresholdPx);
  const rawDrop = prev ? prev.scrollTop - curr.scrollTop : 0;
  const clientGrowth = prev ? Math.max(0, curr.clientHeight - prev.clientHeight) : 0;
  const scrollHeightShrink = prev ? Math.max(0, prev.scrollHeight - curr.scrollHeight) : 0;
  const clampingAllowance = clientGrowth + scrollHeightShrink;
  const userScrolledUp = rawDrop > clampingAllowance + 2;

  if (programmaticMode === 'instant') {
    if (userScrolledUp && !nearBottom) {
      return {
        nearBottom: false,
        userScrolledUp: true,
        nextStickyBottom: false,
        clearUnread: false,
        nextProgrammaticMode: null,
        resetTailPinOffset: false,
      };
    }
    const nextStickyBottom = wasStickyBottom || nearBottom;
    return {
      nearBottom,
      userScrolledUp: false,
      nextStickyBottom,
      clearUnread: nearBottom,
      nextProgrammaticMode: null,
      resetTailPinOffset: false,
    };
  }

  if (programmaticMode === 'smooth') {
    if (nearBottom) {
      return {
        nearBottom: true,
        userScrolledUp: false,
        nextStickyBottom: true,
        clearUnread: true,
        nextProgrammaticMode: null,
        resetTailPinOffset: true,
      };
    }
    if (userScrolledUp) {
      return {
        nearBottom: false,
        userScrolledUp: true,
        nextStickyBottom: false,
        clearUnread: false,
        nextProgrammaticMode: null,
        resetTailPinOffset: false,
      };
    }
    return {
      nearBottom: false,
      userScrolledUp: false,
      nextStickyBottom: wasStickyBottom,
      clearUnread: false,
      nextProgrammaticMode: 'smooth',
      resetTailPinOffset: false,
    };
  }

  if (userScrolledUp && !nearBottom) {
    return {
      nearBottom: false,
      userScrolledUp: true,
      nextStickyBottom: false,
      clearUnread: false,
      nextProgrammaticMode: null,
      resetTailPinOffset: false,
    };
  }

  if (nearBottom) {
    const canLatch = !userScrolledUp || wasStickyBottom;
    return {
      nearBottom: true,
      userScrolledUp,
      nextStickyBottom: canLatch,
      clearUnread: canLatch,
      nextProgrammaticMode: null,
      resetTailPinOffset: false,
    };
  }

  // Not near bottom and no upward scroll: if already sticky-bottom, content grew or viewport
  // shrank before layout/ResizeObserver re-aligned scrollTop — keep sticky-bottom active.
  return {
    nearBottom: false,
    userScrolledUp: false,
    nextStickyBottom: wasStickyBottom,
    clearUnread: false,
    nextProgrammaticMode: null,
    resetTailPinOffset: false,
  };
}

/**
 * Preserves the current scroll viewport anchor after prepending earlier blocks at the top.
 */
export function computePrependScrollTop(
  prevScrollTop: number,
  prevScrollHeight: number,
  nextScrollHeight: number,
): number {
  const delta = Math.max(0, nextScrollHeight - prevScrollHeight);
  return Math.max(0, prevScrollTop + delta);
}

/**
 * Provides a reasonable initial height estimate per block kind before DOM measurement so
 * scrollbar size and bottom anchoring stay smooth in focus virtual mode.
 */
export function estimateTimelineBlockHeight(block: AcpDisplayBlock): number {
  switch (block.kind) {
    case 'process_group':
      return 34;
    case 'permission':
      return block.resolution ? 56 : 104;
    case 'error':
      return 94;
    case 'user': {
      const lines = Math.max(1, Math.ceil(block.text.length / 44));
      return Math.min(260, 22 + lines * 18);
    }
    case 'assistant': {
      const explicitLines = block.text.split('\n').length;
      const wrappedLines = Math.max(explicitLines, Math.ceil(block.text.length / 64));
      return Math.min(480, 24 + wrappedLines * 22);
    }
  }
}

export interface VirtualTimelineLayout {
  offsets: number[];
  heights: number[];
  totalHeight: number;
}

export interface VirtualTimelineRange {
  startIndex: number;
  endIndex: number;
  topSpacerHeight: number;
  bottomSpacerHeight: number;
}

/**
 * Builds prefix-sum vertical offsets for heterogeneous timeline blocks using measured heights
 * when available and falling back to deterministic per-kind estimates.
 */
export function computeVirtualLayout(
  blocks: readonly AcpDisplayBlock[],
  measuredHeights: ReadonlyMap<string, number>,
  gapPx = ACP_FOCUS_ITEM_GAP_PX,
): VirtualTimelineLayout {
  const count = blocks.length;
  if (count === 0) {
    return { offsets: [], heights: [], totalHeight: 0 };
  }

  const offsets = new Array<number>(count);
  const heights = new Array<number>(count);
  let cursor = 0;

  for (let i = 0; i < count; i += 1) {
    const block = blocks[i];
    const measured = measuredHeights.get(block.id);
    const height =
      typeof measured === 'number' && Number.isFinite(measured) && measured > 0
        ? measured
        : estimateTimelineBlockHeight(block);
    offsets[i] = cursor;
    heights[i] = height;
    cursor += height + (i < count - 1 ? gapPx : 0);
  }

  return { offsets, heights, totalHeight: cursor };
}

/**
 * Binary-searches the layout offsets to compute the visible `[startIndex..endIndex]` slice plus
 * top/bottom flow spacer padding so total scroll height stays exact.
 */
export function computeVirtualRange(
  layout: VirtualTimelineLayout,
  scrollTop: number,
  viewportHeight: number,
  overscan = ACP_FOCUS_VIRTUAL_OVERSCAN,
): VirtualTimelineRange {
  const count = layout.offsets.length;
  if (count === 0) {
    return {
      startIndex: 0,
      endIndex: -1,
      topSpacerHeight: 0,
      bottomSpacerHeight: 0,
    };
  }

  const safeScrollTop = Math.max(0, scrollTop);
  const safeViewport = Math.max(1, viewportHeight);
  const viewBottom = safeScrollTop + safeViewport;
  const safeOverscan = Math.max(0, Math.floor(overscan));

  let lo = 0;
  let hi = count - 1;
  let firstVisible = count - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const itemBottom = layout.offsets[mid] + layout.heights[mid];
    if (itemBottom >= safeScrollTop) {
      firstVisible = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }

  let lastVisible = firstVisible;
  while (lastVisible + 1 < count && layout.offsets[lastVisible + 1] <= viewBottom) {
    lastVisible += 1;
  }

  const startIndex = Math.max(0, firstVisible - safeOverscan);
  const endIndex = Math.min(count - 1, lastVisible + safeOverscan);
  const topSpacerHeight = layout.offsets[startIndex] ?? 0;
  const renderedBottom = (layout.offsets[endIndex] ?? 0) + (layout.heights[endIndex] ?? 0);
  const bottomSpacerHeight = Math.max(0, layout.totalHeight - renderedBottom);

  return {
    startIndex,
    endIndex,
    topSpacerHeight,
    bottomSpacerHeight,
  };
}

/**
 * Computes the virtual range anchored at the bottom of the timeline for initial mount or
 * streaming bottom follow.
 */
export function computeVirtualBottomAnchorRange(
  layout: VirtualTimelineLayout,
  viewportHeight: number,
  overscan = ACP_FOCUS_VIRTUAL_OVERSCAN,
): VirtualTimelineRange {
  const safeViewport = Math.max(1, viewportHeight);
  const anchorScrollTop = Math.max(0, layout.totalHeight - safeViewport);
  return computeVirtualRange(layout, anchorScrollTop, safeViewport, overscan);
}
