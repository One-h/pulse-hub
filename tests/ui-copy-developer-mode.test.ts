import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nProvider } from '@shared/i18n';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActionConfirmModal } from '../src/features/widgets/frame/ActionConfirmModal';
import { AcpDrawer } from '@features/agent';
import { AcpTimelineView } from '@features/agent/timeline/components/AcpTimelineView';
import { createInitialAcpRuntimeState } from '@features/agent/timeline/model/acp-timeline/hydration';
import { CanvasCard } from '../src/features/widgets/renderers/CanvasCard';
import { HtmlSandboxCard } from '../src/features/widgets/renderers/HtmlSandboxCard';
import { HudToast } from '@shared/ui/HudToast';
import { WidgetCardFrame } from '../src/features/widgets/frame/WidgetCardFrame';
import { WidgetConfigModal } from '../src/features/widgets/catalog/WidgetConfigModal';
import { WidgetGallery } from '../src/features/widgets/catalog/WidgetGallery';
import { SettingsModal } from '@features/settings';
import { DEFAULT_DESKTOP_SETTINGS } from '@shared/config/desktopSettings';
import type { SettingsModalProps } from '@shared/ui/settings-kit';
import {
  DEVELOPER_MODE_STORAGE_KEY,
  DeveloperModeContext,
  loadDeveloperMode,
  saveDeveloperMode,
} from '@shared/lib/developerMode';
import { formatErrorFeedback, normalizeErrorToastInput } from '@shared/lib/errorFeedback';
import { THEMES } from '@shared/theme/tokens';
import { BUILTIN_WIDGET_CATALOG } from '../src/features/widgets/catalog/builtinCatalog';

const BANNED_DEFAULT_JARGON = [
  'canvas-worker',
  'html-sandbox',
  'iframe sandbox',
  '--ph-',
  'CSS Variables',
  'postMessage',
  '0 FPS',
  'FROZEN · 0 FPS',
  'HIDDEN · 0 FPS',
  'SANDBOX · 0 FPS',
  'http_poll',
  'local_command',
  'com.pulsehub.',
  'SchemaCard',
  'AES-256-GCM',
];

function createSettingsProps(overrides: Partial<SettingsModalProps> = {}): SettingsModalProps {
  return {
    open: true,
    tab: 'appearance',
    runtime: null,
    activeTheme: THEMES.obsidian,
    desktopSettings: { ...DEFAULT_DESKTOP_SETTINGS },
    hotkeyRegistered: true,
    hotkeyError: null,
    canvases: [{ id: 'default', name: '默认画布', sortOrder: 0 }],
    agents: [],
    agentPref: { selectedId: 'claude-code', customCommand: '', customArgs: '' },
    installedWidgetIds: new Set(['com.pulsehub.pulse-radar']),
    galleryBusyId: null,
    bundles: [],
    developerMode: false,
    onToggleDeveloperMode: vi.fn(),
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
    ...overrides,
  };
}

describe('Issue #80: UI Copy Guidelines, Developer Mode Gating & Human Error Wrapping', () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: (key: string) => store.get(key) ?? null,
          setItem: (key: string, value: string) => {
            store.set(key, value);
          },
        },
      },
    });
  });

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: originalWindow,
      });
    }
  });

  it('defaults Developer Mode to false and persists changes cleanly', () => {
    expect(loadDeveloperMode()).toBe(false);
    saveDeveloperMode(true);
    expect(window.localStorage.getItem(DEVELOPER_MODE_STORAGE_KEY)).toBe('true');
    expect(loadDeveloperMode()).toBe(true);
    saveDeveloperMode(false);
    expect(window.localStorage.getItem(DEVELOPER_MODE_STORAGE_KEY)).toBe('false');
    expect(loadDeveloperMode()).toBe(false);
  });

  it('hides engine pills, FPS badges, and internal action targets unless Developer Mode is enabled', () => {
    const radar = BUILTIN_WIDGET_CATALOG.find((w) => w.id === 'com.pulsehub.pulse-radar')!;
    const frameProps = {
      bundle: {
        package: {
          ...radar.package,
          manifest: {
            ...radar.package.manifest,
            actions: [
              {
                id: 'ping',
                label: '刷新数据',
                type: 'http_webhook' as const,
                url: 'https://api.example.com/refresh',
                method: 'POST',
                requiresConfirm: true,
                showInBar: true,
              },
            ],
          },
        },
        state: null,
        layout: {
          canvasId: 'default',
          widgetId: radar.id,
          x: 40,
          y: 40,
          w: 320,
          h: 200,
          visible: true,
          zIndex: 1,
        },
        allowAiRead: true,
      },
      widgetState: { value: 42, history: [20, 35, 42] },
      widgetConfig: null,
      secretKeySet: new Set<string>(),
      tokens: THEMES.obsidian,
      windowHidden: false,
      lowPower: false,
      cardPointerEventsEnabled: true,
      isSelected: false,
      dragPreview: null,
      resizingPreview: null,
      runningActionKey: null,
      lastActionOutcome: null,
      registerFrameRef: vi.fn(),
      onHoverWidget: vi.fn(),
      onShiftSelectPointerDown: vi.fn(),
      onDragStart: vi.fn(),
      onResizeStart: vi.fn(),
      onOpenConfig: vi.fn(),
      onTriggerAction: vi.fn(),
      onTriggerActionById: vi.fn(() => ({ ok: true })),
      onSandboxStateUpdate: vi.fn(),
      onRemixWidget: vi.fn(),
      onRemoveFromCanvas: vi.fn(),
      onExportWidget: vi.fn(),
      onDeleteWidget: vi.fn(),
    };

    const defaultHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(
          DeveloperModeContext.Provider,
          { value: false },
          React.createElement(WidgetCardFrame, frameProps),
        ),
      ),
    );
    expect(defaultHtml).not.toContain('widget-kind-tag');
    expect(defaultHtml).not.toContain('canvas-fps-pill');
    expect(defaultHtml).not.toContain('canvas-worker');
    expect(defaultHtml).not.toContain('0 FPS');
    expect(defaultHtml).not.toContain('POST https://api.example.com/refresh');
    expect(defaultHtml).toContain('导出卡片包');

    const devHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(
          DeveloperModeContext.Provider,
          { value: true },
          React.createElement(WidgetCardFrame, frameProps),
        ),
      ),
    );
    expect(devHtml).toContain('widget-kind-tag');
    expect(devHtml).toContain('canvas-worker');
    expect(devHtml).toContain('canvas-fps-pill');
    expect(devHtml).toContain('0 FPS');
    expect(devHtml).toContain('POST https://api.example.com/refresh');
  });

  it('gates frozen FPS badges in CanvasCard and HtmlSandboxCard behind Developer Mode while keeping state attributes', () => {
    const radar = BUILTIN_WIDGET_CATALOG.find((w) => w.id === 'com.pulsehub.pulse-radar')!;
    const canvasDefault = renderToStaticMarkup(
      React.createElement(CanvasCard, {
        widgetId: radar.id,
        code: radar.package.viewJs ?? '',
        width: 320,
        height: 180,
        state: {},
        tokens: THEMES.obsidian,
        windowHidden: true,
        lowPower: true,
        developerMode: false,
      }),
    );
    expect(canvasDefault).toContain('data-worker-frozen="true"');
    expect(canvasDefault).not.toContain('FROZEN · 0 FPS');

    const canvasDev = renderToStaticMarkup(
      React.createElement(CanvasCard, {
        widgetId: radar.id,
        code: radar.package.viewJs ?? '',
        width: 320,
        height: 180,
        state: {},
        tokens: THEMES.obsidian,
        windowHidden: true,
        lowPower: true,
        developerMode: true,
      }),
    );
    expect(canvasDev).toContain('FROZEN · 0 FPS');

    const sandboxDefault = renderToStaticMarkup(
      React.createElement(HtmlSandboxCard, {
        widgetId: 'com.pulsehub.action-deck',
        title: '快捷指令台',
        html: '<html><body>hi</body></html>',
        width: 320,
        height: 180,
        state: {},
        tokens: THEMES.obsidian,
        actions: [],
        windowHidden: true,
        lowPower: true,
        lastActionOutcome: null,
        developerMode: false,
        onStateUpdate: vi.fn(),
        onTriggerActionById: vi.fn(() => ({ ok: true })),
      }),
    );
    expect(sandboxDefault).toContain('data-sandbox-hidden="true"');
    expect(sandboxDefault).not.toContain('HIDDEN · 0 FPS');
    expect(sandboxDefault).not.toContain('SANDBOX · 0 FPS');

    const sandboxDev = renderToStaticMarkup(
      React.createElement(HtmlSandboxCard, {
        widgetId: 'com.pulsehub.action-deck',
        title: '快捷指令台',
        html: '<html><body>hi</body></html>',
        width: 320,
        height: 180,
        state: {},
        tokens: THEMES.obsidian,
        actions: [],
        windowHidden: true,
        lowPower: true,
        lastActionOutcome: null,
        developerMode: true,
        onStateUpdate: vi.fn(),
        onTriggerActionById: vi.fn(() => ({ ok: true })),
      }),
    );
    expect(sandboxDev).toContain('HIDDEN · 0 FPS');
  });

  it('keeps default Settings Tabs and WidgetGallery clean of internal jargon and reveals diagnostics only in Developer Mode', () => {
    const galleryDefault = renderToStaticMarkup(
      React.createElement(WidgetGallery, {
        installedIds: new Set<string>(),
        busyId: null,
        developerMode: false,
        onInstallWidget: vi.fn().mockResolvedValue(undefined),
        onInstallAll: vi.fn().mockResolvedValue(undefined),
        onRemoveWidget: vi.fn().mockResolvedValue(undefined),
      }),
    );
    for (const banned of BANNED_DEFAULT_JARGON) {
      expect(galleryDefault).not.toContain(banned);
    }

    const galleryDev = renderToStaticMarkup(
      React.createElement(WidgetGallery, {
        installedIds: new Set<string>(),
        busyId: null,
        developerMode: true,
        onInstallWidget: vi.fn().mockResolvedValue(undefined),
        onInstallAll: vi.fn().mockResolvedValue(undefined),
        onRemoveWidget: vi.fn().mockResolvedValue(undefined),
      }),
    );
    expect(galleryDev).toContain('com.pulsehub.pulse-radar');
    expect(galleryDev).toContain('canvas-worker');
    expect(galleryDev).toContain('html-sandbox');
    expect(galleryDev).toContain('--ph-');

    const appearanceDefault = renderToStaticMarkup(
      React.createElement(SettingsModal, createSettingsProps({ tab: 'appearance', developerMode: false })),
    );
    expect(appearanceDefault).not.toContain('data-testid="developer-mode-toggle"');
    expect(appearanceDefault).not.toContain('dev-sandbox-pool-setting');
    expect(appearanceDefault).not.toContain('dev-token-inspector');
    for (const banned of BANNED_DEFAULT_JARGON) {
      expect(appearanceDefault).not.toContain(banned);
    }

    const extensionsDefault = renderToStaticMarkup(
      React.createElement(SettingsModal, createSettingsProps({ tab: 'extensions', developerMode: false })),
    );
    const extensionsVisibleText = extensionsDefault.replace(/<[^>]+>/g, ' ');
    expect(extensionsVisibleText).not.toContain('AES-256-GCM');
    expect(extensionsVisibleText).not.toContain('.pulsewidget');

    const debugDefault = renderToStaticMarkup(
      React.createElement(SettingsModal, createSettingsProps({ tab: 'debug', developerMode: false })),
    );
    expect(debugDefault).toContain('data-testid="developer-mode-toggle"');
    expect(debugDefault).not.toContain('dev-sandbox-pool-setting');
    expect(debugDefault).not.toContain('dev-token-inspector');
    expect(debugDefault).not.toContain('Rust');
    expect(debugDefault).not.toContain('127.0.0.1');
    for (const banned of BANNED_DEFAULT_JARGON) {
      expect(debugDefault).not.toContain(banned);
    }

    const debugDev = renderToStaticMarkup(
      React.createElement(SettingsModal, createSettingsProps({ tab: 'debug', developerMode: true })),
    );
    expect(debugDev).toContain('dev-sandbox-pool-setting');
    expect(debugDev).toContain('dev-token-inspector');
    expect(debugDev).toContain('--ph-accent');

    const agentDefault = renderToStaticMarkup(
      React.createElement(SettingsModal, createSettingsProps({ tab: 'agent', developerMode: false })),
    );
    expect(agentDefault).toContain('data-testid="max-concurrent-acp-sessions-setting"');
    expect(agentDefault).toContain('data-testid="max-concurrent-acp-input"');
    expect(agentDefault).toContain('data-testid="default-acp-permission-setting"');
    expect(agentDefault).toContain('data-testid="default-acp-permission-radiogroup"');
    const agentDefaultVisible = agentDefault.replace(/<[^>]+>/g, ' ');
    for (const banned of BANNED_DEFAULT_JARGON) {
      expect(agentDefaultVisible).not.toContain(banned);
    }
    expect(agentDefaultVisible).not.toContain('CONCURRENCY_LIMIT_REACHED');
    expect(agentDefaultVisible).not.toContain('maxConcurrentAcpSessions');
    expect(agentDefaultVisible).not.toContain('defaultAcpPermissionMode');

    const agentDev = renderToStaticMarkup(
      React.createElement(SettingsModal, createSettingsProps({ tab: 'agent', developerMode: true })),
    );
    expect(agentDev).toContain('ACP');
    expect(agentDev).toContain('maxConcurrentAcpSessions');
    expect(agentDev).toContain('defaultAcpPermissionMode');
  });

  it('keeps default Config/Confirm modals clean of field keys and technical implementation jargon', () => {
    const githubWidget = BUILTIN_WIDGET_CATALOG.find((w) => w.id === 'com.pulsehub.github-dev-watcher')!;
    const bundle = {
      package: githubWidget.package,
      state: null,
      layout: null,
      allowAiRead: true,
    };

    const configDefault = renderToStaticMarkup(
      React.createElement(
        DeveloperModeContext.Provider,
        { value: false },
        React.createElement(WidgetConfigModal, {
          bundle,
          currentConfig: {},
          secretKeys: [],
          saving: false,
          onCreateSecret: vi.fn().mockResolvedValue(undefined),
          onSave: vi.fn().mockResolvedValue(undefined),
          onClose: vi.fn(),
        }),
      ),
    );
    expect(configDefault).not.toContain('manifest.configSchema');
    expect(configDefault).not.toContain('AES-256-GCM');
    expect(configDefault).not.toContain('config-field-key');

    const confirmDefault = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(
          DeveloperModeContext.Provider,
          { value: false },
          React.createElement(ActionConfirmModal, {
            pending: {
              bundle,
              action: {
                id: 'publish-note',
                label: '同步简报',
                type: 'bus_publish',
                topic: 'notes.updated',
                requiresConfirm: true,
              },
            },
            busy: false,
            onConfirm: vi.fn(),
            onCancel: vi.fn(),
          }),
        ),
      ),
    );
    expect(confirmDefault).toContain('卡片联动');
    expect(confirmDefault).not.toContain('>EVENT BUS<');
  });

  it('wraps raw Rust/Serde/JSON-RPC errors into human summary + actionable suggestion with expandable technical details', () => {
    const rawSerde = 'Serde error: missing field `cooldownSec` at line 1 column 42';
    const feedback = formatErrorFeedback('保存提醒规则失败', rawSerde, undefined, 'zh-CN');
    expect(feedback.summary).toBe('保存提醒规则失败');
    expect(feedback.summary).not.toContain('Serde');
    expect(feedback.suggestion).toContain('核对');
    expect(feedback.technicalDetails).toBe(rawSerde);

    const legacy = normalizeErrorToastInput(`加载卡片失败：${rawSerde}`, { locale: 'zh-CN' });
    expect(legacy.summary).toBe('加载卡片失败');
    expect(legacy.summary).not.toContain('Serde');
    expect(legacy.technicalDetails).toBe(rawSerde);

    const collapsedToast = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(HudToast, {
          toast: {
            id: 1,
            tone: 'error',
            message: feedback.summary,
            suggestion: feedback.suggestion,
            technicalDetails: feedback.technicalDetails,
          },
          detailsExpanded: false,
          onToggleDetails: vi.fn(),
          onDismiss: vi.fn(),
        }),
      ),
    );
    expect(collapsedToast).toContain('保存提醒规则失败');
    expect(collapsedToast).toContain('查看技术详情');
    expect(collapsedToast).not.toContain(rawSerde);

    const expandedToast = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(HudToast, {
          toast: {
            id: 1,
            tone: 'error',
            message: feedback.summary,
            suggestion: feedback.suggestion,
            technicalDetails: feedback.technicalDetails,
          },
          detailsExpanded: true,
          onToggleDetails: vi.fn(),
          onDismiss: vi.fn(),
        }),
      ),
    );
    expect(expandedToast).toContain(rawSerde);
    expect(expandedToast).toContain('复制详情');
  });

  it('ensures built-in widget catalog metadata adheres to length limits and zero default jargon', () => {
    for (const entry of BUILTIN_WIDGET_CATALOG) {
      const combinedDefaultText = [
        entry.title,
        entry.description,
        entry.permissionSummary ?? '',
        ...(entry.highlights ?? []),
      ].join('\n');
      for (const banned of BANNED_DEFAULT_JARGON) {
        expect(combinedDefaultText).not.toContain(banned);
      }
      expect(entry.title.length).toBeLessThanOrEqual(14);
      expect(entry.description.length).toBeLessThanOrEqual(36);
    }
  });

  it('gates internal routing identifiers in Notification Rules Settings behind Developer Mode', () => {
    const baseProps = createSettingsProps({
      tab: 'notifications',
      notificationSettings: { notificationsMuted: false, autoRoutingPaused: true },
    });
    const defaultHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(SettingsModal, { ...baseProps, developerMode: false }),
      ),
    );
    expect(defaultHtml).not.toContain('autoRoutingPaused');
    expect(defaultHtml).not.toContain('routeToAcpSession');
    expect(defaultHtml).not.toContain('dedupKeyTemplate');
    for (const banned of BANNED_DEFAULT_JARGON) {
      expect(defaultHtml).not.toContain(banned);
    }

    const devHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(SettingsModal, { ...baseProps, developerMode: true }),
      ),
    );
    expect(devHtml).toContain('autoRoutingPaused');
  });

  it('keeps ACP drawer and session timeline awareness free of raw jargon in default mode while exposing coordinates in developer mode', () => {
    const emptyRuntime = createInitialAcpRuntimeState('idle');

    for (const locale of ['zh-CN', 'en-US'] as const) {
      const drawerDefault = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { locale },
          React.createElement(
            DeveloperModeContext.Provider,
            { value: false },
            React.createElement(AcpDrawer, {
              open: true,
              runtime: null,
              agents: [],
              agentPref: { selectedId: 'claude', customCommand: '', customArgs: '' },
              targetWidget: null,
              activeCanvasId: 'canvas-api',
              activeCanvasName: 'Backend API',
              acpSessions: [],
              onClearTarget: vi.fn(),
              onChangeAgentPref: vi.fn(),
              onOpenSettings: vi.fn(),
              onClose: vi.fn(),
            }),
          ),
        ),
      );
      expect(drawerDefault).toContain('Backend API');
      expect(drawerDefault).not.toContain('activeCanvasId:');
      expect(drawerDefault).not.toContain('sessionId:');
      expect(drawerDefault).not.toContain('acp_list');
      expect(drawerDefault).not.toContain('acp_read');
      if (locale === 'en-US') {
        expect(drawerDefault).not.toMatch(/[\u4e00-\u9fff]/);
      }

      const drawerDev = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { locale },
          React.createElement(
            DeveloperModeContext.Provider,
            { value: true },
            React.createElement(AcpDrawer, {
              open: true,
              runtime: null,
              agents: [],
              agentPref: { selectedId: 'claude', customCommand: '', customArgs: '' },
              targetWidget: null,
              activeCanvasId: 'canvas-api',
              activeCanvasName: 'Backend API',
              acpSessions: [],
              onClearTarget: vi.fn(),
              onChangeAgentPref: vi.fn(),
              onOpenSettings: vi.fn(),
              onClose: vi.fn(),
            }),
          ),
        ),
      );
      expect(drawerDev).toContain('activeCanvasId: canvas-api');
      expect(drawerDev).toContain('sessionId: acp-drawer');
      expect(drawerDev).toContain('acp_list / acp_read');

      const cardDefault = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { locale },
          React.createElement(
            DeveloperModeContext.Provider,
            { value: false },
            React.createElement(AcpTimelineView, {
              sessionId: 'sess-card-1',
              canvasId: 'canvas-api',
              activeCanvasId: 'canvas-api',
              activeCanvasName: 'Backend API',
              engine: 'codex',
              cwd: '/tmp/repo',
              runtime: emptyRuntime,
              mode: 'card',
              onSendPrompt: vi.fn(),
              onCancelTurn: vi.fn(),
              onRespondPermission: vi.fn(),
              onRemoveQueuedPrompt: vi.fn(),
            }),
          ),
        ),
      );
      expect(cardDefault).not.toContain('activeCanvasId:');
      expect(cardDefault).not.toContain('sessionId:');
      expect(cardDefault).not.toContain('acp_list');
      if (locale === 'en-US') {
        expect(cardDefault).not.toMatch(/[\u4e00-\u9fff]/);
      }

      const cardDev = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { locale },
          React.createElement(
            DeveloperModeContext.Provider,
            { value: true },
            React.createElement(AcpTimelineView, {
              sessionId: 'sess-card-1',
              canvasId: 'canvas-api',
              activeCanvasId: 'canvas-api',
              activeCanvasName: 'Backend API',
              engine: 'codex',
              cwd: '/tmp/repo',
              runtime: emptyRuntime,
              mode: 'card',
              onSendPrompt: vi.fn(),
              onCancelTurn: vi.fn(),
              onRespondPermission: vi.fn(),
              onRemoveQueuedPrompt: vi.fn(),
            }),
          ),
        ),
      );
      expect(cardDev).toContain('activeCanvasId: canvas-api');
      expect(cardDev).toContain('sessionId: sess-card-1');
      expect(cardDev).toContain('acp_list / acp_read');
    }
  });
});
