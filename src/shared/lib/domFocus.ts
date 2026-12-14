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

export interface ShortcutKeyLike {
  key: string;
  code?: string;
  keyCode?: number;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
}

const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);
const EDITABLE_ANCESTOR_SELECTOR =
  'input, textarea, select, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]';

/**
 * Returns true when keyboard focus is inside an interactive text/form control
 * where global shortcuts must not hijack input.
 */
export function isEditableTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') {
    return false;
  }
  const el = target as EditableTargetLike;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (EDITABLE_TAGS.has(tag)) {
    return true;
  }
  if (el.isContentEditable === true) {
    return true;
  }
  if (typeof el.getAttribute === 'function') {
    const editableAttr = el.getAttribute('contenteditable');
    if (editableAttr !== null && editableAttr !== undefined) {
      const normalized = editableAttr.trim().toLowerCase();
      if (normalized === '' || normalized === 'true' || normalized === 'plaintext-only') {
        return true;
      }
    }
  }
  if (typeof el.closest === 'function' && el.closest(EDITABLE_ANCESTOR_SELECTOR)) {
    return true;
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
  if (!activeEl || !isEditableTarget(activeEl)) {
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
