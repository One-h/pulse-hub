import {
  HUB_TOPICS,
  isHubNotificationTopic,
  isHubTopic,
  type AcpRouteDispatchEvent,
  type AcpRoutingHistoryEntry,
  type ArtifactAcpFeedbackProposal,
  type ArtifactLiveProposal,
  type BusEvent,
  type HubBusEvent,
  type NotificationCondition,
  type NotificationHistoryEntry,
  type NotificationRule,
  type NotificationSettings,
  type NotificationTriggerEvent,
  type OsNotificationPermissionInfo,
  type OsNotificationPermissionState,
  type OsNotificationTestResult,
  type RouteToAcpSessionAction,
  type TopicSummary,
  type WidgetBundle,
  type WidgetPackage,
} from '@contracts';
import { getDictionary, type ResolvedLocale } from '@shared/i18n';
import { previewLoadBaselineContextForSchedule } from './previewSeriesHandlers';
import {
  emitPreviewAcpRoutingUpdated,
  emitPreviewBusEvent,
  emitPreviewHostEvent,
  emitPreviewNotificationFired,
} from './previewEventBridge';
import { HOST_EVENT_NAMES } from '@platform/api/transport';

const MAX_HISTORY = 100;
const DEFAULT_ACP_PROMPT_TEMPLATE = '[{{topic}}] {{payload}}';
const ARTIFACT_FEEDBACK_RULE_ID_PREFIX = 'artifact-fb:';
const DEFAULT_ACP_FEEDBACK_COOLDOWN_SEC = 60;

const PREVIEW_RULES_KEY = 'pulse-hub:preview:notification-rules';
const PREVIEW_SETTINGS_KEY = 'pulse-hub:preview:notification-settings';
const PREVIEW_HISTORY_KEY = 'pulse-hub:preview:notification-history';
const PREVIEW_DEDUP_KEY = 'pulse-hub:preview:notification-dedup';
const PREVIEW_ROUTING_HISTORY_KEY = 'pulse-hub:preview:acp-routing-history';
const PREVIEW_SEEDED_KEY = 'pulse-hub:preview:notifications-seeded';

const DEFAULT_SETTINGS: NotificationSettings = {
  notificationsMuted: false,
  quietHours: { enabled: false, startHhmm: '23:00', endHhmm: '08:00' },
  autoRoutingPaused: false,
  osNotifyOnHitlAsk: true,
  osNotifyOnAcpPermission: true,
  osNotifyOnAcpComplete: true,
  osNotifyOnlyWhenUnfocused: true,
  awayLongTaskEnabled: true,
  awayLongTaskThresholdSec: 60,
  awayApprovalTimeoutEnabled: true,
  awayApprovalTimeoutThresholdSec: 180,
};

interface InternalRuleRuntime {
  pendingSince: Record<string, number>;
  lastFiredAt: Record<string, number>;
  dedupExpiresAt: Record<string, number>;
}

const ruleRuntime: InternalRuleRuntime = {
  pendingSince: {},
  lastFiredAt: {},
  dedupExpiresAt: {},
};

const recentTopics = new Map<string, TopicSummary>();

export type PreviewAcpRouteHandler = (dispatch: AcpRouteDispatchEvent) => Promise<{
  ok: boolean;
  sessionLabel?: string;
  error?: string;
}>;

let acpRouteHandler: PreviewAcpRouteHandler | null = null;

export function registerPreviewAcpRouteHandler(handler: PreviewAcpRouteHandler): void {
  acpRouteHandler = handler;
}

export function recordPreviewTopicEvent(event: BusEvent): void {
  if (!event.topic || isHubTopic(event.topic)) return;
  const prev = recentTopics.get(event.topic);
  recentTopics.set(event.topic, {
    topic: event.topic,
    sampleCount: (prev?.sampleCount ?? 0) + 1,
    lastTs: Math.max(prev?.lastTs ?? 0, event.ts || Date.now()),
  });
}

function defaultPreviewRules(locale?: ResolvedLocale): NotificationRule[] {
  const now = Date.now();
  const nr = getDictionary(locale).notificationRules;
  return [
    {
      id: 'preview-rule-cpu-high',
      name: nr.defaultCpuRuleName,
      enabled: true,
      topic: 'system.pulse',
      matchMode: 'all',
      conditions: [{ path: 'cpuPercent', op: 'gt', value: 80 }],
      forSec: 0,
      cooldownSec: 180,
      actions: {
        osNotification: {
          enabled: true,
          title: nr.defaultCpuOsTitle,
          body: nr.defaultCpuOsBody,
        },
        highlightWidgetId: 'com.pulsehub.pulse-radar',
        summonEdge: null,
      },
      sourceWidgetId: 'com.pulsehub.pulse-radar',
      createdAt: now - 3600_000,
      updatedAt: now - 3600_000,
    },
    {
      id: 'preview-rule-alerts-wildcard',
      name: nr.defaultWebhookRuleName,
      enabled: false,
      topic: 'alerts.*',
      matchMode: 'any',
      conditions: [
        { path: 'severity', op: 'eq', value: 'warning' },
        { path: 'severity', op: 'eq', value: 'error' },
      ],
      forSec: 0,
      cooldownSec: 60,
      actions: {
        osNotification: {
          enabled: true,
          title: nr.defaultWebhookOsTitle,
          body: '{{detail}}',
        },
        highlightWidgetId: 'com.pulsehub.webhook-alerts',
        summonEdge: 'right',
      },
      sourceWidgetId: 'com.pulsehub.webhook-alerts',
      createdAt: now - 1800_000,
      updatedAt: now - 1800_000,
    },
  ];
}

function defaultPreviewHistory(locale?: ResolvedLocale): NotificationHistoryEntry[] {
  const now = Date.now();
  const nr = getDictionary(locale).notificationRules;
  return [
    {
      id: 'preview-hist-1',
      ruleId: 'preview-rule-cpu-high',
      ruleName: nr.defaultCpuRuleName,
      topic: 'system.pulse',
      title: nr.sampleHistoryTitle,
      body: nr.sampleHistoryBody,
      highlightWidgetId: 'com.pulsehub.pulse-radar',
      summonEdge: null,
      payloadPreview: '{"cpuPercent":92.4,"status":"error"}',
      read: true,
      isTest: false,
      firedAt: now - 420_000,
    },
  ];
}

function ensurePreviewSeeded(): void {
  if (typeof window === 'undefined') return;
  try {
    if (window.localStorage.getItem(PREVIEW_SEEDED_KEY)) return;
    window.localStorage.setItem(PREVIEW_SEEDED_KEY, '1');
    if (!window.localStorage.getItem(PREVIEW_RULES_KEY)) {
      window.localStorage.setItem(PREVIEW_RULES_KEY, JSON.stringify(defaultPreviewRules()));
    }
    if (!window.localStorage.getItem(PREVIEW_HISTORY_KEY)) {
      window.localStorage.setItem(PREVIEW_HISTORY_KEY, JSON.stringify(defaultPreviewHistory()));
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function loadPreviewRules(): NotificationRule[] {
  if (typeof window === 'undefined') return defaultPreviewRules();
  ensurePreviewSeeded();
  try {
    const raw = window.localStorage.getItem(PREVIEW_RULES_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed as NotificationRule[];
    }
  } catch {
    // Ignore malformed preview data
  }
  return defaultPreviewRules();
}

export function savePreviewRules(rules: NotificationRule[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREVIEW_SEEDED_KEY, '1');
    window.localStorage.setItem(PREVIEW_RULES_KEY, JSON.stringify(rules));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadPreviewNotifSettings(): NotificationSettings {
  if (typeof window === 'undefined') return { ...DEFAULT_SETTINGS };
  try {
    const raw = window.localStorage.getItem(PREVIEW_SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<NotificationSettings>;
      return {
        notificationsMuted: Boolean(parsed.notificationsMuted),
        quietHours: parsed.quietHours ?? DEFAULT_SETTINGS.quietHours,
        autoRoutingPaused: Boolean(parsed.autoRoutingPaused),
        osNotifyOnHitlAsk: parsed.osNotifyOnHitlAsk ?? true,
        osNotifyOnAcpPermission: parsed.osNotifyOnAcpPermission ?? true,
        osNotifyOnAcpComplete: parsed.osNotifyOnAcpComplete ?? true,
        osNotifyOnlyWhenUnfocused: parsed.osNotifyOnlyWhenUnfocused ?? true,
        awayLongTaskEnabled: parsed.awayLongTaskEnabled ?? true,
        awayLongTaskThresholdSec: parsed.awayLongTaskThresholdSec ?? 60,
        awayApprovalTimeoutEnabled: parsed.awayApprovalTimeoutEnabled ?? true,
        awayApprovalTimeoutThresholdSec: parsed.awayApprovalTimeoutThresholdSec ?? 180,
      };
    }
  } catch {
    // Ignore malformed preview data
  }
  return {
    ...DEFAULT_SETTINGS,
    quietHours: { ...DEFAULT_SETTINGS.quietHours! },
  };
}

export function savePreviewNotifSettings(settings: NotificationSettings): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREVIEW_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadPreviewNotifHistory(): NotificationHistoryEntry[] {
  if (typeof window === 'undefined') return defaultPreviewHistory();
  ensurePreviewSeeded();
  try {
    const raw = window.localStorage.getItem(PREVIEW_HISTORY_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed as NotificationHistoryEntry[];
    }
  } catch {
    // Ignore malformed preview data
  }
  return [];
}

export function savePreviewNotifHistory(entries: NotificationHistoryEntry[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREVIEW_SEEDED_KEY, '1');
    window.localStorage.setItem(PREVIEW_HISTORY_KEY, JSON.stringify(entries.slice(0, MAX_HISTORY)));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadPreviewRoutingHistory(): AcpRoutingHistoryEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(PREVIEW_ROUTING_HISTORY_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AcpRoutingHistoryEntry[]) : [];
  } catch {
    return [];
  }
}

export function savePreviewRoutingHistory(entries: readonly AcpRoutingHistoryEntry[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      PREVIEW_ROUTING_HISTORY_KEY,
      JSON.stringify(entries.slice(0, MAX_HISTORY)),
    );
  } catch {
    // Ignore storage quota errors
  }
}

function loadDedupMap(nowMs = Date.now()): Record<string, number> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(PREVIEW_DEDUP_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'number' && v > nowMs) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function saveDedupMap(map: Record<string, number>, nowMs = Date.now()): void {
  if (typeof window === 'undefined') return;
  try {
    const pruned: Record<string, number> = {};
    for (const [k, v] of Object.entries(map)) {
      if (typeof v === 'number' && v > nowMs) {
        pruned[k] = v;
      }
    }
    window.localStorage.setItem(PREVIEW_DEDUP_KEY, JSON.stringify(pruned));
  } catch {
    // Ignore storage quota errors
  }
}

function clearDedupForRule(ruleId: string): void {
  const existing = loadDedupMap();
  const prefix = `${ruleId}\u0000`;
  let changed = false;
  for (const key of Object.keys(existing)) {
    if (key.startsWith(prefix)) {
      delete existing[key];
      changed = true;
    }
  }
  if (changed) {
    saveDedupMap(existing);
  }
}

function topicMatchesPattern(pattern: string, topic: string): boolean {
  const p = pattern.trim();
  const t = topic.trim();
  if (!p || !t) return false;
  if (isHubNotificationTopic(t)) return false;
  if (isHubTopic(t) && !isHubTopic(p)) return false;
  const escaped = p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`).test(t);
}

function extractJsonPath(payload: unknown, rawPath: string): unknown {
  let clean = rawPath.trim();
  if (clean.startsWith('$.')) clean = clean.slice(2);
  else if (clean.startsWith('$')) clean = clean.slice(1).replace(/^\./, '');
  if (!clean) return undefined;

  const segments: Array<string | number> = [];
  for (const dotPart of clean.split('.')) {
    if (!dotPart) return undefined;
    let rem = dotPart;
    while (rem.length > 0) {
      const open = rem.indexOf('[');
      if (open >= 0) {
        const prefix = rem.slice(0, open);
        if (prefix) segments.push(prefix);
        const close = rem.indexOf(']', open + 1);
        if (close < 0) return undefined;
        const idx = Number(rem.slice(open + 1, close).trim());
        if (!Number.isInteger(idx) || idx < 0) return undefined;
        segments.push(idx);
        rem = rem.slice(close + 1);
      } else {
        segments.push(rem);
        break;
      }
    }
  }

  let cur: unknown = payload;
  for (const seg of segments) {
    if (typeof seg === 'number') {
      if (!Array.isArray(cur) || seg >= cur.length) return undefined;
      cur = cur[seg];
    } else if (Array.isArray(cur) && /^\d+$/.test(seg)) {
      const idx = Number(seg);
      if (idx >= cur.length) return undefined;
      cur = cur[idx];
    } else if (cur && typeof cur === 'object') {
      const rec = cur as Record<string, unknown>;
      if (!(seg in rec)) return undefined;
      cur = rec[seg];
    } else {
      return undefined;
    }
  }
  return cur;
}

function evaluateCondition(event: BusEvent, cond: NotificationCondition): boolean {
  const actual =
    cond.path === '$topic'
      ? event.topic
      : cond.path === '$source'
        ? event.source
        : cond.path === '$ts'
          ? event.ts
          : extractJsonPath(event.payload, cond.path);

  if (cond.op === 'exists') {
    const exists = actual !== undefined && actual !== null;
    return cond.value === false ? !exists : exists;
  }
  if (actual === undefined) return false;
  if (cond.op === 'eq') return actual === cond.value;
  if (cond.op === 'neq') return actual !== cond.value;
  if (cond.op === 'contains') {
    if (typeof actual === 'string' && typeof cond.value === 'string') {
      return actual.includes(cond.value);
    }
    if (Array.isArray(actual)) {
      return actual.includes(cond.value);
    }
    return false;
  }
  const lhs = typeof actual === 'number' ? actual : Number(actual);
  const rhs = typeof cond.value === 'number' ? cond.value : Number(cond.value);
  if (!Number.isFinite(lhs) || !Number.isFinite(rhs)) return false;
  switch (cond.op) {
    case 'gt':
      return lhs > rhs;
    case 'gte':
      return lhs >= rhs;
    case 'lt':
      return lhs < rhs;
    case 'lte':
      return lhs <= rhs;
    default:
      return false;
  }
}

function isSensitiveKey(key: string): boolean {
  const lower = key.toLowerCase();
  return (
    lower.includes('secret') ||
    lower.includes('token') ||
    lower.includes('password') ||
    lower.includes('authorization') ||
    lower.includes('apikey') ||
    lower.includes('api_key') ||
    lower.includes('credential')
  );
}

function redactPayload(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => redactPayload(item));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = isSensitiveKey(k) ? '[REDACTED]' : redactPayload(v);
    }
    return out;
  }
  return value;
}

function interpolateTemplate(template: string, event: BusEvent): string {
  return template.replace(/\{\{([^}]+)\}\}/g, (_match, rawKey: string) => {
    const key = rawKey.trim();
    const extracted =
      key === '$topic'
        ? event.topic
        : key === '$source'
          ? event.source
          : key === '$ts'
            ? event.ts
            : key === '$payload'
              ? redactPayload(event.payload ?? {})
              : extractJsonPath(event.payload, key);
    const val =
      extracted !== undefined
        ? extracted
        : key === 'topic'
          ? event.topic
          : key === 'source'
            ? event.source
            : key === 'ts'
              ? event.ts
              : key === 'payload'
                ? redactPayload(event.payload ?? {})
                : undefined;
    if (val === undefined || val === null) return '';
    if (typeof val === 'object') return JSON.stringify(val);
    return String(val);
  });
}

function parseHhmmMinutes(raw: string): number | null {
  const clean = raw.trim();
  const match = /^(\d{1,2}):(\d{1,2})$/.exec(clean);
  if (!match) return null;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

function isInQuietHours(settings: NotificationSettings, nowMs: number): boolean {
  const qh = settings.quietHours;
  if (!qh?.enabled) return false;
  const start = parseHhmmMinutes(qh.startHhmm ?? '23:00');
  const end = parseHhmmMinutes(qh.endHhmm ?? '08:00');
  if (start === null || end === null || start === end) return false;
  const d = new Date(nowMs);
  const minuteOfDay = d.getHours() * 60 + d.getMinutes();
  return start < end
    ? minuteOfDay >= start && minuteOfDay < end
    : minuteOfDay >= start || minuteOfDay < end;
}

function resolveSourceWidgetId(rule: NotificationRule, event: BusEvent): string | null {
  if (rule.sourceWidgetId && rule.sourceWidgetId.trim()) {
    return rule.sourceWidgetId.trim();
  }
  const src = (event.source ?? '').trim();
  for (const prefix of ['widget:', 'action:']) {
    if (!src.startsWith(prefix)) continue;
    const rest = src.slice(prefix.length).trim();
    const first = rest.split(':')[0]?.trim();
    if (first) return first;
  }
  return null;
}

function resolveScheduleIdForPreviewEvent(event: BusEvent): string {
  const src = (event.source ?? '').trim();
  if (src.startsWith('schedule:')) {
    const id = src.slice('schedule:'.length).trim();
    if (id) return id;
  }
  const payload = event.payload as Record<string, unknown> | undefined;
  return typeof payload?.triggerId === 'string' ? payload.triggerId.trim() : '';
}

function renderAcpPrompt(action: RouteToAcpSessionAction, event: BusEvent): string {
  const tmpl = (action.promptTemplate ?? '').trim() || DEFAULT_ACP_PROMPT_TEMPLATE;
  const rendered = interpolateTemplate(tmpl, event);
  const base = rendered.trim() ? rendered : interpolateTemplate(DEFAULT_ACP_PROMPT_TEMPLATE, event);
  if (!action.includePreviousBaseline) return base;
  const scheduleId = resolveScheduleIdForPreviewEvent(event);
  const seriesKey = action.baselineSeriesKey?.trim() || null;
  if (!scheduleId && !seriesKey) return base;
  const baseline = previewLoadBaselineContextForSchedule(scheduleId, seriesKey);
  return baseline ? `${base}\n\n${baseline}` : base;
}

function truncatePrompt(raw: string, maxChars = 240): string {
  const clean = raw.trim();
  return clean.length <= maxChars ? clean : `${clean.slice(0, maxChars)}...`;
}

function buildTriggerAndHistory(
  rule: NotificationRule,
  event: BusEvent,
  firedAt: number,
  isTest: boolean,
): { trigger: NotificationTriggerEvent; history: NotificationHistoryEntry } {
  const historyId = `ntf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const actions = rule.actions ?? {};
  const os = actions.osNotification;
  const title = os ? interpolateTemplate(os.title, event) || rule.name : rule.name;
  const body = os
    ? interpolateTemplate(os.body, event)
    : getDictionary().notificationRules.topicMatchedFallback(event.topic);
  const payloadPreview = JSON.stringify(event.payload ?? {}).slice(0, 200);
  const ruleId = rule.id ?? '';
  const trigger: NotificationTriggerEvent = {
    historyId,
    ruleId,
    ruleName: rule.name,
    topic: event.topic,
    title,
    body,
    osNotification: os ? { enabled: os.enabled, title, body } : null,
    highlightWidgetId: actions.highlightWidgetId ?? null,
    summonEdge: actions.summonEdge ?? null,
    payloadPreview,
    isTest,
    firedAt,
  };
  const history: NotificationHistoryEntry = {
    id: historyId,
    ruleId,
    ruleName: rule.name,
    topic: event.topic,
    title,
    body,
    highlightWidgetId: actions.highlightWidgetId ?? null,
    summonEdge: actions.summonEdge ?? null,
    payloadPreview,
    read: false,
    isTest,
    firedAt,
  };
  return { trigger, history };
}

function buildAcpDispatchAndHistory(
  rule: NotificationRule,
  event: BusEvent,
  acp: RouteToAcpSessionAction,
  dedupKey: string | null,
  routedAt: number,
  isTest: boolean,
): { dispatch: AcpRouteDispatchEvent; history: AcpRoutingHistoryEntry } {
  const historyId = `rte-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const renderedPrompt = renderAcpPrompt(acp, event);
  const sourceWidgetId = resolveSourceWidgetId(rule, event);
  const ruleId = rule.id ?? '';
  const targetSessionId = (acp.targetSessionId ?? '').trim();
  const dispatch: AcpRouteDispatchEvent = {
    historyId,
    ruleId,
    ruleName: rule.name,
    topic: event.topic,
    sourceWidgetId,
    targetSessionId,
    dedupKey,
    renderedPrompt,
    isTest,
    routedAt,
  };
  const history: AcpRoutingHistoryEntry = {
    id: historyId,
    ruleId,
    ruleName: rule.name,
    topic: event.topic,
    sourceWidgetId,
    targetSessionId,
    targetSessionLabel: null,
    dedupKey,
    renderedPromptPreview: truncatePrompt(renderedPrompt),
    status: 'pending',
    errorMessage: null,
    routedAt,
  };
  return { dispatch, history };
}

function dispatchPreviewRoutes(
  dispatches: readonly AcpRouteDispatchEvent[],
  pendingEntries: readonly AcpRoutingHistoryEntry[],
  skippedEntries: readonly AcpRoutingHistoryEntry[],
): void {
  if (dispatches.length === 0 && pendingEntries.length === 0 && skippedEntries.length === 0) {
    return;
  }
  const existing = loadPreviewRoutingHistory();
  const merged = [
    ...pendingEntries.slice().reverse(),
    ...skippedEntries.slice().reverse(),
    ...existing,
  ].slice(0, MAX_HISTORY);
  savePreviewRoutingHistory(merged);
  for (const entry of [...skippedEntries, ...pendingEntries]) {
    emitPreviewAcpRoutingUpdated(entry);
  }

  for (const dispatch of dispatches) {
    const entry = pendingEntries.find((item) => item.id === dispatch.historyId);
    if (!acpRouteHandler) {
      if (entry) {
        const failed: AcpRoutingHistoryEntry = {
          ...entry,
          status: 'failed',
          errorMessage: getDictionary().notificationRules.routeFailedMissingTarget,
        };
        const updated = loadPreviewRoutingHistory().map((h) => (h.id === failed.id ? failed : h));
        savePreviewRoutingHistory(updated);
        emitPreviewAcpRoutingUpdated(failed);
      }
      continue;
    }

    void acpRouteHandler(dispatch).then((res) => {
      if (res.ok) {
        const routedEvent: HubBusEvent<typeof HUB_TOPICS.notificationRouted> = {
          topic: HUB_TOPICS.notificationRouted,
          payload: {
            historyId: dispatch.historyId,
            ruleId: dispatch.ruleId,
            ruleName: dispatch.ruleName,
            topic: dispatch.topic,
            sourceWidgetId: dispatch.sourceWidgetId ?? null,
            targetSessionId: dispatch.targetSessionId,
            targetSessionLabel: res.sessionLabel ?? null,
            isTest: Boolean(dispatch.isTest),
            routedAt: dispatch.routedAt,
          },
          ts: dispatch.routedAt,
          source: `rule:${dispatch.ruleId}`,
        };
        emitPreviewBusEvent(routedEvent);
      }
      if (!entry) return;
      const updatedEntry: AcpRoutingHistoryEntry = res.ok
        ? {
            ...entry,
            targetSessionLabel: res.sessionLabel ?? entry.targetSessionLabel ?? null,
            status: 'delivered',
            errorMessage: null,
          }
        : {
            ...entry,
            status: 'failed',
            errorMessage:
              res.error ?? getDictionary().notificationRules.routeFailedMissingTarget,
          };
      const updated = loadPreviewRoutingHistory().map((h) =>
        h.id === updatedEntry.id ? updatedEntry : h,
      );
      savePreviewRoutingHistory(updated);
      emitPreviewAcpRoutingUpdated(updatedEntry);
    });
  }
}

export function evaluatePreviewBusEventsAndEmit(events: readonly BusEvent[]): number {
  const rules = loadPreviewRules();
  const settings = loadPreviewNotifSettings();
  const allTriggers: NotificationTriggerEvent[] = [];
  const allHistory: NotificationHistoryEntry[] = [];
  const allDispatches: AcpRouteDispatchEvent[] = [];
  const allPending: AcpRoutingHistoryEntry[] = [];
  const allSkipped: AcpRoutingHistoryEntry[] = [];

  for (const event of events) {
    recordPreviewTopicEvent(event);
    if (!event.topic || isHubNotificationTopic(event.topic)) continue;
    const nowMs = event.ts > 0 ? event.ts : Date.now();
    ruleRuntime.dedupExpiresAt = {
      ...loadDedupMap(nowMs),
      ...ruleRuntime.dedupExpiresAt,
    };
    const alertSuppressed =
      Boolean(settings.notificationsMuted) || isInQuietHours(settings, nowMs);
    const routingPaused = Boolean(settings.autoRoutingPaused);

    for (const rule of rules) {
      const ruleId = rule.id ?? '';
      if (!rule.enabled) {
        delete ruleRuntime.pendingSince[ruleId];
        continue;
      }
      if (!topicMatchesPattern(rule.topic, event.topic)) continue;
      const conditions = rule.conditions ?? [];
      const matched =
        conditions.length === 0
          ? true
          : rule.matchMode === 'any'
            ? conditions.some((c) => evaluateCondition(event, c))
            : conditions.every((c) => evaluateCondition(event, c));
      if (!matched) {
        delete ruleRuntime.pendingSince[ruleId];
        continue;
      }
      const forSec = rule.forSec ?? 0;
      if (forSec > 0) {
        const start = ruleRuntime.pendingSince[ruleId] ?? nowMs;
        ruleRuntime.pendingSince[ruleId] = start;
        if (nowMs - start < forSec * 1000) continue;
      }
      const actions = rule.actions ?? {};
      const rawAcp = actions.routeToAcpSession;
      const acpAction =
        rawAcp && rawAcp.enabled && (rawAcp.targetSessionId ?? '').trim() ? rawAcp : null;
      const hasExplicitAlert =
        Boolean(actions.osNotification?.enabled) ||
        Boolean(actions.highlightWidgetId) ||
        Boolean(actions.summonEdge);
      const isLegacyAlertRule =
        !acpAction &&
        !actions.osNotification &&
        !actions.highlightWidgetId &&
        !actions.summonEdge;
      const willFireAlert = !alertSuppressed && (hasExplicitAlert || isLegacyAlertRule);
      const willFireAcp = !routingPaused && Boolean(acpAction);
      if (!willFireAlert && !willFireAcp) continue;

      const dedupTmpl = (rule.dedupKeyTemplate ?? '').trim();
      const dedupTtlSec = rule.dedupTtlSec ?? 0;
      const renderedDedup =
        dedupTmpl && dedupTtlSec > 0 ? interpolateTemplate(dedupTmpl, event).trim() : '';

      if (renderedDedup) {
        const composite = `${ruleId}\u0000${renderedDedup}`;
        const existingExpiry = ruleRuntime.dedupExpiresAt[composite];
        if (existingExpiry !== undefined && existingExpiry > nowMs) {
          if (willFireAcp && acpAction) {
            allSkipped.push({
              id: `rte-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              ruleId,
              ruleName: rule.name,
              topic: event.topic,
              sourceWidgetId: resolveSourceWidgetId(rule, event),
              targetSessionId: (acpAction.targetSessionId ?? '').trim(),
              targetSessionLabel: null,
              dedupKey: renderedDedup,
              renderedPromptPreview: truncatePrompt(renderAcpPrompt(acpAction, event)),
              status: 'dedup_skipped',
              errorMessage: null,
              routedAt: nowMs,
            });
          }
          continue;
        }
        if (existingExpiry !== undefined) {
          delete ruleRuntime.dedupExpiresAt[composite];
        }
      }

      const cooldownSec = rule.cooldownSec ?? 0;
      if (cooldownSec > 0) {
        const prev = ruleRuntime.lastFiredAt[ruleId];
        if (prev !== undefined && nowMs - prev < cooldownSec * 1000) {
          continue;
        }
      }

      ruleRuntime.lastFiredAt[ruleId] = nowMs;
      if (renderedDedup) {
        ruleRuntime.dedupExpiresAt[`${ruleId}\u0000${renderedDedup}`] =
          nowMs + dedupTtlSec * 1000;
        saveDedupMap(ruleRuntime.dedupExpiresAt, nowMs);
      }

      if (willFireAlert) {
        const { trigger, history } = buildTriggerAndHistory(rule, event, nowMs, false);
        allTriggers.push(trigger);
        allHistory.push(history);
      }
      if (willFireAcp && acpAction) {
        const { dispatch, history } = buildAcpDispatchAndHistory(
          rule,
          event,
          acpAction,
          renderedDedup || null,
          nowMs,
          false,
        );
        allDispatches.push(dispatch);
        allPending.push(history);
      }
    }
  }

  if (allHistory.length > 0) {
    const nextHist = [...allHistory.slice().reverse(), ...loadPreviewNotifHistory()].slice(
      0,
      MAX_HISTORY,
    );
    savePreviewNotifHistory(nextHist);
  }
  for (const trigger of allTriggers) {
    emitPreviewNotificationFired(trigger);
  }
  dispatchPreviewRoutes(allDispatches, allPending, allSkipped);
  return allTriggers.length + allDispatches.length;
}

export function previewListBusTopics(bundles: readonly WidgetBundle[]): TopicSummary[] {
  const map = new Map<string, TopicSummary>();
  for (const t of recentTopics.values()) {
    if (!t.topic || isHubTopic(t.topic)) continue;
    map.set(t.topic, { ...t });
  }
  for (const b of bundles) {
    for (const t of b.package.manifest.topics ?? []) {
      if (t && !isHubTopic(t) && !map.has(t)) {
        map.set(t, { topic: t, sampleCount: 0, lastTs: 0 });
      }
    }
    for (const s of b.package.manifest.sources ?? []) {
      if (s.topic && !isHubTopic(s.topic) && !map.has(s.topic)) {
        map.set(s.topic, { topic: s.topic, sampleCount: 0, lastTs: 0 });
      }
    }
  }
  return Array.from(map.values()).sort((a, b) => {
    if (b.lastTs !== a.lastTs) return b.lastTs - a.lastTs;
    return a.topic.localeCompare(b.topic);
  });
}

export function previewSaveNotificationRule(rule: NotificationRule): NotificationRule {
  const now = Date.now();
  const normalized: NotificationRule = {
    ...rule,
    id: (rule.id ?? '').trim() || `preview-rule-${now}-${Math.random().toString(36).slice(2, 6)}`,
    createdAt: (rule.createdAt ?? 0) > 0 ? rule.createdAt : now,
    updatedAt: now,
  };
  const existing = loadPreviewRules();
  const next = existing.some((r) => r.id === normalized.id)
    ? existing.map((r) => (r.id === normalized.id ? normalized : r))
    : [...existing, normalized];
  savePreviewRules(next);
  return normalized;
}

export function previewSetNotificationRuleEnabled(id: string, enabled: boolean): boolean {
  const existing = loadPreviewRules();
  const next = existing.map((r) =>
    r.id === id ? { ...r, enabled, updatedAt: Date.now() } : r,
  );
  savePreviewRules(next);
  return existing.some((r) => r.id === id);
}

export function previewDeleteNotificationRule(id: string): boolean {
  const existing = loadPreviewRules();
  const next = existing.filter((r) => r.id !== id);
  savePreviewRules(next);
  clearDedupForRule(id);
  return next.length !== existing.length;
}

export function previewTestFireNotificationRule(args: {
  id?: string | null;
  rule?: NotificationRule | null;
}): NotificationTriggerEvent {
  const existing = loadPreviewRules();
  const rule =
    args.rule ?? (args.id ? existing.find((r) => r.id === args.id) ?? null : null);
  if (!rule) {
    throw new Error(`Notification rule '${args.id ?? ''}' not found`);
  }
  const dict = getDictionary();
  const sampleEvt: BusEvent = {
    topic: rule.topic.includes('*') ? rule.topic.replace('*', 'sample') : rule.topic,
    payload: {
      cpuPercent: 94.2,
      memoryPercent: 89.5,
      totalWaiting: 2,
      title: dict.notificationsTab.defaultAlertTitle.replace('{{title}}', 'Test'),
      detail: dict.notificationsTab.defaultMatchBody(rule.topic),
      severity: 'warning',
      status: 'error',
    },
    ts: Date.now(),
    source: 'preview:test-fire',
  };
  const actions = rule.actions ?? {};
  const acpAction = actions.routeToAcpSession;
  const hasAcpRoute = Boolean(acpAction?.enabled && (acpAction.targetSessionId ?? '').trim());
  const now = Date.now();
  const { trigger, history } = buildTriggerAndHistory(rule, sampleEvt, now, true);
  const nextHist = [history, ...loadPreviewNotifHistory()].slice(0, MAX_HISTORY);
  savePreviewNotifHistory(nextHist);

  if (hasAcpRoute && acpAction) {
    const route = buildAcpDispatchAndHistory(rule, sampleEvt, acpAction, null, now, true);
    dispatchPreviewRoutes([route.dispatch], [route.history], []);
  }
  return trigger;
}

export function previewUpdateNotificationSettings(
  settings: NotificationSettings,
): NotificationSettings {
  const normalized: NotificationSettings = {
    notificationsMuted: Boolean(settings.notificationsMuted),
    quietHours: settings.quietHours ?? { ...DEFAULT_SETTINGS.quietHours! },
    autoRoutingPaused: Boolean(settings.autoRoutingPaused),
    osNotifyOnHitlAsk: settings.osNotifyOnHitlAsk ?? true,
    osNotifyOnAcpPermission: settings.osNotifyOnAcpPermission ?? true,
    osNotifyOnAcpComplete: settings.osNotifyOnAcpComplete ?? true,
    osNotifyOnlyWhenUnfocused: settings.osNotifyOnlyWhenUnfocused ?? true,
    awayLongTaskEnabled: settings.awayLongTaskEnabled ?? true,
    awayLongTaskThresholdSec: settings.awayLongTaskThresholdSec ?? 60,
    awayApprovalTimeoutEnabled: settings.awayApprovalTimeoutEnabled ?? true,
    awayApprovalTimeoutThresholdSec: settings.awayApprovalTimeoutThresholdSec ?? 180,
  };
  savePreviewNotifSettings(normalized);
  emitPreviewHostEvent(HOST_EVENT_NAMES.notificationSettingsChanged, normalized);
  return normalized;
}

export function previewMarkNotificationHistoryRead(id?: string | null): number {
  const existing = loadPreviewNotifHistory();
  let count = 0;
  const next = existing.map((h) => {
    if ((!id || h.id === id) && !h.read) {
      count += 1;
      return { ...h, read: true };
    }
    return h;
  });
  savePreviewNotifHistory(next);
  return count;
}

export function previewClearNotificationHistory(): number {
  const existing = loadPreviewNotifHistory();
  savePreviewNotifHistory([]);
  return existing.length;
}

export function previewClearAcpRoutingHistory(): number {
  const existing = loadPreviewRoutingHistory();
  savePreviewRoutingHistory([]);
  return existing.length;
}

function mapBrowserPermission(
  perm: 'granted' | 'denied' | 'default' | string | undefined,
): OsNotificationPermissionState {
  if (perm === 'granted') return 'granted';
  if (perm === 'denied') return 'denied';
  if (perm === 'default') return 'prompt';
  return 'unknown';
}

export function previewGetOsNotificationPermission(): OsNotificationPermissionInfo {
  if (typeof window === 'undefined' || typeof window.Notification === 'undefined') {
    return {
      state: 'unknown',
      pluginAvailable: false,
      platform: 'browser',
      detail: 'browser_preview_unsupported',
    };
  }
  return {
    state: mapBrowserPermission(window.Notification.permission),
    pluginAvailable: false,
    platform: 'browser',
    detail: 'browser_preview',
  };
}

export async function previewRequestOsNotificationPermission(): Promise<OsNotificationPermissionInfo> {
  if (
    typeof window === 'undefined' ||
    typeof window.Notification === 'undefined' ||
    typeof window.Notification.requestPermission !== 'function'
  ) {
    return {
      state: 'unknown',
      pluginAvailable: false,
      platform: 'browser',
      detail: 'browser_preview_unsupported',
    };
  }
  try {
    const result = await window.Notification.requestPermission();
    return {
      state: mapBrowserPermission(result),
      pluginAvailable: false,
      platform: 'browser',
      detail: 'browser_preview',
    };
  } catch {
    return {
      state: mapBrowserPermission(window.Notification.permission),
      pluginAvailable: false,
      platform: 'browser',
      detail: 'browser_preview_request_failed',
    };
  }
}

export function previewSendTestOsNotification(
  title?: string | null,
  body?: string | null,
): OsNotificationTestResult {
  const ctor = typeof window !== 'undefined' ? window.Notification : undefined;
  const permissionState = mapBrowserPermission(ctor?.permission);
  if (ctor && permissionState === 'granted') {
    try {
      new ctor(title ?? 'Pulse Hub', { body: body ?? '' });
      return { sent: true, permissionState: 'granted', error: null };
    } catch {
      // Fall through to graceful browser preview result
    }
  }
  return {
    sent: false,
    permissionState,
    error: 'browser_preview_fallback',
  };
}

function isArtifactFeedbackRuleForWidget(ruleId: string, widgetId: string): boolean {
  if (!ruleId.startsWith(ARTIFACT_FEEDBACK_RULE_ID_PREFIX)) return false;
  return ruleId.slice(ARTIFACT_FEEDBACK_RULE_ID_PREFIX.length).startsWith(`${widgetId}:`);
}

function normalizeAcpFeedbackList(
  raw: ArtifactAcpFeedbackProposal | ArtifactAcpFeedbackProposal[] | null | undefined,
): ArtifactAcpFeedbackProposal[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.filter((item): item is ArtifactAcpFeedbackProposal => Boolean(item));
  }
  return [raw];
}

function resolvePrimaryFeedbackTopic(proposal: ArtifactLiveProposal): string {
  const firstSourceTopic = (proposal.sources ?? [])
    .map((s) => s.topic?.trim() ?? '')
    .find((t) => t.length > 0);
  if (firstSourceTopic) return firstSourceTopic;
  return (proposal.topics ?? []).map((t) => t.trim()).find((t) => t.length > 0) ?? '';
}

export function syncPreviewArtifactFeedbackRules(
  action: 'sync' | 'disable' | 'cleanup',
  pkgOrWidgetId: WidgetPackage | string,
  enabled = true,
): NotificationRule[] {
  const widgetId = typeof pkgOrWidgetId === 'string' ? pkgOrWidgetId : pkgOrWidgetId.manifest.id;
  const now = Date.now();
  const prev = loadPreviewRules();
  let next: NotificationRule[];

  if (action === 'cleanup') {
    next = prev.filter((rule) => {
      const rid = rule.id ?? '';
      if (rid && isArtifactFeedbackRuleForWidget(rid, widgetId)) {
        clearDedupForRule(rid);
        delete ruleRuntime.lastFiredAt[rid];
        delete ruleRuntime.pendingSince[rid];
        return false;
      }
      return true;
    });
  } else if (action === 'disable') {
    next = prev.map((rule) =>
      rule.id && isArtifactFeedbackRuleForWidget(rule.id, widgetId)
        ? { ...rule, enabled: false, updatedAt: now }
        : rule,
    );
  } else if (typeof pkgOrWidgetId === 'string') {
    next = prev.map((rule) =>
      rule.id && isArtifactFeedbackRuleForWidget(rule.id, widgetId)
        ? { ...rule, enabled, updatedAt: now }
        : rule,
    );
  } else {
    const manifest = pkgOrWidgetId.manifest;
    const artifact = manifest.artifact;
    const proposal = artifact?.liveProposal;
    const generated: NotificationRule[] = [];
    if (artifact && proposal) {
      const entries = normalizeAcpFeedbackList(proposal.acpFeedback);
      const defaultTopic = resolvePrimaryFeedbackTopic(proposal);
      const defaultSessionId = artifact.sourceSessionId?.trim() ?? '';
      const baseName = manifest.name.trim() || widgetId;
      entries.forEach((fb, index) => {
        const topic = fb.topic?.trim() || defaultTopic;
        const targetSessionId = fb.targetSessionId?.trim() || defaultSessionId;
        if (!topic || !targetSessionId) return;
        const cooldownSec =
          typeof fb.cooldownSec === 'number' &&
          Number.isFinite(fb.cooldownSec) &&
          fb.cooldownSec >= 0
            ? Math.round(fb.cooldownSec)
            : DEFAULT_ACP_FEEDBACK_COOLDOWN_SEC;
        const customSummary = fb.summary?.trim();
        const name = customSummary
          ? customSummary
          : entries.length > 1
            ? `${baseName} #${index + 1}`
            : baseName;
        generated.push({
          id: `${ARTIFACT_FEEDBACK_RULE_ID_PREFIX}${widgetId}:${index}`,
          name,
          enabled,
          topic,
          matchMode: fb.matchMode ?? 'all',
          conditions: [...(fb.conditions ?? [])],
          forSec: 0,
          cooldownSec,
          dedupKeyTemplate: fb.dedupKeyTemplate?.trim() || null,
          dedupTtlSec:
            typeof fb.dedupTtlSec === 'number' && fb.dedupTtlSec > 0
              ? Math.round(fb.dedupTtlSec)
              : 0,
          actions: {
            routeToAcpSession: {
              enabled: true,
              targetSessionId,
              promptTemplate: fb.promptTemplate?.trim() || DEFAULT_ACP_PROMPT_TEMPLATE,
            },
          },
          sourceWidgetId: widgetId,
          createdAt: now,
          updatedAt: now,
        });
      });
    }
    const others = prev.filter((r) => !(r.id && isArtifactFeedbackRuleForWidget(r.id, widgetId)));
    if (!enabled) {
      const disabledExisting = prev
        .filter((r) => Boolean(r.id && isArtifactFeedbackRuleForWidget(r.id, widgetId)))
        .map((r) => ({ ...r, enabled: false, updatedAt: now }));
      next = [...others, ...disabledExisting];
    } else {
      next = [...others, ...generated];
    }
  }

  savePreviewRules(next);
  return next;
}
