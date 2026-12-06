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

export function toCssTransform(state: ViewportState): string {
  return `translate3d(${state.offsetX}px, ${state.offsetY}px, 0) scale(${state.scale})`;
}
