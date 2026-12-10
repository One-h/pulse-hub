import type React from 'react';
import type { PinnedSafeInsets } from '../../canvas-runtime/pinnedLayout';
import type { ViewportState } from '../../canvas-runtime/Viewport';
import type { CanvasLayoutItem } from '../../generated/protocol';
import { finishCardDragGesture, finishCardResizeGesture } from './cardDrag';
import { finishMarqueePointerGesture } from './marquee';
import { finishPanPointerGesture, flushPanPointerFrame } from './panZoom';
import type { DragPreviewState, PointerGesture, ResizingPreviewState } from './types';

export function unlockInteractionUi(gesture: PointerGesture | null): void {
  document.body.classList.remove(
    'ph-canvas-interacting',
    'ph-card-resizing-nwse',
    'ph-card-resizing-nesw',
  );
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
}

export function activatePointerGesture(
  gesture: PointerGesture,
  callbacks: {
    setIsPanning: (active: boolean) => void;
    setIsMarquee: React.Dispatch<React.SetStateAction<boolean>>;
    setSelectedIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  },
): void {
  gesture.activated = true;
  document.body.classList.add('ph-canvas-interacting');
  window.getSelection()?.removeAllRanges();

  if (gesture.captureEl && typeof gesture.captureEl.setPointerCapture === 'function') {
    try {
      gesture.captureEl.setPointerCapture(gesture.pointerId);
    } catch {
      // Ignore in synthetic environments without active pointer state
    }
  }

  if (gesture.kind === 'pan') {
    callbacks.setIsPanning(true);
  } else if (gesture.kind === 'marquee') {
    callbacks.setIsMarquee(true);
  } else if (gesture.kind === 'resize') {
    const cursorClass =
      gesture.corner === 'nw' || gesture.corner === 'se'
        ? 'ph-card-resizing-nwse'
        : 'ph-card-resizing-nesw';
    document.body.classList.add(cursorClass);
  } else if (gesture.kind === 'drag') {
    if (gesture.shiftKey && !gesture.wasSelectedAtDown) {
      callbacks.setSelectedIds((prev) => new Set([...prev, gesture.anchorId]));
    } else if (!gesture.shiftKey && !gesture.wasSelectedAtDown) {
      callbacks.setSelectedIds(new Set([gesture.anchorId]));
    }
  }
}

export function flushGestureFrame(
  g: PointerGesture,
  ctx: {
    onViewportChange: React.Dispatch<React.SetStateAction<ViewportState>>;
    onFastPathViewport?: (nextOrUpdater: React.SetStateAction<ViewportState>) => ViewportState;
    setDragPreview: React.Dispatch<React.SetStateAction<DragPreviewState | null>>;
    setResizingPreview: React.Dispatch<React.SetStateAction<ResizingPreviewState | null>>;
    updateMarqueeSelectionForCoords: (
      startX: number,
      startY: number,
      curX: number,
      curY: number,
      baseIds: Set<string>,
      additive: boolean,
    ) => void;
  },
): void {
  if (g.kind === 'pan') {
    flushPanPointerFrame(g, ctx.onViewportChange, ctx.onFastPathViewport);
    return;
  }
  if (g.kind === 'drag') {
    ctx.setDragPreview({
      ids: new Set(g.items.map((item) => item.widgetId)),
      dx: g.dx,
      dy: g.dy,
    });
    return;
  }
  if (g.kind === 'resize') {
    ctx.setResizingPreview({
      id: g.id,
      corner: g.corner,
      x: g.x,
      y: g.y,
      w: g.w,
      h: g.h,
    });
    return;
  }
  ctx.updateMarqueeSelectionForCoords(
    g.startX,
    g.startY,
    g.curX,
    g.curY,
    g.baseSelectedIds,
    g.shiftKey,
  );
}

export function finishActivePointerGesture(
  g: PointerGesture,
  e: PointerEvent,
  ctx: {
    scale: number;
    activeCanvasId: string;
    viewportSize: { width: number; height: number };
    pinnedSafeInsets?: PinnedSafeInsets;
    selectedIds: Set<string>;
    onViewportChange: React.Dispatch<React.SetStateAction<ViewportState>>;
    onFastPathViewport?: (nextOrUpdater: React.SetStateAction<ViewportState>) => ViewportState;
    onCommitFastPathViewport?: (nextOverride?: ViewportState) => void;
    onLayoutChange: (item: CanvasLayoutItem, options?: { persist?: boolean }) => void;
    commitBatchLayouts: (items: CanvasLayoutItem[], options?: { persist?: boolean }) => void;
    setSelectedIds: React.Dispatch<React.SetStateAction<Set<string>>>;
    setIsPanning: (active: boolean) => void;
    setIsMarquee: React.Dispatch<React.SetStateAction<boolean>>;
    setMarqueeBox: React.Dispatch<React.SetStateAction<import('../../canvas-runtime/canvasInteraction').Rect | null>>;
    setDragPreview: React.Dispatch<React.SetStateAction<DragPreviewState | null>>;
    setResizingPreview: React.Dispatch<React.SetStateAction<ResizingPreviewState | null>>;
    suppressStageClickRef: React.RefObject<boolean>;
    updateMarqueeSelectionForCoords: (
      startX: number,
      startY: number,
      curX: number,
      curY: number,
      baseIds: Set<string>,
      additive: boolean,
    ) => void;
  },
): void {
  if (g.kind === 'pan') {
    finishPanPointerGesture(g, e, {
      onViewportChange: ctx.onViewportChange,
      onFastPathViewport: ctx.onFastPathViewport,
      onCommitFastPathViewport: ctx.onCommitFastPathViewport,
      selectedIds: ctx.selectedIds,
      setSelectedIds: ctx.setSelectedIds,
      setIsPanning: ctx.setIsPanning,
      suppressStageClickRef: ctx.suppressStageClickRef,
    });
  } else if (g.kind === 'drag') {
    ctx.setDragPreview(null);
    finishCardDragGesture(g, e, {
      scale: ctx.scale,
      activeCanvasId: ctx.activeCanvasId,
      viewportSize: ctx.viewportSize,
      pinnedSafeInsets: ctx.pinnedSafeInsets,
      commitBatchLayouts: ctx.commitBatchLayouts,
      setSelectedIds: ctx.setSelectedIds,
    });
  } else if (g.kind === 'resize') {
    ctx.setResizingPreview(null);
    finishCardResizeGesture(g, e, {
      scale: ctx.scale,
      activeCanvasId: ctx.activeCanvasId,
      viewportSize: ctx.viewportSize,
      pinnedSafeInsets: ctx.pinnedSafeInsets,
      onLayoutChange: ctx.onLayoutChange,
    });
  } else {
    finishMarqueePointerGesture(g, e, {
      selectedIds: ctx.selectedIds,
      setIsMarquee: ctx.setIsMarquee,
      setMarqueeBox: ctx.setMarqueeBox,
      setSelectedIds: ctx.setSelectedIds,
      updateMarqueeSelectionForCoords: ctx.updateMarqueeSelectionForCoords,
    });
  }
}
