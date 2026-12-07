import type {
  AcpSessionCardRecord,
  CanvasLayoutItem,
  CardChromeMetrics,
  EdgeDirection,
  WidgetBundleDto,
} from '../generated/protocol';
import {
  ACP_CARD_MIN_CONTENT_HEIGHT,
  ACP_DRAWER_SESSION_ID,
  CANVAS_RECOMMENDED_GAP,
  CANVAS_SAFE_ORIGIN_X,
  CANVAS_SAFE_ORIGIN_Y,
  computeAcpCardChrome,
  computeCardChrome,
  getVisibleBarActions,
  totalChromeHeight,
  WIDGET_FRAME_BORDER_PX,
} from './cardGeometry';
import { GRID_SIZE, snapToGrid } from './Viewport';

export { getVisibleBarActions };

export type AutoLayoutStrategy = 'grid' | 'masonry' | 'focus';

export interface AutoLayoutCanvasOutcome {
  widgets: CanvasLayoutItem[];
  acpSessions: CanvasLayoutItem[];
}

interface AutoLayoutCandidate {
  kind: 'widget' | 'acp';
  id: string;
  w: number;
  h: number;
  boxH: number;
  chrome: CardChromeMetrics;
}

function snapAfter(raw: number, minPos: number): number {
  const snapped = snapToGrid(raw);
  if (snapped < minPos) {
    return Math.ceil(minPos / GRID_SIZE) * GRID_SIZE;
  }
  return snapped;
}

export function isEligibleAcpAutoLayoutCard(
  session: AcpSessionCardRecord,
  canvasId = 'default',
): boolean {
  return (
    session.sessionId !== ACP_DRAWER_SESSION_ID &&
    (session.canvasId || 'default') === canvasId &&
    session.visible &&
    !session.archived &&
    session.archivedAt == null &&
    !session.pinned
  );
}

export function computeUnifiedAutoLayout(
  bundles: readonly WidgetBundleDto[],
  acpSessions: readonly AcpSessionCardRecord[],
  strategy: AutoLayoutStrategy,
  columns?: number,
  canvasId = 'default',
): AutoLayoutCanvasOutcome {
  const candidates: AutoLayoutCandidate[] = [];

  for (const b of bundles) {
    if (b.layout?.pinned || b.layout?.visible === false) {
      continue;
    }
    const m = b.package.manifest;
    candidates.push({
      kind: 'widget',
      id: m.id,
      w: m.defaultSize.w,
      h: m.defaultSize.h,
      boxH: m.defaultSize.h,
      chrome: computeCardChrome(b.package),
    });
  }

  for (const session of acpSessions) {
    if (!isEligibleAcpAutoLayoutCard(session, canvasId)) {
      continue;
    }
    candidates.push({
      kind: 'acp',
      id: session.sessionId,
      w: session.w,
      h: session.h,
      boxH: Math.max(ACP_CARD_MIN_CONTENT_HEIGHT, session.h),
      chrome: computeAcpCardChrome(),
    });
  }

  if (candidates.length === 0) {
    return { widgets: [], acpSessions: [] };
  }

  const cols = Math.max(1, columns ?? (candidates.length <= 2 ? candidates.length : 3));
  let placed: CanvasLayoutItem[];

  if (strategy === 'focus') {
    placed = [];
    const primary = candidates[0];
    const pw = Math.max(primary.w, 460);
    const ph = Math.max(primary.h, 280);
    placed.push({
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
    const primaryRight = CANVAS_SAFE_ORIGIN_X + pw + primary.chrome.borderPx;
    const sideX = snapAfter(primaryRight + CANVAS_RECOMMENDED_GAP, primaryRight);
    let curY = CANVAS_SAFE_ORIGIN_Y;
    let minY = CANVAS_SAFE_ORIGIN_Y;
    for (let i = 1; i < candidates.length; i++) {
      const cand = candidates[i];
      const y = snapAfter(curY, minY);
      placed.push({
        canvasId,
        widgetId: cand.id,
        x: sideX,
        y,
        w: cand.w,
        h: cand.h,
        visible: true,
        zIndex: i + 1,
        pinned: false,
      });
      const outerBottom = y + cand.boxH + totalChromeHeight(cand.chrome);
      minY = outerBottom;
      curY = outerBottom + CANVAS_RECOMMENDED_GAP;
    }
  } else if (strategy === 'masonry') {
    const maxW = Math.max(
      320 + WIDGET_FRAME_BORDER_PX,
      ...candidates.map((cand) => cand.w + cand.chrome.borderPx),
    );
    const colStep = snapAfter(maxW + CANVAS_RECOMMENDED_GAP, maxW);
    const colState = Array.from({ length: cols }, () => ({
      nextY: CANVAS_SAFE_ORIGIN_Y,
      minY: CANVAS_SAFE_ORIGIN_Y,
    }));
    placed = candidates.map((cand, idx) => {
      let targetCol = 0;
      for (let c = 1; c < cols; c++) {
        if (colState[c].nextY < colState[targetCol].nextY) targetCol = c;
      }
      const x = snapToGrid(CANVAS_SAFE_ORIGIN_X + targetCol * colStep);
      const y = snapAfter(colState[targetCol].nextY, colState[targetCol].minY);
      const outerBottom = y + cand.boxH + totalChromeHeight(cand.chrome);
      colState[targetCol] = {
        nextY: outerBottom + CANVAS_RECOMMENDED_GAP,
        minY: outerBottom,
      };
      return {
        canvasId,
        widgetId: cand.id,
        x,
        y,
        w: cand.w,
        h: cand.h,
        visible: true,
        zIndex: idx + 1,
        pinned: false,
      };
    });
  } else {
    // Default: grid
    const rows = Math.ceil(candidates.length / cols);
    const colWidths = new Array<number>(cols).fill(0);
    const rowHeights = new Array<number>(rows).fill(0);
    candidates.forEach((cand, idx) => {
      const c = idx % cols;
      const r = Math.floor(idx / cols);
      colWidths[c] = Math.max(colWidths[c], cand.w + cand.chrome.borderPx);
      rowHeights[r] = Math.max(rowHeights[r], cand.boxH + totalChromeHeight(cand.chrome));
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

    placed = candidates.map((cand, idx) => {
      const c = idx % cols;
      const r = Math.floor(idx / cols);
      return {
        canvasId,
        widgetId: cand.id,
        x: colX[c],
        y: rowY[r],
        w: cand.w,
        h: cand.h,
        visible: true,
        zIndex: idx + 1,
        pinned: false,
      };
    });
  }

  const widgets: CanvasLayoutItem[] = [];
  const acpLayouts: CanvasLayoutItem[] = [];
  placed.forEach((item, idx) => {
    if (candidates[idx].kind === 'acp') {
      acpLayouts.push(item);
    } else {
      widgets.push(item);
    }
  });
  return { widgets, acpSessions: acpLayouts };
}

export function computeAutoLayout(
  bundles: WidgetBundleDto[],
  strategy: AutoLayoutStrategy,
  columns?: number,
  canvasId = 'default',
  acpSessions: readonly AcpSessionCardRecord[] = [],
): CanvasLayoutItem[] {
  const outcome = computeUnifiedAutoLayout(bundles, acpSessions, strategy, columns, canvasId);
  return [...outcome.widgets, ...outcome.acpSessions];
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
