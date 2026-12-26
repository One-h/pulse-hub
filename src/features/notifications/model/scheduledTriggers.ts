import {
  DEFAULT_SCHEDULE_TIMEZONE,
  SCHEDULE_TOPIC_PREFIX,
  type MissedPolicy,
  type NotificationRule,
  type ScheduleKind,
  type ScheduledTrigger,
} from '@contracts';
import { getDictionary, type ResolvedLocale } from '@shared/i18n';

export const SCHEDULE_TIMEZONE_PRESETS = ['local', 'UTC', '+08:00', '-05:00', '+09:00'] as const;

export interface ScheduleEditorDraft {
  id: string;
  name: string;
  enabled: boolean;
  topic: string;
  scheduleKind: ScheduleKind;
  scheduleExpr: string;
  timezone: string;
  missedPolicy: MissedPolicy;
  rawPayloadJson: string;
  quickBindEnabled: boolean;
  quickBindTargetSessionId: string;
  quickBindPromptTemplate: string;
  quickBindIncludeBaseline: boolean;
  quickBindBaselineSeriesKey: string;
}

export function createDraftFromTrigger(
  trigger: ScheduledTrigger | null,
  linkedRule?: NotificationRule | null,
  locale?: ResolvedLocale,
): ScheduleEditorDraft {
  const st = getDictionary(locale).schedulesTab;
  if (!trigger) {
    return {
      id: '',
      name: '',
      enabled: true,
      topic: '',
      scheduleKind: 'daily_time',
      scheduleExpr: '09:00',
      timezone: DEFAULT_SCHEDULE_TIMEZONE,
      missedPolicy: 'skip',
      rawPayloadJson: '',
      quickBindEnabled: false,
      quickBindTargetSessionId: '',
      quickBindPromptTemplate: st.quickBindDefaultPrompt(''),
      quickBindIncludeBaseline: false,
      quickBindBaselineSeriesKey: '',
    };
  }
  const hasPayload =
    trigger.payloadJson &&
    typeof trigger.payloadJson === 'object' &&
    Object.keys(trigger.payloadJson).length > 0;
  const route = linkedRule?.actions?.routeToAcpSession;
  return {
    id: trigger.id ?? '',
    name: trigger.name,
    enabled: trigger.enabled !== false,
    topic: trigger.topic ?? '',
    scheduleKind: trigger.scheduleKind ?? 'daily_time',
    scheduleExpr: trigger.scheduleExpr ?? '09:00',
    timezone: trigger.timezone ?? DEFAULT_SCHEDULE_TIMEZONE,
    missedPolicy: trigger.missedPolicy ?? 'skip',
    rawPayloadJson: hasPayload ? JSON.stringify(trigger.payloadJson, null, 2) : '',
    quickBindEnabled: Boolean(route?.enabled && route.targetSessionId?.trim()),
    quickBindTargetSessionId: route?.targetSessionId?.trim() ?? '',
    quickBindPromptTemplate:
      route?.promptTemplate?.trim() || st.quickBindDefaultPrompt(trigger.name),
    quickBindIncludeBaseline: Boolean(route?.includePreviousBaseline),
    quickBindBaselineSeriesKey: route?.baselineSeriesKey?.trim() ?? '',
  };
}

function isValidHhmm(raw: string): boolean {
  const m = /^(\d{1,2}):(\d{1,2})$/.exec(raw.trim());
  if (!m) return false;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  return Number.isInteger(hh) && Number.isInteger(mm) && hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59;
}

function normalizeHhmm(raw: string): string {
  const [hh, mm] = raw.trim().split(':');
  return `${hh.padStart(2, '0')}:${mm.padStart(2, '0')}`;
}

export function isValidFiveFieldCron(raw: string): boolean {
  const parts = raw.trim().split(/\s+/).filter(Boolean);
  if (parts.length !== 5) return false;
  const specs: Array<{ min: number; max: number; names?: Set<string> }> = [
    { min: 0, max: 59 },
    { min: 0, max: 23 },
    { min: 1, max: 31 },
    {
      min: 1,
      max: 12,
      names: new Set(['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']),
    },
    {
      min: 0,
      max: 7,
      names: new Set(['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']),
    },
  ];
  for (let i = 0; i < 5; i += 1) {
    const spec = specs[i];
    const checkVal = (tok: string): number | null => {
      const t = tok.trim();
      if (spec.names?.has(t.toUpperCase())) return spec.min;
      if (!/^\d+$/.test(t)) return null;
      const n = Number(t);
      return Number.isInteger(n) && n >= spec.min && n <= spec.max ? n : null;
    };
    for (const atom of parts[i].split(',')) {
      const part = atom.trim();
      if (!part) return false;
      const slash = part.split('/');
      if (slash.length > 2) return false;
      if (slash.length === 2) {
        if (!/^\d+$/.test(slash[1].trim()) || Number(slash[1].trim()) < 1) return false;
      }
      const base = slash[0].trim();
      if (base === '*') continue;
      if (base.includes('-')) {
        const range = base.split('-');
        if (range.length !== 2) return false;
        const s = checkVal(range[0]);
        const e = checkVal(range[1]);
        if (s === null || e === null) return false;
        if (/^\d+$/.test(range[0].trim()) && /^\d+$/.test(range[1].trim()) && s > e) {
          return false;
        }
      } else if (checkVal(base) === null) {
        return false;
      }
    }
  }
  return true;
}

export type DraftToTriggerResult =
  | { ok: true; trigger: ScheduledTrigger }
  | { ok: false; error: string };

export function draftToTrigger(
  draft: ScheduleEditorDraft,
  locale?: ResolvedLocale,
): DraftToTriggerResult {
  const st = getDictionary(locale).schedulesTab;
  const name = draft.name.trim();
  if (!name) {
    return { ok: false, error: st.validationNameRequired };
  }

  let expr = draft.scheduleExpr.trim();
  if (draft.scheduleKind === 'daily_time' || draft.scheduleKind === 'weekdays_time') {
    if (!isValidHhmm(expr)) {
      return { ok: false, error: st.validationTimeInvalid };
    }
    expr = normalizeHhmm(expr);
  } else if (draft.scheduleKind === 'on_wake_once_daily') {
    if (!expr) {
      expr = '00:00';
    } else if (!isValidHhmm(expr)) {
      return { ok: false, error: st.validationTimeInvalid };
    } else {
      expr = normalizeHhmm(expr);
    }
  } else if (!isValidFiveFieldCron(expr)) {
    return { ok: false, error: st.validationCronInvalid };
  } else {
    expr = expr.split(/\s+/).join(' ');
  }

  let payloadJson: Record<string, unknown> = {};
  const rawPayload = draft.rawPayloadJson.trim();
  if (rawPayload) {
    try {
      const parsed: unknown = JSON.parse(rawPayload);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, error: st.validationPayloadInvalid };
      }
      payloadJson = parsed as Record<string, unknown>;
    } catch {
      return { ok: false, error: st.validationPayloadInvalid };
    }
  }

  if (draft.quickBindEnabled && !draft.quickBindTargetSessionId.trim()) {
    return { ok: false, error: st.validationTargetRequired };
  }

  return {
    ok: true,
    trigger: {
      id: draft.id.trim(),
      name,
      enabled: draft.enabled,
      topic: draft.topic.trim(),
      payloadJson,
      scheduleKind: draft.scheduleKind,
      scheduleExpr: expr,
      timezone: draft.timezone.trim() || DEFAULT_SCHEDULE_TIMEZONE,
      missedPolicy: draft.missedPolicy,
    },
  };
}

export function buildQuickBoundNotificationRule(
  savedTrigger: ScheduledTrigger,
  draft: ScheduleEditorDraft,
  existingRule?: NotificationRule | null,
  locale?: ResolvedLocale,
): NotificationRule {
  const st = getDictionary(locale).schedulesTab;
  const triggerTopic =
    savedTrigger.topic?.trim() || `${SCHEDULE_TOPIC_PREFIX}${savedTrigger.id ?? ''}`;
  const promptTemplate =
    draft.quickBindPromptTemplate.trim() || st.quickBindDefaultPrompt(savedTrigger.name);

  return {
    id: existingRule?.id ?? `rule-sched-${savedTrigger.id ?? Date.now()}`,
    name: existingRule?.name ?? st.quickBindDefaultRuleName(savedTrigger.name),
    enabled: true,
    topic: triggerTopic,
    matchMode: 'all',
    conditions: existingRule?.conditions ?? [],
    forSec: 0,
    cooldownSec: existingRule?.cooldownSec ?? 0,
    dedupKeyTemplate: existingRule?.dedupKeyTemplate ?? null,
    dedupTtlSec: existingRule?.dedupTtlSec ?? 0,
    actions: {
      ...(existingRule?.actions ?? {}),
      routeToAcpSession: {
        enabled: true,
        targetSessionId: draft.quickBindTargetSessionId.trim(),
        promptTemplate,
        includePreviousBaseline: draft.quickBindIncludeBaseline,
        baselineSeriesKey: draft.quickBindBaselineSeriesKey.trim() || null,
      },
    },
    sourceWidgetId: existingRule?.sourceWidgetId ?? null,
    createdAt: existingRule?.createdAt ?? 0,
    updatedAt: 0,
  };
}

export function findLinkedAgentRule(
  trigger: ScheduledTrigger,
  rules: readonly NotificationRule[],
): NotificationRule | null {
  const topic = trigger.topic?.trim() || (trigger.id ? `${SCHEDULE_TOPIC_PREFIX}${trigger.id}` : '');
  if (!topic) return null;
  return (
    rules.find(
      (rule) =>
        rule.topic.trim() === topic &&
        Boolean(rule.actions?.routeToAcpSession?.enabled && rule.actions.routeToAcpSession.targetSessionId?.trim()),
    ) ?? null
  );
}

export function formatScheduleSummary(
  trigger: ScheduledTrigger,
  locale?: ResolvedLocale,
): string {
  const st = getDictionary(locale).schedulesTab;
  const kind = trigger.scheduleKind ?? 'daily_time';
  const expr = trigger.scheduleExpr ?? '09:00';
  switch (kind) {
    case 'weekdays_time':
      return st.kindSummaryWeekdays(expr);
    case 'cron':
      return st.kindSummaryCron(expr);
    case 'on_wake_once_daily':
      return st.kindSummaryWake(expr || '00:00');
    case 'daily_time':
    default:
      return st.kindSummaryDaily(expr);
  }
}

export function formatScheduleTimestamp(
  ts: number | null | undefined,
  locale?: ResolvedLocale,
  emptyText?: string,
): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) {
    return emptyText ?? getDictionary(locale).schedulesTab.neverFired;
  }
  const intlLocale = locale === 'en-US' ? 'en-US' : 'zh-CN';
  try {
    return new Intl.DateTimeFormat(intlLocale, {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toISOString().slice(5, 16).replace('T', ' ');
  }
}
