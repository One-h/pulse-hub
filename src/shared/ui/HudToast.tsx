import { useEffect, useState } from 'react';
import type {
  ShowToastFn,
  ToastAction,
  ToastOptions,
  ToastState,
  ToastTone,
} from '../hooks/useToast';
import { useI18n } from '../i18n';
import './toast.css';
import './toast-action.css';

export type { ShowToastFn, ToastAction, ToastOptions, ToastState, ToastTone };

interface HudToastProps {
  toast: ToastState | null;
  detailsExpanded: boolean;
  onToggleDetails: () => void;
  onDismiss: () => void;
}

export function HudToast({
  toast,
  detailsExpanded,
  onToggleDetails,
  onDismiss,
}: HudToastProps) {
  const { t } = useI18n();
  const et = t.errorToast;
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setCopied(false);
  }, [toast?.id]);

  if (!toast) {
    return null;
  }

  const isStructured = toast.tone === 'error' && Boolean(toast.suggestion || toast.technicalDetails);
  if (!isStructured) {
    if (toast.action) {
      const action = toast.action;
      return (
        <div
          className={`hud-toast hud-toast-${toast.tone} hud-toast-actionable`}
          role="status"
          data-testid={toast.testId ?? 'hud-action-toast'}
          data-toast-replace-key={toast.replaceKey}
        >
          <span className="hud-toast-message">{toast.message}</span>
          <button
            type="button"
            className="hud-toast-inline-action"
            data-testid={action.testId ?? 'hud-toast-action-btn'}
            aria-label={action.ariaLabel ?? action.label}
            onClick={() => {
              const callback = action.onClick;
              onDismiss();
              void callback();
            }}
          >
            {action.label}
          </button>
          <button
            type="button"
            className="hud-toast-inline-close"
            data-testid="hud-toast-dismiss-btn"
            onClick={onDismiss}
            aria-label={et.closeLabel}
          >
            ✕
          </button>
        </div>
      );
    }

    return (
      <div
        className={`hud-toast hud-toast-${toast.tone}`}
        role="status"
        data-testid={toast.testId}
      >
        {toast.message}
      </div>
    );
  }

  const handleCopy = async () => {
    if (!toast.technicalDetails || !navigator.clipboard?.writeText) {
      return;
    }
    try {
      await navigator.clipboard.writeText(toast.technicalDetails);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failures in restricted webviews
    }
  };

  return (
    <div
      className={`hud-toast hud-toast-${toast.tone} hud-toast-structured`}
      role="alert"
      data-testid={toast.testId ?? 'hud-error-toast'}
    >
      <div className="hud-toast-header">
        <div className="hud-toast-title-wrap">
          <div className="hud-toast-summary">{toast.message}</div>
          {toast.suggestion && <div className="hud-toast-suggestion">{toast.suggestion}</div>}
        </div>
        <button
          type="button"
          className="hud-toast-close"
          onClick={onDismiss}
          aria-label={et.closeLabel}
        >
          ✕
        </button>
      </div>

      {toast.technicalDetails && (
        <>
          <div className="hud-toast-actions">
            <button
              type="button"
              className="hud-toast-action-btn"
              onClick={onToggleDetails}
              aria-expanded={detailsExpanded}
            >
              {detailsExpanded ? et.hideDetails : et.showDetails}
            </button>
            <button
              type="button"
              className="hud-toast-action-btn"
              onClick={() => void handleCopy()}
            >
              {copied ? et.copiedDetails : et.copyDetails}
            </button>
          </div>
          {detailsExpanded && (
            <pre className="hud-toast-details" data-testid="hud-toast-technical-details">
              {toast.technicalDetails}
            </pre>
          )}
        </>
      )}
    </div>
  );
}
