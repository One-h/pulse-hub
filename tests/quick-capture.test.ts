import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_QUICK_CAPTURE_HOTKEY, type DesktopSettings } from '@contracts';
import { isQuickCaptureWindowUrl } from '@features/desktop';
import {
  canSubmitQuickCapture,
  isQuickCaptureSubmitKey,
  isUnsupportedRegionScreenshotError,
  resolveQuickCaptureTabShortcut,
  truncateClipboardSnippet,
} from '../src/features/desktop/model/quickCapture';
import { DesktopTab } from '../src/features/settings/components/DesktopTab';
import {
  findHotkeyConflict,
  loadPreviewDesktopSettings,
} from '../src/features/settings/model/desktopConfig';
import { DEFAULT_DESKTOP_SETTINGS } from '@shared/config/desktopSettings';
import { I18nProvider } from '@shared/i18n';
import { THEMES } from '@shared/theme/tokens';

function makeBaseSettings(overrides: Partial<DesktopSettings> = {}): DesktopSettings {
  return {
    ...DEFAULT_DESKTOP_SETTINGS,
    ...overrides,
  };
}

describe('Quick Capture frontend helpers & settings integration', () => {
  it('parses the standalone quick-capture window query flag accurately', () => {
    expect(isQuickCaptureWindowUrl('?window=quick-capture')).toBe(true);
    expect(isQuickCaptureWindowUrl('?foo=bar&window=quick-capture')).toBe(true);
    expect(isQuickCaptureWindowUrl('?window=main')).toBe(false);
    expect(isQuickCaptureWindowUrl('')).toBe(false);
  });

  it('evaluates submission eligibility across text, clipboard snippet, and image attachments', () => {
    const sampleAttachment = {
      id: 'clipboard-1',
      included: false,
      source: 'clipboard' as const,
      attachment: {
        id: 'att-1',
        kind: 'image' as const,
        name: 'clip.png',
        mimeType: 'image/png',
        path: '/tmp/clip.png',
        sizeBytes: 120,
      },
    };

    expect(
      canSubmitQuickCapture({
        mode: 'dispatch_acp',
        text: '   ',
        clipboardText: 'Copied error log',
        includeClipboardText: false,
        attachments: [sampleAttachment],
      }),
    ).toBe(false);

    expect(
      canSubmitQuickCapture({
        mode: 'dispatch_acp',
        text: '',
        clipboardText: 'Copied error log',
        includeClipboardText: true,
        attachments: [],
      }),
    ).toBe(true);

    expect(
      canSubmitQuickCapture({
        mode: 'canvas_note',
        text: '',
        clipboardText: null,
        includeClipboardText: false,
        attachments: [{ ...sampleAttachment, included: true }],
      }),
    ).toBe(true);
  });

  it('respects IME composition and Shift+Enter when submitting, and maps tab shortcuts', () => {
    expect(isQuickCaptureSubmitKey({ key: 'Enter', shiftKey: false })).toBe(true);
    expect(isQuickCaptureSubmitKey({ key: 'Enter', shiftKey: true })).toBe(false);
    expect(isQuickCaptureSubmitKey({ key: 'Enter', shiftKey: false, isComposing: true })).toBe(
      false,
    );
    expect(
      isQuickCaptureSubmitKey({ key: 'Enter', shiftKey: false, nativeEvent: { keyCode: 229 } }),
    ).toBe(false);

    expect(
      resolveQuickCaptureTabShortcut({ key: '1', metaKey: true, ctrlKey: false, altKey: false }),
    ).toBe('dispatch_acp');
    expect(
      resolveQuickCaptureTabShortcut({ key: '2', metaKey: false, ctrlKey: true, altKey: false }),
    ).toBe('canvas_note');
    expect(
      resolveQuickCaptureTabShortcut({ key: '1', metaKey: true, ctrlKey: false, altKey: true }),
    ).toBeNull();
  });

  it('handles unsupported screenshot errors and truncates long clipboard snippets', () => {
    expect(isUnsupportedRegionScreenshotError(new Error('unsupported_region_screenshot'))).toBe(
      true,
    );
    expect(isUnsupportedRegionScreenshotError('permission denied')).toBe(false);
    expect(truncateClipboardSnippet('a'.repeat(500), 20)).toBe(`${'a'.repeat(20)}…`);
    expect(truncateClipboardSnippet('  hello\r\nworld  ', 50)).toBe('hello\nworld');
  });

  it('detects Quick Capture hotkey conflicts and loads legacy preview settings with defaults', () => {
    expect(DEFAULT_QUICK_CAPTURE_HOTKEY).toBe('Alt+Shift+P');

    const conflict = findHotkeyConflict(
      makeBaseSettings({
        globalHotkeyEnabled: true,
        globalHotkey: 'Alt+Shift+P',
        quickCaptureHotkeyEnabled: true,
        quickCaptureHotkey: 'alt+shift+p',
      }),
      'en-US',
    );
    expect(conflict?.quickCapture).toBe(true);
    expect(conflict?.message.toLowerCase()).toContain('quick capture');

    const disabledNoConflict = findHotkeyConflict(
      makeBaseSettings({
        globalHotkeyEnabled: true,
        globalHotkey: 'Alt+Shift+P',
        quickCaptureHotkeyEnabled: false,
        quickCaptureHotkey: 'Alt+Shift+P',
      }),
      'zh-CN',
    );
    expect(disabledNoConflict).toBeNull();

    const emptyErr = findHotkeyConflict(
      makeBaseSettings({
        quickCaptureHotkeyEnabled: true,
        quickCaptureHotkey: '   ',
      }),
      'zh-CN',
    );
    expect(emptyErr?.quickCapture).toBe(true);
    expect(emptyErr?.message).toContain('极速捕获');

    // Legacy localStorage payload lacking quickCapture* fields falls back cleanly.
    const prevWindow = (globalThis as { window?: unknown }).window;
    const store = new Map<string, string>([
      [
        'pulse-hub:desktop-settings-preview',
        JSON.stringify({ alwaysOnTop: true, globalHotkey: 'Alt+Space' }),
      ],
    ]);
    (globalThis as { window: unknown }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
      },
    };
    try {
      const loaded = loadPreviewDesktopSettings();
      expect(loaded.quickCaptureHotkeyEnabled).toBe(true);
      expect(loaded.quickCaptureHotkey).toBe(DEFAULT_QUICK_CAPTURE_HOTKEY);
      expect(loaded.quickCaptureCanvasId).toBeNull();
    } finally {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  });

  it('renders DesktopTab Quick Capture controls cleanly with zero internal jargon in default mode', () => {
    for (const locale of ['zh-CN', 'en-US'] as const) {
      const html = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { resolvedLocale: locale },
          React.createElement(DesktopTab, {
            open: true,
            tab: 'desktop',
            runtime: null,
            activeTheme: THEMES.obsidian,
            desktopSettings: makeBaseSettings(),
            hotkeyRegistered: true,
            hotkeyError: null,
            quickCaptureHotkeyRegistered: true,
            quickCaptureHotkeyError: 'serde panic screencapture failed',
            canvases: [{ id: 'default', name: '默认画布', sortOrder: 0 }],
            agents: [],
            agentPref: { selectedId: 'codex', customCommand: '', customArgs: '' },
            installedWidgetIds: new Set<string>(),
            galleryBusyId: null,
            developerMode: false,
            savingDesktop: false,
            applyDesktopPatch: vi.fn(async () => true),
            applyEdgeSlotPatch: vi.fn(async () => {}),
            onSelectTab: vi.fn(),
            onSelectTheme: vi.fn(),
            onUpdateDesktopSettings: vi.fn(async () => true),
            onSwitchCanvas: vi.fn(),
            onCreateCanvas: vi.fn(),
            onDeleteCanvas: vi.fn(),
            onToggleWindowVisibility: vi.fn(),
            onChangeAgentPref: vi.fn(),
            onDisconnectAgent: vi.fn(),
            onInstallBuiltinWidget: vi.fn(async () => {}),
            onInstallAllBuiltinWidgets: vi.fn(async () => {}),
            onRemoveBuiltinWidget: vi.fn(async () => {}),
            onWidgetInstalled: vi.fn(),
            onSimulatePush: vi.fn(),
            onNotify: vi.fn(),
            onClose: vi.fn(),
          }),
        ),
      );

      expect(html).toContain('quick-capture-hotkey-section');
      expect(html).toContain('quick-capture-hotkey-toggle');
      expect(html).toContain('quick-capture-hotkey-input');
      // Default mode hides raw technical error diagnostics.
      expect(html).not.toContain('serde');
      expect(html).not.toContain('panic');
      expect(html).not.toContain('screencapture');
      expect(html).not.toContain('tauri-plugin');
      expect(html).not.toContain('0 FPS');
    }
  });
});
