import type { CanvasInfo } from '../generated/protocol';

export type CanvasShortcutAction =
  | { type: 'index'; index: number }
  | { type: 'step'; delta: -1 | 1 };

export interface ShortcutKeyLike {
  key: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
}

export interface EditableTargetLike {
  tagName?: string;
  isContentEditable?: boolean;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => unknown;
}

const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);
const EDITABLE_ANCESTOR_SELECTOR =
  'input, textarea, select, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]';

/**
 * Returns true when keyboard focus is inside an interactive text/form control
 * where global canvas-switching shortcuts must not hijack input.
 */
export function isEditableTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') {
    return false;
  }

  const el = target as EditableTargetLike;
  if (typeof el.tagName === 'string' && EDITABLE_TAGS.has(el.tagName.toUpperCase())) {
    return true;
  }

  if (el.isContentEditable === true) {
    return true;
  }

  const attr = el.getAttribute?.('contenteditable');
  if (attr !== null && attr !== undefined) {
    const normalized = attr.trim().toLowerCase();
    if (normalized === '' || normalized === 'true' || normalized === 'plaintext-only') {
      return true;
    }
  }

  if (typeof el.closest === 'function' && el.closest(EDITABLE_ANCESTOR_SELECTOR)) {
    return true;
  }

  return false;
}

/**
 * Returns true for `Cmd+N` / `Ctrl+N` when no Alt/Shift modifier or IME composition is active.
 */
export function isNewAcpSessionShortcut(e: ShortcutKeyLike): boolean {
  if (e.isComposing || e.altKey || e.shiftKey) {
    return false;
  }
  if (!e.metaKey && !e.ctrlKey) {
    return false;
  }
  return e.code === 'KeyN' || e.key.toLowerCase() === 'n';
}

/**
 * Returns the platform-appropriate shortcut label for opening the New ACP Session entry.
 */
export function getNewAcpSessionShortcutHint(isMac: boolean): string {
  return isMac ? '⌘N' : 'Ctrl+N';
}

/**
 * Returns true for `Shift+1` when no Ctrl/Cmd/Alt modifier or IME composition is active.
 */
export function isFitToViewShortcut(e: ShortcutKeyLike): boolean {
  if (e.isComposing) {
    return false;
  }
  if (!e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) {
    return false;
  }
  return e.code === 'Digit1' || e.key === '!' || e.key === '1';
}

/**
 * Parses Cmd/Ctrl+1..9 and Cmd/Ctrl+[ or ] canvas-switching shortcuts.
 */
export function parseCanvasShortcut(e: ShortcutKeyLike): CanvasShortcutAction | null {
  if (e.isComposing) {
    return null;
  }
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) {
    return null;
  }

  if (/^[1-9]$/.test(e.key)) {
    return { type: 'index', index: Number(e.key) - 1 };
  }

  if (e.code && /^Digit([1-9])$/.test(e.code)) {
    return { type: 'index', index: Number(e.code.slice(5)) - 1 };
  }

  if (e.key === '[' || e.code === 'BracketLeft') {
    return { type: 'step', delta: -1 };
  }

  if (e.key === ']' || e.code === 'BracketRight') {
    return { type: 'step', delta: 1 };
  }

  return null;
}

/**
 * Resolves the target canvas for a parsed shortcut action.
 * Out-of-range numeric shortcuts return null; step shortcuts wrap cyclically.
 */
export function resolveCanvasFromShortcut(
  canvases: readonly CanvasInfo[],
  activeCanvasId: string,
  action: CanvasShortcutAction,
): CanvasInfo | null {
  if (canvases.length === 0) {
    return null;
  }

  if (action.type === 'index') {
    if (action.index < 0 || action.index > 8 || action.index >= canvases.length) {
      return null;
    }
    return canvases[action.index] ?? null;
  }

  const currentIndex = canvases.findIndex((c) => c.id === activeCanvasId);
  if (currentIndex === -1) {
    return action.delta > 0 ? canvases[0] : canvases[canvases.length - 1];
  }

  const nextIndex = (currentIndex + action.delta + canvases.length) % canvases.length;
  return canvases[nextIndex] ?? null;
}
