import {
  WIDGET_ACTION_BAR_HEIGHT,
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
  type ActionSpec,
  type CanvasLayoutItem,
  type CardChromeMetrics,
  type RenderedBox,
  type RenderedLayoutEntry,
  type WidgetManifest,
  type WidgetPackage,
} from '@contracts';
import { actionRequiresConfirm, resolveActionKind } from '../ai-actions/aiActionRuntime';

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

export function totalWidgetChromeHeight(chrome: CardChromeMetrics): number {
  return chrome.headerHeight + chrome.actionBarHeight + chrome.borderPx;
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
    height: layout.h + totalWidgetChromeHeight(chrome),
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
      height: layout.h + totalWidgetChromeHeight(chrome),
    },
    chrome,
  };
}
