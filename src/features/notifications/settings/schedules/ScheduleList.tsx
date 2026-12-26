import React from 'react';
import type { NotificationRule, ScheduledTrigger } from '@contracts';
import { useI18n } from '@shared/i18n';
import {
  findLinkedAgentRule,
  formatScheduleSummary,
  formatScheduleTimestamp,
} from '../../model/scheduledTriggers';

export interface ScheduleListProps {
  triggers: readonly ScheduledTrigger[];
  rules: readonly NotificationRule[];
  acpSessionLabelById: ReadonlyMap<string, string>;
  isDevMode: boolean;
  busy: boolean;
  onToggle: (id: string, enabled: boolean) => Promise<void>;
  onTestFire: (trigger: ScheduledTrigger) => Promise<void>;
  onEdit: (trigger: ScheduledTrigger, linkedRule: NotificationRule | null) => void;
  onDelete: (id: string) => Promise<void>;
}

export const ScheduleList: React.FC<ScheduleListProps> = ({
  triggers,
  rules,
  acpSessionLabelById,
  isDevMode,
  busy,
  onToggle,
  onTestFire,
  onEdit,
  onDelete,
}) => {
  const { resolvedLocale, t } = useI18n();
  const st = t.schedulesTab;

  if (triggers.length === 0) {
    return (
      <div className="schema-empty" data-testid="schedules-empty-state">
        {st.emptyState}
      </div>
    );
  }

  return (
    <div className="notif-rule-list" data-testid="schedules-list">
      {triggers.map((trigger) => {
        const id = trigger.id ?? '';
        const enabled = trigger.enabled !== false;
        const linkedRule = findLinkedAgentRule(trigger, rules);
        const linkedSessionId =
          linkedRule?.actions?.routeToAcpSession?.targetSessionId?.trim() ?? '';
        const linkedSessionLabel = linkedSessionId
          ? acpSessionLabelById.get(linkedSessionId) ?? linkedSessionId.slice(0, 8)
          : '';
        const tzDisplay =
          trigger.timezone && trigger.timezone !== 'local'
            ? ` · ${trigger.timezone}`
            : '';

        return (
          <div
            key={id || trigger.name}
            className={`notif-rule-card schedule-card ${enabled ? 'enabled' : 'disabled'}`}
            data-testid="schedule-card"
            data-schedule-id={id}
          >
            <div className="notif-rule-header">
              <div className="notif-rule-title-row">
                <input
                  type="checkbox"
                  className="setting-switch"
                  data-testid="schedule-enable-switch"
                  aria-label={st.enableAria(trigger.name)}
                  checked={enabled}
                  onChange={(e) => void onToggle(id, e.target.checked)}
                />
                <strong>{trigger.name}</strong>
                {isDevMode && trigger.topic && (
                  <code className="canvas-row-id">{trigger.topic}</code>
                )}
              </div>
              <div className="btn-row">
                <button
                  type="button"
                  data-testid="schedule-test-fire-btn"
                  className="ghost-btn"
                  disabled={busy}
                  onClick={() => void onTestFire(trigger)}
                >
                  {st.testFireBtn}
                </button>
                <button
                  type="button"
                  data-testid="schedule-edit-btn"
                  className="ghost-btn"
                  onClick={() => onEdit(trigger, linkedRule)}
                >
                  {t.common.edit}
                </button>
                <button
                  type="button"
                  data-testid="schedule-delete-btn"
                  className="danger-btn"
                  disabled={busy}
                  onClick={() => void onDelete(id)}
                >
                  {t.common.delete}
                </button>
              </div>
            </div>

            <div className="notif-rule-meta schedule-meta-row">
              <span>
                {formatScheduleSummary(trigger, resolvedLocale)}
                {tzDisplay}
              </span>
              <span data-testid="schedule-next-fire">
                {st.nextFireLabel}:{' '}
                {enabled
                  ? formatScheduleTimestamp(trigger.nextFireAt, resolvedLocale, st.disabledNextFire)
                  : st.disabledNextFire}
              </span>
              <span data-testid="schedule-last-fire">
                {st.lastFireLabel}:{' '}
                {formatScheduleTimestamp(trigger.lastFiredAt, resolvedLocale, st.neverFired)}
              </span>
            </div>

            <div className="notif-action-tags">
              <span className="gallery-meta-chip">
                {trigger.missedPolicy === 'fire_once_on_wake'
                  ? st.missedOnceChip
                  : st.missedSkipChip}
              </span>
              {linkedRule && linkedSessionLabel && (
                <span className="gallery-meta-chip" data-testid="schedule-linked-agent-chip">
                  {st.linkedAgentChip(linkedSessionLabel)}
                </span>
              )}
              {linkedRule?.actions?.routeToAcpSession?.includePreviousBaseline && (
                <span className="gallery-meta-chip" data-testid="schedule-baseline-chip">
                  {st.baselineEnabledChip}
                </span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
};
