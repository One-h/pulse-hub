import type React from 'react';
import { totalChromeHeight } from '../engine/cardGeometry';
import { resolveSemanticZoomLod, type SemanticZoomLod } from '../engine/semanticZoom';
import { panViewport, type ViewportState, zoomViewportAt } from '../engine/Viewport';
import { CANVAS_ZOOM_PASS_THROUGH_SCALE } from '../engine/wheelGestureLock';
import { WIDGET_FRAME_BORDER_PX, type EdgeDirection } from '@contracts';
import type { CardDescriptor } from '../model/cardRegistry';

export const WHEEL_IDLE_COMMIT_MS = 105;

export function shouldCommitFastPathZoom(
  committedScale: number,
  nextScale: number,
  committedLod: SemanticZoomLod,
  isEdgeAdapted: boolean,
): boolean {
  if (isEdgeAdapted) {
    return false;
  }
  const nextLod = resolveSemanticZoomLod(nextScale, committedLod);
  if (nextLod !== committedLod) {
    return true;
  }
  const wasPassThrough = committedScale < CANVAS_ZOOM_PASS_THROUGH_SCALE;
  const isPassThrough = nextScale < CANVAS_ZOOM_PASS_THROUGH_SCALE;
  return wasPassThrough !== isPassThrough;
}

export interface EdgeAdaptedWheelContext {
  base: ViewportState;
  dx: number;
  dy: number;
  viewportSize: { width: number; height: number };
  cards: readonly CardDescriptor[];
  activeEdge: EdgeDirection | null;
  rightReservedWidth: number;
  cardFrameMap: Map<string, HTMLDivElement>;
}

export function resolveEdgeAdaptedWheelViewport({
  base,
  dx,
  dy,
  viewportSize,
  cards,
  activeEdge,
  rightReservedWidth,
  cardFrameMap,
}: EdgeAdaptedWheelContext): ViewportState {
  const unpinnedCards = cards.filter((c) => !c.pinned);
  if (activeEdge === 'left' || activeEdge === 'right') {
    const totalBottom = unpinnedCards.reduce((max, card) => {
      const el = cardFrameMap.get(card.id);
      const measuredOuterH = el && el.offsetHeight > 0 ? el.offsetHeight : null;
      const fallbackOuterH = card.layout.h + totalChromeHeight(card.chrome);
      return Math.max(max, card.layout.y + (measuredOuterH ?? fallbackOuterH) + 84);
    }, viewportSize.height);
    const minOffsetY = Math.min(0, viewportSize.height - totalBottom);
    const nextOffsetY = Math.max(minOffsetY, Math.min(0, base.offsetY - dy));
    if (base.offsetX === 0 && nextOffsetY === base.offsetY) {
      return base;
    }
    return {
      ...base,
      offsetX: 0,
      offsetY: nextOffsetY,
    };
  }

  const delta = Math.abs(dx) > Math.abs(dy) ? dx : dy;
  const totalRight = unpinnedCards.reduce(
    (max, card) => Math.max(max, card.layout.x + card.layout.w + WIDGET_FRAME_BORDER_PX + 32),
    viewportSize.width,
  );
  const visibleWidth = Math.max(240, viewportSize.width - Math.max(0, rightReservedWidth));
  const minOffsetX = Math.min(0, visibleWidth - totalRight);
  const nextOffsetX = Math.max(minOffsetX, Math.min(0, base.offsetX - delta));
  if (base.offsetY === 0 && nextOffsetX === base.offsetX) {
    return base;
  }
  return {
    ...base,
    offsetY: 0,
    offsetX: nextOffsetX,
  };
}

export interface WheelFrameCoalescerParams {
  viewportRef: React.RefObject<ViewportState>;
  committedViewportRef?: React.RefObject<ViewportState>;
  committedLodRef?: React.RefObject<SemanticZoomLod>;
  viewportSizeRef: React.RefObject<{ width: number; height: number }>;
  rightReservedWidthRef: React.RefObject<number>;
  activeEdgeRef: React.RefObject<EdgeDirection | null>;
  isEdgeAdaptedRef: React.RefObject<boolean>;
  cardsRef: React.RefObject<readonly CardDescriptor[]>;
  cardFrameRefs: React.RefObject<Map<string, HTMLDivElement>>;
  onViewportChangeRef: React.RefObject<React.Dispatch<React.SetStateAction<ViewportState>>>;
  onFastPathViewportRef?: React.RefObject<
    ((nextOrUpdater: React.SetStateAction<ViewportState>) => ViewportState) | undefined
  >;
  onCommitFastPathViewportRef?: React.RefObject<((nextOverride?: ViewportState) => void) | undefined>;
  onFastPathStageActivityRef?: React.RefObject<((active: boolean) => void) | undefined>;
}

/**
 * Coalesce same-frame wheel/gesturechange pan & zoom deltas into a single
 * `requestAnimationFrame` DOM fast-path flush and commit once on idle or
 * semantic LOD / zoom pass-through threshold crossings.
 */
export function createWheelFrameCoalescer({
  viewportRef,
  committedViewportRef,
  committedLodRef,
  viewportSizeRef,
  rightReservedWidthRef,
  activeEdgeRef,
  isEdgeAdaptedRef,
  cardsRef,
  cardFrameRefs,
  onViewportChangeRef,
  onFastPathViewportRef,
  onCommitFastPathViewportRef,
  onFastPathStageActivityRef,
}: WheelFrameCoalescerParams) {
  let wheelRafId = 0;
  let wheelIdleTimerId: number | null = null;
  let pendingViewport: ViewportState | null = null;
  let pendingEdgeDelta: { dx: number; dy: number } | null = null;

  const clearIdleCommitTimer = () => {
    if (wheelIdleTimerId !== null) {
      window.clearTimeout(wheelIdleTimerId);
      wheelIdleTimerId = null;
    }
  };

  const scheduleIdleCommit = () => {
    clearIdleCommitTimer();
    wheelIdleTimerId = window.setTimeout(() => {
      wheelIdleTimerId = null;
      onCommitFastPathViewportRef?.current?.();
      onFastPathStageActivityRef?.current?.(false);
    }, WHEEL_IDLE_COMMIT_MS);
  };

  const flushWheelFrame = () => {
    wheelRafId = 0;
    let next = pendingViewport;
    pendingViewport = null;

    if (pendingEdgeDelta) {
      const edgeDelta = pendingEdgeDelta;
      pendingEdgeDelta = null;
      const base = next ?? viewportRef.current;
      next = resolveEdgeAdaptedWheelViewport({
        base,
        dx: edgeDelta.dx,
        dy: edgeDelta.dy,
        viewportSize: viewportSizeRef.current,
        cards: cardsRef.current,
        activeEdge: activeEdgeRef.current,
        rightReservedWidth: rightReservedWidthRef.current,
        cardFrameMap: cardFrameRefs.current,
      });
      viewportRef.current = next;
    }

    if (!next) {
      return;
    }

    const fastPath = onFastPathViewportRef?.current;
    const commitFastPath = onCommitFastPathViewportRef?.current;
    if (fastPath && commitFastPath) {
      const committedScale = committedViewportRef?.current?.scale ?? next.scale;
      const committedLod = committedLodRef?.current ?? resolveSemanticZoomLod(committedScale);
      if (
        shouldCommitFastPathZoom(
          committedScale,
          next.scale,
          committedLod,
          isEdgeAdaptedRef.current,
        )
      ) {
        clearIdleCommitTimer();
        onFastPathStageActivityRef?.current?.(true);
        commitFastPath(next);
        onFastPathStageActivityRef?.current?.(false);
      } else {
        onFastPathStageActivityRef?.current?.(true);
        fastPath(next);
        scheduleIdleCommit();
      }
      return;
    }

    onViewportChangeRef.current(next);
  };

  const scheduleFlush = () => {
    if (wheelRafId === 0) {
      wheelRafId = window.requestAnimationFrame(flushWheelFrame);
    }
  };

  return {
    getCurrentScale: (): number => (pendingViewport ?? viewportRef.current).scale,
    queueZoom: (factor: number, cursorX: number, cursorY: number) => {
      const base = pendingViewport ?? viewportRef.current;
      const next = zoomViewportAt(base, factor, cursorX, cursorY);
      pendingViewport = next;
      viewportRef.current = next;
      scheduleFlush();
    },
    queuePan: (dx: number, dy: number) => {
      const base = pendingViewport ?? viewportRef.current;
      const next = panViewport(base, -dx, -dy);
      pendingViewport = next;
      viewportRef.current = next;
      scheduleFlush();
    },
    queueEdgeAdaptedPan: (dx: number, dy: number) => {
      pendingEdgeDelta = pendingEdgeDelta
        ? { dx: pendingEdgeDelta.dx + dx, dy: pendingEdgeDelta.dy + dy }
        : { dx, dy };
      scheduleFlush();
    },
    dispose: () => {
      if (wheelRafId !== 0) {
        window.cancelAnimationFrame(wheelRafId);
        wheelRafId = 0;
      }
      clearIdleCommitTimer();
      pendingViewport = null;
      pendingEdgeDelta = null;
    },
  };
}
