import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  NotificationsSettingsTab,
  createDraftFromRule,
  draftToRule,
} from '@features/notifications';
import {
  buildDefaultAwayApprovalTimeoutRule,
  buildDefaultAwayLongTaskRule,
  createWebhookDraft,
  draftToWebhookTarget,
  validateWebhookUrlInput,
} from '../src/features/notifications/model/webhooks';
import { WebhooksSection } from '../src/features/notifications/settings/webhooks';
import { I18nProvider } from '@shared/i18n';
import type { WebhookTarget } from '@contracts';

describe('L1: Outbound Webhooks validation, rule binding, and UI copy gating', () => {
  it('allows https and explicit loopback URLs and blocks insecure or metadata hosts', () => {
    expect(
      validateWebhookUrlInput(
        'https://open.feishu.cn/open-apis/bot/v2/hook/{{secret:feishu_token}}',
        'zh-CN',
      ),
    ).toBeNull();
    expect(validateWebhookUrlInput('http://127.0.0.1:8787/hook', 'zh-CN')).toBeNull();
    expect(validateWebhookUrlInput('http://localhost:8787/hook?t={{secret:tok}}', 'en-US')).toBeNull();

    expect(validateWebhookUrlInput('http://example.com/hook', 'en-US')).toBeTruthy();
    expect(validateWebhookUrlInput('https://169.254.169.254/latest/meta-data/', 'en-US')).toBeTruthy();
    expect(validateWebhookUrlInput('http://[::ffff:169.254.169.254]/meta', 'en-US')).toBeTruthy();
    expect(validateWebhookUrlInput('https://{{secret:bad_host}}/hook', 'en-US')).toBeTruthy();
    expect(validateWebhookUrlInput('ftp://example.com/hook', 'en-US')).toBeTruthy();
  });

  it('validates webhook drafts, rejects reserved headers, and roundtrips webhookTargetIds on rules', () => {
    const badDraft = createWebhookDraft(null);
    badDraft.name = 'Ops';
    badDraft.url = 'https://hooks.slack.com/services/{{secret:slack_path}}';
    badDraft.headers = [{ name: 'Host', value: 'evil.com' }];
    expect(draftToWebhookTarget(badDraft, 'en-US').ok).toBe(false);

    const goodDraft = createWebhookDraft(null);
    goodDraft.name = 'On-call Feishu';
    goodDraft.preset = 'feishu';
    goodDraft.url = 'https://open.feishu.cn/open-apis/bot/v2/hook/{{secret:feishu_key}}';
    goodDraft.headers = [{ name: 'X-Custom', value: 'Bearer {{secret:api_key}}' }];
    const parsed = draftToWebhookTarget(goodDraft, 'en-US');
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.target.preset).toBe('feishu');
      expect(parsed.target.headers?.['X-Custom']).toBe('Bearer {{secret:api_key}}');
    }

    const longTaskRule = buildDefaultAwayLongTaskRule(['whk-1', 'whk-2'], 'zh-CN');
    expect(longTaskRule.topic).toBe('away.task.finished');
    expect(longTaskRule.actions?.webhookTargetIds).toEqual(['whk-1', 'whk-2']);

    const approvalRule = buildDefaultAwayApprovalTimeoutRule(['whk-1'], 'en-US');
    expect(approvalRule.topic).toBe('away.approval.timeout');
    expect(approvalRule.dedupKeyTemplate).toBe('{{requestId}}');

    const ruleDraft = createDraftFromRule(longTaskRule, '', 'zh-CN');
    expect(ruleDraft.webhookTargetIds).toEqual(['whk-1', 'whk-2']);
    const converted = draftToRule(ruleDraft, 'zh-CN');
    expect(converted.ok).toBe(true);
    if (converted.ok) {
      expect(converted.rule.actions?.webhookTargetIds).toEqual(['whk-1', 'whk-2']);
    }
  });

  it('keeps default UI free of internal jargon and gates technical details behind developerMode', () => {
    const sampleTarget: WebhookTarget = {
      id: 'whk-1',
      name: '值班飞书群',
      enabled: true,
      preset: 'feishu',
      url: 'https://open.feishu.cn/open-apis/bot/v2/hook/{{secret:feishu_key}}',
      headers: {},
      lastDeliveryStatus: 'delivered',
      lastDeliveryHttpStatus: 200,
      lastDeliveryAt: Date.UTC(2026, 11, 26, 2, 0, 0),
    };

    const tabProps = {
      bundles: [],
      acpSessions: [],
      rules: [],
      scheduledTriggers: [],
      webhookTargets: [sampleTarget],
      webhookDeliveries: [],
      settings: DEFAULT_NOTIFICATION_SETTINGS,
      busTopics: [],
      topicFilter: null,
      onClearTopicFilter: vi.fn(),
      onSaveRule: vi.fn().mockResolvedValue(null),
      onToggleRule: vi.fn().mockResolvedValue(undefined),
      onDeleteRule: vi.fn().mockResolvedValue(undefined),
      onTestFireRule: vi.fn().mockResolvedValue(undefined),
      onUpdateSettings: vi.fn().mockResolvedValue(undefined),
      onRefreshData: vi.fn().mockResolvedValue(undefined),
      developerMode: false,
      onNotify: vi.fn(),
    };

    const zhTabHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(NotificationsSettingsTab, tabProps),
      ),
    );
    expect(zhTabHtml).toContain('data-testid="notif-subtab-webhooks"');
    expect(zhTabHtml).toContain('出站提醒');
    expect(zhTabHtml).not.toContain('AES-256-GCM');
    expect(zhTabHtml).not.toContain('Away-from-Desk');

    const sectionProps = {
      targets: [sampleTarget],
      deliveries: [],
      rules: [],
      settings: DEFAULT_NOTIFICATION_SETTINGS,
      onSaveTarget: vi.fn().mockResolvedValue(null),
      onToggleTarget: vi.fn().mockResolvedValue(undefined),
      onDeleteTarget: vi.fn().mockResolvedValue(undefined),
      onTestSendTarget: vi.fn().mockResolvedValue(null),
      onClearDeliveries: vi.fn().mockResolvedValue(undefined),
      onSaveRule: vi.fn().mockResolvedValue(null),
      onToggleRule: vi.fn().mockResolvedValue(undefined),
      onUpdateSettings: vi.fn().mockResolvedValue(undefined),
      onRefreshData: vi.fn().mockResolvedValue(undefined),
      onNotify: vi.fn(),
    };

    const defaultHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(WebhooksSection, { ...sectionProps, isDevMode: false }),
      ),
    );
    expect(defaultHtml).not.toContain('away.task.finished');
    expect(defaultHtml).not.toContain('away.approval.timeout');
    expect(defaultHtml).not.toContain('{{secret:feishu_key}}');

    const devHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(WebhooksSection, { ...sectionProps, isDevMode: true }),
      ),
    );
    expect(devHtml).toContain('away.task.finished');
    expect(devHtml).toContain('away.approval.timeout');
    expect(devHtml).toContain('{{secret:feishu_key}}');

    const enHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(WebhooksSection, { ...sectionProps, isDevMode: false }),
      ),
    );
    expect(enHtml).toContain('Phone &amp; Bot Alerts');
    expect(enHtml).toContain('Away-from-Desk Alerts');
  });
});
