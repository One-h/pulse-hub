import {
  HUB_TOPICS,
  type HubBusEvent,
  type WebhookDeliveryEntry,
  type WebhookPreset,
  type WebhookTarget,
  type WebhookTestSendResult,
} from '@contracts';
import { emitPreviewBusEvent } from './previewEventBridge';

const PREVIEW_WEBHOOKS_KEY = 'pulse-hub:preview:webhook-targets';
const PREVIEW_WEBHOOK_DELIVERIES_KEY = 'pulse-hub:preview:webhook-deliveries';
const PREVIEW_WEBHOOKS_SEEDED_KEY = 'pulse-hub:preview:webhooks-seeded';
const MAX_PREVIEW_DELIVERIES = 100;

function isLoopbackHost(host: string): boolean {
  const clean = host.trim().replace(/^\[|\]$/g, '').toLowerCase();
  return clean === 'localhost' || clean === '127.0.0.1' || clean === '::1';
}

function isBlockedMetadataHost(host: string): boolean {
  const clean = host.trim().replace(/^\[|\]$/g, '').toLowerCase();
  return (
    clean === '169.254.169.254' ||
    clean === 'metadata.google.internal' ||
    clean.startsWith('169.254.') ||
    clean.includes('169.254.169.254')
  );
}

function validatePreviewWebhookUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return 'webhook URL cannot be empty';
  if (/\s/.test(trimmed)) return 'webhook URL cannot contain whitespace';
  const sepIdx = trimmed.indexOf('://');
  if (sepIdx <= 0) return 'webhook URL must start with https:// or http://127.0.0.1';
  const scheme = trimmed.slice(0, sepIdx).toLowerCase();
  const afterScheme = trimmed.slice(sepIdx + 3);
  if (scheme.includes('{') || scheme.includes('}')) {
    return 'webhook URL scheme cannot contain placeholders';
  }
  const endIdx = afterScheme.search(/[/?#]/);
  const authority = endIdx >= 0 ? afterScheme.slice(0, endIdx) : afterScheme;
  const rest = endIdx >= 0 ? afterScheme.slice(endIdx) : '';
  if (authority.includes('{') || authority.includes('}')) {
    return 'webhook URL host cannot contain secret placeholders';
  }
  const sanitizedRest = rest.replace(/\{\{\s*secret:[^}\s]+\s*\}\}/g, 'secret_placeholder');
  if (sanitizedRest.includes('{') || sanitizedRest.includes('}')) {
    return 'webhook URL only supports {{secret:key_name}} placeholders';
  }
  let parsed: URL;
  try {
    parsed = new URL(`${scheme}://${authority}${sanitizedRest}`);
  } catch {
    return 'webhook URL is not a valid URL';
  }
  if (parsed.username || parsed.password) {
    return 'webhook URL cannot embed credentials';
  }
  if (isBlockedMetadataHost(parsed.hostname)) {
    return 'webhook URL host is blocked for security';
  }
  if (parsed.protocol === 'https:') return null;
  if (parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname)) return null;
  return 'webhook URL must use https:// (http:// is allowed only for localhost or 127.0.0.1)';
}

function seedPreviewTargets(): WebhookTarget[] {
  const now = Date.now();
  return [
    {
      id: 'preview-whk-feishu',
      name: '值班飞书群',
      enabled: true,
      preset: 'feishu',
      url: 'https://open.feishu.cn/open-apis/bot/v2/hook/{{secret:feishu_webhook_token}}',
      headers: {},
      lastDeliveryStatus: 'delivered',
      lastDeliveryHttpStatus: 200,
      lastDeliveryError: null,
      lastDeliveryAt: now - 15 * 60_000,
      createdAt: now - 86_400_000,
      updatedAt: now - 15 * 60_000,
    },
  ];
}

function seedPreviewDeliveries(): WebhookDeliveryEntry[] {
  const now = Date.now();
  return [
    {
      id: 'preview-whd-1',
      targetId: 'preview-whk-feishu',
      targetName: '值班飞书群',
      preset: 'feishu',
      ruleId: 'builtin-away-long-task',
      ruleName: '长任务完成提醒',
      topic: 'away.task.finished',
      eventType: 'long_task_finished',
      title: '长任务已完成 · 重构认证模块',
      summary: '会话耗时 2m 14s，已进入完成状态。',
      durationSec: 134,
      status: 'delivered',
      httpStatus: 200,
      attempts: 1,
      errorMessage: null,
      isTest: false,
      deliveredAt: now - 15 * 60_000,
    },
  ];
}

function ensurePreviewWebhooksSeeded(): void {
  if (typeof window === 'undefined') return;
  try {
    if (window.localStorage.getItem(PREVIEW_WEBHOOKS_SEEDED_KEY)) return;
    window.localStorage.setItem(PREVIEW_WEBHOOKS_SEEDED_KEY, '1');
    if (!window.localStorage.getItem(PREVIEW_WEBHOOKS_KEY)) {
      window.localStorage.setItem(PREVIEW_WEBHOOKS_KEY, JSON.stringify(seedPreviewTargets()));
    }
    if (!window.localStorage.getItem(PREVIEW_WEBHOOK_DELIVERIES_KEY)) {
      window.localStorage.setItem(
        PREVIEW_WEBHOOK_DELIVERIES_KEY,
        JSON.stringify(seedPreviewDeliveries()),
      );
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function loadPreviewWebhookTargets(): WebhookTarget[] {
  if (typeof window === 'undefined') return seedPreviewTargets();
  ensurePreviewWebhooksSeeded();
  try {
    const raw = window.localStorage.getItem(PREVIEW_WEBHOOKS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as WebhookTarget[]) : [];
  } catch {
    return [];
  }
}

function savePreviewWebhookTargets(targets: readonly WebhookTarget[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREVIEW_WEBHOOKS_SEEDED_KEY, '1');
    window.localStorage.setItem(PREVIEW_WEBHOOKS_KEY, JSON.stringify(targets));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadPreviewWebhookDeliveries(): WebhookDeliveryEntry[] {
  if (typeof window === 'undefined') return seedPreviewDeliveries();
  ensurePreviewWebhooksSeeded();
  try {
    const raw = window.localStorage.getItem(PREVIEW_WEBHOOK_DELIVERIES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as WebhookDeliveryEntry[]) : [];
  } catch {
    return [];
  }
}

function savePreviewWebhookDeliveries(entries: readonly WebhookDeliveryEntry[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREVIEW_WEBHOOKS_SEEDED_KEY, '1');
    window.localStorage.setItem(
      PREVIEW_WEBHOOK_DELIVERIES_KEY,
      JSON.stringify(entries.slice(0, MAX_PREVIEW_DELIVERIES)),
    );
  } catch {
    // Ignore storage quota errors
  }
}

function emitPreviewWebhookUpdated(
  action: string,
  targetId: string | null,
  enabled: boolean | null,
  updatedAt: number,
): void {
  const evt: HubBusEvent<typeof HUB_TOPICS.webhookTargetsUpdated> = {
    topic: HUB_TOPICS.webhookTargetsUpdated,
    payload: {
      action,
      targetId,
      enabled,
      updatedAt,
    },
    ts: updatedAt,
    source: `ui:webhook.${action}`,
  };
  emitPreviewBusEvent(evt);
}

export function previewListWebhookTargets(): WebhookTarget[] {
  return loadPreviewWebhookTargets();
}

export function previewSaveWebhookTarget(target: WebhookTarget): WebhookTarget {
  const name = (target.name ?? '').trim();
  if (!name) throw new Error('webhook target name cannot be empty');
  const urlErr = validatePreviewWebhookUrl(target.url ?? '');
  if (urlErr) throw new Error(urlErr);

  const now = Date.now();
  const targets = loadPreviewWebhookTargets();
  const id =
    target.id?.trim() || `whk-${Math.random().toString(36).slice(2, 10)}${now.toString(36).slice(-4)}`;
  const existing = targets.find((t) => t.id === id);
  const saved: WebhookTarget = {
    id,
    name,
    enabled: Boolean(target.enabled ?? true),
    preset: (target.preset ?? 'generic_json') as WebhookPreset,
    url: target.url.trim(),
    headers: { ...(target.headers ?? {}) },
    lastDeliveryStatus: existing?.lastDeliveryStatus ?? null,
    lastDeliveryHttpStatus: existing?.lastDeliveryHttpStatus ?? null,
    lastDeliveryError: existing?.lastDeliveryError ?? null,
    lastDeliveryAt: existing?.lastDeliveryAt ?? null,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  const next = existing ? targets.map((t) => (t.id === id ? saved : t)) : [...targets, saved];
  savePreviewWebhookTargets(next);
  emitPreviewWebhookUpdated('upsert', saved.id ?? null, saved.enabled ?? null, now);
  return saved;
}

export function previewSetWebhookTargetEnabled(id: string, enabled: boolean): WebhookTarget | null {
  const now = Date.now();
  const targets = loadPreviewWebhookTargets();
  const existing = targets.find((t) => t.id === id);
  if (!existing) return null;
  const updated: WebhookTarget = { ...existing, enabled, updatedAt: now };
  savePreviewWebhookTargets(targets.map((t) => (t.id === id ? updated : t)));
  emitPreviewWebhookUpdated('toggle', id, enabled, now);
  return updated;
}

export function previewDeleteWebhookTarget(id: string): boolean {
  const targets = loadPreviewWebhookTargets();
  const next = targets.filter((t) => t.id !== id);
  if (next.length === targets.length) return false;
  savePreviewWebhookTargets(next);
  emitPreviewWebhookUpdated('delete', id, null, Date.now());
  return true;
}

export function previewTestSendWebhookTarget(args: {
  id?: string | null;
  target?: WebhookTarget | null;
}): WebhookTestSendResult {
  const targets = loadPreviewWebhookTargets();
  const resolved = args.target ?? targets.find((t) => t.id === args.id);
  if (!resolved) {
    throw new Error('webhook target not found');
  }
  const urlErr = validatePreviewWebhookUrl(resolved.url ?? '');
  const now = Date.now();
  const delivered = urlErr === null;
  const result: WebhookTestSendResult = {
    targetId: resolved.id ?? '',
    targetName: resolved.name,
    delivered,
    httpStatus: delivered ? 200 : null,
    attempts: 1,
    errorMessage: urlErr,
    deliveredAt: now,
  };

  if (resolved.id && targets.some((t) => t.id === resolved.id)) {
    const entry: WebhookDeliveryEntry = {
      id: `whd-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      targetId: resolved.id,
      targetName: resolved.name,
      preset: resolved.preset ?? 'generic_json',
      ruleId: null,
      ruleName: null,
      topic: 'webhook.test',
      eventType: 'webhook_test',
      title: 'Pulse Hub Webhook 测试',
      summary: '出站提醒通道连接正常（预览模式模拟送达）。',
      durationSec: null,
      status: delivered ? 'delivered' : 'failed',
      httpStatus: result.httpStatus,
      attempts: 1,
      errorMessage: result.errorMessage,
      isTest: true,
      deliveredAt: now,
    };
    savePreviewWebhookDeliveries([entry, ...loadPreviewWebhookDeliveries()]);
    savePreviewWebhookTargets(
      targets.map((t) =>
        t.id === resolved.id
          ? {
              ...t,
              lastDeliveryStatus: entry.status,
              lastDeliveryHttpStatus: entry.httpStatus,
              lastDeliveryError: entry.errorMessage,
              lastDeliveryAt: now,
            }
          : t,
      ),
    );
  }
  emitPreviewWebhookUpdated('test', resolved.id ?? null, null, now);
  return result;
}

export function previewListWebhookDeliveries(
  targetId?: string | null,
  limit?: number | null,
): WebhookDeliveryEntry[] {
  const all = loadPreviewWebhookDeliveries();
  const filtered = targetId ? all.filter((d) => d.targetId === targetId) : all;
  return filtered.slice(0, Math.max(1, Math.min(MAX_PREVIEW_DELIVERIES, limit ?? 100)));
}

export function previewClearWebhookDeliveries(): number {
  const existing = loadPreviewWebhookDeliveries();
  savePreviewWebhookDeliveries([]);
  emitPreviewWebhookUpdated('clear_history', null, null, Date.now());
  return existing.length;
}
