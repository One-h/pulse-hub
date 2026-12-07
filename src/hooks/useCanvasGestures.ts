import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { getVisibleBarActions } from '../canvas-runtime/cardGeometry';
import {
  canElementConsumeWheel,
  clientRectToCanvasRect,
  computeGroupDragLayouts,
  exceedsDragThreshold,
  findIntersectingWidgetIds,
  isBlockedUiOverlayTarget,
  isEditableEventTarget,
  mergeMarqueeSelection,
  normalizeRect,
  resolveCanvasShortcut,
  resolveEmptySpacePointerGesture,
  shouldInterceptCardPointerForPan,
  toggleWidgetSelection,
  WIDGET_ACTION_BAR_HEIGHT,
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
  type DragItemSnapshot,
  type Rect,
  type WidgetBounds,
} from '../canvas-runtime/canvasInteraction';
import {
  clampPinnedPosition,
  clampPinnedSize,
  type PinnedSafeInsets,
} from '../canvas-runtime/pinnedLayout';
import {
  computeGestureZoomFactor,
  computeResizedSize,
  computeWheelZoomFactor,
  normalizeWheelDelta,
  panViewport,
  snapToGrid,
  type ViewportState,
  zoomViewportAt,
} from '../canvas-runtime/Viewport';

export interface WebKitGestureEvent extends UIEvent {
  readonly scale?: number;
  readonly rotation?: number;
  readonly clientX?: number;
  readonly clientY?: number;
  readonly pageX?: number;
  readonly pageY?: number;
}

const WEBKIT_GESTURE_DEDUP_WINDOW_MS = 1000;
import type { CanvasLayoutItem, EdgeDirection, WidgetBundleDto } from '../generated/protocol';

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

function isInteractiveElement(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest('button, a, input, textarea, select, [role="button"], [role="tab"]'),
  );
}

function hasScrollableCardAncestor(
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

type PointerGesture =
  | {
      kind: 'pan';
      pointerId: number;
      captureEl: Element | null;
      startX: number;
      startY: number;
      lastX: number;
      lastY: number;
      pendingDx: number;
      pendingDy: number;
      clearSelectionOnClick: boolean;
      activated: boolean;
    }
  | {
      kind: 'drag';
      pointerId: number;
      captureEl: Element | null;
      startX: number;
      startY: number;
      anchorId: string;
      shiftKey: boolean;
      wasSelectedAtDown: boolean;
      pinned: boolean;
      outerW: number;
      outerH: number;
      items: DragItemSnapshot[];
      dx: number;
      dy: number;
      activated: boolean;
    }
  | {
      kind: 'resize';
      pointerId: number;
      captureEl: Element | null;
      startX: number;
      startY: number;
      id: string;
      origW: number;
      origH: number;
      x: number;
      y: number;
      zIndex: number;
      pinned: boolean;
      extraW: number;
      extraH: number;
      w: number;
      h: number;
      activated: boolean;
    }
  | {
      kind: 'marquee';
      pointerId: number;
      captureEl: Element | null;
      startX: number;
      startY: number;
      curX: number;
      curY: number;
      shiftKey: boolean;
      baseSelectedIds: Set<string>;
      activated: boolean;
    };

const EMPTY_EXTRA_LAYOUTS: CanvasLayoutItem[] = [];

export interface DragPreviewState {
  ids: Set<string>;
  dx: number;
  dy: number;
}

export interface ResizingPreviewState {
  id: string;
  w: number;
  h: number;
}

export interface FocusSelectRequest {
  cardId: string;
  seq: number;
}

export interface UseCanvasGesturesParams {
  rootRef: React.RefObject<HTMLDivElement | null>;
  cardFrameRefs: React.RefObject<Map<string, HTMLDivElement>>;
  activeCanvasId: string;
  activeEdge: EdgeDirection | null;
  isEdgeAdapted: boolean;
  visibleBundles: Array<WidgetBundleDto & { layout: CanvasLayoutItem }>;
  extraCardLayouts?: CanvasLayoutItem[];
  visibleIdSet: Set<string>;
  viewport: ViewportState;
  viewportSize: { width: number; height: number };
  rightReservedWidth?: number;
  pinnedSafeInsets?: PinnedSafeInsets;
  marqueeMode: boolean;
  spaceHeld: boolean;
  windowHidden: boolean;
  focusSelectRequest?: FocusSelectRequest | null;
  onViewportChange: React.Dispatch<React.SetStateAction<ViewportState>>;
  onChangeMarqueeMode: (enabled: boolean) => void;
  onSpaceHeldChange: (held: boolean) => void;
  onSelectionCountChange?: (count: number) => void;
  onLayoutChange: (item: CanvasLayoutItem, options?: { persist?: boolean }) => void;
  onBatchLayoutChange?: (items: CanvasLayoutItem[], options?: { persist?: boolean }) => void;
}

export function useCanvasGestures({
  rootRef,
  cardFrameRefs,
  activeCanvasId,
  activeEdge,
  isEdgeAdapted,
  visibleBundles,
  extraCardLayouts = EMPTY_EXTRA_LAYOUTS,
  visibleIdSet,
  viewport,
  viewportSize,
  rightReservedWidth = 0,
  pinnedSafeInsets,
  marqueeMode,
  spaceHeld,
  windowHidden,
  focusSelectRequest,
  onViewportChange,
  onChangeMarqueeMode,
  onSpaceHeldChange,
  onSelectionCountChange,
  onLayoutChange,
  onBatchLayoutChange,
}: UseCanvasGesturesParams) {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [isPanning, setIsPanning] = useState(false);
  const [isMarquee, setIsMarquee] = useState(false);
  const [marqueeBox, setMarqueeBox] = useState<Rect | null>(null);
  const [dragPreview, setDragPreview] = useState<DragPreviewState | null>(null);
  const [resizingPreview, setResizingPreview] = useState<ResizingPreviewState | null>(null);

  const gestureRef = useRef<PointerGesture | null>(null);
  const detachListenersRef = useRef<(() => void) | null>(null);
  const rafRef = useRef<number>(0);
  const suppressStageClickRef = useRef(false);
  const webkitGestureStateRef = useRef<{ active: boolean; lastScale: number; lastTs: number }>({
    active: false,
    lastScale: 1,
    lastTs: 0,
  });

  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const viewportSizeRef = useRef(viewportSize);
  viewportSizeRef.current = viewportSize;
  const rightReservedWidthRef = useRef(rightReservedWidth);
  rightReservedWidthRef.current = rightReservedWidth;
  const pinnedSafeInsetsRef = useRef(pinnedSafeInsets);
  pinnedSafeInsetsRef.current = pinnedSafeInsets;
  const activeCanvasIdRef = useRef(activeCanvasId);
  activeCanvasIdRef.current = activeCanvasId;
  const activeEdgeRef = useRef(activeEdge);
  activeEdgeRef.current = activeEdge;
  const isEdgeAdaptedRef = useRef(isEdgeAdapted);
  isEdgeAdaptedRef.current = isEdgeAdapted;
  const visibleBundlesRef = useRef(visibleBundles);
  visibleBundlesRef.current = visibleBundles;
  const extraCardLayoutsRef = useRef(extraCardLayouts);
  extraCardLayoutsRef.current = extraCardLayouts;
  const selectedIdsRef = useRef(selectedIds);
  selectedIdsRef.current = selectedIds;
  const marqueeModeRef = useRef(marqueeMode);
  marqueeModeRef.current = marqueeMode;
  const spaceHeldRef = useRef(spaceHeld);
  spaceHeldRef.current = spaceHeld;

  const onViewportChangeRef = useRef(onViewportChange);
  onViewportChangeRef.current = onViewportChange;
  const onChangeMarqueeModeRef = useRef(onChangeMarqueeMode);
  onChangeMarqueeModeRef.current = onChangeMarqueeMode;
  const onSpaceHeldChangeRef = useRef(onSpaceHeldChange);
  onSpaceHeldChangeRef.current = onSpaceHeldChange;
  const onLayoutChangeRef = useRef(onLayoutChange);
  onLayoutChangeRef.current = onLayoutChange;
  const onBatchLayoutChangeRef = useRef(onBatchLayoutChange);
  onBatchLayoutChangeRef.current = onBatchLayoutChange;

  const commitBatchLayouts = useCallback(
    (items: CanvasLayoutItem[], options?: { persist?: boolean }) => {
      if (items.length === 0) return;
      if (onBatchLayoutChangeRef.current) {
        onBatchLayoutChangeRef.current(items, options);
      } else {
        for (const item of items) {
          onLayoutChangeRef.current(item, options);
        }
      }
    },
    [],
  );

  const unlockInteractionUi = useCallback((gesture: PointerGesture | null) => {
    document.body.classList.remove('ph-canvas-interacting');
    if (
      gesture?.activated &&
      gesture.captureEl &&
      typeof gesture.captureEl.releasePointerCapture === 'function'
    ) {
      try {
        if (
          typeof gesture.captureEl.hasPointerCapture !== 'function' ||
          gesture.captureEl.hasPointerCapture(gesture.pointerId)
        ) {
          gesture.captureEl.releasePointerCapture(gesture.pointerId);
        }
      } catch {
        // Ignore if pointer already released natively or element detached
      }
    }
  }, []);

  const clearGestureVisuals = useCallback(() => {
    if (rafRef.current !== 0) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    setIsPanning(false);
    setIsMarquee(false);
    setMarqueeBox(null);
    setDragPreview(null);
    setResizingPreview(null);
  }, []);

  const cancelActiveGesture = useCallback(() => {
    const g = gestureRef.current;
    gestureRef.current = null;
    suppressStageClickRef.current = false;
    detachListenersRef.current?.();
    detachListenersRef.current = null;
    unlockInteractionUi(g);
    clearGestureVisuals();
  }, [clearGestureVisuals, unlockInteractionUi]);

  // Clear active gestures and selection when switching canvases
  useEffect(() => {
    cancelActiveGesture();
    webkitGestureStateRef.current.active = false;
    webkitGestureStateRef.current.lastScale = 1;
    webkitGestureStateRef.current.lastTs = 0;
    setSelectedIds(new Set());
  }, [activeCanvasId, cancelActiveGesture]);

  const lastAppliedFocusSeqRef = useRef<number>(0);

  // Programmatic card selection (e.g. clicking a lineage parent jump link)
  useEffect(() => {
    if (!focusSelectRequest || focusSelectRequest.seq === lastAppliedFocusSeqRef.current) {
      return;
    }
    if (!visibleIdSet.has(focusSelectRequest.cardId)) {
      return;
    }
    lastAppliedFocusSeqRef.current = focusSelectRequest.seq;
    setSelectedIds(new Set([focusSelectRequest.cardId]));
  }, [focusSelectRequest, visibleIdSet]);

  // Prune selection if a card is removed or hidden from the active canvas
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (visibleIdSet.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [visibleIdSet]);

  useEffect(() => {
    onSelectionCountChange?.(selectedIds.size);
  }, [selectedIds, onSelectionCountChange]);

  // Release body lock, window listeners, and any active gesture RAF on unmount
  useEffect(() => {
    return () => {
      detachListenersRef.current?.();
      detachListenersRef.current = null;
      document.body.classList.remove('ph-canvas-interacting');
      if (rafRef.current !== 0) {
        window.cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  // Reset temporary Space-pan when window blurs or hides
  useEffect(() => {
    if (windowHidden && spaceHeldRef.current) {
      spaceHeldRef.current = false;
      onSpaceHeldChangeRef.current(false);
    }
  }, [windowHidden]);

  useEffect(() => {
    const releaseSpace = () => {
      if (spaceHeldRef.current) {
        spaceHeldRef.current = false;
        onSpaceHeldChangeRef.current(false);
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (
        isEditableEventTarget(e.target) ||
        isEditableEventTarget(document.activeElement) ||
        isBlockedUiOverlayTarget(e.target) ||
        isBlockedUiOverlayTarget(document.activeElement) ||
        Boolean(document.querySelector('.modal-backdrop'))
      ) {
        return;
      }

      const action = resolveCanvasShortcut(e, e.target);
      if (!action) return;

      if (action.type === 'space-pan') {
        e.preventDefault();
        if (!spaceHeldRef.current) {
          spaceHeldRef.current = true;
          onSpaceHeldChangeRef.current(true);
        }
        return;
      }

      if (action.type === 'exit-marquee-and-clear') {
        if (gestureRef.current) {
          cancelActiveGesture();
        }
        if (marqueeModeRef.current) {
          onChangeMarqueeModeRef.current(false);
        }
        if (selectedIdsRef.current.size > 0) {
          setSelectedIds(new Set());
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' || e.key === ' ') {
        if (spaceHeldRef.current) {
          e.preventDefault();
          spaceHeldRef.current = false;
          onSpaceHeldChangeRef.current(false);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', releaseSpace);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', releaseSpace);
    };
  }, [cancelActiveGesture]);

  const computeWidgetBoundsList = useCallback((): WidgetBounds[] => {
    const widgetBounds = visibleBundlesRef.current
      .filter((bundle) => !bundle.layout.pinned)
      .map((bundle) => {
        const id = bundle.package.manifest.id;
        const layout = bundle.layout;
        const hasActions = (bundle.package.manifest.actions?.length ?? 0) > 0;
        const el = cardFrameRefs.current.get(id);
        const totalW =
          el && el.offsetWidth > 0 ? el.offsetWidth : layout.w + WIDGET_FRAME_BORDER_PX;
        const totalH =
          el && el.offsetHeight > 0
            ? el.offsetHeight
            : layout.h +
              WIDGET_HEADER_HEIGHT +
              (hasActions ? WIDGET_ACTION_BAR_HEIGHT : 0) +
              WIDGET_FRAME_BORDER_PX;
        return {
          id,
          rect: {
            x: layout.x,
            y: layout.y,
            w: totalW,
            h: totalH,
          },
        };
      });

    const extraBounds = extraCardLayoutsRef.current
      .filter((layout) => !layout.pinned)
      .map((layout) => {
        const el = cardFrameRefs.current.get(layout.widgetId);
        const totalW =
          el && el.offsetWidth > 0 ? el.offsetWidth : layout.w + WIDGET_FRAME_BORDER_PX;
        const totalH =
          el && el.offsetHeight > 0
            ? el.offsetHeight
            : layout.h + WIDGET_HEADER_HEIGHT + WIDGET_FRAME_BORDER_PX;
        return {
          id: layout.widgetId,
          rect: {
            x: layout.x,
            y: layout.y,
            w: totalW,
            h: totalH,
          },
        };
      });

    return [...widgetBounds, ...extraBounds];
  }, [cardFrameRefs]);

  const updateMarqueeSelectionForCoords = useCallback(
    (
      startX: number,
      startY: number,
      curX: number,
      curY: number,
      baseIds: Set<string>,
      additive: boolean,
    ) => {
      const rootRect = rootRef.current?.getBoundingClientRect();
      const originX = rootRect?.left ?? 0;
      const originY = rootRect?.top ?? 0;
      const screenRect = normalizeRect(startX, startY, curX, curY);
      const localBox: Rect = {
        x: screenRect.x - originX,
        y: screenRect.y - originY,
        w: screenRect.w,
        h: screenRect.h,
      };
      setMarqueeBox(localBox);

      const canvasRect = clientRectToCanvasRect(
        screenRect,
        viewportRef.current,
        originX,
        originY,
      );
      const hitIds = findIntersectingWidgetIds(canvasRect, computeWidgetBoundsList());
      setSelectedIds(mergeMarqueeSelection(baseIds, hitIds, additive));
    },
    [computeWidgetBoundsList, rootRef],
  );

  // Synchronously attach window pointer listeners on gesture start so fast first-frame moves never drop
  const beginGesture = useCallback(
    (gesture: PointerGesture) => {
      if (gestureRef.current) {
        cancelActiveGesture();
      }
      gestureRef.current = gesture;

      const flushFrame = () => {
        rafRef.current = 0;
        const g = gestureRef.current;
        if (!g || !g.activated) return;

        if (g.kind === 'pan') {
          const dx = g.pendingDx;
          const dy = g.pendingDy;
          if (dx !== 0 || dy !== 0) {
            g.pendingDx = 0;
            g.pendingDy = 0;
            onViewportChangeRef.current((prev) => panViewport(prev, dx, dy));
          }
          return;
        }

        if (g.kind === 'drag') {
          setDragPreview({
            ids: new Set(g.items.map((item) => item.widgetId)),
            dx: g.dx,
            dy: g.dy,
          });
          return;
        }

        if (g.kind === 'resize') {
          setResizingPreview({ id: g.id, w: g.w, h: g.h });
          return;
        }

        if (g.kind === 'marquee') {
          updateMarqueeSelectionForCoords(
            g.startX,
            g.startY,
            g.curX,
            g.curY,
            g.baseSelectedIds,
            g.shiftKey,
          );
        }
      };

      const scheduleFrame = () => {
        if (rafRef.current === 0) {
          rafRef.current = window.requestAnimationFrame(flushFrame);
        }
      };

      const activateGesture = (g: PointerGesture) => {
        g.activated = true;
        document.body.classList.add('ph-canvas-interacting');
        window.getSelection()?.removeAllRanges();

        if (g.captureEl && typeof g.captureEl.setPointerCapture === 'function') {
          try {
            g.captureEl.setPointerCapture(g.pointerId);
          } catch {
            // Ignore in synthetic environments without active pointer state
          }
        }

        if (g.kind === 'pan') {
          setIsPanning(true);
        } else if (g.kind === 'marquee') {
          setIsMarquee(true);
        } else if (g.kind === 'drag') {
          if (g.shiftKey && !g.wasSelectedAtDown) {
            setSelectedIds((prev) => new Set([...prev, g.anchorId]));
          } else if (!g.shiftKey && !g.wasSelectedAtDown) {
            setSelectedIds(new Set([g.anchorId]));
          }
        }
      };

      const handleMove = (e: PointerEvent) => {
        const g = gestureRef.current;
        if (!g || e.pointerId !== g.pointerId) return;

        if (!g.activated) {
          if (!exceedsDragThreshold(e.clientX - g.startX, e.clientY - g.startY)) {
            return;
          }
          activateGesture(g);
        }

        const scale = viewportRef.current.scale > 0 ? viewportRef.current.scale : 1;

        if (g.kind === 'pan') {
          g.pendingDx += e.clientX - g.lastX;
          g.pendingDy += e.clientY - g.lastY;
          g.lastX = e.clientX;
          g.lastY = e.clientY;
          scheduleFrame();
          return;
        }

        if (g.kind === 'drag') {
          if (g.pinned && g.items[0]) {
            const anchor = g.items[0];
            const rawDx = e.clientX - g.startX;
            const rawDy = e.clientY - g.startY;
            const clamped = clampPinnedPosition(
              anchor.origX + rawDx,
              anchor.origY + rawDy,
              g.outerW,
              g.outerH,
              viewportSizeRef.current,
              pinnedSafeInsetsRef.current,
            );
            g.dx = clamped.x - anchor.origX;
            g.dy = clamped.y - anchor.origY;
          } else {
            g.dx = (e.clientX - g.startX) / scale;
            g.dy = (e.clientY - g.startY) / scale;
          }
          scheduleFrame();
          return;
        }

        if (g.kind === 'resize') {
          const effectiveScale = g.pinned ? 1 : scale;
          const dx = (e.clientX - g.startX) / effectiveScale;
          const dy = (e.clientY - g.startY) / effectiveScale;
          const resized = computeResizedSize(g.origW, g.origH, dx, dy);
          const nextSize = g.pinned
            ? clampPinnedSize(
                g.x,
                g.y,
                resized.w,
                resized.h,
                viewportSizeRef.current,
                g.extraW,
                g.extraH,
                pinnedSafeInsetsRef.current,
              )
            : resized;
          g.w = nextSize.w;
          g.h = nextSize.h;
          scheduleFrame();
          return;
        }

        if (g.kind === 'marquee') {
          g.curX = e.clientX;
          g.curY = e.clientY;
          scheduleFrame();
        }
      };

      const handleUpOrCancel = (e: PointerEvent) => {
        const g = gestureRef.current;
        if (!g || e.pointerId !== g.pointerId) return;

        gestureRef.current = null;
        detachListenersRef.current?.();
        detachListenersRef.current = null;
        unlockInteractionUi(g);
        if (rafRef.current !== 0) {
          window.cancelAnimationFrame(rafRef.current);
          rafRef.current = 0;
        }

        if (e.type === 'pointercancel') {
          suppressStageClickRef.current = false;
          clearGestureVisuals();
          return;
        }

        const scale = viewportRef.current.scale > 0 ? viewportRef.current.scale : 1;

        if (g.kind === 'pan') {
          if (g.activated) {
            const finalDx = g.pendingDx + (e.clientX - g.lastX);
            const finalDy = g.pendingDy + (e.clientY - g.lastY);
            if (finalDx !== 0 || finalDy !== 0) {
              onViewportChangeRef.current((prev) => panViewport(prev, finalDx, finalDy));
            }
          } else if (g.clearSelectionOnClick && selectedIdsRef.current.size > 0) {
            setSelectedIds(new Set());
          }
          setIsPanning(false);
          if (suppressStageClickRef.current) {
            window.setTimeout(() => {
              suppressStageClickRef.current = false;
            }, 0);
          }
          return;
        }

        if (g.kind === 'drag') {
          setDragPreview(null);
          if (g.activated) {
            if (g.pinned && g.items[0]) {
              const anchor = g.items[0];
              const finalDx = e.clientX - g.startX;
              const finalDy = e.clientY - g.startY;
              const snappedX = snapToGrid(anchor.origX + finalDx);
              const snappedY = snapToGrid(anchor.origY + finalDy);
              const clamped = clampPinnedPosition(
                snappedX,
                snappedY,
                g.outerW,
                g.outerH,
                viewportSizeRef.current,
                pinnedSafeInsetsRef.current,
              );
              const committed: CanvasLayoutItem = {
                canvasId: activeCanvasIdRef.current,
                widgetId: anchor.widgetId,
                x: clamped.x,
                y: clamped.y,
                w: anchor.w,
                h: anchor.h,
                visible: true,
                zIndex: anchor.zIndex,
                pinned: true,
              };
              if (committed.x !== anchor.origX || committed.y !== anchor.origY) {
                commitBatchLayouts([committed], { persist: true });
              }
            } else {
              const finalDx = (e.clientX - g.startX) / scale;
              const finalDy = (e.clientY - g.startY) / scale;
              const snapped = computeGroupDragLayouts(
                g.items,
                finalDx,
                finalDy,
                activeCanvasIdRef.current,
              );
              const moved = snapped.some(
                (item, idx) => item.x !== g.items[idx].origX || item.y !== g.items[idx].origY,
              );
              if (moved) {
                commitBatchLayouts(snapped, { persist: true });
              }
            }
          } else if (!g.pinned) {
            if (g.shiftKey) {
              setSelectedIds((prev) => toggleWidgetSelection(prev, g.anchorId));
            } else {
              setSelectedIds(new Set([g.anchorId]));
            }
          }
          return;
        }

        if (g.kind === 'resize') {
          setResizingPreview(null);
          if (g.activated) {
            const effectiveScale = g.pinned ? 1 : scale;
            const finalDx = (e.clientX - g.startX) / effectiveScale;
            const finalDy = (e.clientY - g.startY) / effectiveScale;
            const resized = computeResizedSize(g.origW, g.origH, finalDx, finalDy);
            const { w, h } = g.pinned
              ? clampPinnedSize(
                  g.x,
                  g.y,
                  resized.w,
                  resized.h,
                  viewportSizeRef.current,
                  g.extraW,
                  g.extraH,
                  pinnedSafeInsetsRef.current,
                )
              : resized;
            if (w !== g.origW || h !== g.origH) {
              onLayoutChangeRef.current(
                {
                  canvasId: activeCanvasIdRef.current,
                  widgetId: g.id,
                  x: g.x,
                  y: g.y,
                  w,
                  h,
                  visible: true,
                  zIndex: g.zIndex,
                  pinned: g.pinned,
                },
                { persist: true },
              );
            }
          }
          return;
        }

        if (g.kind === 'marquee') {
          setIsMarquee(false);
          setMarqueeBox(null);
          if (g.activated) {
            updateMarqueeSelectionForCoords(
              g.startX,
              g.startY,
              e.clientX,
              e.clientY,
              g.baseSelectedIds,
              g.shiftKey,
            );
            setMarqueeBox(null);
          } else if (!g.shiftKey && selectedIdsRef.current.size > 0) {
            setSelectedIds(new Set());
          }
        }
      };

      window.addEventListener('pointermove', handleMove);
      window.addEventListener('pointerup', handleUpOrCancel);
      window.addEventListener('pointercancel', handleUpOrCancel);
      detachListenersRef.current = () => {
        window.removeEventListener('pointermove', handleMove);
        window.removeEventListener('pointerup', handleUpOrCancel);
        window.removeEventListener('pointercancel', handleUpOrCancel);
      };
    },
    [
      cancelActiveGesture,
      clearGestureVisuals,
      commitBatchLayouts,
      unlockInteractionUi,
      updateMarqueeSelectionForCoords,
    ],
  );

  // Bind native non-passive wheel & WebKit gesture* listeners directly on the canvas root
  // so macOS trackpad two-finger pan, pinch-to-zoom, and Cmd/Ctrl+wheel reliably preventDefault()
  // without triggering WKWebView page zoom or horizontal back-swipe overscroll.
  useEffect(() => {
    const rootEl = rootRef.current;
    if (!rootEl) return;

    const resetWebKitGesture = () => {
      webkitGestureStateRef.current.active = false;
      webkitGestureStateRef.current.lastScale = 1;
      webkitGestureStateRef.current.lastTs = 0;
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

      if (!isZoomGesture && !spaceHeldRef.current) {
        if (e.target instanceof Element && e.target.closest('.card-ai-panel')) {
          return;
        }
        if (hasScrollableCardAncestor(e.target, dx, dy, isEdgeAdaptedRef.current)) {
          return;
        }
      }

      e.preventDefault();

      if (isZoomGesture) {
        const gestureState = webkitGestureStateRef.current;
        if (
          gestureState.active &&
          Date.now() - gestureState.lastTs < WEBKIT_GESTURE_DEDUP_WINDOW_MS
        ) {
          return;
        }
        if (dy === 0) {
          return;
        }
        const factor = computeWheelZoomFactor(dy);
        if (factor === 1) {
          return;
        }
        const cursor = resolveCursorInRoot(e);
        onViewportChangeRef.current((prev) => zoomViewportAt(prev, factor, cursor.x, cursor.y));
        return;
      }

      if (dx === 0 && dy === 0) {
        return;
      }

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
      const startScale =
        typeof e.scale === 'number' && Number.isFinite(e.scale) && e.scale > 0 ? e.scale : 1;
      webkitGestureStateRef.current.active = true;
      webkitGestureStateRef.current.lastScale = startScale;
      webkitGestureStateRef.current.lastTs = Date.now();
    };

    const handleGestureChange: EventListener = (rawEvent) => {
      const e = rawEvent as WebKitGestureEvent;
      e.preventDefault();
      if (typeof e.scale !== 'number' || !Number.isFinite(e.scale) || e.scale <= 0) {
        return;
      }
      const gestureState = webkitGestureStateRef.current;
      const prevScale = gestureState.active && gestureState.lastScale > 0 ? gestureState.lastScale : 1;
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
    };

    rootEl.addEventListener('wheel', handleNativeWheel, { passive: false });
    rootEl.addEventListener('gesturestart', handleGestureStart, { passive: false });
    rootEl.addEventListener('gesturechange', handleGestureChange, { passive: false });
    rootEl.addEventListener('gestureend', handleGestureEnd, { passive: false });
    window.addEventListener('blur', resetWebKitGesture);

    return () => {
      rootEl.removeEventListener('wheel', handleNativeWheel);
      rootEl.removeEventListener('gesturestart', handleGestureStart);
      rootEl.removeEventListener('gesturechange', handleGestureChange);
      rootEl.removeEventListener('gestureend', handleGestureEnd);
      window.removeEventListener('blur', resetWebKitGesture);
      resetWebKitGesture();
    };
  }, [cardFrameRefs, rootRef]);

  const startPanGesture = (
    e: React.PointerEvent<Element>,
    captureEl: Element | null,
    clearSelectionOnClick: boolean,
  ) => {
    e.preventDefault();
    beginGesture({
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
    });
  };

  const handleRootPointerDown: React.PointerEventHandler<HTMLDivElement> = (e) => {
    suppressStageClickRef.current = false;

    if (shouldInterceptCardPointerForPan({ button: e.button, spaceHeld: spaceHeldRef.current })) {
      startPanGesture(e, e.currentTarget, false);
      return;
    }

    if (!isCanvasPanTarget(e.target, e.currentTarget)) {
      return;
    }

    const decision = resolveEmptySpacePointerGesture({
      button: e.button,
      shiftKey: e.shiftKey,
      spaceHeld: spaceHeldRef.current,
      marqueeMode: marqueeModeRef.current,
    });
    if (!decision) return;

    if (decision.kind === 'pan') {
      startPanGesture(e, e.currentTarget, decision.clearSelectionOnClick);
      return;
    }

    beginGesture({
      kind: 'marquee',
      pointerId: e.pointerId,
      captureEl: rootRef.current,
      startX: e.clientX,
      startY: e.clientY,
      curX: e.clientX,
      curY: e.clientY,
      shiftKey: decision.additiveMarquee,
      baseSelectedIds: new Set(selectedIdsRef.current),
      activated: false,
    });
  };

  const handleStagePointerDownCapture: React.PointerEventHandler<HTMLDivElement> = (e) => {
    if (shouldInterceptCardPointerForPan({ button: e.button, spaceHeld: spaceHeldRef.current })) {
      e.stopPropagation();
      if (e.button === 0) {
        suppressStageClickRef.current = true;
      }
      startPanGesture(e, rootRef.current, false);
    }
  };

  const handleStageClickCapture: React.MouseEventHandler<HTMLDivElement> = (e) => {
    if (spaceHeldRef.current || suppressStageClickRef.current) {
      suppressStageClickRef.current = false;
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const handleLostPointerCapture: React.PointerEventHandler<HTMLDivElement> = (e) => {
    const g = gestureRef.current;
    if (g?.activated && g.pointerId === e.pointerId && g.captureEl === e.currentTarget) {
      cancelActiveGesture();
    }
  };

  const handleCardShiftSelectPointerDown = useCallback(
    (id: string, e: React.PointerEvent<HTMLDivElement>) => {
      const matchedBundle = visibleBundlesRef.current.find((b) => b.package.manifest.id === id);
      const matchedExtra = extraCardLayoutsRef.current.find((l) => l.widgetId === id);
      if (matchedBundle?.layout.pinned || matchedExtra?.pinned) {
        return;
      }
      if (
        !spaceHeldRef.current &&
        e.button === 0 &&
        e.shiftKey &&
        !isInteractiveElement(e.target)
      ) {
        e.preventDefault();
        e.stopPropagation();
        setSelectedIds((prev) => toggleWidgetSelection(prev, id));
      }
    },
    [],
  );

  const handleCardDragStart = useCallback(
    (id: string, e: React.PointerEvent<HTMLDivElement>) => {
      if (spaceHeldRef.current || e.button !== 0 || isEdgeAdaptedRef.current) return;
      e.stopPropagation();

      const matchedBundle = visibleBundlesRef.current.find((b) => b.package.manifest.id === id);
      const matchedExtra = extraCardLayoutsRef.current.find((l) => l.widgetId === id);
      const anchorLayout = matchedBundle?.layout ?? matchedExtra;
      const isPinned = Boolean(anchorLayout?.pinned);

      if (isPinned && anchorLayout) {
        const hasActions = (matchedBundle?.package.manifest.actions?.length ?? 0) > 0;
        const el = cardFrameRefs.current.get(id);
        const outerW =
          el && el.offsetWidth > 0 ? el.offsetWidth : anchorLayout.w + WIDGET_FRAME_BORDER_PX;
        const outerH =
          el && el.offsetHeight > 0
            ? el.offsetHeight
            : anchorLayout.h +
              WIDGET_HEADER_HEIGHT +
              (hasActions ? WIDGET_ACTION_BAR_HEIGHT : 0) +
              WIDGET_FRAME_BORDER_PX;
        const clampedOrigin = clampPinnedPosition(
          anchorLayout.x,
          anchorLayout.y,
          outerW,
          outerH,
          viewportSizeRef.current,
          pinnedSafeInsetsRef.current,
        );
        beginGesture({
          kind: 'drag',
          pointerId: e.pointerId,
          captureEl: e.currentTarget,
          startX: e.clientX,
          startY: e.clientY,
          anchorId: id,
          shiftKey: e.shiftKey,
          wasSelectedAtDown: false,
          pinned: true,
          outerW,
          outerH,
          items: [
            {
              widgetId: id,
              origX: clampedOrigin.x,
              origY: clampedOrigin.y,
              w: anchorLayout.w,
              h: anchorLayout.h,
              zIndex: anchorLayout.zIndex,
              pinned: true,
            },
          ],
          dx: 0,
          dy: 0,
          activated: false,
        });
        return;
      }

      const wasSelected = selectedIdsRef.current.has(id);
      if (!e.shiftKey && !wasSelected) {
        setSelectedIds(new Set([id]));
      }

      const dragIds = new Set<string>();
      if (wasSelected || e.shiftKey) {
        for (const sid of selectedIdsRef.current) {
          dragIds.add(sid);
        }
      }
      dragIds.add(id);

      const items: DragItemSnapshot[] = [
        ...visibleBundlesRef.current
          .filter((b) => dragIds.has(b.package.manifest.id) && !b.layout.pinned)
          .map((b) => ({
            widgetId: b.package.manifest.id,
            origX: b.layout.x,
            origY: b.layout.y,
            w: b.layout.w,
            h: b.layout.h,
            zIndex: b.layout.zIndex,
            pinned: false,
          })),
        ...extraCardLayoutsRef.current
          .filter((layout) => dragIds.has(layout.widgetId) && !layout.pinned)
          .map((layout) => ({
            widgetId: layout.widgetId,
            origX: layout.x,
            origY: layout.y,
            w: layout.w,
            h: layout.h,
            zIndex: layout.zIndex,
            pinned: false,
          })),
      ];

      beginGesture({
        kind: 'drag',
        pointerId: e.pointerId,
        captureEl: e.currentTarget,
        startX: e.clientX,
        startY: e.clientY,
        anchorId: id,
        shiftKey: e.shiftKey,
        wasSelectedAtDown: wasSelected,
        pinned: false,
        outerW: 0,
        outerH: 0,
        items,
        dx: 0,
        dy: 0,
        activated: false,
      });
    },
    [beginGesture, cardFrameRefs],
  );

  const handleCardResizeStart = useCallback(
    (layout: CanvasLayoutItem, e: React.PointerEvent<HTMLDivElement>) => {
      if (spaceHeldRef.current || e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      const pinned = Boolean(layout.pinned);
      const el = cardFrameRefs.current.get(layout.widgetId);
      const matchedBundle = visibleBundlesRef.current.find(
        (b) => b.package.manifest.id === layout.widgetId,
      );
      const hasActions = (matchedBundle?.package.manifest.actions?.length ?? 0) > 0;
      const fallbackChromeH =
        WIDGET_HEADER_HEIGHT +
        (hasActions ? WIDGET_ACTION_BAR_HEIGHT : 0) +
        WIDGET_FRAME_BORDER_PX;
      const extraW = el && el.offsetWidth > 0 ? Math.max(0, el.offsetWidth - layout.w) : WIDGET_FRAME_BORDER_PX;
      const extraH = el && el.offsetHeight > 0 ? Math.max(0, el.offsetHeight - layout.h) : fallbackChromeH;
      const startOrigin = pinned
        ? clampPinnedPosition(
            layout.x,
            layout.y,
            layout.w + extraW,
            layout.h + extraH,
            viewportSizeRef.current,
            pinnedSafeInsetsRef.current,
          )
        : { x: layout.x, y: layout.y };
      beginGesture({
        kind: 'resize',
        pointerId: e.pointerId,
        captureEl: e.currentTarget,
        startX: e.clientX,
        startY: e.clientY,
        id: layout.widgetId,
        origW: layout.w,
        origH: layout.h,
        x: startOrigin.x,
        y: startOrigin.y,
        zIndex: layout.zIndex,
        pinned,
        extraW,
        extraH,
        w: layout.w,
        h: layout.h,
        activated: false,
      });
    },
    [beginGesture, cardFrameRefs],
  );

  const isInteracting = Boolean(isPanning || isMarquee || dragPreview || resizingPreview);

  return {
    selectedIds,
    isPanning,
    isMarquee,
    marqueeBox,
    dragPreview,
    resizingPreview,
    isInteracting,
    handleRootPointerDown,
    handleStagePointerDownCapture,
    handleStageClickCapture,
    handleLostPointerCapture,
    handleCardShiftSelectPointerDown,
    handleCardDragStart,
    handleCardResizeStart,
  };
}
