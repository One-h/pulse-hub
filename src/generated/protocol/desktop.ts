// Synced with schemas/*.schema.json exported from crates/widget-pkg

export type LocalePreference = 'system' | 'zh-CN' | 'en-US';
export type ResolvedLocale = 'zh-CN' | 'en-US';
export type DefaultAcpPermissionMode = 'ask' | 'auto_allow' | 'plan';

export type EdgeDirection = 'left' | 'right' | 'top' | 'bottom';

export interface EdgeSummonSlot {
  enabled: boolean;
  hotkey: string;
  canvasId: string;
  sizePercent: number;
  autoHideOnBlur: boolean;
  autoAdaptLayout: boolean;
}

export interface EdgeSummonConfig {
  left: EdgeSummonSlot;
  right: EdgeSummonSlot;
  top: EdgeSummonSlot;
  bottom: EdgeSummonSlot;
}

export interface DesktopSettings {
  alwaysOnTop: boolean;
  framelessGlass: boolean;
  globalHotkeyEnabled: boolean;
  globalHotkey: string;
  closeToTray: boolean;
  activeCanvasId: string;
  edgeSummon: EdgeSummonConfig;
  maxActiveHtmlSandboxes: number;
  maxConcurrentAcpSessions: number;
  locale: LocalePreference;
  defaultCwd?: string | null;
  defaultAcpPermissionMode: DefaultAcpPermissionMode;
  autoResumeAcpSessionsOnRestart: boolean;
}

export interface RuntimeInfo {
  baseUrl: string;
  wsUrl: string;
  mcpUrl: string;
  token: string;
}
