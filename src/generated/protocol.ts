// Synced with schemas/*.schema.json exported from crates/widget-pkg

export type RendererKind = 'schema' | 'svg' | 'canvas-worker' | 'html-sandbox';

export interface WidgetSize {
  w: number;
  h: number;
}

export type IntervalSpec = number | string;

export interface DataSourceSpec {
  id: string;
  type: string;
  url?: string;
  method?: string;
  intervalSec?: IntervalSpec;
  intervalMs?: number | null;
  topic: string;
  headers?: Record<string, string>;
  metrics?: string[];
  engines?: string[];
  staleTtlSec?: number | null;
  command?: string | null;
  args?: string[];
  priority?: string | null;
}

export interface ActionSpec {
  id: string;
  label: string;
  type: string;
  url?: string;
  method?: string;
  requiresConfirm?: boolean;
  headers?: Record<string, string>;
  body?: unknown;
  topic?: string | null;
}

export interface WidgetPermissions {
  network: string[];
  commands?: string[];
}

export interface WidgetManifest {
  schemaVersion: string;
  id: string;
  name: string;
  version: string;
  author: string;
  renderer: RendererKind;
  defaultSize: WidgetSize;
  topics: string[];
  sources: DataSourceSpec[];
  permissions: WidgetPermissions;
  configSchema: Record<string, unknown>;
  actions: ActionSpec[];
}

export interface WidgetPackage {
  manifest: WidgetManifest;
  logicJs?: string | null;
  viewJs?: string;
  viewHtml?: string | null;
}

export interface BusEvent {
  topic: string;
  payload: unknown;
  ts: number;
  source: string;
}

export interface CanvasInfo {
  id: string;
  name: string;
  sortOrder: number;
}

export interface CanvasLayoutItem {
  canvasId: string;
  widgetId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  visible: boolean;
  zIndex: number;
}

export interface CardChromeMetrics {
  headerHeight: number;
  actionBarHeight: number;
  borderPx: number;
}

export interface RenderedBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CanvasGeometry {
  safeOriginX: number;
  safeOriginY: number;
  recommendedGap: number;
  gridSnap: number;
  headerHeight: number;
  defaultActionBarHeight: number;
  frameBorderPx: number;
}

export interface RenderedLayoutEntry {
  canvasId: string;
  widgetId: string;
  visible: boolean;
  zIndex: number;
  renderedBox: RenderedBox;
  chrome: CardChromeMetrics;
}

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
}

export interface WidgetStateRecord {
  widgetId: string;
  state: Record<string, unknown>;
  updatedAt: number;
}

export interface WidgetConfigRecord {
  widgetId: string;
  config: Record<string, unknown>;
  updatedAt: number;
}

export interface ActionExecutionResult {
  widgetId: string;
  actionId: string;
  label: string;
  status: number;
  ok: boolean;
  response: unknown;
}

export interface ActionExecutionOutcome {
  seq: number;
  widgetId: string;
  actionId: string;
  ok: boolean;
  status?: number;
  response?: unknown;
  error?: string;
}

export interface SandboxVerifyRequest {
  requestId: string;
  package: WidgetPackage;
  sampleEvent: BusEvent;
  sampleState?: Record<string, unknown>;
  sampleConfig?: Record<string, unknown>;
}

export interface WidgetVerifyResult {
  passed: boolean;
  valid: boolean;
  id: string;
  frameDurationMs: number;
  withinFrameBudget: boolean;
  runtimeError?: string;
  warning?: string;
  staticPassed?: boolean;
  sandboxExecuted?: boolean;
  logicDurationMs?: number;
  needsNextFrame?: boolean;
}

export interface RuntimeInfo {
  baseUrl: string;
  wsUrl: string;
  mcpUrl: string;
  token: string;
}

export interface WidgetBundleDto {
  package: WidgetPackage;
  state?: WidgetStateRecord | null;
  layout?: CanvasLayoutItem | null;
  config?: WidgetConfigRecord | null;
}
