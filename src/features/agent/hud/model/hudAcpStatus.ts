import {
  ACP_DRAWER_SESSION_ID,
  type AcpSessionCardRecord,
  type AcpSessionStatus,
  type AcpTimelineItem,
  type CanvasInfo,
} from '@contracts';
import type { AcpRuntimeTimelineItem } from '../../timeline/model/acp-timeline/types';
import { getCurrentLocale, getDictionary, resolveCanvasDisplayName, type ResolvedLocale } from '@shared/i18n';
import { stripInjectedAcpPromptContext } from '../../model/agentConfig';
import { isActiveVisibleAcpSession } from '../../lineage/model/acpLineage';
import {
  deriveDefaultAcpCardTitle,
  extractCwdName,
  formatFriendlyAcpError,
  getAcpEngineMeta,
  getAcpStatusMeta,
  getPendingPermissions,
  isAcpObserverSessionId,
  summarizeAcpPreviewText,
  type AcpEngineMeta,
  type AcpSessionRuntimeState,
  type AcpStatusMeta,
} from '../../timeline/model/acpSessionTimeline';

export type HudAcpScope = 'all' | 'current';

export type HudAcpUrgencyTier = 'attention' | 'error' | 'unread_done' | 'running' | 'idle';

const URGENCY_TIER_RANK: Record<HudAcpUrgencyTier, number> = {
  attention: 0,
  error: 1,
  unread_done: 2,
  running: 3,
  idle: 4,
};

export interface HudAcpStatusCounts {
  needsAttentionCount: number;
  errorCount: number;
  runningCount: number;
  unreadDoneCount: number;
  idleCount: number;
  totalCount: number;
  hasActiveOrPending: boolean;
}

export interface HudAcpSessionItem {
  session: AcpSessionCardRecord;
  sessionId: string;
  canvasId: string;
  canvasName: string;
  isCurrentCanvas: boolean;
  title: string;
  engineMeta: AcpEngineMeta;
  effectiveStatus: AcpSessionStatus;
  statusMeta: AcpStatusMeta;
  urgencyTier: HudAcpUrgencyTier;
  pendingPermissionCount: number;
  isUnreadDone: boolean;
  summary: string;
  updatedAt: number;
}

export interface BuildHudAcpStatusSummaryParams {
  sessions: readonly AcpSessionCardRecord[];
  runtimeById: Readonly<Record<string, AcpSessionRuntimeState | undefined>>;
  canvases: readonly CanvasInfo[];
  activeCanvasId: string;
  scope?: HudAcpScope;
  locale?: ResolvedLocale;
}

export interface HudAcpStatusSummary {
  scope: HudAcpScope;
  allCounts: HudAcpStatusCounts;
  currentCounts: HudAcpStatusCounts;
  counts: HudAcpStatusCounts;
  items: HudAcpSessionItem[];
  urgentOrRunningItems: HudAcpSessionItem[];
  idleItems: HudAcpSessionItem[];
}

export function isHudTrackableAcpSession(
  session: Pick<AcpSessionCardRecord, 'sessionId' | 'visible' | 'archived' | 'archivedAt'>,
): boolean {
  const sid = session.sessionId?.trim();
  if (!sid || sid === ACP_DRAWER_SESSION_ID || isAcpObserverSessionId(sid)) {
    return false;
  }
  return isActiveVisibleAcpSession(session);
}

function resolvePendingPermissionCount(
  session: AcpSessionCardRecord,
  runtime: AcpSessionRuntimeState | undefined,
): number {
  if (runtime) {
    return getPendingPermissions(runtime).length;
  }
  const items = session.timeline ?? [];
  let count = 0;
  for (const item of items) {
    if (item.kind === 'permission' && !item.resolution) {
      count += 1;
    }
  }
  return count;
}

function resolvePendingPermissionTitle(
  session: AcpSessionCardRecord,
  runtime: AcpSessionRuntimeState | undefined,
): string | null {
  if (runtime) {
    const pending = getPendingPermissions(runtime);
    return pending[0]?.title?.trim() || null;
  }
  const items = session.timeline ?? [];
  for (const item of items) {
    if (item.kind === 'permission' && !item.resolution && item.title.trim()) {
      return item.title.trim();
    }
  }
  return null;
}

function resolveUrgencyTier(
  effectiveStatus: AcpSessionStatus,
  pendingPermissionCount: number,
  isUnreadDone: boolean,
): HudAcpUrgencyTier {
  if (pendingPermissionCount > 0 || effectiveStatus === 'waiting') {
    return 'attention';
  }
  if (effectiveStatus === 'error') {
    return 'error';
  }
  if (isUnreadDone) {
    return 'unread_done';
  }
  if (effectiveStatus === 'running') {
    return 'running';
  }
  return 'idle';
}

function extractSessionSummary(
  session: AcpSessionCardRecord,
  runtime: AcpSessionRuntimeState | undefined,
  effectiveStatus: AcpSessionStatus,
  pendingPermissionCount: number,
  statusMeta: AcpStatusMeta,
  locale: ResolvedLocale,
): string {
  const hudCopy = getDictionary(locale).hudAcpStatus;
  const items: readonly (AcpTimelineItem | AcpRuntimeTimelineItem)[] = runtime?.items ?? session.timeline ?? [];

  if (pendingPermissionCount > 0) {
    const permTitle = resolvePendingPermissionTitle(session, runtime);
    const compact = permTitle ? summarizeAcpPreviewText(permTitle, 68) : null;
    return compact ? hudCopy.permissionSummaryPrefix(compact) : statusMeta.label;
  }

  if (effectiveStatus === 'error') {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const item = items[i];
      if (item.kind === 'error' && item.summary.trim()) {
        return summarizeAcpPreviewText(item.summary, 76) ?? statusMeta.label;
      }
    }
    const rawErr = runtime?.lastError ?? session.lastError ?? '';
    if (rawErr.trim()) {
      const friendly = formatFriendlyAcpError(rawErr, locale);
      return summarizeAcpPreviewText(friendly.summary, 76) ?? statusMeta.label;
    }
    return statusMeta.label;
  }

  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item.kind === 'assistant' && item.text.trim()) {
      const preview = summarizeAcpPreviewText(item.text, 80);
      if (preview) return preview;
    }
    if (item.kind === 'tool' && item.title.trim()) {
      const preview = summarizeAcpPreviewText(item.title, 64);
      if (preview) return hudCopy.toolSummaryPrefix(preview);
    }
    if (item.kind === 'thought' && item.text.trim()) {
      const preview = summarizeAcpPreviewText(item.text, 72);
      if (preview) return preview;
    }
    if (item.kind === 'user' && item.text.trim()) {
      const cleaned = stripInjectedAcpPromptContext(item.text);
      const preview = summarizeAcpPreviewText(cleaned || item.text, 72);
      if (preview) return preview;
    }
  }

  const cwdName = extractCwdName(session.cwd);
  return cwdName ? `${cwdName} · ${hudCopy.emptySummaryFallback}` : hudCopy.emptySummaryFallback;
}

function buildEmptyCounts(): HudAcpStatusCounts {
  return {
    needsAttentionCount: 0,
    errorCount: 0,
    runningCount: 0,
    unreadDoneCount: 0,
    idleCount: 0,
    totalCount: 0,
    hasActiveOrPending: false,
  };
}

function accumulateCounts(target: HudAcpStatusCounts, tier: HudAcpUrgencyTier): void {
  target.totalCount += 1;
  switch (tier) {
    case 'attention':
      target.needsAttentionCount += 1;
      target.hasActiveOrPending = true;
      break;
    case 'error':
      target.errorCount += 1;
      target.hasActiveOrPending = true;
      break;
    case 'unread_done':
      target.unreadDoneCount += 1;
      target.hasActiveOrPending = true;
      break;
    case 'running':
      target.runningCount += 1;
      target.hasActiveOrPending = true;
      break;
    case 'idle':
    default:
      target.idleCount += 1;
      break;
  }
}

export function compareHudAcpItems(a: HudAcpSessionItem, b: HudAcpSessionItem): number {
  const rankDiff = URGENCY_TIER_RANK[a.urgencyTier] - URGENCY_TIER_RANK[b.urgencyTier];
  if (rankDiff !== 0) return rankDiff;
  if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
  return a.sessionId.localeCompare(b.sessionId);
}

export function resolveHudAcpClickOpenFocus(modifiers: {
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
}): boolean {
  return Boolean(modifiers.shiftKey || modifiers.metaKey || modifiers.ctrlKey);
}

/**
 * Pure selector building cross-canvas HUD capsule counts and urgency-sorted
 * dropdown entries without subscribing to streaming timeline text deltas.
 */
export function buildHudAcpStatusSummary({
  sessions,
  runtimeById,
  canvases,
  activeCanvasId,
  scope = 'all',
  locale = getCurrentLocale(),
}: BuildHudAcpStatusSummaryParams): HudAcpStatusSummary {
  const canvasById = new Map<string, CanvasInfo>();
  for (const canvas of canvases) {
    canvasById.set(canvas.id, canvas);
  }

  const allCounts = buildEmptyCounts();
  const currentCounts = buildEmptyCounts();
  const allItems: HudAcpSessionItem[] = [];

  for (const session of sessions) {
    if (!isHudTrackableAcpSession(session)) continue;

    const runtime = runtimeById[session.sessionId];
    const effectiveStatus: AcpSessionStatus = runtime?.status ?? session.status ?? 'idle';
    const pendingPermissionCount = resolvePendingPermissionCount(session, runtime);
    const hasPendingPermission = pendingPermissionCount > 0;
    const isUnreadDone = effectiveStatus === 'done' && Boolean(runtime?.hasUnreadReply);
    const urgencyTier = resolveUrgencyTier(effectiveStatus, pendingPermissionCount, isUnreadDone);
    const statusMeta = getAcpStatusMeta(effectiveStatus, hasPendingPermission, locale, isUnreadDone);

    const canvasId = session.canvasId || 'default';
    const canvasInfo = canvasById.get(canvasId);
    const canvasName = canvasInfo ? resolveCanvasDisplayName(canvasInfo, locale) : canvasId;
    const isCurrentCanvas = canvasId === activeCanvasId;
    const title = session.title?.trim() || deriveDefaultAcpCardTitle(session.engine, session.cwd, locale);
    const engineMeta = getAcpEngineMeta(session.engine, locale);
    const items = runtime?.items ?? session.timeline ?? [];
    const lastItemTs = items.length > 0 ? items[items.length - 1].ts : 0;
    const updatedAt = Math.max(session.updatedAt ?? 0, lastItemTs);
    const summary = extractSessionSummary(
      session,
      runtime,
      effectiveStatus,
      pendingPermissionCount,
      statusMeta,
      locale,
    );

    accumulateCounts(allCounts, urgencyTier);
    if (isCurrentCanvas) {
      accumulateCounts(currentCounts, urgencyTier);
    }

    allItems.push({
      session,
      sessionId: session.sessionId,
      canvasId,
      canvasName,
      isCurrentCanvas,
      title,
      engineMeta,
      effectiveStatus,
      statusMeta,
      urgencyTier,
      pendingPermissionCount,
      isUnreadDone,
      summary,
      updatedAt,
    });
  }

  const scopedItems =
    scope === 'current' ? allItems.filter((item) => item.isCurrentCanvas) : allItems;
  scopedItems.sort(compareHudAcpItems);

  const urgentOrRunningItems: HudAcpSessionItem[] = [];
  const idleItems: HudAcpSessionItem[] = [];
  for (const item of scopedItems) {
    if (item.urgencyTier === 'idle') {
      idleItems.push(item);
    } else {
      urgentOrRunningItems.push(item);
    }
  }

  return {
    scope,
    allCounts,
    currentCounts,
    counts: scope === 'current' ? currentCounts : allCounts,
    items: scopedItems,
    urgentOrRunningItems,
    idleItems,
  };
}
