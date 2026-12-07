import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { isBlockedUiOverlayTarget } from '../src/canvas-runtime/canvasInteraction';
import { DEFAULT_NOTIFICATION_SETTINGS } from '../src/canvas-runtime/notificationRules';
import { AppHudHeader } from '../src/components/AppHudHeader';
import { NotificationCenterDrawer } from '../src/components/NotificationCenterDrawer';
import { SettingsModal } from '../src/components/SettingsModal';
import type {
  AcpRoutingHistoryEntry,
  AcpSessionCardRecord,
  NotificationHistoryEntry,
} from '../src/generated/protocol';
import { I18nProvider } from '../src/i18n';
import { DEFAULT_DESKTOP_SETTINGS } from '../src/theme/desktopConfig';
import { THEMES } from '../src/theme/tokens';

const SAMPLE_HISTORY: NotificationHistoryEntry[] = [
  {
    id: 'hist-unread-1',
    ruleId: 'rule-cpu',
    ruleName: 'CPU 负载峰值告警',
    topic: 'system.pulse',
    title: 'CPU 负载过高 (94.2%)',
    body: '主机 CPU 持续处于高位',
    highlightWidgetId: 'com.pulsehub.pulse-radar',
    summonEdge: null,
    payloadPreview: '{"cpuPercent":94.2}',
    read: false,
    isTest: true,
    firedAt: 1765000100000,
  },
  {
    id: 'hist-read-2',
    ruleId: 'rule-disk',
    ruleName: '磁盘容量预警',
    topic: 'disk.usage',
    title: '磁盘空间低于 15%',
    body: '请及时清理临时构建缓存',
    highlightWidgetId: null,
    summonEdge: null,
    payloadPreview: null,
    read: true,
    isTest: false,
    firedAt: 1765000000000,
  },
];

const SAMPLE_ROUTING_HISTORY: AcpRoutingHistoryEntry[] = [
  {
    id: 'rte-1',
    ruleId: 'rule-ops',
    ruleName: '生产异常自动分诊',
    topic: 'ops.incident',
    sourceWidgetId: 'com.pulsehub.webhook-alerts',
    targetSessionId: 'acp-ops-1',
    targetSessionLabel: 'Ops Triage',
    dedupKey: 'INC-402',
    renderedPromptPreview: '请排查服务异常 INC-402',
    status: 'delivered',
    errorMessage: null,
    routedAt: 1765000200000,
  },
  {
    id: 'rte-2',
    ruleId: 'rule-ops',
    ruleName: '生产异常自动分诊',
    topic: 'ops.incident',
    sourceWidgetId: 'com.pulsehub.webhook-alerts',
    targetSessionId: 'acp-ops-1',
    targetSessionLabel: 'Ops Triage',
    dedupKey: 'INC-402',
    renderedPromptPreview: '请排查服务异常 INC-402',
    status: 'dedup_skipped',
    errorMessage: null,
    routedAt: 1765000210000,
  },
];

const SAMPLE_ACP_SESSIONS: AcpSessionCardRecord[] = [
  {
    sessionId: 'acp-ops-1',
    canvasId: 'default',
    engine: 'claude',
    cwd: '/tmp/ops-triage',
    title: 'Ops Triage',
    model: null,
    permissionMode: 'ask',
    status: 'idle',
    x: 80,
    y: 120,
    w: 440,
    h: 500,
    zIndex: 5,
    visible: true,
    archived: false,
    createdAt: 1000,
    updatedAt: 2000,
  },
];

describe('Issue #149: Independent Notification Center Drawer & HUD Migration', () => {
  it('migrates unread notification badge exclusively to the top-bar notifications button and removes it from Settings', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AppHudHeader, {
          desktop: {
            desktopSettings: DEFAULT_DESKTOP_SETTINGS,
            activeEdge: null,
            resolvedLocale: 'zh-CN',
            handleUpdateDesktopSettings: vi.fn(),
          } as unknown as React.ComponentProps<typeof AppHudHeader>['desktop'],
          edgeSummon: {
            handleSummonEdge: vi.fn(),
          } as unknown as React.ComponentProps<typeof AppHudHeader>['edgeSummon'],
          hitl: {
            hitlTrayOpen: false,
            toggleHitlTray: vi.fn(),
            setHitlTrayOpen: vi.fn(),
            hitlSnapshot: {
              pendingAsks: [],
              ephemeralCards: [],
              pendingAskCount: 0,
              totalCount: 0,
              hasAttention: false,
            },
          } as unknown as React.ComponentProps<typeof AppHudHeader>['hitl'],
          agent: {
            acpOpen: false,
            toggleAcpDrawer: vi.fn(),
          } as unknown as React.ComponentProps<typeof AppHudHeader>['agent'],
          notifications: {
            notificationCenterOpen: false,
            toggleNotificationCenter: vi.fn(),
            unreadNotificationCount: 3,
            notificationSettings: DEFAULT_NOTIFICATION_SETTINGS,
            handleToggleAutoRoutingPaused: vi.fn(),
          } as unknown as React.ComponentProps<typeof AppHudHeader>['notifications'],
          toast: null,
          detailsExpanded: false,
          onToggleDetails: vi.fn(),
          onDismissToast: vi.fn(),
          onOpenSettings: vi.fn(),
          onShowToast: vi.fn(),
        }),
      ),
    );

    const notifBtnMatch = html.match(/<button[^>]*data-testid="hud-notifications-trigger"[\s\S]*?<\/button>/);
    const settingsBtnMatch = html.match(/<button[^>]*data-testid="hud-settings-trigger"[\s\S]*?<\/button>/);

    expect(notifBtnMatch?.[0]).toBeTruthy();
    expect(notifBtnMatch?.[0]).toContain('data-testid="hud-notifications-count"');
    expect(notifBtnMatch?.[0]).toContain('>3<');
    expect(notifBtnMatch?.[0]).toContain('通知');

    expect(settingsBtnMatch?.[0]).toBeTruthy();
    expect(settingsBtnMatch?.[0]).not.toContain('dock-alert-badge');
    expect(settingsBtnMatch?.[0]).not.toContain('hud-notifications-count');
  });

  it('strips concrete history and routing log blocks plus unread sidebar badge from Settings -> Notifications tab', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(SettingsModal, {
          open: true,
          tab: 'notifications',
          runtime: null,
          activeTheme: THEMES.obsidian,
          desktopSettings: DEFAULT_DESKTOP_SETTINGS,
          hotkeyRegistered: true,
          hotkeyError: null,
          canvases: [{ id: 'default', name: '默认画布', sortOrder: 0 }],
          agents: [],
          agentPref: { selectedId: 'claude-code', customCommand: '', customArgs: '' },
          installedWidgetIds: new Set<string>(),
          galleryBusyId: null,
          bundles: [],
          acpSessions: SAMPLE_ACP_SESSIONS,
          notificationRules: [],
          notificationSettings: DEFAULT_NOTIFICATION_SETTINGS,
          unreadNotificationCount: 2,
          busTopics: [],
          onOpenNotificationCenter: vi.fn(),
          onSelectTab: vi.fn(),
          onSelectTheme: vi.fn(),
          onUpdateDesktopSettings: vi.fn().mockResolvedValue(true),
          onSwitchCanvas: vi.fn(),
          onCreateCanvas: vi.fn(),
          onDeleteCanvas: vi.fn(),
          onToggleWindowVisibility: vi.fn(),
          onChangeAgentPref: vi.fn(),
          onDisconnectAgent: vi.fn(),
          onInstallBuiltinWidget: vi.fn().mockResolvedValue(undefined),
          onInstallAllBuiltinWidgets: vi.fn().mockResolvedValue(undefined),
          onRemoveBuiltinWidget: vi.fn().mockResolvedValue(undefined),
          onWidgetInstalled: vi.fn(),
          onSimulatePush: vi.fn(),
          onNotify: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    );

    expect(html).toContain('data-testid="notifications-settings-tab"');
    expect(html).toContain('data-testid="notif-os-panel"');
    expect(html).toContain('data-testid="notif-open-center-btn"');
    expect(html).not.toContain('settings-tab-badge');
    expect(html).not.toContain('data-testid="notif-history-box"');
    expect(html).not.toContain('data-testid="notif-routing-history-box"');
  });

  it('renders NotificationCenterDrawer history & routing views with developer-mode topic gating and bilingual support', () => {
    const closedHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(NotificationCenterDrawer, {
          open: false,
          settings: DEFAULT_NOTIFICATION_SETTINGS,
          history: SAMPLE_HISTORY,
          acpRoutingHistory: SAMPLE_ROUTING_HISTORY,
          acpSessions: SAMPLE_ACP_SESSIONS,
          onMarkHistoryRead: vi.fn().mockResolvedValue(undefined),
          onClearHistory: vi.fn().mockResolvedValue(undefined),
          onClearRoutingHistory: vi.fn().mockResolvedValue(undefined),
          onFocusWidget: vi.fn(),
          onOpenRuleSettings: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    );
    expect(closedHtml).toBe('');

    // Default user mode (zh-CN): no internal topic identifiers exposed, mute pill & with-acp-open supported
    const userModeHistoryHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(NotificationCenterDrawer, {
          open: true,
          acpOpen: true,
          initialTab: 'history',
          developerMode: false,
          settings: { ...DEFAULT_NOTIFICATION_SETTINGS, notificationsMuted: true },
          history: SAMPLE_HISTORY,
          acpRoutingHistory: SAMPLE_ROUTING_HISTORY,
          acpSessions: SAMPLE_ACP_SESSIONS,
          onMarkHistoryRead: vi.fn().mockResolvedValue(undefined),
          onClearHistory: vi.fn().mockResolvedValue(undefined),
          onClearRoutingHistory: vi.fn().mockResolvedValue(undefined),
          onFocusWidget: vi.fn(),
          onOpenRuleSettings: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    );

    expect(userModeHistoryHtml).toContain('data-testid="notification-center-drawer"');
    expect(userModeHistoryHtml).toContain('notif-center-drawer with-acp-open');
    expect(userModeHistoryHtml).toContain('data-testid="notif-center-muted-pill"');
    expect(userModeHistoryHtml).toContain('data-testid="notif-center-rule-settings-btn"');
    expect(userModeHistoryHtml).toContain('data-testid="notif-history-box"');
    expect(userModeHistoryHtml).toContain('CPU 负载过高 (94.2%)');
    expect(userModeHistoryHtml).toContain('规则：CPU 负载峰值告警');
    expect(userModeHistoryHtml).toContain('测试');
    expect(userModeHistoryHtml).toContain('查看卡片');
    expect(userModeHistoryHtml).toContain('标为已读');
    expect(userModeHistoryHtml).not.toContain('system.pulse');
    expect(userModeHistoryHtml).not.toContain('disk.usage');

    // Unread filter mode only includes unread entries
    const unreadOnlyHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(NotificationCenterDrawer, {
          open: true,
          initialTab: 'history',
          initialFilter: 'unread',
          developerMode: false,
          settings: DEFAULT_NOTIFICATION_SETTINGS,
          history: SAMPLE_HISTORY,
          acpRoutingHistory: SAMPLE_ROUTING_HISTORY,
          acpSessions: SAMPLE_ACP_SESSIONS,
          onMarkHistoryRead: vi.fn().mockResolvedValue(undefined),
          onClearHistory: vi.fn().mockResolvedValue(undefined),
          onClearRoutingHistory: vi.fn().mockResolvedValue(undefined),
          onFocusWidget: vi.fn(),
          onOpenRuleSettings: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    );
    expect(unreadOnlyHtml).toContain('hist-unread-1');
    expect(unreadOnlyHtml).not.toContain('hist-read-2');

    // Developer mode (en-US) on routing tab reveals internal topic and English copy
    const devModeRoutingHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(NotificationCenterDrawer, {
          open: true,
          initialTab: 'routing',
          developerMode: true,
          settings: { ...DEFAULT_NOTIFICATION_SETTINGS, autoRoutingPaused: true },
          history: SAMPLE_HISTORY,
          acpRoutingHistory: SAMPLE_ROUTING_HISTORY,
          acpSessions: SAMPLE_ACP_SESSIONS,
          onMarkHistoryRead: vi.fn().mockResolvedValue(undefined),
          onClearHistory: vi.fn().mockResolvedValue(undefined),
          onClearRoutingHistory: vi.fn().mockResolvedValue(undefined),
          onFocusWidget: vi.fn(),
          onOpenRuleSettings: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    );
    expect(devModeRoutingHtml).toContain('data-testid="notif-routing-history-box"');
    expect(devModeRoutingHtml).toContain('data-testid="notif-center-routing-paused-pill"');
    expect(devModeRoutingHtml).toContain('Delivered');
    expect(devModeRoutingHtml).toContain('Dedup Skipped');
    expect(devModeRoutingHtml).toContain('INC-402');
    expect(devModeRoutingHtml).toContain('ops.incident');
    expect(devModeRoutingHtml).toContain('Rule Settings');

    // Default mode on routing tab hides internal topic
    const userModeRoutingHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(NotificationCenterDrawer, {
          open: true,
          initialTab: 'routing',
          developerMode: false,
          settings: DEFAULT_NOTIFICATION_SETTINGS,
          history: SAMPLE_HISTORY,
          acpRoutingHistory: SAMPLE_ROUTING_HISTORY,
          acpSessions: SAMPLE_ACP_SESSIONS,
          onMarkHistoryRead: vi.fn().mockResolvedValue(undefined),
          onClearHistory: vi.fn().mockResolvedValue(undefined),
          onClearRoutingHistory: vi.fn().mockResolvedValue(undefined),
          onFocusWidget: vi.fn(),
          onOpenRuleSettings: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    );
    expect(userModeRoutingHtml).not.toContain('ops.incident');
  });

  it('treats notification-center-drawer and hitl-tray as blocked UI overlay targets for canvas shortcuts', () => {
    const insideNotifCenter = {
      closest: (sel: string) => (sel.includes('.notif-center-drawer') ? {} : null),
    };
    const insideHitl = {
      closest: (sel: string) => (sel.includes('.hitl-tray') ? {} : null),
    };
    expect(isBlockedUiOverlayTarget(insideNotifCenter)).toBe(true);
    expect(isBlockedUiOverlayTarget(insideHitl)).toBe(true);
  });
});
