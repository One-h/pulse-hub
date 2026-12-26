import {
  isHubNotificationTopic,
  isHubTopic,
  type AcpRouteDispatchEvent,
  type AcpRoutingHistoryEntry,
  type BusEvent,
  type ConditionMatchMode,
  type ConditionOperator,
  type NotificationCondition,
  type NotificationHistoryEntry,
  type NotificationPreset,
  type NotificationRule,
  type NotificationSettings,
  type NotificationTriggerEvent,
  type RouteToAcpSessionAction,
  type TopicSummary,
  type WidgetBundle,
} from '@contracts';
import { enUS, getDictionary, zhCN, type ResolvedLocale } from '@shared/i18n';

export const MAX_PREVIEW_NOTIFICATION_HISTORY = 100;
export const DEFAULT_ACP_PROMPT_TEMPLATE = '[{{topic}}] {{payload}}';

export interface NotificationTopicFilter {
  widgetId: string;
  widgetName: string;
  topics: string[];
}

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  notificationsMuted: false,
  quietHours: {
    enabled: false,
    startHhmm: '23:00',
    endHhmm: '08:00',
  },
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

export const CONDITION_OPERATOR_OPTIONS: Array<{
  value: ConditionOperator;
  label: string;
  shortLabel: string;
  needsValue: boolean;
}> = [
  { value: 'gt', label: '大于 (>)', shortLabel: '>', needsValue: true },
  { value: 'gte', label: '大于等于 (≥)', shortLabel: '≥', needsValue: true },
  { value: 'lt', label: '小于 (<)', shortLabel: '<', needsValue: true },
  { value: 'lte', label: '小于等于 (≤)', shortLabel: '≤', needsValue: true },
  { value: 'eq', label: '等于 (=)', shortLabel: '=', needsValue: true },
  { value: 'neq', label: '不等于 (≠)', shortLabel: '≠', needsValue: true },
  { value: 'contains', label: '包含 (contains)', shortLabel: '包含', needsValue: true },
  { value: 'exists', label: '字段存在 (exists)', shortLabel: '存在', needsValue: false },
];

export function getConditionOperatorOptions(locale?: ResolvedLocale): Array<{
  value: ConditionOperator;
  label: string;
  shortLabel: string;
  needsValue: boolean;
}> {
  const ops = getDictionary(locale).notificationRules.operators;
  return CONDITION_OPERATOR_OPTIONS.map((opt) => ({
    ...opt,
    label: ops[opt.value].label,
    shortLabel: ops[opt.value].shortLabel,
  }));
}

export function parseConditionInputValue(raw: string, op: ConditionOperator): unknown {
  const trimmed = raw.trim();
  if (op === 'exists') {
    return trimmed.toLowerCase() === 'false' ? false : true;
  }
  if (trimmed === '') {
    return op === 'contains' ? '' : '';
  }
  if (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') {
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : trimmed;
  }
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'null') return null;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    const n = Number(trimmed);
    if (Number.isFinite(n)) return n;
  }
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function formatConditionInputValue(val: unknown): string {
  if (val === undefined || val === null) return '';
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  return JSON.stringify(val);
}

export function topicMatchesPattern(pattern: string, topic: string): boolean {
  const p = pattern.trim();
  const t = topic.trim();
  if (!p || !t) return false;
  if (isHubNotificationTopic(t)) return false;
  if (isHubTopic(t) && !isHubTopic(p)) return false;

  const escaped = p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`).test(t);
}

export function filterRulesForTopics(
  rules: NotificationRule[],
  topicFilter: string[] | null,
): NotificationRule[] {
  if (!topicFilter || topicFilter.length === 0) return rules;
  return rules.filter((rule) =>
    topicFilter.some(
      (t) =>
        rule.topic === t ||
        topicMatchesPattern(rule.topic, t) ||
        topicMatchesPattern(t, rule.topic),
    ),
  );
}

export function presetToNotificationRule(
  widgetId: string,
  preset: NotificationPreset,
): NotificationRule {
  const presetActions = preset.actions ?? {};
  return {
    id: `preset-${widgetId}-${preset.id}`,
    name: preset.name,
    enabled: true,
    topic: preset.topic,
    matchMode: preset.matchMode ?? 'all',
    conditions: (preset.conditions ?? []).map((c) => ({ ...c })),
    forSec: preset.forSec ?? 0,
    cooldownSec: preset.cooldownSec ?? 300,
    dedupKeyTemplate: preset.dedupKeyTemplate ?? null,
    dedupTtlSec: preset.dedupTtlSec ?? 0,
    actions: {
      osNotification: presetActions.osNotification
        ? { ...presetActions.osNotification }
        : undefined,
      highlightWidgetId: presetActions.highlightWidgetId ?? widgetId,
      summonEdge: presetActions.summonEdge ?? undefined,
      routeToAcpSession: presetActions.routeToAcpSession
        ? { ...presetActions.routeToAcpSession }
        : undefined,
    },
    sourceWidgetId: widgetId,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

export function isPresetInstalled(
  rules: NotificationRule[],
  widgetId: string,
  preset: NotificationPreset,
): boolean {
  const canonicalId = `preset-${widgetId}-${preset.id}`;
  return rules.some(
    (r) =>
      r.id === canonicalId ||
      (r.sourceWidgetId === widgetId && r.topic === preset.topic && r.name === preset.name),
  );
}

export function collectDiscoveredTopics(
  liveTopics: TopicSummary[],
  bundles: WidgetBundle[],
): TopicSummary[] {
  const map = new Map<string, TopicSummary>();
  for (const t of liveTopics) {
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

export function formatConditionSummary(
  conditions: NotificationCondition[],
  matchMode: ConditionMatchMode,
  locale?: ResolvedLocale,
): string {
  const dict = getDictionary(locale).notificationRules;
  if (conditions.length === 0) {
    return dict.anyEventOnTopic;
  }
  const opMeta = new Map(getConditionOperatorOptions(locale).map((o) => [o.value, o.shortLabel]));
  const parts = conditions.map((c) => {
    const label = opMeta.get(c.op) ?? c.op;
    if (c.op === 'exists') {
      return c.value === false ? dict.fieldMissing(c.path) : dict.fieldExists(c.path);
    }
    return `${c.path} ${label} ${formatConditionInputValue(c.value)}`;
  });
  return parts.join(matchMode === 'any' ? ' OR ' : ' AND ');
}

export function extractPreviewJsonPath(payload: unknown, rawPath: string): unknown {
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

export function evaluatePreviewCondition(event: BusEvent, cond: NotificationCondition): boolean {
  const actual =
    cond.path === '$topic'
      ? event.topic
      : cond.path === '$source'
        ? event.source
        : cond.path === '$ts'
          ? event.ts
          : extractPreviewJsonPath(event.payload, cond.path);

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

function isSensitivePreviewKey(key: string): boolean {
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

function redactPreviewPayload(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => redactPreviewPayload(item));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = isSensitivePreviewKey(k) ? '[REDACTED]' : redactPreviewPayload(v);
    }
    return out;
  }
  return value;
}

export function interpolatePreviewTemplate(template: string, event: BusEvent): string {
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
              ? redactPreviewPayload(event.payload ?? {})
              : extractPreviewJsonPath(event.payload, key);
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
                ? redactPreviewPayload(event.payload ?? {})
                : undefined;
    if (val === undefined || val === null) return '';
    if (typeof val === 'object') return JSON.stringify(val);
    return String(val);
  });
}

export interface PreviewRuleRuntime {
  pendingSince: Record<string, number>;
  lastFiredAt: Record<string, number>;
  dedupExpiresAt: Record<string, number>;
}

export function createEmptyPreviewRuleRuntime(): PreviewRuleRuntime {
  return {
    pendingSince: {},
    lastFiredAt: {},
    dedupExpiresAt: loadPreviewDedupMap(),
  };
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

function isInPreviewQuietHours(settings: NotificationSettings, nowMs: number): boolean {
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

function dedupEntryKey(ruleId: string, dedupKey: string): string {
  return `${ruleId}\u0000${dedupKey}`;
}

function resolvePreviewSourceWidgetId(rule: NotificationRule, event: BusEvent): string | null {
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

export function renderPreviewAcpPrompt(
  action: RouteToAcpSessionAction,
  event: BusEvent,
): string {
  const tmpl = (action.promptTemplate ?? '').trim() || DEFAULT_ACP_PROMPT_TEMPLATE;
  const rendered = interpolatePreviewTemplate(tmpl, event);
  return rendered.trim() ? rendered : interpolatePreviewTemplate(DEFAULT_ACP_PROMPT_TEMPLATE, event);
}

function truncatePreviewPrompt(raw: string, maxChars = 240): string {
  const clean = raw.trim();
  return clean.length <= maxChars ? clean : `${clean.slice(0, maxChars)}...`;
}

export function buildPreviewAcpDispatchAndHistory(
  rule: NotificationRule,
  event: BusEvent,
  acp: RouteToAcpSessionAction,
  dedupKey: string | null,
  routedAt: number,
  isTest: boolean,
): { dispatch: AcpRouteDispatchEvent; history: AcpRoutingHistoryEntry } {
  const historyId = `rte-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const renderedPrompt = renderPreviewAcpPrompt(acp, event);
  const sourceWidgetId = resolvePreviewSourceWidgetId(rule, event);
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
    renderedPromptPreview: truncatePreviewPrompt(renderedPrompt),
    status: 'pending',
    errorMessage: null,
    routedAt,
  };
  return { dispatch, history };
}

export interface PreviewRuleEvalOptions {
  persistDedup?: boolean;
  ignoreQuietHours?: boolean;
}

export function evaluatePreviewEventAgainstRules(
  event: BusEvent,
  rules: NotificationRule[],
  settings: NotificationSettings,
  runtime: PreviewRuleRuntime,
  nowMs = event.ts > 0 ? event.ts : Date.now(),
  options?: PreviewRuleEvalOptions,
): {
  triggers: NotificationTriggerEvent[];
  historyEntries: NotificationHistoryEntry[];
  acpDispatches: AcpRouteDispatchEvent[];
  pendingRoutingEntries: AcpRoutingHistoryEntry[];
  skippedRoutingEntries: AcpRoutingHistoryEntry[];
} {
  const triggers: NotificationTriggerEvent[] = [];
  const historyEntries: NotificationHistoryEntry[] = [];
  const acpDispatches: AcpRouteDispatchEvent[] = [];
  const pendingRoutingEntries: AcpRoutingHistoryEntry[] = [];
  const skippedRoutingEntries: AcpRoutingHistoryEntry[] = [];

  if (!event.topic || isHubNotificationTopic(event.topic)) {
    return {
      triggers,
      historyEntries,
      acpDispatches,
      pendingRoutingEntries,
      skippedRoutingEntries,
    };
  }

  const persistDedup = options?.persistDedup !== false;
  if (persistDedup) {
    runtime.dedupExpiresAt = {
      ...loadPreviewDedupMap(nowMs),
      ...runtime.dedupExpiresAt,
    };
  }

  const alertSuppressed =
    Boolean(settings.notificationsMuted) ||
    (!options?.ignoreQuietHours && isInPreviewQuietHours(settings, nowMs));
  const routingPaused = Boolean(settings.autoRoutingPaused);

  for (const rule of rules) {
    const ruleId = rule.id ?? '';
    if (!rule.enabled) {
      delete runtime.pendingSince[ruleId];
      continue;
    }
    if (!topicMatchesPattern(rule.topic, event.topic)) continue;

    const conditions = rule.conditions ?? [];
    const matched =
      conditions.length === 0
        ? true
        : rule.matchMode === 'any'
          ? conditions.some((c) => evaluatePreviewCondition(event, c))
          : conditions.every((c) => evaluatePreviewCondition(event, c));

    if (!matched) {
      delete runtime.pendingSince[ruleId];
      continue;
    }

    const forSec = rule.forSec ?? 0;
    if (forSec > 0) {
      const start = runtime.pendingSince[ruleId] ?? nowMs;
      runtime.pendingSince[ruleId] = start;
      if (nowMs - start < forSec * 1000) {
        continue;
      }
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

    if (!willFireAlert && !willFireAcp) {
      continue;
    }

    const dedupTmpl = (rule.dedupKeyTemplate ?? '').trim();
    const dedupTtlSec = rule.dedupTtlSec ?? 0;
    const renderedDedup =
      dedupTmpl && dedupTtlSec > 0 ? interpolatePreviewTemplate(dedupTmpl, event).trim() : '';

    if (renderedDedup) {
      const composite = dedupEntryKey(ruleId, renderedDedup);
      const existingExpiry = runtime.dedupExpiresAt[composite];
      if (existingExpiry !== undefined && existingExpiry > nowMs) {
        if (willFireAcp && acpAction) {
          skippedRoutingEntries.push({
            id: `rte-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            ruleId,
            ruleName: rule.name,
            topic: event.topic,
            sourceWidgetId: resolvePreviewSourceWidgetId(rule, event),
            targetSessionId: (acpAction.targetSessionId ?? '').trim(),
            targetSessionLabel: null,
            dedupKey: renderedDedup,
            renderedPromptPreview: truncatePreviewPrompt(renderPreviewAcpPrompt(acpAction, event)),
            status: 'dedup_skipped',
            errorMessage: null,
            routedAt: nowMs,
          });
        }
        continue;
      }
      if (existingExpiry !== undefined) {
        delete runtime.dedupExpiresAt[composite];
      }
    }

    const cooldownSec = rule.cooldownSec ?? 0;
    if (cooldownSec > 0) {
      const prev = runtime.lastFiredAt[ruleId];
      if (prev !== undefined && nowMs - prev < cooldownSec * 1000) {
        continue;
      }
    }

    runtime.lastFiredAt[ruleId] = nowMs;
    if (renderedDedup) {
      runtime.dedupExpiresAt[dedupEntryKey(ruleId, renderedDedup)] =
        nowMs + dedupTtlSec * 1000;
      if (persistDedup) {
        savePreviewDedupMap(runtime.dedupExpiresAt, nowMs);
      }
    }

    if (willFireAlert) {
      const { trigger, history } = buildPreviewTriggerAndHistory(rule, event, nowMs, false);
      triggers.push(trigger);
      historyEntries.push(history);
    }

    if (willFireAcp && acpAction) {
      const { dispatch, history } = buildPreviewAcpDispatchAndHistory(
        rule,
        event,
        acpAction,
        renderedDedup || null,
        nowMs,
        false,
      );
      acpDispatches.push(dispatch);
      pendingRoutingEntries.push(history);
    }
  }

  return {
    triggers,
    historyEntries,
    acpDispatches,
    pendingRoutingEntries,
    skippedRoutingEntries,
  };
}

export function buildPreviewTriggerAndHistory(
  rule: NotificationRule,
  event: BusEvent,
  firedAt: number,
  isTest: boolean,
  locale?: ResolvedLocale,
): { trigger: NotificationTriggerEvent; history: NotificationHistoryEntry } {
  const historyId = `ntf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const actions = rule.actions ?? {};
  const os = actions.osNotification;
  const title = os ? interpolatePreviewTemplate(os.title, event) || rule.name : rule.name;
  const body = os
    ? interpolatePreviewTemplate(os.body, event)
    : getDictionary(locale).notificationRules.topicMatchedFallback(event.topic);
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

const PREVIEW_RULES_KEY = 'pulse-hub:preview:notification-rules';
const PREVIEW_SETTINGS_KEY = 'pulse-hub:preview:notification-settings';
const PREVIEW_HISTORY_KEY = 'pulse-hub:preview:notification-history';
const PREVIEW_DEDUP_KEY = 'pulse-hub:preview:notification-dedup';
const PREVIEW_ROUTING_HISTORY_KEY = 'pulse-hub:preview:acp-routing-history';
const PREVIEW_SEEDED_KEY = 'pulse-hub:preview:notifications-seeded';

export function loadPreviewDedupMap(nowMs = Date.now()): Record<string, number> {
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

export function savePreviewDedupMap(map: Record<string, number>, nowMs = Date.now()): void {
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

export function clearPreviewDedupForRule(ruleId: string): void {
  const existing = loadPreviewDedupMap();
  const prefix = `${ruleId}\u0000`;
  let changed = false;
  for (const key of Object.keys(existing)) {
    if (key.startsWith(prefix)) {
      delete existing[key];
      changed = true;
    }
  }
  if (changed) {
    savePreviewDedupMap(existing);
  }
}

export function loadPreviewAcpRoutingHistory(): AcpRoutingHistoryEntry[] {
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

export function savePreviewAcpRoutingHistory(entries: readonly AcpRoutingHistoryEntry[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      PREVIEW_ROUTING_HISTORY_KEY,
      JSON.stringify(entries.slice(0, MAX_PREVIEW_NOTIFICATION_HISTORY)),
    );
  } catch {
    // Ignore storage quota errors
  }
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

export function localizePreviewSeedRule(
  rule: NotificationRule,
  locale?: ResolvedLocale,
): NotificationRule {
  const target = getDictionary(locale).notificationRules;
  const zh = zhCN.notificationRules;
  const en = enUS.notificationRules;

  if (rule.id === 'preview-rule-cpu-high') {
    const isSeedName = rule.name === zh.defaultCpuRuleName || rule.name === en.defaultCpuRuleName;
    const actions = rule.actions ?? {};
    const os = actions.osNotification;
    const nextOs = os
      ? {
          ...os,
          title:
            os.title === zh.defaultCpuOsTitle || os.title === en.defaultCpuOsTitle
              ? target.defaultCpuOsTitle
              : os.title,
          body:
            os.body === zh.defaultCpuOsBody || os.body === en.defaultCpuOsBody
              ? target.defaultCpuOsBody
              : os.body,
        }
      : os;
    return {
      ...rule,
      name: isSeedName ? target.defaultCpuRuleName : rule.name,
      actions: { ...actions, osNotification: nextOs },
    };
  }

  if (rule.id === 'preview-rule-alerts-wildcard') {
    const isSeedName =
      rule.name === zh.defaultWebhookRuleName || rule.name === en.defaultWebhookRuleName;
    const actions = rule.actions ?? {};
    const os = actions.osNotification;
    const nextOs = os
      ? {
          ...os,
          title:
            os.title === zh.defaultWebhookOsTitle || os.title === en.defaultWebhookOsTitle
              ? target.defaultWebhookOsTitle
              : os.title,
        }
      : os;
    return {
      ...rule,
      name: isSeedName ? target.defaultWebhookRuleName : rule.name,
      actions: { ...actions, osNotification: nextOs },
    };
  }

  return rule;
}

export function localizePreviewSeedHistoryEntry(
  entry: NotificationHistoryEntry,
  locale?: ResolvedLocale,
): NotificationHistoryEntry {
  const target = getDictionary(locale).notificationRules;
  const zh = zhCN.notificationRules;
  const en = enUS.notificationRules;

  const nextRuleName =
    entry.ruleName === zh.defaultCpuRuleName || entry.ruleName === en.defaultCpuRuleName
      ? target.defaultCpuRuleName
      : entry.ruleName === zh.defaultWebhookRuleName ||
          entry.ruleName === en.defaultWebhookRuleName
        ? target.defaultWebhookRuleName
        : entry.ruleName;

  const nextTitle =
    entry.title === zh.sampleHistoryTitle || entry.title === en.sampleHistoryTitle
      ? target.sampleHistoryTitle
      : entry.title;
  const nextBody =
    entry.body === zh.sampleHistoryBody || entry.body === en.sampleHistoryBody
      ? target.sampleHistoryBody
      : entry.body;

  if (
    nextRuleName === entry.ruleName &&
    nextTitle === entry.title &&
    nextBody === entry.body
  ) {
    return entry;
  }
  return {
    ...entry,
    ruleName: nextRuleName,
    title: nextTitle,
    body: nextBody,
  };
}

export function loadPreviewNotificationRules(): NotificationRule[] {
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

export function savePreviewNotificationRules(rules: NotificationRule[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREVIEW_SEEDED_KEY, '1');
    window.localStorage.setItem(PREVIEW_RULES_KEY, JSON.stringify(rules));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadPreviewNotificationSettings(): NotificationSettings {
  if (typeof window === 'undefined') return DEFAULT_NOTIFICATION_SETTINGS;
  try {
    const raw = window.localStorage.getItem(PREVIEW_SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<NotificationSettings>;
      return {
        notificationsMuted: Boolean(parsed.notificationsMuted),
        quietHours: parsed.quietHours ?? DEFAULT_NOTIFICATION_SETTINGS.quietHours,
        autoRoutingPaused: Boolean(parsed.autoRoutingPaused),
        osNotifyOnHitlAsk: parsed.osNotifyOnHitlAsk ?? true,
        osNotifyOnAcpPermission: parsed.osNotifyOnAcpPermission ?? true,
        osNotifyOnAcpComplete: parsed.osNotifyOnAcpComplete ?? true,
        osNotifyOnlyWhenUnfocused: parsed.osNotifyOnlyWhenUnfocused ?? true,
      };
    }
  } catch {
    // Ignore malformed preview data
  }
  return {
    ...DEFAULT_NOTIFICATION_SETTINGS,
    quietHours: { ...DEFAULT_NOTIFICATION_SETTINGS.quietHours! },
  };
}

export function savePreviewNotificationSettings(settings: NotificationSettings): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREVIEW_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadPreviewNotificationHistory(): NotificationHistoryEntry[] {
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

export function savePreviewNotificationHistory(entries: NotificationHistoryEntry[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREVIEW_SEEDED_KEY, '1');
    window.localStorage.setItem(
      PREVIEW_HISTORY_KEY,
      JSON.stringify(entries.slice(0, MAX_PREVIEW_NOTIFICATION_HISTORY)),
    );
  } catch {
    // Ignore storage quota errors
  }
}
