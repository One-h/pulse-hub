import React, { useEffect, useMemo, useState } from 'react';
import './notifications.css';
import { agentHelpers } from '@features/agent';
import {
  collectDiscoveredTopics,
  filterRulesForTopics,
  getConditionOperatorOptions,
  localizePreviewSeedRule,
  presetToNotificationRule,
} from '../model/notificationRules';
import type { NotificationRule } from '@contracts';
import {
  resolveWidgetName,
  resolveWidgetNotificationPreset,
  useI18n,
} from '@shared/i18n';
import { useDeveloperMode } from '@shared/lib/developerMode';
import {
  createDraftFromRule,
  draftToRule,
  NotificationOverviewCard,
  RuleEditorSection,
  RuleListSection,
  WidgetPresetsSection,
  type NotificationTopicFilter,
  type NotificationsSettingsTabProps,
  type RuleEditorDraft,
  type WidgetNotificationPreset,
  type WidgetNotificationPresetEntry,
} from './notifications';
import { SchedulesSection } from './schedules';
import { WebhooksSection } from './webhooks';

export type { NotificationTopicFilter };
export type NotificationsSubView = 'system' | 'rules' | 'schedules' | 'webhooks';

export const NotificationsSettingsTab: React.FC<NotificationsSettingsTabProps> = ({
  bundles,
  acpSessions = [],
  rules,
  scheduledTriggers = [],
  webhookTargets = [],
  webhookDeliveries = [],
  settings,
  unreadCount = 0,
  busTopics,
  osNotificationPermission = null,
  topicFilter,
  onClearTopicFilter,
  onSaveRule,
  onToggleRule,
  onDeleteRule,
  onTestFireRule,
  onSaveScheduledTrigger,
  onToggleScheduledTrigger,
  onDeleteScheduledTrigger,
  onTestFireScheduledTrigger,
  onSaveWebhookTarget,
  onToggleWebhookTarget,
  onDeleteWebhookTarget,
  onTestSendWebhookTarget,
  onClearWebhookDeliveries,
  onUpdateSettings,
  onRequestOsPermission,
  onSendTestOsNotification,
  onRefreshData,
  onOpenNotificationCenter,
  developerMode,
  onNotify,
}) => {
  const { resolvedLocale, t } = useI18n();
  const nt = t.notificationsTab;
  const isDevMode = useDeveloperMode(developerMode);
  const operatorOptions = useMemo(
    () => getConditionOperatorOptions(resolvedLocale),
    [resolvedLocale],
  );
  const [activeSubView, setActiveSubView] = useState<NotificationsSubView>(() =>
    topicFilter ? 'rules' : 'system',
  );
  const [editorDraft, setEditorDraft] = useState<RuleEditorDraft | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (topicFilter) {
      setActiveSubView('rules');
    }
  }, [topicFilter]);

  const discoveredTopics = useMemo(
    () => collectDiscoveredTopics(busTopics, bundles),
    [busTopics, bundles],
  );

  const localizedRules = useMemo(
    () => rules.map((r) => localizePreviewSeedRule(r, resolvedLocale)),
    [rules, resolvedLocale],
  );

  const visibleRules = useMemo(
    () => filterRulesForTopics(localizedRules, topicFilter?.topics ?? null),
    [localizedRules, topicFilter],
  );

  const widgetPresets = useMemo(() => {
    const items: WidgetNotificationPresetEntry[] = [];
    for (const b of bundles) {
      const presets = b.package.manifest.notificationPresets ?? [];
      for (const rawPreset of presets) {
        if (topicFilter && b.package.manifest.id !== topicFilter.widgetId) {
          continue;
        }
        items.push({
          widgetId: b.package.manifest.id,
          widgetName: resolveWidgetName(b.package.manifest, resolvedLocale),
          preset: resolveWidgetNotificationPreset(b.package.manifest, rawPreset, resolvedLocale),
        });
      }
    }
    return items;
  }, [bundles, resolvedLocale, topicFilter]);

  const widgetNameById = useMemo(
    () =>
      new Map(
        bundles.map((b) => [
          b.package.manifest.id,
          resolveWidgetName(b.package.manifest, resolvedLocale),
        ]),
      ),
    [bundles, resolvedLocale],
  );

  const activeAcpSessions = useMemo(
    () => acpSessions.filter((s) => s.visible && !s.archived),
    [acpSessions],
  );

  const acpSessionLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of acpSessions) {
      const displayTitle =
        s.title?.trim() || agentHelpers.deriveDefaultAcpCardTitle(s.engine, s.cwd, resolvedLocale);
      const dir = agentHelpers.extractCwdName(s.cwd);
      const label =
        !dir || displayTitle.endsWith(dir) || displayTitle.includes(`· ${dir}`)
          ? displayTitle
          : `${displayTitle} · ${dir}`;
      map.set(s.sessionId, label);
    }
    return map;
  }, [acpSessions, resolvedLocale]);

  const filteredWidgetName = useMemo(() => {
    if (!topicFilter) return '';
    return widgetNameById.get(topicFilter.widgetId) ?? topicFilter.widgetName;
  }, [topicFilter, widgetNameById]);

  const enabledCount = useMemo(
    () => localizedRules.filter((r) => r.enabled).length,
    [localizedRules],
  );

  const webhookTargetNameById = useMemo(
    () =>
      new Map(
        webhookTargets
          .filter((item): item is typeof item & { id: string } => Boolean(item.id))
          .map((item) => [item.id, item.name]),
      ),
    [webhookTargets],
  );

  const openNewRuleEditor = (presetTopic?: string, presetWidgetId?: string) => {
    setActiveSubView('rules');
    const defaultTopic =
      presetTopic ?? topicFilter?.topics[0] ?? discoveredTopics[0]?.topic ?? 'system.pulse';
    const base = createDraftFromRule(null, defaultTopic, resolvedLocale);
    base.highlightWidgetId = presetWidgetId ?? topicFilter?.widgetId ?? '';
    base.sourceWidgetId = presetWidgetId ?? topicFilter?.widgetId ?? null;
    if (defaultTopic.startsWith('alerts')) {
      base.conditions = [{ path: 'severity', op: 'eq', rawValue: 'error' }];
      base.osTitle = nt.defaultAlertTitle;
      base.osBody = '{{detail}} ({{topic}})';
    }
    setEditorError(null);
    setEditorDraft(base);
  };

  const handleUpdateDraft = (updater: (prev: RuleEditorDraft) => RuleEditorDraft) => {
    setEditorDraft((prev) => (prev ? updater(prev) : prev));
  };

  const handleCloseEditor = () => {
    setEditorDraft(null);
    setEditorError(null);
  };

  const handleEditRule = (rule: NotificationRule) => {
    setActiveSubView('rules');
    setEditorError(null);
    setEditorDraft(createDraftFromRule(rule, '', resolvedLocale));
  };

  const handleSubmitEditor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editorDraft) return;
    const parsed = draftToRule(editorDraft, resolvedLocale);
    if (!parsed.ok) {
      setEditorError(parsed.error);
      return;
    }
    setBusy(true);
    setEditorError(null);
    try {
      const saved = await onSaveRule(parsed.rule);
      if (saved) {
        setEditorDraft(null);
      }
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleTestDraft = async () => {
    if (!editorDraft) return;
    const parsed = draftToRule(editorDraft, resolvedLocale);
    if (!parsed.ok) {
      setEditorError(parsed.error);
      return;
    }
    setBusy(true);
    setEditorError(null);
    try {
      await onTestFireRule({ rule: parsed.rule });
    } finally {
      setBusy(false);
    }
  };

  const handleEnablePreset = async (widgetId: string, preset: WidgetNotificationPreset) => {
    setBusy(true);
    try {
      const rule = presetToNotificationRule(widgetId, preset);
      await onSaveRule(rule);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="settings-stack"
      data-testid="notifications-settings-tab"
      data-notif-subview={activeSubView}
    >
      {onOpenNotificationCenter && (
        <div className="notif-settings-center-strip" data-testid="notif-settings-center-strip">
          <div className="notif-settings-center-strip-copy">
            <strong>{t.notificationCenter.title}</strong>
            <span>
              {unreadCount > 0 ? nt.openCenterUnreadDesc(unreadCount) : nt.openCenterDesc}
            </span>
          </div>
          <button
            type="button"
            className="ghost-btn"
            data-testid="notif-open-center-btn"
            onClick={onOpenNotificationCenter}
          >
            {nt.openCenterBtn}
          </button>
        </div>
      )}

      <div
        className="notif-subtabs"
        role="tablist"
        aria-label={nt.subtabsAria}
        data-testid="notif-subtabs"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeSubView === 'system'}
          data-testid="notif-subtab-system"
          className={`notif-subtab-btn ${activeSubView === 'system' ? 'active' : ''}`}
          onClick={() => setActiveSubView('system')}
        >
          <span>{nt.subtabSystem}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeSubView === 'rules'}
          data-testid="notif-subtab-rules"
          className={`notif-subtab-btn ${activeSubView === 'rules' ? 'active' : ''}`}
          onClick={() => setActiveSubView('rules')}
        >
          <span>{isDevMode ? nt.subtabRulesDev : nt.subtabRules}</span>
          <span className="notif-subtab-count">{visibleRules.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeSubView === 'schedules'}
          data-testid="notif-subtab-schedules"
          className={`notif-subtab-btn ${activeSubView === 'schedules' ? 'active' : ''}`}
          onClick={() => setActiveSubView('schedules')}
        >
          <span>{isDevMode ? t.schedulesTab.subtabLabelDev : t.schedulesTab.subtabLabel}</span>
          <span className="notif-subtab-count">{scheduledTriggers.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeSubView === 'webhooks'}
          data-testid="notif-subtab-webhooks"
          className={`notif-subtab-btn ${activeSubView === 'webhooks' ? 'active' : ''}`}
          onClick={() => setActiveSubView('webhooks')}
        >
          <span>{isDevMode ? t.webhooksTab.subtabLabelDev : t.webhooksTab.subtabLabel}</span>
          <span className="notif-subtab-count">{webhookTargets.length}</span>
        </button>
      </div>

      {activeSubView === 'system' ? (
        <NotificationOverviewCard
          settings={settings}
          enabledCount={enabledCount}
          totalRuleCount={rules.length}
          isDevMode={isDevMode}
          osNotificationPermission={osNotificationPermission}
          onUpdateSettings={onUpdateSettings}
          onRequestOsPermission={onRequestOsPermission}
          onSendTestOsNotification={onSendTestOsNotification}
        />
      ) : activeSubView === 'schedules' ? (
        <SchedulesSection
          triggers={scheduledTriggers}
          rules={rules}
          activeAcpSessions={activeAcpSessions}
          acpSessionLabelById={acpSessionLabelById}
          isDevMode={isDevMode}
          onSaveTrigger={async (trigger) =>
            onSaveScheduledTrigger ? onSaveScheduledTrigger(trigger) : null
          }
          onSaveRule={onSaveRule}
          onToggleTrigger={async (id, enabled) => {
            await onToggleScheduledTrigger?.(id, enabled);
          }}
          onDeleteTrigger={async (id) => {
            await onDeleteScheduledTrigger?.(id);
          }}
          onTestFireTrigger={async (target) => {
            await onTestFireScheduledTrigger?.(target);
          }}
          onRefreshData={onRefreshData}
        />
      ) : activeSubView === 'webhooks' ? (
        <WebhooksSection
          targets={webhookTargets}
          deliveries={webhookDeliveries}
          rules={localizedRules}
          settings={settings}
          isDevMode={isDevMode}
          onSaveTarget={async (target) =>
            onSaveWebhookTarget ? onSaveWebhookTarget(target) : null
          }
          onToggleTarget={async (id, enabled) => {
            await onToggleWebhookTarget?.(id, enabled);
          }}
          onDeleteTarget={async (id) => {
            await onDeleteWebhookTarget?.(id);
          }}
          onTestSendTarget={async (target) =>
            onTestSendWebhookTarget ? onTestSendWebhookTarget(target) : null
          }
          onClearDeliveries={async () => {
            await onClearWebhookDeliveries?.();
          }}
          onSaveRule={onSaveRule}
          onToggleRule={onToggleRule}
          onUpdateSettings={onUpdateSettings}
          onRefreshData={onRefreshData}
          onNotify={onNotify}
        />
      ) : (
        <>
          {topicFilter && (
            <div className="notif-filter-banner" data-testid="notif-topic-filter-banner">
              <div>
                <strong>{nt.widgetFilterTitle(filteredWidgetName)}</strong>
                <div className="modal-subtitle">
                  {nt.subscribedTopicsPrefix}
                  {topicFilter.topics.length > 0
                    ? topicFilter.topics.join(', ')
                    : nt.noDeclaredTopics}
                </div>
              </div>
              <div className="btn-row">
                <button
                  type="button"
                  className="primary-btn"
                  onClick={() => openNewRuleEditor(topicFilter.topics[0], topicFilter.widgetId)}
                >
                  {nt.createForWidgetBtn}
                </button>
                <button type="button" className="ghost-btn" onClick={onClearTopicFilter}>
                  {nt.showAllRulesBtn}
                </button>
              </div>
            </div>
          )}

          <WidgetPresetsSection
            widgetPresets={widgetPresets}
            localizedRules={localizedRules}
            isDevMode={isDevMode}
            busy={busy}
            onEnablePreset={handleEnablePreset}
          />

          <div className="settings-section-box" data-testid="notif-rules-section">
            <div className="setting-row-between">
              <div className="token-inspector-title">
                {nt.rulesHeader(visibleRules.length)}
                {topicFilter ? ` (${localizedRules.length})` : ''}
              </div>
              <div className="btn-row">
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() => void onRefreshData()}
                  title={isDevMode ? nt.refreshTopicsTitleDev : nt.refreshTopicsTitle}
                >
                  {isDevMode ? nt.refreshTopicsBtnDev : nt.refreshTopicsBtn}
                </button>
                <button
                  type="button"
                  className="primary-btn"
                  onClick={() => openNewRuleEditor()}
                  data-testid="notif-new-rule-btn"
                >
                  {nt.newRuleBtn}
                </button>
              </div>
            </div>

            {editorDraft && (
              <RuleEditorSection
                draft={editorDraft}
                editorError={editorError}
                busy={busy}
                isDevMode={isDevMode}
                discoveredTopics={discoveredTopics}
                operatorOptions={operatorOptions}
                bundles={bundles}
                activeAcpSessions={activeAcpSessions}
                acpSessionLabelById={acpSessionLabelById}
                webhookTargets={webhookTargets}
                onUpdateDraft={handleUpdateDraft}
                onSubmit={handleSubmitEditor}
                onTestDraft={handleTestDraft}
                onClose={handleCloseEditor}
              />
            )}

            <RuleListSection
              visibleRules={visibleRules}
              settings={settings}
              topicFilter={topicFilter}
              filteredWidgetName={filteredWidgetName}
              widgetNameById={widgetNameById}
              acpSessionLabelById={acpSessionLabelById}
              webhookTargetNameById={webhookTargetNameById}
              isDevMode={isDevMode}
              busy={busy}
              onToggleRule={onToggleRule}
              onTestFireRule={onTestFireRule}
              onEditRule={handleEditRule}
              onDeleteRule={onDeleteRule}
              onNotify={onNotify}
            />
          </div>
        </>
      )}
    </div>
  );
};
