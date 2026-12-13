import type {
  CanvasLayoutItem,
  WidgetConfigRecord,
  WidgetPackage,
  WidgetStateRecord,
} from '@contracts';
import type { DesignTokens } from '@shared/theme/tokens';

export interface WidgetBundleDto {
  package: WidgetPackage;
  state?: WidgetStateRecord | null;
  layout?: CanvasLayoutItem | null;
  config?: WidgetConfigRecord | null;
  allowAiRead?: boolean;
}

/**
 * Normalizes a dynamic JSON value (e.g. widget state or config record from Rust contracts)
 * into a plain key-value object, returning `{}` for non-object payloads.
 */
export function toPlainRecord(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

/**
 * Projects `bundles` onto `targetCanvasId` using the given per-canvas layout map.
 */
export function projectBundlesForCanvas(
  bundles: WidgetBundleDto[],
  layoutsByCanvas: Record<string, CanvasLayoutItem[]>,
  targetCanvasId: string,
): WidgetBundleDto[] {
  const canvasLayouts = layoutsByCanvas[targetCanvasId] ?? [];
  return bundles.map((bundle) => {
    const widgetId = bundle.package.manifest.id;
    const layout =
      canvasLayouts.find(
        (item) => item.widgetId === widgetId && item.canvasId === targetCanvasId,
      ) ?? null;
    return { ...bundle, layout };
  });
}

/**
 * Inserts or updates a layout item inside its target canvas bucket.
 */
export function upsertCanvasLayoutMap(
  layoutsByCanvas: Record<string, CanvasLayoutItem[]>,
  item: CanvasLayoutItem,
): Record<string, CanvasLayoutItem[]> {
  const cid = item.canvasId ?? 'default';
  const existing = layoutsByCanvas[cid] ?? [];
  const replaced = existing.some((entry) => entry.widgetId === item.widgetId);
  return {
    ...layoutsByCanvas,
    [cid]: replaced
      ? existing.map((entry) => (entry.widgetId === item.widgetId ? item : entry))
      : [...existing, item],
  };
}

export interface ViewportState {
  offsetX: number;
  offsetY: number;
  scale: number;
}

export const MIN_SCALE = 0.1;
export const MAX_SCALE = 2.0;
export const VIEWPORT_PERSIST_MIN_SCALE = 0.05;
export const VIEWPORT_PERSIST_MAX_SCALE = 5.0;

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
