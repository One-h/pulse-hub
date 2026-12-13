import {
  normalizePointerEvent,
  sanitizePointerCursor,
  sanitizePointerEffect,
  type CanvasPointerEvent,
  type CanvasPointerKind,
  type CanvasPointerMessage,
  type CanvasPointerMeta,
  type CanvasViewMeta,
  type SanitizedPointerEffect,
} from '@shared/lib/canvasPrimitives';

export {
  normalizePointerEvent,
  sanitizePointerCursor,
  sanitizePointerEffect,
  type CanvasPointerEvent,
  type CanvasPointerKind,
  type CanvasPointerMessage,
  type CanvasPointerMeta,
  type CanvasViewMeta,
  type SanitizedPointerEffect,
};

export const POINTER_MOVE_THROTTLE_MS = 34; // <= 30Hz max pointermove postMessage rate

export interface ThrottledPointerDispatcherOptions {
  emit: (msg: CanvasPointerMessage) => void;
  throttleMs?: number;
  now?: () => number;
  setTimer?: (fn: () => void, delayMs: number) => number;
  clearTimer?: (handle: number) => void;
}

export interface ThrottledPointerDispatcher {
  pushMove: (x: number, y: number, button?: number, buttons?: number) => void;
  sendDown: (x: number, y: number, button?: number, buttons?: number) => void;
  sendUp: (x: number, y: number, button?: number, buttons?: number) => void;
  sendClick: (x: number, y: number, button?: number) => void;
  sendLeave: (x: number, y: number, button?: number) => void;
  dispose: () => void;
}

/**
 * Throttles `pointermove` messages to at most once per `throttleMs` (default 34ms / <= 30Hz)
 * using leading + single trailing flush, while preserving 0 idle timer overhead when stationary.
 */
export function createThrottledPointerDispatcher(
  options: ThrottledPointerDispatcherOptions,
): ThrottledPointerDispatcher {
  const throttleMs = Math.max(1, options.throttleMs ?? POINTER_MOVE_THROTTLE_MS);
  const now = options.now ?? (() => performance.now());
  const setTimer = options.setTimer ?? ((fn, delayMs) => window.setTimeout(fn, delayMs));
  const clearTimer = options.clearTimer ?? ((handle) => window.clearTimeout(handle));

  let disposed = false;
  let lastMoveSentAt = -Infinity;
  let pendingMove: { x: number; y: number; button: number; buttons?: number } | null = null;
  let timerHandle: number | null = null;
  let inside = false;
  let lastCoords: { x: number; y: number; buttons?: number } | null = null;

  const cancelPending = () => {
    pendingMove = null;
    if (timerHandle !== null) {
      clearTimer(timerHandle);
      timerHandle = null;
    }
  };

  const emitMove = (
    x: number,
    y: number,
    button: number,
    buttons: number | undefined,
    timestamp: number,
  ) => {
    lastMoveSentAt = timestamp;
    inside = true;
    lastCoords = { x, y, buttons };
    options.emit(
      buttons !== undefined
        ? { type: 'pointer', kind: 'move', x, y, button, buttons }
        : { type: 'pointer', kind: 'move', x, y, button },
    );
  };

  return {
    pushMove(x, y, button = 0, buttons) {
      if (disposed) return;
      if (
        inside &&
        lastCoords &&
        lastCoords.x === x &&
        lastCoords.y === y &&
        lastCoords.buttons === buttons
      ) {
        return;
      }

      const t = now();
      const elapsed = t - lastMoveSentAt;
      if (elapsed >= throttleMs) {
        cancelPending();
        emitMove(x, y, button, buttons, t);
        return;
      }

      pendingMove = { x, y, button, buttons };
      if (timerHandle === null) {
        const delay = Math.max(0, throttleMs - elapsed);
        timerHandle = setTimer(() => {
          timerHandle = null;
          if (disposed || !pendingMove) return;
          const next = pendingMove;
          pendingMove = null;
          if (
            inside &&
            lastCoords &&
            lastCoords.x === next.x &&
            lastCoords.y === next.y &&
            lastCoords.buttons === next.buttons
          ) {
            return;
          }
          emitMove(next.x, next.y, next.button, next.buttons, now());
        }, delay);
      }
    },

    sendDown(x, y, button = 0, buttons) {
      if (disposed) return;
      cancelPending();
      inside = true;
      lastCoords = { x, y, buttons };
      options.emit(
        buttons !== undefined
          ? { type: 'pointer', kind: 'down', x, y, button, buttons }
          : { type: 'pointer', kind: 'down', x, y, button },
      );
    },

    sendUp(x, y, button = 0, buttons) {
      if (disposed) return;
      cancelPending();
      inside = true;
      lastCoords = { x, y, buttons };
      options.emit(
        buttons !== undefined
          ? { type: 'pointer', kind: 'up', x, y, button, buttons }
          : { type: 'pointer', kind: 'up', x, y, button },
      );
    },

    sendClick(x, y, button = 0) {
      if (disposed) return;
      cancelPending();
      inside = true;
      lastCoords = { x, y };
      options.emit({ type: 'pointer', kind: 'click', x, y, button });
    },

    sendLeave(x, y, button = 0) {
      if (disposed) return;
      cancelPending();
      inside = false;
      lastCoords = null;
      options.emit({ type: 'pointer', kind: 'leave', x, y, button });
    },

    dispose() {
      disposed = true;
      cancelPending();
    },
  };
}
