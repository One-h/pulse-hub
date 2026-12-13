import React from 'react';
import { resolveActionKind } from '../ai-actions/aiActionRuntime';
import type { ActionSpec } from '@contracts';
import type { WidgetBundleDto } from '../../../canvas-runtime/canvasSync';
import { resolveWidgetActionLabel, resolveWidgetName, useI18n } from '@shared/i18n';
import { useDeveloperMode } from '@shared/lib/developerMode';
import { CollapsibleDetails } from '@shared/ui/InfoTip';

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
  const isDevMode = useDeveloperMode();
  if (!pending) return null;
  const ac = t.actionConfirm;
  const { bundle, action } = pending;
  const widgetTitle = resolveWidgetName(bundle.package.manifest, resolvedLocale);
  const actionLabel = resolveWidgetActionLabel(bundle.package.manifest, action, resolvedLocale);
  const kind = resolveActionKind(action);
  const isBusPublish = kind === 'bus_publish';
  const isAiPrompt = kind === 'ai_prompt';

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
            <span className="action-confirm-label">{ac.actionMethodLabel}</span>
            <code className="action-method-badge">
              {isDevMode
                ? isBusPublish
                  ? 'EVENT BUS'
                  : isAiPrompt
                    ? 'AI PROMPT (ACP)'
                    : (action.method ?? 'POST').toUpperCase()
                : isBusPublish
                  ? ac.busModeBadge
                  : isAiPrompt
                    ? t.aiActions.confirmAiMethodBadge
                    : ac.httpModeBadge}
            </code>
          </div>
          {isDevMode && (
            <div className="action-confirm-url">
              <code>
                {isBusPublish
                  ? `topic: ${action.topic ?? ''}`
                  : isAiPrompt
                    ? `cwd: ${action.cwd ?? t.aiActions.confirmAiCwdFallback}`
                    : action.url ?? ''}
              </code>
            </div>
          )}
        </div>

        <div className="modal-hint">
          {isBusPublish
            ? ac.busSimpleHint
            : isAiPrompt
              ? t.aiActions.confirmAiSimpleHint
              : ac.httpSimpleHint}
        </div>

        <CollapsibleDetails summary={t.common.detailsSummary} defaultOpen={isDevMode}>
          {isBusPublish ? (
            <>
              {ac.busDevDetailsPrefix}
              <code>{action.topic ?? ''}</code>
              {ac.busDevDetailsSuffix}
            </>
          ) : isAiPrompt ? (
            <>
              {t.aiActions.confirmAiDevPrefix}
              <code>{action.cwd ?? t.aiActions.confirmDefaultCwdFallback}</code>
              {t.aiActions.confirmAiDevSuffix}
            </>
          ) : (
            <>
              {ac.httpDevMethodPrefix}
              <code>{(action.method ?? 'POST').toUpperCase()}</code>
              {ac.httpDevTargetMiddle}
              <code>{action.url ?? ''}</code>
              {ac.httpDevTargetSuffix}
            </>
          )}
        </CollapsibleDetails>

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
