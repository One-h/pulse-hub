import type React from 'react';
import {
  clientRectToCanvasRect,
  findIntersectingWidgetIds,
  mergeMarqueeSelection,
  normalizeRect,
  type Rect,
  type WidgetBounds,
} from '../engine/canvasInteraction';
import type { ViewportState } from '../engine/Viewport';
import type { CardDescriptor } from '../model/cardRegistry';
import type { MarqueePointerGesture } from './types';

export function computeVisibleWidgetBounds(
  cards: readonly CardDescriptor[],
  cardFrameMap: Map<string, HTMLDivElement>,
): WidgetBounds[] {
  return cards
    .filter((card) => !card.pinned)
    .map((card) => {
      const el = cardFrameMap.get(card.id);
      const totalW = el && el.offsetWidth > 0 ? el.offsetWidth : card.box.width;
      const totalH = el && el.offsetHeight > 0 ? el.offsetHeight : card.box.height;
      return {
        id: card.id,
        rect: {
          x: card.layout.x,
          y: card.layout.y,
          w: totalW,
          h: totalH,
        },
      };
    });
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
