import React from 'react';
import { formatConditionSummary } from '../../model/notificationRules';
import type { NotificationRule, NotificationSettings } from '@contracts';
import { useI18n } from '@shared/i18n';
import { getEdgeDirectionMeta } from '@shared/config/desktopSettings';
import type { NotificationTopicFilter } from './ruleDraft';

export interface RuleListSectionProps {
  visibleRules: readonly NotificationRule[];
  settings: NotificationSettings;
  topicFilter: NotificationTopicFilter | null;
  filteredWidgetName: string;
  widgetNameById: ReadonlyMap<string, string>;
  acpSessionLabelById: ReadonlyMap<string, string>;
  webhookTargetNameById: ReadonlyMap<string, string>;
  isDevMode: boolean;
  busy: boolean;
  onToggleRule: (id: string, enabled: boolean) => Promise<void>;
  onTestFireRule: (target: { id?: string; rule?: NotificationRule }) => Promise<void>;
  onEditRule: (rule: NotificationRule) => void;
  onDeleteRule: (id: string) => Promise<void>;
  onNotify: (msg: string) => void;
}

export const RuleListSection: React.FC<RuleListSectionProps> = ({
  visibleRules,
  settings,
  topicFilter,
  filteredWidgetName,
  widgetNameById,
  acpSessionLabelById,
  webhookTargetNameById,
  isDevMode,
  busy,
  onToggleRule,
  onTestFireRule,
  onEditRule,
  onDeleteRule,
  onNotify,
}) => {
  const { resolvedLocale, t } = useI18n();
  const nt = t.notificationsTab;

  if (visibleRules.length === 0) {
    return (
      <div className="schema-empty">
        {topicFilter ? nt.emptyFilteredRules(filteredWidgetName) : nt.emptyAllRules}
      </div>
    );
  }

  return (
    <div className="notif-rule-list">
      {visibleRules.map((rule) => {
        const ruleId = rule.id ?? '';
        const actions = rule.actions ?? {};
        const targetWidgetName = actions.highlightWidgetId
          ? widgetNameById.get(actions.highlightWidgetId) ?? actions.highlightWidgetId
          : null;
        return (
          <div
            key={ruleId || rule.name}
            className={`notif-rule-card ${rule.enabled ? 'enabled' : 'disabled'}`}
            data-rule-id={ruleId}
          >
            <div className="notif-rule-header">
              <div className="notif-rule-title-row">
                <input
                  type="checkbox"
                  className="setting-switch"
                  aria-label={nt.enableRuleAria(rule.name)}
                  checked={Boolean(rule.enabled)}
                  onChange={(e) => void onToggleRule(ruleId, e.target.checked)}
                />
                <strong>{rule.name}</strong>
                {isDevMode && <code className="canvas-row-id">{rule.topic}</code>}
              </div>
              <div className="btn-row">
                <button
                  type="button"
                  data-testid="notif-rule-test-btn"
                  className="ghost-btn"
                  disabled={busy}
                  onClick={() => {
                    if (settings.autoRoutingPaused && actions.routeToAcpSession?.enabled) {
                      onNotify(nt.pausedTestWarnToast);
                    } else if (settings.notificationsMuted) {
                      onNotify(nt.mutedTestWarnToast);
                    }
                    void onTestFireRule({ id: ruleId });
                  }}
                >
                  {nt.testTriggerBtn}
                </button>
                <button type="button" className="ghost-btn" onClick={() => onEditRule(rule)}>
                  {t.common.edit}
                </button>
                <button
                  type="button"
                  className="danger-btn"
                  disabled={busy}
                  onClick={() => void onDeleteRule(ruleId)}
                >
                  {t.common.delete}
                </button>
              </div>
            </div>

            <div className="notif-rule-meta">
              <span>
                {formatConditionSummary(
                  rule.conditions ?? [],
                  rule.matchMode ?? 'all',
                  resolvedLocale,
                )}
              </span>
              <span>{nt.durationSuffix(rule.forSec ?? 0)}</span>
              <span>{nt.cooldownSuffix(rule.cooldownSec ?? 0)}</span>
              {rule.dedupKeyTemplate && <span>{nt.dedupSuffix(rule.dedupTtlSec ?? 0)}</span>}
            </div>

            <div className="notif-action-tags">
              {actions.osNotification?.enabled && (
                <span className="gallery-meta-chip">{nt.osNotifyChip}</span>
              )}
              {actions.routeToAcpSession?.enabled && (
                <span className="gallery-meta-chip">
                  {nt.acpRouteChip(
                    acpSessionLabelById.get(actions.routeToAcpSession.targetSessionId ?? '') ??
                      nt.routeTargetMissingLabel(actions.routeToAcpSession.targetSessionId ?? ''),
                  )}
                </span>
              )}
              {targetWidgetName && (
                <span className="gallery-meta-chip">{nt.highlightChip(targetWidgetName)}</span>
              )}
              {actions.summonEdge && (
                <span className="gallery-meta-chip">
                  {getEdgeDirectionMeta(actions.summonEdge, resolvedLocale).glyph}{' '}
                  {getEdgeDirectionMeta(actions.summonEdge, resolvedLocale).label}
                </span>
              )}
              {(actions.webhookTargetIds ?? []).map((tid) => (
                <span key={tid} className="gallery-meta-chip">
                  {nt.webhookTargetChip(
                    webhookTargetNameById.get(tid) ?? nt.webhookTargetMissingLabel(tid),
                  )}
                </span>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
};
