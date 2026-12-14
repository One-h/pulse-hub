import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearDefaultCwd,
  pickAndApplyDefaultCwd,
} from '@features/agent/settings/components/defaultCwdPicker';
import { recordRecentCwdList } from '@features/agent/timeline/model/acp-timeline/metadata';
import type { DesktopSettings } from '@contracts';
import { I18nProvider } from '@shared/i18n';
import { SettingsModal } from '@features/settings';
import { DEFAULT_DESKTOP_SETTINGS } from '@shared/config/desktopSettings';
import type { SettingsModalProps } from '@shared/ui/settings-kit';
import { THEMES, type ThemeId } from '@shared/theme/tokens';

function makeSettingsProps(overrides: Partial<SettingsModalProps> = {}): SettingsModalProps {
  return {
    open: true,
    tab: 'agent',
    runtime: null,
    activeTheme: THEMES.obsidian,
    desktopSettings: { ...DEFAULT_DESKTOP_SETTINGS },
    hotkeyRegistered: false,
    hotkeyError: null,
    canvases: [{ id: 'default', name: '默认画布', sortOrder: 0 }],
    agents: [],
    agentPref: { selectedId: '', customCommand: '', customArgs: '' },
    installedWidgetIds: new Set<string>(),
    galleryBusyId: null,
    developerMode: false,
    onSelectTab: vi.fn(),
    onSelectTheme: vi.fn(),
    onUpdateDesktopSettings: vi.fn().mockResolvedValue(true),
    onSwitchCanvas: vi.fn(),
    onCreateCanvas: vi.fn(),
    onDeleteCanvas: vi.fn(),
    onToggleWindowVisibility: vi.fn(),
    onChangeAgentPref: vi.fn(),
    onDisconnectAgent: vi.fn(),
    onPickDirectory: vi.fn().mockResolvedValue(null),
    onRecordRecentCwd: vi.fn(),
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

describe('L1: Settings -> Agent Default CWD Picker (Issue #123)', () => {
  const originalWindow = globalThis.window;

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

  it('picks a folder initialized at current cwd, persists immediately, and records recent cwds', async () => {
    let settings: DesktopSettings = {
      ...DEFAULT_DESKTOP_SETTINGS,
      defaultCwd: '/Users/dev/existing-repo',
    };
    const recentCwds: string[] = ['/Users/dev/older-repo'];

    const onPickDirectory = vi.fn().mockResolvedValue('  /Users/dev/picked-repo  ');
    const onUpdateDesktopSettings = vi.fn(
      async (next: DesktopSettings | ((prev: DesktopSettings) => DesktopSettings)) => {
        settings = typeof next === 'function' ? next(settings) : next;
        return true;
      },
    );
    const onRecordRecentCwd = vi.fn((cwd: string) => {
      recentCwds.splice(0, recentCwds.length, ...recordRecentCwdList(recentCwds, cwd));
    });

    const picked = await pickAndApplyDefaultCwd({
      currentCwd: settings.defaultCwd,
      onPickDirectory,
      onUpdateDesktopSettings,
      onRecordRecentCwd,
      tauriRuntime: true,
    });

    expect(picked).toBe('/Users/dev/picked-repo');
    expect(onPickDirectory).toHaveBeenCalledTimes(1);
    expect(onPickDirectory).toHaveBeenCalledWith('/Users/dev/existing-repo');
    expect(onUpdateDesktopSettings).toHaveBeenCalledTimes(1);
    expect(settings.defaultCwd).toBe('/Users/dev/picked-repo');
    expect(onRecordRecentCwd).toHaveBeenCalledWith('/Users/dev/picked-repo');
    expect(recentCwds).toEqual(['/Users/dev/picked-repo', '/Users/dev/older-repo']);
  });

  it('keeps the original defaultCwd unchanged when folder selection is cancelled', async () => {
    const settings: DesktopSettings = {
      ...DEFAULT_DESKTOP_SETTINGS,
      defaultCwd: '/Users/dev/keep-me',
    };
    const onPickDirectory = vi.fn().mockResolvedValue(null);
    const onUpdateDesktopSettings = vi.fn().mockResolvedValue(true);
    const onRecordRecentCwd = vi.fn();

    const picked = await pickAndApplyDefaultCwd({
      currentCwd: settings.defaultCwd,
      onPickDirectory,
      onUpdateDesktopSettings,
      onRecordRecentCwd,
      tauriRuntime: true,
    });

    expect(picked).toBeNull();
    expect(onPickDirectory).toHaveBeenCalledWith('/Users/dev/keep-me');
    expect(onUpdateDesktopSettings).not.toHaveBeenCalled();
    expect(onRecordRecentCwd).not.toHaveBeenCalled();
    expect(settings.defaultCwd).toBe('/Users/dev/keep-me');
  });

  it('does not record recent cwd when persisting desktop settings fails', async () => {
    const onPickDirectory = vi.fn().mockResolvedValue('/Users/dev/next-repo');
    const onUpdateDesktopSettings = vi.fn().mockResolvedValue(false);
    const onRecordRecentCwd = vi.fn();

    const picked = await pickAndApplyDefaultCwd({
      currentCwd: '',
      onPickDirectory,
      onUpdateDesktopSettings,
      onRecordRecentCwd,
      tauriRuntime: true,
    });

    expect(picked).toBe('/Users/dev/next-repo');
    expect(onPickDirectory).toHaveBeenCalledWith(undefined);
    expect(onUpdateDesktopSettings).toHaveBeenCalledTimes(1);
    expect(onRecordRecentCwd).not.toHaveBeenCalled();
  });

  it('gracefully degrades in non-Tauri preview mode without throwing', async () => {
    const onPickDirectory = vi.fn().mockResolvedValue('/Users/dev/should-not-run');
    const onUpdateDesktopSettings = vi.fn().mockResolvedValue(true);
    const onRecordRecentCwd = vi.fn();
    const onNotify = vi.fn();

    const picked = await pickAndApplyDefaultCwd({
      currentCwd: '/Users/dev/original',
      onPickDirectory,
      onUpdateDesktopSettings,
      onRecordRecentCwd,
      onNotify,
      tauriRuntime: false,
    });

    expect(picked).toBeNull();
    expect(onPickDirectory).not.toHaveBeenCalled();
    expect(onUpdateDesktopSettings).not.toHaveBeenCalled();
    expect(onRecordRecentCwd).not.toHaveBeenCalled();
    expect(onNotify).toHaveBeenCalledTimes(1);

    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(
          SettingsModal,
          makeSettingsProps({
            desktopSettings: { ...DEFAULT_DESKTOP_SETTINGS, defaultCwd: '/Users/dev/original' },
          }),
        ),
      ),
    );
    expect(html).toContain('data-testid="agent-default-cwd-pick-btn"');
    expect(html).toMatch(/data-testid="agent-default-cwd-pick-btn"[^>]*disabled=""/);
    expect(html).toContain('data-testid="agent-default-cwd-preview-hint"');
    expect(html).toContain('选择目录');
    expect(html).toContain('清空');
  });

  it('enables picker button in Tauri runtime, hides preview hint, and clears defaultCwd cleanly', async () => {
    let settings: DesktopSettings = {
      ...DEFAULT_DESKTOP_SETTINGS,
      defaultCwd: '/Users/dev/to-clear',
    };
    const onUpdateDesktopSettings = vi.fn(
      async (next: DesktopSettings | ((prev: DesktopSettings) => DesktopSettings)) => {
        settings = typeof next === 'function' ? next(settings) : next;
        return true;
      },
    );

    const cleared = await clearDefaultCwd(onUpdateDesktopSettings);
    expect(cleared).toBe(true);
    expect(settings.defaultCwd).toBeNull();

    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { __TAURI_INTERNALS__: {} },
    });

    for (const themeId of Object.keys(THEMES) as ThemeId[]) {
      const enHtml = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { locale: 'en-US' },
          React.createElement(
            SettingsModal,
            makeSettingsProps({
              activeTheme: THEMES[themeId],
              desktopSettings: { ...DEFAULT_DESKTOP_SETTINGS, defaultCwd: null },
            }),
          ),
        ),
      );
      expect(enHtml).toContain('data-testid="agent-default-cwd-pick-btn"');
      expect(enHtml).not.toMatch(/data-testid="agent-default-cwd-pick-btn"[^>]*disabled=/);
      expect(enHtml).not.toContain('data-testid="agent-default-cwd-preview-hint"');
      expect(enHtml).not.toContain('data-testid="agent-default-cwd-clear-btn"');
      expect(enHtml).toContain('Choose Folder');
    }
  });
});
