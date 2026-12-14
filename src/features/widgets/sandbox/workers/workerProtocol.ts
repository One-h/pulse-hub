import type {
  CanvasPointerEvent,
  CanvasPointerKind,
  CanvasPointerMessage,
  CanvasViewMeta,
  SanitizedPointerEffect,
} from '../pointerInteraction';

export type { CanvasPointerMessage, CanvasViewMeta };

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

function sanitizePointerCursor(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const normalized = raw.trim().toLowerCase();
  return ALLOWED_CURSORS.has(normalized) ? normalized : undefined;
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
