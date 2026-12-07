import React, { useMemo, useState } from 'react';
import '../../styles/notifications.css';
import {
  deriveDefaultAcpCardTitle,
  extractCwdName,
} from '../../canvas-runtime/acpSessionTimeline';
import {
  collectDiscoveredTopics,
  DEFAULT_ACP_PROMPT_TEMPLATE,
  filterRulesForTopics,
  formatConditionInputValue,
  formatConditionSummary,
  getConditionOperatorOptions,
  isPresetInstalled,
  localizePreviewSeedHistoryEntry,
  localizePreviewSeedRule,
  parseConditionInputValue,
  presetToNotificationRule,
} from '../../canvas-runtime/notificationRules';
import type {
  AcpRoutingHistoryEntry,
  AcpSessionCardRecord,
  ConditionMatchMode,
  ConditionOperator,
  EdgeDirection,
  NotificationCondition,
  NotificationHistoryEntry,
  NotificationRule,
  NotificationSettings,
  OsNotificationPermissionInfo,
  TopicSummary,
  WidgetBundleDto,
} from '../../generated/protocol';
import {
  getDictionary,
  resolveWidgetName,
  resolveWidgetNotificationPreset,
  useI18n,
  type ResolvedLocale,
} from '../../i18n';
import { EDGE_DIRECTIONS, getEdgeDirectionMeta } from '../../theme/desktopConfig';
import { useDeveloperMode } from '../../theme/developerMode';
import { InfoTip } from '../ui/InfoTip';
import { OsNotificationsSection } from './OsNotificationsSection';

export interface NotificationTopicFilter {
  widgetId: string;
  widgetName: string;
  topics: string[];
}

interface ConditionDraftRow {
  path: string;
  op: ConditionOperator;
  rawValue: string;
}

interface RuleEditorDraft {
  id: string;
  name: string;
  enabled: boolean;
  topic: string;
  matchMode: ConditionMatchMode;
  conditions: ConditionDraftRow[];
  forSec: string;
  cooldownSec: string;
  dedupKeyTemplate: string;
  dedupTtlSec: string;
  osEnabled: boolean;
  osTitle: string;
  osBody: string;
  highlightWidgetId: string;
  summonEdge: '' | EdgeDirection;
  acpRouteEnabled: boolean;
  acpTargetSessionId: string;
  acpPromptTemplate: string;
  sourceWidgetId: string | null;
}

interface NotificationsSettingsTabProps {
  bundles: WidgetBundleDto[];
  acpSessions?: AcpSessionCardRecord[];
  rules: NotificationRule[];
  settings: NotificationSettings;
  history: NotificationHistoryEntry[];
  acpRoutingHistory?: AcpRoutingHistoryEntry[];
  busTopics: TopicSummary[];
  osNotificationPermission?: OsNotificationPermissionInfo | null;
  topicFilter: NotificationTopicFilter | null;
  onClearTopicFilter: () => void;
  onSaveRule: (rule: NotificationRule) => Promise<NotificationRule | null>;
  onToggleRule: (id: string, enabled: boolean) => Promise<void>;
  onDeleteRule: (id: string) => Promise<void>;
  onTestFireRule: (target: { id?: string; rule?: NotificationRule }) => Promise<void>;
  onUpdateSettings: (next: NotificationSettings) => Promise<void>;
  onRequestOsPermission?: () => Promise<void>;
  onSendTestOsNotification?: () => Promise<void>;
  onMarkHistoryRead: (id?: string) => Promise<void>;
  onClearHistory: () => Promise<void>;
  onClearRoutingHistory?: () => Promise<void>;
  onRefreshData: () => Promise<void>;
  onFocusWidget: (widgetId: string) => void;
  developerMode?: boolean;
  onNotify: (msg: string) => void;
}

function createDraftFromRule(
  rule?: NotificationRule | null,
  defaultTopic = '',
  locale?: ResolvedLocale,
): RuleEditorDraft {
  const nt = getDictionary(locale).notificationsTab;
  if (!rule) {
    return {
      id: '',
      name: '',
      enabled: true,
      topic: defaultTopic || 'system.pulse',
      matchMode: 'all',
      conditions: [{ path: 'cpuPercent', op: 'gt', rawValue: '90' }],
      forSec: '0',
      cooldownSec: '300',
      dedupKeyTemplate: '',
      dedupTtlSec: '0',
      osEnabled: true,
      osTitle: nt.defaultOsTitle,
      osBody: nt.defaultOsBody,
      highlightWidgetId: '',
      summonEdge: '',
      acpRouteEnabled: false,
      acpTargetSessionId: '',
      acpPromptTemplate: nt.acpPromptTemplatePlaceholder,
      sourceWidgetId: null,
    };
  }
  return {
    id: rule.id,
    name: rule.name,
    enabled: rule.enabled,
    topic: rule.topic,
    matchMode: rule.matchMode,
    conditions: rule.conditions.map((c) => ({
      path: c.path,
      op: c.op,
      rawValue: formatConditionInputValue(c.op === 'exists' && c.value === undefined ? true : c.value),
    })),
    forSec: String(rule.forSec ?? 0),
    cooldownSec: String(rule.cooldownSec ?? 300),
    dedupKeyTemplate: rule.dedupKeyTemplate ?? '',
    dedupTtlSec: String(rule.dedupTtlSec ?? 0),
    osEnabled: rule.actions.osNotification?.enabled ?? false,
    osTitle: rule.actions.osNotification?.title ?? rule.name,
    osBody: rule.actions.osNotification?.body ?? '',
    highlightWidgetId: rule.actions.highlightWidgetId ?? '',
    summonEdge: rule.actions.summonEdge ?? '',
    acpRouteEnabled: rule.actions.routeToAcpSession?.enabled ?? false,
    acpTargetSessionId: rule.actions.routeToAcpSession?.targetSessionId ?? '',
    acpPromptTemplate:
      rule.actions.routeToAcpSession?.promptTemplate ?? nt.acpPromptTemplatePlaceholder,
    sourceWidgetId: rule.sourceWidgetId ?? null,
  };
}

function draftToRule(
  draft: RuleEditorDraft,
  locale?: ResolvedLocale,
): { ok: true; rule: NotificationRule } | { ok: false; error: string } {
  const nt = getDictionary(locale).notificationsTab;
  const name = draft.name.trim();
  const topic = draft.topic.trim();
  if (!name) return { ok: false, error: nt.validationNameRequired };
  if (!topic || /\s/.test(topic)) return { ok: false, error: nt.validationTopicInvalid };

  const conditions: NotificationCondition[] = [];
  for (const row of draft.conditions) {
    const path = row.path.trim();
    if (!path) return { ok: false, error: nt.validationPathRequired };
    const value = parseConditionInputValue(row.rawValue, row.op);
    if (
      (row.op === 'gt' || row.op === 'gte' || row.op === 'lt' || row.op === 'lte') &&
      typeof value !== 'number'
    ) {
      return { ok: false, error: nt.validationNumberRequired(path) };
    }
    conditions.push({
      path,
      op: row.op,
      value,
    });
  }

  const forSec = Math.max(0, Math.floor(Number(draft.forSec) || 0));
  const cooldownSec = Math.max(0, Math.floor(Number(draft.cooldownSec) || 0));
  const dedupKeyTemplate = draft.dedupKeyTemplate.trim() || null;
  const dedupTtlSec = Math.max(0, Math.floor(Number(draft.dedupTtlSec) || 0));
  const acpTargetSessionId = draft.acpTargetSessionId.trim();
  const acpPromptTemplate = draft.acpPromptTemplate.trim() || DEFAULT_ACP_PROMPT_TEMPLATE;

  if (draft.acpRouteEnabled && !acpTargetSessionId) {
    return { ok: false, error: nt.validationAcpTargetRequired };
  }

  return {
    ok: true,
    rule: {
      id: draft.id,
      name,
      enabled: draft.enabled,
      topic,
      matchMode: draft.matchMode,
      conditions,
      forSec,
      cooldownSec,
      dedupKeyTemplate,
      dedupTtlSec,
      actions: {
        osNotification: draft.osEnabled
          ? {
              enabled: true,
              title: draft.osTitle.trim() || name,
              body: draft.osBody.trim() || nt.defaultMatchBody(topic),
            }
          : null,
        highlightWidgetId: draft.highlightWidgetId.trim() || null,
        summonEdge: draft.summonEdge || null,
        routeToAcpSession: draft.acpRouteEnabled
          ? {
              enabled: true,
              targetSessionId: acpTargetSessionId,
              promptTemplate: acpPromptTemplate,
            }
          : acpTargetSessionId || draft.acpPromptTemplate.trim()
            ? {
                enabled: false,
                targetSessionId: acpTargetSessionId,
                promptTemplate: draft.acpPromptTemplate.trim(),
              }
            : null,
      },
      sourceWidgetId: draft.sourceWidgetId,
      createdAt: 0,
      updatedAt: 0,
    },
  };
}

function formatHistoryTime(ts: number, locale?: ResolvedLocale): string {
  if (!ts) return '--:--:--';
  try {
    return new Date(ts).toLocaleTimeString(locale ?? [], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return String(ts);
  }
}

export const NotificationsSettingsTab: React.FC<NotificationsSettingsTabProps> = ({
  bundles,
  acpSessions = [],
  rules,
  settings,
  history,
  acpRoutingHistory = [],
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
  onMarkHistoryRead,
  onClearHistory,
  onClearRoutingHistory,
  onRefreshData,
  onFocusWidget,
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

  const localizedHistory = useMemo(
    () => history.map((h) => localizePreviewSeedHistoryEntry(h, resolvedLocale)),
    [history, resolvedLocale],
  );

  const widgetPresets = useMemo(() => {
    const items: Array<{ widgetId: string; widgetName: string; preset: NonNullable<WidgetBundleDto['package']['manifest']['notificationPresets']>[number] }> = [];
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

  const unreadCount = useMemo(
    () => localizedHistory.filter((h) => !h.read).length,
    [localizedHistory],
  );
  const enabledCount = useMemo(
    () => localizedRules.filter((r) => r.enabled).length,
    [localizedRules],
  );
  const quietHours = settings.quietHours ?? {
    enabled: false,
    startHhmm: '23:00',
    endHhmm: '08:00',
  };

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

  const handleEnablePreset = async (widgetId: string, preset: (typeof widgetPresets)[number]['preset']) => {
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
      <OsNotificationsSection
        settings={settings}
        permissionInfo={osNotificationPermission}
        onUpdateSettings={onUpdateSettings}
        onRequestPermission={onRequestOsPermission}
        onSendTestNotification={onSendTestOsNotification}
        developerMode={isDevMode}
      />

      <div className="settings-section-box">
        <div className="setting-row-between">
          <div className="token-inspector-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span>{isDevMode ? nt.sectionTitleDev : nt.sectionTitle}</span>
            <InfoTip text={nt.sectionInfoTip} />
          </div>
          <div className="btn-row">
            {settings.autoRoutingPaused && (
              <span className="hotkey-status-pill warn">{nt.routingPausedStatus}</span>
            )}
            <span className={`hotkey-status-pill ${settings.notificationsMuted ? 'warn' : 'ok'}`}>
              {settings.notificationsMuted
                ? nt.mutedStatus
                : nt.activeStatus(enabledCount, rules.length)}
            </span>
          </div>
        </div>

        <p className="modal-hint">
          {isDevMode ? (
            <>
              {nt.engineDescPrefix}
              <code>core-bus</code>
              {nt.engineDescBody}
            </>
          ) : (
            nt.engineDesc
          )}
        </p>

        <label className="setting-toggle-row">
          <div className="setting-toggle-copy">
            <div className="setting-toggle-title">
              {isDevMode ? nt.globalMuteTitleDev : nt.globalMuteTitle}
              {settings.notificationsMuted && (
                <span className="theme-active-pill">{nt.mutedPill}</span>
              )}
            </div>
            <div className="setting-toggle-desc">{nt.globalMuteDesc}</div>
          </div>
          <input
            type="checkbox"
            data-testid="notif-global-mute-switch"
            className="setting-switch"
            aria-label={nt.globalMuteAria}
            checked={settings.notificationsMuted}
            onChange={(e) =>
              void onUpdateSettings({
                ...settings,
                notificationsMuted: e.target.checked,
              })
            }
          />
        </label>

        <label className="setting-toggle-row">
          <div className="setting-toggle-copy">
            <div className="setting-toggle-title">
              {isDevMode ? nt.routingPauseTitleDev : nt.routingPauseTitle}
              {settings.autoRoutingPaused && (
                <span className="theme-active-pill">{nt.routingPausePill}</span>
              )}
            </div>
            <div className="setting-toggle-desc">{nt.routingPauseDesc}</div>
          </div>
          <input
            type="checkbox"
            data-testid="notif-auto-routing-pause-switch"
            className="setting-switch"
            aria-label={nt.routingPauseAria}
            checked={Boolean(settings.autoRoutingPaused)}
            onChange={(e) =>
              void onUpdateSettings({
                ...settings,
                autoRoutingPaused: e.target.checked,
              })
            }
          />
        </label>

        <div className="notif-quiet-row">
          <label className="edge-mini-check">
            <input
              type="checkbox"
              aria-label={nt.quietHoursEnableAria}
              checked={quietHours.enabled}
              onChange={(e) =>
                void onUpdateSettings({
                  ...settings,
                  quietHours: {
                    ...quietHours,
                    enabled: e.target.checked,
                  },
                })
              }
            />
            <span>{nt.quietHoursLabel}</span>
          </label>
          <div className="notif-quiet-inputs">
            <input
              type="time"
              aria-label={nt.quietHoursStartAria}
              value={quietHours.startHhmm}
              disabled={!quietHours.enabled}
              onChange={(e) =>
                void onUpdateSettings({
                  ...settings,
                  quietHours: { ...quietHours, startHhmm: e.target.value },
                })
              }
            />
            <span>{nt.quietHoursTo}</span>
            <input
              type="time"
              aria-label={nt.quietHoursEndAria}
              value={quietHours.endHhmm}
              disabled={!quietHours.enabled}
              onChange={(e) =>
                void onUpdateSettings({
                  ...settings,
                  quietHours: { ...quietHours, endHhmm: e.target.value },
                })
              }
            />
          </div>
        </div>
      </div>

      {topicFilter && (
        <div className="notif-filter-banner" data-testid="notif-topic-filter-banner">
          <div>
            <strong>{nt.widgetFilterTitle(filteredWidgetName)}</strong>
            <div className="modal-subtitle">
              {nt.subscribedTopicsPrefix}
              {topicFilter.topics.length > 0 ? topicFilter.topics.join(', ') : nt.noDeclaredTopics}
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

      {widgetPresets.length > 0 && (
        <div className="settings-section-box" data-testid="notif-presets-box">
          <div className="setting-row-between">
            <div className="token-inspector-title">
              {isDevMode ? nt.presetsTitleDev : nt.presetsTitle}
            </div>
          </div>
          <div className="notif-preset-list">
            {widgetPresets.map(({ widgetId, widgetName, preset }) => {
              const installed = isPresetInstalled(localizedRules, widgetId, preset);
              return (
                <div key={`${widgetId}:${preset.id}`} className="notif-preset-row">
                  <div className="notif-preset-copy">
                    <div className="notif-rule-title-row">
                      <strong>{preset.name}</strong>
                      {isDevMode && <code className="canvas-row-id">{preset.topic}</code>}
                      <span className="gallery-meta-chip">{widgetName}</span>
                    </div>
                    <div className="notif-rule-meta">
                      {preset.description ||
                        formatConditionSummary(preset.conditions, preset.matchMode, resolvedLocale)}
                      {preset.forSec > 0 ? nt.durationSuffix(preset.forSec) : ''}
                      {preset.cooldownSec > 0 ? nt.cooldownSuffix(preset.cooldownSec) : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    className={installed ? 'ghost-btn' : 'primary-btn'}
                    disabled={busy || installed}
                    onClick={() => void handleEnablePreset(widgetId, preset)}
                  >
                    {installed ? nt.enabledPill : nt.enablePresetBtn}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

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
          <form
            className="notif-editor-card"
            onSubmit={(e) => void handleSubmitEditor(e)}
            data-testid="notif-rule-editor"
          >
            <div className="setting-row-between">
              <strong>{editorDraft.id ? nt.editRuleHeader : nt.newRuleHeader}</strong>
              <button
                type="button"
                className="ghost-btn"
                onClick={() => {
                  setEditorDraft(null);
                  setEditorError(null);
                }}
              >
                {nt.collapseBtn}
              </button>
            </div>

            <div className="notif-form-grid">
              <label className="edge-control-field">
                <span className="edge-control-label">{nt.ruleNameLabel}</span>
                <input
                  data-testid="notif-rule-name-input"
                  value={editorDraft.name}
                  onChange={(e) =>
                    setEditorDraft((prev) => (prev ? { ...prev, name: e.target.value } : prev))
                  }
                  placeholder={nt.ruleNamePlaceholder}
                  aria-label={nt.ruleNameLabel}
                />
              </label>

              <label className="edge-control-field">
                <span className="edge-control-label">{nt.topicLabel}</span>
                <input
                  data-testid="notif-rule-topic-input"
                  list="ph-discovered-topics"
                  value={editorDraft.topic}
                  onChange={(e) =>
                    setEditorDraft((prev) => (prev ? { ...prev, topic: e.target.value } : prev))
                  }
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
                  className={`chip-btn ${editorDraft.topic === topicItem.topic ? 'chip-btn-active' : ''}`}
                  onClick={() =>
                    setEditorDraft((prev) => (prev ? { ...prev, topic: topicItem.topic } : prev))
                  }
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
                className={`chip-btn ${editorDraft.topic === 'alerts.*' ? 'chip-btn-active' : ''}`}
                onClick={() =>
                  setEditorDraft((prev) => (prev ? { ...prev, topic: 'alerts.*' } : prev))
                }
              >
                alerts.*
              </button>
            </div>

            <div className="setting-row-between">
              <span className="edge-control-label">
                {isDevMode ? nt.conditionsLabelDev : nt.conditionsLabel}
              </span>
              <div className="btn-row">
                <select
                  className="edge-select"
                  aria-label={nt.matchModeAria}
                  value={editorDraft.matchMode}
                  onChange={(e) =>
                    setEditorDraft((prev) =>
                      prev ? { ...prev, matchMode: e.target.value as ConditionMatchMode } : prev,
                    )
                  }
                >
                  <option value="all">{nt.matchAllOption}</option>
                  <option value="any">{nt.matchAnyOption}</option>
                </select>
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() =>
                    setEditorDraft((prev) =>
                      prev
                        ? {
                            ...prev,
                            conditions: [
                              ...prev.conditions,
                              { path: 'status', op: 'eq', rawValue: 'error' },
                            ],
                          }
                        : prev,
                    )
                  }
                >
                  {nt.addConditionBtn}
                </button>
              </div>
            </div>

            {editorDraft.conditions.length === 0 ? (
              <div className="schema-empty">{nt.noConditionsHint}</div>
            ) : (
              <div className="notif-conditions-list">
                {editorDraft.conditions.map((cond, idx) => (
                  <div key={idx} className="notif-condition-row">
                    <input
                      value={cond.path}
                      onChange={(e) =>
                        setEditorDraft((prev) => {
                          if (!prev) return prev;
                          const next = [...prev.conditions];
                          next[idx] = { ...next[idx], path: e.target.value };
                          return { ...prev, conditions: next };
                        })
                      }
                      placeholder={isDevMode ? nt.pathPlaceholderDev : nt.pathPlaceholder}
                      aria-label={nt.pathAria(idx + 1)}
                    />
                    <select
                      className="edge-select"
                      aria-label={nt.opAria(idx + 1)}
                      value={cond.op}
                      onChange={(e) =>
                        setEditorDraft((prev) => {
                          if (!prev) return prev;
                          const next = [...prev.conditions];
                          next[idx] = {
                            ...next[idx],
                            op: e.target.value as ConditionOperator,
                          };
                          return { ...prev, conditions: next };
                        })
                      }
                    >
                      {operatorOptions.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <input
                      value={cond.rawValue}
                      disabled={cond.op === 'exists' && cond.rawValue === ''}
                      onChange={(e) =>
                        setEditorDraft((prev) => {
                          if (!prev) return prev;
                          const next = [...prev.conditions];
                          next[idx] = { ...next[idx], rawValue: e.target.value };
                          return { ...prev, conditions: next };
                        })
                      }
                      placeholder={cond.op === 'exists' ? nt.existsPlaceholder : nt.valuePlaceholder}
                      aria-label={nt.valueAria(idx + 1)}
                    />
                    <button
                      type="button"
                      className="danger-btn"
                      onClick={() =>
                        setEditorDraft((prev) =>
                          prev
                            ? {
                                ...prev,
                                conditions: prev.conditions.filter((_, i) => i !== idx),
                              }
                            : prev,
                        )
                      }
                    >
                      {t.common.delete}
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="notif-form-grid">
              <label className="edge-control-field">
                <span className="edge-control-label">
                  {isDevMode ? nt.forSecLabelDev : nt.forSecLabel}
                </span>
                <input
                  type="number"
                  min={0}
                  value={editorDraft.forSec}
                  onChange={(e) =>
                    setEditorDraft((prev) => (prev ? { ...prev, forSec: e.target.value } : prev))
                  }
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
                  value={editorDraft.cooldownSec}
                  onChange={(e) =>
                    setEditorDraft((prev) =>
                      prev ? { ...prev, cooldownSec: e.target.value } : prev,
                    )
                  }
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
                  value={editorDraft.dedupKeyTemplate}
                  placeholder={nt.dedupKeyPlaceholder}
                  onChange={(e) => {
                    const nextKey = e.target.value;
                    setEditorDraft((prev) => {
                      if (!prev) return prev;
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
                  value={editorDraft.dedupTtlSec}
                  onChange={(e) =>
                    setEditorDraft((prev) =>
                      prev ? { ...prev, dedupTtlSec: e.target.value } : prev,
                    )
                  }
                  aria-label={nt.dedupTtlAria}
                />
              </label>
            </div>

            <div className="notif-actions-config">
              <label className="edge-mini-check">
                <input
                  type="checkbox"
                  checked={editorDraft.osEnabled}
                  onChange={(e) =>
                    setEditorDraft((prev) =>
                      prev ? { ...prev, osEnabled: e.target.checked } : prev,
                    )
                  }
                />
                <span>{nt.osNotifyLabel}</span>
              </label>

              {editorDraft.osEnabled && (
                <div className="notif-form-grid">
                  <label className="edge-control-field">
                    <span className="edge-control-label">{nt.osTitleLabel}</span>
                    <input
                      data-testid="notif-os-title-input"
                      value={editorDraft.osTitle}
                      onChange={(e) =>
                        setEditorDraft((prev) =>
                          prev ? { ...prev, osTitle: e.target.value } : prev,
                        )
                      }
                      aria-label={nt.osTitleAria}
                    />
                  </label>
                  <label className="edge-control-field">
                    <span className="edge-control-label">{nt.osBodyLabel}</span>
                    <input
                      value={editorDraft.osBody}
                      onChange={(e) =>
                        setEditorDraft((prev) =>
                          prev ? { ...prev, osBody: e.target.value } : prev,
                        )
                      }
                      aria-label={nt.osBodyAria}
                    />
                  </label>
                </div>
              )}

              <div className="notif-form-grid">
                <label className="edge-control-field">
                  <span className="edge-control-label">{nt.highlightWidgetLabel}</span>
                  <select
                    className="edge-select"
                    aria-label={nt.highlightWidgetAria}
                    value={editorDraft.highlightWidgetId}
                    onChange={(e) =>
                      setEditorDraft((prev) =>
                        prev ? { ...prev, highlightWidgetId: e.target.value } : prev,
                      )
                    }
                  >
                    <option value="">{nt.noHighlightOption}</option>
                    {bundles.map((b) => (
                      <option key={b.package.manifest.id} value={b.package.manifest.id}>
                        {isDevMode
                          ? `${resolveWidgetName(b.package.manifest, resolvedLocale)} (${b.package.manifest.id})`
                          : resolveWidgetName(b.package.manifest, resolvedLocale)}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="edge-control-field">
                  <span className="edge-control-label">{nt.edgeSummonLabel}</span>
                  <select
                    className="edge-select"
                    aria-label={nt.edgeSummonAria}
                    value={editorDraft.summonEdge}
                    onChange={(e) =>
                      setEditorDraft((prev) =>
                        prev
                          ? { ...prev, summonEdge: e.target.value as '' | EdgeDirection }
                          : prev,
                      )
                    }
                  >
                    <option value="">{nt.noEdgeSummonOption}</option>
                    {EDGE_DIRECTIONS.map((dir) => (
                      <option key={dir} value={dir}>
                        {isDevMode
                          ? `${getEdgeDirectionMeta(dir, resolvedLocale).label} (${dir})`
                          : getEdgeDirectionMeta(dir, resolvedLocale).label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="edge-mini-check">
                <input
                  type="checkbox"
                  data-testid="notif-acp-route-checkbox"
                  checked={editorDraft.acpRouteEnabled}
                  onChange={(e) =>
                    setEditorDraft((prev) => {
                      if (!prev) return prev;
                      const nextEnabled = e.target.checked;
                      const firstAvailable = activeAcpSessions[0]?.sessionId ?? '';
                      return {
                        ...prev,
                        acpRouteEnabled: nextEnabled,
                        acpTargetSessionId:
                          nextEnabled && !prev.acpTargetSessionId
                            ? firstAvailable
                            : prev.acpTargetSessionId,
                      };
                    })
                  }
                />
                <span>{isDevMode ? nt.acpRouteEnableLabelDev : nt.acpRouteEnableLabel}</span>
              </label>

              {editorDraft.acpRouteEnabled && (
                <div className="notif-acp-route-fields">
                  <label className="edge-control-field">
                    <span className="edge-control-label">{nt.acpTargetSessionLabel}</span>
                    <select
                      className="edge-select"
                      data-testid="notif-acp-target-session-select"
                      aria-label={nt.acpTargetSessionAria}
                      value={editorDraft.acpTargetSessionId}
                      onChange={(e) =>
                        setEditorDraft((prev) =>
                          prev ? { ...prev, acpTargetSessionId: e.target.value } : prev,
                        )
                      }
                    >
                      <option value="">
                        {activeAcpSessions.length === 0
                          ? nt.acpTargetNoSessionsOption
                          : nt.acpTargetSelectPlaceholder}
                      </option>
                      {editorDraft.acpTargetSessionId &&
                        !activeAcpSessions.some(
                          (s) => s.sessionId === editorDraft.acpTargetSessionId,
                        ) && (
                          <option value={editorDraft.acpTargetSessionId}>
                            {nt.acpTargetMissingOption(editorDraft.acpTargetSessionId)}
                          </option>
                        )}
                      {activeAcpSessions.map((s) => (
                        <option key={s.sessionId} value={s.sessionId}>
                          {acpSessionLabelById.get(s.sessionId) ?? s.sessionId}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="edge-control-field">
                    <span className="edge-control-label">
                      {isDevMode ? nt.acpPromptTemplateLabelDev : nt.acpPromptTemplateLabel}
                    </span>
                    <textarea
                      rows={2}
                      data-testid="notif-acp-prompt-input"
                      aria-label={nt.acpPromptTemplateAria}
                      placeholder={nt.acpPromptTemplatePlaceholder}
                      value={editorDraft.acpPromptTemplate}
                      onChange={(e) =>
                        setEditorDraft((prev) =>
                          prev ? { ...prev, acpPromptTemplate: e.target.value } : prev,
                        )
                      }
                    />
                  </label>
                </div>
              )}
            </div>

            {editorError && <div className="canvas-card-error">{editorError}</div>}

            <div className="modal-footer-actions">
              <button
                type="button"
                className="ghost-btn"
                disabled={busy}
                onClick={() => void handleTestDraft()}
              >
                {nt.testDraftBtn}
              </button>
              <div className="btn-row">
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() => {
                    setEditorDraft(null);
                    setEditorError(null);
                  }}
                >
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
        )}

        {visibleRules.length === 0 ? (
          <div className="schema-empty">
            {topicFilter
              ? nt.emptyFilteredRules(filteredWidgetName)
              : nt.emptyAllRules}
          </div>
        ) : (
          <div className="notif-rule-list">
            {visibleRules.map((rule) => {
              const targetWidgetName = rule.actions.highlightWidgetId
                ? widgetNameById.get(rule.actions.highlightWidgetId) ??
                  rule.actions.highlightWidgetId
                : null;
              return (
                <div
                  key={rule.id}
                  className={`notif-rule-card ${rule.enabled ? 'enabled' : 'disabled'}`}
                  data-rule-id={rule.id}
                >
                  <div className="notif-rule-header">
                    <div className="notif-rule-title-row">
                      <input
                        type="checkbox"
                        className="setting-switch"
                        aria-label={nt.enableRuleAria(rule.name)}
                        checked={rule.enabled}
                        onChange={(e) => void onToggleRule(rule.id, e.target.checked)}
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
                          if (
                            settings.autoRoutingPaused &&
                            rule.actions.routeToAcpSession?.enabled
                          ) {
                            onNotify(nt.pausedTestWarnToast);
                          } else if (settings.notificationsMuted) {
                            onNotify(nt.mutedTestWarnToast);
                          }
                          void onTestFireRule({ id: rule.id });
                        }}
                      >
                        {nt.testTriggerBtn}
                      </button>
                      <button
                        type="button"
                        className="ghost-btn"
                        onClick={() => {
                          setEditorError(null);
                          setEditorDraft(createDraftFromRule(rule, '', resolvedLocale));
                        }}
                      >
                        {t.common.edit}
                      </button>
                      <button
                        type="button"
                        className="danger-btn"
                        disabled={busy}
                        onClick={() => void onDeleteRule(rule.id)}
                      >
                        {t.common.delete}
                      </button>
                    </div>
                  </div>

                  <div className="notif-rule-meta">
                    <span>
                      {formatConditionSummary(rule.conditions, rule.matchMode, resolvedLocale)}
                    </span>
                    <span>{nt.durationSuffix(rule.forSec)}</span>
                    <span>{nt.cooldownSuffix(rule.cooldownSec)}</span>
                    {rule.dedupKeyTemplate && (
                      <span>{nt.dedupSuffix(rule.dedupTtlSec ?? 0)}</span>
                    )}
                  </div>

                  <div className="notif-action-tags">
                    {rule.actions.osNotification?.enabled && (
                      <span className="gallery-meta-chip">{nt.osNotifyChip}</span>
                    )}
                    {rule.actions.routeToAcpSession?.enabled && (
                      <span className="gallery-meta-chip">
                        {nt.acpRouteChip(
                          acpSessionLabelById.get(
                            rule.actions.routeToAcpSession.targetSessionId,
                          ) ??
                            nt.routeTargetMissingLabel(
                              rule.actions.routeToAcpSession.targetSessionId,
                            ),
                        )}
                      </span>
                    )}
                    {targetWidgetName && (
                      <span className="gallery-meta-chip">
                        {nt.highlightChip(targetWidgetName)}
                      </span>
                    )}
                    {rule.actions.summonEdge && (
                      <span className="gallery-meta-chip">
                        {getEdgeDirectionMeta(rule.actions.summonEdge, resolvedLocale).glyph}{' '}
                        {getEdgeDirectionMeta(rule.actions.summonEdge, resolvedLocale).label}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="settings-section-box" data-testid="notif-history-box">
        <div className="setting-row-between">
          <div className="token-inspector-title">
            {nt.historyTitle(localizedHistory.length)}
            {unreadCount > 0 && (
              <span className="theme-active-pill">{nt.unreadCountPill(unreadCount)}</span>
            )}
          </div>
          <div className="btn-row">
            <button
              type="button"
              data-testid="notif-mark-all-read-btn"
              className="ghost-btn"
              disabled={unreadCount === 0}
              onClick={() => void onMarkHistoryRead(undefined)}
            >
              {nt.markAllReadBtn}
            </button>
            <button
              type="button"
              data-testid="notif-clear-history-btn"
              className="danger-btn"
              disabled={localizedHistory.length === 0}
              onClick={() => void onClearHistory()}
            >
              {nt.clearHistoryBtn}
            </button>
          </div>
        </div>

        {localizedHistory.length === 0 ? (
          <div className="schema-empty">{nt.emptyHistory}</div>
        ) : (
          <div className="notif-history-list">
            {localizedHistory.map((entry) => (
              <div
                key={entry.id}
                className={`notif-history-row ${entry.read ? 'read' : 'unread'}`}
              >
                <div className="notif-history-top">
                  <div className="notif-rule-title-row">
                    {!entry.read && (
                      <span className="notif-unread-dot" aria-label={nt.unreadDotAria} />
                    )}
                    <strong>{entry.title}</strong>
                    {entry.isTest && <span className="theme-active-pill">{nt.testBadge}</span>}
                    {isDevMode && <code className="canvas-row-id">{entry.topic}</code>}
                  </div>
                  <span className="schema-feed-meta">
                    {formatHistoryTime(entry.firedAt, resolvedLocale)}
                  </span>
                </div>

                <div className="notif-history-body">{entry.body}</div>

                <div className="notif-history-footer">
                  <span className="notif-rule-meta">
                    {nt.rulePrefix(entry.ruleName)}
                    {entry.payloadPreview ? ` · ${entry.payloadPreview}` : ''}
                  </span>
                  <div className="btn-row">
                    {!entry.read && (
                      <button
                        type="button"
                        className="ghost-btn"
                        onClick={() => void onMarkHistoryRead(entry.id)}
                      >
                        {nt.markReadBtn}
                      </button>
                    )}
                    {entry.highlightWidgetId && (
                      <button
                        type="button"
                        className="ghost-btn"
                        onClick={() => onFocusWidget(entry.highlightWidgetId!)}
                      >
                        {nt.focusWidgetBtn}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="settings-section-box" data-testid="notif-routing-history-box">
        <div className="setting-row-between">
          <div className="token-inspector-title">
            {nt.routingHistoryTitle(acpRoutingHistory.length)}
          </div>
          <div className="btn-row">
            <button
              type="button"
              data-testid="notif-clear-routing-history-btn"
              className="danger-btn"
              disabled={acpRoutingHistory.length === 0}
              onClick={() => void onClearRoutingHistory?.()}
            >
              {nt.clearRoutingHistoryBtn}
            </button>
          </div>
        </div>

        {acpRoutingHistory.length === 0 ? (
          <div className="schema-empty">{nt.emptyRoutingHistory}</div>
        ) : (
          <div className="notif-history-list">
            {acpRoutingHistory.map((entry) => {
              const targetLabel =
                entry.targetSessionLabel ||
                acpSessionLabelById.get(entry.targetSessionId) ||
                nt.routeTargetMissingLabel(entry.targetSessionId);
              return (
                <div
                  key={entry.id}
                  className={`notif-history-row notif-routing-row status-${entry.status}`}
                  data-routing-status={entry.status}
                >
                  <div className="notif-history-top">
                    <div className="notif-rule-title-row">
                      <span className={`routing-status-pill is-${entry.status}`}>
                        {nt.routingStatusLabels[entry.status]}
                      </span>
                      <strong>{entry.ruleName}</strong>
                      <span className="gallery-meta-chip">{targetLabel}</span>
                      {entry.dedupKey && (
                        <span className="gallery-meta-chip">{nt.dedupKeyChip(entry.dedupKey)}</span>
                      )}
                      {isDevMode && <code className="canvas-row-id">{entry.topic}</code>}
                    </div>
                    <span className="schema-feed-meta">
                      {formatHistoryTime(entry.routedAt, resolvedLocale)}
                    </span>
                  </div>

                  {entry.renderedPromptPreview && (
                    <div className="notif-history-body">{entry.renderedPromptPreview}</div>
                  )}

                  {entry.errorMessage && (
                    <div className="canvas-card-error">{entry.errorMessage}</div>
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
