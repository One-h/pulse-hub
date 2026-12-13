import { useEffect, useRef, type RefObject } from 'react';

export const DEFAULT_OUTSIDE_DISMISS_IGNORE_SELECTORS = [
  '.modal-backdrop',
  '.hud-toast',
] as const;

export interface ClosestCapableElement {
  closest(selector: string): unknown;
}

export interface ContainsCapableContainer {
  contains(node: unknown): boolean;
}

export interface EscapeKeyEventLike {
  key: string;
  isComposing?: boolean;
}

export function resolveTargetElement(target: EventTarget | null): ClosestCapableElement | null {
  if (!target || typeof target !== 'object') {
    return null;
  }
  const candidate = target as {
    closest?: unknown;
    parentElement?: { closest?: unknown } | null;
  };
  if (typeof candidate.closest === 'function') {
    return candidate as ClosestCapableElement;
  }
  if (candidate.parentElement && typeof candidate.parentElement.closest === 'function') {
    return candidate.parentElement as ClosestCapableElement;
  }
  return null;
}

export function shouldDismissOnOutsideTarget(
  target: EventTarget | null,
  panelEl: ContainsCapableContainer | null,
  ignoreSelectors: readonly string[] = [],
): boolean {
  if (!panelEl || !target) {
    return false;
  }
  if (panelEl.contains(target)) {
    return false;
  }

  const targetElement = resolveTargetElement(target);
  if (targetElement) {
    for (const selector of DEFAULT_OUTSIDE_DISMISS_IGNORE_SELECTORS) {
      if (targetElement.closest(selector)) {
        return false;
      }
    }
    for (const selector of ignoreSelectors) {
      if (selector && targetElement.closest(selector)) {
        return false;
      }
    }
  }

  return true;
}

export function shouldDismissOnEscapeKey(
  event: EscapeKeyEventLike,
  hasModalBackdrop: boolean,
): boolean {
  if (event.isComposing || event.key !== 'Escape') {
    return false;
  }
  return !hasModalBackdrop;
}

export interface UseOutsideDismissOptions {
  open: boolean;
  panelRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  /** Additional CSS selectors whose matching elements (or descendants) are exempt from outside dismiss. */
  ignoreSelectors?: readonly string[];
  /** Whether pressing Escape closes the panel when no `.modal-backdrop` is open. Defaults to false. */
  closeOnEscape?: boolean;
}

/**
 * Dismiss a floating panel when the user interacts outside of it (via capture-phase `pointerdown`
 * so clicks inside cards/controls that call `stopPropagation()` still dismiss reliably), and
 * optionally when pressing `Escape` while no higher-priority modal backdrop is mounted.
 */
export function useOutsideDismiss({
  open,
  panelRef,
  onClose,
  ignoreSelectors,
  closeOnEscape = false,
}: UseOutsideDismissOptions): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const ignoreSelectorsRef = useRef<readonly string[]>(ignoreSelectors ?? []);
  ignoreSelectorsRef.current = ignoreSelectors ?? [];

  useEffect(() => {
    if (!open || typeof document === 'undefined') {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      if (
        shouldDismissOnOutsideTarget(event.target, panelRef.current, ignoreSelectorsRef.current)
      ) {
        onCloseRef.current();
      }
    };

    document.addEventListener('pointerdown', handlePointerDown, { capture: true });
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, { capture: true });
    };
  }, [open, panelRef]);

  useEffect(() => {
    if (!open || !closeOnEscape || typeof window === 'undefined') {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      const hasModalBackdrop = Boolean(
        typeof document !== 'undefined' && document.querySelector('.modal-backdrop'),
      );
      if (!shouldDismissOnEscapeKey(event, hasModalBackdrop)) {
        return;
      }
      event.stopPropagation();
      onCloseRef.current();
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, closeOnEscape]);
}
