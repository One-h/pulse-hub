import type { CanvasLayoutItem, WidgetBundleDto } from '../generated/protocol';
import { snapToGrid } from './Viewport';

export type AutoLayoutStrategy = 'grid' | 'masonry' | 'focus';

const ORIGIN_X = 60;
const ORIGIN_Y = 80;
const GAP = 24;
const HEADER_H = 30;

export function computeAutoLayout(
  bundles: WidgetBundleDto[],
  strategy: AutoLayoutStrategy,
  columns?: number,
  canvasId = 'default',
): CanvasLayoutItem[] {
  if (bundles.length === 0) return [];
  const cols = Math.max(1, columns ?? (bundles.length <= 2 ? bundles.length : 3));

  if (strategy === 'focus') {
    const out: CanvasLayoutItem[] = [];
    const primary = bundles[0].package.manifest;
    const pw = Math.max(primary.defaultSize.w, 460);
    const ph = Math.max(primary.defaultSize.h, 280);
    out.push({
      canvasId,
      widgetId: primary.id,
      x: ORIGIN_X,
      y: ORIGIN_Y,
      w: pw,
      h: ph,
      visible: true,
      zIndex: 1,
    });
    const sideX = snapToGrid(ORIGIN_X + pw + GAP);
    let curY = ORIGIN_Y;
    for (let i = 1; i < bundles.length; i++) {
      const m = bundles[i].package.manifest;
      const y = snapToGrid(curY);
      out.push({
        canvasId,
        widgetId: m.id,
        x: sideX,
        y,
        w: m.defaultSize.w,
        h: m.defaultSize.h,
        visible: true,
        zIndex: i + 1,
      });
      curY = y + m.defaultSize.h + HEADER_H + GAP;
    }
    return out;
  }

  if (strategy === 'masonry') {
    const maxW = Math.max(320, ...bundles.map((b) => b.package.manifest.defaultSize.w));
    const colStep = snapToGrid(maxW + GAP);
    const colY = new Array<number>(cols).fill(ORIGIN_Y);
    return bundles.map((b, idx) => {
      const m = b.package.manifest;
      let targetCol = 0;
      for (let c = 1; c < cols; c++) {
        if (colY[c] < colY[targetCol]) targetCol = c;
      }
      const x = snapToGrid(ORIGIN_X + targetCol * colStep);
      const y = snapToGrid(colY[targetCol]);
      colY[targetCol] = y + m.defaultSize.h + HEADER_H + GAP;
      return {
        canvasId,
        widgetId: m.id,
        x,
        y,
        w: m.defaultSize.w,
        h: m.defaultSize.h,
        visible: true,
        zIndex: idx + 1,
      };
    });
  }

  // Default: grid
  const rows = Math.ceil(bundles.length / cols);
  const colWidths = new Array<number>(cols).fill(0);
  const rowHeights = new Array<number>(rows).fill(0);
  bundles.forEach((b, idx) => {
    const c = idx % cols;
    const r = Math.floor(idx / cols);
    colWidths[c] = Math.max(colWidths[c], b.package.manifest.defaultSize.w);
    rowHeights[r] = Math.max(rowHeights[r], b.package.manifest.defaultSize.h + HEADER_H);
  });

  return bundles.map((b, idx) => {
    const m = b.package.manifest;
    const c = idx % cols;
    const r = Math.floor(idx / cols);
    let x = ORIGIN_X + c * GAP;
    for (let i = 0; i < c; i++) x += colWidths[i];
    let y = ORIGIN_Y + r * GAP;
    for (let i = 0; i < r; i++) y += rowHeights[i];
    return {
      canvasId,
      widgetId: m.id,
      x: snapToGrid(x),
      y: snapToGrid(y),
      w: m.defaultSize.w,
      h: m.defaultSize.h,
      visible: true,
      zIndex: idx + 1,
    };
  });
}
