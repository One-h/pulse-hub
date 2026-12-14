import {
  CANVAS_GRID_SNAP,
  CANVAS_RECOMMENDED_GAP,
  CANVAS_SAFE_ORIGIN_X,
  CANVAS_SAFE_ORIGIN_Y,
  WIDGET_ACTION_BAR_HEIGHT,
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
  type CanvasGeometry,
  type CanvasLayoutItem,
  type CardChromeMetrics,
  type RenderedBox,
  type RenderedLayoutEntry,
} from '@contracts';

export const DEFAULT_CANVAS_GEOMETRY: CanvasGeometry = {
  safeOriginX: CANVAS_SAFE_ORIGIN_X,
  safeOriginY: CANVAS_SAFE_ORIGIN_Y,
  recommendedGap: CANVAS_RECOMMENDED_GAP,
  gridSnap: CANVAS_GRID_SNAP,
  headerHeight: WIDGET_HEADER_HEIGHT,
  defaultActionBarHeight: WIDGET_ACTION_BAR_HEIGHT,
  frameBorderPx: WIDGET_FRAME_BORDER_PX,
};

export const DEFAULT_CARD_CHROME: CardChromeMetrics = {
  headerHeight: WIDGET_HEADER_HEIGHT,
  actionBarHeight: 0,
  borderPx: WIDGET_FRAME_BORDER_PX,
};

export function totalChromeHeight(chrome: CardChromeMetrics): number {
  return chrome.headerHeight + chrome.actionBarHeight + chrome.borderPx;
}

export function computeCardRenderedBox(
  layout: Pick<CanvasLayoutItem, 'x' | 'y' | 'w' | 'h'>,
  chrome: CardChromeMetrics = DEFAULT_CARD_CHROME,
): RenderedBox {
  return {
    x: layout.x,
    y: layout.y,
    width: layout.w + chrome.borderPx,
    height: layout.h + totalChromeHeight(chrome),
  };
}

export function computeCardRenderedLayoutEntry(
  layout: CanvasLayoutItem,
  chrome: CardChromeMetrics = DEFAULT_CARD_CHROME,
): RenderedLayoutEntry {
  return {
    canvasId: layout.canvasId ?? 'default',
    widgetId: layout.widgetId,
    visible: layout.visible ?? true,
    zIndex: layout.zIndex ?? 0,
    pinned: Boolean(layout.pinned),
    renderedBox: computeCardRenderedBox(layout, chrome),
    chrome,
  };
}
