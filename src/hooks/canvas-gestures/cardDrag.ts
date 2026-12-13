import type React from 'react';
import { useCallback } from 'react';
import { ARTIFACT_SOURCE_BAR_HEIGHT } from '../../canvas-runtime/artifactDeliverables';
import {
  blurStaleEditableFocus,
  computeGroupDragLayouts,
  toggleWidgetSelection,
  WIDGET_ACTION_BAR_HEIGHT,
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
  type DragItemSnapshot,
} from '../../canvas-runtime/canvasInteraction';
import {
  clampPinnedPosition,
  clampPinnedResizedRect,
  type PinnedSafeInsets,
} from '../../canvas-runtime/pinnedLayout';
import {
  computeCornerResizedRect,
  snapToGrid,
  type ResizeCorner,
} from '../../canvas-runtime/Viewport';
import type { CanvasLayoutItem } from '@contracts';
import type { WidgetBundleDto } from '../../canvas-runtime/canvasSync';
import type { DragPointerGesture, PointerGesture, ResizePointerGesture } from './types';

export function isInteractiveElement(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest('button, a, input, textarea, select, [role="button"], [role="tab"]'),
  );
}

export function buildCardDragGesture(params: {
  id: string;
  event: React.PointerEvent<HTMLDivElement>;
  visibleBundles: Array<WidgetBundleDto & { layout: CanvasLayoutItem }>;
  extraCardLayouts: CanvasLayoutItem[];
  cardFrameMap: Map<string, HTMLDivElement>;
  selectedIds: Set<string>;
  viewportSize: { width: number; height: number };
  pinnedSafeInsets?: PinnedSafeInsets;
}): { gesture: DragPointerGesture; nextSelectedIds?: Set<string> } {
  const {
    id,
    event,
    visibleBundles,
    extraCardLayouts,
    cardFrameMap,
    selectedIds,
    viewportSize,
    pinnedSafeInsets,
  } = params;

  const matchedBundle = visibleBundles.find((b) => b.package.manifest.id === id);
  const matchedExtra = extraCardLayouts.find((l) => l.widgetId === id);
  const anchorLayout = matchedBundle?.layout ?? matchedExtra;
  const isPinned = Boolean(anchorLayout?.pinned);

  if (isPinned && anchorLayout) {
    const hasActions = (matchedBundle?.package.manifest.actions?.length ?? 0) > 0;
    const el = cardFrameMap.get(id);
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
      viewportSize,
      pinnedSafeInsets,
    );
    return {
      gesture: {
        kind: 'drag',
        pointerId: event.pointerId,
        captureEl: event.currentTarget,
        startX: event.clientX,
        startY: event.clientY,
        anchorId: id,
        shiftKey: event.shiftKey,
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
            zIndex: anchorLayout.zIndex ?? 0,
            pinned: true,
          },
        ],
        dx: 0,
        dy: 0,
        activated: false,
      },
    };
  }

  const wasSelected = selectedIds.has(id);
  const nextSelectedIds = !event.shiftKey && !wasSelected ? new Set([id]) : undefined;

  const dragIds = new Set<string>();
  if (wasSelected || event.shiftKey) {
    for (const sid of selectedIds) {
      dragIds.add(sid);
    }
  }
  dragIds.add(id);

  const items: DragItemSnapshot[] = [
    ...visibleBundles
      .filter((b) => dragIds.has(b.package.manifest.id) && !b.layout.pinned)
      .map((b) => ({
        widgetId: b.package.manifest.id,
        origX: b.layout.x,
        origY: b.layout.y,
        w: b.layout.w,
        h: b.layout.h,
        zIndex: b.layout.zIndex ?? 0,
        pinned: false,
      })),
    ...extraCardLayouts
      .filter((layout) => dragIds.has(layout.widgetId) && !layout.pinned)
      .map((layout) => ({
        widgetId: layout.widgetId,
        origX: layout.x,
        origY: layout.y,
        w: layout.w,
        h: layout.h,
        zIndex: layout.zIndex ?? 0,
        pinned: false,
      })),
  ];

  return {
    nextSelectedIds,
    gesture: {
      kind: 'drag',
      pointerId: event.pointerId,
      captureEl: event.currentTarget,
      startX: event.clientX,
      startY: event.clientY,
      anchorId: id,
      shiftKey: event.shiftKey,
      wasSelectedAtDown: wasSelected,
      pinned: false,
      outerW: 0,
      outerH: 0,
      items,
      dx: 0,
      dy: 0,
      activated: false,
    },
  };
}

export function buildCardResizeGesture(params: {
  layout: CanvasLayoutItem;
  event: React.PointerEvent<HTMLDivElement>;
  corner?: ResizeCorner;
  visibleBundles: Array<WidgetBundleDto & { layout: CanvasLayoutItem }>;
  cardFrameMap: Map<string, HTMLDivElement>;
  viewportSize: { width: number; height: number };
  pinnedSafeInsets?: PinnedSafeInsets;
}): ResizePointerGesture {
  const {
    layout,
    event,
    corner = 'se',
    visibleBundles,
    cardFrameMap,
    viewportSize,
    pinnedSafeInsets,
  } = params;
  const pinned = Boolean(layout.pinned);
  const el = cardFrameMap.get(layout.widgetId);
  const matchedBundle = visibleBundles.find((b) => b.package.manifest.id === layout.widgetId);
  const hasActions = (matchedBundle?.package.manifest.actions?.length ?? 0) > 0;
  const hasArtifactBar = Boolean(matchedBundle?.package.manifest.artifact);
  const fallbackChromeH =
    WIDGET_HEADER_HEIGHT +
    (hasArtifactBar ? ARTIFACT_SOURCE_BAR_HEIGHT : 0) +
    (hasActions ? WIDGET_ACTION_BAR_HEIGHT : 0) +
    WIDGET_FRAME_BORDER_PX;
  const extraW =
    el && el.offsetWidth > 0 ? Math.max(0, el.offsetWidth - layout.w) : WIDGET_FRAME_BORDER_PX;
  const extraH =
    el && el.offsetHeight > 0 ? Math.max(0, el.offsetHeight - layout.h) : fallbackChromeH;
  const startOrigin = pinned
    ? clampPinnedPosition(
        layout.x,
        layout.y,
        layout.w + extraW,
        layout.h + extraH,
        viewportSize,
        pinnedSafeInsets,
      )
    : { x: layout.x, y: layout.y };

  return {
    kind: 'resize',
    pointerId: event.pointerId,
    captureEl: event.currentTarget,
    startX: event.clientX,
    startY: event.clientY,
    id: layout.widgetId,
    corner,
    origX: startOrigin.x,
    origY: startOrigin.y,
    origW: layout.w,
    origH: layout.h,
    x: startOrigin.x,
    y: startOrigin.y,
    zIndex: layout.zIndex ?? 0,
    pinned,
    extraW,
    extraH,
    w: layout.w,
    h: layout.h,
    activated: false,
  };
}

export function applyCardDragMove(
  gesture: DragPointerGesture,
  e: PointerEvent,
  scale: number,
  viewportSize: { width: number; height: number },
  pinnedSafeInsets?: PinnedSafeInsets,
): void {
  if (gesture.pinned && gesture.items[0]) {
    const anchor = gesture.items[0];
    const rawDx = e.clientX - gesture.startX;
    const rawDy = e.clientY - gesture.startY;
    const clamped = clampPinnedPosition(
      anchor.origX + rawDx,
      anchor.origY + rawDy,
      gesture.outerW,
      gesture.outerH,
      viewportSize,
      pinnedSafeInsets,
    );
    gesture.dx = clamped.x - anchor.origX;
    gesture.dy = clamped.y - anchor.origY;
  } else {
    gesture.dx = (e.clientX - gesture.startX) / scale;
    gesture.dy = (e.clientY - gesture.startY) / scale;
  }
}

export function finishCardDragGesture(
  gesture: DragPointerGesture,
  e: PointerEvent,
  options: {
    scale: number;
    activeCanvasId: string;
    viewportSize: { width: number; height: number };
    pinnedSafeInsets?: PinnedSafeInsets;
    commitBatchLayouts: (items: CanvasLayoutItem[], options?: { persist?: boolean }) => void;
    setSelectedIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  },
): void {
  if (gesture.activated) {
    if (gesture.pinned && gesture.items[0]) {
      const anchor = gesture.items[0];
      const finalDx = e.clientX - gesture.startX;
      const finalDy = e.clientY - gesture.startY;
      const snappedX = snapToGrid(anchor.origX + finalDx);
      const snappedY = snapToGrid(anchor.origY + finalDy);
      const clamped = clampPinnedPosition(
        snappedX,
        snappedY,
        gesture.outerW,
        gesture.outerH,
        options.viewportSize,
        options.pinnedSafeInsets,
      );
      const committed: CanvasLayoutItem = {
        canvasId: options.activeCanvasId,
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
        options.commitBatchLayouts([committed], { persist: true });
      }
    } else {
      const finalDx = (e.clientX - gesture.startX) / options.scale;
      const finalDy = (e.clientY - gesture.startY) / options.scale;
      const snapped = computeGroupDragLayouts(
        gesture.items,
        finalDx,
        finalDy,
        options.activeCanvasId,
      );
      const moved = snapped.some(
        (item, idx) => item.x !== gesture.items[idx].origX || item.y !== gesture.items[idx].origY,
      );
      if (moved) {
        options.commitBatchLayouts(snapped, { persist: true });
      }
    }
  } else if (!gesture.pinned) {
    if (gesture.shiftKey) {
      options.setSelectedIds((prev) => toggleWidgetSelection(prev, gesture.anchorId));
    } else {
      options.setSelectedIds(new Set([gesture.anchorId]));
    }
  }
}

export function applyCardResizeMove(
  gesture: ResizePointerGesture,
  e: PointerEvent,
  scale: number,
  viewportSize: { width: number; height: number },
  pinnedSafeInsets?: PinnedSafeInsets,
): void {
  const effectiveScale = gesture.pinned ? 1 : scale;
  const dx = (e.clientX - gesture.startX) / effectiveScale;
  const dy = (e.clientY - gesture.startY) / effectiveScale;
  const origRect = {
    x: gesture.origX,
    y: gesture.origY,
    w: gesture.origW,
    h: gesture.origH,
  };
  const resized = computeCornerResizedRect(origRect, gesture.corner, dx, dy);
  const nextRect = gesture.pinned
    ? clampPinnedResizedRect(
        origRect,
        resized,
        gesture.corner,
        viewportSize,
        gesture.extraW,
        gesture.extraH,
        pinnedSafeInsets,
      )
    : resized;
  gesture.x = nextRect.x;
  gesture.y = nextRect.y;
  gesture.w = nextRect.w;
  gesture.h = nextRect.h;
}

export function finishCardResizeGesture(
  gesture: ResizePointerGesture,
  e: PointerEvent,
  options: {
    scale: number;
    activeCanvasId: string;
    viewportSize: { width: number; height: number };
    pinnedSafeInsets?: PinnedSafeInsets;
    onLayoutChange: (item: CanvasLayoutItem, options?: { persist?: boolean }) => void;
  },
): void {
  if (!gesture.activated) return;
  const effectiveScale = gesture.pinned ? 1 : options.scale;
  const finalDx = (e.clientX - gesture.startX) / effectiveScale;
  const finalDy = (e.clientY - gesture.startY) / effectiveScale;
  const origRect = {
    x: gesture.origX,
    y: gesture.origY,
    w: gesture.origW,
    h: gesture.origH,
  };
  const resized = computeCornerResizedRect(origRect, gesture.corner, finalDx, finalDy);
  const nextRect = gesture.pinned
    ? clampPinnedResizedRect(
        origRect,
        resized,
        gesture.corner,
        options.viewportSize,
        gesture.extraW,
        gesture.extraH,
        options.pinnedSafeInsets,
      )
    : resized;
  if (
    nextRect.x !== gesture.origX ||
    nextRect.y !== gesture.origY ||
    nextRect.w !== gesture.origW ||
    nextRect.h !== gesture.origH
  ) {
    options.onLayoutChange(
      {
        canvasId: options.activeCanvasId,
        widgetId: gesture.id,
        x: nextRect.x,
        y: nextRect.y,
        w: nextRect.w,
        h: nextRect.h,
        visible: true,
        zIndex: gesture.zIndex,
        pinned: gesture.pinned,
      },
      { persist: true },
    );
  }
}

export interface UseCardDragHandlersParams {
  cardFrameRefs: React.RefObject<Map<string, HTMLDivElement>>;
  visibleBundlesRef: React.RefObject<Array<WidgetBundleDto & { layout: CanvasLayoutItem }>>;
  extraCardLayoutsRef: React.RefObject<CanvasLayoutItem[]>;
  selectedIdsRef: React.RefObject<Set<string>>;
  viewportSizeRef: React.RefObject<{ width: number; height: number }>;
  pinnedSafeInsetsRef: React.RefObject<PinnedSafeInsets | undefined>;
  spaceHeldRef: React.RefObject<boolean>;
  isEdgeAdaptedRef: React.RefObject<boolean>;
  setSelectedIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  beginGesture: (gesture: PointerGesture) => void;
}

export function useCardDragHandlers({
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
}: UseCardDragHandlersParams) {
  const handleCardShiftSelectPointerDown = useCallback(
    (id: string, e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button === 0 && !isInteractiveElement(e.target)) {
        blurStaleEditableFocus(e.target);
      }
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
    [extraCardLayoutsRef, setSelectedIds, spaceHeldRef, visibleBundlesRef],
  );

  const handleCardDragStart = useCallback(
    (id: string, e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button === 0) {
        blurStaleEditableFocus(e.target);
      }
      if (spaceHeldRef.current || e.button !== 0 || isEdgeAdaptedRef.current) return;
      e.stopPropagation();

      const { gesture, nextSelectedIds } = buildCardDragGesture({
        id,
        event: e,
        visibleBundles: visibleBundlesRef.current,
        extraCardLayouts: extraCardLayoutsRef.current,
        cardFrameMap: cardFrameRefs.current,
        selectedIds: selectedIdsRef.current,
        viewportSize: viewportSizeRef.current,
        pinnedSafeInsets: pinnedSafeInsetsRef.current,
      });
      if (nextSelectedIds) {
        setSelectedIds(nextSelectedIds);
      }
      beginGesture(gesture);
    },
    [
      beginGesture,
      cardFrameRefs,
      extraCardLayoutsRef,
      isEdgeAdaptedRef,
      pinnedSafeInsetsRef,
      selectedIdsRef,
      setSelectedIds,
      spaceHeldRef,
      viewportSizeRef,
      visibleBundlesRef,
    ],
  );

  const handleCardResizeStart = useCallback(
    (
      layout: CanvasLayoutItem,
      e: React.PointerEvent<HTMLDivElement>,
      corner: ResizeCorner = 'se',
    ) => {
      if (e.button === 0) {
        blurStaleEditableFocus(e.target);
      }
      if (spaceHeldRef.current || e.button !== 0 || isEdgeAdaptedRef.current) return;
      e.stopPropagation();
      e.preventDefault();

      beginGesture(
        buildCardResizeGesture({
          layout,
          event: e,
          corner,
          visibleBundles: visibleBundlesRef.current,
          cardFrameMap: cardFrameRefs.current,
          viewportSize: viewportSizeRef.current,
          pinnedSafeInsets: pinnedSafeInsetsRef.current,
        }),
      );
    },
    [
      beginGesture,
      cardFrameRefs,
      isEdgeAdaptedRef,
      pinnedSafeInsetsRef,
      spaceHeldRef,
      viewportSizeRef,
      visibleBundlesRef,
    ],
  );

  return {
    handleCardShiftSelectPointerDown,
    handleCardDragStart,
    handleCardResizeStart,
  };
}
