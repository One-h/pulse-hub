export interface ViewportState {
  offsetX: number;
  offsetY: number;
  scale: number;
}

export const MIN_SCALE = 0.4;
export const MAX_SCALE = 2.0;
export const GRID_SIZE = 20;
export const MIN_WIDGET_WIDTH = 220;
export const MIN_WIDGET_HEIGHT = 140;

export function clampScale(scale: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

export function panViewport(state: ViewportState, dx: number, dy: number): ViewportState {
  return {
    ...state,
    offsetX: state.offsetX + dx,
    offsetY: state.offsetY + dy,
  };
}

export function zoomViewportAt(
  state: ViewportState,
  deltaScale: number,
  cursorX: number,
  cursorY: number,
): ViewportState {
  const nextScale = clampScale(state.scale * deltaScale);
  const ratio = nextScale / state.scale;
  return {
    offsetX: cursorX - (cursorX - state.offsetX) * ratio,
    offsetY: cursorY - (cursorY - state.offsetY) * ratio,
    scale: nextScale,
  };
}

export function snapToGrid(value: number, grid = GRID_SIZE): number {
  const snapped = Math.round(value / grid) * grid;
  return snapped === 0 ? 0 : snapped;
}

export function computeResizedSize(
  origW: number,
  origH: number,
  deltaX: number,
  deltaY: number,
  grid = GRID_SIZE,
  minW = MIN_WIDGET_WIDTH,
  minH = MIN_WIDGET_HEIGHT,
): { w: number; h: number } {
  return {
    w: Math.max(minW, snapToGrid(origW + deltaX, grid)),
    h: Math.max(minH, snapToGrid(origH + deltaY, grid)),
  };
}

export function computeCanvasBackingSize(
  width: number,
  height: number,
  dpr: number,
): { cssWidth: number; cssHeight: number; dpr: number; pixelWidth: number; pixelHeight: number } {
  const cssWidth = Math.max(1, Math.round(width));
  const cssHeight = Math.max(1, Math.round(height));
  const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  return {
    cssWidth,
    cssHeight,
    dpr: safeDpr,
    pixelWidth: Math.max(1, Math.round(cssWidth * safeDpr)),
    pixelHeight: Math.max(1, Math.round(cssHeight * safeDpr)),
  };
}

/**
 * Convert viewport client coordinates into card-local logical CSS pixels.
 * Using getBoundingClientRect() makes coordinates invariant to both DPR and canvas zoom/pan.
 */
export function mapClientPointToCardLocal(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  cardWidth: number,
  cardHeight: number,
): { x: number; y: number } {
  const safeW = Math.max(1, Math.round(cardWidth));
  const safeH = Math.max(1, Math.round(cardHeight));
  if (
    !Number.isFinite(rect.width) ||
    rect.width <= 0 ||
    !Number.isFinite(rect.height) ||
    rect.height <= 0
  ) {
    return { x: 0, y: 0 };
  }
  const rawX = ((clientX - rect.left) / rect.width) * safeW;
  const rawY = ((clientY - rect.top) / rect.height) * safeH;
  const x = Math.round(Math.min(safeW, Math.max(0, rawX)) * 100) / 100;
  const y = Math.round(Math.min(safeH, Math.max(0, rawY)) * 100) / 100;
  return { x, y };
}

export function toCssTransform(state: ViewportState): string {
  return `translate3d(${state.offsetX}px, ${state.offsetY}px, 0) scale(${state.scale})`;
}
