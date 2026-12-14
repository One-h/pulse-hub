import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { createInitialUpdateState } from '@features/desktop';
import { I18nProvider, type ResolvedLocale } from '@shared/i18n';
import {
  getSettingsTabGroups,
  SettingsModal,
} from '@features/settings';
import { DEFAULT_DESKTOP_SETTINGS } from '@shared/config/desktopSettings';
import type { SettingsModalProps, SettingsTab } from '@shared/ui/settings-kit';
import { THEMES } from '@shared/theme/tokens';

const CJK_RE = /[\u4e00-\u9fff]/;

const BANNED_DEFAULT_JARGON = [
  'canvas-worker',
  'html-sandbox',
  'iframe sandbox',
  '--ph-',
  'CSS Variables',
  'postMessage',
  '0 FPS',
  'http_poll',
  'local_command',
  'com.pulsehub.',
  'AES-256-GCM',
];

function createProps(overrides: Partial<SettingsModalProps> = {}): SettingsModalProps {
  return {
    open: true,
    tab: 'appearance',
    runtime: null,
    activeTheme: THEMES.obsidian,
    desktopSettings: { ...DEFAULT_DESKTOP_SETTINGS },
    hotkeyRegistered: false,
    hotkeyError: null,
    canvases: [{ id: 'default', name: '默认画布', sortOrder: 0 }],
    agents: [],
    agentPref: { selectedId: 'claude', customCommand: '', customArgs: '' },
    installedWidgetIds: new Set<string>(),
    galleryBusyId: null,
    bundles: [],
    acpSessions: [],
    notificationRules: [],
    developerMode: false,
    appUpdateState: createInitialUpdateState('0.1.5'),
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

function renderModal(locale: ResolvedLocale, overrides: Partial<SettingsModalProps> = {}): string {
  return renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      { locale },
      React.createElement(SettingsModal, createProps(overrides)),
    ),
  );
}

describe('L1: SettingsModal Information Architecture & Split-Pane Redesign (Issue #209)', () => {
  it('organizes 8 tabs into 4 clear groups with bilingual labels, descriptions, and zero stray CJK in en-US', () => {
    const zhGroups = getSettingsTabGroups('zh-CN', false);
    const enGroups = getSettingsTabGroups('en-US', false);

    expect(zhGroups.map((g) => g.id)).toEqual(['general', 'ai', 'cards', 'system']);
    expect(zhGroups.map((g) => g.tabs.map((t) => t.id))).toEqual([
      ['appearance', 'desktop'],
      ['agent', 'notifications'],
      ['examples', 'extensions'],
      ['updates', 'debug'],
    ]);

    expect(enGroups.map((g) => g.label).join(' ')).not.toMatch(CJK_RE);
    for (const group of enGroups) {
      for (const tab of group.tabs) {
        expect(tab.label).not.toMatch(CJK_RE);
        expect(tab.description).not.toMatch(CJK_RE);
        expect(tab.description.trim().length).toBeGreaterThan(0);
      }
    }

    const allTabs: SettingsTab[] = [
      'appearance',
      'desktop',
      'agent',
      'notifications',
      'examples',
      'extensions',
      'updates',
      'debug',
    ];
    for (const tab of allTabs) {
      const enHtml = renderModal('en-US', { tab, developerMode: false });
      const cleaned = enHtml.replace(/简体中文 \(zh-CN\)/g, '');
      expect(cleaned).not.toMatch(CJK_RE);
      expect(enHtml).toContain('role="tablist" aria-orientation="vertical"');
      expect(enHtml).toContain('data-testid="settings-nav-group-general"');
      expect(enHtml).toContain('data-testid="settings-nav-group-ai"');
      expect(enHtml).toContain('data-testid="settings-nav-group-cards"');
      expect(enHtml).toContain('data-testid="settings-nav-group-system"');
      expect(enHtml).toContain('data-testid="settings-page-header"');

      const zhHtml = renderModal('zh-CN', { tab, developerMode: false });
      const visibleText = zhHtml.replace(/<[^>]+>/g, ' ');
      for (const banned of BANNED_DEFAULT_JARGON) {
        expect(visibleText).not.toContain(banned);
      }
    }
  });

  it('places every relocated control in its canonical tab without duplication', () => {
    const appearanceHtml = renderModal('zh-CN', { tab: 'appearance', developerMode: true });
    expect(appearanceHtml).toContain('data-testid="locale-option-system"');
    expect(appearanceHtml).toContain('class="theme-grid"');
    expect(appearanceHtml).toContain('实时脉冲连线');
    expect(appearanceHtml).not.toContain('desktop-close-to-tray-toggle');
    expect(appearanceHtml).not.toContain('desktop-always-on-top-toggle');
    expect(appearanceHtml).not.toContain('developer-mode-toggle');
    expect(appearanceHtml).not.toContain('dev-sandbox-pool-setting');
    expect(appearanceHtml).not.toContain('dev-token-inspector');

    const desktopHtml = renderModal('zh-CN', { tab: 'desktop' });
    expect(desktopHtml).toContain('data-testid="desktop-window-behavior-section"');
    expect(desktopHtml).toContain('data-testid="desktop-always-on-top-toggle"');
    expect(desktopHtml).toContain('data-testid="desktop-frameless-glass-toggle"');
    expect(desktopHtml).toContain('data-testid="desktop-close-to-tray-toggle"');
    expect(desktopHtml).toContain('data-testid="global-hotkey-input"');
    expect(desktopHtml).toContain('data-testid="edge-summon-section"');
    expect(desktopHtml).not.toContain('data-testid="settings-updater-section"');

    const updatesDownloadingHtml = renderModal('zh-CN', {
      tab: 'updates',
      developerMode: true,
      appUpdateState: {
        ...createInitialUpdateState('0.1.5'),
        status: 'downloading',
        availableRelease: {
          version: '0.2.0',
          notes: 'Release notes',
          pubDate: '2026-12-08T00:00:00Z',
          releaseUrl: 'https://github.com/One-h/pulse-hub/releases/tag/v0.2.0',
          canInAppInstall: true,
        },
        progress: {
          downloadedBytes: 12_800_000,
          totalBytes: 25_600_000,
          percent: 50,
        },
      },
    });
    expect(updatesDownloadingHtml).toContain('data-testid="settings-about-card"');
    expect(updatesDownloadingHtml).toContain('data-testid="settings-updater-section"');
    expect(updatesDownloadingHtml).toContain('data-testid="settings-updater-current-version"');
    expect(updatesDownloadingHtml).toContain('data-testid="settings-updater-progress-card"');
    expect(updatesDownloadingHtml).toContain('50%');
    expect(updatesDownloadingHtml).toContain('data-testid="settings-updater-dev-meta"');

    const debugDefaultHtml = renderModal('zh-CN', { tab: 'debug', developerMode: false });
    expect(debugDefaultHtml).toContain('data-testid="developer-mode-toggle"');
    expect(debugDefaultHtml).toContain('data-testid="debug-simulate-push-btn"');
    expect(debugDefaultHtml).not.toContain('data-testid="dev-sandbox-pool-setting"');
    expect(debugDefaultHtml).not.toContain('data-testid="dev-token-inspector"');

    const debugDevHtml = renderModal('zh-CN', { tab: 'debug', developerMode: true });
    expect(debugDevHtml).toContain('data-testid="developer-mode-toggle"');
    expect(debugDevHtml).toContain('data-testid="dev-sandbox-pool-setting"');
    expect(debugDevHtml).toContain('data-testid="dev-token-inspector"');
    expect(debugDevHtml).toContain('--ph-accent');
  });

  it('splits NotificationsTab into System Alerts & Controls vs Event Routing Rules and auto-opens rules when topicFilter is set', () => {
    const defaultNotifHtml = renderModal('zh-CN', {
      tab: 'notifications',
      notificationTopicFilter: null,
      developerMode: false,
    });
    expect(defaultNotifHtml).toContain('data-notif-subview="system"');
    expect(defaultNotifHtml).toContain('data-testid="notif-subtab-system"');
    expect(defaultNotifHtml).toContain('data-testid="notif-subtab-rules"');
    expect(defaultNotifHtml).toContain('data-testid="notif-os-panel"');
    expect(defaultNotifHtml).toContain('data-testid="notif-global-mute-switch"');
    expect(defaultNotifHtml).not.toContain('data-testid="notif-rules-section"');
    expect(defaultNotifHtml).not.toContain('ACP');

    const deepLinkedNotifHtml = renderModal('zh-CN', {
      tab: 'notifications',
      notificationTopicFilter: {
        widgetId: 'com.pulsehub.pulse-radar',
        widgetName: 'CPU 脉冲雷达',
        topics: ['system.pulse'],
      },
      developerMode: true,
    });
    expect(deepLinkedNotifHtml).toContain('data-notif-subview="rules"');
    expect(deepLinkedNotifHtml).toContain('data-testid="notif-topic-filter-banner"');
    expect(deepLinkedNotifHtml).toContain('data-testid="notif-rules-section"');
    expect(deepLinkedNotifHtml).toContain('事件与 ACP 路由规则');
    expect(deepLinkedNotifHtml).not.toContain('data-testid="notif-os-panel"');
  });

  it('defines responsive wide split-pane and <760px compact fallback CSS rules', () => {
    const css = fs.readFileSync(
      path.join(process.cwd(), 'src/features/settings/components/settings.css'),
      'utf8',
    );
    expect(css).toMatch(/\.modal-card-settings\s*\{[\s\S]*width:\s*min\(1040px,\s*90vw\)/);
    expect(css).toMatch(/\.modal-card-settings\s*\{[\s\S]*height:\s*min\(760px,\s*86vh\)/);
    expect(css).toMatch(/@media\s*\(max-width:\s*759px\)/);
    expect(css).toMatch(/\.settings-shell\s*\{[\s\S]*flex-direction:\s*column/);
  });
});
