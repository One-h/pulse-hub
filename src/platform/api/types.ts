import type {
  AcpAttachmentKind,
  AcpDispatchSource,
  AcpModelOption,
  AcpPermissionDecision,
  AcpPermissionMode,
  AcpPermissionOption,
  AcpPromptAttachment,
  AcpSessionStatus,
  AcpThoughtLevelOption,
  AcpTimelineItem,
  BusEvent,
  CanvasLayoutItem,
  CascadeArtifactsPolicy,
  DesktopSettings,
  EdgeDirection,
  WidgetConfigRecord,
  WidgetPackage,
  WidgetStateRecord,
} from '@contracts';

export interface RuntimeInfoDto {
  baseUrl: string;
  wsUrl: string;
  mcpUrl: string;
  token: string;
}

export interface HotkeyRuntimeStatusDto {
  registered: boolean;
  shortcut: string;
  error?: string | null;
}

export interface EdgeHotkeysStatusDto {
  left: HotkeyRuntimeStatusDto;
  right: HotkeyRuntimeStatusDto;
  top: HotkeyRuntimeStatusDto;
  bottom: HotkeyRuntimeStatusDto;
}

export interface DesktopStateDto {
  settings: DesktopSettings;
  hotkeyRegistered: boolean;
  hotkeyError?: string | null;
  edgeHotkeys?: EdgeHotkeysStatusDto;
  activeEdge?: EdgeDirection | null;
  windowHidden: boolean;
}

export interface EdgeDrawerResizeDto {
  edge: EdgeDirection;
  sizePercent: number;
  innerWidth: number;
  innerHeight: number;
}

export interface WidgetBundleDto {
  package: WidgetPackage;
  state?: WidgetStateRecord | null;
  layout?: CanvasLayoutItem | null;
  config?: WidgetConfigRecord | null;
  allowAiRead?: boolean;
}

export interface AutoLayoutCanvasResult {
  widgets: CanvasLayoutItem[];
  acpSessions: CanvasLayoutItem[];
}

export interface ActionExecutionResult {
  widgetId: string;
  actionId: string;
  label: string;
  status: number;
  ok: boolean;
  response: unknown;
}

export interface ExportedMediaFileResult {
  path: string;
  filename: string;
  sizeBytes: number;
}

export interface StartWidgetAiActionArgs {
  widgetId: string;
  actionId: string;
  confirmed: boolean;
  payload?: unknown;
  currentState?: unknown;
  agentCommand?: string | null;
  agentArgs?: string[];
}

export interface StartWidgetAiActionResp {
  runId: string;
  widgetId: string;
  actionId: string;
  label: string;
  cwd: string;
}

export interface AdoptWidgetAiActionArgs {
  widgetId: string;
  actionId: string;
  cwd: string;
  text: string;
  structured?: unknown;
  currentState?: unknown;
}

export interface AiActionBackfillOutcome {
  backfilledState?: Record<string, unknown> | null;
  publishedEvent?: BusEvent | null;
}

export interface DetectedAcpAgentDto {
  id: string;
  label: string;
  command: string;
  args: string[];
  installed: boolean;
}

export interface AcpStatusDto {
  connected: boolean;
  command?: string | null;
  sessionId?: string | null;
  mcpUrl: string;
  permissionMode: AcpPermissionMode;
}

export interface AcpConnectArgs {
  sessionId?: string | null;
  command: string;
  args?: string[];
  cwd?: string | null;
  permissionMode?: AcpPermissionMode | null;
}

export interface AcpCreateSessionArgs {
  sessionId?: string | null;
  canvasId?: string | null;
  title?: string | null;
  engine: string;
  command?: string | null;
  args?: string[];
  cwd: string;
  systemPrompt?: string | null;
  modelId?: string | null;
  thoughtLevel?: string | null;
  permissionMode?: AcpPermissionMode | null;
  autoDeliverArtifacts?: boolean | null;
  x?: number | null;
  y?: number | null;
  w?: number | null;
  h?: number | null;
  zIndex?: number | null;
  pinned?: boolean | null;
}

export interface AcpUpdateSessionLayoutArgs {
  sessionId: string;
  canvasId?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  visible?: boolean | null;
  zIndex?: number | null;
  pinned?: boolean | null;
}

export interface AcpUpdateSessionConfigArgs {
  sessionId: string;
  title?: string | null;
  engine?: string | null;
  cwd?: string | null;
  command?: string | null;
  args?: string[] | null;
  systemPrompt?: string | null;
  clearSystemPrompt?: boolean | null;
  pinned?: boolean | null;
  autoDeliverArtifacts?: boolean | null;
  observerPaused?: boolean | null;
}

export interface AcpEnsureDrawerArgs {
  canvasId?: string | null;
  engine?: string | null;
  title?: string | null;
  cwd?: string | null;
  permissionMode?: AcpPermissionMode | null;
  modelId?: string | null;
  systemPrompt?: string | null;
  autoDeliverArtifacts?: boolean | null;
}

export interface AcpRespondPermissionArgs {
  sessionId: string;
  requestId: string;
  decision: AcpPermissionDecision;
}

export interface AcpSetSessionModelArgs {
  sessionId: string;
  modelId: string;
}

export interface AcpModelSetResult {
  supported: boolean;
  appliedLive: boolean;
  currentModelId?: string | null;
  message?: string | null;
}

export interface AcpSetSessionThoughtLevelArgs {
  sessionId: string;
  thoughtLevel: string;
}

export interface AcpSetPermissionModeArgs {
  sessionId: string;
  permissionMode: AcpPermissionMode;
}

export interface AcpSyncSessionTimelineArgs {
  sessionId: string;
  timeline: AcpTimelineItem[];
}

export interface AcpListTimelinePageArgs {
  sessionId: string;
  beforeSeq?: number | null;
  limit?: number | null;
}

export interface AcpArchiveSessionArgs {
  sessionId: string;
  timeline?: AcpTimelineItem[] | null;
  cascadeArtifacts?: CascadeArtifactsPolicy | null;
}

export interface AcpRestoreSessionArgs {
  sessionId: string;
  fallbackCanvasId?: string | null;
}

export interface AcpPickDirectoryArgs {
  defaultPath?: string | null;
  title?: string | null;
}

export interface AcpPickAttachmentsArgs {
  sessionId: string;
  defaultPath?: string | null;
  title?: string | null;
}

export interface AcpPrepareAttachmentPathsArgs {
  sessionId: string;
  paths: string[];
}

export interface AcpSaveInlineAttachmentArgs {
  sessionId: string;
  name: string;
  mimeType: string;
  base64Data: string;
  kind?: AcpAttachmentKind | null;
}

export interface AcpReadAttachmentPreviewArgs {
  path: string;
}

export interface AcpProbeEngineCapabilitiesArgs {
  engine: string;
  cwd?: string | null;
}

export interface AcpEngineCapabilitiesProbeDto {
  engine: string;
  availableModels?: AcpModelOption[];
  currentModelId?: string | null;
  availableThoughtLevels?: AcpThoughtLevelOption[];
  currentThoughtLevel?: string | null;
}

export interface AcpRecentCwdArgs {
  cwd: string;
}

export interface AcpAutoResumeNotice {
  count: number;
  sessionIds: string[];
}

export interface AcpQueuedPromptItem {
  id: string;
  text: string;
  source?: AcpDispatchSource | null;
  attachments?: AcpPromptAttachment[];
}

export type AcpTimelineSnapshotItem =
  | {
      id: string;
      kind: 'user';
      promptId?: string | null;
      text: string;
      source?: AcpDispatchSource | null;
      attachments?: AcpPromptAttachment[];
      ts: number;
    }
  | { id: string; kind: 'thought'; text: string; ts: number }
  | {
      id: string;
      kind: 'tool';
      toolCallId?: string | null;
      title: string;
      status: string;
      toolKind?: string | null;
      detail?: string | null;
      rawInput?: unknown;
      rawOutput?: unknown;
      ts: number;
    }
  | { id: string; kind: 'assistant'; text: string; ts: number }
  | {
      id: string;
      kind: 'permission';
      requestId: string;
      title: string;
      toolKind?: string | null;
      rawInput?: unknown;
      options: AcpPermissionOption[];
      resolution?: AcpPermissionDecision | null;
      ts: number;
    }
  | { id: string; kind: 'error'; message: string; ts: number };

export interface AcpSessionTimelineSnapshot {
  sessionId: string;
  status: AcpSessionStatus;
  lastError?: string | null;
  items: AcpTimelineSnapshotItem[];
  queuedPrompts: AcpQueuedPromptItem[];
  lastSeq: number;
  totalTimelineCount?: number;
  hasMoreHistory?: boolean;
  oldestTimelineSeq?: number | null;
}

export interface AcpObserverSessionStatusSnapshot {
  sessionId: string;
  status: string;
  paused?: boolean;
  lastError?: string | null;
  updatedAt?: number | null;
}

export interface ArtifactGraphReadArgs {
  artifactId: string;
  branchId?: string | null;
  upToSeq?: number | null;
}

export interface ArtifactGraphForkArgs {
  artifactId: string;
  fromBranch: string;
  fromSeq: number;
  focusNodeId?: string | null;
  title: string;
  engine?: string | null;
  prompt?: string;
  cwd?: string | null;
}

export interface ArtifactRichHistoryMetaArgs {
  artifactId: string;
}

export interface ArtifactRichStepReadArgs {
  artifactId: string;
  upToSeq?: number | null;
}
