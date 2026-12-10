import type { CanvasInfo } from '../generated/protocol';
import { isCanvasAcpEditableControl, type ShortcutTargetLike } from './canvasInteraction';

export type CanvasShortcutAction =
  | { type: 'index'; index: number }
  | { type: 'step'; delta: -1 | 1 };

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

export interface CanvasSwitchShortcutContext {
  target: unknown;
  activeElement: unknown;
  hasBlockingConfirmModal?: boolean;
  hasModalOpen?: boolean;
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
  if (e.isComposing || e.keyCode === 229 || e.altKey || e.shiftKey) {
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
  if (e.isComposing || e.keyCode === 229) {
    return false;
  }
  if (!e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) {
    return false;
  }
  return e.code === 'Digit1' || e.key === '!' || e.key === '1';
}

export type ViewportZoomShortcutAction = 'in' | 'out' | 'reset';

/**
 * Parses `Cmd/Ctrl + -`, `Cmd/Ctrl + =/+`, and `Cmd/Ctrl + 0` canvas zoom shortcuts.
 */
export function parseViewportZoomShortcut(e: ShortcutKeyLike): ViewportZoomShortcutAction | null {
  if (e.isComposing || e.keyCode === 229 || e.altKey) {
    return null;
  }
  if (!(e.metaKey || e.ctrlKey)) {
    return null;
  }
  if (
    !e.shiftKey &&
    (e.key === '-' || e.key === '_' || e.code === 'Minus' || e.code === 'NumpadSubtract')
  ) {
    return 'out';
  }
  if (e.key === '=' || e.key === '+' || e.code === 'Equal' || e.code === 'NumpadAdd') {
    return 'in';
  }
  if (!e.shiftKey && (e.key === '0' || e.code === 'Digit0' || e.code === 'Numpad0')) {
    return 'reset';
  }
  return null;
}

/**
 * Parses Cmd/Ctrl+1..9 and Cmd/Ctrl+[ or ] canvas-switching shortcuts.
 */
export function parseCanvasShortcut(e: ShortcutKeyLike): CanvasShortcutAction | null {
  if (e.isComposing || e.keyCode === 229) {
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
 * Determines whether a `Cmd/Ctrl+1..9` / `Cmd/Ctrl+[` / `Cmd/Ctrl+]` shortcut
 * should switch canvases.
 * - Always yields to top-level confirm modals, modal dialog forms, and IME composition.
 * - Allows switching while focus is on a canvas ACP card's `<textarea>` or `<select>`
 *   (which never conflicts with Cmd/Ctrl+digit or Cmd/Ctrl+bracket text input).
 * - Continues yielding to non-ACP editable inputs (e.g. canvas inline rename, drawer/popover forms).
 */
export function shouldTriggerCanvasSwitchShortcut(
  e: ShortcutKeyLike,
  ctx: CanvasSwitchShortcutContext,
): boolean {
  if (!parseCanvasShortcut(e)) {
    return false;
  }
  if (ctx.hasBlockingConfirmModal) {
    return false;
  }
  const targetEditable = isEditableTarget(ctx.target);
  const activeEditable = isEditableTarget(ctx.activeElement);
  if (!targetEditable && !activeEditable) {
    return true;
  }
  if (ctx.hasModalOpen) {
    return false;
  }
  const focusCandidate = activeEditable ? ctx.activeElement : ctx.target;
  return isCanvasAcpEditableControl(focusCandidate as ShortcutTargetLike);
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
