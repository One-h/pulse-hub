import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SettingsModal, type SettingsModalProps } from '../src/components/SettingsModal';
import {
  resolveRecordingKeyDown,
  syncHotkeyRecordingMode,
} from '../src/hooks/useHotkeyRecorder';
import { I18nProvider } from '../src/i18n';
import { DEFAULT_DESKTOP_SETTINGS } from '../src/theme/desktopConfig';
import { THEMES, type ThemeId } from '../src/theme/tokens';

function makeDesktopSettingsProps(
  overrides: Partial<SettingsModalProps> = {},
): SettingsModalProps {
  return {
    open: true,
    tab: 'desktop',
    runtime: null,
    activeTheme: THEMES.obsidian,
    desktopSettings: { ...DEFAULT_DESKTOP_SETTINGS },
    hotkeyRegistered: true,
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

describe('L1: Hotkey Recording Controller & DesktopTab Markup (Issue #138)', () => {
  it('handles bare Escape cancel, bare Backspace/Delete clear, modifier preview, and combo capture', () => {
    expect(
      resolveRecordingKeyDown(
        {
          key: 'Escape',
          code: 'Escape',
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
        },
        'MacIntel',
      ),
    ).toEqual({ kind: 'cancel' });

    expect(
      resolveRecordingKeyDown(
        {
          key: 'Backspace',
          code: 'Backspace',
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
        },
        'MacIntel',
      ),
    ).toEqual({ kind: 'clear' });

    expect(
      resolveRecordingKeyDown(
        {
          key: 'Delete',
          code: 'Delete',
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
        },
        'Win32',
      ),
    ).toEqual({ kind: 'clear' });

    // Backspace/Escape WITH modifiers should be captured as a hotkey, not cancel/clear
    expect(
      resolveRecordingKeyDown(
        {
          key: 'Backspace',
          code: 'Backspace',
          ctrlKey: false,
          metaKey: false,
          altKey: true,
          shiftKey: false,
        },
        'MacIntel',
      ),
    ).toEqual({ kind: 'capture', hotkey: 'Alt+Backspace' });

    // Modifier-only keydown updates live modifier preview without leaving recording
    expect(
      resolveRecordingKeyDown(
        {
          key: 'Shift',
          code: 'ShiftLeft',
          ctrlKey: false,
          metaKey: true,
          altKey: false,
          shiftKey: true,
        },
        'MacIntel',
      ),
    ).toEqual({ kind: 'modifiers', preview: '⌘ + ⇧ + …' });

    // Bare non-function letter stays in recording mode with empty modifier preview
    expect(
      resolveRecordingKeyDown(
        {
          key: 'a',
          code: 'KeyA',
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
        },
        'MacIntel',
      ),
    ).toEqual({ kind: 'modifiers', preview: null });

    // macOS Option+E (Dead) & IME Process capture accurately via e.code
    expect(
      resolveRecordingKeyDown(
        {
          key: 'Dead',
          code: 'KeyE',
          ctrlKey: false,
          metaKey: false,
          altKey: true,
          shiftKey: false,
        },
        'MacIntel',
      ),
    ).toEqual({ kind: 'capture', hotkey: 'Alt+E' });

    expect(
      resolveRecordingKeyDown(
        {
          key: 'Process',
          code: 'Comma',
          ctrlKey: false,
          metaKey: true,
          altKey: false,
          shiftKey: false,
        },
        'MacIntel',
      ),
    ).toEqual({ kind: 'capture', hotkey: 'CommandOrControl+Comma' });
  });

  it('syncs Tauri recording pause/resume mode and degrades gracefully in browser preview', async () => {
    const invokeFn = vi.fn().mockResolvedValue(true);

    // Browser preview: no IPC call, no throw
    const previewRes = await syncHotkeyRecordingMode(true, {
      tauriRuntime: false,
      invokeFn,
    });
    expect(previewRes).toBe(false);
    expect(invokeFn).not.toHaveBeenCalled();

    // Tauri runtime: sends set_hotkey_recording_mode(true/false)
    expect(
      await syncHotkeyRecordingMode(true, {
        tauriRuntime: true,
        invokeFn,
      }),
    ).toBe(true);
    expect(invokeFn).toHaveBeenCalledWith('set_hotkey_recording_mode', { active: true });

    expect(
      await syncHotkeyRecordingMode(false, {
        tauriRuntime: true,
        invokeFn,
      }),
    ).toBe(true);
    expect(invokeFn).toHaveBeenCalledWith('set_hotkey_recording_mode', { active: false });

    // IPC failure is swallowed gracefully
    const failingInvoke = vi.fn().mockRejectedValue(new Error('IPC unavailable'));
    expect(
      await syncHotkeyRecordingMode(true, {
        tauriRuntime: true,
        invokeFn: failingInvoke,
      }),
    ).toBe(false);
  });

  it('renders global and edge hotkey recording controls cleanly across themes and locales', () => {
    for (const themeId of Object.keys(THEMES) as ThemeId[]) {
      for (const locale of ['zh-CN', 'en-US'] as const) {
        const html = renderToStaticMarkup(
          React.createElement(
            I18nProvider,
            { locale },
            React.createElement(
              SettingsModal,
              makeDesktopSettingsProps({ activeTheme: THEMES[themeId] }),
            ),
          ),
        );
        expect(html).toContain('data-testid="global-hotkey-input"');
        expect(html).toContain('data-testid="global-hotkey-record-btn"');
        expect(html).toContain('data-testid="global-hotkey-apply-btn"');
        expect(html).toContain('data-testid="edge-hotkey-input-left"');
        expect(html).toContain('data-testid="edge-hotkey-record-btn-left"');
        expect(html).toContain('data-testid="edge-hotkey-record-btn-right"');
        expect(html).toContain('data-testid="edge-hotkey-record-btn-top"');
        expect(html).toContain('data-testid="edge-hotkey-record-btn-bottom"');
        expect(html).toContain(locale === 'zh-CN' ? '按键录制' : 'Record Key');
        // No internal technical jargon in default developerMode=false
        expect(html).not.toContain('set_hotkey_recording_mode');
        expect(html).not.toContain('tauri-plugin-global-shortcut');
      }
    }
  });
});
