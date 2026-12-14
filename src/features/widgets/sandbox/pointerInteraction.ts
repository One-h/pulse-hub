import type { DesignTokens } from '@shared/theme/tokens';

export type CanvasPointerKind = 'move' | 'down' | 'up' | 'click' | 'leave';

export interface CanvasPointerEvent {
  kind: CanvasPointerKind;
  x: number;
  y: number;
  button: number;
  buttons?: number;
}

export interface CanvasPointerMessage extends CanvasPointerEvent {
  type: 'pointer';
}

export interface CanvasPointerMeta {
  x: number;
  y: number;
  inside: boolean;
}

export interface CanvasViewMeta {
  width: number;
  height: number;
  dpr: number;
  theme: string;
  tokens: DesignTokens;
  pointer: CanvasPointerMeta | null;
  locale: string;
}

export interface SanitizedPointerEffect {
  cursor?: string;
  actionId?: string;
  redraw: boolean;
}

const ALLOWED_CURSORS = new Set([
  'auto',
  'default',
  'pointer',
  'crosshair',
  'grab',
  'grabbing',
  'move',
  'text',
  'not-allowed',
  'help',
  'wait',
  'progress',
  'col-resize',
  'row-resize',
  'ew-resize',
  'ns-resize',
  'nesw-resize',
  'nwse-resize',
  'zoom-in',
  'zoom-out',
  'none',
]);

export function sanitizePointerCursor(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const normalized = raw.trim().toLowerCase();
  return ALLOWED_CURSORS.has(normalized) ? normalized : undefined;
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

export function normalizePointerEvent(raw: unknown): CanvasPointerEvent | null {
  if (raw === null || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  if (
    rec.kind !== 'move' &&
    rec.kind !== 'down' &&
    rec.kind !== 'up' &&
    rec.kind !== 'click' &&
    rec.kind !== 'leave'
  ) {
    return null;
  }
  const x = typeof rec.x === 'number' && Number.isFinite(rec.x) ? rec.x : 0;
  const y = typeof rec.y === 'number' && Number.isFinite(rec.y) ? rec.y : 0;
  const button = typeof rec.button === 'number' && Number.isFinite(rec.button) ? rec.button : 0;
  if (typeof rec.buttons === 'number' && Number.isFinite(rec.buttons)) {
    return { kind: rec.kind, x, y, button, buttons: rec.buttons };
  }
  return { kind: rec.kind, x, y, button };
}

export function sanitizePointerEffect(
  raw: unknown,
  kind: CanvasPointerKind,
): SanitizedPointerEffect {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { redraw: true };
  }
  const rec = raw as Record<string, unknown>;
  const cursor = sanitizePointerCursor(rec.cursor);
  const redraw = rec.redraw !== false;
  let actionId: string | undefined;
  if (kind === 'click' && typeof rec.actionId === 'string') {
    const trimmed = rec.actionId.trim();
    if (trimmed.length > 0) {
      actionId = trimmed;
    }
  }
  return { cursor, actionId, redraw };
}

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
