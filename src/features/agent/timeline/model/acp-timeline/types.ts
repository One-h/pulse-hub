import type {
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
  type AcpRuntimeTimelineItem,
  type AcpSessionRuntimeState,
  type AcpStreamEventPayload,
  type AcpTimelineHistoryMeta,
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
  AcpRuntimeTimelineItem,
  AcpSessionRuntimeState,
  AcpStreamEventPayload,
  AcpTimelineHistoryMeta,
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
  | Extract<AcpRuntimeTimelineItem, { kind: 'tool' }>
  | Extract<AcpRuntimeTimelineItem, { kind: 'permission' }>;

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
  | Extract<AcpRuntimeTimelineItem, { kind: 'user' }>
  | { id: string; kind: 'assistant'; text: string; ts: number }
  | AcpProcessGroupBlock
  | Extract<AcpRuntimeTimelineItem, { kind: 'permission' }>
  | Extract<AcpRuntimeTimelineItem, { kind: 'error' }>;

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
