import type {
  AcpDispatchSource,
  AcpModelOption,
  AcpPermissionDecision,
  AcpPermissionMode,
  AcpPermissionOption,
  AcpPromptAttachment,
  AcpPromptCapabilities,
  AcpSessionCardRecord,
  AcpSessionStatus,
  AcpThoughtLevelOption,
  AcpTimelineItem as ProtocolAcpTimelineItem,
  CanvasInfo,
} from '../../generated/protocol';
import type { ResolvedLocale } from '../../i18n';
import { ACP_DRAWER_SESSION_ID } from '../cardGeometry';

export { ACP_DRAWER_SESSION_ID };

export const ACP_OBSERVER_SESSION_PREFIX = 'acp-observer-';

export function isAcpObserverSessionId(sessionId: string | null | undefined): boolean {
  return typeof sessionId === 'string' && sessionId.trim().startsWith(ACP_OBSERVER_SESSION_PREFIX);
}

export type AcpObserverRuntimeStatus = 'idle' | 'observing' | 'updating' | 'paused' | 'error';

export const DEFAULT_ACP_CARD_WIDTH = 360;
export const DEFAULT_ACP_CARD_HEIGHT = 440;
export const ACP_TIMELINE_PAGE_LIMIT = 80;
export const MAX_RECENT_ACP_CWDS = 15;

export const ACP_ENGINE_IDS = ['claude', 'codex', 'agy', 'opencode', 'dsh'] as const;
export type AcpEngineId = (typeof ACP_ENGINE_IDS)[number] | 'custom';

export interface AcpEngineMeta {
  id: AcpEngineId;
  label: string;
  shortLabel: string;
  toneClass: string;
}

export interface FormatCompactCwdOptions {
  maxLength?: number;
  preferFullWhenFits?: boolean;
}

export interface CompactCwdDisplay {
  full: string;
  compact: string;
  prefix: string;
  leaf: string;
}

export interface AcpStatusMeta {
  status: AcpSessionStatus;
  label: string;
  isAttention: boolean;
  isRunning: boolean;
  isUnread?: boolean;
}

export interface FriendlyAcpError {
  summary: string;
  hint: string;
  technicalDetail: string;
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

export type AcpStreamEventPayload = {
  sessionId: string;
  engine?: string;
  seq?: number;
  ts?: number;
} & (
  | {
      kind: 'userPrompt';
      promptId?: string;
      text: string;
      source?: AcpDispatchSource | null;
      sourceLabel?: string | null;
      source_label?: string | null;
      attachments?: AcpPromptAttachment[];
    }
  | { kind: 'queueUpdated'; queuedPrompts: AcpQueuedPromptItem[] }
  | { kind: 'textChunk'; text: string }
  | { kind: 'thoughtChunk'; text: string }
  | {
      kind: 'toolCall';
      toolCallId?: string;
      title: string;
      status: string;
      toolKind?: string;
      detail?: string;
      rawInput?: unknown;
      rawOutput?: unknown;
      locations?: string[];
    }
  | { kind: 'modelUpdated'; model: string }
  | { kind: 'titleUpdated'; title: string }
  | {
      kind: 'permissionRequest';
      requestId: string;
      toolCallId?: string;
      title: string;
      toolKind?: string;
      rawInput?: unknown;
      options: AcpPermissionOption[];
    }
  | { kind: 'permissionApproved'; title: string }
  | {
      kind: 'permissionResolved';
      requestId: string;
      decision: AcpPermissionDecision;
      title: string;
    }
  | { kind: 'turnFinished'; stop_reason?: string; stopReason?: string }
  | {
      kind: 'sessionMetaUpdated';
      remoteSessionId?: string;
      modelId?: string;
      availableModels?: AcpModelOption[];
      modelSwitchSupported?: boolean;
      thoughtLevel?: string | null;
      availableThoughtLevels?: AcpThoughtLevelOption[];
      thoughtLevelSwitchSupported?: boolean;
      permissionMode?: AcpPermissionMode;
      modeId?: string;
      promptCapabilities?: AcpPromptCapabilities | null;
      autoDeliverArtifacts?: boolean;
      observerPaused?: boolean;
    }
  | {
      kind: 'observerStatusChanged';
      status: AcpObserverRuntimeStatus;
      paused?: boolean;
      updateCount?: number | null;
      lastObservedSeq?: number | null;
      engine?: string | null;
      model?: string | null;
      message?: string | null;
    }
  | { kind: 'statusChanged'; status: AcpSessionStatus; message?: string | null }
  | { kind: 'error'; message: string }
);

export type AcpTimelineItem =
  | {
      id: string;
      kind: 'user';
      promptId?: string;
      text: string;
      source?: AcpDispatchSource | null;
      sourceLabel?: string;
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
      locations?: string[];
      ts: number;
    }
  | { id: string; kind: 'assistant'; text: string; ts: number }
  | {
      id: string;
      kind: 'permission';
      requestId: string;
      toolCallId?: string | null;
      title: string;
      toolKind?: string | null;
      rawInput?: unknown;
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

export type { ProtocolAcpTimelineItem };

export interface AcpSessionRuntimeState {
  status: AcpSessionStatus;
  lastError: string | null;
  hasUnreadReply?: boolean;
  observerStatus?: AcpObserverRuntimeStatus;
  observerUpdateCount?: number;
  observerLastObservedSeq?: number;
  observerEngine?: string | null;
  observerModel?: string | null;
  observerLastError?: string | null;
  items: AcpTimelineItem[];
  queuedPrompts: string[];
  queuedPromptSources?: Array<AcpDispatchSource | null>;
  queuedPromptAttachments?: Array<AcpPromptAttachment[] | null>;
  hydratedSeq?: number;
  nextSeq: number;
  totalTimelineCount?: number;
  hasMoreHistory?: boolean;
  oldestTimelineSeq?: number | null;
  loadingEarlierHistory?: boolean;
}

export interface AcpTimelineHistoryMeta {
  totalTimelineCount?: number | null;
  hasMoreHistory?: boolean | null;
  oldestTimelineSeq?: number | null;
}

export type AcpProcessEntry =
  | {
      id: string;
      kind: 'thought';
      text: string;
      lineCount: number;
      preview: string;
      ts: number;
    }
  | Extract<AcpTimelineItem, { kind: 'tool' }>
  | Extract<AcpTimelineItem, { kind: 'assistant' }>
  | Extract<AcpTimelineItem, { kind: 'permission' }>;

export interface AcpProcessGroupBlock {
  id: string;
  kind: 'process_group';
  entries: AcpProcessEntry[];
  thoughtCount: number;
  toolCount: number;
  noteCount: number;
  resolvedPermissionCount: number;
  failedToolCount: number;
  summaryText: string;
  activePreview: string | null;
  isRunning: boolean;
  hasFailure: boolean;
  ts: number;
}

export interface GroupTimelineItemsOptions {
  /**
   * When true, a trailing `process_group` at the end of the timeline with no subsequent
   * final assistant reply, error, or pending permission is marked `isRunning: true`.
   */
  isSessionRunning?: boolean;
}

export type AcpDisplayBlock =
  | Extract<AcpTimelineItem, { kind: 'user' }>
  | { id: string; kind: 'assistant'; text: string; ts: number }
  | AcpProcessGroupBlock
  | Extract<AcpTimelineItem, { kind: 'permission' }>
  | Extract<AcpTimelineItem, { kind: 'error' }>;

export interface SortAcpSessionsOptions {
  canvasId?: string;
  includeArchived?: boolean;
  excludeSessionId?: string;
}

export interface BuildAcpListSnapshotParams {
  sessions: readonly AcpSessionCardRecord[];
  runtimeById: Readonly<Record<string, AcpSessionRuntimeState>>;
  canvases: readonly CanvasInfo[];
  activeCanvasId: string;
  canvasId?: string;
  includeArchived?: boolean;
  excludeSessionId?: string;
  locale?: ResolvedLocale;
}

export interface BuildAcpReadSnapshotParams {
  session: AcpSessionCardRecord;
  runtime: AcpSessionRuntimeState | undefined;
  canvases: readonly CanvasInfo[];
  activeCanvasId: string;
  limit?: number;
  includeToolCalls?: boolean;
  locale?: ResolvedLocale;
}
