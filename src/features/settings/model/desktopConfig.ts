import type { DesktopSettings, EdgeDirection } from '@contracts';
import {
  DEFAULT_CANVAS_OBSERVER_SETTINGS,
  DEFAULT_DESKTOP_SETTINGS,
  DEFAULT_QUICK_CAPTURE_HOTKEY,
  EDGE_DIRECTIONS,
  createDefaultEdgeSummonConfig,
  getEdgeDirectionMeta,
  normalizeCanvasObserverSettings,
  normalizeDefaultAcpPermissionMode,
  normalizeMaxActiveHtmlSandboxes,
  normalizeMaxConcurrentAcpSessions,
  sanitizeEdgeSummonConfig,
} from '@shared/config/desktopSettings';
import {
  getDictionary,
  normalizeLocalePreference,
  type ResolvedLocale,
} from '@shared/i18n';
import { isMacPlatform } from '@shared/lib/platformInfo';

export interface HotkeyPreset {
  id: string;
  label: string;
  value: string;
  description: string;
}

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

export function getHotkeyPresets(locale?: ResolvedLocale): HotkeyPreset[] {
  const dict = getDictionary(locale);
  return HOTKEY_PRESETS.map((preset) => ({
    ...preset,
    description:
      dict.hotkeys.presets[preset.id as keyof typeof dict.hotkeys.presets] ?? preset.description,
  }));
}

export const QUICK_CAPTURE_HOTKEY_PRESETS: HotkeyPreset[] = [
  {
    id: 'alt-shift-p',
    label: 'Alt + Shift + P',
    value: DEFAULT_QUICK_CAPTURE_HOTKEY,
    description: 'Cross-platform default for instant capture',
  },
  {
    id: 'alt-shift-space',
    label: 'Alt + Shift + Space',
    value: 'Alt+Shift+Space',
    description: 'High-frequency one-hand alternative',
  },
  {
    id: 'cmd-shift-o',
    label: 'Cmd/Ctrl + Shift + O',
    value: 'CommandOrControl+Shift+O',
    description: 'Rarely conflicts with desktop shortcuts',
  },
];

export function getQuickCaptureHotkeyPresets(locale?: ResolvedLocale): HotkeyPreset[] {
  const dict = getDictionary(locale);
  return QUICK_CAPTURE_HOTKEY_PRESETS.map((preset) => ({
    ...preset,
    description:
      dict.hotkeys.quickCapturePresets[
        preset.id as keyof typeof dict.hotkeys.quickCapturePresets
      ] ?? preset.description,
  }));
}

export function findHotkeyConflict(
  settings: DesktopSettings,
  locale?: ResolvedLocale,
): { edge: EdgeDirection | null; quickCapture?: boolean; message: string } | null {
  const dict = getDictionary(locale);
  const used = new Map<string, string>();
  if (settings.globalHotkeyEnabled) {
    const mainKey = (settings.globalHotkey ?? '').trim().toLowerCase();
    if (!mainKey) {
      return { edge: null, message: dict.hotkeys.primaryEmptyError };
    }
    used.set(mainKey, dict.hotkeys.primaryLabel);
  }

  if (settings.quickCaptureHotkeyEnabled) {
    const qcKey = (settings.quickCaptureHotkey ?? '').trim().toLowerCase();
    if (!qcKey) {
      return { edge: null, quickCapture: true, message: dict.hotkeys.quickCaptureEmptyError };
    }
    const existing = used.get(qcKey);
    if (existing) {
      return {
        edge: null,
        quickCapture: true,
        message: dict.hotkeys.conflictError(
          dict.hotkeys.quickCaptureLabel,
          existing,
          settings.quickCaptureHotkey ?? '',
        ),
      };
    }
    used.set(qcKey, dict.hotkeys.quickCaptureLabel);
  }

  for (const dir of EDGE_DIRECTIONS) {
    const slot = settings.edgeSummon?.[dir];
    if (!slot?.enabled) continue;
    const key = (slot.hotkey ?? '').trim().toLowerCase();
    const label = getEdgeDirectionMeta(dir, locale).label;
    if (!key) {
      return { edge: dir, message: dict.hotkeys.edgeEmptyError(label) };
    }
    const existing = used.get(key);
    if (existing) {
      return {
        edge: dir,
        message: dict.hotkeys.conflictError(label, existing, slot.hotkey ?? ''),
      };
    }
    used.set(key, label);
  }
  return null;
}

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
        quickCaptureHotkeyEnabled: parsed.quickCaptureHotkeyEnabled ?? true,
        quickCaptureHotkey:
          typeof parsed.quickCaptureHotkey === 'string' && parsed.quickCaptureHotkey.trim()
            ? parsed.quickCaptureHotkey.trim()
            : DEFAULT_QUICK_CAPTURE_HOTKEY,
        quickCaptureCanvasId:
          typeof parsed.quickCaptureCanvasId === 'string' && parsed.quickCaptureCanvasId.trim()
            ? parsed.quickCaptureCanvasId.trim()
            : null,
        quickCaptureEngine:
          typeof parsed.quickCaptureEngine === 'string' && parsed.quickCaptureEngine.trim()
            ? parsed.quickCaptureEngine.trim()
            : null,
        quickCaptureCwd:
          typeof parsed.quickCaptureCwd === 'string' && parsed.quickCaptureCwd.trim()
            ? parsed.quickCaptureCwd.trim()
            : null,
        closeToTray: parsed.closeToTray ?? true,
        activeCanvasId:
          typeof parsed.activeCanvasId === 'string' && parsed.activeCanvasId.trim()
            ? parsed.activeCanvasId
            : DEFAULT_DESKTOP_SETTINGS.activeCanvasId,
        edgeSummon: sanitizeEdgeSummonConfig(parsed.edgeSummon),
        maxActiveHtmlSandboxes: normalizeMaxActiveHtmlSandboxes(parsed.maxActiveHtmlSandboxes),
        maxConcurrentAcpSessions: normalizeMaxConcurrentAcpSessions(
          parsed.maxConcurrentAcpSessions,
        ),
        locale: normalizeLocalePreference(parsed.locale),
        defaultCwd:
          typeof parsed.defaultCwd === 'string' && parsed.defaultCwd.trim()
            ? parsed.defaultCwd.trim()
            : null,
        defaultAcpPermissionMode: normalizeDefaultAcpPermissionMode(
          parsed.defaultAcpPermissionMode,
        ),
        autoDeliverCanvasArtifacts: Boolean(parsed.autoDeliverCanvasArtifacts),
        autoResumeAcpSessionsOnRestart:
          typeof parsed.autoResumeAcpSessionsOnRestart === 'boolean'
            ? parsed.autoResumeAcpSessionsOnRestart
            : true,
        canvasObserver: normalizeCanvasObserverSettings(parsed.canvasObserver),
        checkUpdatesOnStartup:
          typeof parsed.checkUpdatesOnStartup === 'boolean'
            ? parsed.checkUpdatesOnStartup
            : typeof (parsed as { checkUpdatesEnabled?: unknown }).checkUpdatesEnabled === 'boolean'
              ? Boolean((parsed as { checkUpdatesEnabled?: boolean }).checkUpdatesEnabled)
              : true,
        skippedUpdateVersion:
          typeof parsed.skippedUpdateVersion === 'string' && parsed.skippedUpdateVersion.trim()
            ? parsed.skippedUpdateVersion.trim().replace(/^v/i, '')
            : null,
      };
    }
  } catch {
    // Ignore storage errors
  }
  return {
    ...DEFAULT_DESKTOP_SETTINGS,
    canvasObserver: { ...DEFAULT_CANVAS_OBSERVER_SETTINGS },
    edgeSummon: createDefaultEdgeSummonConfig(),
  };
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

const DISPLAY_SYMBOL_MAP: Record<string, string> = {
  backquote: '`',
  minus: '-',
  equal: '=',
  bracketleft: '[',
  bracketright: ']',
  backslash: '\\',
  semicolon: ';',
  quote: "'",
  comma: ',',
  period: '.',
  slash: '/',
  numpadadd: 'Num+',
  numpadsubtract: 'Num-',
  numpadmultiply: 'Num*',
  numpaddivide: 'Num/',
  numpaddecimal: 'Num.',
  numpadenter: 'NumEnter',
  numpadequal: 'Num=',
};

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
      if (lower === 'arrowleft' || lower === 'left') return '←';
      if (lower === 'arrowright' || lower === 'right') return '→';
      if (lower === 'arrowup' || lower === 'up') return '↑';
      if (lower === 'arrowdown' || lower === 'down') return '↓';
      if (lower in DISPLAY_SYMBOL_MAP) return DISPLAY_SYMBOL_MAP[lower];
      if (/^numpad([0-9])$/.test(lower)) return `Num${lower.slice(6)}`;
      return clean;
    })
    .join(mac ? '' : '+');
}

export interface HotkeyKeyboardEventLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

const MODIFIER_KEYS = new Set([
  'Control',
  'Shift',
  'Alt',
  'Meta',
  'OS',
  'AltGraph',
  'Super',
  'Hyper',
  'CapsLock',
  'NumLock',
  'ScrollLock',
  'Fn',
  'FnLock',
  'Symbol',
  'SymbolLock',
]);

const MODIFIER_CODES = new Set([
  'ControlLeft',
  'ControlRight',
  'ShiftLeft',
  'ShiftRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
  'OSLeft',
  'OSRight',
  'CapsLock',
  'NumLock',
  'ScrollLock',
  'Fn',
  'FnLock',
]);

const IGNORED_KEYS = new Set(['', 'Dead', 'Unidentified', 'Process', 'Compose']);

const CODE_TO_HOTKEY_KEY: Record<string, string> = {
  Space: 'Space',
  Tab: 'Tab',
  Enter: 'Enter',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Escape: 'Escape',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'ArrowUp',
  ArrowDown: 'ArrowDown',
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
  Backquote: 'Backquote',
  Minus: 'Minus',
  Equal: 'Equal',
  BracketLeft: 'BracketLeft',
  BracketRight: 'BracketRight',
  Backslash: 'Backslash',
  Semicolon: 'Semicolon',
  Quote: 'Quote',
  Comma: 'Comma',
  Period: 'Period',
  Slash: 'Slash',
  NumpadAdd: 'NumpadAdd',
  NumpadSubtract: 'NumpadSubtract',
  NumpadMultiply: 'NumpadMultiply',
  NumpadDivide: 'NumpadDivide',
  NumpadDecimal: 'NumpadDecimal',
  NumpadEnter: 'NumpadEnter',
  NumpadEqual: 'NumpadEqual',
};

const KEY_TO_HOTKEY_KEY: Record<string, string> = {
  ' ': 'Space',
  Spacebar: 'Space',
  Space: 'Space',
  Tab: 'Tab',
  Enter: 'Enter',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Escape: 'Escape',
  Esc: 'Escape',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'ArrowUp',
  ArrowDown: 'ArrowDown',
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
  '`': 'Backquote',
  '~': 'Backquote',
  '-': 'Minus',
  _: 'Minus',
  '=': 'Equal',
  '+': 'Equal',
  '[': 'BracketLeft',
  '{': 'BracketLeft',
  ']': 'BracketRight',
  '}': 'BracketRight',
  '\\': 'Backslash',
  '|': 'Backslash',
  ';': 'Semicolon',
  ':': 'Semicolon',
  "'": 'Quote',
  '"': 'Quote',
  ',': 'Comma',
  '<': 'Comma',
  '.': 'Period',
  '>': 'Period',
  '/': 'Slash',
  '?': 'Slash',
};

function resolveMainKeyFromCode(code?: string): string | null {
  if (!code) return null;
  if (/^Key([A-Z])$/.test(code)) {
    return code.slice(3);
  }
  if (/^Digit([0-9])$/.test(code)) {
    return code.slice(5);
  }
  if (/^Numpad([0-9])$/.test(code)) {
    return code;
  }
  if (/^F([1-9]|1\d|2[0-4])$/.test(code)) {
    return code;
  }
  return CODE_TO_HOTKEY_KEY[code] ?? null;
}

function resolveMainKeyFromKey(key: string): string | null {
  if (IGNORED_KEYS.has(key)) {
    return null;
  }
  if (key in KEY_TO_HOTKEY_KEY) {
    return KEY_TO_HOTKEY_KEY[key];
  }
  if (key.length === 1 && /^[a-z0-9]$/i.test(key)) {
    return key.toUpperCase();
  }
  if (/^F([1-9]|1\d|2[0-4])$/i.test(key)) {
    return key.toUpperCase();
  }
  return null;
}

export function formatHeldModifiers(
  e: Pick<HotkeyKeyboardEventLike, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
  platformHint?: string,
): string | null {
  const mac = isMacPlatform(platformHint);
  const tokens: string[] = [];
  if (mac) {
    if (e.metaKey) tokens.push('⌘');
    if (e.ctrlKey) tokens.push('⌃');
    if (e.altKey) tokens.push('⌥');
    if (e.shiftKey) tokens.push('⇧');
  } else {
    if (e.ctrlKey) tokens.push('Ctrl');
    if (e.metaKey) tokens.push('Win');
    if (e.altKey) tokens.push('Alt');
    if (e.shiftKey) tokens.push('Shift');
  }
  return tokens.length > 0 ? `${tokens.join(' + ')} + …` : null;
}

export function keyboardEventToHotkey(
  e: HotkeyKeyboardEventLike,
  platformHint?: string,
): string | null {
  if ((e.code && MODIFIER_CODES.has(e.code)) || MODIFIER_KEYS.has(e.key)) {
    return null;
  }

  const mac = isMacPlatform(platformHint);
  const parts: string[] = [];
  if (mac) {
    if (e.metaKey) {
      parts.push('CommandOrControl');
    }
    if (e.ctrlKey) {
      parts.push('Control');
    }
  } else {
    if (e.ctrlKey) {
      parts.push('CommandOrControl');
    }
    if (e.metaKey) {
      parts.push('Super');
    }
  }
  if (e.altKey) {
    parts.push('Alt');
  }
  if (e.shiftKey) {
    parts.push('Shift');
  }

  const mainKey = resolveMainKeyFromCode(e.code) ?? resolveMainKeyFromKey(e.key);
  if (!mainKey) {
    return null;
  }

  const isFunctionKey = /^F([1-9]|1\d|2[0-4])$/.test(mainKey);
  if (parts.length === 0 && !isFunctionKey) {
    return null;
  }

  parts.push(mainKey);
  return parts.join('+');
}
