import {
  ACP_CARD_MIN_CONTENT_HEIGHT,
  CANVAS_GRID_SNAP,
  CANVAS_RECOMMENDED_GAP,
  CANVAS_SAFE_ORIGIN_X,
  CANVAS_SAFE_ORIGIN_Y,
  WIDGET_ACTION_BAR_HEIGHT,
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
  type ActionSpec,
  type AcpSessionCardRecord,
  type CanvasGeometry,
  type CanvasLayoutItem,
  type CardChromeMetrics,
  type RenderedBox,
  type RenderedLayoutEntry,
  type WidgetManifest,
  type WidgetPackage,
} from '@contracts';
import { actionRequiresConfirm, resolveActionKind } from '@features/widgets';

/** Return actions rendered in the widget card footer bar (excludes silent html-sandbox bus_publish triggers). */
export function getVisibleBarActions(
  manifest: Pick<WidgetManifest, 'renderer' | 'actions'>,
): ActionSpec[] {
  const actions = manifest.actions ?? [];
  return actions.filter(
    (action) =>
      !(
        manifest.renderer === 'html-sandbox' &&
        resolveActionKind(action) === 'bus_publish' &&
        !actionRequiresConfirm(action)
      ),
  );
}

export const DEFAULT_CANVAS_GEOMETRY: CanvasGeometry = {
  safeOriginX: CANVAS_SAFE_ORIGIN_X,
  safeOriginY: CANVAS_SAFE_ORIGIN_Y,
  recommendedGap: CANVAS_RECOMMENDED_GAP,
  gridSnap: CANVAS_GRID_SNAP,
  headerHeight: WIDGET_HEADER_HEIGHT,
  defaultActionBarHeight: WIDGET_ACTION_BAR_HEIGHT,
  frameBorderPx: WIDGET_FRAME_BORDER_PX,
};

export function computeCardChrome(
  widget?: Pick<WidgetPackage, 'manifest'> | null,
): CardChromeMetrics {
  const hasActions = widget ? getVisibleBarActions(widget.manifest).length > 0 : false;
  return {
    headerHeight: WIDGET_HEADER_HEIGHT,
    actionBarHeight: hasActions ? WIDGET_ACTION_BAR_HEIGHT : 0,
    borderPx: WIDGET_FRAME_BORDER_PX,
  };
}

export function totalChromeHeight(chrome: CardChromeMetrics): number {
  return chrome.headerHeight + chrome.actionBarHeight + chrome.borderPx;
}

export function computeAcpCardChrome(): CardChromeMetrics {
  return {
    headerHeight: WIDGET_HEADER_HEIGHT,
    actionBarHeight: 0,
    borderPx: WIDGET_FRAME_BORDER_PX,
  };
}

export function computeAcpCardRenderedBox(
  session: Pick<AcpSessionCardRecord, 'x' | 'y' | 'w' | 'h'>,
): RenderedBox {
  const chrome = computeAcpCardChrome();
  return {
    x: session.x,
    y: session.y,
    width: session.w + chrome.borderPx,
    height: Math.max(ACP_CARD_MIN_CONTENT_HEIGHT, session.h) + totalChromeHeight(chrome),
  };
}

export function computeRenderedBox(
  layout: Pick<CanvasLayoutItem, 'x' | 'y' | 'w' | 'h'>,
  widget?: Pick<WidgetPackage, 'manifest'> | null,
): RenderedBox {
  const chrome = computeCardChrome(widget);
  return {
    x: layout.x,
    y: layout.y,
    width: layout.w + chrome.borderPx,
    height: layout.h + totalChromeHeight(chrome),
  };
}

export function computeRenderedLayoutEntry(
  layout: CanvasLayoutItem,
  widget?: Pick<WidgetPackage, 'manifest'> | null,
): RenderedLayoutEntry {
  const chrome = computeCardChrome(widget);
  return {
    canvasId: layout.canvasId ?? 'default',
    widgetId: layout.widgetId,
    visible: layout.visible ?? true,
    zIndex: layout.zIndex ?? 0,
    pinned: Boolean(layout.pinned),
    renderedBox: {
      x: layout.x,
      y: layout.y,
      width: layout.w + chrome.borderPx,
      height: layout.h + totalChromeHeight(chrome),
    },
    chrome,
  };
}
