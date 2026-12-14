import type {
  AcpListResult,
  AcpMcpSessionSummary,
  AcpPendingPermissionInfo,
  AcpReadResult,
  AcpReadTimelineMessage,
  AcpSessionCardRecord,
  AcpSessionStatus,
  AcpSessionTimelineSnapshot,
  AcpTimelineEntry,
  AcpTimelinePage,
  CanvasInfo,
} from '@contracts';
import { getCurrentLocale, resolveCanvasDisplayName, type ResolvedLocale } from '@shared/i18n';
import { stripInjectedAcpPromptContext } from '../../../model/agentConfig';
import {
  formatFriendlyAcpError,
  summarizeAcpPreviewText,
  summarizeRawInput,
} from './metadata';
import type {
  AcpRuntimeTimelineItem,
  AcpSessionRuntimeState,
  AcpTimelineHistoryMeta,
  BuildAcpListSnapshotParams,
  BuildAcpReadSnapshotParams,
  SortAcpSessionsOptions,
} from './types';

export function createInitialAcpRuntimeState(
  status: AcpSessionStatus = 'idle',
  lastError: string | null = null,
  initialItems: AcpRuntimeTimelineItem[] = [],
  historyMeta?: AcpTimelineHistoryMeta,
): AcpSessionRuntimeState {
  const totalCount =
    typeof historyMeta?.totalTimelineCount === 'number'
      ? Math.max(historyMeta.totalTimelineCount, initialItems.length)
      : undefined;
  const hasMore =
    typeof historyMeta?.hasMoreHistory === 'boolean' ? historyMeta.hasMoreHistory : undefined;
  const oldestSeq =
    historyMeta?.oldestTimelineSeq !== undefined ? historyMeta.oldestTimelineSeq : undefined;
  return {
    status,
    lastError,
    items: initialItems,
    queuedPrompts: [],
    nextSeq: initialItems.length + 1,
    ...(totalCount !== undefined ? { totalTimelineCount: totalCount } : {}),
    ...(hasMore !== undefined ? { hasMoreHistory: hasMore } : {}),
    ...(oldestSeq !== undefined ? { oldestTimelineSeq: oldestSeq } : {}),
  };
}

export function hydrateRuntimeFromSnapshot(
  snapshot: AcpSessionTimelineSnapshot,
  locale: ResolvedLocale = getCurrentLocale(),
): AcpSessionRuntimeState {
  const items: AcpRuntimeTimelineItem[] = snapshot.items.map((item) => {
    switch (item.kind) {
      case 'user':
        return {
          id: item.id,
          kind: 'user',
          ...(item.promptId ? { promptId: item.promptId } : {}),
          text: item.text,
          ...(item.source ? { source: item.source } : {}),
          ...(item.attachments && item.attachments.length > 0
            ? { attachments: item.attachments }
            : {}),
          ts: item.ts,
        };
      case 'thought':
        return { id: item.id, kind: 'thought', text: item.text, ts: item.ts };
      case 'tool':
        return {
          id: item.id,
          kind: 'tool',
          ...(item.toolCallId ? { toolCallId: item.toolCallId } : {}),
          title: item.title,
          status: item.status,
          ...(item.toolKind ? { toolKind: item.toolKind } : {}),
          ...(item.detail ? { detail: item.detail } : {}),
          ...(item.rawInput !== undefined ? { rawInput: item.rawInput } : {}),
          ...(item.rawOutput !== undefined ? { rawOutput: item.rawOutput } : {}),
          ts: item.ts,
        };
      case 'assistant':
        return { id: item.id, kind: 'assistant', text: item.text, ts: item.ts };
      case 'permission':
        return {
          id: item.id,
          kind: 'permission',
          requestId: item.requestId,
          title: item.title,
          ...(item.toolKind ? { toolKind: item.toolKind } : {}),
          ...(item.rawInput !== undefined
            ? { rawInputSummary: summarizeRawInput(item.rawInput) }
            : {}),
          options: item.options ?? [],
          ...(item.resolution ? { resolution: item.resolution } : {}),
          ts: item.ts,
        };
      case 'error': {
        const friendly = formatFriendlyAcpError(item.message, locale);
        return {
          id: item.id,
          kind: 'error',
          summary: friendly.summary,
          hint: friendly.hint,
          detail: friendly.technicalDetail,
          ts: item.ts,
        };
      }
    }
  });
  const queuedPrompts = snapshot.queuedPrompts.map((q) => q.text);
  const queuedSources = snapshot.queuedPrompts.map((q) => q.source ?? null);
  const queuedAttachments = snapshot.queuedPrompts.map((q) =>
    q.attachments && q.attachments.length > 0 ? q.attachments : null,
  );
  return {
    status: snapshot.status,
    lastError: snapshot.lastError ?? null,
    items,
    queuedPrompts,
    ...(queuedSources.some(Boolean) ? { queuedPromptSources: queuedSources } : {}),
    ...(queuedAttachments.some(Boolean) ? { queuedPromptAttachments: queuedAttachments } : {}),
    hydratedSeq: snapshot.lastSeq,
    nextSeq: items.length + 1,
    totalTimelineCount:
      typeof snapshot.totalTimelineCount === 'number'
        ? Math.max(snapshot.totalTimelineCount, items.length)
        : items.length,
    hasMoreHistory: Boolean(snapshot.hasMoreHistory),
    oldestTimelineSeq: snapshot.oldestTimelineSeq ?? null,
    loadingEarlierHistory: false,
  };
}

export function timelineEntryToUiItem(
  entry: AcpTimelineEntry,
  locale: ResolvedLocale = getCurrentLocale(),
): AcpRuntimeTimelineItem {
  switch (entry.kind) {
    case 'user':
      return {
        id: entry.id,
        kind: 'user',
        ...(entry.promptId ? { promptId: entry.promptId } : {}),
        text: entry.text ?? '',
        ...(entry.source ? { source: entry.source } : {}),
        ...(entry.attachments && entry.attachments.length > 0
          ? { attachments: entry.attachments }
          : {}),
        ts: entry.ts,
      };
    case 'thought':
      return {
        id: entry.id,
        kind: 'thought',
        text: entry.text ?? '',
        ts: entry.ts,
      };
    case 'tool':
      return {
        id: entry.id,
        kind: 'tool',
        ...(entry.toolCallId ? { toolCallId: entry.toolCallId } : {}),
        title: entry.title ?? 'tool',
        status: entry.status ?? 'completed',
        ...(entry.toolKind ? { toolKind: entry.toolKind } : {}),
        ...(entry.detail ? { detail: entry.detail } : {}),
        ...(entry.rawInput !== undefined ? { rawInput: entry.rawInput } : {}),
        ...(entry.rawOutput !== undefined ? { rawOutput: entry.rawOutput } : {}),
        ...(entry.locations && entry.locations.length > 0 ? { locations: entry.locations } : {}),
        ts: entry.ts,
      };
    case 'assistant':
      return {
        id: entry.id,
        kind: 'assistant',
        text: entry.text ?? '',
        ts: entry.ts,
      };
    case 'permission':
      return {
        id: entry.id,
        kind: 'permission',
        requestId: entry.requestId ?? entry.id,
        ...(entry.toolCallId ? { toolCallId: entry.toolCallId } : {}),
        title: entry.title ?? '',
        ...(entry.toolKind ? { toolKind: entry.toolKind } : {}),
        ...(entry.rawInput !== undefined
          ? { rawInput: entry.rawInput, rawInputSummary: summarizeRawInput(entry.rawInput) }
          : {}),
        options: entry.options ?? [],
        ...(entry.decision ? { resolution: entry.decision } : {}),
        ts: entry.ts,
      };
    case 'error': {
      const rawMessage = entry.detail ?? entry.text ?? entry.errorSummary ?? '';
      const friendly = formatFriendlyAcpError(rawMessage, locale);
      return {
        id: entry.id,
        kind: 'error',
        summary: friendly.summary,
        hint: friendly.hint,
        detail: friendly.technicalDetail,
        ts: entry.ts,
      };
    }
  }
}

export function prependEarlierTimelinePage(
  prev: AcpSessionRuntimeState,
  page: AcpTimelinePage,
  locale: ResolvedLocale = getCurrentLocale(),
): AcpSessionRuntimeState {
  const existingIds = new Set(prev.items.map((item) => item.id));
  const prepended: AcpRuntimeTimelineItem[] = [];
  for (const entry of page.entries ?? []) {
    const uiItem = timelineEntryToUiItem(entry, locale);
    if (!existingIds.has(uiItem.id)) {
      existingIds.add(uiItem.id);
      prepended.push(uiItem);
    }
  }
  const mergedItems = prepended.length > 0 ? [...prepended, ...prev.items] : prev.items;
  const nextTotal = Math.max(page.totalCount, mergedItems.length);
  return {
    ...prev,
    items: mergedItems,
    nextSeq: Math.max(prev.nextSeq, mergedItems.length + 1),
    totalTimelineCount: nextTotal,
    hasMoreHistory: page.hasMore,
    oldestTimelineSeq: page.oldestSeq ?? prev.oldestTimelineSeq ?? null,
    loadingEarlierHistory: false,
  };
}

export function sortAcpSessionsByCanvasPriority(
  sessions: readonly AcpSessionCardRecord[],
  activeCanvasId: string,
  options: SortAcpSessionsOptions = {},
): AcpSessionCardRecord[] {
  const filterCanvasId = options.canvasId?.trim() || null;
  const includeArchived = Boolean(options.includeArchived);
  const excludeSessionId = options.excludeSessionId?.trim() || null;

  return sessions
    .filter((s) => {
      if (excludeSessionId && s.sessionId === excludeSessionId) return false;
      if (!includeArchived && (s.archived || s.archivedAt != null)) return false;
      if (filterCanvasId && s.canvasId !== filterCanvasId) return false;
      return true;
    })
    .slice()
    .sort((a, b) => {
      const aCur = a.canvasId === activeCanvasId ? 1 : 0;
      const bCur = b.canvasId === activeCanvasId ? 1 : 0;
      if (bCur !== aCur) return bCur - aCur;
      const bUpdatedAt = b.updatedAt ?? 0;
      const aUpdatedAt = a.updatedAt ?? 0;
      if (bUpdatedAt !== aUpdatedAt) return bUpdatedAt - aUpdatedAt;
      return a.sessionId.localeCompare(b.sessionId);
    });
}

export function buildAcpListSnapshot(params: BuildAcpListSnapshotParams): AcpListResult {
  const locale = params.locale ?? getCurrentLocale();
  const canvasMap = new Map<string, CanvasInfo>();
  for (const c of params.canvases) {
    canvasMap.set(c.id, c);
  }
  const activeCanvasInfo = canvasMap.get(params.activeCanvasId);
  const activeCanvasName = activeCanvasInfo
    ? resolveCanvasDisplayName(activeCanvasInfo, locale)
    : params.activeCanvasId;

  const sorted = sortAcpSessionsByCanvasPriority(params.sessions, params.activeCanvasId, {
    canvasId: params.canvasId,
    includeArchived: params.includeArchived,
    excludeSessionId: params.excludeSessionId,
  });

  const summaries: AcpMcpSessionSummary[] = sorted.map((rec) => {
    const rt = params.runtimeById[rec.sessionId];
    const items = rt?.items ?? [];
    const lastUser = [...items].reverse().find((i) => i.kind === 'user');
    const lastReply = [...items]
      .reverse()
      .find((i) => i.kind === 'assistant' || i.kind === 'error');
    const lastItemTs = items.length > 0 ? items[items.length - 1].ts : 0;
    const recCanvasId = rec.canvasId ?? 'default';
    const cInfo = canvasMap.get(recCanvasId);
    const canvasName = cInfo ? resolveCanvasDisplayName(cInfo, locale) : recCanvasId;

    return {
      sessionId: rec.sessionId,
      canvasId: recCanvasId,
      canvasName,
      isCurrentCanvas: recCanvasId === params.activeCanvasId,
      title: rec.title,
      engine: rec.engine,
      model: rec.modelId ?? rec.model ?? null,
      cwd: rec.cwd,
      remoteSessionId: rec.remoteSessionId ?? null,
      status: rt?.status ?? rec.status ?? 'idle',
      archived: Boolean(rec.archived || rec.archivedAt != null),
      autoDeliverArtifacts: Boolean(rec.autoDeliverArtifacts),
      lastUserPrompt: lastUser
        ? summarizeAcpPreviewText(stripInjectedAcpPromptContext(lastUser.text), 160)
        : null,
      lastAssistantSummary: lastReply
        ? summarizeAcpPreviewText(
            lastReply.kind === 'assistant' ? lastReply.text : lastReply.summary,
            200,
          )
        : null,
      messageCount: items.length,
      updatedAt: Math.max(rec.updatedAt ?? 0, lastItemTs),
    };
  });

  summaries.sort((a, b) => {
    if (a.isCurrentCanvas !== b.isCurrentCanvas) {
      return b.isCurrentCanvas ? 1 : -1;
    }
    if (b.updatedAt !== a.updatedAt) {
      return b.updatedAt - a.updatedAt;
    }
    return a.sessionId.localeCompare(b.sessionId);
  });

  return {
    activeCanvasId: params.activeCanvasId,
    activeCanvasName,
    count: summaries.length,
    sessions: summaries,
  };
}

export function buildAcpReadSnapshot(params: BuildAcpReadSnapshotParams): AcpReadResult {
  const { session, runtime } = params;
  const locale = params.locale ?? getCurrentLocale();
  const limit = Math.min(200, Math.max(1, Math.floor(params.limit ?? 30)));
  const includeToolCalls = Boolean(params.includeToolCalls);
  const resolvedCanvasId = session.canvasId ?? 'default';
  const canvasInfo = params.canvases.find((c) => c.id === resolvedCanvasId);
  const canvasName = canvasInfo
    ? resolveCanvasDisplayName(canvasInfo, locale)
    : resolvedCanvasId;

  const items = runtime?.items ?? [];
  const totalMessages = items.length;
  const truncated = totalMessages > limit;
  const tail = items.slice(Math.max(0, totalMessages - limit));

  const pendingPermissions: AcpPendingPermissionInfo[] = items
    .filter(
      (item): item is Extract<AcpRuntimeTimelineItem, { kind: 'permission' }> =>
        item.kind === 'permission' && !item.resolution,
    )
    .map((item) => ({
      requestId: item.requestId,
      toolCallId: item.toolCallId ?? null,
      title: item.title,
      toolKind: item.toolKind ?? null,
      rawInput: item.rawInput,
      options: item.options ?? [],
      ts: item.ts,
    }));

  const startSeq = Math.max(1, totalMessages - tail.length + 1);
  const messages: AcpReadTimelineMessage[] = tail.map((item, idx) => {
    const seq = startSeq + idx;
    switch (item.kind) {
      case 'user':
        return {
          id: item.id,
          seq,
          kind: 'user',
          role: 'user',
          text: stripInjectedAcpPromptContext(item.text),
          ts: item.ts,
        };
      case 'thought':
        return {
          id: item.id,
          seq,
          kind: 'thought',
          role: 'thought',
          text: item.text,
          ts: item.ts,
        };
      case 'assistant':
        return {
          id: item.id,
          seq,
          kind: 'assistant',
          role: 'assistant',
          text: item.text,
          ts: item.ts,
        };
      case 'tool': {
        const prefix = item.toolKind?.trim() || 'tool';
        const status = item.status?.trim() || 'running';
        const oneLineDetail = item.detail ? summarizeAcpPreviewText(item.detail, 100) : null;
        const summary = oneLineDetail
          ? `[${prefix}] ${item.title} (${status}) — ${oneLineDetail}`
          : `[${prefix}] ${item.title} (${status})`;
        return {
          id: item.id,
          seq,
          kind: 'tool',
          role: 'tool',
          toolCallId: item.toolCallId ?? null,
          toolKind: item.toolKind ?? null,
          title: item.title,
          status,
          summary,
          ...(includeToolCalls
            ? {
                input: item.rawInput,
                output: item.rawOutput,
                detail: item.detail ?? null,
                locations: item.locations ?? [],
              }
            : {}),
          ts: item.ts,
        };
      }
      case 'permission': {
        const status = item.resolution ? 'resolved' : 'pending';
        const summary = item.resolution
          ? `[permission] ${item.title} (${item.resolution})`
          : `[permission] ${item.title} (pending)`;
        return {
          id: item.id,
          seq,
          kind: 'permission',
          role: 'permission',
          requestId: item.requestId,
          toolCallId: item.toolCallId ?? null,
          toolKind: item.toolKind ?? null,
          title: item.title,
          status,
          summary,
          decision: item.resolution ?? null,
          options: !item.resolution || includeToolCalls ? (item.options ?? []) : [],
          ...(includeToolCalls ? { input: item.rawInput } : {}),
          ts: item.ts,
        };
      }
      case 'error':
        return {
          id: item.id,
          seq,
          kind: 'error',
          role: 'error',
          text: item.detail,
          summary: summarizeAcpPreviewText(item.summary, 200),
          status: 'error',
          ...(includeToolCalls ? { detail: item.detail } : {}),
          ts: item.ts,
        };
    }
  });

  const lastItemTs = items.length > 0 ? items[items.length - 1].ts : 0;
  const sessionCanvasId = session.canvasId ?? 'default';
  return {
    sessionId: session.sessionId,
    canvasId: sessionCanvasId,
    canvasName,
    isCurrentCanvas: sessionCanvasId === params.activeCanvasId,
    title: session.title,
    engine: session.engine,
    model: session.modelId ?? session.model ?? null,
    cwd: session.cwd,
    remoteSessionId: session.remoteSessionId ?? null,
    status: runtime?.status ?? session.status ?? 'idle',
    lastError: runtime?.lastError ?? session.lastError ?? null,
    archived: Boolean(session.archived || session.archivedAt != null),
    autoDeliverArtifacts: Boolean(session.autoDeliverArtifacts),
    includeToolCalls,
    totalMessages,
    truncated,
    pendingPermissions,
    messages,
    createdAt: session.createdAt ?? 0,
    updatedAt: Math.max(session.updatedAt ?? 0, lastItemTs),
  };
}
