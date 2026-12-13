import type {
  AcpDispatchSource,
  AcpPermissionDecision,
  AcpPermissionOption,
  AcpPromptAttachment,
  AcpSessionCardRecord,
  AcpSessionStatus,
  AcpTimelineItem as ProtocolAcpTimelineItem,
  CanvasInfo,
} from '@contracts';
import type { ResolvedLocale } from '@shared/i18n';
import {
  ACP_DRAWER_SESSION_ID,
  ACP_ENGINE_IDS,
  ACP_OBSERVER_SESSION_PREFIX,
  DEFAULT_ACP_CARD_HEIGHT,
  DEFAULT_ACP_CARD_WIDTH,
  isAcpObserverSessionId,
  type AcpEngineId,
  type AcpEngineMeta,
  type AcpObserverRuntimeStatus,
  type AcpQueuedPromptItem,
  type AcpSessionRuntimeState,
  type AcpStreamEventPayload,
  type AcpTimelineHistoryMeta,
  type AcpTimelineItem,
} from '@shared/lib/acpPrimitives';

export {
  ACP_DRAWER_SESSION_ID,
  ACP_ENGINE_IDS,
  ACP_OBSERVER_SESSION_PREFIX,
  DEFAULT_ACP_CARD_HEIGHT,
  DEFAULT_ACP_CARD_WIDTH,
  isAcpObserverSessionId,
};
export type {
  AcpEngineId,
  AcpEngineMeta,
  AcpObserverRuntimeStatus,
  AcpQueuedPromptItem,
  AcpSessionRuntimeState,
  AcpStreamEventPayload,
  AcpTimelineHistoryMeta,
  AcpTimelineItem,
};

export const ACP_TIMELINE_PAGE_LIMIT = 80;
export const MAX_RECENT_ACP_CWDS = 15;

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

export type { ProtocolAcpTimelineItem };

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
  | Extract<AcpTimelineItem, { kind: 'permission' }>;

export interface AcpProcessGroupBlock {
  id: string;
  kind: 'process_group';
  entries: AcpProcessEntry[];
  thoughtCount: number;
  toolCount: number;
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
