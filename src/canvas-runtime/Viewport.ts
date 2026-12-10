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
export const WHEEL_LINE_HEIGHT_PX = 32;
export const WHEEL_DEFAULT_PAGE_SIZE_PX = 800;
export const WHEEL_ZOOM_SENSITIVITY = 0.0065;
export const WHEEL_ZOOM_MAX_ABS_DELTA = 32;
export const GESTURE_MIN_STEP_RATIO = 0.5;
export const GESTURE_MAX_STEP_RATIO = 2.0;
export const WEBKIT_GESTURE_DEDUP_WINDOW_MS = 1000;

export interface WebKitGestureEvent extends UIEvent {
  readonly scale?: number;
  readonly rotation?: number;
  readonly clientX?: number;
  readonly clientY?: number;
  readonly pageX?: number;
  readonly pageY?: number;
}

export interface WebKitGestureState {
  active: boolean;
  lastScale: number;
  lastTs: number;
}

export const DEFAULT_VIEWPORT: ViewportState = {
  offsetX: 0,
  offsetY: 0,
  scale: 1,
};

export function clampScale(scale: number, minScale = MIN_SCALE, maxScale = MAX_SCALE): number {
  return Math.min(maxScale, Math.max(minScale, scale));
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

export interface WheelPageSize {
  width?: number;
  height?: number;
}

/**
 * Normalize DOM WheelEvent deltas across pixel (0), line (1), and page (2) deltaMode units
 * into CSS pixels so macOS trackpads, mice, and cross-browser scroll events behave consistently.
 */
export function normalizeWheelDelta(
  deltaX: number,
  deltaY: number,
  deltaMode = 0,
  pageSize?: WheelPageSize,
): { dx: number; dy: number } {
  const rawX = Number.isFinite(deltaX) ? deltaX : 0;
  const rawY = Number.isFinite(deltaY) ? deltaY : 0;

  if (deltaMode === 1) {
    return {
      dx: normalizeZero(rawX * WHEEL_LINE_HEIGHT_PX),
      dy: normalizeZero(rawY * WHEEL_LINE_HEIGHT_PX),
    };
  }

  if (deltaMode === 2) {
    const pageW =
      typeof pageSize?.width === 'number' && Number.isFinite(pageSize.width) && pageSize.width > 0
        ? pageSize.width
        : WHEEL_DEFAULT_PAGE_SIZE_PX;
    const pageH =
      typeof pageSize?.height === 'number' &&
      Number.isFinite(pageSize.height) &&
      pageSize.height > 0
        ? pageSize.height
        : WHEEL_DEFAULT_PAGE_SIZE_PX;
    return {
      dx: normalizeZero(rawX * pageW),
      dy: normalizeZero(rawY * pageH),
    };
  }

  return {
    dx: normalizeZero(rawX),
    dy: normalizeZero(rawY),
  };
}

export interface WheelZoomFactorOptions {
  sensitivity?: number;
  maxAbsDelta?: number;
}

/**
 * Compute a smooth, continuous exponential zoom factor from normalized vertical wheel delta.
 * Returns 1 for zero or non-finite deltaY so horizontal-only swipes never shrink the canvas.
 */
export function computeWheelZoomFactor(
  normalizedDeltaY: number,
  options?: WheelZoomFactorOptions,
): number {
  if (!Number.isFinite(normalizedDeltaY) || normalizedDeltaY === 0) {
    return 1;
  }
  const sensitivity =
    typeof options?.sensitivity === 'number' &&
    Number.isFinite(options.sensitivity) &&
    options.sensitivity > 0
      ? options.sensitivity
      : WHEEL_ZOOM_SENSITIVITY;
  const maxAbsDelta =
    typeof options?.maxAbsDelta === 'number' &&
    Number.isFinite(options.maxAbsDelta) &&
    options.maxAbsDelta > 0
      ? options.maxAbsDelta
      : WHEEL_ZOOM_MAX_ABS_DELTA;
  const clampedDeltaY = Math.max(-maxAbsDelta, Math.min(maxAbsDelta, normalizedDeltaY));
  return Math.exp(-clampedDeltaY * sensitivity);
}

/**
 * Compute an incremental zoom multiplier from WebKit GestureEvent scale values
 * (macOS WKWebView gesturestart / gesturechange).
 */
export function computeGestureZoomFactor(currentScale: number, previousScale = 1): number {
  if (!Number.isFinite(currentScale) || currentScale <= 0) {
    return 1;
  }
  const safePrev = Number.isFinite(previousScale) && previousScale > 0 ? previousScale : 1;
  const rawRatio = currentScale / safePrev;
  if (!Number.isFinite(rawRatio) || rawRatio <= 0) {
    return 1;
  }
  const clamped = Math.min(GESTURE_MAX_STEP_RATIO, Math.max(GESTURE_MIN_STEP_RATIO, rawRatio));
  return Math.abs(clamped - 1) < 1e-4 ? 1 : clamped;
}

/**
 * Determine whether a concurrent synthetic ctrl/meta wheel event should be suppressed
 * because a native macOS WKWebView gesturestart/gesturechange sequence is actively zooming.
 */
export function isWebKitGestureDedupActive(
  state: Pick<WebKitGestureState, 'active' | 'lastTs'> | null | undefined,
  now = Date.now(),
  windowMs = WEBKIT_GESTURE_DEDUP_WINDOW_MS,
): boolean {
  if (!state?.active) {
    return false;
  }
  if (!Number.isFinite(now) || !Number.isFinite(state.lastTs) || !Number.isFinite(windowMs) || windowMs <= 0) {
    return false;
  }
  const elapsed = now - state.lastTs;
  return elapsed >= 0 && elapsed < windowMs;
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
  const safeDx = Number.isFinite(dx) ? dx : 0;
  const safeDy = Number.isFinite(dy) ? dy : 0;
  if (safeDx === 0 && safeDy === 0) {
    return state;
  }
  return {
    ...state,
    offsetX: state.offsetX + safeDx,
    offsetY: state.offsetY + safeDy,
  };
}

export function zoomViewportAt(
  state: ViewportState,
  deltaScale: number,
  cursorX: number,
  cursorY: number,
): ViewportState {
  if (!Number.isFinite(deltaScale) || deltaScale <= 0 || deltaScale === 1) {
    return state;
  }
  const effectiveMin = Math.min(MIN_SCALE, state.scale);
  const nextScale = clampScale(state.scale * deltaScale, effectiveMin, MAX_SCALE);
  if (nextScale === state.scale) {
    return state;
  }
  const ratio = nextScale / state.scale;
  return {
    offsetX: cursorX - (cursorX - state.offsetX) * ratio,
    offsetY: cursorY - (cursorY - state.offsetY) * ratio,
    scale: nextScale,
  };
}

export interface CanvasWheelInput {
  deltaX: number;
  deltaY: number;
  deltaMode?: number;
  ctrlKey?: boolean;
  metaKey?: boolean;
  cursorX: number;
  cursorY: number;
  pageSize?: WheelPageSize;
}

/**
 * Apply a free-canvas wheel event to viewport state:
 * - `ctrlKey || metaKey` (trackpad pinch or Cmd/Ctrl + wheel): smooth cursor-anchored zoom
 * - plain wheel (two-finger trackpad scroll): smooth 2D viewport pan (`offset -= delta`)
 */
export function applyCanvasWheelToViewport(
  state: ViewportState,
  input: CanvasWheelInput,
): ViewportState {
  const { dx, dy } = normalizeWheelDelta(
    input.deltaX,
    input.deltaY,
    input.deltaMode,
    input.pageSize,
  );
  if (input.ctrlKey || input.metaKey) {
    if (dy === 0) {
      return state;
    }
    const factor = computeWheelZoomFactor(dy);
    return zoomViewportAt(state, factor, input.cursorX, input.cursorY);
  }
  if (dx === 0 && dy === 0) {
    return state;
  }
  return panViewport(state, -dx, -dy);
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

/**
 * Compute a smooth viewport to reveal `box` completely inside the dock-free safe area:
 * - If `box` is already fully contained in the safe area, returns `currentViewport`.
 * - If `box` already intersects the safe area at a comfortable zoom scale and fits within
 *   the safe area dimensions, applies only the minimal horizontal/vertical pan needed so
 *   adjacent cards remain in view without jarring viewport jumps.
 * - Otherwise (completely offscreen, extreme zoom, or larger than safe area), centers `box`
 *   smoothly via `computeCenterOnBoxViewport`.
 */
export function computeRevealBoxViewport(
  box: RenderedBox,
  containerSize: { width: number; height: number },
  currentViewport: ViewportState = DEFAULT_VIEWPORT,
  options: CenterOnBoxOptions = {},
): ViewportState {
  const width =
    Number.isFinite(containerSize.width) && containerSize.width > 0 ? containerSize.width : 1280;
  const height =
    Number.isFinite(containerSize.height) && containerSize.height > 0 ? containerSize.height : 800;

  const topInset = options.topInset ?? DEFAULT_FIT_TOP_INSET_PX;
  const rightInset = options.rightInset ?? 0;
  const bottomInset = options.bottomInset ?? DEFAULT_FIT_BOTTOM_INSET_PX;
  const leftInset = options.leftInset ?? 0;
  const minComfort = options.minComfortScale ?? 0.85;
  const maxComfort = options.maxComfortScale ?? 1.25;

  const safeLeft = leftInset;
  const safeTop = topInset;
  const safeRight = Math.max(safeLeft + 1, width - rightInset);
  const safeBottom = Math.max(safeTop + 1, height - bottomInset);
  const safeW = safeRight - safeLeft;
  const safeH = safeBottom - safeTop;

  const scale =
    Number.isFinite(currentViewport.scale) && currentViewport.scale > 0
      ? currentViewport.scale
      : 1;
  const offsetX = Number.isFinite(currentViewport.offsetX) ? currentViewport.offsetX : 0;
  const offsetY = Number.isFinite(currentViewport.offsetY) ? currentViewport.offsetY : 0;

  const rectLeft = offsetX + box.x * scale;
  const rectTop = offsetY + box.y * scale;
  const rectW = box.width * scale;
  const rectH = box.height * scale;
  const rectRight = rectLeft + rectW;
  const rectBottom = rectTop + rectH;

  if (
    rectLeft >= safeLeft - 1 &&
    rectTop >= safeTop - 1 &&
    rectRight <= safeRight + 1 &&
    rectBottom <= safeBottom + 1
  ) {
    return currentViewport;
  }

  const overlapW = Math.min(rectRight, safeRight) - Math.max(rectLeft, safeLeft);
  const overlapH = Math.min(rectBottom, safeBottom) - Math.max(rectTop, safeTop);
  const scaleComfortable = scale >= minComfort && scale <= maxComfort;
  if (scaleComfortable && overlapW > 0 && overlapH > 0 && rectW <= safeW && rectH <= safeH) {
    let dx = 0;
    if (rectLeft < safeLeft) {
      dx = safeLeft - rectLeft;
    } else if (rectRight > safeRight) {
      dx = safeRight - rectRight;
    }

    let dy = 0;
    if (rectTop < safeTop) {
      dy = safeTop - rectTop;
    } else if (rectBottom > safeBottom) {
      dy = safeBottom - rectBottom;
    }

    return {
      offsetX: Math.round((offsetX + dx) * 100) / 100,
      offsetY: Math.round((offsetY + dy) * 100) / 100,
      scale,
    };
  }

  return computeCenterOnBoxViewport(box, containerSize, currentViewport, options);
}

export function snapToGrid(value: number, grid = GRID_SIZE): number {
  const snapped = Math.round(value / grid) * grid;
  return snapped === 0 ? 0 : snapped;
}

export type ResizeCorner = 'nw' | 'ne' | 'sw' | 'se';

export interface CornerResizedRect {
  x: number;
  y: number;
  w: number;
  h: number;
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

/**
 * Compute grid-snapped card rect when resizing from any of the four corners (`nw`/`ne`/`sw`/`se`).
 * Strictly anchors the opposite edge(s) so reaching `minW` or `minH` never drifts the card.
 */
export function computeCornerResizedRect(
  orig: CornerResizedRect,
  corner: ResizeCorner,
  deltaX: number,
  deltaY: number,
  grid = GRID_SIZE,
  minW = MIN_WIDGET_WIDTH,
  minH = MIN_WIDGET_HEIGHT,
): CornerResizedRect {
  const dx = Number.isFinite(deltaX) ? deltaX : 0;
  const dy = Number.isFinite(deltaY) ? deltaY : 0;
  const origX = Number.isFinite(orig.x) ? orig.x : 0;
  const origY = Number.isFinite(orig.y) ? orig.y : 0;
  const origW = Number.isFinite(orig.w) ? orig.w : minW;
  const origH = Number.isFinite(orig.h) ? orig.h : minH;

  const anchorRight = origX + origW;
  const anchorBottom = origY + origH;

  let x = origX;
  let w = origW;
  if (corner === 'sw' || corner === 'nw') {
    w = Math.max(minW, snapToGrid(origW - dx, grid));
    x = normalizeZero(anchorRight - w);
  } else {
    w = Math.max(minW, snapToGrid(origW + dx, grid));
    x = normalizeZero(origX);
  }

  let y = origY;
  let h = origH;
  if (corner === 'ne' || corner === 'nw') {
    h = Math.max(minH, snapToGrid(origH - dy, grid));
    y = normalizeZero(anchorBottom - h);
  } else {
    h = Math.max(minH, snapToGrid(origH + dy, grid));
    y = normalizeZero(origY);
  }

  return { x, y, w, h };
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

export interface ViewportWorldRectOptions {
  topInset?: number;
  rightInset?: number;
  bottomInset?: number;
  leftInset?: number;
}

/**
 * Compute the world-space rectangle currently visible inside the dock-free safe area
 * of the canvas container for the given viewport transform.
 */
export function computeViewportWorldRect(
  viewport: ViewportState,
  containerSize: { width: number; height: number },
  options: ViewportWorldRectOptions = {},
): RenderedBox {
  const width =
    Number.isFinite(containerSize.width) && containerSize.width > 0 ? containerSize.width : 1280;
  const height =
    Number.isFinite(containerSize.height) && containerSize.height > 0 ? containerSize.height : 800;

  const leftInset =
    typeof options.leftInset === 'number' && Number.isFinite(options.leftInset)
      ? Math.max(0, options.leftInset)
      : 0;
  const rightInset =
    typeof options.rightInset === 'number' && Number.isFinite(options.rightInset)
      ? Math.max(0, options.rightInset)
      : 0;
  const topInset =
    typeof options.topInset === 'number' && Number.isFinite(options.topInset)
      ? Math.max(0, options.topInset)
      : DEFAULT_FIT_TOP_INSET_PX;
  const bottomInset =
    typeof options.bottomInset === 'number' && Number.isFinite(options.bottomInset)
      ? Math.max(0, options.bottomInset)
      : DEFAULT_FIT_BOTTOM_INSET_PX;

  const safeLeft = leftInset;
  const safeTop = topInset;
  const safeRight = Math.max(safeLeft + 1, width - rightInset);
  const safeBottom = Math.max(safeTop + 1, height - bottomInset);

  const scale = Number.isFinite(viewport.scale) && viewport.scale > 0 ? viewport.scale : 1;
  const offsetX = Number.isFinite(viewport.offsetX) ? viewport.offsetX : 0;
  const offsetY = Number.isFinite(viewport.offsetY) ? viewport.offsetY : 0;

  return {
    x: (safeLeft - offsetX) / scale,
    y: (safeTop - offsetY) / scale,
    width: (safeRight - safeLeft) / scale,
    height: (safeBottom - safeTop) / scale,
  };
}

export function toCssTransform(state: ViewportState): string {
  return `translate3d(${state.offsetX}px, ${state.offsetY}px, 0) scale(${state.scale})`;
}
