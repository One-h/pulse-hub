export const WHEEL_INTERACTION_IDLE_MS = 180;

export interface WheelInteractionClassTracker {
  mark: () => void;
  clear: () => void;
}

/**
 * Toggle `.is-wheel-interacting` on the canvas root and `ph-canvas-wheel-interacting` on `document.body`
 * during active wheel/pinch streams without triggering React re-renders.
 */
export function createWheelInteractionClassTracker(
  rootEl: HTMLElement,
  idleMs = WHEEL_INTERACTION_IDLE_MS,
): WheelInteractionClassTracker {
  let timer: number | null = null;

  const clear = () => {
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
    rootEl.classList.remove('is-wheel-interacting');
    document.body.classList.remove('ph-canvas-wheel-interacting');
  };

  const mark = () => {
    rootEl.classList.add('is-wheel-interacting');
    document.body.classList.add('ph-canvas-wheel-interacting');
    if (timer !== null) {
      window.clearTimeout(timer);
    }
    timer = window.setTimeout(() => {
      timer = null;
      rootEl.classList.remove('is-wheel-interacting');
      document.body.classList.remove('ph-canvas-wheel-interacting');
    }, idleMs);
  };

  return { mark, clear };
}
