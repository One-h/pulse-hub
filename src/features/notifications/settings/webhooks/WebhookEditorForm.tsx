import React, { useState } from 'react';
import type { WebhookPreset, WebhookTarget, WebhookTestSendResult } from '@contracts';
import { useI18n } from '@shared/i18n';
import { copyTextToClipboard } from '@shared/lib/clipboard';
import {
  WEBHOOK_PRESETS,
  WEBHOOK_PRESET_URL_PLACEHOLDERS,
  type WebhookEditorDraft,
} from '../../model/webhooks';

export interface WebhookEditorFormProps {
  draft: WebhookEditorDraft;
  editorError: string | null;
  testResult: WebhookTestSendResult | null;
  busy: boolean;
  testing: boolean;
  isDevMode: boolean;
  onUpdateDraft: (updater: (prev: WebhookEditorDraft) => WebhookEditorDraft) => void;
  onSubmit: (e: React.FormEvent) => Promise<void>;
  onTestDraft: () => Promise<void>;
  onClose: () => void;
}

export const WebhookEditorForm: React.FC<WebhookEditorFormProps> = ({
  draft,
  editorError,
  testResult,
  busy,
  testing,
  isDevMode,
  onUpdateDraft,
  onSubmit,
  onTestDraft,
  onClose,
}) => {
  const { t } = useI18n();
  const wt = t.webhooksTab;
  const [copiedErr, setCopiedErr] = useState(false);

  const handleCopyError = async (text: string) => {
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedErr(true);
      setTimeout(() => setCopiedErr(false), 1800);
    }
  };

  return (
    <form
      className="notif-editor-card webhook-editor-card"
      data-testid="webhook-editor-form"
      onSubmit={(e) => void onSubmit(e)}
    >
      <div className="setting-row-between">
        <strong>{draft.id ? wt.editHeader : wt.newHeader}</strong>
        <button type="button" className="ghost-btn" onClick={onClose}>
          {wt.collapseBtn}
        </button>
      </div>

      <div className="notif-form-grid">
        <label className="edge-control-field">
          <span className="edge-control-label">{wt.nameLabel}</span>
          <input
            data-testid="webhook-name-input"
            value={draft.name}
            placeholder={wt.namePlaceholder}
            aria-label={wt.nameLabel}
            onChange={(e) => onUpdateDraft((prev) => ({ ...prev, name: e.target.value }))}
          />
        </label>

        <label className="edge-control-field">
          <span className="edge-control-label">{wt.presetLabel}</span>
          <select
            data-testid="webhook-preset-select"
            aria-label={wt.presetLabel}
            value={draft.preset}
            onChange={(e) =>
              onUpdateDraft((prev) => ({
                ...prev,
                preset: e.target.value as WebhookPreset,
              }))
            }
          >
            {WEBHOOK_PRESETS.map((preset) => (
              <option key={preset} value={preset}>
                {isDevMode ? `${wt.presetOptions[preset]} (${preset})` : wt.presetOptions[preset]}
              </option>
            ))}
          </select>
        </label>
      </div>

      <label className="edge-control-field">
        <span className="edge-control-label">{wt.urlLabel}</span>
        <input
          data-testid="webhook-url-input"
          value={draft.url}
          placeholder={WEBHOOK_PRESET_URL_PLACEHOLDERS[draft.preset]}
          aria-label={wt.urlLabel}
          onChange={(e) => onUpdateDraft((prev) => ({ ...prev, url: e.target.value }))}
        />
        <span className="webhook-field-hint">{wt.urlHint}</span>
      </label>

      <details className="webhook-secret-details" data-testid="webhook-secret-help">
        <summary>{wt.secretHelpSummary}</summary>
        <p>{isDevMode ? wt.secretHelpBodyDev : wt.secretHelpBody}</p>
      </details>

      <details className="webhook-headers-details" open={draft.headers.length > 0}>
        <summary>{wt.headersSummary(draft.headers.length)}</summary>
        <div className="webhook-headers-list">
          {draft.headers.map((row, idx) => (
            <div key={idx} className="webhook-header-row">
              <input
                value={row.name}
                placeholder={wt.headerNamePlaceholder}
                aria-label={`${wt.headerNamePlaceholder} ${idx + 1}`}
                data-testid={`webhook-header-name-${idx}`}
                onChange={(e) =>
                  onUpdateDraft((prev) => ({
                    ...prev,
                    headers: prev.headers.map((item, i) =>
                      i === idx ? { ...item, name: e.target.value } : item,
                    ),
                  }))
                }
              />
              <input
                value={row.value}
                placeholder={wt.headerValuePlaceholder}
                aria-label={`${wt.headerValuePlaceholder} ${idx + 1}`}
                data-testid={`webhook-header-value-${idx}`}
                onChange={(e) =>
                  onUpdateDraft((prev) => ({
                    ...prev,
                    headers: prev.headers.map((item, i) =>
                      i === idx ? { ...item, value: e.target.value } : item,
                    ),
                  }))
                }
              />
              <button
                type="button"
                className="ghost-btn"
                aria-label={wt.removeHeaderAria}
                onClick={() =>
                  onUpdateDraft((prev) => ({
                    ...prev,
                    headers: prev.headers.filter((_, i) => i !== idx),
                  }))
                }
              >
                ✕
              </button>
            </div>
          ))}
          <div>
            <button
              type="button"
              className="ghost-btn"
              data-testid="webhook-add-header-btn"
              onClick={() =>
                onUpdateDraft((prev) => ({
                  ...prev,
                  headers: [...prev.headers, { name: '', value: '' }],
                }))
              }
            >
              {wt.addHeaderBtn}
            </button>
          </div>
        </div>
      </details>

      <label className="edge-mini-check">
        <input
          type="checkbox"
          data-testid="webhook-enabled-checkbox"
          checked={draft.enabled}
          onChange={(e) => onUpdateDraft((prev) => ({ ...prev, enabled: e.target.checked }))}
        />
        <span>{wt.enabledLabel}</span>
      </label>

      {editorError && (
        <div className="canvas-card-error" data-testid="webhook-editor-error">
          {editorError}
        </div>
      )}

      {testResult && (
        <div
          className={`webhook-feedback-banner ${testResult.delivered ? 'is-ok' : 'is-err'}`}
          data-testid="webhook-editor-test-result"
          data-delivery-ok={String(testResult.delivered)}
        >
          <strong>
            {testResult.delivered
              ? wt.testSuccessBanner(testResult.httpStatus ?? null)
              : wt.testFailedBanner(wt.statusLabels.failed)}
          </strong>
          {!testResult.delivered && testResult.errorMessage && (
            <details className="webhook-details-toggle">
              <summary>{wt.testDetailsLabel}</summary>
              <pre>{testResult.errorMessage}</pre>
              <div className="webhook-error-copy-row">
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() => void handleCopyError(testResult.errorMessage ?? '')}
                >
                  {copiedErr ? wt.copiedDetailsBtn : wt.copyDetailsBtn}
                </button>
              </div>
            </details>
          )}
        </div>
      )}

      <div className="modal-footer-actions">
        <button
          type="button"
          className="ghost-btn"
          data-testid="webhook-draft-test-btn"
          disabled={busy || testing}
          onClick={() => void onTestDraft()}
        >
          {testing ? wt.testingBtn : wt.testDraftBtn}
        </button>
        <div className="btn-row">
          <button type="button" className="ghost-btn" onClick={onClose}>
            {t.common.cancel}
          </button>
          <button
            type="submit"
            className="primary-btn"
            data-testid="webhook-save-btn"
            disabled={busy}
          >
            {busy ? t.common.saving : wt.saveBtn}
          </button>
        </div>
      </div>
    </form>
  );
};

export type { WebhookTarget };
