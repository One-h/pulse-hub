import React from 'react';
import type { ActionSpec, WidgetBundleDto } from '../generated/protocol';
import { resolveWidgetActionLabel, resolveWidgetName, useI18n } from '../i18n';

export interface PendingActionConfirm {
  bundle: WidgetBundleDto;
  action: ActionSpec;
  payload?: Record<string, unknown>;
}

interface ActionConfirmModalProps {
  pending: PendingActionConfirm | null;
  busy: boolean;
  onConfirm: (pending: PendingActionConfirm) => Promise<void> | void;
  onCancel: () => void;
}

export const ActionConfirmModal: React.FC<ActionConfirmModalProps> = ({
  pending,
  busy,
  onConfirm,
  onCancel,
}) => {
  const { resolvedLocale, t } = useI18n();
  if (!pending) return null;
  const ac = t.actionConfirm;
  const { bundle, action } = pending;
  const widgetTitle = resolveWidgetName(bundle.package.manifest, resolvedLocale);
  const actionLabel = resolveWidgetActionLabel(bundle.package.manifest, action, resolvedLocale);
  const isBusPublish = action.type === 'bus_publish';

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onCancel}>
      <div
        className="modal-card action-confirm-modal"
        role="alertdialog"
        aria-modal="true"
        aria-label={ac.dialogAria(actionLabel)}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="drawer-header">
          <div>
            <strong>{ac.title}</strong>
            <div className="modal-subtitle">{ac.subtitle(widgetTitle)}</div>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label={ac.cancelAria}
            disabled={busy}
            onClick={onCancel}
          >
            ✕
          </button>
        </div>

        <div className="action-confirm-detail">
          <div className="action-confirm-row">
            <span className="action-confirm-label">{ac.actionNameLabel}</span>
            <strong>{actionLabel}</strong>
          </div>
          <div className="action-confirm-row">
            <span className="action-confirm-label">
              {isBusPublish ? ac.busTypeLabel : ac.httpMethodLabel}
            </span>
            <code className="action-method-badge">
              {isBusPublish ? 'EVENT BUS' : (action.method ?? 'POST').toUpperCase()}
            </code>
          </div>
          <div className="action-confirm-url">
            <code>{isBusPublish ? `topic: ${action.topic ?? ''}` : action.url ?? ''}</code>
          </div>
        </div>

        <div className="modal-hint">
          {isBusPublish ? (
            <>
              {ac.busDescriptionPrefix}
              <code>{action.topic ?? ''}</code>
              {ac.busDescriptionSuffix}
            </>
          ) : (
            <>
              {ac.httpDescriptionPrefix}
              <code>permissions.network</code>
              {ac.httpDescriptionMiddle}
              <code>{'{{secret:...}}'}</code>
              {ac.httpDescriptionSuffix}
            </>
          )}
        </div>

        <div className="modal-footer-actions">
          <span />
          <div className="btn-row">
            <button type="button" className="ghost-btn" onClick={onCancel} disabled={busy}>
              {t.common.cancel}
            </button>
            <button
              type="button"
              className="primary-btn"
              disabled={busy}
              onClick={() => void onConfirm(pending)}
            >
              {busy ? t.common.executing : ac.confirmBtn}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
