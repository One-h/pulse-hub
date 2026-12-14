import { describe, expect, it, vi } from 'vitest';
import type { WidgetBundle } from '@contracts';
import {
  canvasGeometry,
  resolveCardDescriptors,
} from '../src/features/canvas';
import { registerWorkspaceCardKinds } from '../src/app/workspace/registerWorkspaceCardKinds';
import { CanvasWorkerPool } from '../src/features/widgets/sandbox/CanvasWorkerPool';
import { FrameBudgetController } from '../src/features/widgets/sandbox/FrameBudgetController';
import { DEMO_WIDGETS } from '@platform/preview/previewData';
import {
  findHotkeyConflict,
  formatHeldModifiers,
  formatHotkeyDisplay,
  HOTKEY_PRESETS,
  keyboardEventToHotkey,
  loadPreviewDesktopSettings,
} from '@features/settings';
import {
  acpToDefaultPermissionMode,
  createDefaultEdgeSummonConfig,
  DEFAULT_ACP_PERMISSION_MODE,
  DEFAULT_DESKTOP_SETTINGS,
  DEFAULT_MAX_CONCURRENT_ACP_SESSIONS,
  defaultToAcpPermissionMode,
  normalizeDefaultAcpPermissionMode,
  normalizeMaxConcurrentAcpSessions,
  sanitizeEdgeSummonConfig,
} from '@shared/config/desktopSettings';

describe('L1: Desktop Polish, Tray Freeze & Global Hotkey Config', () => {
  it('provides cross-platform defaults and platform-aware hotkey display formatting', () => {
    expect(DEFAULT_DESKTOP_SETTINGS.closeToTray).toBe(true);
    expect(DEFAULT_DESKTOP_SETTINGS.alwaysOnTop).toBe(false);
    expect(DEFAULT_DESKTOP_SETTINGS.framelessGlass).toBe(false);
    expect(DEFAULT_DESKTOP_SETTINGS.activeCanvasId).toBe('default');
    expect(HOTKEY_PRESETS.some((p) => p.value === 'Alt+Space')).toBe(true);
    expect(HOTKEY_PRESETS.some((p) => p.value === 'CommandOrControl+Shift+P')).toBe(true);

    expect(formatHotkeyDisplay('CommandOrControl+Shift+P', 'MacIntel')).toBe('⌘⇧P');
    expect(formatHotkeyDisplay('CommandOrControl+Shift+P', 'Win32')).toBe('Ctrl+Shift+P');
    expect(formatHotkeyDisplay('Alt+Space', 'MacIntel')).toBe('⌥Space');
    expect(formatHotkeyDisplay('Alt+Space', 'Win32')).toBe('Alt+Space');
  });

  it('captures valid hotkey combinations from KeyboardEvent and rejects bare keys', () => {
    expect(
      keyboardEventToHotkey({
        key: ' ',
        code: 'Space',
        ctrlKey: false,
        metaKey: false,
        altKey: true,
        shiftKey: false,
      }),
    ).toBe('Alt+Space');

    expect(
      keyboardEventToHotkey(
        {
          key: 'p',
          code: 'KeyP',
          ctrlKey: false,
          metaKey: true,
          altKey: false,
          shiftKey: true,
        },
        'MacIntel',
      ),
    ).toBe('CommandOrControl+Shift+P');

    expect(
      keyboardEventToHotkey(
        {
          key: 'p',
          code: 'KeyP',
          ctrlKey: true,
          metaKey: false,
          altKey: false,
          shiftKey: true,
        },
        'Win32',
      ),
    ).toBe('CommandOrControl+Shift+P');

    expect(
      keyboardEventToHotkey({
        key: 'Shift',
        code: 'ShiftLeft',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: true,
      }),
    ).toBeNull();

    expect(
      keyboardEventToHotkey({
        key: 'p',
        code: 'KeyP',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toBeNull();

    expect(
      keyboardEventToHotkey({
        key: 'F12',
        code: 'F12',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toBe('F12');
  });

  it('maps macOS Option dead/special chars, Chinese IME Process, Control vs Meta, symbols, numpad, and F1-F24', () => {
    // macOS Option + letter produces special glyph (e.g. 'π') -> physical e.code wins
    expect(
      keyboardEventToHotkey(
        {
          key: 'π',
          code: 'KeyP',
          ctrlKey: false,
          metaKey: false,
          altKey: true,
          shiftKey: false,
        },
        'MacIntel',
      ),
    ).toBe('Alt+P');

    // macOS Option + Backquote / KeyE produces Dead key -> physical e.code wins
    expect(
      keyboardEventToHotkey(
        {
          key: 'Dead',
          code: 'Backquote',
          ctrlKey: false,
          metaKey: false,
          altKey: true,
          shiftKey: false,
        },
        'MacIntel',
      ),
    ).toBe('Alt+Backquote');

    expect(
      keyboardEventToHotkey(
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
    ).toBe('Alt+E');

    // macOS Option + Minus produces en-dash '–' -> physical e.code wins
    expect(
      keyboardEventToHotkey(
        {
          key: '–',
          code: 'Minus',
          ctrlKey: false,
          metaKey: false,
          altKey: true,
          shiftKey: false,
        },
        'MacIntel',
      ),
    ).toBe('Alt+Minus');

    // Chinese IME active -> e.key is 'Process', physical e.code still resolves cleanly
    expect(
      keyboardEventToHotkey(
        {
          key: 'Process',
          code: 'KeyK',
          ctrlKey: false,
          metaKey: true,
          altKey: false,
          shiftKey: false,
        },
        'MacIntel',
      ),
    ).toBe('CommandOrControl+K');

    // Invalid Dead/Process/Unidentified without recognized physical code are ignored
    for (const badKey of ['Dead', 'Process', 'Unidentified', 'π']) {
      expect(
        keyboardEventToHotkey(
          {
            key: badKey,
            code: '',
            ctrlKey: false,
            metaKey: false,
            altKey: true,
            shiftKey: false,
          },
          'MacIntel',
        ),
      ).toBeNull();
    }

    // macOS differentiates Meta (CommandOrControl) vs Control (Control)
    expect(
      keyboardEventToHotkey(
        {
          key: ' ',
          code: 'Space',
          ctrlKey: true,
          metaKey: false,
          altKey: true,
          shiftKey: false,
        },
        'MacIntel',
      ),
    ).toBe('Control+Alt+Space');

    expect(
      keyboardEventToHotkey(
        {
          key: 'k',
          code: 'KeyK',
          ctrlKey: true,
          metaKey: true,
          altKey: false,
          shiftKey: false,
        },
        'MacIntel',
      ),
    ).toBe('CommandOrControl+Control+K');

    // Non-macOS maps Control -> CommandOrControl and Meta -> Super
    expect(
      keyboardEventToHotkey(
        {
          key: 'k',
          code: 'KeyK',
          ctrlKey: false,
          metaKey: true,
          altKey: false,
          shiftKey: true,
        },
        'Win32',
      ),
    ).toBe('Super+Shift+K');

    // All standard symbol keys via e.code
    const symbolCodes = [
      'Backquote',
      'Minus',
      'Equal',
      'BracketLeft',
      'BracketRight',
      'Backslash',
      'Semicolon',
      'Quote',
      'Comma',
      'Period',
      'Slash',
    ];
    for (const code of symbolCodes) {
      expect(
        keyboardEventToHotkey(
          {
            key: 'Process',
            code,
            ctrlKey: false,
            metaKey: true,
            altKey: false,
            shiftKey: false,
          },
          'MacIntel',
        ),
      ).toBe(`CommandOrControl+${code}`);
    }

    // Tab, Enter, Numpad, and F1-F24
    expect(
      keyboardEventToHotkey(
        { key: 'Tab', code: 'Tab', ctrlKey: false, metaKey: false, altKey: true, shiftKey: false },
        'MacIntel',
      ),
    ).toBe('Alt+Tab');
    expect(
      keyboardEventToHotkey(
        {
          key: 'Enter',
          code: 'Enter',
          ctrlKey: false,
          metaKey: true,
          altKey: false,
          shiftKey: true,
        },
        'MacIntel',
      ),
    ).toBe('CommandOrControl+Shift+Enter');
    expect(
      keyboardEventToHotkey(
        {
          key: '0',
          code: 'Numpad0',
          ctrlKey: false,
          metaKey: false,
          altKey: true,
          shiftKey: false,
        },
        'MacIntel',
      ),
    ).toBe('Alt+Numpad0');
    expect(
      keyboardEventToHotkey(
        {
          key: '+',
          code: 'NumpadAdd',
          ctrlKey: true,
          metaKey: false,
          altKey: false,
          shiftKey: false,
        },
        'Win32',
      ),
    ).toBe('CommandOrControl+NumpadAdd');
    expect(
      keyboardEventToHotkey(
        { key: 'F1', code: 'F1', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false },
        'MacIntel',
      ),
    ).toBe('F1');
    expect(
      keyboardEventToHotkey(
        {
          key: 'F24',
          code: 'F24',
          ctrlKey: true,
          metaKey: false,
          altKey: false,
          shiftKey: true,
        },
        'MacIntel',
      ),
    ).toBe('Control+Shift+F24');

    // Held modifier preview & symbol display formatting
    expect(
      formatHeldModifiers(
        { metaKey: true, ctrlKey: false, altKey: false, shiftKey: true },
        'MacIntel',
      ),
    ).toBe('⌘ + ⇧ + …');
    expect(
      formatHeldModifiers(
        { metaKey: false, ctrlKey: true, altKey: true, shiftKey: false },
        'MacIntel',
      ),
    ).toBe('⌃ + ⌥ + …');
    expect(
      formatHeldModifiers(
        { metaKey: false, ctrlKey: true, altKey: true, shiftKey: false },
        'Win32',
      ),
    ).toBe('Ctrl + Alt + …');
    expect(
      formatHeldModifiers(
        { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false },
        'MacIntel',
      ),
    ).toBeNull();
    expect(formatHotkeyDisplay('Control+Alt+Backquote', 'MacIntel')).toBe('⌃⌥`');
    expect(formatHotkeyDisplay('CommandOrControl+BracketLeft', 'Win32')).toBe('Ctrl+[');
  });

  it('freezes all Canvas Workers to 0 FPS when hidden to tray and resumes cleanly on show', () => {
    const pool = new CanvasWorkerPool();
    const budget = new FrameBudgetController();
    const frozen: string[] = [];
    const terminated: string[] = [];
    const evicted: string[] = [];

    pool.register(
      'com.pulsehub.pulse-radar',
      {
        requestFreeze: () => frozen.push('com.pulsehub.pulse-radar'),
        terminate: () => terminated.push('com.pulsehub.pulse-radar'),
      },
      () => evicted.push('com.pulsehub.pulse-radar'),
    );
    budget.wake();
    expect(pool.activeCount()).toBe(1);
    expect(budget.getEffectiveFps()).toBe(60);

    // Hide to tray -> freeze all workers & force 0 FPS
    const frozenIds = pool.freezeAll();
    budget.setWindowHidden(true);
    expect(frozenIds).toEqual(['com.pulsehub.pulse-radar']);
    expect(pool.activeCount()).toBe(0);
    expect(frozen).toEqual(['com.pulsehub.pulse-radar']);
    expect(terminated).toEqual(['com.pulsehub.pulse-radar']);
    expect(evicted).toEqual(['com.pulsehub.pulse-radar']);
    expect(budget.getEffectiveFps()).toBe(0);

    // Show from tray -> resume rendering & re-register worker
    budget.setWindowHidden(false);
    budget.wake();
    expect(budget.getEffectiveFps()).toBe(60);
    pool.register('com.pulsehub.pulse-radar', { terminate: vi.fn() }, vi.fn());
    expect(pool.activeCount()).toBe(1);
  });

  it('provides disabled-by-default 4-edge defaults, arrow key capture, and conflict detection', () => {
    const edges = DEFAULT_DESKTOP_SETTINGS.edgeSummon!;
    expect(edges.left?.enabled).toBe(false);
    expect(edges.right?.enabled).toBe(false);
    expect(edges.top?.enabled).toBe(false);
    expect(edges.bottom?.enabled).toBe(false);
    expect(edges.left?.sizePercent).toBe(30);
    expect(edges.right?.sizePercent).toBe(30);
    expect(edges.top?.sizePercent).toBe(35);
    expect(edges.bottom?.sizePercent).toBe(35);

    expect(
      keyboardEventToHotkey(
        {
          key: 'ArrowLeft',
          code: 'ArrowLeft',
          ctrlKey: false,
          metaKey: true,
          altKey: true,
          shiftKey: false,
        },
        'MacIntel',
      ),
    ).toBe('CommandOrControl+Alt+ArrowLeft');

    expect(formatHotkeyDisplay('CommandOrControl+Alt+ArrowLeft', 'MacIntel')).toBe('⌘⌥←');
    expect(formatHotkeyDisplay('CommandOrControl+Alt+ArrowRight', 'Win32')).toBe('Ctrl+Alt+→');

    const sanitized = sanitizeEdgeSummonConfig({
      left: {
        enabled: true,
        hotkey: 'Alt+1',
        canvasId: 'focus',
        sizePercent: 10,
        autoHideOnBlur: true,
        autoAdaptLayout: true,
      },
      top: {
        enabled: true,
        hotkey: 'Alt+2',
        canvasId: 'default',
        sizePercent: 95,
        autoHideOnBlur: false,
        autoAdaptLayout: true,
      },
    });
    expect(sanitized.left?.sizePercent).toBe(20);
    expect(sanitized.top?.sizePercent).toBe(60);

    // Detects conflict with main global hotkey and between enabled edges
    const conflictMain = {
      ...DEFAULT_DESKTOP_SETTINGS,
      edgeSummon: {
        ...createDefaultEdgeSummonConfig(),
        left: {
          ...createDefaultEdgeSummonConfig().left,
          enabled: true,
          hotkey: DEFAULT_DESKTOP_SETTINGS.globalHotkey,
        },
      },
    };
    expect(findHotkeyConflict(conflictMain)?.edge).toBe('left');

    const conflictEdges = {
      ...DEFAULT_DESKTOP_SETTINGS,
      edgeSummon: {
        ...createDefaultEdgeSummonConfig(),
        left: {
          ...createDefaultEdgeSummonConfig().left,
          enabled: true,
          hotkey: 'Alt+1',
        },
        right: {
          ...createDefaultEdgeSummonConfig().right,
          enabled: true,
          hotkey: 'alt+1',
        },
      },
    };
    expect(findHotkeyConflict(conflictEdges)?.edge).toBe('right');
  });

  it('adapts wide multi-column cards to single column in vertical edge drawers and horizontal strip in top/bottom drawers', () => {
    const wideBundles: WidgetBundle[] = DEMO_WIDGETS.map((pkg, idx) => ({
      package: pkg,
      state: null,
      layout: {
        canvasId: 'default',
        widgetId: pkg.manifest.id,
        x: idx === 0 ? 64 : 520,
        y: 92,
        w: 360,
        h: 220,
        visible: true,
        zIndex: idx + 1,
      },
      allowAiRead: true,
    }));

    registerWorkspaceCardKinds();
    const wideDescriptors = resolveCardDescriptors(wideBundles, { canvasId: 'default' });
    // Left vertical drawer (384px wide) must stack single-column within viewport width
    const leftAdapted = canvasGeometry.computeEdgeAdaptedDescriptorLayout(wideDescriptors, 'left', 384, 800, 'default');
    expect(leftAdapted).toHaveLength(2);
    for (const item of leftAdapted) {
      expect(item.x).toBe(16);
      expect(item.x + item.w).toBeLessThanOrEqual(384 - 16);
    }
    expect(leftAdapted[1].y).toBeGreaterThan(leftAdapted[0].y + leftAdapted[0].h);

    // Top horizontal drawer (1280x280) lays cards side-by-side and caps height inside drawer
    const topAdapted = canvasGeometry.computeEdgeAdaptedDescriptorLayout(wideDescriptors, 'top', 1280, 280, 'default');
    expect(topAdapted).toHaveLength(2);
    expect(topAdapted[0].y).toBe(topAdapted[1].y);
    expect(topAdapted[1].x).toBeGreaterThan(topAdapted[0].x + topAdapted[0].w);
    for (const item of topAdapted) {
      expect(item.y + item.h).toBeLessThanOrEqual(280 - 62);
    }
  });

  it('clamps maxConcurrentAcpSessions within 1..32 with default 4', () => {
    expect(DEFAULT_MAX_CONCURRENT_ACP_SESSIONS).toBe(4);
    expect(DEFAULT_DESKTOP_SETTINGS.maxConcurrentAcpSessions).toBe(4);
    expect(normalizeMaxConcurrentAcpSessions(undefined)).toBe(4);
    expect(normalizeMaxConcurrentAcpSessions(Number.NaN)).toBe(4);
    expect(normalizeMaxConcurrentAcpSessions(0)).toBe(1);
    expect(normalizeMaxConcurrentAcpSessions(-5)).toBe(1);
    expect(normalizeMaxConcurrentAcpSessions(6.6)).toBe(7);
    expect(normalizeMaxConcurrentAcpSessions(99)).toBe(32);
  });

  it('normalizes defaultAcpPermissionMode, maps to/from AcpPermissionMode, and upgrades legacy preview settings', () => {
    expect(DEFAULT_ACP_PERMISSION_MODE).toBe('ask');
    expect(DEFAULT_DESKTOP_SETTINGS.defaultAcpPermissionMode).toBe('ask');

    expect(normalizeDefaultAcpPermissionMode(undefined)).toBe('ask');
    expect(normalizeDefaultAcpPermissionMode(null)).toBe('ask');
    expect(normalizeDefaultAcpPermissionMode('bogus')).toBe('ask');
    expect(normalizeDefaultAcpPermissionMode('ask')).toBe('ask');
    expect(normalizeDefaultAcpPermissionMode('auto_allow')).toBe('auto_allow');
    expect(normalizeDefaultAcpPermissionMode('auto_session')).toBe('auto_allow');
    expect(normalizeDefaultAcpPermissionMode('plan')).toBe('plan');
    expect(normalizeDefaultAcpPermissionMode('read_only')).toBe('plan');

    expect(defaultToAcpPermissionMode('ask')).toBe('ask');
    expect(defaultToAcpPermissionMode('auto_allow')).toBe('auto_session');
    expect(defaultToAcpPermissionMode('plan')).toBe('read_only');

    expect(acpToDefaultPermissionMode('ask')).toBe('ask');
    expect(acpToDefaultPermissionMode('auto_session')).toBe('auto_allow');
    expect(acpToDefaultPermissionMode('read_only')).toBe('plan');

    const store = new Map<string, string>();
    const prevWin = (globalThis as { window?: unknown }).window;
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
      store.set(
        'pulse-hub:desktop-settings-preview',
        JSON.stringify({ alwaysOnTop: true, activeCanvasId: 'default' }),
      );
      expect(loadPreviewDesktopSettings().defaultAcpPermissionMode).toBe('ask');

      store.set(
        'pulse-hub:desktop-settings-preview',
        JSON.stringify({ defaultAcpPermissionMode: 'plan' }),
      );
      expect(loadPreviewDesktopSettings().defaultAcpPermissionMode).toBe('plan');

      store.set(
        'pulse-hub:desktop-settings-preview',
        JSON.stringify({ defaultAcpPermissionMode: 'auto_session' }),
      );
      expect(loadPreviewDesktopSettings().defaultAcpPermissionMode).toBe('auto_allow');

      // autoResumeAcpSessionsOnRestart defaults to true for legacy payloads and honors boolean overrides.
      expect(DEFAULT_DESKTOP_SETTINGS.autoResumeAcpSessionsOnRestart).toBe(true);
      store.set(
        'pulse-hub:desktop-settings-preview',
        JSON.stringify({ alwaysOnTop: false, activeCanvasId: 'default' }),
      );
      expect(loadPreviewDesktopSettings().autoResumeAcpSessionsOnRestart).toBe(true);
      store.set(
        'pulse-hub:desktop-settings-preview',
        JSON.stringify({ autoResumeAcpSessionsOnRestart: false }),
      );
      expect(loadPreviewDesktopSettings().autoResumeAcpSessionsOnRestart).toBe(false);
      store.set(
        'pulse-hub:desktop-settings-preview',
        JSON.stringify({ autoResumeAcpSessionsOnRestart: 'invalid' }),
      );
      expect(loadPreviewDesktopSettings().autoResumeAcpSessionsOnRestart).toBe(true);
    } finally {
      if (prevWin === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        Object.defineProperty(globalThis, 'window', { configurable: true, value: prevWin });
      }
    }
  });
});
