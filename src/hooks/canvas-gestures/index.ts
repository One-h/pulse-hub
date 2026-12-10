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
  useCardDragHandlers,
} from './cardDrag';
import {
  computeMarqueeSelectionSnapshot,
  computeVisibleWidgetBounds,
  createMarqueePointerGesture,
} from './marquee';
import {
  applyPanPointerMove,
  createPanPointerGesture,
  isCanvasPanTarget,
  useWheelAndPinchZoom,
} from './panZoom';
import {
  activatePointerGesture,
  finishActivePointerGesture,
  flushGestureFrame,
  unlockInteractionUi,
} from './pointerLifecycle';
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

function useSyncedRef<T>(value: T): React.MutableRefObject<T> {
  const ref = useRef(value);
  ref.current = value;
  return ref;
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
  liveViewportRef,
  committedViewportRef,
  committedLodRef,
  viewportSize,
  rightReservedWidth = 0,
  pinnedSafeInsets,
  marqueeMode,
  spaceHeld,
  windowHidden,
  focusSelectRequest,
  onViewportChange,
  onFastPathViewport,
  onCommitFastPathViewport,
  onFastPathStageActivity,
  onChangeMarqueeMode,
  onSpaceHeldChange,
  onSelectionCountChange,
  onLayoutChange,
  onBatchLayoutChange,
}: UseCanvasGesturesParams) {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const isPanningRef = useRef(false);
  const [isMarquee, setIsMarquee] = useState(false);
  const [marqueeBox, setMarqueeBox] = useState<Rect | null>(null);
  const [dragPreview, setDragPreview] = useState<DragPreviewState | null>(null);
  const [resizingPreview, setResizingPreview] = useState<ResizingPreviewState | null>(null);
  const hasNonPanInteractionRef = useRef(false);
  hasNonPanInteractionRef.current = Boolean(isMarquee || dragPreview || resizingPreview);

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

  const internalViewportRef = useRef(viewport);
  const lastPropViewportRef = useRef(viewport);
  if (lastPropViewportRef.current !== viewport) {
    lastPropViewportRef.current = viewport;
    internalViewportRef.current = viewport;
  }
  const viewportRef = liveViewportRef ?? internalViewportRef;
  const viewportSizeRef = useSyncedRef(viewportSize);
  const rightReservedWidthRef = useSyncedRef(rightReservedWidth);
  const pinnedSafeInsetsRef = useSyncedRef(pinnedSafeInsets);
  const activeCanvasIdRef = useSyncedRef(activeCanvasId);
  const activeEdgeRef = useSyncedRef(activeEdge);
  const isEdgeAdaptedRef = useSyncedRef(isEdgeAdapted);
  const visibleBundlesRef = useSyncedRef(visibleBundles);
  const extraCardLayoutsRef = useSyncedRef(extraCardLayouts);
  const selectedIdsRef = useSyncedRef(selectedIds);
  const marqueeModeRef = useSyncedRef(marqueeMode);
  const spaceHeldRef = useSyncedRef(spaceHeld);

  const onViewportChangeRef = useSyncedRef(onViewportChange);
  const onFastPathViewportRef = useSyncedRef(onFastPathViewport);
  const onCommitFastPathViewportRef = useSyncedRef(onCommitFastPathViewport);
  const onFastPathStageActivityRef = useSyncedRef(onFastPathStageActivity);
  const onChangeMarqueeModeRef = useSyncedRef(onChangeMarqueeMode);
  const onSpaceHeldChangeRef = useSyncedRef(onSpaceHeldChange);
  const onLayoutChangeRef = useSyncedRef(onLayoutChange);
  const onBatchLayoutChangeRef = useSyncedRef(onBatchLayoutChange);

  const setIsPanning = useCallback(
    (active: boolean) => {
      if (isPanningRef.current === active) return;
      isPanningRef.current = active;
      const rootEl = rootRef.current;
      if (rootEl) {
        rootEl.classList.toggle('is-panning', active);
        rootEl.classList.toggle(
          'canvas-interacting',
          active || hasNonPanInteractionRef.current,
        );
      }
      if (typeof document !== 'undefined') {
        document.body.classList.toggle('ph-canvas-panning', active);
      }
      onFastPathStageActivityRef.current?.(active);
    },
    [rootRef],
  );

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
  }, [setIsPanning]);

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
        flushGestureFrame(g, {
          onViewportChange: onViewportChangeRef.current,
          onFastPathViewport: onFastPathViewportRef.current,
          setDragPreview,
          setResizingPreview,
          updateMarqueeSelectionForCoords,
        });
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
          if (g.kind === 'pan' && g.activated) {
            onCommitFastPathViewportRef.current?.();
          }
          clearGestureVisuals();
          return;
        }

        const scale = viewportRef.current.scale > 0 ? viewportRef.current.scale : 1;
        finishActivePointerGesture(g, e, {
          scale,
          activeCanvasId: activeCanvasIdRef.current,
          viewportSize: viewportSizeRef.current,
          pinnedSafeInsets: pinnedSafeInsetsRef.current,
          selectedIds: selectedIdsRef.current,
          onViewportChange: onViewportChangeRef.current,
          onFastPathViewport: onFastPathViewportRef.current,
          onCommitFastPathViewport: onCommitFastPathViewportRef.current,
          onLayoutChange: onLayoutChangeRef.current,
          commitBatchLayouts,
          setSelectedIds,
          setIsPanning,
          setIsMarquee,
          setMarqueeBox,
          setDragPreview,
          setResizingPreview,
          suppressStageClickRef,
          updateMarqueeSelectionForCoords,
        });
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
    [cancelActiveGesture, clearGestureVisuals, commitBatchLayouts, setIsPanning, updateMarqueeSelectionForCoords, viewportRef],
  );

  useWheelAndPinchZoom({
    rootRef,
    cardFrameRefs,
    webkitGestureStateRef,
    wheelGestureLockRef,
    viewportRef,
    committedViewportRef,
    committedLodRef,
    viewportSizeRef,
    rightReservedWidthRef,
    activeEdgeRef,
    isEdgeAdaptedRef,
    visibleBundlesRef,
    extraCardLayoutsRef,
    spaceHeldRef,
    onViewportChangeRef,
    onFastPathViewportRef,
    onCommitFastPathViewportRef,
    onFastPathStageActivityRef,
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

  const isInteracting = Boolean(isMarquee || dragPreview || resizingPreview);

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
    isPanningRef,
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
