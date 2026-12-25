import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { NotificationsSettingsTab, DEFAULT_NOTIFICATION_SETTINGS } from '@features/notifications';
import {
  buildQuickBoundNotificationRule,
  createDraftFromTrigger,
  draftToTrigger,
  findLinkedAgentRule,
  isValidFiveFieldCron,
} from '../src/features/notifications/model/scheduledTriggers';
import { computePreviewNextFireAt } from '../src/platform/preview/previewScheduleHandlers';
import { I18nProvider } from '@shared/i18n';

const CJK_RE = /[\u4e00-\u9fff]/;

describe('L1: Scheduled Triggers model, cron calculation, and Settings UI', () => {
  it('validates daily, weekdays, 5-field cron, wake triggers, and rejects invalid/sub-minute specs', () => {
    expect(isValidFiveFieldCron('0 9 * * 1-5')).toBe(true);
    expect(isValidFiveFieldCron('*/5 9-18 1,15 JAN-DEC MON-FRI')).toBe(true);
    expect(isValidFiveFieldCron('*/10 * * * * *')).toBe(false);
    expect(isValidFiveFieldCron('*/0 * * * *')).toBe(false);
    expect(isValidFiveFieldCron('60 * * * *')).toBe(false);
    expect(isValidFiveFieldCron('5-1 * * * *')).toBe(false);

    const draft = createDraftFromTrigger(null, null, 'zh-CN');
    draft.name = 'Morning Brief';
    draft.scheduleKind = 'weekdays_time';
    draft.scheduleExpr = '9:5';
    draft.quickBindEnabled = true;
    draft.quickBindTargetSessionId = 'acp-1';
    const parsed = draftToTrigger(draft, 'zh-CN');
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.trigger.scheduleExpr).toBe('09:05');
      const rule = buildQuickBoundNotificationRule(
        { ...parsed.trigger, id: 'sched-1', topic: 'schedule.sched-1' },
        draft,
        null,
        'zh-CN',
      );
      expect(rule.topic).toBe('schedule.sched-1');
      expect(rule.actions?.routeToAcpSession?.enabled).toBe(true);
      expect(rule.actions?.routeToAcpSession?.targetSessionId).toBe('acp-1');
      expect(findLinkedAgentRule({ ...parsed.trigger, id: 'sched-1' }, [rule])?.id).toBe(rule.id);
    }

    const badPayloadDraft = createDraftFromTrigger(null, null, 'en-US');
    badPayloadDraft.name = 'Bad';
    badPayloadDraft.rawPayloadJson = '[1, 2, 3]';
    expect(draftToTrigger(badPayloadDraft, 'en-US').ok).toBe(false);
  });

  it('computes preview nextFireAt accurately across daily, weekdays, cron, and on_wake_once_daily', () => {
    // 2026-12-25T08:30:00Z (Friday)
    const friMorningUtc = Date.UTC(2026, 11, 25, 8, 30, 0);
    expect(computePreviewNextFireAt('daily_time', '09:00', 'UTC', true, friMorningUtc)).toBe(
      Date.UTC(2026, 11, 25, 9, 0, 0),
    );
    expect(computePreviewNextFireAt('weekdays_time', '08:00', 'UTC', true, friMorningUtc)).toBe(
      Date.UTC(2026, 11, 28, 8, 0, 0),
    );
    expect(computePreviewNextFireAt('cron', '0 17 * * 5', 'UTC', true, friMorningUtc)).toBe(
      Date.UTC(2026, 11, 25, 17, 0, 0),
    );
    expect(
      computePreviewNextFireAt(
        'on_wake_once_daily',
        '09:00',
        'UTC',
        true,
        friMorningUtc,
        Date.UTC(2026, 11, 25, 7, 0, 0),
      ),
    ).toBe(Date.UTC(2026, 11, 26, 9, 0, 0));
    expect(computePreviewNextFireAt('daily_time', '09:00', 'UTC', false, friMorningUtc)).toBeNull();
  });

  it('renders schedules subtab button in both zh-CN and en-US without stray CJK or default-mode jargon', () => {
    const props = {
      bundles: [],
      acpSessions: [],
      rules: [],
      scheduledTriggers: [
        {
          id: 'sched-demo',
          name: 'Daily Brief',
          enabled: true,
          topic: 'schedule.sched-demo',
          scheduleKind: 'daily_time' as const,
          scheduleExpr: '09:00',
          timezone: 'local',
          missedPolicy: 'skip' as const,
          nextFireAt: Date.UTC(2026, 11, 26, 1, 0, 0),
          lastFiredAt: null,
        },
      ],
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

    const zhHtml = renderToStaticMarkup(
      React.createElement(I18nProvider, { locale: 'zh-CN' }, React.createElement(NotificationsSettingsTab, props)),
    );
    expect(zhHtml).toContain('data-testid="notif-subtab-schedules"');
    expect(zhHtml).toContain('定时触发器');
    expect(zhHtml).not.toContain('routeToAcpSession');
    expect(zhHtml).not.toContain('EventBus');

    const enHtml = renderToStaticMarkup(
      React.createElement(I18nProvider, { locale: 'en-US' }, React.createElement(NotificationsSettingsTab, props)),
    );
    expect(enHtml).toContain('data-testid="notif-subtab-schedules"');
    expect(enHtml).toContain('Schedules');
    expect(enHtml).not.toMatch(CJK_RE);
  });
});
