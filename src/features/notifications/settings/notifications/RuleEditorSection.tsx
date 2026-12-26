import React from 'react';
import type {
  AcpSessionCardRecord,
  ConditionOperator,
  TopicSummary,
  WebhookTarget,
  WidgetBundle,
} from '@contracts';
import { useI18n } from '@shared/i18n';
import { RuleActionsEditor } from './RuleActionsEditor';
import { RuleConditionsEditor } from './RuleConditionsEditor';
import type { RuleEditorDraft } from './ruleDraft';

export interface RuleEditorSectionProps {
  draft: RuleEditorDraft;
  editorError: string | null;
  busy: boolean;
  isDevMode: boolean;
  discoveredTopics: readonly TopicSummary[];
  operatorOptions: ReadonlyArray<{ value: ConditionOperator; label: string }>;
  bundles: readonly WidgetBundle[];
  activeAcpSessions: readonly AcpSessionCardRecord[];
  acpSessionLabelById: ReadonlyMap<string, string>;
  webhookTargets: readonly WebhookTarget[];
  onUpdateDraft: (updater: (prev: RuleEditorDraft) => RuleEditorDraft) => void;
  onSubmit: (e: React.FormEvent) => Promise<void>;
  onTestDraft: () => Promise<void>;
  onClose: () => void;
}

export const RuleEditorSection: React.FC<RuleEditorSectionProps> = ({
  draft,
  editorError,
  busy,
  isDevMode,
  discoveredTopics,
  operatorOptions,
  bundles,
  activeAcpSessions,
  acpSessionLabelById,
  webhookTargets,
  onUpdateDraft,
  onSubmit,
  onTestDraft,
  onClose,
}) => {
  const { t } = useI18n();
  const nt = t.notificationsTab;

  return (
    <form
      className="notif-editor-card"
      onSubmit={(e) => void onSubmit(e)}
      data-testid="notif-rule-editor"
    >
      <div className="setting-row-between">
        <strong>{draft.id ? nt.editRuleHeader : nt.newRuleHeader}</strong>
        <button type="button" className="ghost-btn" onClick={onClose}>
          {nt.collapseBtn}
        </button>
      </div>

      <div className="notif-form-grid">
        <label className="edge-control-field">
          <span className="edge-control-label">{nt.ruleNameLabel}</span>
          <input
            data-testid="notif-rule-name-input"
            value={draft.name}
            onChange={(e) => onUpdateDraft((prev) => ({ ...prev, name: e.target.value }))}
            placeholder={nt.ruleNamePlaceholder}
            aria-label={nt.ruleNameLabel}
          />
        </label>

        <label className="edge-control-field">
          <span className="edge-control-label">{nt.topicLabel}</span>
          <input
            data-testid="notif-rule-topic-input"
            list="ph-discovered-topics"
            value={draft.topic}
            onChange={(e) => onUpdateDraft((prev) => ({ ...prev, topic: e.target.value }))}
            placeholder={nt.topicPlaceholder}
            aria-label={nt.topicInputAria}
          />
          <datalist id="ph-discovered-topics">
            {discoveredTopics.map((topicItem) => (
              <option key={topicItem.topic} value={topicItem.topic}>
                {topicItem.sampleCount > 0
                  ? `${topicItem.topic} (${topicItem.sampleCount} samples)`
                  : topicItem.topic}
              </option>
            ))}
            <option value="alerts.*">{nt.wildcardAlertOption}</option>
          </datalist>
        </label>
      </div>

      <div className="notif-topic-chips">
        <span className="edge-control-label">{nt.discoveredTopicsLabel}</span>
        {discoveredTopics.map((topicItem) => (
          <button
            key={topicItem.topic}
            type="button"
            className={`chip-btn ${draft.topic === topicItem.topic ? 'chip-btn-active' : ''}`}
            onClick={() => onUpdateDraft((prev) => ({ ...prev, topic: topicItem.topic }))}
            title={
              topicItem.sampleCount > 0
                ? nt.sampledCount(topicItem.sampleCount)
                : nt.fromManifestTopics
            }
          >
            {topicItem.topic}
            {topicItem.sampleCount > 0 ? ` (${topicItem.sampleCount})` : ''}
          </button>
        ))}
        <button
          type="button"
          className={`chip-btn ${draft.topic === 'alerts.*' ? 'chip-btn-active' : ''}`}
          onClick={() => onUpdateDraft((prev) => ({ ...prev, topic: 'alerts.*' }))}
        >
          alerts.*
        </button>
      </div>

      <RuleConditionsEditor
        draft={draft}
        isDevMode={isDevMode}
        operatorOptions={operatorOptions}
        onUpdateDraft={onUpdateDraft}
      />

      <div className="notif-form-grid">
        <label className="edge-control-field">
          <span className="edge-control-label">
            {isDevMode ? nt.forSecLabelDev : nt.forSecLabel}
          </span>
          <input
            type="number"
            min={0}
            value={draft.forSec}
            onChange={(e) => onUpdateDraft((prev) => ({ ...prev, forSec: e.target.value }))}
            aria-label={nt.forSecAria}
          />
        </label>

        <label className="edge-control-field">
          <span className="edge-control-label">
            {isDevMode ? nt.cooldownSecLabelDev : nt.cooldownSecLabel}
          </span>
          <input
            type="number"
            min={0}
            value={draft.cooldownSec}
            onChange={(e) => onUpdateDraft((prev) => ({ ...prev, cooldownSec: e.target.value }))}
            aria-label={nt.cooldownSecAria}
          />
        </label>
      </div>

      <div className="notif-form-grid">
        <label className="edge-control-field">
          <span className="edge-control-label">
            {isDevMode ? nt.dedupKeyLabelDev : nt.dedupKeyLabel}
          </span>
          <input
            data-testid="notif-dedup-key-input"
            value={draft.dedupKeyTemplate}
            placeholder={nt.dedupKeyPlaceholder}
            onChange={(e) => {
              const nextKey = e.target.value;
              onUpdateDraft((prev) => {
                const shouldDefaultTtl =
                  prev.dedupKeyTemplate.trim() === '' &&
                  nextKey.trim() !== '' &&
                  (prev.dedupTtlSec.trim() === '' || prev.dedupTtlSec.trim() === '0');
                return {
                  ...prev,
                  dedupKeyTemplate: nextKey,
                  dedupTtlSec: shouldDefaultTtl ? '300' : prev.dedupTtlSec,
                };
              });
            }}
            aria-label={nt.dedupKeyAria}
          />
        </label>

        <label className="edge-control-field">
          <span className="edge-control-label">
            {isDevMode ? nt.dedupTtlLabelDev : nt.dedupTtlLabel}
          </span>
          <input
            type="number"
            min={0}
            data-testid="notif-dedup-ttl-input"
            value={draft.dedupTtlSec}
            onChange={(e) => onUpdateDraft((prev) => ({ ...prev, dedupTtlSec: e.target.value }))}
            aria-label={nt.dedupTtlAria}
          />
        </label>
      </div>

      <RuleActionsEditor
        draft={draft}
        bundles={bundles}
        activeAcpSessions={activeAcpSessions}
        acpSessionLabelById={acpSessionLabelById}
        webhookTargets={webhookTargets}
        isDevMode={isDevMode}
        onUpdateDraft={onUpdateDraft}
      />

      {editorError && <div className="canvas-card-error">{editorError}</div>}

      <div className="modal-footer-actions">
        <button
          type="button"
          className="ghost-btn"
          disabled={busy}
          onClick={() => void onTestDraft()}
        >
          {nt.testDraftBtn}
        </button>
        <div className="btn-row">
          <button type="button" className="ghost-btn" onClick={onClose}>
            {t.common.cancel}
          </button>
          <button
            type="submit"
            data-testid="notif-save-rule-btn"
            className="primary-btn"
            disabled={busy}
          >
            {busy ? t.common.saving : nt.saveRuleBtn}
          </button>
        </div>
      </div>
    </form>
  );
};
