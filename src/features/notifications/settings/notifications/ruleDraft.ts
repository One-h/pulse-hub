import {
  DEFAULT_ACP_PROMPT_TEMPLATE,
  formatConditionInputValue,
  parseConditionInputValue,
  type NotificationTopicFilter,
} from '../../model/notificationRules';
import type {
  AcpSessionCardRecord,
  ConditionMatchMode,
  ConditionOperator,
  EdgeDirection,
  NotificationCondition,
  NotificationRule,
  NotificationSettings,
  OsNotificationPermissionInfo,
  ScheduledTrigger,
  TopicSummary,
  WebhookDeliveryEntry,
  WebhookTarget,
  WebhookTestSendResult,
  WidgetBundle,
} from '@contracts';
import { getDictionary, type ResolvedLocale } from '@shared/i18n';

export type { NotificationTopicFilter };

export interface ConditionDraftRow {
  path: string;
  op: ConditionOperator;
  rawValue: string;
}

export interface RuleEditorDraft {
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
  acpIncludeBaseline: boolean;
  acpBaselineSeriesKey: string;
  webhookTargetIds: string[];
  sourceWidgetId: string | null;
}

export type WidgetNotificationPreset = NonNullable<
  WidgetBundle['package']['manifest']['notificationPresets']
>[number];

export interface WidgetNotificationPresetEntry {
  widgetId: string;
  widgetName: string;
  preset: WidgetNotificationPreset;
}

export interface NotificationsSettingsTabProps {
  bundles: WidgetBundle[];
  acpSessions?: AcpSessionCardRecord[];
  rules: NotificationRule[];
  scheduledTriggers?: ScheduledTrigger[];
  webhookTargets?: WebhookTarget[];
  webhookDeliveries?: WebhookDeliveryEntry[];
  settings: NotificationSettings;
  unreadCount?: number;
  busTopics: TopicSummary[];
  osNotificationPermission?: OsNotificationPermissionInfo | null;
  topicFilter: NotificationTopicFilter | null;
  onClearTopicFilter: () => void;
  onSaveRule: (rule: NotificationRule) => Promise<NotificationRule | null>;
  onToggleRule: (id: string, enabled: boolean) => Promise<void>;
  onDeleteRule: (id: string) => Promise<void>;
  onTestFireRule: (target: { id?: string; rule?: NotificationRule }) => Promise<void>;
  onSaveScheduledTrigger?: (trigger: ScheduledTrigger) => Promise<ScheduledTrigger | null>;
  onToggleScheduledTrigger?: (id: string, enabled: boolean) => Promise<void>;
  onDeleteScheduledTrigger?: (id: string) => Promise<void>;
  onTestFireScheduledTrigger?: (target: { id?: string; trigger?: ScheduledTrigger }) => Promise<void>;
  onSaveWebhookTarget?: (target: WebhookTarget) => Promise<WebhookTarget | null>;
  onToggleWebhookTarget?: (id: string, enabled: boolean) => Promise<void>;
  onDeleteWebhookTarget?: (id: string) => Promise<void>;
  onTestSendWebhookTarget?: (target: {
    id?: string;
    target?: WebhookTarget;
  }) => Promise<WebhookTestSendResult | null>;
  onClearWebhookDeliveries?: () => Promise<void>;
  onUpdateSettings: (next: NotificationSettings) => Promise<void>;
  onRequestOsPermission?: () => Promise<void>;
  onSendTestOsNotification?: () => Promise<void>;
  onRefreshData: () => Promise<void>;
  onOpenNotificationCenter?: () => void;
  developerMode?: boolean;
  onNotify: (msg: string) => void;
}

export function createDraftFromRule(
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
      acpIncludeBaseline: false,
      acpBaselineSeriesKey: '',
      webhookTargetIds: [],
      sourceWidgetId: null,
    };
  }
  const actions = rule.actions ?? {};
  return {
    id: rule.id ?? '',
    name: rule.name,
    enabled: rule.enabled ?? true,
    topic: rule.topic,
    matchMode: rule.matchMode ?? 'all',
    conditions: (rule.conditions ?? []).map((c) => ({
      path: c.path,
      op: c.op,
      rawValue: formatConditionInputValue(
        c.op === 'exists' && c.value === undefined ? true : c.value,
      ),
    })),
    forSec: String(rule.forSec ?? 0),
    cooldownSec: String(rule.cooldownSec ?? 300),
    dedupKeyTemplate: rule.dedupKeyTemplate ?? '',
    dedupTtlSec: String(rule.dedupTtlSec ?? 0),
    osEnabled: actions.osNotification?.enabled ?? false,
    osTitle: actions.osNotification?.title ?? rule.name,
    osBody: actions.osNotification?.body ?? '',
    highlightWidgetId: actions.highlightWidgetId ?? '',
    summonEdge: actions.summonEdge ?? '',
    acpRouteEnabled: actions.routeToAcpSession?.enabled ?? false,
    acpTargetSessionId: actions.routeToAcpSession?.targetSessionId ?? '',
    acpPromptTemplate:
      actions.routeToAcpSession?.promptTemplate ?? nt.acpPromptTemplatePlaceholder,
    acpIncludeBaseline: Boolean(actions.routeToAcpSession?.includePreviousBaseline),
    acpBaselineSeriesKey: actions.routeToAcpSession?.baselineSeriesKey ?? '',
    webhookTargetIds: [...(actions.webhookTargetIds ?? [])],
    sourceWidgetId: rule.sourceWidgetId ?? null,
  };
}

export function draftToRule(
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
              includePreviousBaseline: draft.acpIncludeBaseline,
              baselineSeriesKey: draft.acpBaselineSeriesKey.trim() || null,
            }
          : acpTargetSessionId ||
              draft.acpPromptTemplate.trim() ||
              draft.acpIncludeBaseline ||
              draft.acpBaselineSeriesKey.trim()
            ? {
                enabled: false,
                targetSessionId: acpTargetSessionId,
                promptTemplate: draft.acpPromptTemplate.trim(),
                includePreviousBaseline: draft.acpIncludeBaseline,
                baselineSeriesKey: draft.acpBaselineSeriesKey.trim() || null,
              }
            : null,
        webhookTargetIds: draft.webhookTargetIds
          .map((item) => item.trim())
          .filter((item, idx, arr) => item.length > 0 && arr.indexOf(item) === idx),
      },
      sourceWidgetId: draft.sourceWidgetId,
      createdAt: 0,
      updatedAt: 0,
    },
  };
}
