import { useCallback, useEffect, useRef, useState } from 'react';
import { normalizeErrorToastInput } from '../theme/errorFeedback';
import type { ToastTone } from './useAgentSession';

export interface ToastOptions {
  suggestion?: string;
  details?: unknown;
}

export type ShowToastFn = (message: string, tone?: ToastTone, options?: ToastOptions) => void;

export interface ToastState {
  id: number;
  message: string;
  tone: ToastTone;
  suggestion?: string;
  technicalDetails?: string;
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
        });
        return;
      }

      setToast({
        id,
        message,
        tone,
        suggestion: options?.suggestion,
      });
    },
    [clearTimer],
  );

  useEffect(() => {
    clearTimer();
    if (!toast || detailsExpanded) {
      return;
    }
    const delayMs = toast.tone === 'error' ? 5600 : 3600;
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
