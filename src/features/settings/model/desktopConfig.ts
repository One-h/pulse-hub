import type {
  AcpPermissionMode,
  CanvasObserverSettings,
  DefaultAcpPermissionMode,
  DesktopSettings,
  EdgeDirection,
  EdgeSummonConfig,
  EdgeSummonSlot,
} from '@contracts';
import {
  DEFAULT_LOCALE_PREFERENCE,
  getDictionary,
  normalizeLocalePreference,
  type ResolvedLocale,
} from '@shared/i18n';

export interface HotkeyRuntimeStatus {
  registered: boolean;
  shortcut: string;
  error?: string | null;
}

export interface EdgeHotkeysStatus {
  left: HotkeyRuntimeStatus;
  right: HotkeyRuntimeStatus;
  top: HotkeyRuntimeStatus;
  bottom: HotkeyRuntimeStatus;
}

export interface DesktopStateDto {
  settings: DesktopSettings;
  hotkeyRegistered: boolean;
  hotkeyError?: string | null;
  edgeHotkeys?: EdgeHotkeysStatus;
  activeEdge?: EdgeDirection | null;
  windowHidden: boolean;
}

export interface HotkeyPreset {
  id: string;
  label: string;
  value: string;
  description: string;
}

export const DEFAULT_MAX_ACTIVE_HTML_SANDBOXES = 4;
export const DEFAULT_MAX_CONCURRENT_ACP_SESSIONS = 4;
export const DEFAULT_ACP_PERMISSION_MODE: DefaultAcpPermissionMode = 'ask';

export const DEFAULT_CANVAS_OBSERVER_SETTINGS: CanvasObserverSettings = {
  enabled: false,
  engine: null,
  model: null,
  thoughtLevel: null,
  minToolCalls: 3,
  minDurationSec: 15,
  throttleSec: 15,
  maxUpdatesPerTurn: 8,
};

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function cleanOptionalString(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function normalizeCanvasObserverSettings(
  raw?: Partial<CanvasObserverSettings> | null,
): CanvasObserverSettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_CANVAS_OBSERVER_SETTINGS };
  }
  return {
    enabled: Boolean(raw.enabled),
    engine: cleanOptionalString(raw.engine),
    model: cleanOptionalString(raw.model),
    thoughtLevel: cleanOptionalString(raw.thoughtLevel),
    minToolCalls: clampInt(raw.minToolCalls, DEFAULT_CANVAS_OBSERVER_SETTINGS.minToolCalls ?? 3, 1, 20),
    minDurationSec: clampInt(
      raw.minDurationSec,
      DEFAULT_CANVAS_OBSERVER_SETTINGS.minDurationSec ?? 15,
      1,
      300,
    ),
    throttleSec: clampInt(raw.throttleSec, DEFAULT_CANVAS_OBSERVER_SETTINGS.throttleSec ?? 15, 1, 300),
    maxUpdatesPerTurn: clampInt(
      raw.maxUpdatesPerTurn,
      DEFAULT_CANVAS_OBSERVER_SETTINGS.maxUpdatesPerTurn ?? 8,
      1,
      30,
    ),
  };
}

export function normalizeDefaultAcpPermissionMode(raw: unknown): DefaultAcpPermissionMode {
  if (typeof raw !== 'string') return DEFAULT_ACP_PERMISSION_MODE;
  const norm = raw.trim().toLowerCase();
  if (
    norm === 'auto_allow' ||
    norm === 'auto-allow' ||
    norm === 'auto_session' ||
    norm === 'auto-session' ||
    norm === 'autosession' ||
    norm === 'auto' ||
    norm === 'allow_session' ||
    norm === 'allow-session'
  ) {
    return 'auto_allow';
  }
  if (norm === 'plan' || norm === 'read_only' || norm === 'read-only' || norm === 'readonly') {
    return 'plan';
  }
  return 'ask';
}

export function defaultToAcpPermissionMode(raw: unknown): AcpPermissionMode {
  switch (normalizeDefaultAcpPermissionMode(raw)) {
    case 'auto_allow':
      return 'auto_session';
    case 'plan':
      return 'read_only';
    case 'ask':
    default:
      return 'ask';
  }
}

export function acpToDefaultPermissionMode(raw: unknown): DefaultAcpPermissionMode {
  return normalizeDefaultAcpPermissionMode(raw);
}

export function normalizeMaxActiveHtmlSandboxes(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) return DEFAULT_MAX_ACTIVE_HTML_SANDBOXES;
  return Math.min(12, Math.max(1, Math.round(num)));
}

export function normalizeMaxConcurrentAcpSessions(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) return DEFAULT_MAX_CONCURRENT_ACP_SESSIONS;
  return Math.min(32, Math.max(1, Math.round(num)));
}

export const EDGE_DIRECTIONS: EdgeDirection[] = ['left', 'right', 'top', 'bottom'];
export const EDGE_SIZE_MIN_PERCENT = 20;
export const EDGE_SIZE_MAX_PERCENT = 60;

export const EDGE_DIRECTION_META: Record<
  EdgeDirection,
  {
    label: string;
    shortLabel: string;
    glyph: string;
    axisLabel: string;
    defaultSizePercent: number;
    defaultHotkey: string;
    description: string;
  }
> = {
  left: {
    label: '左边缘抽屉',
    shortLabel: '左侧',
    glyph: '◧',
    axisLabel: '屏宽比例',
    defaultSizePercent: 30,
    defaultHotkey: 'CommandOrControl+Alt+ArrowLeft',
    description: '从屏幕左侧边缘滑出',
  },
  right: {
    label: '右边缘抽屉',
    shortLabel: '右侧',
    glyph: '◨',
    axisLabel: '屏宽比例',
    defaultSizePercent: 30,
    defaultHotkey: 'CommandOrControl+Alt+ArrowRight',
    description: '从屏幕右侧边缘滑出',
  },
  top: {
    label: '上边缘抽屉',
    shortLabel: '上侧',
    glyph: '⬒',
    axisLabel: '屏高比例',
    defaultSizePercent: 35,
    defaultHotkey: 'CommandOrControl+Alt+ArrowUp',
    description: '从屏幕顶部边缘下拉',
  },
  bottom: {
    label: '下边缘抽屉',
    shortLabel: '下侧',
    glyph: '⬓',
    axisLabel: '屏高比例',
    defaultSizePercent: 35,
    defaultHotkey: 'CommandOrControl+Alt+ArrowDown',
    description: '从屏幕底部边缘升起',
  },
};

export function createDefaultEdgeSummonSlot(dir: EdgeDirection): EdgeSummonSlot {
  const meta = EDGE_DIRECTION_META[dir];
  return {
    enabled: false,
    hotkey: meta.defaultHotkey,
    canvasId: 'default',
    sizePercent: meta.defaultSizePercent,
    autoHideOnBlur: true,
    autoAdaptLayout: true,
  };
}

export function createDefaultEdgeSummonConfig(): EdgeSummonConfig {
  return {
    left: createDefaultEdgeSummonSlot('left'),
    right: createDefaultEdgeSummonSlot('right'),
    top: createDefaultEdgeSummonSlot('top'),
    bottom: createDefaultEdgeSummonSlot('bottom'),
  };
}

export function getEdgeDirectionMeta(
  dir: EdgeDirection,
  locale?: ResolvedLocale,
): {
  label: string;
  shortLabel: string;
  glyph: string;
  axisLabel: string;
  defaultSizePercent: number;
  defaultHotkey: string;
  description: string;
} {
  const base = EDGE_DIRECTION_META[dir];
  const loc = getDictionary(locale).edgeDirections[dir];
  return {
    ...base,
    label: loc.label,
    shortLabel: loc.shortLabel,
    axisLabel: loc.axisLabel,
    description: loc.description,
  };
}

export const DEFAULT_DESKTOP_SETTINGS: DesktopSettings = {
  alwaysOnTop: false,
  framelessGlass: false,
  globalHotkeyEnabled: true,
  globalHotkey: 'CommandOrControl+Shift+P',
  closeToTray: true,
  activeCanvasId: 'default',
  edgeSummon: createDefaultEdgeSummonConfig(),
  maxActiveHtmlSandboxes: DEFAULT_MAX_ACTIVE_HTML_SANDBOXES,
  maxConcurrentAcpSessions: DEFAULT_MAX_CONCURRENT_ACP_SESSIONS,
  locale: DEFAULT_LOCALE_PREFERENCE,
  defaultAcpPermissionMode: DEFAULT_ACP_PERMISSION_MODE,
  autoDeliverCanvasArtifacts: false,
  autoResumeAcpSessionsOnRestart: true,
  canvasObserver: { ...DEFAULT_CANVAS_OBSERVER_SETTINGS },
  checkUpdatesOnStartup: true,
  skippedUpdateVersion: null,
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

export function getHotkeyPresets(locale?: ResolvedLocale): HotkeyPreset[] {
  const dict = getDictionary(locale);
  return HOTKEY_PRESETS.map((preset) => ({
    ...preset,
    description:
      dict.hotkeys.presets[preset.id as keyof typeof dict.hotkeys.presets] ?? preset.description,
  }));
}

function sanitizeEdgeSlot(
  dir: EdgeDirection,
  raw?: Partial<EdgeSummonSlot> | null,
): EdgeSummonSlot {
  const fallback = createDefaultEdgeSummonSlot(dir);
  if (!raw || typeof raw !== 'object') {
    return fallback;
  }
  const rawPct = typeof raw.sizePercent === 'number' && Number.isFinite(raw.sizePercent)
    ? Math.round(raw.sizePercent)
    : (fallback.sizePercent ?? 35);
  return {
    enabled: Boolean(raw.enabled),
    hotkey: typeof raw.hotkey === 'string' ? raw.hotkey : fallback.hotkey,
    canvasId:
      typeof raw.canvasId === 'string' && raw.canvasId.trim()
        ? raw.canvasId.trim()
        : fallback.canvasId,
    sizePercent: Math.min(EDGE_SIZE_MAX_PERCENT, Math.max(EDGE_SIZE_MIN_PERCENT, rawPct)),
    autoHideOnBlur: raw.autoHideOnBlur ?? fallback.autoHideOnBlur,
    autoAdaptLayout: raw.autoAdaptLayout ?? fallback.autoAdaptLayout,
  };
}

export function sanitizeEdgeSummonConfig(
  raw?: Partial<EdgeSummonConfig> | null,
): EdgeSummonConfig {
  return {
    left: sanitizeEdgeSlot('left', raw?.left),
    right: sanitizeEdgeSlot('right', raw?.right),
    top: sanitizeEdgeSlot('top', raw?.top),
    bottom: sanitizeEdgeSlot('bottom', raw?.bottom),
  };
}

export function findHotkeyConflict(
  settings: DesktopSettings,
  locale?: ResolvedLocale,
): { edge: EdgeDirection | null; message: string } | null {
  const dict = getDictionary(locale);
  const used = new Map<string, string>();
  if (settings.globalHotkeyEnabled) {
    const mainKey = (settings.globalHotkey ?? '').trim().toLowerCase();
    if (!mainKey) {
      return { edge: null, message: dict.hotkeys.primaryEmptyError };
    }
    used.set(mainKey, dict.hotkeys.primaryLabel);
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

export function isMacPlatform(platformHint?: string): boolean {
  if (platformHint !== undefined) {
    return /mac/i.test(platformHint);
  }
  if (typeof navigator !== 'undefined') {
    return /mac/i.test(navigator.platform || navigator.userAgent);
  }
  return false;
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
