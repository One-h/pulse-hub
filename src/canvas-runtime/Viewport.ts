import type { RenderedBox } from '../generated/protocol';

export interface ViewportState {
  offsetX: number;
  offsetY: number;
  scale: number;
}

export const MIN_SCALE = 0.4;
export const MAX_SCALE = 2.0;
export const FIT_MIN_SCALE = 0.1;
export const FIT_MAX_SCALE = 1.0;
export const VIEWPORT_PERSIST_MIN_SCALE = 0.05;
export const VIEWPORT_PERSIST_MAX_SCALE = 5.0;
export const DEFAULT_FIT_PADDING_PX = 48;
export const DEFAULT_FIT_TOP_INSET_PX = 64;
export const DEFAULT_FIT_BOTTOM_INSET_PX = 76;
export const GRID_SIZE = 20;
export const MIN_WIDGET_WIDTH = 220;
export const MIN_WIDGET_HEIGHT = 140;

export const DEFAULT_VIEWPORT: ViewportState = {
  offsetX: 0,
  offsetY: 0,
  scale: 1,
};

export function clampScale(scale: number, minScale = MIN_SCALE, maxScale = MAX_SCALE): number {
  return Math.min(maxScale, Math.max(minScale, scale));
}

export function sanitizeViewportState(raw: unknown): ViewportState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_VIEWPORT };
  }
  const obj = raw as Partial<ViewportState>;
  const offsetX = typeof obj.offsetX === 'number' && Number.isFinite(obj.offsetX) ? obj.offsetX : 0;
  const offsetY = typeof obj.offsetY === 'number' && Number.isFinite(obj.offsetY) ? obj.offsetY : 0;
  const scale =
    typeof obj.scale === 'number' && Number.isFinite(obj.scale)
      ? clampScale(obj.scale, VIEWPORT_PERSIST_MIN_SCALE, VIEWPORT_PERSIST_MAX_SCALE)
      : 1;
  return { offsetX, offsetY, scale };
}

export function areViewportsEqual(a: ViewportState, b: ViewportState, eps = 1e-4): boolean {
  return (
    Math.abs(a.offsetX - b.offsetX) <= eps &&
    Math.abs(a.offsetY - b.offsetY) <= eps &&
    Math.abs(a.scale - b.scale) <= eps
  );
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
  const effectiveMin = Math.min(MIN_SCALE, state.scale);
  const nextScale = clampScale(state.scale * deltaScale, effectiveMin, MAX_SCALE);
  const ratio = nextScale / state.scale;
  return {
    offsetX: cursorX - (cursorX - state.offsetX) * ratio,
    offsetY: cursorY - (cursorY - state.offsetY) * ratio,
    scale: nextScale,
  };
}

export interface FitToViewOptions {
  padding?: number;
  topInset?: number;
  rightInset?: number;
  bottomInset?: number;
  leftInset?: number;
  minScale?: number;
  maxScale?: number;
}

export function computeCardsUnionBounds(boxes: readonly RenderedBox[]): RenderedBox | null {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let count = 0;

  for (const box of boxes) {
    if (
      !Number.isFinite(box.x) ||
      !Number.isFinite(box.y) ||
      !Number.isFinite(box.width) ||
      !Number.isFinite(box.height) ||
      box.width <= 0 ||
      box.height <= 0
    ) {
      continue;
    }
    minX = Math.min(minX, box.x);
    minY = Math.min(minY, box.y);
    maxX = Math.max(maxX, box.x + box.width);
    maxY = Math.max(maxY, box.y + box.height);
    count += 1;
  }

  if (count === 0) {
    return null;
  }

  return {
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

/**
 * Compute a centered, scale-clamped viewport framing the union bounding box of all visible cards
 * (including negative coordinates) inside the current container's dock-free safe area.
 */
export function computeFitToViewViewport(
  boxes: readonly RenderedBox[],
  containerSize: { width: number; height: number },
  options: FitToViewOptions = {},
): ViewportState | null {
  const bounds = computeCardsUnionBounds(boxes);
  if (!bounds) {
    return null;
  }
  const width = Number.isFinite(containerSize.width) && containerSize.width > 0 ? containerSize.width : 1280;
  const height =
    Number.isFinite(containerSize.height) && containerSize.height > 0 ? containerSize.height : 800;

  const padding = options.padding ?? DEFAULT_FIT_PADDING_PX;
  const topInset = options.topInset ?? DEFAULT_FIT_TOP_INSET_PX;
  const rightInset = options.rightInset ?? 0;
  const bottomInset = options.bottomInset ?? DEFAULT_FIT_BOTTOM_INSET_PX;
  const leftInset = options.leftInset ?? 0;
  const minScale = options.minScale ?? FIT_MIN_SCALE;
  const maxScale = options.maxScale ?? FIT_MAX_SCALE;

  const safeWidth = Math.max(120, width - leftInset - rightInset - padding * 2);
  const safeHeight = Math.max(120, height - topInset - bottomInset - padding * 2);
  const rawScale = Math.min(safeWidth / bounds.width, safeHeight / bounds.height);
  const scale = Math.round(clampScale(rawScale, minScale, maxScale) * 10000) / 10000;

  const safeCenterX = leftInset + (width - leftInset - rightInset) / 2;
  const safeCenterY = topInset + (height - topInset - bottomInset) / 2;
  const boundsCenterX = bounds.x + bounds.width / 2;
  const boundsCenterY = bounds.y + bounds.height / 2;

  const offsetX = Math.round((safeCenterX - boundsCenterX * scale) * 100) / 100;
  const offsetY = Math.round((safeCenterY - boundsCenterY * scale) * 100) / 100;

  return { offsetX, offsetY, scale };
}

export interface CenterOnBoxOptions extends FitToViewOptions {
  minComfortScale?: number;
  maxComfortScale?: number;
}

/**
 * Compute a viewport centered smoothly on a single card's outer `RenderedBox` inside the
 * dock-free safe area, preserving comfortable readability zoom when already near 100%.
 */
export function computeCenterOnBoxViewport(
  box: RenderedBox,
  containerSize: { width: number; height: number },
  currentViewport: ViewportState = DEFAULT_VIEWPORT,
  options: CenterOnBoxOptions = {},
): ViewportState {
  const width = Number.isFinite(containerSize.width) && containerSize.width > 0 ? containerSize.width : 1280;
  const height =
    Number.isFinite(containerSize.height) && containerSize.height > 0 ? containerSize.height : 800;

  const padding = options.padding ?? DEFAULT_FIT_PADDING_PX;
  const topInset = options.topInset ?? DEFAULT_FIT_TOP_INSET_PX;
  const rightInset = options.rightInset ?? 0;
  const bottomInset = options.bottomInset ?? DEFAULT_FIT_BOTTOM_INSET_PX;
  const leftInset = options.leftInset ?? 0;
  const minComfort = options.minComfortScale ?? 0.85;
  const maxComfort = options.maxComfortScale ?? 1.25;

  const safeWidth = Math.max(120, width - leftInset - rightInset - padding * 2);
  const safeHeight = Math.max(120, height - topInset - bottomInset - padding * 2);
  const fitScale = Math.min(
    safeWidth / Math.max(1, box.width),
    safeHeight / Math.max(1, box.height),
  );
  const desiredScale = clampScale(
    Number.isFinite(currentViewport.scale) && currentViewport.scale > 0 ? currentViewport.scale : 1,
    minComfort,
    maxComfort,
  );
  const scale =
    Math.round(
      clampScale(Math.min(desiredScale, fitScale), FIT_MIN_SCALE, MAX_SCALE) * 10000,
    ) / 10000;

  const safeCenterX = leftInset + (width - leftInset - rightInset) / 2;
  const safeCenterY = topInset + (height - topInset - bottomInset) / 2;
  const boxCenterX = box.x + box.width / 2;
  const boxCenterY = box.y + box.height / 2;

  const offsetX = Math.round((safeCenterX - boxCenterX * scale) * 100) / 100;
  const offsetY = Math.round((safeCenterY - boxCenterY * scale) * 100) / 100;

  return { offsetX, offsetY, scale };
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
