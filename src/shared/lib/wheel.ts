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

export interface WheelPageSize {
  width?: number;
  height?: number;
}

export interface WheelZoomFactorOptions {
  sensitivity?: number;
  maxAbsDelta?: number;
}

export interface ScrollableElementLike {
  overflowY: string;
  overflowX: string;
  scrollHeight: number;
  clientHeight: number;
  scrollTop: number;
  scrollWidth: number;
  clientWidth: number;
  scrollLeft: number;
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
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

export function canElementConsumeWheel(
  el: ScrollableElementLike,
  deltaX: number,
  deltaY: number,
  requireRoomInDirection = false,
): boolean {
  const allowsY = el.overflowY === 'auto' || el.overflowY === 'scroll';
  const allowsX = el.overflowX === 'auto' || el.overflowX === 'scroll';
  const canScrollY = allowsY && el.scrollHeight > el.clientHeight + 1;
  const canScrollX = allowsX && el.scrollWidth > el.clientWidth + 1;
  const absX = Math.abs(deltaX);
  const absY = Math.abs(deltaY);

  if (!requireRoomInDirection) {
    if (canScrollY && absY > 0) {
      return true;
    }
    if (canScrollX && absX > 0) {
      return true;
    }
    return false;
  }

  const checkY = (): boolean => {
    if (!canScrollY || absY === 0) return false;
    if (deltaY > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 1) return true;
    if (deltaY < 0 && el.scrollTop > 0) return true;
    return false;
  };

  const checkX = (): boolean => {
    if (!canScrollX || absX === 0) return false;
    if (deltaX > 0 && el.scrollLeft + el.clientWidth < el.scrollWidth - 1) return true;
    if (deltaX < 0 && el.scrollLeft > 0) return true;
    return false;
  };

  if (absX > absY) {
    return checkX();
  }
  if (absY > absX) {
    return checkY();
  }
  return checkY() || checkX();
}
