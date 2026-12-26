import {
  AWAY_APPROVAL_TIMEOUT_TOPIC,
  AWAY_LONG_TASK_FINISHED_TOPIC,
  DEFAULT_APPROVAL_TIMEOUT_THRESHOLD_SEC,
  DEFAULT_AWAY_APPROVAL_TIMEOUT_RULE_ID,
  DEFAULT_AWAY_LONG_TASK_RULE_ID,
  DEFAULT_LONG_TASK_THRESHOLD_SEC,
  type NotificationRule,
  type WebhookPreset,
  type WebhookTarget,
} from '@contracts';
import { getDictionary, type ResolvedLocale } from '@shared/i18n';

export const WEBHOOK_PRESETS: readonly WebhookPreset[] = [
  'feishu',
  'slack',
  'wecom',
  'bark',
  'telegram',
  'generic_json',
];

export const WEBHOOK_PRESET_URL_PLACEHOLDERS: Record<WebhookPreset, string> = {
  generic_json: 'https://example.com/webhooks/pulse?token={{secret:webhook_token}}',
  feishu: 'https://open.feishu.cn/open-apis/bot/v2/hook/{{secret:feishu_token}}',
  slack: 'https://hooks.slack.com/services/{{secret:slack_webhook_path}}',
  wecom: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key={{secret:wecom_key}}',
  bark: 'https://api.day.app/{{secret:bark_device_key}}',
  telegram: 'https://api.telegram.org/bot{{secret:tg_bot_token}}/sendMessage?chat_id=123456',
};

export interface WebhookHeaderRow {
  name: string;
  value: string;
}

export interface WebhookEditorDraft {
  id: string;
  name: string;
  enabled: boolean;
  preset: WebhookPreset;
  url: string;
  headers: WebhookHeaderRow[];
}

export function createWebhookDraft(target?: WebhookTarget | null): WebhookEditorDraft {
  if (!target) {
    return {
      id: '',
      name: '',
      enabled: true,
      preset: 'feishu',
      url: '',
      headers: [],
    };
  }
  return {
    id: target.id ?? '',
    name: target.name,
    enabled: Boolean(target.enabled ?? true),
    preset: target.preset ?? 'generic_json',
    url: target.url,
    headers: Object.entries(target.headers ?? {}).map(([name, value]) => ({ name, value })),
  };
}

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

const FORBIDDEN_HEADER_NAMES = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'upgrade',
]);

export function validateWebhookUrlInput(
  rawUrl: string,
  locale?: ResolvedLocale,
): string | null {
  const wt = getDictionary(locale).webhooksTab;
  const trimmed = rawUrl.trim();
  if (!trimmed || /\s/.test(trimmed)) return wt.validationUrlInvalid;
  const sepIdx = trimmed.indexOf('://');
  if (sepIdx <= 0) return wt.validationUrlScheme;
  const scheme = trimmed.slice(0, sepIdx).toLowerCase();
  const afterScheme = trimmed.slice(sepIdx + 3);
  if (scheme.includes('{') || scheme.includes('}')) return wt.validationUrlScheme;
  const endIdx = afterScheme.search(/[/?#]/);
  const authority = endIdx >= 0 ? afterScheme.slice(0, endIdx) : afterScheme;
  const rest = endIdx >= 0 ? afterScheme.slice(endIdx) : '';
  if (authority.includes('{') || authority.includes('}')) {
    return wt.validationUrlHostPlaceholder;
  }
  const sanitizedRest = rest.replace(/\{\{\s*secret:[^}\s]+\s*\}\}/g, 'secret_placeholder');
  if (sanitizedRest.includes('{') || sanitizedRest.includes('}')) {
    return wt.validationUrlInvalid;
  }
  let parsed: URL;
  try {
    parsed = new URL(`${scheme}://${authority}${sanitizedRest}`);
  } catch {
    return wt.validationUrlInvalid;
  }
  if (parsed.username || parsed.password) return wt.validationUrlInvalid;
  if (isBlockedMetadataHost(parsed.hostname)) return wt.validationUrlMetadataBlocked;
  if (parsed.protocol === 'https:') return null;
  if (parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname)) return null;
  return wt.validationUrlScheme;
}

export function draftToWebhookTarget(
  draft: WebhookEditorDraft,
  locale?: ResolvedLocale,
): { ok: true; target: WebhookTarget } | { ok: false; error: string } {
  const wt = getDictionary(locale).webhooksTab;
  const name = draft.name.trim();
  if (!name) return { ok: false, error: wt.validationNameRequired };
  const url = draft.url.trim();
  const urlErr = validateWebhookUrlInput(url, locale);
  if (urlErr) return { ok: false, error: urlErr };

  const headers: Record<string, string> = {};
  for (const row of draft.headers) {
    const hName = row.name.trim();
    const hVal = row.value.trim();
    if (!hName && !hVal) continue;
    if (
      !hName ||
      !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(hName) ||
      FORBIDDEN_HEADER_NAMES.has(hName.toLowerCase())
    ) {
      return { ok: false, error: wt.validationHeaderNameInvalid };
    }
    headers[hName] = hVal;
  }

  return {
    ok: true,
    target: {
      id: draft.id,
      name,
      enabled: draft.enabled,
      preset: draft.preset,
      url,
      headers,
      createdAt: 0,
      updatedAt: 0,
    },
  };
}

export function formatWebhookDuration(secs: number): string {
  if (!Number.isFinite(secs) || secs < 0) return '0s';
  const s = Math.floor(secs);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const remS = s % 60;
  if (m < 60) return remS === 0 ? `${m}m` : `${m}m ${remS}s`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return remM === 0 ? `${h}h` : `${h}h ${remM}m`;
}

export function buildDefaultAwayLongTaskRule(
  targetIds: readonly string[],
  locale?: ResolvedLocale,
): NotificationRule {
  const wt = getDictionary(locale).webhooksTab;
  return {
    id: DEFAULT_AWAY_LONG_TASK_RULE_ID,
    name: wt.awayLongTaskRuleName,
    enabled: true,
    topic: AWAY_LONG_TASK_FINISHED_TOPIC,
    matchMode: 'all',
    conditions: [],
    forSec: 0,
    cooldownSec: 60,
    dedupKeyTemplate: '{{sessionId}}-{{finishedAt}}',
    dedupTtlSec: 120,
    actions: {
      osNotification: null,
      highlightWidgetId: null,
      summonEdge: null,
      routeToAcpSession: null,
      webhookTargetIds: [...targetIds],
    },
    sourceWidgetId: null,
    createdAt: 0,
    updatedAt: 0,
  };
}

export function buildDefaultAwayApprovalTimeoutRule(
  targetIds: readonly string[],
  locale?: ResolvedLocale,
): NotificationRule {
  const wt = getDictionary(locale).webhooksTab;
  return {
    id: DEFAULT_AWAY_APPROVAL_TIMEOUT_RULE_ID,
    name: wt.awayApprovalRuleName,
    enabled: true,
    topic: AWAY_APPROVAL_TIMEOUT_TOPIC,
    matchMode: 'all',
    conditions: [],
    forSec: 0,
    cooldownSec: 30,
    dedupKeyTemplate: '{{requestId}}',
    dedupTtlSec: 86_400,
    actions: {
      osNotification: null,
      highlightWidgetId: null,
      summonEdge: null,
      routeToAcpSession: null,
      webhookTargetIds: [...targetIds],
    },
    sourceWidgetId: null,
    createdAt: 0,
    updatedAt: 0,
  };
}

export function clampAwayThresholdSec(raw: number, fallback: number): number {
  if (!Number.isFinite(raw)) return fallback;
  const rounded = Math.round(raw);
  if (rounded < 1) return 1;
  if (rounded > 86_400) return 86_400;
  return rounded;
}

export const DEFAULT_AWAY_SETTINGS_FALLBACK = {
  longTaskSec: DEFAULT_LONG_TASK_THRESHOLD_SEC,
  approvalTimeoutSec: DEFAULT_APPROVAL_TIMEOUT_THRESHOLD_SEC,
} as const;
