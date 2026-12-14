import { canvasShortcuts } from '@features/canvas';
import type {
  EditableTargetLike,
  ShortcutKeyLike,
  ShortcutTargetLike,
} from '@shared/lib/domFocus';

export function isNewAcpSessionShortcut(e: ShortcutKeyLike): boolean {
  return canvasShortcuts.isCmdOrCtrlNShortcut(e);
}

export function getNewAcpSessionShortcutHint(isMac: boolean): string {
  return canvasShortcuts.getCmdOrCtrlNShortcutHint(isMac);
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
  if (canvasShortcuts.isBlockedUiOverlayTarget(target)) {
    return false;
  }
  return typeof el.closest === 'function' && Boolean(el.closest('.acp-session-card'));
}

export function shouldBlurCanvasAcpControlOnEscape(
  event: {
    key: string;
    code?: string;
    metaKey?: boolean;
    ctrlKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
    isComposing?: boolean;
    keyCode?: number;
    defaultPrevented?: boolean;
  },
  activeElement: ShortcutTargetLike,
  hasOpenOverlay = false,
): boolean {
  if (!isCanvasAcpEditableControl(activeElement)) {
    return false;
  }
  return canvasShortcuts.shouldBlurCanvasCardControlOnEscape(event, activeElement, hasOpenOverlay);
}
