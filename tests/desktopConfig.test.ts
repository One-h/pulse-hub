import { describe, expect, it, vi } from 'vitest';
import { CanvasWorkerPool } from '../src/canvas-runtime/CanvasWorkerPool';
import { FrameBudgetController } from '../src/canvas-runtime/FrameBudgetController';
import {
  DEFAULT_DESKTOP_SETTINGS,
  formatHotkeyDisplay,
  HOTKEY_PRESETS,
  keyboardEventToHotkey,
} from '../src/theme/desktopConfig';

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
      keyboardEventToHotkey({
        key: 'p',
        code: 'KeyP',
        ctrlKey: false,
        metaKey: true,
        altKey: false,
        shiftKey: true,
      }),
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
});
