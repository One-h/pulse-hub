import type React from 'react';
import { getVisibleBarActions } from '../../canvas-runtime/cardGeometry';
import {
  WIDGET_ACTION_BAR_HEIGHT,
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
} from '../../canvas-runtime/canvasInteraction';
import { resolveSemanticZoomLod, type SemanticZoomLod } from '../../canvas-runtime/semanticZoom';
import { panViewport, type ViewportState, zoomViewportAt } from '../../canvas-runtime/Viewport';
import { CANVAS_ZOOM_PASS_THROUGH_SCALE } from '../../canvas-runtime/wheelGestureLock';
import type { CanvasLayoutItem, EdgeDirection } from '@contracts';
import type { WidgetBundleDto } from '../../canvas-runtime/canvasSync';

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
  visibleBundles: Array<WidgetBundleDto & { layout: CanvasLayoutItem }>;
  extraCardLayouts: CanvasLayoutItem[];
  activeEdge: EdgeDirection | null;
  rightReservedWidth: number;
  cardFrameMap: Map<string, HTMLDivElement>;
}

export function resolveEdgeAdaptedWheelViewport({
  base,
  dx,
  dy,
  viewportSize,
  visibleBundles,
  extraCardLayouts,
  activeEdge,
  rightReservedWidth,
  cardFrameMap,
}: EdgeAdaptedWheelContext): ViewportState {
  const allLayouts = [...visibleBundles.map((b) => b.layout), ...extraCardLayouts].filter(
    (layout) => !layout.pinned,
  );
  if (activeEdge === 'left' || activeEdge === 'right') {
    const bundleMap = new Map(visibleBundles.map((b) => [b.package.manifest.id, b]));
    const totalBottom = allLayouts.reduce((max, layout) => {
      const el = cardFrameMap.get(layout.widgetId);
      const measuredOuterH = el && el.offsetHeight > 0 ? el.offsetHeight : null;
      const bundle = bundleMap.get(layout.widgetId);
      const hasActions = bundle
        ? getVisibleBarActions(bundle.package.manifest).length > 0
        : false;
      const fallbackOuterH =
        layout.h +
        WIDGET_HEADER_HEIGHT +
        (hasActions ? WIDGET_ACTION_BAR_HEIGHT : 0) +
        WIDGET_FRAME_BORDER_PX;
      return Math.max(max, layout.y + (measuredOuterH ?? fallbackOuterH) + 84);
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
  const totalRight = allLayouts.reduce(
    (max, layout) => Math.max(max, layout.x + layout.w + WIDGET_FRAME_BORDER_PX + 32),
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
  visibleBundlesRef: React.RefObject<Array<WidgetBundleDto & { layout: CanvasLayoutItem }>>;
  extraCardLayoutsRef: React.RefObject<CanvasLayoutItem[]>;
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
  visibleBundlesRef,
  extraCardLayoutsRef,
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
        visibleBundles: visibleBundlesRef.current,
        extraCardLayouts: extraCardLayoutsRef.current,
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
