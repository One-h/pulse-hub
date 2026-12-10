import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  blurStaleEditableFocus,
  exceedsDragThreshold,
  resolveEmptySpacePointerGesture,
  shouldInterceptCardPointerForPan,
  type Rect,
} from '../../canvas-runtime/canvasInteraction';
import {
  createWheelGestureLockState,
  type WheelGestureLockState,
} from '../../canvas-runtime/wheelGestureLock';
import type { CanvasLayoutItem } from '../../generated/protocol';
import {
  applyCardDragMove,
  applyCardResizeMove,
  finishCardDragGesture,
  finishCardResizeGesture,
  useCardDragHandlers,
} from './cardDrag';
import {
  computeMarqueeSelectionSnapshot,
  computeVisibleWidgetBounds,
  createMarqueePointerGesture,
  finishMarqueePointerGesture,
} from './marquee';
import {
  applyPanPointerMove,
  createPanPointerGesture,
  finishPanPointerGesture,
  flushPanPointerFrame,
  isCanvasPanTarget,
  useWheelAndPinchZoom,
} from './panZoom';
import { activatePointerGesture, unlockInteractionUi } from './pointerLifecycle';
import type {
  DragPreviewState,
  FocusSelectRequest,
  PointerGesture,
  ResizingPreviewState,
  UseCanvasGesturesParams,
  WebKitGestureEvent,
  WebKitGestureState,
} from './types';
import { useViewportFocusAndShortcuts } from './viewportFocus';

export {
  isCanvasPanTarget,
  type DragPreviewState,
  type FocusSelectRequest,
  type ResizingPreviewState,
  type UseCanvasGesturesParams,
  type WebKitGestureEvent,
};

const EMPTY_EXTRA_LAYOUTS: CanvasLayoutItem[] = [];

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
  const webkitGestureStateRef = useRef<WebKitGestureState>({
    active: false,
    lastScale: 1,
    lastTs: 0,
  });
  const wheelGestureLockRef = useRef<WheelGestureLockState>(createWheelGestureLockState());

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
  }, [clearGestureVisuals]);

  // Release body lock, window listeners, and any active gesture RAF on unmount
  useEffect(() => {
    return () => {
      detachListenersRef.current?.();
      detachListenersRef.current = null;
      document.body.classList.remove(
        'ph-canvas-interacting',
        'ph-card-resizing-nwse',
        'ph-card-resizing-nesw',
      );
      if (rafRef.current !== 0) {
        window.cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  useViewportFocusAndShortcuts({
    activeCanvasId,
    visibleIdSet,
    windowHidden,
    focusSelectRequest,
    selectedIds,
    setSelectedIds,
    onSelectionCountChange,
    gestureRef,
    webkitGestureStateRef,
    wheelGestureLockRef,
    selectedIdsRef,
    marqueeModeRef,
    spaceHeldRef,
    onChangeMarqueeModeRef,
    onSpaceHeldChangeRef,
    cancelActiveGesture,
  });

  const updateMarqueeSelectionForCoords = useCallback(
    (
      startX: number,
      startY: number,
      curX: number,
      curY: number,
      baseIds: Set<string>,
      additive: boolean,
    ) => {
      const boundsList = computeVisibleWidgetBounds(
        visibleBundlesRef.current,
        extraCardLayoutsRef.current,
        cardFrameRefs.current,
      );
      const { localBox, nextSelectedIds } = computeMarqueeSelectionSnapshot({
        rootEl: rootRef.current,
        viewport: viewportRef.current,
        startX,
        startY,
        curX,
        curY,
        baseIds,
        additive,
        boundsList,
      });
      setMarqueeBox(localBox);
      setSelectedIds(nextSelectedIds);
    },
    [cardFrameRefs, rootRef],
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
          flushPanPointerFrame(g, onViewportChangeRef.current);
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
          setResizingPreview({
            id: g.id,
            corner: g.corner,
            x: g.x,
            y: g.y,
            w: g.w,
            h: g.h,
          });
          return;
        }
        updateMarqueeSelectionForCoords(
          g.startX,
          g.startY,
          g.curX,
          g.curY,
          g.baseSelectedIds,
          g.shiftKey,
        );
      };

      const scheduleFrame = () => {
        if (rafRef.current === 0) {
          rafRef.current = window.requestAnimationFrame(flushFrame);
        }
      };

      const handleMove = (e: PointerEvent) => {
        const g = gestureRef.current;
        if (!g || e.pointerId !== g.pointerId) return;

        if (!g.activated) {
          if (!exceedsDragThreshold(e.clientX - g.startX, e.clientY - g.startY)) {
            return;
          }
          activatePointerGesture(g, { setIsPanning, setIsMarquee, setSelectedIds });
        }

        const scale = viewportRef.current.scale > 0 ? viewportRef.current.scale : 1;

        if (g.kind === 'pan') {
          applyPanPointerMove(g, e);
        } else if (g.kind === 'drag') {
          applyCardDragMove(g, e, scale, viewportSizeRef.current, pinnedSafeInsetsRef.current);
        } else if (g.kind === 'resize') {
          applyCardResizeMove(g, e, scale, viewportSizeRef.current, pinnedSafeInsetsRef.current);
        } else {
          g.curX = e.clientX;
          g.curY = e.clientY;
        }
        scheduleFrame();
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
          finishPanPointerGesture(g, e, {
            onViewportChange: onViewportChangeRef.current,
            selectedIds: selectedIdsRef.current,
            setSelectedIds,
            setIsPanning,
            suppressStageClickRef,
          });
        } else if (g.kind === 'drag') {
          setDragPreview(null);
          finishCardDragGesture(g, e, {
            scale,
            activeCanvasId: activeCanvasIdRef.current,
            viewportSize: viewportSizeRef.current,
            pinnedSafeInsets: pinnedSafeInsetsRef.current,
            commitBatchLayouts,
            setSelectedIds,
          });
        } else if (g.kind === 'resize') {
          setResizingPreview(null);
          finishCardResizeGesture(g, e, {
            scale,
            activeCanvasId: activeCanvasIdRef.current,
            viewportSize: viewportSizeRef.current,
            pinnedSafeInsets: pinnedSafeInsetsRef.current,
            onLayoutChange: onLayoutChangeRef.current,
          });
        } else {
          finishMarqueePointerGesture(g, e, {
            selectedIds: selectedIdsRef.current,
            setIsMarquee,
            setMarqueeBox,
            setSelectedIds,
            updateMarqueeSelectionForCoords,
          });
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
    [cancelActiveGesture, clearGestureVisuals, commitBatchLayouts, updateMarqueeSelectionForCoords],
  );

  useWheelAndPinchZoom({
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
  });

  const startPanGesture = (
    e: React.PointerEvent<Element>,
    captureEl: Element | null,
    clearSelectionOnClick: boolean,
  ) => {
    blurStaleEditableFocus(e.target);
    e.preventDefault();
    beginGesture(createPanPointerGesture(e, captureEl, clearSelectionOnClick));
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

    blurStaleEditableFocus(e.target);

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

    beginGesture(
      createMarqueePointerGesture(
        e,
        rootRef.current,
        decision.additiveMarquee,
        selectedIdsRef.current,
      ),
    );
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

  const {
    handleCardShiftSelectPointerDown,
    handleCardDragStart,
    handleCardResizeStart,
  } = useCardDragHandlers({
    cardFrameRefs,
    visibleBundlesRef,
    extraCardLayoutsRef,
    selectedIdsRef,
    viewportSizeRef,
    pinnedSafeInsetsRef,
    spaceHeldRef,
    isEdgeAdaptedRef,
    setSelectedIds,
    beginGesture,
  });

  const isInteracting = Boolean(isPanning || isMarquee || dragPreview || resizingPreview);

  const deselectIds = useCallback((ids: Iterable<string>) => {
    const toRemove = new Set(ids);
    if (toRemove.size === 0) return;
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (toRemove.has(id)) {
          changed = true;
        } else {
          next.add(id);
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const activateCardSelection = useCallback((id: string) => {
    setSelectedIds((prev) => {
      if (prev.size === 1 && prev.has(id)) {
        return prev;
      }
      return new Set([id]);
    });
  }, []);

  return {
    selectedIds,
    activateCardSelection,
    deselectIds,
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
