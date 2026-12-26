import React, { useEffect, useMemo, useState } from 'react';
import './webhooks.css';
import {
  AWAY_APPROVAL_TIMEOUT_TOPIC,
  AWAY_LONG_TASK_FINISHED_TOPIC,
  DEFAULT_AWAY_APPROVAL_TIMEOUT_RULE_ID,
  DEFAULT_AWAY_LONG_TASK_RULE_ID,
  type NotificationRule,
  type NotificationSettings,
  type WebhookDeliveryEntry,
  type WebhookTarget,
  type WebhookTestSendResult,
} from '@contracts';
import { useI18n } from '@shared/i18n';
import { InfoTip } from '@shared/ui/InfoTip';
import {
  buildDefaultAwayApprovalTimeoutRule,
  buildDefaultAwayLongTaskRule,
  clampAwayThresholdSec,
  createWebhookDraft,
  draftToWebhookTarget,
  formatWebhookDuration,
  type WebhookEditorDraft,
} from '../../model/webhooks';
import { WebhookEditorForm } from './WebhookEditorForm';

export interface WebhooksSectionProps {
  targets: readonly WebhookTarget[];
  deliveries: readonly WebhookDeliveryEntry[];
  rules: readonly NotificationRule[];
  settings: NotificationSettings;
  isDevMode: boolean;
  onSaveTarget: (target: WebhookTarget) => Promise<WebhookTarget | null>;
  onToggleTarget: (id: string, enabled: boolean) => Promise<void>;
  onDeleteTarget: (id: string) => Promise<void>;
  onTestSendTarget: (target: {
    id?: string;
    target?: WebhookTarget;
  }) => Promise<WebhookTestSendResult | null>;
  onClearDeliveries: () => Promise<void>;
  onSaveRule: (rule: NotificationRule) => Promise<NotificationRule | null>;
  onToggleRule: (id: string, enabled: boolean) => Promise<void>;
  onUpdateSettings: (next: NotificationSettings) => Promise<void>;
  onRefreshData: () => Promise<void>;
  onNotify: (msg: string) => void;
}

export const WebhooksSection: React.FC<WebhooksSectionProps> = ({
  targets,
  deliveries,
  rules,
  settings,
  isDevMode,
  onSaveTarget,
  onToggleTarget,
  onDeleteTarget,
  onTestSendTarget,
  onClearDeliveries,
  onSaveRule,
  onToggleRule,
  onUpdateSettings,
  onRefreshData,
  onNotify,
}) => {
  const { resolvedLocale, t } = useI18n();
  const wt = t.webhooksTab;
  const [editorDraft, setEditorDraft] = useState<WebhookEditorDraft | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [editorTestResult, setEditorTestResult] = useState<WebhookTestSendResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testingDraft, setTestingDraft] = useState(false);
  const [rowTestResults, setRowTestResults] = useState<Record<string, WebhookTestSendResult>>({});
  const [longTaskDraftSec, setLongTaskDraftSec] = useState<string>(
    String(settings.awayLongTaskThresholdSec ?? 60),
  );
  const [approvalDraftSec, setApprovalDraftSec] = useState<string>(
    String(settings.awayApprovalTimeoutThresholdSec ?? 180),
  );

  useEffect(() => {
    setLongTaskDraftSec(String(settings.awayLongTaskThresholdSec ?? 60));
  }, [settings.awayLongTaskThresholdSec]);

  useEffect(() => {
    setApprovalDraftSec(String(settings.awayApprovalTimeoutThresholdSec ?? 180));
  }, [settings.awayApprovalTimeoutThresholdSec]);

  const enabledTargetIds = useMemo(
    () =>
      targets
        .filter((item): item is WebhookTarget & { id: string } => Boolean(item.enabled && item.id))
        .map((item) => item.id),
    [targets],
  );

  const longTaskRule = useMemo(
    () =>
      rules.find(
        (r) =>
          r.id === DEFAULT_AWAY_LONG_TASK_RULE_ID || r.topic === AWAY_LONG_TASK_FINISHED_TOPIC,
      ) ?? null,
    [rules],
  );

  const approvalRule = useMemo(
    () =>
      rules.find(
        (r) =>
          r.id === DEFAULT_AWAY_APPROVAL_TIMEOUT_RULE_ID || r.topic === AWAY_APPROVAL_TIMEOUT_TOPIC,
      ) ?? null,
    [rules],
  );

  const handleOpenNew = () => {
    setEditorError(null);
    setEditorTestResult(null);
    setEditorDraft(createWebhookDraft(null));
  };

  const handleEdit = (target: WebhookTarget) => {
    setEditorError(null);
    setEditorTestResult(null);
    setEditorDraft(createWebhookDraft(target));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editorDraft) return;
    const parsed = draftToWebhookTarget(editorDraft, resolvedLocale);
    if (!parsed.ok) {
      setEditorError(parsed.error);
      return;
    }
    setBusy(true);
    setEditorError(null);
    try {
      const saved = await onSaveTarget(parsed.target);
      if (saved) {
        setEditorDraft(null);
        setEditorTestResult(null);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleTestDraft = async () => {
    if (!editorDraft) return;
    const parsed = draftToWebhookTarget(editorDraft, resolvedLocale);
    if (!parsed.ok) {
      setEditorError(parsed.error);
      return;
    }
    setTestingDraft(true);
    setEditorError(null);
    try {
      const res = await onTestSendTarget({ target: parsed.target });
      if (res) {
        setEditorTestResult(res);
      }
    } finally {
      setTestingDraft(false);
    }
  };

  const handleTestRow = async (target: WebhookTarget) => {
    const targetId = target.id ?? '';
    if (!targetId) return;
    setTestingId(targetId);
    try {
      const res = await onTestSendTarget({ id: targetId });
      if (res) {
        setRowTestResults((prev) => ({ ...prev, [targetId]: res }));
      }
    } finally {
      setTestingId(null);
    }
  };

  const handleToggleDefaultRule = async (kind: 'long_task' | 'approval') => {
    const existing = kind === 'long_task' ? longTaskRule : approvalRule;
    if (existing) {
      await onToggleRule(existing.id ?? '', !existing.enabled);
      return;
    }
    if (enabledTargetIds.length === 0) {
      onNotify(wt.awayNoEnabledTargetHint);
      return;
    }
    const rule =
      kind === 'long_task'
        ? buildDefaultAwayLongTaskRule(enabledTargetIds, resolvedLocale)
        : buildDefaultAwayApprovalTimeoutRule(enabledTargetIds, resolvedLocale);
    await onSaveRule(rule);
  };

  const commitLongTaskThreshold = () => {
    const num = Number(longTaskDraftSec);
    const nextSec = clampAwayThresholdSec(num, 60);
    setLongTaskDraftSec(String(nextSec));
    if (nextSec !== (settings.awayLongTaskThresholdSec ?? 60)) {
      void onUpdateSettings({ ...settings, awayLongTaskThresholdSec: nextSec });
    }
  };

  const commitApprovalThreshold = () => {
    const num = Number(approvalDraftSec);
    const nextSec = clampAwayThresholdSec(num, 180);
    setApprovalDraftSec(String(nextSec));
    if (nextSec !== (settings.awayApprovalTimeoutThresholdSec ?? 180)) {
      void onUpdateSettings({ ...settings, awayApprovalTimeoutThresholdSec: nextSec });
    }
  };

  const formatTs = (ts?: number | null) => {
    if (!ts) return wt.neverDelivered;
    try {
      return new Date(ts).toLocaleString(resolvedLocale === 'zh-CN' ? 'zh-CN' : 'en-US', {
        hour12: false,
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
    } catch {
      return String(ts);
    }
  };

  return (
    <div className="settings-stack" data-testid="webhooks-section">
      <div className="settings-section-box" data-testid="webhooks-targets-box">
        <div className="setting-row-between">
          <div className="webhook-section-head">
            <div
              className="token-inspector-title"
              style={{ display: 'flex', alignItems: 'center', gap: 6 }}
            >
              <span>{wt.header(targets.length)}</span>
              <InfoTip text={wt.infoTip} />
            </div>
            <div className="modal-subtitle">{isDevMode ? wt.subtitleDev : wt.subtitle}</div>
          </div>
          <div className="btn-row">
            <button type="button" className="ghost-btn" onClick={() => void onRefreshData()}>
              {wt.refreshBtn}
            </button>
            <button
              type="button"
              className="primary-btn"
              data-testid="webhook-new-btn"
              onClick={handleOpenNew}
            >
              {wt.newBtn}
            </button>
          </div>
        </div>

        {editorDraft && (
          <WebhookEditorForm
            draft={editorDraft}
            editorError={editorError}
            testResult={editorTestResult}
            busy={busy}
            testing={testingDraft}
            isDevMode={isDevMode}
            onUpdateDraft={(updater) =>
              setEditorDraft((prev) => (prev ? updater(prev) : prev))
            }
            onSubmit={handleSubmit}
            onTestDraft={handleTestDraft}
            onClose={() => {
              setEditorDraft(null);
              setEditorTestResult(null);
              setEditorError(null);
            }}
          />
        )}

        {targets.length === 0 ? (
          <div className="schema-empty" data-testid="webhooks-empty-state">
            {wt.emptyState}
          </div>
        ) : (
          <div className="notif-rule-list" data-testid="webhooks-target-list">
            {targets.map((target) => {
              const targetId = target.id ?? '';
              const rowResult = targetId ? rowTestResults[targetId] : undefined;
              const lastStatus = target.lastDeliveryStatus ?? null;
              const statusTone =
                lastStatus === 'delivered'
                  ? 'ok'
                  : lastStatus === 'failed'
                    ? 'err'
                    : 'warn';
              return (
                <div
                  key={targetId || target.name}
                  className={`notif-rule-card ${target.enabled ? 'enabled' : 'disabled'}`}
                  data-testid={`webhook-target-card-${targetId}`}
                  data-webhook-name={target.name}
                >
                  <div className="notif-rule-header">
                    <div className="notif-rule-title-row">
                      <input
                        type="checkbox"
                        className="setting-switch"
                        aria-label={wt.enableAria(target.name)}
                        data-testid={`webhook-toggle-${targetId}`}
                        checked={Boolean(target.enabled)}
                        onChange={(e) => void onToggleTarget(targetId, e.target.checked)}
                      />
                      <strong>{target.name}</strong>
                      <span className="gallery-meta-chip">
                        {wt.presetOptions[target.preset ?? 'generic_json']}
                      </span>
                      {lastStatus && (
                        <span
                          className={`hotkey-status-pill ${statusTone}`}
                          data-testid={`webhook-status-${targetId}`}
                        >
                          {wt.statusLabels[lastStatus]}
                          {target.lastDeliveryHttpStatus
                            ? ` · ${target.lastDeliveryHttpStatus}`
                            : ''}
                        </span>
                      )}
                    </div>
                    <div className="btn-row">
                      <button
                        type="button"
                        className="ghost-btn"
                        data-testid={`webhook-test-btn-${targetId}`}
                        disabled={testingId === targetId}
                        onClick={() => void handleTestRow(target)}
                      >
                        {testingId === targetId ? wt.testingBtn : wt.testSendBtn}
                      </button>
                      <button
                        type="button"
                        className="ghost-btn"
                        data-testid={`webhook-edit-btn-${targetId}`}
                        onClick={() => handleEdit(target)}
                      >
                        {t.common.edit}
                      </button>
                      <button
                        type="button"
                        className="danger-btn"
                        data-testid={`webhook-delete-btn-${targetId}`}
                        onClick={() => void onDeleteTarget(targetId)}
                      >
                        {t.common.delete}
                      </button>
                    </div>
                  </div>

                  <div className="webhook-target-meta">
                    <span>
                      {wt.lastDeliveryLabel}: {formatTs(target.lastDeliveryAt)}
                    </span>
                    {isDevMode && <code className="webhook-url-mono">{target.url}</code>}
                  </div>

                  {(rowResult || target.lastDeliveryError) && (
                    <div
                      className={`webhook-feedback-banner ${
                        rowResult
                          ? rowResult.delivered
                            ? 'is-ok'
                            : 'is-err'
                          : 'is-err'
                      }`}
                      data-testid={`webhook-row-feedback-${targetId}`}
                    >
                      {rowResult ? (
                        <strong>
                          {rowResult.delivered
                            ? wt.testSuccessBanner(rowResult.httpStatus ?? null)
                            : wt.testFailedBanner(wt.statusLabels.failed)}
                        </strong>
                      ) : (
                        <strong>{wt.testFailedBanner(wt.statusLabels.failed)}</strong>
                      )}
                      {(rowResult?.errorMessage || target.lastDeliveryError) && (
                        <details className="webhook-details-toggle">
                          <summary>{wt.testDetailsLabel}</summary>
                          <pre>{rowResult?.errorMessage ?? target.lastDeliveryError}</pre>
                        </details>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div
        className="settings-section-box webhook-away-card"
        data-testid="webhooks-away-events-box"
      >
        <div className="webhook-section-head">
          <div className="token-inspector-title">
            {isDevMode ? wt.awaySectionTitleDev : wt.awaySectionTitle}
          </div>
          <div className="modal-subtitle">{wt.awaySectionDesc}</div>
        </div>

        <div className="webhook-away-row" data-testid="away-long-task-row">
          <div className="webhook-away-copy">
            <strong>{isDevMode ? wt.awayLongTaskTitleDev : wt.awayLongTaskTitle}</strong>
            <span className="modal-subtitle">{wt.awayLongTaskDesc}</span>
          </div>
          <div className="webhook-away-controls">
            <label className="edge-mini-check">
              <input
                type="checkbox"
                data-testid="away-long-task-switch"
                checked={settings.awayLongTaskEnabled ?? true}
                onChange={(e) =>
                  void onUpdateSettings({
                    ...settings,
                    awayLongTaskEnabled: e.target.checked,
                  })
                }
              />
              <span>{wt.awayLongTaskThresholdLabel}</span>
            </label>
            <input
              type="number"
              min={1}
              max={86400}
              className="webhook-threshold-input"
              data-testid="away-long-task-threshold-input"
              aria-label={wt.awayLongTaskThresholdLabel}
              value={longTaskDraftSec}
              onChange={(e) => setLongTaskDraftSec(e.target.value)}
              onBlur={commitLongTaskThreshold}
            />
            <span className="webhook-field-hint">{wt.awaySecondsUnit}</span>
            <button
              type="button"
              className={longTaskRule?.enabled ? 'ghost-btn' : 'primary-btn'}
              data-testid="away-long-task-rule-btn"
              onClick={() => void handleToggleDefaultRule('long_task')}
            >
              {longTaskRule?.enabled ? wt.awayRuleEnabledPill : wt.awayRuleEnableBtn}
            </button>
          </div>
        </div>

        <div className="webhook-away-row" data-testid="away-approval-timeout-row">
          <div className="webhook-away-copy">
            <strong>{isDevMode ? wt.awayApprovalTitleDev : wt.awayApprovalTitle}</strong>
            <span className="modal-subtitle">{wt.awayApprovalDesc}</span>
          </div>
          <div className="webhook-away-controls">
            <label className="edge-mini-check">
              <input
                type="checkbox"
                data-testid="away-approval-timeout-switch"
                checked={settings.awayApprovalTimeoutEnabled ?? true}
                onChange={(e) =>
                  void onUpdateSettings({
                    ...settings,
                    awayApprovalTimeoutEnabled: e.target.checked,
                  })
                }
              />
              <span>{wt.awayApprovalThresholdLabel}</span>
            </label>
            <input
              type="number"
              min={1}
              max={86400}
              className="webhook-threshold-input"
              data-testid="away-approval-timeout-threshold-input"
              aria-label={wt.awayApprovalThresholdLabel}
              value={approvalDraftSec}
              onChange={(e) => setApprovalDraftSec(e.target.value)}
              onBlur={commitApprovalThreshold}
            />
            <span className="webhook-field-hint">{wt.awaySecondsUnit}</span>
            <button
              type="button"
              className={approvalRule?.enabled ? 'ghost-btn' : 'primary-btn'}
              data-testid="away-approval-timeout-rule-btn"
              onClick={() => void handleToggleDefaultRule('approval')}
            >
              {approvalRule?.enabled ? wt.awayRuleEnabledPill : wt.awayRuleEnableBtn}
            </button>
          </div>
        </div>
      </div>

      <div className="settings-section-box" data-testid="webhooks-deliveries-box">
        <div className="setting-row-between">
          <div className="token-inspector-title">{wt.deliveriesHeader(deliveries.length)}</div>
          {deliveries.length > 0 && (
            <button
              type="button"
              className="ghost-btn"
              data-testid="webhook-clear-deliveries-btn"
              onClick={() => void onClearDeliveries()}
            >
              {wt.clearDeliveriesBtn}
            </button>
          )}
        </div>
        {deliveries.length === 0 ? (
          <div className="schema-empty">{wt.emptyDeliveries}</div>
        ) : (
          <div className="webhook-delivery-list" data-testid="webhook-delivery-list">
            {deliveries.slice(0, 20).map((entry) => {
              const tone =
                entry.status === 'delivered'
                  ? 'ok'
                  : entry.status === 'failed'
                    ? 'err'
                    : 'warn';
              return (
                <div
                  key={entry.id}
                  className="webhook-delivery-row"
                  data-testid={`webhook-delivery-${entry.id}`}
                >
                  <div className="webhook-delivery-head">
                    <div className="notif-rule-title-row">
                      <span className={`hotkey-status-pill ${tone}`}>
                        {wt.statusLabels[entry.status]}
                        {entry.httpStatus ? ` · ${entry.httpStatus}` : ''}
                      </span>
                      <strong>{entry.targetName}</strong>
                      {entry.isTest && <span className="gallery-meta-chip">{wt.testBadge}</span>}
                      {entry.attempts > 1 && (
                        <span className="gallery-meta-chip">
                          {wt.attemptsBadge(entry.attempts)}
                        </span>
                      )}
                      {typeof entry.durationSec === 'number' && (
                        <span className="gallery-meta-chip">
                          {wt.durationBadge(formatWebhookDuration(entry.durationSec))}
                        </span>
                      )}
                    </div>
                    <span className="webhook-field-hint">{formatTs(entry.deliveredAt)}</span>
                  </div>
                  <div className="webhook-delivery-summary">
                    <strong>{entry.title}</strong>
                    {entry.summary ? ` · ${entry.summary}` : ''}
                  </div>
                  {entry.errorMessage && (
                    <details className="webhook-details-toggle">
                      <summary>{wt.testDetailsLabel}</summary>
                      <pre>{entry.errorMessage}</pre>
                    </details>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
