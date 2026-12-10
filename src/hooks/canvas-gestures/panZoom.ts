import type React from 'react';
import { useEffect } from 'react';
import { getVisibleBarActions } from '../../canvas-runtime/cardGeometry';
import {
  canElementConsumeWheel,
  WIDGET_ACTION_BAR_HEIGHT,
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
} from '../../canvas-runtime/canvasInteraction';
import {
  computeGestureZoomFactor,
  computeWheelZoomFactor,
  isWebKitGestureDedupActive,
  normalizeWheelDelta,
  panViewport,
  type ViewportState,
  WEBKIT_GESTURE_DEDUP_WINDOW_MS,
  zoomViewportAt,
} from '../../canvas-runtime/Viewport';
import {
  CANVAS_ZOOM_PASS_THROUGH_SCALE,
  createWheelGestureLockState,
  isNewWheelGestureRound,
  resolveWheelGestureLock,
  type WheelGestureLockState,
} from '../../canvas-runtime/wheelGestureLock';
import { createWheelInteractionClassTracker } from './wheelInteractionTracker';
import type { CanvasLayoutItem, EdgeDirection, WidgetBundleDto } from '../../generated/protocol';
import type {
  PanPointerGesture,
  WebKitGestureEvent,
  WebKitGestureState,
} from './types';

/**
 * Determine whether a pointerdown target represents the empty canvas background
 * rather than an interactive widget card or its controls.
 */
export function isCanvasPanTarget(
  target: EventTarget | null,
  currentTarget: EventTarget | null,
): boolean {
  if (!target) return false;
  if (target === currentTarget) return true;
  const candidate = target as { classList?: { contains?: (token: string) => boolean } };
  if (typeof candidate.classList?.contains === 'function') {
    return (
      candidate.classList.contains('hybrid-canvas-root') ||
      candidate.classList.contains('hybrid-canvas-stage')
    );
  }
  return false;
}

export function hasScrollableCardAncestor(
  target: EventTarget | null,
  deltaX: number,
  deltaY: number,
  requireRoomInDirection: boolean,
): boolean {
  if (!(target instanceof Element)) return false;
  const frame = target.closest('.widget-frame');
  if (!frame) return false;
  let cur: Element | null = target;
  while (cur && cur !== frame) {
    const style = window.getComputedStyle(cur);
    if (
      canElementConsumeWheel(
        {
          overflowY: style.overflowY,
          overflowX: style.overflowX,
          scrollHeight: cur.scrollHeight,
          clientHeight: cur.clientHeight,
          scrollTop: cur.scrollTop,
          scrollWidth: cur.scrollWidth,
          clientWidth: cur.clientWidth,
          scrollLeft: cur.scrollLeft,
        },
        deltaX,
        deltaY,
        requireRoomInDirection,
      )
    ) {
      return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

export interface WheelCardTargetResolution {
  cardId: string | null;
  isActiveGraphStage: boolean;
}

export function isActiveGraphStageTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest('.artifact-graph-detail-panel, .artifact-graph-inspector')) {
    return false;
  }
  const graphCard = target.closest('.artifact-graph-root, [data-testid="artifact-graph-card"]');
  if (!graphCard) return false;
  return (
    graphCard.getAttribute('data-graph-wheel-active') === 'true' &&
    Boolean(target.closest('[data-testid="graph-stage"]'))
  );
}

/**
 * Determine whether a `wheel` target resides inside a card that can own the
 * gesture at start (`requireRoomInDirection = true`), respecting Living Graph
 * small-card activation and detail-panel scroll isolation.
 */
export function resolveWheelCardTarget(
  target: EventTarget | null,
  deltaX: number,
  deltaY: number,
  isZoomGesture: boolean,
): WheelCardTargetResolution {
  if (!(target instanceof Element)) {
    return { cardId: null, isActiveGraphStage: false };
  }
  const frame = target.closest('.widget-frame');
  if (!frame) {
    return { cardId: null, isActiveGraphStage: false };
  }
  const cardId =
    frame.getAttribute('data-widget-id') ??
    frame.getAttribute('data-session-id') ??
    'card';

  const graphCard = target.closest('.artifact-graph-root, [data-testid="artifact-graph-card"]');
  if (graphCard) {
    if (target.closest('.artifact-graph-detail-panel, .artifact-graph-inspector')) {
      if (isZoomGesture) {
        return { cardId: null, isActiveGraphStage: false };
      }
      return hasScrollableCardAncestor(target, deltaX, deltaY, true)
        ? { cardId, isActiveGraphStage: false }
        : { cardId: null, isActiveGraphStage: false };
    }
    const activeStage = isActiveGraphStageTarget(target);
    return activeStage
      ? { cardId, isActiveGraphStage: true }
      : { cardId: null, isActiveGraphStage: false };
  }

  if (isZoomGesture) {
    return { cardId: null, isActiveGraphStage: false };
  }

  return hasScrollableCardAncestor(target, deltaX, deltaY, true)
    ? { cardId, isActiveGraphStage: false }
    : { cardId: null, isActiveGraphStage: false };
}

export function createPanPointerGesture(
  e: React.PointerEvent<Element>,
  captureEl: Element | null,
  clearSelectionOnClick: boolean,
): PanPointerGesture {
  return {
    kind: 'pan',
    pointerId: e.pointerId,
    captureEl,
    startX: e.clientX,
    startY: e.clientY,
    lastX: e.clientX,
    lastY: e.clientY,
    pendingDx: 0,
    pendingDy: 0,
    clearSelectionOnClick,
    activated: false,
  };
}

export function applyPanPointerMove(gesture: PanPointerGesture, e: PointerEvent): void {
  gesture.pendingDx += e.clientX - gesture.lastX;
  gesture.pendingDy += e.clientY - gesture.lastY;
  gesture.lastX = e.clientX;
  gesture.lastY = e.clientY;
}

export function flushPanPointerFrame(
  gesture: PanPointerGesture,
  onViewportChange: React.Dispatch<React.SetStateAction<ViewportState>>,
): void {
  const dx = gesture.pendingDx;
  const dy = gesture.pendingDy;
  if (dx !== 0 || dy !== 0) {
    gesture.pendingDx = 0;
    gesture.pendingDy = 0;
    onViewportChange((prev) => panViewport(prev, dx, dy));
  }
}

export function finishPanPointerGesture(
  gesture: PanPointerGesture,
  e: PointerEvent,
  options: {
    onViewportChange: React.Dispatch<React.SetStateAction<ViewportState>>;
    selectedIds: Set<string>;
    setSelectedIds: React.Dispatch<React.SetStateAction<Set<string>>>;
    setIsPanning: React.Dispatch<React.SetStateAction<boolean>>;
    suppressStageClickRef: React.RefObject<boolean>;
  },
): void {
  if (gesture.activated) {
    const finalDx = gesture.pendingDx + (e.clientX - gesture.lastX);
    const finalDy = gesture.pendingDy + (e.clientY - gesture.lastY);
    if (finalDx !== 0 || finalDy !== 0) {
      options.onViewportChange((prev) => panViewport(prev, finalDx, finalDy));
    }
  } else if (gesture.clearSelectionOnClick && options.selectedIds.size > 0) {
    options.setSelectedIds(new Set());
  }
  options.setIsPanning(false);
  if (options.suppressStageClickRef.current) {
    window.setTimeout(() => {
      options.suppressStageClickRef.current = false;
    }, 0);
  }
}

export interface UseWheelAndPinchZoomParams {
  rootRef: React.RefObject<HTMLDivElement | null>;
  cardFrameRefs: React.RefObject<Map<string, HTMLDivElement>>;
  webkitGestureStateRef: React.RefObject<WebKitGestureState>;
  wheelGestureLockRef: React.RefObject<WheelGestureLockState>;
  viewportRef: React.RefObject<ViewportState>;
  viewportSizeRef: React.RefObject<{ width: number; height: number }>;
  rightReservedWidthRef: React.RefObject<number>;
  activeEdgeRef: React.RefObject<EdgeDirection | null>;
  isEdgeAdaptedRef: React.RefObject<boolean>;
  visibleBundlesRef: React.RefObject<Array<WidgetBundleDto & { layout: CanvasLayoutItem }>>;
  extraCardLayoutsRef: React.RefObject<CanvasLayoutItem[]>;
  spaceHeldRef: React.RefObject<boolean>;
  onViewportChangeRef: React.RefObject<React.Dispatch<React.SetStateAction<ViewportState>>>;
}

// Bind native non-passive capture-phase wheel & WebKit gesture* listeners directly on the canvas root
// so macOS trackpad two-finger pan, pinch-to-zoom, and Cmd/Ctrl+wheel enforce wheel gesture
// ownership locks before child card listeners and reliably preventDefault() without WKWebView bounce.
export function useWheelAndPinchZoom({
  rootRef,
  cardFrameRefs,
  webkitGestureStateRef,
  wheelGestureLockRef,
  viewportRef,
  viewportSizeRef,
  rightReservedWidthRef,
  activeEdgeRef,
  isEdgeAdaptedRef,
  visibleBundlesRef,
  extraCardLayoutsRef,
  spaceHeldRef,
  onViewportChangeRef,
}: UseWheelAndPinchZoomParams): void {
  useEffect(() => {
    const rootEl = rootRef.current;
    if (!rootEl) return;

    const wheelTracker = createWheelInteractionClassTracker(rootEl);

    const resetWebKitGesture = () => {
      webkitGestureStateRef.current.active = false;
      webkitGestureStateRef.current.lastScale = 1;
      webkitGestureStateRef.current.lastTs = 0;
    };

    const resetWheelAndWebKit = () => {
      resetWebKitGesture();
      wheelGestureLockRef.current = createWheelGestureLockState();
      wheelTracker.clear();
    };

    const resolveCursorInRoot = (event: {
      clientX?: number;
      clientY?: number;
      pageX?: number;
      pageY?: number;
    }): { x: number; y: number } => {
      const rootRect = rootEl.getBoundingClientRect();
      const originX = rootRect.left;
      const originY = rootRect.top;
      if (
        typeof event.clientX === 'number' &&
        Number.isFinite(event.clientX) &&
        typeof event.clientY === 'number' &&
        Number.isFinite(event.clientY)
      ) {
        return {
          x: event.clientX - originX,
          y: event.clientY - originY,
        };
      }
      if (
        typeof event.pageX === 'number' &&
        Number.isFinite(event.pageX) &&
        typeof event.pageY === 'number' &&
        Number.isFinite(event.pageY)
      ) {
        return {
          x: event.pageX - window.scrollX - originX,
          y: event.pageY - window.scrollY - originY,
        };
      }
      const fallbackW = rootRect.width > 0 ? rootRect.width : viewportSizeRef.current.width;
      const fallbackH = rootRect.height > 0 ? rootRect.height : viewportSizeRef.current.height;
      return {
        x: fallbackW / 2,
        y: fallbackH / 2,
      };
    };

    const handleNativeWheel = (e: WheelEvent) => {
      const isZoomGesture = e.ctrlKey || e.metaKey;
      const currentViewportSize = viewportSizeRef.current;
      const { dx, dy } = normalizeWheelDelta(
        e.deltaX,
        e.deltaY,
        e.deltaMode,
        currentViewportSize,
      );

      if (!isZoomGesture && dx === 0 && dy === 0) {
        return;
      }

      const nowMs = Date.now();
      const clientX = typeof e.clientX === 'number' ? e.clientX : Number.NaN;
      const clientY = typeof e.clientY === 'number' ? e.clientY : Number.NaN;
      const canvasScale = viewportRef.current.scale;
      const spaceHeld = spaceHeldRef.current;

      const isNewRound = isNewWheelGestureRound(
        wheelGestureLockRef.current,
        nowMs,
        clientX,
        clientY,
      );

      let targetCardId: string | null = null;
      let isActiveGraphZoomTarget = false;

      if (
        !spaceHeld &&
        canvasScale >= CANVAS_ZOOM_PASS_THROUGH_SCALE &&
        (isNewRound || isZoomGesture)
      ) {
        const resolved = resolveWheelCardTarget(e.target, dx, dy, isZoomGesture);
        targetCardId = resolved.cardId;
        isActiveGraphZoomTarget = resolved.isActiveGraphStage;
      }

      const decision = resolveWheelGestureLock(wheelGestureLockRef.current, {
        nowMs,
        clientX,
        clientY,
        isZoomGesture,
        spaceHeld,
        canvasScale,
        targetCardId,
        isActiveGraphZoomTarget,
      });
      wheelGestureLockRef.current = decision.nextState;

      if (decision.owner === 'card') {
        if (isActiveGraphStageTarget(e.target)) {
          return;
        }
        // Same-round inertia tail after reaching card scroll boundary: keep locked to
        // the card so the canvas does not suddenly jump, while preventing overscroll.
        if (!decision.isNewRound && !hasScrollableCardAncestor(e.target, dx, dy, true)) {
          e.preventDefault();
        }
        return;
      }

      e.preventDefault();
      e.stopPropagation();

      if (isZoomGesture) {
        const gestureState = webkitGestureStateRef.current;
        if (isWebKitGestureDedupActive(gestureState, Date.now(), WEBKIT_GESTURE_DEDUP_WINDOW_MS)) {
          return;
        }
        if (dy === 0) {
          return;
        }
        const factor = computeWheelZoomFactor(dy);
        if (factor === 1) {
          return;
        }
        wheelTracker.mark();
        const cursor = resolveCursorInRoot(e);
        onViewportChangeRef.current((prev) => zoomViewportAt(prev, factor, cursor.x, cursor.y));
        return;
      }

      if (dx === 0 && dy === 0) {
        return;
      }

      wheelTracker.mark();

      if (isEdgeAdaptedRef.current) {
        const currentBundles = visibleBundlesRef.current;
        const allLayouts = [
          ...currentBundles.map((b) => b.layout),
          ...extraCardLayoutsRef.current,
        ].filter((layout) => !layout.pinned);
        const edge = activeEdgeRef.current;
        if (edge === 'left' || edge === 'right') {
          const bundleMap = new Map(currentBundles.map((b) => [b.package.manifest.id, b]));
          const totalBottom = allLayouts.reduce((max, layout) => {
            const el = cardFrameRefs.current.get(layout.widgetId);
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
          }, currentViewportSize.height);
          const minOffsetY = Math.min(0, currentViewportSize.height - totalBottom);
          onViewportChangeRef.current((prev) => {
            const nextOffsetY = Math.max(minOffsetY, Math.min(0, prev.offsetY - dy));
            if (prev.offsetX === 0 && nextOffsetY === prev.offsetY) {
              return prev;
            }
            return {
              ...prev,
              offsetX: 0,
              offsetY: nextOffsetY,
            };
          });
        } else {
          const delta = Math.abs(dx) > Math.abs(dy) ? dx : dy;
          const totalRight = allLayouts.reduce(
            (max, layout) => Math.max(max, layout.x + layout.w + WIDGET_FRAME_BORDER_PX + 32),
            currentViewportSize.width,
          );
          const visibleWidth = Math.max(
            240,
            currentViewportSize.width - Math.max(0, rightReservedWidthRef.current),
          );
          const minOffsetX = Math.min(0, visibleWidth - totalRight);
          onViewportChangeRef.current((prev) => {
            const nextOffsetX = Math.max(minOffsetX, Math.min(0, prev.offsetX - delta));
            if (prev.offsetY === 0 && nextOffsetX === prev.offsetX) {
              return prev;
            }
            return {
              ...prev,
              offsetY: 0,
              offsetX: nextOffsetX,
            };
          });
        }
        return;
      }

      onViewportChangeRef.current((prev) => panViewport(prev, -dx, -dy));
    };

    const handleGestureStart: EventListener = (rawEvent) => {
      const e = rawEvent as WebKitGestureEvent;
      e.preventDefault();
      wheelTracker.mark();
      const startScale =
        typeof e.scale === 'number' && Number.isFinite(e.scale) && e.scale > 0 ? e.scale : 1;
      webkitGestureStateRef.current.active = true;
      webkitGestureStateRef.current.lastScale = startScale;
      webkitGestureStateRef.current.lastTs = Date.now();
    };

    const handleGestureChange: EventListener = (rawEvent) => {
      const e = rawEvent as WebKitGestureEvent;
      e.preventDefault();
      wheelTracker.mark();
      if (typeof e.scale !== 'number' || !Number.isFinite(e.scale) || e.scale <= 0) {
        return;
      }
      const gestureState = webkitGestureStateRef.current;
      const prevScale =
        gestureState.active && gestureState.lastScale > 0 ? gestureState.lastScale : 1;
      const factor = computeGestureZoomFactor(e.scale, prevScale);
      if (gestureState.active) {
        gestureState.lastScale = e.scale;
        gestureState.lastTs = Date.now();
      }
      if (factor === 1) {
        return;
      }
      const cursor = resolveCursorInRoot(e);
      onViewportChangeRef.current((prev) => zoomViewportAt(prev, factor, cursor.x, cursor.y));
    };

    const handleGestureEnd: EventListener = (rawEvent) => {
      rawEvent.preventDefault();
      resetWebKitGesture();
      wheelTracker.clear();
    };

    rootEl.addEventListener('wheel', handleNativeWheel, { passive: false, capture: true });
    rootEl.addEventListener('gesturestart', handleGestureStart, { passive: false });
    rootEl.addEventListener('gesturechange', handleGestureChange, { passive: false });
    rootEl.addEventListener('gestureend', handleGestureEnd, { passive: false });
    window.addEventListener('blur', resetWheelAndWebKit);

    return () => {
      rootEl.removeEventListener('wheel', handleNativeWheel, { capture: true });
      rootEl.removeEventListener('gesturestart', handleGestureStart);
      rootEl.removeEventListener('gesturechange', handleGestureChange);
      rootEl.removeEventListener('gestureend', handleGestureEnd);
      window.removeEventListener('blur', resetWheelAndWebKit);
      resetWheelAndWebKit();
    };
  }, [
    activeEdgeRef,
    cardFrameRefs,
    extraCardLayoutsRef,
    isEdgeAdaptedRef,
    onViewportChangeRef,
    rightReservedWidthRef,
    rootRef,
    spaceHeldRef,
    viewportRef,
    viewportSizeRef,
    visibleBundlesRef,
    webkitGestureStateRef,
    wheelGestureLockRef,
  ]);
}
