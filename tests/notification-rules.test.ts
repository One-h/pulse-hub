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
  isPresetInstalled,
  parseConditionInputValue,
  presetToNotificationRule,
  topicMatchesPattern,
} from '../src/canvas-runtime/notificationRules';
import { HybridCanvas } from '../src/components/HybridCanvas';
import { SettingsModal } from '../src/components/SettingsModal';
import { WidgetConfigModal } from '../src/components/WidgetConfigModal';
import { I18nProvider } from '../src/i18n';
import type {
  NotificationHistoryEntry,
  NotificationRule,
  TopicSummary,
  WidgetBundleDto,
} from '../src/generated/protocol';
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
    expect(ruleFromPreset.actions.highlightWidgetId).toBe('com.pulsehub.pulse-radar');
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
          notificationHistory: history,
          busTopics: liveTopics,
          notificationTopicFilter: {
            widgetId: radarEntry.id,
            widgetName: radarEntry.package.manifest.name,
            topics: radarEntry.package.manifest.topics,
          },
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
    expect(settingsHtml).toContain('未读 1');
    expect(settingsHtml).toContain('data-testid="notif-topic-filter-banner"');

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
          toolMode: 'select',
          spaceHeld: false,
          effectiveMode: 'select',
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
          onChangeToolMode: vi.fn(),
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
});
