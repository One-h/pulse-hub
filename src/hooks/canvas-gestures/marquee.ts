import type React from 'react';
import {
  clientRectToCanvasRect,
  findIntersectingWidgetIds,
  mergeMarqueeSelection,
  normalizeRect,
  WIDGET_ACTION_BAR_HEIGHT,
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
  type Rect,
  type WidgetBounds,
} from '../../canvas-runtime/canvasInteraction';
import type { ViewportState } from '../../canvas-runtime/Viewport';
import type { CanvasLayoutItem } from '@contracts';
import type { WidgetBundleDto } from '../../canvas-runtime/canvasSync';
import type { MarqueePointerGesture } from './types';

export function computeVisibleWidgetBounds(
  visibleBundles: ReadonlyArray<WidgetBundleDto & { layout: CanvasLayoutItem }>,
  extraCardLayouts: readonly CanvasLayoutItem[],
  cardFrameMap: Map<string, HTMLDivElement>,
): WidgetBounds[] {
  const widgetBounds = visibleBundles
    .filter((bundle) => !bundle.layout.pinned)
    .map((bundle) => {
      const id = bundle.package.manifest.id;
      const layout = bundle.layout;
      const hasActions = (bundle.package.manifest.actions?.length ?? 0) > 0;
      const el = cardFrameMap.get(id);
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

  const extraBounds = extraCardLayouts
    .filter((layout) => !layout.pinned)
    .map((layout) => {
      const el = cardFrameMap.get(layout.widgetId);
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
}

export function createMarqueePointerGesture(
  e: React.PointerEvent<Element>,
  captureEl: Element | null,
  additiveMarquee: boolean,
  selectedIds: Set<string>,
): MarqueePointerGesture {
  return {
    kind: 'marquee',
    pointerId: e.pointerId,
    captureEl,
    startX: e.clientX,
    startY: e.clientY,
    curX: e.clientX,
    curY: e.clientY,
    shiftKey: additiveMarquee,
    baseSelectedIds: new Set(selectedIds),
    activated: false,
  };
}

export function computeMarqueeSelectionSnapshot(params: {
  rootEl: HTMLDivElement | null;
  viewport: ViewportState;
  startX: number;
  startY: number;
  curX: number;
  curY: number;
  baseIds: Set<string>;
  additive: boolean;
  boundsList: WidgetBounds[];
}): { localBox: Rect; nextSelectedIds: Set<string> } {
  const rootRect = params.rootEl?.getBoundingClientRect();
  const originX = rootRect?.left ?? 0;
  const originY = rootRect?.top ?? 0;
  const screenRect = normalizeRect(params.startX, params.startY, params.curX, params.curY);
  const localBox: Rect = {
    x: screenRect.x - originX,
    y: screenRect.y - originY,
    w: screenRect.w,
    h: screenRect.h,
  };
  const canvasRect = clientRectToCanvasRect(screenRect, params.viewport, originX, originY);
  const hitIds = findIntersectingWidgetIds(canvasRect, params.boundsList);
  const nextSelectedIds = mergeMarqueeSelection(params.baseIds, hitIds, params.additive);
  return { localBox, nextSelectedIds };
}

export function finishMarqueePointerGesture(
  gesture: MarqueePointerGesture,
  e: PointerEvent,
  options: {
    selectedIds: Set<string>;
    setIsMarquee: React.Dispatch<React.SetStateAction<boolean>>;
    setMarqueeBox: React.Dispatch<React.SetStateAction<Rect | null>>;
    setSelectedIds: React.Dispatch<React.SetStateAction<Set<string>>>;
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
  options.setIsMarquee(false);
  options.setMarqueeBox(null);
  if (gesture.activated) {
    options.updateMarqueeSelectionForCoords(
      gesture.startX,
      gesture.startY,
      e.clientX,
      e.clientY,
      gesture.baseSelectedIds,
      gesture.shiftKey,
    );
    options.setMarqueeBox(null);
  } else if (!gesture.shiftKey && options.selectedIds.size > 0) {
    options.setSelectedIds(new Set());
  }
}
