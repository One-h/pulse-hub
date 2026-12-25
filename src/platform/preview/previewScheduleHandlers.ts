import {
  DEFAULT_SCHEDULE_TIMEZONE,
  MIN_SCHEDULE_INTERVAL_SEC,
  SCHEDULE_TOPIC_PREFIX,
  type BusEvent,
  type ScheduleFireEvent,
  type ScheduleKind,
  type ScheduleTestFireResult,
  type ScheduledTrigger,
} from '@contracts';
import { getDictionary, type ResolvedLocale } from '@shared/i18n';
import { emitPreviewBusEvent } from './previewEventBridge';
import { evaluatePreviewBusEventsAndEmit } from './previewNotificationHandlers';

const PREVIEW_SCHEDULES_KEY = 'pulse-hub:preview:scheduled-triggers';
const PREVIEW_SCHEDULES_SEEDED_KEY = 'pulse-hub:preview:scheduled-triggers-seeded';
const MIN_INTERVAL_MS = MIN_SCHEDULE_INTERVAL_SEC * 1000;

const MONTH_NAMES: Record<string, number> = {
  JAN: 1,
  FEB: 2,
  MAR: 3,
  APR: 4,
  MAY: 5,
  JUN: 6,
  JUL: 7,
  AUG: 8,
  SEP: 9,
  OCT: 10,
  NOV: 11,
  DEC: 12,
};

const DOW_NAMES: Record<string, number> = {
  SUN: 0,
  MON: 1,
  TUE: 2,
  WED: 3,
  THU: 4,
  FRI: 5,
  SAT: 6,
};

function parseHhmm(raw: string): { hour: number; minute: number } | null {
  const m = /^(\d{1,2}):(\d{1,2})$/.exec(raw.trim());
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }
  return { hour, minute };
}

function parseCronFieldSet(
  raw: string,
  min: number,
  max: number,
  names: Record<string, number>,
  isDow: boolean,
): { values: Set<number>; isWildcard: boolean } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const isWildcard = trimmed === '*';
  const values = new Set<number>();

  const parseVal = (tok: string): number | null => {
    const t = tok.trim();
    const upper = t.toUpperCase();
    if (upper in names) return names[upper];
    if (!/^\d+$/.test(t)) return null;
    const n = Number(t);
    if (!Number.isInteger(n) || n < min || n > max) return null;
    return n;
  };

  for (const atom of trimmed.split(',')) {
    const part = atom.trim();
    if (!part) return null;
    const slashParts = part.split('/');
    if (slashParts.length > 2) return null;
    const base = slashParts[0].trim();
    const step = slashParts.length === 2 ? Number(slashParts[1].trim()) : 1;
    if (!Number.isInteger(step) || step < 1) return null;

    let start: number;
    let end: number;
    if (base === '*') {
      start = min;
      end = max;
    } else if (base.includes('-')) {
      const rangeParts = base.split('-');
      if (rangeParts.length !== 2) return null;
      const s = parseVal(rangeParts[0]);
      const e = parseVal(rangeParts[1]);
      if (s === null || e === null || s > e) return null;
      start = s;
      end = e;
    } else {
      const single = parseVal(base);
      if (single === null) return null;
      start = single;
      end = slashParts.length === 2 ? max : single;
    }

    for (let v = start; v <= end; v += step) {
      values.add(isDow && v === 7 ? 0 : v);
    }
  }

  return values.size > 0 ? { values, isWildcard } : null;
}

function parseTimezoneOffsetMinutes(tz: string): number | null {
  const clean = tz.trim();
  if (!clean || clean.toLowerCase() === 'local') return null;
  if (clean.toUpperCase() === 'UTC' || clean.toUpperCase() === 'GMT' || clean.toUpperCase() === 'Z') {
    return 0;
  }
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(clean);
  if (!m) return null;
  const hh = Number(m[2]);
  const mm = Number(m[3]);
  if (hh > 23 || mm > 59) return null;
  const sign = m[1] === '-' ? -1 : 1;
  return sign * (hh * 60 + mm);
}

function toShiftedDate(epochMs: number, offsetMin: number | null): Date {
  return offsetMin === null ? new Date(epochMs) : new Date(epochMs + offsetMin * 60_000);
}

function fromShiftedParts(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  offsetMin: number | null,
): number {
  if (offsetMin === null) {
    return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
  }
  return Date.UTC(year, month - 1, day, hour, minute, 0, 0) - offsetMin * 60_000;
}

export function computePreviewNextFireAt(
  kind: ScheduleKind,
  expr: string,
  timezone: string,
  enabled: boolean,
  fromMs = Date.now(),
  lastFiredAt?: number | null,
): number | null {
  if (!enabled) return null;
  const offsetMin = parseTimezoneOffsetMinutes(timezone);
  const getParts = (ms: number) => {
    const d = toShiftedDate(ms, offsetMin);
    return offsetMin === null
      ? {
          year: d.getFullYear(),
          month: d.getMonth() + 1,
          day: d.getDate(),
          hour: d.getHours(),
          minute: d.getMinutes(),
          dow: d.getDay(),
        }
      : {
          year: d.getUTCFullYear(),
          month: d.getUTCMonth() + 1,
          day: d.getUTCDate(),
          hour: d.getUTCHours(),
          minute: d.getUTCMinutes(),
          dow: d.getUTCDay(),
        };
  };

  if (kind === 'daily_time' || kind === 'weekdays_time' || kind === 'on_wake_once_daily') {
    const hm = parseHhmm(expr.trim() || (kind === 'on_wake_once_daily' ? '00:00' : ''));
    if (!hm) return null;
    const base = getParts(fromMs);
    let startOffset = 0;
    if (kind === 'on_wake_once_daily' && lastFiredAt) {
      const last = getParts(lastFiredAt);
      if (last.year === base.year && last.month === base.month && last.day === base.day) {
        startOffset = 1;
      }
    }
    for (let dayOffset = startOffset; dayOffset < 14; dayOffset += 1) {
      const ts = fromShiftedParts(base.year, base.month, base.day + dayOffset, hm.hour, hm.minute, offsetMin);
      if (ts <= fromMs) continue;
      if (kind === 'weekdays_time') {
        const dow = getParts(ts).dow;
        if (dow === 0 || dow === 6) continue;
      }
      return ts;
    }
    return null;
  }

  // 5-field cron
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const minSet = parseCronFieldSet(parts[0], 0, 59, {}, false);
  const hourSet = parseCronFieldSet(parts[1], 0, 23, {}, false);
  const domSet = parseCronFieldSet(parts[2], 1, 31, {}, false);
  const monthSet = parseCronFieldSet(parts[3], 1, 12, MONTH_NAMES, false);
  const dowSet = parseCronFieldSet(parts[4], 0, 7, DOW_NAMES, true);
  if (!minSet || !hourSet || !domSet || !monthSet || !dowSet) return null;

  const base = getParts(fromMs);
  const maxYear = base.year + 4;
  let cur = fromShiftedParts(base.year, base.month, base.day, base.hour, base.minute + 1, offsetMin);

  for (let guard = 0; guard < 10_000; guard += 1) {
    const p = getParts(cur);
    if (p.year > maxYear) return null;
    if (!monthSet.values.has(p.month)) {
      const ny = p.month === 12 ? p.year + 1 : p.year;
      const nm = p.month === 12 ? 1 : p.month + 1;
      cur = fromShiftedParts(ny, nm, 1, 0, 0, offsetMin);
      continue;
    }
    const domMatch = domSet.values.has(p.day);
    const dowMatch = dowSet.values.has(p.dow);
    const dayOk =
      domSet.isWildcard && dowSet.isWildcard
        ? true
        : domSet.isWildcard
          ? dowMatch
          : dowSet.isWildcard
            ? domMatch
            : domMatch || dowMatch;
    if (!dayOk) {
      cur = fromShiftedParts(p.year, p.month, p.day + 1, 0, 0, offsetMin);
      continue;
    }
    if (!hourSet.values.has(p.hour)) {
      cur = fromShiftedParts(p.year, p.month, p.day, p.hour + 1, 0, offsetMin);
      continue;
    }
    if (!minSet.values.has(p.minute)) {
      cur += MIN_INTERVAL_MS;
      continue;
    }
    if (cur > fromMs) return cur;
    cur += MIN_INTERVAL_MS;
  }
  return null;
}

function defaultPreviewSchedules(locale?: ResolvedLocale): ScheduledTrigger[] {
  const now = Date.now();
  const st = getDictionary(locale).schedulesTab;
  const expr = '09:00';
  return [
    {
      id: 'preview-daily-brief',
      name: st.seedDailyBriefName,
      enabled: false,
      topic: `${SCHEDULE_TOPIC_PREFIX}preview-daily-brief`,
      payloadJson: { task: 'morning_digest' },
      scheduleKind: 'weekdays_time',
      scheduleExpr: expr,
      timezone: DEFAULT_SCHEDULE_TIMEZONE,
      missedPolicy: 'skip',
      lastFiredAt: null,
      nextFireAt: null,
      createdAt: now - 3600_000,
      updatedAt: now - 3600_000,
    },
  ];
}

function ensureSeeded(): void {
  if (typeof window === 'undefined') return;
  try {
    if (window.localStorage.getItem(PREVIEW_SCHEDULES_SEEDED_KEY)) return;
    window.localStorage.setItem(PREVIEW_SCHEDULES_SEEDED_KEY, '1');
    if (!window.localStorage.getItem(PREVIEW_SCHEDULES_KEY)) {
      window.localStorage.setItem(PREVIEW_SCHEDULES_KEY, JSON.stringify(defaultPreviewSchedules()));
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function loadPreviewScheduledTriggers(): ScheduledTrigger[] {
  if (typeof window === 'undefined') return defaultPreviewSchedules();
  ensureSeeded();
  try {
    const raw = window.localStorage.getItem(PREVIEW_SCHEDULES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ScheduledTrigger[]) : [];
  } catch {
    return [];
  }
}

function savePreviewScheduledTriggers(triggers: ScheduledTrigger[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREVIEW_SCHEDULES_SEEDED_KEY, '1');
    window.localStorage.setItem(PREVIEW_SCHEDULES_KEY, JSON.stringify(triggers));
  } catch {
    // Ignore storage quota errors
  }
}

export function previewListScheduledTriggers(): ScheduledTrigger[] {
  return loadPreviewScheduledTriggers();
}

export function previewSaveScheduledTrigger(trigger: ScheduledTrigger): ScheduledTrigger {
  const now = Date.now();
  const id = trigger.id?.trim() || `sched-${Math.random().toString(36).slice(2, 10)}`;
  const topic = trigger.topic?.trim() || `${SCHEDULE_TOPIC_PREFIX}${id}`;
  const kind = trigger.scheduleKind ?? 'daily_time';
  const expr = trigger.scheduleExpr?.trim() || (kind === 'on_wake_once_daily' ? '00:00' : '09:00');
  const timezone = trigger.timezone?.trim() || DEFAULT_SCHEDULE_TIMEZONE;
  const enabled = trigger.enabled !== false;

  const existing = loadPreviewScheduledTriggers();
  const prev = existing.find((item) => item.id === id);
  const lastFiredAt = trigger.lastFiredAt ?? prev?.lastFiredAt ?? null;
  const nextFireAt = computePreviewNextFireAt(kind, expr, timezone, enabled, now, lastFiredAt);
  if (enabled && nextFireAt === null) {
    throw new Error(`Invalid schedule expression '${expr}' for '${kind}'`);
  }

  const saved: ScheduledTrigger = {
    id,
    name: trigger.name.trim(),
    enabled,
    topic,
    payloadJson:
      trigger.payloadJson && typeof trigger.payloadJson === 'object' && !Array.isArray(trigger.payloadJson)
        ? trigger.payloadJson
        : {},
    scheduleKind: kind,
    scheduleExpr: expr,
    timezone,
    missedPolicy: trigger.missedPolicy ?? 'skip',
    lastFiredAt,
    nextFireAt,
    createdAt: prev?.createdAt ?? now,
    updatedAt: now,
  };

  const next = prev ? existing.map((item) => (item.id === id ? saved : item)) : [...existing, saved];
  savePreviewScheduledTriggers(next);
  return saved;
}

export function previewSetScheduledTriggerEnabled(
  id: string,
  enabled: boolean,
): ScheduledTrigger | null {
  const now = Date.now();
  const existing = loadPreviewScheduledTriggers();
  let updated: ScheduledTrigger | null = null;
  const next = existing.map((item) => {
    if (item.id !== id) return item;
    updated = {
      ...item,
      enabled,
      nextFireAt: computePreviewNextFireAt(
        item.scheduleKind ?? 'daily_time',
        item.scheduleExpr ?? '09:00',
        item.timezone ?? DEFAULT_SCHEDULE_TIMEZONE,
        enabled,
        now,
        item.lastFiredAt,
      ),
      updatedAt: now,
    };
    return updated;
  });
  if (updated) savePreviewScheduledTriggers(next);
  return updated;
}

export function previewDeleteScheduledTrigger(id: string): boolean {
  const existing = loadPreviewScheduledTriggers();
  const next = existing.filter((item) => item.id !== id);
  savePreviewScheduledTriggers(next);
  return next.length !== existing.length;
}

export function previewTestFireScheduledTrigger(args: {
  id?: string | null;
  trigger?: ScheduledTrigger | null;
}): ScheduleTestFireResult {
  const existing = loadPreviewScheduledTriggers();
  const target =
    args.trigger ?? (args.id ? existing.find((item) => item.id === args.id) ?? null : null);
  if (!target) {
    throw new Error(`Scheduled trigger '${args.id ?? ''}' not found`);
  }
  const now = Date.now();
  const triggerId = target.id?.trim() || 'draft';
  const topic = target.topic?.trim() || `${SCHEDULE_TOPIC_PREFIX}${triggerId}`;
  const firePayload: ScheduleFireEvent = {
    triggerId,
    name: target.name,
    scheduledAt: now,
    firedAt: now,
    isTest: true,
    payload: target.payloadJson ?? {},
  };
  const event: BusEvent = {
    topic,
    payload: firePayload as unknown as Record<string, unknown>,
    ts: now,
    source: `schedule:${triggerId}`,
  };
  emitPreviewBusEvent(event);
  const matched = evaluatePreviewBusEventsAndEmit([event]);

  if (args.id && triggerId !== 'draft') {
    const next = existing.map((item) =>
      item.id === triggerId ? { ...item, lastFiredAt: now, updatedAt: now } : item,
    );
    savePreviewScheduledTriggers(next);
  }

  return {
    triggerId,
    topic,
    firedAt: now,
    matchedRuleCount: matched,
    dispatchedAcpCount: 0,
  };
}
