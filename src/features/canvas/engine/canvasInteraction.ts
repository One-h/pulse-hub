import type { CanvasLayoutItem } from '@contracts';
import { GRID_SIZE, snapToGrid, type ViewportState } from './Viewport';
export {
  WIDGET_ACTION_BAR_HEIGHT,
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
} from './cardGeometry';

export type CanvasInteractionMode = 'default' | 'marquee' | 'space-pan';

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
  pinned?: boolean;
}

export type CanvasShortcutAction =
  | { type: 'space-pan' }
  | { type: 'exit-marquee-and-clear' }
  | { type: 'index'; index: number }
  | { type: 'step'; delta: -1 | 1 };

export type EmptySpaceGestureKind = 'pan' | 'marquee';

export interface EmptySpaceGestureDecision {
  kind: EmptySpaceGestureKind;
  clearSelectionOnClick: boolean;
  additiveMarquee: boolean;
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

export interface FocusableEditableElementLike extends EditableTargetLike {
  blur?: () => void;
  contains?: (other: unknown) => boolean;
}

export type ShortcutTargetLike = EventTarget | EditableTargetLike | null;

export const OPEN_POPUP_OR_MODAL_SELECTOR =
  '.modal-backdrop, .layout-menu-popover, .add-card-popover, .ui-info-tip-popover, .hitl-tray, .notif-center-drawer, [role="menu"], [role="listbox"], [role="dialog"]';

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
    ...(item.pinned !== undefined ? { pinned: Boolean(item.pinned) } : {}),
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
    return Boolean(
      el.closest(
        '.modal-backdrop, .acp-drawer, .hitl-tray, .notif-center-drawer, [role="dialog"], [role="menu"]',
      ),
    );
  }
  return false;
}

/**
 * Blurs `document.activeElement` when it is an editable form control
 * (`INPUT` / `TEXTAREA` / `SELECT` / `contenteditable`) that does NOT contain
 * the incoming pointer event's `target`.
 */
export function blurStaleEditableFocus(
  target: EventTarget | null,
  activeElement?: unknown,
): boolean {
  const activeEl =
    activeElement !== undefined
      ? activeElement
      : typeof document !== 'undefined'
        ? document.activeElement
        : null;
  if (!activeEl || !isEditableEventTarget(activeEl as ShortcutTargetLike)) {
    return false;
  }
  if (target && target === activeEl) {
    return false;
  }
  const focusable = activeEl as FocusableEditableElementLike;
  if (target && typeof focusable.contains === 'function') {
    const canSafelyCheckContains =
      typeof Node === 'undefined' || !(activeEl instanceof Node) || target instanceof Node;
    if (canSafelyCheckContains && focusable.contains(target)) {
      return false;
    }
  }
  if (typeof focusable.blur === 'function') {
    focusable.blur();
    return true;
  }
  return false;
}

/**
 * Returns true when `target` is a `<textarea>` or `<select>` hosted inside a canvas
 * ACP session card (and outside modals, drawers, trays, dialogs, or popup menus).
 */
export function isCanvasAcpEditableControl(target: ShortcutTargetLike): boolean {
  if (!target || typeof target !== 'object') {
    return false;
  }
  const el = target as EditableTargetLike;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag !== 'TEXTAREA' && tag !== 'SELECT') {
    return false;
  }
  if (isBlockedUiOverlayTarget(target)) {
    return false;
  }
  return typeof el.closest === 'function' && Boolean(el.closest('.acp-session-card'));
}

export function hasOpenPopupOrModal(
  doc: Pick<Document, 'querySelector'> | null = typeof document !== 'undefined' ? document : null,
): boolean {
  if (!doc) {
    return false;
  }
  return doc.querySelector(OPEN_POPUP_OR_MODAL_SELECTOR) !== null;
}

/**
 * Returns true when pressing `Escape` should gracefully blur a focused `<textarea>` or `<select>`
 * inside a canvas ACP session card (outside IME composition and with no modal/popup menu open).
 */
export function shouldBlurCanvasAcpControlOnEscape(
  event: ShortcutEventLike & { keyCode?: number; defaultPrevented?: boolean },
  activeElement: ShortcutTargetLike,
  hasOpenOverlay = false,
): boolean {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.shiftKey
  ) {
    return false;
  }
  if (event.key !== 'Escape' && event.code !== 'Escape') {
    return false;
  }
  if (hasOpenOverlay) {
    return false;
  }
  return isCanvasAcpEditableControl(activeElement);
}

export function deriveEffectiveInteractionMode(
  marqueeMode: boolean,
  spaceHeld: boolean,
): CanvasInteractionMode {
  if (spaceHeld) return 'space-pan';
  if (marqueeMode) return 'marquee';
  return 'default';
}

export function resolveEmptySpacePointerGesture(params: {
  button: number;
  shiftKey: boolean;
  spaceHeld: boolean;
  marqueeMode: boolean;
}): EmptySpaceGestureDecision | null {
  if (params.button === 1) {
    return {
      kind: 'pan',
      clearSelectionOnClick: false,
      additiveMarquee: false,
    };
  }
  if (params.button !== 0) {
    return null;
  }
  if (params.spaceHeld) {
    return {
      kind: 'pan',
      clearSelectionOnClick: false,
      additiveMarquee: false,
    };
  }
  if (params.shiftKey || params.marqueeMode) {
    return {
      kind: 'marquee',
      clearSelectionOnClick: false,
      additiveMarquee: params.shiftKey,
    };
  }
  return {
    kind: 'pan',
    clearSelectionOnClick: true,
    additiveMarquee: false,
  };
}

export function shouldInterceptCardPointerForPan(params: {
  button: number;
  spaceHeld: boolean;
}): boolean {
  return params.button === 1 || (params.spaceHeld && params.button === 0);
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

  if (event.code === 'Space' || event.key === ' ') {
    return { type: 'space-pan' };
  }
  if (event.key === 'Escape' || event.code === 'Escape') {
    return { type: 'exit-marquee-and-clear' };
  }
  return null;
}
