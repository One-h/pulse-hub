import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  collectDiscoveredTopics,
  createEmptyPreviewRuleRuntime,
  DEFAULT_NOTIFICATION_SETTINGS,
  evaluatePreviewEventAgainstRules,
  extractPreviewJsonPath,
  filterRulesForTopics,
  interpolatePreviewTemplate,
  isPresetInstalled,
  parseConditionInputValue,
  presetToNotificationRule,
  topicMatchesPattern,
} from '../src/canvas-runtime/notificationRules';
import {
  checkOsNotificationPermission,
  normalizeNotificationSettings,
  requestOsNotificationPermission,
  sendTestOsNotification,
} from '../src/canvas-runtime/osNotifications';
import { HybridCanvas } from '../src/components/HybridCanvas';
import { NotificationCenterDrawer } from '../src/components/NotificationCenterDrawer';
import { SettingsModal } from '../src/components/SettingsModal';
import { WidgetConfigModal } from '../src/components/WidgetConfigModal';
import { dispatchHubSystemEvent } from '../src/hooks/useBusEvents';
import { I18nProvider } from '../src/i18n';
import type {
  AcpRoutingHistoryEntry,
  AcpSessionCardRecord,
  NotificationHistoryEntry,
  NotificationRule,
  TopicSummary,
} from '@contracts';
import type { WidgetBundleDto } from '../src/canvas-runtime/canvasSync';
import { DEFAULT_DESKTOP_SETTINGS } from '../src/theme/desktopConfig';
import { THEMES } from '../src/theme/tokens';
import { BUILTIN_WIDGET_CATALOG } from '../src/widgets/builtinCatalog';

describe('L1: Notification Rule Engine Helpers, Presets & UI State Sync', () => {
  it('evaluates nested paths, wildcard topics, sustained forSec, cooldownSec, mute, and presets', () => {
    expect(topicMatchesPattern('alerts.*', 'alerts.webhook')).toBe(true);
    expect(topicMatchesPattern('alerts.*', 'alerts.ci.build')).toBe(true);
    expect(topicMatchesPattern('alerts.*', 'alerts')).toBe(false);
    expect(topicMatchesPattern('*', 'hub.widget.updated')).toBe(false);
    expect(topicMatchesPattern('hub.*', 'hub.widget.updated')).toBe(true);

    const payload = { summary: { totalWaiting: 2 }, engines: [{ name: 'Codex', waiting: 1 }] };
    expect(extractPreviewJsonPath(payload, '$.summary.totalWaiting')).toBe(2);
    expect(extractPreviewJsonPath(payload, 'engines[0].name')).toBe('Codex');
    expect(extractPreviewJsonPath(payload, 'engines.0.waiting')).toBe(1);

    expect(parseConditionInputValue('90', 'gt')).toBe(90);
    expect(parseConditionInputValue('true', 'eq')).toBe(true);
    expect(parseConditionInputValue('error', 'eq')).toBe('error');
    expect(parseConditionInputValue('false', 'exists')).toBe(false);

    const radarPkg = BUILTIN_WIDGET_CATALOG.find((w) => w.id === 'com.pulsehub.pulse-radar')!.package;
    const preset = radarPkg.manifest.notificationPresets![0];
    const ruleFromPreset = presetToNotificationRule(radarPkg.manifest.id, preset);
    expect(ruleFromPreset.topic).toBe('system.pulse');
    expect(ruleFromPreset.forSec).toBe(60);
    expect(ruleFromPreset.actions?.highlightWidgetId).toBe('com.pulsehub.pulse-radar');
    expect(isPresetInstalled([ruleFromPreset], radarPkg.manifest.id, preset)).toBe(true);

    const runtime = createEmptyPreviewRuleRuntime();
    const muted = { ...DEFAULT_NOTIFICATION_SETTINGS, notificationsMuted: true };
    const unmuted = { ...DEFAULT_NOTIFICATION_SETTINGS, notificationsMuted: false };

    // t=0: starts pending window (forSec = 60)
    expect(
      evaluatePreviewEventAgainstRules(
        { topic: 'system.pulse', payload: { cpuPercent: 95 }, ts: 1000, source: 'test' },
        [ruleFromPreset],
        unmuted,
        runtime,
        1000,
      ).triggers,
    ).toHaveLength(0);

    // t=61s while muted -> suppressed
    expect(
      evaluatePreviewEventAgainstRules(
        { topic: 'system.pulse', payload: { cpuPercent: 95 }, ts: 61_000, source: 'test' },
        [ruleFromPreset],
        muted,
        runtime,
        61_000,
      ).triggers,
    ).toHaveLength(0);

    // t=62s unmuted -> fires with interpolated template & highlightWidgetId!
    const fired = evaluatePreviewEventAgainstRules(
      { topic: 'system.pulse', payload: { cpuPercent: 96.4 }, ts: 62_000, source: 'test' },
      [ruleFromPreset],
      unmuted,
      runtime,
      62_000,
    ).triggers;
    expect(fired).toHaveLength(1);
    expect(fired[0].title).toContain('96.4');
    expect(fired[0].highlightWidgetId).toBe('com.pulsehub.pulse-radar');

    // t=100s within 300s cooldown -> suppressed
    expect(
      evaluatePreviewEventAgainstRules(
        { topic: 'system.pulse', payload: { cpuPercent: 99 }, ts: 100_000, source: 'test' },
        [ruleFromPreset],
        unmuted,
        runtime,
        100_000,
      ).triggers,
    ).toHaveLength(0);
  });

  it('collects discovered live topics, filters rules by widget topics, and renders Settings + Config + Card highlight', () => {
    const radarEntry = BUILTIN_WIDGET_CATALOG.find((w) => w.id === 'com.pulsehub.pulse-radar')!;
    const bundles: WidgetBundleDto[] = [
      {
        package: radarEntry.package,
        state: null,
        layout: {
          canvasId: 'default',
          widgetId: radarEntry.id,
          x: 60,
          y: 80,
          w: 340,
          h: 200,
          visible: true,
          zIndex: 1,
        },
      },
    ];
    const liveTopics: TopicSummary[] = [
      { topic: 'system.pulse', sampleCount: 5, lastTs: 5000 },
      { topic: 'hub.widget.updated', sampleCount: 1, lastTs: 4000 },
    ];
    const discovered = collectDiscoveredTopics(liveTopics, bundles);
    expect(discovered.map((t) => t.topic)).toEqual(['system.pulse', 'ci.build']);
    expect(discovered[0].sampleCount).toBe(5);

    const rules: NotificationRule[] = [
      {
        id: 'r-cpu',
        name: 'CPU High',
        enabled: true,
        topic: 'system.pulse',
        matchMode: 'all',
        conditions: [{ path: 'cpuPercent', op: 'gt', value: 85 }],
        forSec: 30,
        cooldownSec: 300,
        actions: {
          osNotification: { enabled: true, title: 'CPU High', body: '{{cpuPercent}}%' },
          highlightWidgetId: radarEntry.id,
          summonEdge: 'right',
        },
        sourceWidgetId: radarEntry.id,
        createdAt: 1000,
        updatedAt: 1000,
      },
      {
        id: 'r-other',
        name: 'Git Dirty',
        enabled: true,
        topic: 'dev.git',
        matchMode: 'all',
        conditions: [],
        forSec: 0,
        cooldownSec: 60,
        actions: {},
        createdAt: 1000,
        updatedAt: 1000,
      },
    ];
    expect(filterRulesForTopics(rules, ['system.pulse']).map((r) => r.id)).toEqual(['r-cpu']);

    const history: NotificationHistoryEntry[] = [
      {
        id: 'h1',
        ruleId: 'r-cpu',
        ruleName: 'CPU High',
        topic: 'system.pulse',
        title: 'CPU High',
        body: '94%',
        highlightWidgetId: radarEntry.id,
        summonEdge: 'right',
        read: false,
        isTest: false,
        firedAt: 1765000000000,
      },
    ];

    const settingsHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(SettingsModal, {
          open: true,
          tab: 'notifications',
          runtime: null,
          activeTheme: THEMES.obsidian,
          desktopSettings: DEFAULT_DESKTOP_SETTINGS,
          hotkeyRegistered: false,
          hotkeyError: null,
          canvases: [{ id: 'default', name: '默认画布', sortOrder: 0 }],
          agents: [],
          agentPref: { selectedId: '', customCommand: '', customArgs: '' },
          installedWidgetIds: new Set([radarEntry.id]),
          galleryBusyId: null,
          bundles,
          notificationRules: rules,
          notificationSettings: DEFAULT_NOTIFICATION_SETTINGS,
          unreadNotificationCount: history.filter((item) => !item.read).length,
          busTopics: liveTopics,
          notificationTopicFilter: {
            widgetId: radarEntry.id,
            widgetName: radarEntry.package.manifest.name,
            topics: radarEntry.package.manifest.topics ?? [],
          },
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
    expect(settingsHtml).toContain('data-testid="notifications-settings-tab"');
    expect(settingsHtml).toContain('CPU High');
    expect(settingsHtml).toContain('data-testid="notif-topic-filter-banner"');
    expect(settingsHtml).toContain('data-testid="notif-open-center-btn"');
    expect(settingsHtml).not.toContain('data-testid="notif-history-box"');
    expect(settingsHtml).not.toContain('data-testid="notif-routing-history-box"');
    expect(settingsHtml).not.toContain('class="settings-tab-badge"');

    const configHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(WidgetConfigModal, {
          bundle: bundles[0],
          currentConfig: {},
          secretKeys: [],
          saving: false,
          notificationRules: rules,
          onCreateSecret: vi.fn(),
          onSave: vi.fn(),
          onOpenNotificationsForWidget: vi.fn(),
          onEnableNotificationPreset: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    );
    expect(configHtml).toContain('配置此卡提醒');
    expect(configHtml).toContain('CPU 持续高负载告警');

    const canvasHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(HybridCanvas, {
          activeCanvasId: 'default',
          bundles,
          states: {},
          tokens: THEMES.obsidian,
          viewport: { offsetX: 0, offsetY: 0, scale: 1 },
          marqueeMode: false,
          spaceHeld: false,
          windowHidden: false,
          lowPower: false,
          pulseSignal: null,
          highlightedWidgets: {
            [radarEntry.id]: {
              historyId: 'h1',
              ruleId: 'r-cpu',
              ruleName: 'CPU High',
              title: 'CPU High',
              body: '94%',
              firedAt: 1765000000000,
            },
          },
          runningActionKey: null,
          lastActionOutcome: null,
          onViewportChange: vi.fn(),
          onChangeMarqueeMode: vi.fn(),
          onSpaceHeldChange: vi.fn(),
          onLayoutChange: vi.fn(),
          onOpenConfig: vi.fn(),
          onOpenWidgetNotifications: vi.fn(),
          onDismissWidgetHighlight: vi.fn(),
          onTriggerAction: vi.fn(),
          onTriggerActionById: vi.fn(() => ({ ok: true })),
          onSandboxStateUpdate: vi.fn(),
          onRemixWidget: vi.fn(),
          onRemoveFromCanvas: vi.fn(),
          onExportWidget: vi.fn(),
          onDeleteWidget: vi.fn(),
        }),
      ),
    );
    expect(canvasHtml).toContain('widget-frame-alert');
    expect(canvasHtml).toContain('data-alert-highlighted="true"');
    expect(canvasHtml).toContain('🔔 提醒 ×');
  });

  it('supports routeToAcpSession, dedupKey persistence across reloads, TTL expiry, and decoupled autoRoutingPaused', () => {
    const store = new Map<string, string>();
    const prevWindow = globalThis.window;
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => {
            store.set(k, v);
          },
        },
      },
    });

    try {
      const rule: NotificationRule = {
        id: 'rule-acp-dedup',
        name: 'Route Incident',
        enabled: true,
        topic: 'ops.incident',
        matchMode: 'all',
        conditions: [],
        forSec: 0,
        cooldownSec: 0,
        dedupKeyTemplate: '{{issue.id}}',
        dedupTtlSec: 60,
        actions: {
          osNotification: {
            enabled: true,
            title: 'Incident {{issue.id}}',
            body: '{{summary}}',
          },
          routeToAcpSession: {
            enabled: true,
            targetSessionId: 'acp-ops-1',
            promptTemplate: 'Triage {{issue.id}} ({{topic}}): {{payload}}',
          },
        },
        sourceWidgetId: 'com.example.tracker',
        createdAt: 1,
        updatedAt: 1,
      };

      expect(
        interpolatePreviewTemplate('Triage {{issue.id}}: {{payload}}', {
          topic: 'ops.incident',
          payload: { issue: { id: 'INC-7' }, apiToken: 'secret-val' },
          ts: 1000,
          source: 'push:http',
        }),
      ).toContain('[REDACTED]');

      const runtime1 = createEmptyPreviewRuleRuntime();
      const first = evaluatePreviewEventAgainstRules(
        {
          topic: 'ops.incident',
          payload: { issue: { id: 'INC-7' }, summary: 'DB timeout', secretKey: 'xyz' },
          ts: 10_000,
          source: 'widget:com.example.tracker',
        },
        [rule],
        { ...DEFAULT_NOTIFICATION_SETTINGS, notificationsMuted: false, autoRoutingPaused: false },
        runtime1,
        10_000,
      );
      expect(first.triggers).toHaveLength(1);
      expect(first.acpDispatches).toHaveLength(1);
      expect(first.acpDispatches[0].renderedPrompt).toContain('Triage INC-7 (ops.incident):');
      expect(first.acpDispatches[0].renderedPrompt).toContain('[REDACTED]');

      // Recreate runtime cleanly (simulating app restart): persisted dedup skips INC-7 within 60s TTL
      const runtime2 = createEmptyPreviewRuleRuntime();
      const second = evaluatePreviewEventAgainstRules(
        {
          topic: 'ops.incident',
          payload: { issue: { id: 'INC-7' }, summary: 'DB timeout again' },
          ts: 35_000,
          source: 'widget:com.example.tracker',
        },
        [rule],
        { ...DEFAULT_NOTIFICATION_SETTINGS, notificationsMuted: false, autoRoutingPaused: false },
        runtime2,
        35_000,
      );
      expect(second.triggers).toHaveLength(0);
      expect(second.acpDispatches).toHaveLength(0);
      expect(second.skippedRoutingEntries).toHaveLength(1);
      expect(second.skippedRoutingEntries[0].status).toBe('dedup_skipped');
      expect(second.skippedRoutingEntries[0].dedupKey).toBe('INC-7');

      // Different dedup key triggers immediately while global autoRoutingPaused=true blocks ACP only (alerts continue!)
      const pausedEval = evaluatePreviewEventAgainstRules(
        {
          topic: 'ops.incident',
          payload: { issue: { id: 'INC-8' }, summary: 'CPU spike' },
          ts: 40_000,
          source: 'push:http',
        },
        [rule],
        { ...DEFAULT_NOTIFICATION_SETTINGS, notificationsMuted: false, autoRoutingPaused: true },
        runtime2,
        40_000,
      );
      expect(pausedEval.triggers).toHaveLength(1);
      expect(pausedEval.acpDispatches).toHaveLength(0);

      // Muted alerts=true + autoRoutingPaused=false -> ACP route STILL fires while alerts stay silent!
      const mutedEval = evaluatePreviewEventAgainstRules(
        {
          topic: 'ops.incident',
          payload: { issue: { id: 'INC-9' }, summary: 'Disk alert' },
          ts: 45_000,
          source: 'push:http',
        },
        [rule],
        { ...DEFAULT_NOTIFICATION_SETTINGS, notificationsMuted: true, autoRoutingPaused: false },
        runtime2,
        45_000,
      );
      expect(mutedEval.triggers).toHaveLength(0);
      expect(mutedEval.acpDispatches).toHaveLength(1);

      // Past TTL (10_000 + 60_000 = 70_000) -> INC-7 re-triggers cleanly!
      const expiredEval = evaluatePreviewEventAgainstRules(
        {
          topic: 'ops.incident',
          payload: { issue: { id: 'INC-7' }, summary: 'Recovered then regressed' },
          ts: 75_000,
          source: 'push:http',
        },
        [rule],
        { ...DEFAULT_NOTIFICATION_SETTINGS, notificationsMuted: false, autoRoutingPaused: false },
        runtime2,
        75_000,
      );
      expect(expiredEval.acpDispatches).toHaveLength(1);

      // Verify Settings SSR renders ACP routing controls, pause toggle, and routing log
      const acpSession: AcpSessionCardRecord = {
        sessionId: 'acp-ops-1',
        canvasId: 'default',
        title: 'Ops Triage',
        engine: 'claude',
        cwd: '/tmp/repo',
        x: 80,
        y: 80,
        w: 440,
        h: 360,
        visible: true,
        zIndex: 1,
        status: 'idle',
        createdAt: 1,
        updatedAt: 1,
      };
      const routingLog: AcpRoutingHistoryEntry[] = [
        {
          id: 'rte-1',
          ruleId: rule.id ?? 'rule-1',
          ruleName: rule.name,
          topic: rule.topic,
          sourceWidgetId: 'com.example.tracker',
          targetSessionId: 'acp-ops-1',
          targetSessionLabel: 'Ops Triage',
          dedupKey: 'INC-7',
          renderedPromptPreview: 'Triage INC-7 (ops.incident)',
          status: 'dedup_skipped',
          routedAt: 35_000,
        },
      ];
      const commonSettingsProps = {
        open: true,
        tab: 'notifications' as const,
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
        acpSessions: [acpSession],
        notificationRules: [rule],
        notificationSettings: { notificationsMuted: false, autoRoutingPaused: true },
        busTopics: [],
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
      };
      const html = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { locale: 'zh-CN' },
          React.createElement(SettingsModal, commonSettingsProps),
        ),
      );
      expect(html).toContain('data-testid="notif-auto-routing-pause-switch"');
      expect(html).not.toContain('data-testid="notif-routing-history-box"');

      const rulesHtml = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { locale: 'zh-CN' },
          React.createElement(SettingsModal, {
            ...commonSettingsProps,
            notificationTopicFilter: {
              widgetId: 'com.example.tracker',
              widgetName: 'Incident Tracker',
              topics: ['ops.incident'],
            },
          }),
        ),
      );
      expect(rulesHtml).toContain('Ops Triage');
      expect(rulesHtml).not.toContain('data-testid="notif-routing-history-box"');

      const centerHtml = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { locale: 'zh-CN' },
          React.createElement(NotificationCenterDrawer, {
            open: true,
            initialTab: 'routing',
            settings: { notificationsMuted: false, autoRoutingPaused: true },
            history: [],
            acpRoutingHistory: routingLog,
            acpSessions: [acpSession],
            onMarkHistoryRead: vi.fn().mockResolvedValue(undefined),
            onClearHistory: vi.fn().mockResolvedValue(undefined),
            onClearRoutingHistory: vi.fn().mockResolvedValue(undefined),
            onFocusWidget: vi.fn(),
            onOpenRuleSettings: vi.fn(),
            onClose: vi.fn(),
          }),
        ),
      );
      expect(centerHtml).toContain('data-testid="notif-routing-history-box"');
      expect(centerHtml).toContain('Ops Triage');
      expect(centerHtml).toContain('去重跳过');
    } finally {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: prevWindow,
      });
    }
  });

  it('refreshes notification rules immediately on hub.notification.rules.updated bus sync events', async () => {
    const refreshNotificationData = vi.fn().mockResolvedValue(undefined);
    const loadCanvases = vi.fn().mockResolvedValue(undefined);
    const loadWidgets = vi.fn().mockResolvedValue(undefined);
    const loadAcpSessions = vi.fn().mockResolvedValue(undefined);
    const applyHitlSnapshot = vi.fn();

    const handled = await dispatchHubSystemEvent(
      {
        topic: 'hub.notification.rules.updated',
        payload: { action: 'upsert', ruleId: 'rule-123' },
        ts: 1765000000000,
        source: 'mcp:rule_upsert',
      },
      {
        applyHitlSnapshot,
        loadCanvases,
        loadWidgets,
        loadAcpSessions,
        refreshNotificationData,
      },
    );

    expect(handled).toBe(true);
    expect(refreshNotificationData).toHaveBeenCalledTimes(1);
    expect(loadWidgets).not.toHaveBeenCalled();

    const regularHandled = await dispatchHubSystemEvent(
      {
        topic: 'system.pulse',
        payload: { cpuPercent: 45 },
        ts: 1765000001000,
        source: 'system:pulse',
      },
      {
        applyHitlSnapshot,
        loadCanvases,
        loadWidgets,
        loadAcpSessions,
        refreshNotificationData,
      },
    );
    expect(regularHandled).toBe(false);
    expect(refreshNotificationData).toHaveBeenCalledTimes(1);
  });

  it('normalizes legacy OS notification settings and handles Tauri vs browser preview adapters', async () => {
    // Legacy settings without OS notification flags default all 4 toggles to true
    const legacy = normalizeNotificationSettings({
      notificationsMuted: false,
      autoRoutingPaused: true,
    });
    expect(legacy.osNotifyOnHitlAsk).toBe(true);
    expect(legacy.osNotifyOnAcpPermission).toBe(true);
    expect(legacy.osNotifyOnAcpComplete).toBe(true);
    expect(legacy.osNotifyOnlyWhenUnfocused).toBe(true);

    const explicit = normalizeNotificationSettings({
      notificationsMuted: true,
      osNotifyOnHitlAsk: false,
      osNotifyOnAcpPermission: false,
      osNotifyOnAcpComplete: true,
      osNotifyOnlyWhenUnfocused: false,
    });
    expect(explicit.osNotifyOnHitlAsk).toBe(false);
    expect(explicit.osNotifyOnAcpPermission).toBe(false);
    expect(explicit.osNotifyOnAcpComplete).toBe(true);
    expect(explicit.osNotifyOnlyWhenUnfocused).toBe(false);

    // Tauri runtime delegates to Rust commands
    const invokeSpy = vi.fn(async (cmd: string, args?: Record<string, unknown>): Promise<unknown> => {
      void args;
      if (cmd === 'get_os_notification_permission') {
        return { state: 'denied', pluginAvailable: true, platform: 'macos', detail: null };
      }
      if (cmd === 'request_os_notification_permission') {
        return { state: 'granted', pluginAvailable: true, platform: 'macos', detail: null };
      }
      if (cmd === 'send_test_os_notification') {
        return { sent: true, permissionState: 'granted', error: null };
      }
      throw new Error(`unexpected command ${cmd}`);
    });
    const tauriDeps = {
      isTauri: () => true,
      invokeFn: <T,>(cmd: string, args?: Record<string, unknown>) => invokeSpy(cmd, args) as Promise<T>,
    };

    expect((await checkOsNotificationPermission(tauriDeps)).state).toBe('denied');
    expect((await requestOsNotificationPermission(tauriDeps)).state).toBe('granted');
    const testRes = await sendTestOsNotification({ title: 'Test', body: 'Hello' }, tauriDeps);
    expect(testRes.sent).toBe(true);
    expect(invokeSpy).toHaveBeenCalledWith('send_test_os_notification', {
      title: 'Test',
      body: 'Hello',
    });

    // Browser preview without Notification API degrades gracefully
    const unsupportedDeps = {
      isTauri: () => false,
      getBrowserNotification: () => null,
    };
    const unsupportedPerm = await checkOsNotificationPermission(unsupportedDeps);
    expect(unsupportedPerm.state).toBe('unknown');
    expect(unsupportedPerm.platform).toBe('browser');
    const unsupportedTest = await sendTestOsNotification({ title: 'T', body: 'B' }, unsupportedDeps);
    expect(unsupportedTest.sent).toBe(false);
    expect(unsupportedTest.error).toBe('browser_preview_fallback');

    // Browser preview with granted Notification API dispatches browser notification
    const createSpy = vi.fn();
    const browserGrantedDeps = {
      isTauri: () => false,
      getBrowserNotification: () => ({
        permission: 'granted' as const,
        requestPermission: async () => 'granted' as const,
        create: createSpy,
      }),
    };
    expect((await checkOsNotificationPermission(browserGrantedDeps)).state).toBe('granted');
    const browserSent = await sendTestOsNotification(
      { title: 'Pulse Hub', body: 'Preview OK' },
      browserGrantedDeps,
    );
    expect(browserSent.sent).toBe(true);
    expect(createSpy).toHaveBeenCalledWith('Pulse Hub', { body: 'Preview OK' });
  });

  it('renders OS notifications permission status, macOS hint, buttons, and developer-mode gating in SettingsModal', () => {
    const baseProps = {
      open: true,
      tab: 'notifications' as const,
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
      acpSessions: [],
      notificationRules: [],
      notificationSettings: {
        ...DEFAULT_NOTIFICATION_SETTINGS,
        osNotifyOnAcpComplete: false,
      },
      osNotificationPermission: {
        state: 'denied' as const,
        pluginAvailable: true,
        platform: 'macos',
        detail: null,
      },
      busTopics: [],
      onRequestOsNotificationPermission: vi.fn().mockResolvedValue(undefined),
      onSendTestOsNotification: vi.fn().mockResolvedValue(undefined),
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
    };

    // Default user mode (zh-CN): clean jargon-free copy, macOS System Settings hint, disabled sub-toggle
    const zhDefaultHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(SettingsModal, { ...baseProps, developerMode: false }),
      ),
    );
    expect(zhDefaultHtml).toContain('data-testid="notif-os-panel"');
    expect(zhDefaultHtml).toContain('data-testid="notif-os-permission-pill"');
    expect(zhDefaultHtml).toContain('未授权');
    expect(zhDefaultHtml).toContain('系统设置 → 通知 → Pulse Hub');
    expect(zhDefaultHtml).toContain('申请通知权限');
    expect(zhDefaultHtml).toContain('发送测试系统通知');
    expect(zhDefaultHtml).toContain('data-testid="notif-os-hitl-ask-switch"');
    expect(zhDefaultHtml).toContain('data-testid="notif-os-acp-perm-switch"');
    expect(zhDefaultHtml).toContain('data-testid="notif-os-acp-complete-switch"');
    expect(zhDefaultHtml).toContain('data-testid="notif-os-unfocused-only-switch"');
    expect(zhDefaultHtml).not.toContain('osNotifyOnHitlAsk');
    expect(zhDefaultHtml).not.toContain('permissionRequired');
    expect(zhDefaultHtml).not.toContain('ui_ask');

    // Developer mode (en-US): surfaces protocol field names
    const enDevHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(SettingsModal, {
          ...baseProps,
          developerMode: true,
          osNotificationPermission: {
            state: 'granted',
            pluginAvailable: true,
            platform: 'macos',
            detail: null,
          },
        }),
      ),
    );
    expect(enDevHtml).toContain('Authorized');
    expect(enDevHtml).toContain('Request Permission');
    expect(enDevHtml).toContain('Send Test Notification');
    expect(enDevHtml).toContain('osNotifyOnHitlAsk');
    expect(enDevHtml).toContain('permissionRequired');
  });
});
