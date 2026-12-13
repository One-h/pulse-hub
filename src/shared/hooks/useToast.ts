import { useCallback, useEffect, useRef, useState } from 'react';
import { normalizeErrorToastInput } from '../lib/errorFeedback';

export type ToastTone = 'info' | 'success' | 'error';

export const DEFAULT_TOAST_DURATION_MS = 3600;
export const DEFAULT_ACTION_TOAST_DURATION_MS = 6400;
export const DEFAULT_ERROR_TOAST_DURATION_MS = 5600;

export interface ToastAction {
  label: string;
  onClick: () => void | Promise<void>;
  ariaLabel?: string;
  testId?: string;
}

export interface ToastOptions {
  suggestion?: string;
  details?: unknown;
  action?: ToastAction;
  /** Optional auto-dismiss duration override in ms. */
  durationMs?: number;
  /** Optional replacement group key so rapid bursts update in-place without stacking. */
  replaceKey?: string;
  /** Optional data-testid for the toast container. */
  testId?: string;
}

export type ShowToastFn = (message: string, tone?: ToastTone, options?: ToastOptions) => void;

export interface ToastState {
  id: number;
  message: string;
  tone: ToastTone;
  suggestion?: string;
  technicalDetails?: string;
  action?: ToastAction;
  durationMs?: number;
  replaceKey?: string;
  testId?: string;
}

export function resolveToastDurationMs(toast: Pick<ToastState, 'tone' | 'action' | 'durationMs'>): number {
  if (typeof toast.durationMs === 'number' && Number.isFinite(toast.durationMs) && toast.durationMs > 0) {
    return toast.durationMs;
  }
  if (toast.tone === 'error') {
    return DEFAULT_ERROR_TOAST_DURATION_MS;
  }
  if (toast.action) {
    return DEFAULT_ACTION_TOAST_DURATION_MS;
  }
  return DEFAULT_TOAST_DURATION_MS;
}

export function useToast() {
  const [toast, setToast] = useState<ToastState | null>(null);
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const timerRef = useRef<number | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const dismissToast = useCallback(() => {
    clearTimer();
    setDetailsExpanded(false);
    setToast(null);
  }, [clearTimer]);

  const showToast = useCallback<ShowToastFn>(
    (message, tone = 'info', options) => {
      clearTimer();
      setDetailsExpanded(false);
      const id = Date.now() + Math.random();

      if (tone === 'error') {
        const feedback = normalizeErrorToastInput(message, options);
        setToast({
          id,
          message: feedback.summary,
          tone,
          suggestion: feedback.suggestion,
          technicalDetails: feedback.technicalDetails,
          action: options?.action,
          durationMs: options?.durationMs,
          replaceKey: options?.replaceKey,
          testId: options?.testId,
        });
        return;
      }

      setToast({
        id,
        message,
        tone,
        suggestion: options?.suggestion,
        action: options?.action,
        durationMs: options?.durationMs,
        replaceKey: options?.replaceKey,
        testId: options?.testId,
      });
    },
    [clearTimer],
  );

  useEffect(() => {
    clearTimer();
    if (!toast || detailsExpanded) {
      return;
    }
    const delayMs = resolveToastDurationMs(toast);
    timerRef.current = window.setTimeout(() => {
      setToast((cur) => (cur?.id === toast.id ? null : cur));
    }, delayMs);
    return clearTimer;
  }, [toast, detailsExpanded, clearTimer]);

  return {
    toast,
    detailsExpanded,
    setDetailsExpanded,
    showToast,
    dismissToast,
  };
}
