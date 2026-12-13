import type {
  AcpSessionCardRecord,
  CanvasLayoutItem,
  CardChromeMetrics,
  EdgeDirection,
} from '@contracts';
import type { WidgetBundleDto } from './canvasSync';
import { isLayoutVisibleOnCanvas } from './canvasSync';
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
  WIDGET_HEADER_HEIGHT,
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
  return Boolean(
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

export interface EdgeAdaptedLayoutOptions {
  acpSessions?: readonly AcpSessionCardRecord[];
  /** Horizontal viewport width in px reserved on the right (e.g. open Agent drawer). */
  rightReservedWidth?: number;
}

interface EdgeAdaptedCandidate {
  id: string;
  pinned: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
  zIndex: number;
  chromeHeight: number;
}

/**
 * Compute a non-destructive viewport-adapted layout when the single window is docked to a
 * vertical (left/right) or horizontal (top/bottom) screen edge drawer.
 *
 * Pinned cards are temporarily unpinned (`pinned: false`) and promoted to the start of the
 * adapted stream so they scroll cleanly without floating over other cards, and visible ACP
 * session cards are laid out uniformly alongside widget cards.
 */
export function computeEdgeAdaptedLayout(
  bundles: WidgetBundleDto[],
  edge: EdgeDirection,
  viewportWidth: number,
  viewportHeight: number,
  canvasId = 'default',
  options?: EdgeAdaptedLayoutOptions,
): CanvasLayoutItem[] {
  const candidates: EdgeAdaptedCandidate[] = [];

  for (const b of bundles) {
    if (!isLayoutVisibleOnCanvas(b.layout, canvasId)) continue;
    candidates.push({
      id: b.package.manifest.id,
      pinned: Boolean(b.layout.pinned),
      x: b.layout.x,
      y: b.layout.y,
      w: b.layout.w,
      h: b.layout.h,
      zIndex: b.layout.zIndex ?? 0,
      chromeHeight: totalChromeHeight(computeCardChrome(b.package)),
    });
  }

  const acpChromeHeight = totalChromeHeight({
    headerHeight: WIDGET_HEADER_HEIGHT,
    actionBarHeight: 0,
    borderPx: WIDGET_FRAME_BORDER_PX,
  });

  for (const session of options?.acpSessions ?? []) {
    if (!session.visible || session.archivedAt != null) continue;
    if ((session.canvasId || 'default') !== canvasId) continue;
    candidates.push({
      id: session.sessionId,
      pinned: Boolean(session.pinned),
      x: session.x,
      y: session.y,
      w: session.w,
      h: Math.max(140, session.h),
      zIndex: session.zIndex ?? 0,
      chromeHeight: acpChromeHeight,
    });
  }

  if (candidates.length === 0) return [];

  candidates.sort((a, b) => {
    if (a.pinned !== b.pinned) {
      return a.pinned ? -1 : 1;
    }
    if (edge === 'left' || edge === 'right') {
      return a.y - b.y || a.x - b.x || a.zIndex - b.zIndex;
    }
    return a.x - b.x || a.y - b.y || a.zIndex - b.zIndex;
  });

  const padX = 16;
  const gap = 14;
  const safeW = Math.max(260, Math.round(viewportWidth));
  const safeH = Math.max(200, Math.round(viewportHeight));
  const rawReserve = options?.rightReservedWidth ?? 0;
  const safeRightReserve = Number.isFinite(rawReserve) && rawReserve > 0 ? Math.round(rawReserve) : 0;
  const effectiveW = Math.max(260, safeW - safeRightReserve);

  if (edge === 'left' || edge === 'right') {
    const usableW = Math.max(220, effectiveW - padX * 2 - WIDGET_FRAME_BORDER_PX);
    const maxPreferredW = Math.max(440, ...candidates.map((c) => c.w));
    const unifiedW = usableW <= 540 ? usableW : Math.min(usableW, maxPreferredW);
    let curY = 66;
    return candidates.map((c, idx) => {
      const item: CanvasLayoutItem = {
        canvasId,
        widgetId: c.id,
        x: padX,
        y: curY,
        w: unifiedW,
        h: c.h,
        visible: true,
        zIndex: idx + 1,
        pinned: false,
      };
      curY += c.h + c.chromeHeight + gap;
      return item;
    });
  }

  // Horizontal edge (top / bottom): lay cards out in a single horizontal strip fitted to drawer height
  const topY = 58;
  const bottomReserve = 62;
  const usableStripW = Math.max(220, effectiveW - padX * 2 - WIDGET_FRAME_BORDER_PX);
  let curX = padX;
  return candidates.map((c, idx) => {
    const maxContentH = Math.max(104, safeH - topY - bottomReserve - c.chromeHeight);
    const w = Math.min(c.w, usableStripW);
    const h = Math.min(c.h, maxContentH);
    const item: CanvasLayoutItem = {
      canvasId,
      widgetId: c.id,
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
