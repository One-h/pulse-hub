import type { CanvasLayoutItem, EdgeDirection, WidgetBundleDto } from '../generated/protocol';
import {
  CANVAS_RECOMMENDED_GAP,
  CANVAS_SAFE_ORIGIN_X,
  CANVAS_SAFE_ORIGIN_Y,
  computeCardChrome,
  getVisibleBarActions,
  totalChromeHeight,
  WIDGET_FRAME_BORDER_PX,
} from './cardGeometry';
import { GRID_SIZE, snapToGrid } from './Viewport';

export { getVisibleBarActions };

export type AutoLayoutStrategy = 'grid' | 'masonry' | 'focus';

function snapAfter(raw: number, minPos: number): number {
  const snapped = snapToGrid(raw);
  if (snapped < minPos) {
    return Math.ceil(minPos / GRID_SIZE) * GRID_SIZE;
  }
  return snapped;
}

export function computeAutoLayout(
  bundles: WidgetBundleDto[],
  strategy: AutoLayoutStrategy,
  columns?: number,
  canvasId = 'default',
): CanvasLayoutItem[] {
  const unpinned = bundles.filter((b) => !b.layout?.pinned);
  if (unpinned.length === 0) return [];
  const cols = Math.max(1, columns ?? (unpinned.length <= 2 ? unpinned.length : 3));

  if (strategy === 'focus') {
    const out: CanvasLayoutItem[] = [];
    const primary = unpinned[0].package.manifest;
    const pw = Math.max(primary.defaultSize.w, 460);
    const ph = Math.max(primary.defaultSize.h, 280);
    out.push({
      canvasId,
      widgetId: primary.id,
      x: CANVAS_SAFE_ORIGIN_X,
      y: CANVAS_SAFE_ORIGIN_Y,
      w: pw,
      h: ph,
      visible: true,
      zIndex: 1,
      pinned: false,
    });
    const primaryRight = CANVAS_SAFE_ORIGIN_X + pw + WIDGET_FRAME_BORDER_PX;
    const sideX = snapAfter(primaryRight + CANVAS_RECOMMENDED_GAP, primaryRight);
    let curY = CANVAS_SAFE_ORIGIN_Y;
    let minY = CANVAS_SAFE_ORIGIN_Y;
    for (let i = 1; i < unpinned.length; i++) {
      const m = unpinned[i].package.manifest;
      const y = snapAfter(curY, minY);
      out.push({
        canvasId,
        widgetId: m.id,
        x: sideX,
        y,
        w: m.defaultSize.w,
        h: m.defaultSize.h,
        visible: true,
        zIndex: i + 1,
        pinned: false,
      });
      const outerBottom = y + m.defaultSize.h + totalChromeHeight(computeCardChrome(unpinned[i].package));
      minY = outerBottom;
      curY = outerBottom + CANVAS_RECOMMENDED_GAP;
    }
    return out;
  }

  if (strategy === 'masonry') {
    const maxW = Math.max(
      320 + WIDGET_FRAME_BORDER_PX,
      ...unpinned.map((b) => b.package.manifest.defaultSize.w + WIDGET_FRAME_BORDER_PX),
    );
    const colStep = snapAfter(maxW + CANVAS_RECOMMENDED_GAP, maxW);
    const colState = Array.from({ length: cols }, () => ({
      nextY: CANVAS_SAFE_ORIGIN_Y,
      minY: CANVAS_SAFE_ORIGIN_Y,
    }));
    return unpinned.map((b, idx) => {
      const m = b.package.manifest;
      let targetCol = 0;
      for (let c = 1; c < cols; c++) {
        if (colState[c].nextY < colState[targetCol].nextY) targetCol = c;
      }
      const x = snapToGrid(CANVAS_SAFE_ORIGIN_X + targetCol * colStep);
      const y = snapAfter(colState[targetCol].nextY, colState[targetCol].minY);
      const outerBottom = y + m.defaultSize.h + totalChromeHeight(computeCardChrome(b.package));
      colState[targetCol] = {
        nextY: outerBottom + CANVAS_RECOMMENDED_GAP,
        minY: outerBottom,
      };
      return {
        canvasId,
        widgetId: m.id,
        x,
        y,
        w: m.defaultSize.w,
        h: m.defaultSize.h,
        visible: true,
        zIndex: idx + 1,
        pinned: false,
      };
    });
  }

  // Default: grid
  const rows = Math.ceil(unpinned.length / cols);
  const colWidths = new Array<number>(cols).fill(0);
  const rowHeights = new Array<number>(rows).fill(0);
  unpinned.forEach((b, idx) => {
    const c = idx % cols;
    const r = Math.floor(idx / cols);
    const chrome = computeCardChrome(b.package);
    colWidths[c] = Math.max(colWidths[c], b.package.manifest.defaultSize.w + chrome.borderPx);
    rowHeights[r] = Math.max(rowHeights[r], b.package.manifest.defaultSize.h + totalChromeHeight(chrome));
  });

  const colX = new Array<number>(cols).fill(CANVAS_SAFE_ORIGIN_X);
  for (let c = 1; c < cols; c++) {
    const prevEnd = colX[c - 1] + colWidths[c - 1];
    colX[c] = snapAfter(prevEnd + CANVAS_RECOMMENDED_GAP, prevEnd);
  }
  const rowY = new Array<number>(rows).fill(CANVAS_SAFE_ORIGIN_Y);
  for (let r = 1; r < rows; r++) {
    const prevEnd = rowY[r - 1] + rowHeights[r - 1];
    rowY[r] = snapAfter(prevEnd + CANVAS_RECOMMENDED_GAP, prevEnd);
  }

  return unpinned.map((b, idx) => {
    const m = b.package.manifest;
    const c = idx % cols;
    const r = Math.floor(idx / cols);
    return {
      canvasId,
      widgetId: m.id,
      x: colX[c],
      y: rowY[r],
      w: m.defaultSize.w,
      h: m.defaultSize.h,
      visible: true,
      zIndex: idx + 1,
      pinned: false,
    };
  });
}

/**
 * Compute a non-destructive viewport-adapted layout when the single window is docked to a
 * vertical (left/right) or horizontal (top/bottom) screen edge drawer.
 */
export function computeEdgeAdaptedLayout(
  bundles: WidgetBundleDto[],
  edge: EdgeDirection,
  viewportWidth: number,
  viewportHeight: number,
  canvasId = 'default',
): CanvasLayoutItem[] {
  const visible = bundles
    .filter((b): b is WidgetBundleDto & { layout: CanvasLayoutItem } =>
      Boolean(b.layout && b.layout.visible && !b.layout.pinned),
    )
    .slice()
    .sort((a, b) => {
      if (edge === 'left' || edge === 'right') {
        return a.layout.y - b.layout.y || a.layout.x - b.layout.x || a.layout.zIndex - b.layout.zIndex;
      }
      return a.layout.x - b.layout.x || a.layout.y - b.layout.y || a.layout.zIndex - b.layout.zIndex;
    });

  if (visible.length === 0) return [];

  const padX = 16;
  const gap = 14;
  const safeW = Math.max(260, Math.round(viewportWidth));
  const safeH = Math.max(200, Math.round(viewportHeight));

  if (edge === 'left' || edge === 'right') {
    const usableW = Math.max(220, safeW - padX * 2 - WIDGET_FRAME_BORDER_PX);
    let curY = 66;
    return visible.map((b, idx) => {
      const chromeHeight = totalChromeHeight(computeCardChrome(b.package));
      const w = usableW <= 540 ? usableW : Math.min(usableW, Math.max(b.layout.w, 440));
      const h = b.layout.h;
      const item: CanvasLayoutItem = {
        canvasId,
        widgetId: b.package.manifest.id,
        x: padX,
        y: curY,
        w,
        h,
        visible: true,
        zIndex: idx + 1,
        pinned: false,
      };
      curY += h + chromeHeight + gap;
      return item;
    });
  }

  // Horizontal edge (top / bottom): lay cards out in a single horizontal strip fitted to drawer height
  const topY = 58;
  const bottomReserve = 62;
  let curX = padX;
  return visible.map((b, idx) => {
    const chromeHeight = totalChromeHeight(computeCardChrome(b.package));
    const maxContentH = Math.max(104, safeH - topY - bottomReserve - chromeHeight);
    const w = Math.min(b.layout.w, Math.max(220, safeW - padX * 2 - WIDGET_FRAME_BORDER_PX));
    const h = Math.min(b.layout.h, maxContentH);
    const item: CanvasLayoutItem = {
      canvasId,
      widgetId: b.package.manifest.id,
      x: curX,
      y: topY,
      w,
      h,
      visible: true,
      zIndex: idx + 1,
      pinned: false,
    };
    curX += w + WIDGET_FRAME_BORDER_PX + gap;
    return item;
  });
}
