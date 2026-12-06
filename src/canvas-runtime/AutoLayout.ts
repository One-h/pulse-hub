import type { ActionSpec, CanvasLayoutItem, EdgeDirection, WidgetBundleDto, WidgetManifest } from '../generated/protocol';

export function getVisibleBarActions(manifest: Pick<WidgetManifest, 'renderer' | 'actions'>): ActionSpec[] {
  const actions = manifest.actions ?? [];
  return actions.filter(
    (action) =>
      !(
        manifest.renderer === 'html-sandbox' &&
        action.type === 'bus_publish' &&
        action.requiresConfirm === false
      ),
  );
}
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
      Boolean(b.layout && b.layout.visible),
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
    const usableW = Math.max(220, safeW - padX * 2);
    let curY = 66;
    return visible.map((b, idx) => {
      const actionsHeight = getVisibleBarActions(b.package.manifest).length > 0 ? 36 : 0;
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
      };
      curY += h + HEADER_H + actionsHeight + gap;
      return item;
    });
  }

  // Horizontal edge (top / bottom): lay cards out in a single horizontal strip fitted to drawer height
  const topY = 58;
  const bottomReserve = 62;
  let curX = padX;
  return visible.map((b, idx) => {
    const actionsHeight = getVisibleBarActions(b.package.manifest).length > 0 ? 36 : 0;
    const maxContentH = Math.max(104, safeH - topY - bottomReserve - HEADER_H - actionsHeight);
    const w = Math.min(b.layout.w, Math.max(220, safeW - padX * 2));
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
    };
    curX += w + gap;
    return item;
  });
}
