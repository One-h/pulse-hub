import React from 'react';
import type { AcpSessionCardRecord, MissedPolicy, ScheduleKind } from '@contracts';
import { useI18n } from '@shared/i18n';
import {
  SCHEDULE_TIMEZONE_PRESETS,
  type ScheduleEditorDraft,
} from '../../model/scheduledTriggers';

export interface ScheduleEditorFormProps {
  draft: ScheduleEditorDraft;
  editorError: string | null;
  busy: boolean;
  isDevMode: boolean;
  activeAcpSessions: readonly AcpSessionCardRecord[];
  acpSessionLabelById: ReadonlyMap<string, string>;
  onUpdateDraft: (updater: (prev: ScheduleEditorDraft) => ScheduleEditorDraft) => void;
  onSubmit: (e: React.FormEvent) => Promise<void>;
  onTestDraft: () => Promise<void>;
  onClose: () => void;
}

export const ScheduleEditorForm: React.FC<ScheduleEditorFormProps> = ({
  draft,
  editorError,
  busy,
  isDevMode,
  activeAcpSessions,
  acpSessionLabelById,
  onUpdateDraft,
  onSubmit,
  onTestDraft,
  onClose,
}) => {
  const { t } = useI18n();
  const st = t.schedulesTab;

  const isTimeInput =
    draft.scheduleKind === 'daily_time' ||
    draft.scheduleKind === 'weekdays_time' ||
    draft.scheduleKind === 'on_wake_once_daily';

  const handleKindChange = (nextKind: ScheduleKind) => {
    onUpdateDraft((prev) => {
      let nextExpr = prev.scheduleExpr;
      let nextMissed = prev.missedPolicy;
      if (nextKind === 'cron') {
        if (!prev.scheduleExpr.trim().includes(' ')) {
          nextExpr = '0 9 * * 1-5';
        }
      } else if (nextKind === 'on_wake_once_daily') {
        if (!/^\d{1,2}:\d{1,2}$/.test(prev.scheduleExpr.trim())) {
          nextExpr = '08:00';
        }
        nextMissed = 'fire_once_on_wake';
      } else if (!/^\d{1,2}:\d{1,2}$/.test(prev.scheduleExpr.trim())) {
        nextExpr = '09:00';
      }
      return {
        ...prev,
        scheduleKind: nextKind,
        scheduleExpr: nextExpr,
        missedPolicy: nextMissed,
      };
    });
  };

  return (
    <form
      className="notif-editor-card schedule-editor-card"
      onSubmit={(e) => void onSubmit(e)}
      data-testid="schedule-editor-form"
    >
      <div className="setting-row-between">
        <strong>{draft.id ? st.editHeader : st.newHeader}</strong>
        <button type="button" className="ghost-btn" onClick={onClose}>
          {st.collapseBtn}
        </button>
      </div>

      <div className="notif-form-grid">
        <label className="edge-control-field">
          <span className="edge-control-label">{st.nameLabel}</span>
          <input
            data-testid="schedule-name-input"
            value={draft.name}
            onChange={(e) => onUpdateDraft((prev) => ({ ...prev, name: e.target.value }))}
            placeholder={st.namePlaceholder}
            aria-label={st.nameLabel}
          />
        </label>

        <label className="edge-control-field">
          <span className="edge-control-label">{st.kindLabel}</span>
          <select
            data-testid="schedule-kind-select"
            value={draft.scheduleKind}
            onChange={(e) => handleKindChange(e.target.value as ScheduleKind)}
            aria-label={st.kindLabel}
          >
            <option value="daily_time">{st.kindOptions.daily_time}</option>
            <option value="weekdays_time">{st.kindOptions.weekdays_time}</option>
            <option value="cron">{st.kindOptions.cron}</option>
            <option value="on_wake_once_daily">{st.kindOptions.on_wake_once_daily}</option>
          </select>
        </label>
      </div>

      <div className="notif-form-grid">
        {isTimeInput ? (
          <label className="edge-control-field">
            <span className="edge-control-label">
              {draft.scheduleKind === 'on_wake_once_daily'
                ? st.wakeEarliestTimeLabel
                : st.timeLabel}
            </span>
            <input
              type="time"
              data-testid="schedule-time-input"
              value={draft.scheduleExpr}
              onChange={(e) =>
                onUpdateDraft((prev) => ({ ...prev, scheduleExpr: e.target.value }))
              }
              aria-label={st.timeLabel}
            />
          </label>
        ) : (
          <label className="edge-control-field">
            <span className="edge-control-label">
              {isDevMode ? st.cronLabelDev : st.cronLabel}
            </span>
            <input
              data-testid="schedule-cron-input"
              value={draft.scheduleExpr}
              onChange={(e) =>
                onUpdateDraft((prev) => ({ ...prev, scheduleExpr: e.target.value }))
              }
              placeholder={st.cronPlaceholder}
              aria-label={st.cronLabel}
            />
            <span className="schedule-field-hint">{st.cronHint}</span>
          </label>
        )}

        <label className="edge-control-field">
          <span className="edge-control-label">{st.timezoneLabel}</span>
          <select
            data-testid="schedule-timezone-select"
            value={
              SCHEDULE_TIMEZONE_PRESETS.includes(
                draft.timezone as (typeof SCHEDULE_TIMEZONE_PRESETS)[number],
              )
                ? draft.timezone
                : 'local'
            }
            onChange={(e) => onUpdateDraft((prev) => ({ ...prev, timezone: e.target.value }))}
            aria-label={st.timezoneLabel}
          >
            {SCHEDULE_TIMEZONE_PRESETS.map((tz) => (
              <option key={tz} value={tz}>
                {st.timezoneOptions[tz]}
              </option>
            ))}
          </select>
        </label>
      </div>

      <label className="edge-control-field">
        <span className="edge-control-label">{st.missedPolicyLabel}</span>
        <select
          data-testid="schedule-missed-policy-select"
          value={draft.missedPolicy}
          onChange={(e) =>
            onUpdateDraft((prev) => ({
              ...prev,
              missedPolicy: e.target.value as MissedPolicy,
            }))
          }
          aria-label={st.missedPolicyLabel}
        >
          <option value="skip">{st.missedPolicyOptions.skip}</option>
          <option value="fire_once_on_wake">{st.missedPolicyOptions.fire_once_on_wake}</option>
        </select>
        <span className="schedule-field-hint">{st.missedPolicyHint}</span>
      </label>

      <div className="schedule-quick-bind-box" data-testid="schedule-quick-bind-box">
        <label className="schedule-quick-bind-toggle">
          <input
            type="checkbox"
            className="setting-switch"
            data-testid="schedule-quick-bind-checkbox"
            checked={draft.quickBindEnabled}
            onChange={(e) =>
              onUpdateDraft((prev) => ({
                ...prev,
                quickBindEnabled: e.target.checked,
                quickBindTargetSessionId:
                  prev.quickBindTargetSessionId || activeAcpSessions[0]?.sessionId || '',
                quickBindPromptTemplate:
                  prev.quickBindPromptTemplate.trim() || st.quickBindDefaultPrompt(prev.name),
              }))
            }
          />
          <span>{isDevMode ? st.quickBindToggleDev : st.quickBindToggle}</span>
        </label>

        {draft.quickBindEnabled && (
          <div className="notif-acp-route-fields">
            <label className="edge-control-field">
              <span className="edge-control-label">{st.quickBindTargetLabel}</span>
              <select
                data-testid="schedule-quick-bind-session-select"
                value={draft.quickBindTargetSessionId}
                onChange={(e) =>
                  onUpdateDraft((prev) => ({
                    ...prev,
                    quickBindTargetSessionId: e.target.value,
                  }))
                }
                aria-label={st.quickBindTargetLabel}
              >
                <option value="">
                  {activeAcpSessions.length > 0
                    ? st.quickBindTargetPlaceholder
                    : st.quickBindNoSessions}
                </option>
                {activeAcpSessions.map((session) => (
                  <option key={session.sessionId} value={session.sessionId}>
                    {acpSessionLabelById.get(session.sessionId) ?? session.sessionId}
                  </option>
                ))}
              </select>
            </label>

            <label className="edge-control-field">
              <span className="edge-control-label">{st.quickBindPromptLabel}</span>
              <textarea
                data-testid="schedule-quick-bind-prompt-input"
                value={draft.quickBindPromptTemplate}
                onChange={(e) =>
                  onUpdateDraft((prev) => ({
                    ...prev,
                    quickBindPromptTemplate: e.target.value,
                  }))
                }
                placeholder={st.quickBindPromptPlaceholder}
                aria-label={st.quickBindPromptLabel}
              />
            </label>

            <label className="schedule-quick-bind-toggle">
              <input
                type="checkbox"
                className="setting-switch"
                data-testid="schedule-quick-bind-baseline-checkbox"
                checked={draft.quickBindIncludeBaseline}
                onChange={(e) =>
                  onUpdateDraft((prev) => ({
                    ...prev,
                    quickBindIncludeBaseline: e.target.checked,
                  }))
                }
              />
              <span>{isDevMode ? st.quickBindBaselineToggleDev : st.quickBindBaselineToggle}</span>
            </label>
            <span className="schedule-field-hint">{st.quickBindBaselineHint}</span>

            {draft.quickBindIncludeBaseline && isDevMode && (
              <label className="edge-control-field">
                <span className="edge-control-label">{st.quickBindBaselineSeriesLabel}</span>
                <input
                  data-testid="schedule-quick-bind-baseline-series-input"
                  value={draft.quickBindBaselineSeriesKey}
                  onChange={(e) =>
                    onUpdateDraft((prev) => ({
                      ...prev,
                      quickBindBaselineSeriesKey: e.target.value,
                    }))
                  }
                  placeholder={st.quickBindBaselineSeriesPlaceholder}
                  aria-label={st.quickBindBaselineSeriesLabel}
                />
              </label>
            )}
          </div>
        )}
      </div>

      <details className="schedule-advanced-details">
        <summary>{st.advancedDetailsSummary}</summary>
        <label className="edge-control-field schedule-payload-field">
          <span className="edge-control-label">
            {isDevMode ? st.payloadLabelDev : st.payloadLabel}
          </span>
          <textarea
            data-testid="schedule-payload-input"
            value={draft.rawPayloadJson}
            onChange={(e) =>
              onUpdateDraft((prev) => ({ ...prev, rawPayloadJson: e.target.value }))
            }
            placeholder={st.payloadPlaceholder}
            aria-label={st.payloadLabel}
          />
        </label>
      </details>

      {editorError && (
        <div className="canvas-card-error" data-testid="schedule-editor-error">
          {editorError}
        </div>
      )}

      <div className="modal-footer-actions">
        <button
          type="button"
          className="ghost-btn"
          disabled={busy}
          data-testid="schedule-test-draft-btn"
          onClick={() => void onTestDraft()}
        >
          {st.testDraftBtn}
        </button>
        <div className="btn-row">
          <button type="button" className="ghost-btn" onClick={onClose}>
            {t.common.cancel}
          </button>
          <button
            type="submit"
            data-testid="schedule-save-btn"
            className="primary-btn"
            disabled={busy}
          >
            {busy ? t.common.saving : st.saveBtn}
          </button>
        </div>
      </div>
    </form>
  );
};
