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

export interface CanvasObserverSettings {
  enabled: boolean;
  engine?: string | null;
  model?: string | null;
  thoughtLevel?: string | null;
  minToolCalls: number;
  minDurationSec: number;
  throttleSec: number;
  maxUpdatesPerTurn: number;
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
  autoDeliverCanvasArtifacts: boolean;
  canvasObserver: CanvasObserverSettings;
  autoResumeAcpSessionsOnRestart: boolean;
  checkUpdatesOnStartup: boolean;
  skippedUpdateVersion?: string | null;
}

export type AppUpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'ready_to_restart'
  | 'up_to_date'
  | 'error';

export interface AppUpdateReleaseInfo {
  version: string;
  notes: string;
  pubDate?: string | null;
  releaseUrl: string;
  canInAppInstall: boolean;
}

export interface AppUpdateProgress {
  downloadedBytes: number;
  totalBytes?: number | null;
  percent?: number | null;
}

export interface AppUpdateState {
  currentVersion: string;
  status: AppUpdateStatus;
  availableRelease?: AppUpdateReleaseInfo | null;
  progress?: AppUpdateProgress | null;
  lastCheckedAt?: number | null;
  error?: string | null;
  updaterConfigured: boolean;
  endpoint: string;
}

export interface RuntimeInfo {
  baseUrl: string;
  wsUrl: string;
  mcpUrl: string;
  token: string;
}
