import React, { useMemo, useState } from 'react';
import '../../styles/notifications.css';
import {
  deriveDefaultAcpCardTitle,
  extractCwdName,
} from '../../canvas-runtime/acpSessionTimeline';
import {
  collectDiscoveredTopics,
  filterRulesForTopics,
  getConditionOperatorOptions,
  localizePreviewSeedRule,
  presetToNotificationRule,
} from '../../canvas-runtime/notificationRules';
import type { NotificationRule } from '../../generated/protocol';
import {
  resolveWidgetName,
  resolveWidgetNotificationPreset,
  useI18n,
} from '../../i18n';
import { useDeveloperMode } from '../../theme/developerMode';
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

export type { NotificationTopicFilter };

export const NotificationsSettingsTab: React.FC<NotificationsSettingsTabProps> = ({
  bundles,
  acpSessions = [],
  rules,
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
  const [editorDraft, setEditorDraft] = useState<RuleEditorDraft | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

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
        s.title?.trim() || deriveDefaultAcpCardTitle(s.engine, s.cwd, resolvedLocale);
      const dir = extractCwdName(s.cwd);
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

  const openNewRuleEditor = (presetTopic?: string, presetWidgetId?: string) => {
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
    <div className="settings-stack" data-testid="notifications-settings-tab">
      <NotificationOverviewCard
        settings={settings}
        enabledCount={enabledCount}
        totalRuleCount={rules.length}
        unreadCount={unreadCount}
        isDevMode={isDevMode}
        osNotificationPermission={osNotificationPermission}
        topicFilter={topicFilter}
        filteredWidgetName={filteredWidgetName}
        onUpdateSettings={onUpdateSettings}
        onRequestOsPermission={onRequestOsPermission}
        onSendTestOsNotification={onSendTestOsNotification}
        onOpenNotificationCenter={onOpenNotificationCenter}
        onCreateRuleForFilter={openNewRuleEditor}
        onClearTopicFilter={onClearTopicFilter}
      />

      <WidgetPresetsSection
        widgetPresets={widgetPresets}
        localizedRules={localizedRules}
        isDevMode={isDevMode}
        busy={busy}
        onEnablePreset={handleEnablePreset}
      />

      <div className="settings-section-box">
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
          isDevMode={isDevMode}
          busy={busy}
          onToggleRule={onToggleRule}
          onTestFireRule={onTestFireRule}
          onEditRule={handleEditRule}
          onDeleteRule={onDeleteRule}
          onNotify={onNotify}
        />
      </div>
    </div>
  );
};
