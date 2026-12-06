import { useEffect, useState } from 'react';
import type { ToastState } from '../hooks/useToast';
import { UI_COPY } from '../theme/uiCopy';
import '../styles/toast.css';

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
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setCopied(false);
  }, [toast?.id]);

  if (!toast) {
    return null;
  }

  const isStructured = toast.tone === 'error' && Boolean(toast.suggestion || toast.technicalDetails);
  if (!isStructured) {
    return (
      <div className={`hud-toast hud-toast-${toast.tone}`} role="status">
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
      data-testid="hud-error-toast"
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
          aria-label={UI_COPY.errorToast.closeLabel}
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
              {detailsExpanded ? UI_COPY.errorToast.hideDetails : UI_COPY.errorToast.showDetails}
            </button>
            <button
              type="button"
              className="hud-toast-action-btn"
              onClick={() => void handleCopy()}
            >
              {copied ? UI_COPY.errorToast.copiedDetails : UI_COPY.errorToast.copyDetails}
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
