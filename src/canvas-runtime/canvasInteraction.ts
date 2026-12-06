import type { CanvasLayoutItem } from '../generated/protocol';
import { GRID_SIZE, snapToGrid, type ViewportState } from './Viewport';
export {
  WIDGET_ACTION_BAR_HEIGHT,
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
} from './cardGeometry';

export type CanvasInteractionMode = 'select' | 'pan';

export const DRAG_THRESHOLD_PX = 3;

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface WidgetBounds {
  id: string;
  rect: Rect;
}

export interface DragItemSnapshot {
  widgetId: string;
  origX: number;
  origY: number;
  w: number;
  h: number;
  zIndex: number;
}

export type CanvasShortcutAction =
  | { type: 'mode'; mode: CanvasInteractionMode }
  | { type: 'space-pan' }
  | { type: 'clear-selection' };

export interface ShortcutEventLike {
  key: string;
  code?: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  repeat?: boolean;
}

export interface EditableTargetLike {
  tagName?: string;
  isContentEditable?: boolean;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => unknown;
}

export type ShortcutTargetLike = EventTarget | EditableTargetLike | null;

/**
 * Returns true once pointer travel strictly exceeds the drag threshold (default 3px),
 * preventing small click jitter from entering drag/pan/marquee states.
 */
export function exceedsDragThreshold(
  dx: number,
  dy: number,
  thresholdPx = DRAG_THRESHOLD_PX,
): boolean {
  return dx * dx + dy * dy > thresholdPx * thresholdPx;
}

export function normalizeRect(x1: number, y1: number, x2: number, y2: number): Rect {
  return {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    w: Math.abs(x2 - x1),
    h: Math.abs(y2 - y1),
  };
}

export function clientPointToCanvas(
  clientX: number,
  clientY: number,
  viewport: ViewportState,
  originX = 0,
  originY = 0,
): Point {
  const safeScale = viewport.scale > 0 ? viewport.scale : 1;
  return {
    x: (clientX - originX - viewport.offsetX) / safeScale,
    y: (clientY - originY - viewport.offsetY) / safeScale,
  };
}

export function clientRectToCanvasRect(
  clientRect: Rect,
  viewport: ViewportState,
  originX = 0,
  originY = 0,
): Rect {
  const safeScale = viewport.scale > 0 ? viewport.scale : 1;
  return {
    x: (clientRect.x - originX - viewport.offsetX) / safeScale,
    y: (clientRect.y - originY - viewport.offsetY) / safeScale,
    w: clientRect.w / safeScale,
    h: clientRect.h / safeScale,
  };
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  if ((a.w <= 0 && a.h <= 0) || (b.w <= 0 && b.h <= 0)) {
    return false;
  }
  return a.x <= b.x + b.w && a.x + a.w >= b.x && a.y <= b.y + b.h && a.y + a.h >= b.y;
}

export function findIntersectingWidgetIds(
  marqueeCanvasRect: Rect,
  cards: readonly WidgetBounds[],
): string[] {
  const hits: string[] = [];
  for (const card of cards) {
    if (rectsIntersect(marqueeCanvasRect, card.rect)) {
      hits.push(card.id);
    }
  }
  return hits;
}

export function toggleWidgetSelection(
  selectedIds: ReadonlySet<string>,
  widgetId: string,
): Set<string> {
  const next = new Set(selectedIds);
  if (next.has(widgetId)) {
    next.delete(widgetId);
  } else {
    next.add(widgetId);
  }
  return next;
}

export function mergeMarqueeSelection(
  baseSelectedIds: ReadonlySet<string>,
  hitIds: readonly string[],
  additive: boolean,
): Set<string> {
  const next = additive ? new Set(baseSelectedIds) : new Set<string>();
  for (const id of hitIds) {
    next.add(id);
  }
  return next;
}

/**
 * Computes final 20px-grid-aligned layouts for every card in a single or multi-card drag group.
 */
export function computeGroupDragLayouts(
  items: readonly DragItemSnapshot[],
  deltaX: number,
  deltaY: number,
  canvasId: string,
  grid = GRID_SIZE,
): CanvasLayoutItem[] {
  return items.map((item) => ({
    canvasId,
    widgetId: item.widgetId,
    x: snapToGrid(item.origX + deltaX, grid),
    y: snapToGrid(item.origY + deltaY, grid),
    w: item.w,
    h: item.h,
    visible: true,
    zIndex: item.zIndex,
  }));
}

export function isEditableEventTarget(target: ShortcutTargetLike): boolean {
  if (!target || typeof target !== 'object') {
    return false;
  }
  const el = target as EditableTargetLike;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  if (el.isContentEditable === true) {
    return true;
  }
  if (typeof el.getAttribute === 'function') {
    const editableAttr = el.getAttribute('contenteditable');
    if (editableAttr === '' || editableAttr === 'true' || editableAttr === 'plaintext-only') {
      return true;
    }
  }
  if (typeof el.closest === 'function') {
    if (el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]')) {
      return true;
    }
  }
  return false;
}

export function isBlockedUiOverlayTarget(target: ShortcutTargetLike): boolean {
  if (!target || typeof target !== 'object') {
    return false;
  }
  const el = target as EditableTargetLike;
  if (typeof el.closest === 'function') {
    return Boolean(el.closest('.modal-backdrop, .acp-drawer, [role="dialog"], [role="menu"]'));
  }
  return false;
}

export function resolveCanvasShortcut(
  event: ShortcutEventLike,
  target: ShortcutTargetLike,
): CanvasShortcutAction | null {
  if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) {
    return null;
  }
  if (isEditableEventTarget(target) || isBlockedUiOverlayTarget(target)) {
    return null;
  }

  const keyLower = event.key.toLowerCase();
  if (event.code === 'Space' || event.key === ' ') {
    return { type: 'space-pan' };
  }
  if (!event.repeat && !event.shiftKey) {
    if (event.code === 'KeyV' || keyLower === 'v') {
      return { type: 'mode', mode: 'select' };
    }
    if (event.code === 'KeyH' || keyLower === 'h') {
      return { type: 'mode', mode: 'pan' };
    }
  }
  if (event.key === 'Escape' || event.code === 'Escape') {
    return { type: 'clear-selection' };
  }
  return null;
}
