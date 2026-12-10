// Synced with schemas/*.schema.json exported from crates/widget-pkg

export interface RouteToAcpSessionAction {
  enabled: boolean;
  targetSessionId: string;
  promptTemplate: string;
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

export interface AcpThoughtLevelOption {
  value: string;
  name: string;
  description?: string | null;
}

export interface AcpThoughtLevelSetResult {
  supported: boolean;
  appliedLive: boolean;
  currentThoughtLevel?: string | null;
  message?: string | null;
}

export interface AcpPromptCapabilities {
  image: boolean;
  audio: boolean;
  embeddedContext: boolean;
}

export type AcpAttachmentKind = 'image' | 'file';

export interface AcpPromptAttachment {
  id: string;
  kind: AcpAttachmentKind;
  name: string;
  mimeType: string;
  sizeBytes: number;
  path?: string | null;
  width?: number | null;
  height?: number | null;
}

export type AcpTimelineItem =
  | { id: string; kind: 'user'; text: string; attachments?: AcpPromptAttachment[]; ts: number }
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
  thoughtLevel?: string | null;
  availableThoughtLevels?: AcpThoughtLevelOption[];
  thoughtLevelSwitchSupported?: boolean;
  permissionMode?: AcpPermissionMode;
  autoDeliverArtifacts?: boolean;
  observerPaused?: boolean;
  promptCapabilities?: AcpPromptCapabilities | null;
  timeline?: AcpTimelineItem[];
  totalTimelineCount?: number | null;
  hasMoreHistory?: boolean | null;
  oldestTimelineSeq?: number | null;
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
  attachments?: AcpPromptAttachment[];
  ts: number;
}

export interface AcpTimelinePage {
  sessionId: string;
  entries: AcpTimelineEntry[];
  totalCount: number;
  hasMore: boolean;
  oldestSeq?: number | null;
  newestSeq?: number | null;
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
  autoDeliverArtifacts: boolean;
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
  attachments?: AcpPromptAttachment[];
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
  autoDeliverArtifacts: boolean;
  includeToolCalls: boolean;
  totalMessages: number;
  truncated: boolean;
  pendingPermissions: AcpPendingPermissionInfo[];
  messages: AcpReadTimelineMessage[];
  createdAt: number;
  updatedAt: number;
}
