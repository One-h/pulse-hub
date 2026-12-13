export type AcpComposerMode = 'card' | 'focus' | 'drawer';

export const ACP_COMPOSER_MAX_HEIGHT_PX: Record<AcpComposerMode, number> = {
  card: 120,
  focus: 180,
  drawer: 180,
};

export interface ComposerKeyDownLike {
  key: string;
  shiftKey?: boolean;
  keyCode?: number;
  nativeEvent?: {
    isComposing?: boolean;
    keyCode?: number;
  };
}

/**
 * Determine whether a keydown event on the multiline ACP composer should submit the draft.
 * - Plain Enter (without Shift and outside IME composition) submits.
 * - Shift+Enter leaves native textarea newline insertion untouched.
 * - IME composition Enter (compositionstart active, nativeEvent.isComposing, or keyCode 229) never submits.
 */
export function shouldSubmitComposerKeyDown(
  event: ComposerKeyDownLike,
  isComposingActive = false,
): boolean {
  if (event.key !== 'Enter') {
    return false;
  }
  if (event.shiftKey) {
    return false;
  }
  const nativeIsComposing = Boolean(event.nativeEvent?.isComposing);
  const keyCode = event.keyCode ?? event.nativeEvent?.keyCode;
  if (
    isComposingActive ||
    nativeIsComposing ||
    keyCode === 229 ||
    event.nativeEvent?.keyCode === 229
  ) {
    return false;
  }
  return true;
}

export interface ComposerHeightInput {
  value: string;
  scrollHeight: number;
  borderTopPx?: number;
  borderBottomPx?: number;
  maxHeightPx: number;
}

/**
 * Compute target inline height for an auto-growing composer textarea.
 * Returns '' when empty so rows={1} restores clean single-line height.
 */
export function computeComposerTargetHeightPx(input: ComposerHeightInput): string {
  if (!input.value) {
    return '';
  }
  const rawHeight = Math.ceil(
    input.scrollHeight + (input.borderTopPx ?? 0) + (input.borderBottomPx ?? 0),
  );
  if (rawHeight <= 0) {
    return '';
  }
  const capped =
    Number.isFinite(input.maxHeightPx) && input.maxHeightPx > 0
      ? Math.min(rawHeight, input.maxHeightPx)
      : rawHeight;
  return `${capped}px`;
}

export interface ComposerWheelLike {
  ctrlKey?: boolean;
  metaKey?: boolean;
  scrollHeight: number;
  clientHeight: number;
}

/**
 * Stop wheel events from bubbling to the canvas when scrolling inside an overflowing
 * multiline composer, while preserving Ctrl/Cmd+wheel zoom gestures.
 */
export function shouldStopComposerWheelPropagation(event: ComposerWheelLike): boolean {
  if (event.ctrlKey || event.metaKey) {
    return false;
  }
  return event.scrollHeight > event.clientHeight + 1;
}
