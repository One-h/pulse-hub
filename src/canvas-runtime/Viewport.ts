export interface ViewportState {
  offsetX: number;
  offsetY: number;
  scale: number;
}

export const MIN_SCALE = 0.4;
export const MAX_SCALE = 2.0;
export const GRID_SIZE = 20;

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
  return Math.round(value / grid) * grid;
}

export function toCssTransform(state: ViewportState): string {
  return `translate3d(${state.offsetX}px, ${state.offsetY}px, 0) scale(${state.scale})`;
}
