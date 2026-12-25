import {
  DEFAULT_MAX_ACTIVE_HTML_SANDBOXES,
  DEFAULT_MAX_CONCURRENT_ACP_SESSIONS,
  DEFAULT_QUICK_CAPTURE_HOTKEY,
  EDGE_SIZE_MAX_PERCENT,
  EDGE_SIZE_MIN_PERCENT,
  type AcpPermissionMode,
  type CanvasObserverSettings,
  type DefaultAcpPermissionMode,
  type DesktopSettings,
  type EdgeDirection,
  type EdgeSummonConfig,
  type EdgeSummonSlot,
} from '@contracts';
import {
  DEFAULT_LOCALE_PREFERENCE,
  getDictionary,
  type ResolvedLocale,
} from '@shared/i18n';

export {
  DEFAULT_MAX_ACTIVE_HTML_SANDBOXES,
  DEFAULT_MAX_CONCURRENT_ACP_SESSIONS,
  DEFAULT_QUICK_CAPTURE_HOTKEY,
  EDGE_SIZE_MAX_PERCENT,
  EDGE_SIZE_MIN_PERCENT,
};

export interface AgentPreference {
  selectedId: string;
  customCommand: string;
  customArgs: string;
}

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
  quickCaptureHotkeyEnabled: true,
  quickCaptureHotkey: DEFAULT_QUICK_CAPTURE_HOTKEY,
  quickCaptureCanvasId: null,
  quickCaptureEngine: null,
  quickCaptureCwd: null,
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

function sanitizeEdgeSlot(
  dir: EdgeDirection,
  raw?: Partial<EdgeSummonSlot> | null,
): EdgeSummonSlot {
  const fallback = createDefaultEdgeSummonSlot(dir);
  if (!raw || typeof raw !== 'object') {
    return fallback;
  }
  const rawPct =
    typeof raw.sizePercent === 'number' && Number.isFinite(raw.sizePercent)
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
