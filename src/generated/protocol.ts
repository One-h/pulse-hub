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
  timeoutSec?: number | null;
  priority?: string | null;
}

export interface ActionSpec {
  id: string;
  label: string;
  type?: string;
  kind?: string | null;
  url?: string;
  method?: string;
  requiresConfirm?: boolean;
  headers?: Record<string, string>;
  body?: unknown;
  topic?: string | null;
  promptTemplate?: string | null;
  cwd?: string | null;
  resultTopic?: string | null;
  resultTarget?: string | null;
}

export interface WidgetPermissions {
  network: string[];
  commands?: string[];
}

export type LocalePreference = 'system' | 'zh-CN' | 'en-US';
export type ResolvedLocale = 'zh-CN' | 'en-US';
export type DefaultAcpPermissionMode = 'ask' | 'auto_allow' | 'plan';

export interface WidgetConfigFieldI18n {
  label?: string;
  description?: string;
  placeholder?: string;
}

export interface WidgetNotificationPresetI18n {
  name?: string;
  description?: string;
  title?: string;
  body?: string;
}

export interface WidgetLocaleBundle {
  name?: string;
  description?: string;
  actions?: Record<string, string>;
  configSchema?: Record<string, WidgetConfigFieldI18n>;
  notificationPresets?: Record<string, WidgetNotificationPresetI18n>;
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
  notificationPresets?: NotificationPreset[];
  i18n?: Record<string, WidgetLocaleBundle>;
  allowAiRead?: boolean;
  defaultPinned?: boolean;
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
  pinned?: boolean;
}

export interface CanvasViewport {
  offsetX: number;
  offsetY: number;
  scale: number;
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
  pinned?: boolean;
  renderedBox: RenderedBox;
  chrome: CardChromeMetrics;
}

export interface AutoLayoutCanvasResult {
  widgets: CanvasLayoutItem[];
  acpSessions: CanvasLayoutItem[];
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
  maxConcurrentAcpSessions: number;
  locale: LocalePreference;
  defaultCwd?: string | null;
  defaultAcpPermissionMode: DefaultAcpPermissionMode;
  autoResumeAcpSessionsOnRestart: boolean;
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

export interface SandboxContextRequest {
  requestId: string;
  widgetId: string;
  logicJs: string;
  state?: Record<string, unknown>;
  config?: Record<string, unknown>;
}

export interface SandboxContextResult {
  ok: boolean;
  hasToContext: boolean;
  context?: unknown;
  error?: string;
  durationMs: number;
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
  allowAiRead?: boolean;
}

export type ConditionOperator =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'contains'
  | 'exists';

export type ConditionMatchMode = 'all' | 'any';

export interface NotificationCondition {
  path: string;
  op: ConditionOperator;
  value?: unknown;
}

export interface OsNotificationAction {
  enabled: boolean;
  title: string;
  body: string;
}

export interface RouteToAcpSessionAction {
  enabled: boolean;
  targetSessionId: string;
  promptTemplate: string;
}

export interface NotificationActions {
  osNotification?: OsNotificationAction | null;
  highlightWidgetId?: string | null;
  summonEdge?: EdgeDirection | null;
  routeToAcpSession?: RouteToAcpSessionAction | null;
}

export interface NotificationPreset {
  id: string;
  name: string;
  description?: string | null;
  topic: string;
  matchMode: ConditionMatchMode;
  conditions: NotificationCondition[];
  forSec: number;
  cooldownSec: number;
  dedupKeyTemplate?: string | null;
  dedupTtlSec?: number;
  actions: NotificationActions;
}

export interface NotificationRule {
  id: string;
  name: string;
  enabled: boolean;
  topic: string;
  matchMode: ConditionMatchMode;
  conditions: NotificationCondition[];
  forSec: number;
  cooldownSec: number;
  dedupKeyTemplate?: string | null;
  dedupTtlSec?: number;
  actions: NotificationActions;
  sourceWidgetId?: string | null;
  createdAt: number;
  updatedAt: number;
}

export type HitlUrgency = 'silent' | 'normal' | 'attention';
export type HitlResponseKind = 'confirm' | 'choice' | 'form';
export type HitlOptionTone = 'primary' | 'default' | 'danger';
export type HitlFormFieldKind = 'text' | 'select' | 'boolean' | 'number';
export type HitlAskStatus = 'answered' | 'dismissed' | 'timeout';
export type HitlPresentStatus = 'running' | 'success' | 'warning' | 'error';
export type HitlSelectOption = string | { value: string; label: string };

export interface HitlOption {
  id: string;
  label: string;
  tone?: HitlOptionTone;
}

export interface HitlFormField {
  id: string;
  label: string;
  type: HitlFormFieldKind;
  required?: boolean;
  placeholder?: string;
  description?: string;
  defaultValue?: unknown;
  options?: HitlSelectOption[];
  min?: number;
  max?: number;
  step?: number;
}

export interface HitlResponseSpec {
  kind: HitlResponseKind;
  options: HitlOption[];
  fields: HitlFormField[];
  allowComment: boolean;
  submitLabel?: string;
  cancelLabel?: string;
}

export interface HitlAskRequest {
  title: string;
  sourceAgent?: string;
  urgency?: HitlUrgency;
  timeoutSec?: number;
  body?: Record<string, unknown>;
  response?: HitlResponseSpec;
}

export interface HitlAskResult {
  requestId: string;
  status: HitlAskStatus;
  choice?: string;
  values: Record<string, unknown>;
  comment?: string;
  answeredAt: string;
}

export interface HitlAskCard {
  requestId: string;
  title: string;
  sourceAgent: string;
  urgency: HitlUrgency;
  timeoutSec: number;
  body: Record<string, unknown>;
  response: HitlResponseSpec;
  createdAt: number;
  expiresAt: number;
}

export interface HitlPresentRequest {
  cardId?: string;
  title: string;
  sourceAgent?: string;
  status?: HitlPresentStatus;
  urgency?: HitlUrgency;
  dismissible?: boolean;
  body?: Record<string, unknown>;
}

export interface HitlPresentCard {
  cardId: string;
  title: string;
  sourceAgent: string;
  status: HitlPresentStatus;
  urgency: HitlUrgency;
  dismissible: boolean;
  body: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

export interface QuietHoursConfig {
  enabled: boolean;
  startHhmm: string;
  endHhmm: string;
}

export interface NotificationSettings {
  notificationsMuted: boolean;
  quietHours?: QuietHoursConfig | null;
  autoRoutingPaused?: boolean;
  osNotifyOnHitlAsk?: boolean;
  osNotifyOnAcpPermission?: boolean;
  osNotifyOnAcpComplete?: boolean;
  osNotifyOnlyWhenUnfocused?: boolean;
}

export type OsNotificationPermissionState = 'granted' | 'denied' | 'prompt' | 'unknown';

export interface OsNotificationPermissionInfo {
  state: OsNotificationPermissionState;
  pluginAvailable: boolean;
  platform: string;
  detail?: string | null;
}

export interface OsNotificationTestResult {
  sent: boolean;
  permissionState: OsNotificationPermissionState;
  error?: string | null;
}

export type AcpRouteStatus = 'pending' | 'delivered' | 'dedup_skipped' | 'failed';

export interface AcpRoutingHistoryEntry {
  id: string;
  ruleId: string;
  ruleName: string;
  topic: string;
  sourceWidgetId?: string | null;
  targetSessionId: string;
  targetSessionLabel?: string | null;
  dedupKey?: string | null;
  renderedPromptPreview: string;
  status: AcpRouteStatus;
  errorMessage?: string | null;
  routedAt: number;
}

export interface AcpRouteDispatchEvent {
  historyId: string;
  ruleId: string;
  ruleName: string;
  topic: string;
  sourceWidgetId?: string | null;
  targetSessionId: string;
  dedupKey?: string | null;
  renderedPrompt: string;
  isTest: boolean;
  routedAt: number;
}

export interface NotificationHistoryEntry {
  id: string;
  ruleId: string;
  ruleName: string;
  topic: string;
  title: string;
  body: string;
  highlightWidgetId?: string | null;
  summonEdge?: EdgeDirection | null;
  payloadPreview?: string | null;
  read: boolean;
  isTest: boolean;
  firedAt: number;
}

export interface NotificationTriggerEvent {
  historyId: string;
  ruleId: string;
  ruleName: string;
  topic: string;
  title: string;
  body: string;
  osNotification?: OsNotificationAction | null;
  highlightWidgetId?: string | null;
  summonEdge?: EdgeDirection | null;
  payloadPreview?: string | null;
  isTest: boolean;
  firedAt: number;
}

export interface TopicSummary {
  topic: string;
  sampleCount: number;
  lastTs: number;
}

export interface HitlAskSubmission {
  requestId: string;
  status: HitlAskStatus;
  choice?: string;
  values?: Record<string, unknown>;
  comment?: string;
}

export interface HitlInboxSnapshot {
  pendingAsks: HitlAskCard[];
  ephemeralCards: HitlPresentCard[];
  pendingAskCount: number;
  totalCount: number;
  hasAttention: boolean;
}

export type CardAiStreamEventKind =
  | 'started'
  | 'thoughtChunk'
  | 'textChunk'
  | 'toolCall'
  | 'permissionApproved'
  | 'completed'
  | 'cancelled'
  | 'error';

export interface WidgetAiStreamEvent {
  runId: string;
  widgetId: string;
  actionId: string;
  label: string;
  cwd: string;
  kind: CardAiStreamEventKind;
  text?: string;
  title?: string;
  status?: string;
  structured?: unknown;
  stopReason?: string;
  resultTopic?: string | null;
  resultTarget?: string | null;
  backfilledState?: Record<string, unknown> | null;
  publishedEvent?: BusEvent | null;
  message?: string;
}

export interface StartWidgetAiActionResp {
  runId: string;
  widgetId: string;
  actionId: string;
  label: string;
  cwd: string;
}

export type AcpSessionStatus = 'idle' | 'running' | 'waiting' | 'done' | 'error';
export type AcpPermissionMode = 'ask' | 'auto_session' | 'read_only';
export type AcpPermissionDecision = 'allow_once' | 'allow_session' | 'reject';

export interface AcpPermissionOption {
  optionId: string;
  name: string;
  kind: string;
}

export interface AcpDispatchSource {
  kind: string;
  sessionId?: string | null;
  label?: string | null;
}

export interface AcpModelOption {
  modelId: string;
  name: string;
  description?: string | null;
}

export type AcpTimelineItem =
  | { id: string; kind: 'user'; text: string; ts: number }
  | { id: string; kind: 'thought'; text: string; ts: number }
  | {
      id: string;
      kind: 'tool';
      toolCallId?: string | null;
      title: string;
      status: string;
      toolKind?: string | null;
      detail?: string | null;
      ts: number;
    }
  | { id: string; kind: 'assistant'; text: string; ts: number }
  | {
      id: string;
      kind: 'permission';
      requestId: string;
      title: string;
      toolKind?: string | null;
      rawInputSummary?: string | null;
      options: AcpPermissionOption[];
      resolution?: AcpPermissionDecision | null;
      ts: number;
    }
  | {
      id: string;
      kind: 'error';
      summary: string;
      hint: string;
      detail: string;
      ts: number;
    };
export interface AcpSessionCardRecord {
  sessionId: string;
  canvasId: string;
  title: string;
  engine: string;
  command?: string | null;
  args?: string[];
  cwd: string;
  remoteSessionId?: string | null;
  model?: string | null;
  systemPrompt?: string | null;
  parentSessionId?: string | null;
  archived?: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
  visible: boolean;
  zIndex: number;
  pinned?: boolean;
  status: AcpSessionStatus;
  lastError?: string | null;
  modelId?: string | null;
  availableModels?: AcpModelOption[];
  modelSwitchSupported?: boolean;
  permissionMode?: AcpPermissionMode;
  timeline?: AcpTimelineItem[];
  archivedAt?: number | null;
  createdAt: number;
  updatedAt: number;
}

export type AcpTimelineMessageKind =
  | 'user'
  | 'assistant'
  | 'thought'
  | 'tool'
  | 'permission'
  | 'error';

export interface AcpTimelineEntry {
  id: string;
  seq: number;
  kind: AcpTimelineMessageKind;
  text?: string | null;
  toolCallId?: string | null;
  title?: string | null;
  status?: string | null;
  toolKind?: string | null;
  detail?: string | null;
  rawInput?: unknown;
  rawOutput?: unknown;
  locations?: string[];
  requestId?: string | null;
  options?: AcpPermissionOption[];
  decision?: AcpPermissionDecision | null;
  errorSummary?: string | null;
  promptId?: string | null;
  source?: AcpDispatchSource | null;
  ts: number;
}

export interface AcpMcpSessionSummary {
  sessionId: string;
  canvasId: string;
  canvasName: string;
  isCurrentCanvas: boolean;
  title: string;
  engine: string;
  model: string | null;
  cwd: string;
  remoteSessionId: string | null;
  status: AcpSessionStatus;
  archived: boolean;
  lastUserPrompt: string | null;
  lastAssistantSummary: string | null;
  messageCount: number;
  updatedAt: number;
}

export interface AcpListResult {
  activeCanvasId: string;
  activeCanvasName: string;
  count: number;
  sessions: AcpMcpSessionSummary[];
}

export interface AcpPendingPermissionInfo {
  requestId: string;
  toolCallId?: string | null;
  title: string;
  toolKind?: string | null;
  rawInput?: unknown;
  options: AcpPermissionOption[];
  ts: number;
}

export interface AcpReadTimelineMessage {
  id: string;
  seq: number;
  kind: AcpTimelineMessageKind;
  role: string;
  text?: string | null;
  toolCallId?: string | null;
  toolKind?: string | null;
  title?: string | null;
  status?: string | null;
  summary?: string | null;
  input?: unknown;
  output?: unknown;
  detail?: string | null;
  locations?: string[];
  requestId?: string | null;
  decision?: AcpPermissionDecision | null;
  options?: AcpPermissionOption[];
  source?: AcpDispatchSource | null;
  ts: number;
}

export interface AcpReadResult {
  sessionId: string;
  canvasId: string;
  canvasName: string;
  isCurrentCanvas: boolean;
  title: string;
  engine: string;
  model: string | null;
  cwd: string;
  remoteSessionId: string | null;
  status: AcpSessionStatus;
  lastError: string | null;
  archived: boolean;
  includeToolCalls: boolean;
  totalMessages: number;
  truncated: boolean;
  pendingPermissions: AcpPendingPermissionInfo[];
  messages: AcpReadTimelineMessage[];
  createdAt: number;
  updatedAt: number;
}
