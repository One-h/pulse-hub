import type { DesktopSettings } from '../generated/protocol';

export interface DesktopStateDto {
  settings: DesktopSettings;
  hotkeyRegistered: boolean;
  hotkeyError?: string | null;
  windowHidden: boolean;
}

export interface HotkeyPreset {
  id: string;
  label: string;
  value: string;
  description: string;
}

export const DEFAULT_MAX_ACTIVE_HTML_SANDBOXES = 4;

export function normalizeMaxActiveHtmlSandboxes(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) return DEFAULT_MAX_ACTIVE_HTML_SANDBOXES;
  return Math.min(12, Math.max(1, Math.round(num)));
}

export const DEFAULT_DESKTOP_SETTINGS: DesktopSettings = {
  alwaysOnTop: false,
  framelessGlass: false,
  globalHotkeyEnabled: true,
  globalHotkey: 'CommandOrControl+Shift+P',
  closeToTray: true,
  activeCanvasId: 'default',
  maxActiveHtmlSandboxes: DEFAULT_MAX_ACTIVE_HTML_SANDBOXES,
};

export const HOTKEY_PRESETS: HotkeyPreset[] = [
  {
    id: 'cmd-shift-p',
    label: 'Cmd/Ctrl + Shift + P',
    value: 'CommandOrControl+Shift+P',
    description: '跨平台默认组合，不与系统栏菜单冲突',
  },
  {
    id: 'alt-space',
    label: 'Alt + Space',
    value: 'Alt+Space',
    description: '高频单手呼出，类 Spotlight/Raycast 手感',
  },
  {
    id: 'cmd-shift-space',
    label: 'Cmd/Ctrl + Shift + Space',
    value: 'CommandOrControl+Shift+Space',
    description: '高兼容性备选组合',
  },
];

const PREVIEW_SETTINGS_KEY = 'pulse-hub:desktop-settings-preview';

export function loadPreviewDesktopSettings(): DesktopSettings {
  try {
    const raw = window.localStorage.getItem(PREVIEW_SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DesktopSettings>;
      return {
        alwaysOnTop: Boolean(parsed.alwaysOnTop),
        framelessGlass: Boolean(parsed.framelessGlass),
        globalHotkeyEnabled: parsed.globalHotkeyEnabled ?? true,
        globalHotkey:
          typeof parsed.globalHotkey === 'string' && parsed.globalHotkey.trim()
            ? parsed.globalHotkey
            : DEFAULT_DESKTOP_SETTINGS.globalHotkey,
        closeToTray: parsed.closeToTray ?? true,
        activeCanvasId:
          typeof parsed.activeCanvasId === 'string' && parsed.activeCanvasId.trim()
            ? parsed.activeCanvasId
            : DEFAULT_DESKTOP_SETTINGS.activeCanvasId,
        maxActiveHtmlSandboxes: normalizeMaxActiveHtmlSandboxes(parsed.maxActiveHtmlSandboxes),
      };
    }
  } catch {
    // Ignore storage errors
  }
  return { ...DEFAULT_DESKTOP_SETTINGS };
}

export function savePreviewDesktopSettings(settings: DesktopSettings): void {
  try {
    window.localStorage.setItem(PREVIEW_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage errors
  }
}

export function applyFramelessGlassToDom(enabled: boolean): void {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('glass-mode', enabled);
  document.body.classList.toggle('glass-mode', enabled);
}

export function isMacPlatform(platformHint?: string): boolean {
  if (platformHint !== undefined) {
    return /mac/i.test(platformHint);
  }
  if (typeof navigator !== 'undefined') {
    return /mac/i.test(navigator.platform || navigator.userAgent);
  }
  return false;
}

export function formatHotkeyDisplay(shortcut: string, platformHint?: string): string {
  const mac = isMacPlatform(platformHint);
  return shortcut
    .split('+')
    .map((part) => {
      const clean = part.trim();
      const lower = clean.toLowerCase();
      if (lower === 'commandorcontrol' || lower === 'cmdorctrl') {
        return mac ? '⌘' : 'Ctrl';
      }
      if (lower === 'super' || lower === 'command' || lower === 'cmd') {
        return mac ? '⌘' : 'Win';
      }
      if (lower === 'alt' || lower === 'option' || lower === 'opt') {
        return mac ? '⌥' : 'Alt';
      }
      if (lower === 'shift') {
        return mac ? '⇧' : 'Shift';
      }
      if (lower === 'control' || lower === 'ctrl') {
        return mac ? '⌃' : 'Ctrl';
      }
      return clean;
    })
    .join(mac ? '' : '+');
}

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'OS']);

export function keyboardEventToHotkey(e: {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): string | null {
  if (MODIFIER_KEYS.has(e.key)) {
    return null;
  }

  const parts: string[] = [];
  if (e.metaKey || e.ctrlKey) {
    parts.push('CommandOrControl');
  }
  if (e.altKey) {
    parts.push('Alt');
  }
  if (e.shiftKey) {
    parts.push('Shift');
  }

  let mainKey = e.key;
  if (e.code === 'Space' || e.key === ' ') {
    mainKey = 'Space';
  } else if (e.code && /^Key([A-Z])$/.test(e.code)) {
    mainKey = e.code.slice(3);
  } else if (e.code && /^Digit([0-9])$/.test(e.code)) {
    mainKey = e.code.slice(5);
  } else if (mainKey.length === 1 && /^[a-z0-9]$/i.test(mainKey)) {
    mainKey = mainKey.toUpperCase();
  } else if (mainKey === 'Escape') {
    mainKey = 'Escape';
  }

  const isFunctionKey = /^F([1-9]|1\d|2[0-4])$/i.test(mainKey);
  if (parts.length === 0 && !isFunctionKey) {
    return null;
  }

  parts.push(isFunctionKey ? mainKey.toUpperCase() : mainKey);
  return parts.join('+');
}
