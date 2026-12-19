import type {
  AcpArchiveBatchArgs,
  AcpArchiveBatchResult,
  AcpArchiveSessionArgs,
  AcpCreateSessionArgs,
  AcpEnsureDrawerArgs,
  AcpListTimelinePageArgs,
  AcpModelSetResult,
  AcpPermissionDecision,
  AcpPermissionMode,
  AcpPromptAttachment,
  AcpQueuedPromptItem,
  AcpRespondPermissionArgs,
  AcpRestoreSessionArgs,
  AcpSaveInlineAttachmentArgs,
  AcpSendOutcome,
  AcpSessionCardRecord,
  AcpSessionStatus,
  AcpSessionTimelineSnapshot,
  AcpSetPermissionModeArgs,
  AcpSetSessionModelArgs,
  AcpSetSessionThoughtLevelArgs,
  AcpSyncSessionTimelineArgs,
  AcpThoughtLevelSetResult,
  AcpTimelineEntry,
  AcpTimelineItemRecord,
  AcpTimelinePage,
  AcpUpdateSessionConfigArgs,
  AcpUpdateSessionLayoutArgs,
  CascadeArtifactsPolicy,
  WidgetPackage,
} from '@contracts';
import { HOST_EVENT_NAMES } from '@platform/api/transport';
import { getDictionary, resolveWidgetName } from '@shared/i18n';
import {
  applyPreviewConfigPatch,
  buildPreviewRestoredSession,
  buildPreviewSessionCardRecord,
  emitPreviewPermissionDecision,
  emitPreviewPermissionModeChange,
  hasSavedPreviewDrawerSession,
  hydratePreviewSessionDefaults,
  loadPreviewDrawerSession,
  loadPreviewRecentCwds,
  loadPreviewSessions,
  savePreviewDrawerSession,
  savePreviewRecentCwds,
  savePreviewSessions,
  schedulePreviewAcpTurn,
  toDispatchedPulseEvent,
} from './acpPreviewRuntime';
import {
  loadPreviewBundles,
  loadPreviewCanvases,
  loadPreviewLayoutsByCanvas,
  PREVIEW_CUSTOM_WIDGETS_KEY,
  removePreviewCustomPackage,
  savePreviewLayoutsByCanvas,
  upsertPreviewCustomPackage,
} from './browserPreview';
import {
  emitPreviewBusEvent,
  emitPreviewHostEvent,
  registerPreviewAcpEventHook,
} from './previewEventBridge';
import {
  isPreviewAcpObserverSessionId,
  PREVIEW_ACP_DRAWER_SESSION_ID,
  previewDeriveDefaultAcpCardTitle,
  previewGetDefaultPromptCapabilities,
  previewGetEngineModelPreset,
  previewNormalizeAcpEngineId,
  type PreviewAcpStreamEventPayload,
  type PreviewAcpTimelineItem,
} from './previewHelpers';
import { registerPreviewAcpRouteHandler } from './previewNotificationHandlers';
import { previewTaskZoneIdForSession } from './previewClusterLayout';

const PREVIEW_ZONES_BY_CANVAS_KEY = 'pulse-hub:preview:zones-by-canvas';

const PREVIEW_ACP_ATTACHMENT_THUMBS_KEY = 'pulse-hub:preview:acp-attachment-thumbs';
const MAX_RECENT_CWDS = 15;

interface PreviewQueuedPromptItem extends AcpQueuedPromptItem {
  sourceLabel?: string | null;
}

interface PreviewTurnRuntime {
  status: AcpSessionStatus;
  queued: PreviewQueuedPromptItem[];
  pendingPermissions: Array<{ requestId: string; title: string }>;
  timers: number[];
  cancelled: boolean;
  suppressAutoQueue: boolean;
  forceSwitching: boolean;
  autoTitled: boolean;
  manuallyRenamed: boolean;
}

const turnRuntimes = new Map<string, PreviewTurnRuntime>();
let promptSeq = 0;

function nextPromptId(): string {
  return `p-${Date.now().toString(36)}-${++promptSeq}`;
}

function getOrInitRuntime(sessionId: string, initialStatus: AcpSessionStatus = 'idle'): PreviewTurnRuntime {
  let rt = turnRuntimes.get(sessionId);
  if (!rt) {
    rt = {
      status: initialStatus,
      queued: [],
      pendingPermissions: [],
      timers: [],
      cancelled: false,
      suppressAutoQueue: false,
      forceSwitching: false,
      autoTitled: false,
      manuallyRenamed: false,
    };
    turnRuntimes.set(sessionId, rt);
  }
  return rt;
}

function clearTimers(sessionId: string): void {
  const rt = turnRuntimes.get(sessionId);
  if (!rt) return;
  for (const id of rt.timers) {
    window.clearTimeout(id);
  }
  rt.timers = [];
}

function findSessionRecord(sessionId: string): AcpSessionCardRecord | null {
  if (sessionId === PREVIEW_ACP_DRAWER_SESSION_ID) {
    return loadPreviewDrawerSession('claude', '~/workspace/pulse-hub', 'ask', 'default', false);
  }
  return loadPreviewSessions().find((s) => s.sessionId === sessionId) ?? null;
}

function updateSessionRecord(
  sessionId: string,
  updater: (rec: AcpSessionCardRecord) => AcpSessionCardRecord,
): AcpSessionCardRecord | null {
  if (sessionId === PREVIEW_ACP_DRAWER_SESSION_ID) {
    const cur = loadPreviewDrawerSession('claude', '~/workspace/pulse-hub', 'ask', 'default', false);
    const next = { ...updater(cur), sessionId: PREVIEW_ACP_DRAWER_SESSION_ID, visible: false };
    savePreviewDrawerSession(next);
    return next;
  }
  const all = loadPreviewSessions();
  let updated: AcpSessionCardRecord | null = null;
  const nextList = all.map((rec) => {
    if (rec.sessionId !== sessionId) return rec;
    updated = updater(rec);
    return updated;
  });
  if (updated) {
    savePreviewSessions(nextList);
  }
  return updated;
}

function recordRecentCwd(cwd: string): string[] {
  const clean = cwd.trim();
  const prev = loadPreviewRecentCwds();
  if (!clean) return prev;
  const next = [clean, ...prev.filter((c) => c !== clean)].slice(0, MAX_RECENT_CWDS);
  savePreviewRecentCwds(next);
  return next;
}

function toTimelineRecordItems(items: readonly PreviewAcpTimelineItem[]): AcpTimelineItemRecord[] {
  return items.map((item) => {
    switch (item.kind) {
      case 'user':
        return {
          id: item.id,
          kind: 'user',
          text: item.text,
          promptId: item.promptId ?? null,
          source: item.source ?? null,
          sourceLabel: item.sourceLabel ?? null,
          attachments: item.attachments,
          ts: item.ts,
        };
      case 'thought':
        return { id: item.id, kind: 'thought', text: item.text, ts: item.ts };
      case 'assistant':
        return { id: item.id, kind: 'assistant', text: item.text, ts: item.ts };
      case 'tool':
        return {
          id: item.id,
          kind: 'tool',
          title: item.title,
          status: item.status,
          toolCallId: item.toolCallId ?? null,
          toolKind: item.toolKind ?? null,
          detail: item.detail ?? null,
          rawInput: item.rawInput,
          rawOutput: item.rawOutput,
          ts: item.ts,
        };
      case 'permission':
        return {
          id: item.id,
          kind: 'permission',
          requestId: item.requestId,
          title: item.title,
          toolKind: item.toolKind ?? null,
          rawInput: item.rawInput,
          options: item.options ?? [],
          resolution: item.resolution ?? null,
          ts: item.ts,
        };
      case 'error':
        return {
          id: item.id,
          kind: 'error',
          message: item.summary ?? '',
          ts: item.ts,
        };
    }
  });
}

function appendTimelineFromStreamEvent(ev: PreviewAcpStreamEventPayload): void {
  const sid = ev.sessionId;
  const rt = getOrInitRuntime(sid);
  const now = ev.ts ?? Date.now();

  if (ev.kind === 'userPrompt') {
    rt.status = 'running';
  } else if (ev.kind === 'permissionRequest') {
    rt.pendingPermissions.push({ requestId: ev.requestId, title: ev.title });
    rt.status = 'waiting';
  } else if (ev.kind === 'permissionResolved') {
    rt.pendingPermissions = rt.pendingPermissions.filter((p) => p.requestId !== ev.requestId);
  } else if (ev.kind === 'turnFinished') {
    const reason = (ev.stopReason ?? ev.stop_reason ?? '').trim().toLowerCase();
    rt.status = reason === 'cancelled' || reason === 'canceled' ? 'idle' : 'done';
  } else if (ev.kind === 'statusChanged') {
    rt.status = ev.status;
  } else if (ev.kind === 'error') {
    rt.status = 'error';
  }

  updateSessionRecord(sid, (rec) => {
    const items = [...(rec.timeline ?? [])] as PreviewAcpTimelineItem[];
    if (ev.kind === 'userPrompt') {
      const cleanLabel = (ev.sourceLabel ?? ev.source_label ?? '').trim();
      items.push({
        id: `u-${items.length + 1}`,
        kind: 'user',
        ...(ev.promptId ? { promptId: ev.promptId } : {}),
        text: ev.text,
        ...(ev.source ? { source: ev.source } : {}),
        ...(cleanLabel ? { sourceLabel: cleanLabel } : {}),
        ...(ev.attachments && ev.attachments.length > 0 ? { attachments: ev.attachments } : {}),
        ts: now,
      });
    } else if (ev.kind === 'thoughtChunk') {
      const last = items[items.length - 1];
      if (last && last.kind === 'thought') {
        items[items.length - 1] = { ...last, text: last.text + ev.text };
      } else {
        items.push({ id: `th-${items.length + 1}`, kind: 'thought', text: ev.text, ts: now });
      }
    } else if (ev.kind === 'textChunk') {
      const last = items[items.length - 1];
      if (last && last.kind === 'assistant') {
        items[items.length - 1] = { ...last, text: last.text + ev.text };
      } else {
        items.push({ id: `as-${items.length + 1}`, kind: 'assistant', text: ev.text, ts: now });
      }
    } else if (ev.kind === 'toolCall') {
      const idx = ev.toolCallId
        ? items.findIndex((it) => it.kind === 'tool' && it.toolCallId === ev.toolCallId)
        : -1;
      const toolItem: PreviewAcpTimelineItem = {
        id: idx >= 0 ? items[idx].id : `tc-${items.length + 1}`,
        kind: 'tool',
        toolCallId: ev.toolCallId ?? null,
        title: ev.title,
        status: ev.status,
        toolKind: ev.toolKind ?? null,
        detail: ev.detail ?? null,
        rawInput: ev.rawInput,
        rawOutput: ev.rawOutput,
        locations: ev.locations,
        ts: now,
      };
      if (idx >= 0) items[idx] = toolItem;
      else items.push(toolItem);
    } else if (ev.kind === 'permissionRequest') {
      items.push({
        id: `pm-${ev.requestId}`,
        kind: 'permission',
        requestId: ev.requestId,
        toolCallId: ev.toolCallId ?? null,
        title: ev.title,
        toolKind: ev.toolKind ?? null,
        rawInput: ev.rawInput,
        options: ev.options,
        resolution: null,
        ts: now,
      });
    } else if (ev.kind === 'permissionResolved') {
      for (let i = 0; i < items.length; i += 1) {
        const it = items[i];
        if (it.kind === 'permission' && it.requestId === ev.requestId) {
          items[i] = { ...it, resolution: ev.decision };
        }
      }
    }
    return {
      ...rec,
      status: rt.status,
      timeline: items as unknown as AcpSessionCardRecord['timeline'],
      updatedAt: now,
    };
  });
}

function pushStreamEvent(ev: PreviewAcpStreamEventPayload): void {
  appendTimelineFromStreamEvent(ev);
  emitPreviewHostEvent(HOST_EVENT_NAMES.acpEvent, ev);

  const sid = ev.sessionId;
  if (
    ev.kind === 'userPrompt' &&
    ev.source &&
    (ev.source.kind === 'acp_spawn' || ev.source.kind === 'acp_send')
  ) {
    const rec = findSessionRecord(sid);
    emitPreviewBusEvent(
      toDispatchedPulseEvent(sid, rec?.canvasId ?? 'default', ev.source.kind, ev.source.sessionId),
    );
  }

  const rt = getOrInitRuntime(sid);
  if (ev.kind === 'turnFinished') {
    const reason = (ev.stopReason ?? ev.stop_reason ?? '').trim().toLowerCase();
    const cancelled = reason === 'cancelled' || reason === 'canceled';
    if (!cancelled && !rt.suppressAutoQueue && rt.pendingPermissions.length === 0 && rt.queued.length > 0) {
      const nextItem = rt.queued.shift()!;
      emitPreviewHostEvent(HOST_EVENT_NAMES.acpEvent, {
        sessionId: sid,
        kind: 'queueUpdated',
        queuedPrompts: toPublicQueuedPrompts(rt.queued),
      });
      startImmediateTurn(
        sid,
        nextItem.text,
        nextItem.attachments,
        nextItem.source ?? null,
        nextItem.sourceLabel ?? null,
      );
    } else if (rt.suppressAutoQueue) {
      rt.suppressAutoQueue = false;
    }
  }
}

function toPublicQueuedPrompts(items: readonly PreviewQueuedPromptItem[]): AcpQueuedPromptItem[] {
  return items.map(({ id, text, source, attachments }) => ({
    id,
    text,
    source: source ?? null,
    ...(attachments && attachments.length > 0 ? { attachments } : {}),
  }));
}

registerPreviewAcpEventHook((ev) => {
  pushStreamEvent(ev as PreviewAcpStreamEventPayload);
});

function startImmediateTurn(
  sessionId: string,
  text: string,
  attachments?: AcpPromptAttachment[],
  source?: AcpQueuedPromptItem['source'],
  sourceLabel?: string | null,
): void {
  const rt = getOrInitRuntime(sessionId);
  rt.cancelled = false;
  rt.suppressAutoQueue = false;
  rt.status = 'running';
  const rec = findSessionRecord(sessionId);
  const promptId = nextPromptId();

  pushStreamEvent({
    sessionId,
    kind: 'userPrompt',
    promptId,
    text,
    source: source ?? null,
    sourceLabel: sourceLabel ?? null,
    attachments,
  });

  clearTimers(sessionId);
  rt.timers = schedulePreviewAcpTurn({
    sessionId,
    text,
    attachments,
    record: rec,
    pushEvent: pushStreamEvent,
    isCancelled: () => rt.cancelled,
  });
}

function loadCustomWidgets(): WidgetPackage[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(PREVIEW_CUSTOM_WIDGETS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as WidgetPackage[]) : [];
  } catch {
    return [];
  }
}

function applyArtifactCascade(sessionId: string, policy: CascadeArtifactsPolicy): string[] {
  if (policy === 'keep') return [];
  const pkgs = loadCustomWidgets();
  const linked = pkgs.filter((p) => {
    const art = p.manifest.artifact;
    if (!art || art.sourceSessionId?.trim() !== sessionId) return false;
    return policy === 'delete' ? true : !(art.archivedAt != null && art.archivedAt > 0);
  });
  if (linked.length === 0) return [];
  const layouts = loadPreviewLayoutsByCanvas();
  const nextLayouts = { ...layouts };
  const affectedIds: string[] = [];

  for (const pkg of linked) {
    const wid = pkg.manifest.id;
    affectedIds.push(wid);
    if (policy === 'delete') {
      removePreviewCustomPackage(wid);
      for (const cid of Object.keys(nextLayouts)) {
        nextLayouts[cid] = (nextLayouts[cid] ?? []).filter((item) => item.widgetId !== wid);
      }
    } else if (policy === 'archive' && pkg.manifest.artifact) {
      const sourceCanvasId =
        Object.entries(nextLayouts).find(([, list]) =>
          list.some((item) => item.widgetId === wid && item.visible !== false),
        )?.[0] ?? 'default';
      upsertPreviewCustomPackage({
        ...pkg,
        manifest: {
          ...pkg.manifest,
          artifact: {
            ...pkg.manifest.artifact,
            archivedAt: Date.now(),
            archivedFromCanvasId: sourceCanvasId,
          },
        },
      });
      for (const cid of Object.keys(nextLayouts)) {
        nextLayouts[cid] = (nextLayouts[cid] ?? []).map((item) =>
          item.widgetId === wid ? { ...item, visible: false } : item,
        );
      }
    }
  }
  savePreviewLayoutsByCanvas(nextLayouts);
  return affectedIds;
}

registerPreviewAcpRouteHandler(async (dispatch) => {
  const rec = findSessionRecord(dispatch.targetSessionId);
  if (!rec || !rec.visible) {
    return { ok: false, error: 'Target session not found or not visible' };
  }
  let sourceLabel = dispatch.ruleName;
  if (dispatch.ruleId.startsWith('artifact-fb:')) {
    const matchedWidget = dispatch.sourceWidgetId
      ? loadPreviewBundles().find((b) => b.package.manifest.id === dispatch.sourceWidgetId)
      : undefined;
    const monitorTitle = matchedWidget
      ? resolveWidgetName(matchedWidget.package.manifest)
      : dispatch.ruleName;
    sourceLabel = getDictionary().artifactCard.live.feedbackTimelineSourceLabel(monitorTitle);
  }
  const rt = getOrInitRuntime(rec.sessionId, rec.status);
  const label = rec.title?.trim() || previewDeriveDefaultAcpCardTitle(rec.engine, rec.cwd);
  if (rt.status === 'running') {
    rt.queued.push({
      id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      text: dispatch.renderedPrompt,
      source: { kind: 'notification_rule', label: dispatch.ruleName },
      sourceLabel,
    });
    emitPreviewHostEvent(HOST_EVENT_NAMES.acpEvent, {
      sessionId: rec.sessionId,
      kind: 'queueUpdated',
      queuedPrompts: toPublicQueuedPrompts(rt.queued),
    });
  } else {
    startImmediateTurn(
      rec.sessionId,
      dispatch.renderedPrompt,
      undefined,
      { kind: 'notification_rule', label: dispatch.ruleName },
      sourceLabel,
    );
  }
  return { ok: true, sessionLabel: label };
});

export function previewAcpListSessions(canvasId?: string | null): AcpSessionCardRecord[] {
  const all = hydratePreviewSessionDefaults(loadPreviewSessions());
  if (!canvasId) return all;
  return all.filter((s) => (s.canvasId ?? 'default') === canvasId);
}

export function previewAcpGetDrawerSession(
  args?: AcpEnsureDrawerArgs | null,
): AcpSessionCardRecord {
  const localDrawer = loadPreviewDrawerSession(
    args?.engine ?? 'claude',
    '~/workspace/pulse-hub',
    args?.permissionMode ?? 'ask',
    args?.canvasId ?? 'default',
    args?.autoDeliverArtifacts ?? false,
  );
  const hasSaved = hasSavedPreviewDrawerSession();
  if (!hasSaved && args) {
    return {
      ...localDrawer,
      ...(args.permissionMode ? { permissionMode: args.permissionMode } : {}),
      ...(args.autoDeliverArtifacts !== undefined
        ? { autoDeliverArtifacts: Boolean(args.autoDeliverArtifacts) }
        : {}),
    };
  }
  return localDrawer;
}

export function previewAcpCreateSession(args: AcpCreateSessionArgs): AcpSessionCardRecord {
  const created = buildPreviewSessionCardRecord({
    targetCanvasId: args.canvasId?.trim() || 'default',
    title:
      args.title?.trim() ||
      previewDeriveDefaultAcpCardTitle(args.engine, args.cwd || '~/workspace/pulse-hub'),
    effectiveEngine:
      previewNormalizeAcpEngineId(args.engine) === 'custom'
        ? args.engine.trim() || 'claude'
        : previewNormalizeAcpEngineId(args.engine),
    matchedAgent: undefined,
    cwd: args.cwd?.trim() || '~/workspace/pulse-hub',
    systemPrompt: args.systemPrompt ?? null,
    parentSessionId: null,
    modelId: args.modelId ?? undefined,
    thoughtLevel: args.thoughtLevel ?? undefined,
    initialPermissionMode: args.permissionMode ?? 'ask',
    initialAutoDeliverArtifacts: args.autoDeliverArtifacts ?? false,
    slot: {
      x: args.x ?? 80,
      y: args.y ?? 100,
      w: args.w ?? 360,
      h: args.h ?? 440,
      zIndex: args.zIndex ?? 1,
    },
  });
  const next = [...loadPreviewSessions(), created];
  savePreviewSessions(next);
  recordRecentCwd(created.cwd);
  getOrInitRuntime(created.sessionId, 'idle');
  return created;
}

export function previewAcpUpdateSessionLayout(args: AcpUpdateSessionLayoutArgs): boolean {
  const updated = updateSessionRecord(args.sessionId, (rec) => ({
    ...rec,
    canvasId: args.canvasId || rec.canvasId,
    x: args.x,
    y: args.y,
    w: args.w,
    h: args.h,
    visible: args.visible ?? rec.visible,
    zIndex: args.zIndex ?? rec.zIndex,
    pinned: args.pinned ?? rec.pinned,
    updatedAt: Date.now(),
  }));
  return Boolean(updated);
}

export function previewAcpUpdateSessionConfig(
  args: AcpUpdateSessionConfigArgs,
): AcpSessionCardRecord {
  const existing = findSessionRecord(args.sessionId);
  if (!existing) {
    throw new Error(`ACP session '${args.sessionId}' not found`);
  }
  const normalizedEngine = args.engine?.trim()
    ? previewNormalizeAcpEngineId(args.engine) === 'custom'
      ? args.engine.trim()
      : previewNormalizeAcpEngineId(args.engine)
    : existing.engine;
  const nextCwd = args.cwd?.trim() || existing.cwd;
  const envChanged = normalizedEngine !== existing.engine || nextCwd !== existing.cwd;
  const nextTitle =
    args.title?.trim() ||
    (!envChanged && existing.title?.trim()
      ? existing.title.trim()
      : previewDeriveDefaultAcpCardTitle(normalizedEngine, nextCwd));

  const patched = applyPreviewConfigPatch(
    existing,
    normalizedEngine,
    nextCwd,
    nextTitle,
    Date.now(),
    args.autoDeliverArtifacts ?? undefined,
  );
  const withObserver: AcpSessionCardRecord = {
    ...patched,
    ...(args.observerPaused !== undefined && args.observerPaused !== null
      ? { observerPaused: Boolean(args.observerPaused) }
      : {}),
  };
  updateSessionRecord(args.sessionId, () => withObserver);
  if (withObserver.cwd) {
    recordRecentCwd(withObserver.cwd);
  }
  return withObserver;
}

export function previewAcpSendSessionPrompt(args: {
  sessionId: string;
  text: string;
  displayText?: string | null;
  attachments?: AcpPromptAttachment[];
}): AcpSendOutcome {
  const cleanText = (args.displayText ?? args.text).trim();
  const attachments = args.attachments && args.attachments.length > 0 ? args.attachments : undefined;
  const rec = findSessionRecord(args.sessionId);
  const rt = getOrInitRuntime(args.sessionId, rec?.status ?? 'idle');
  const promptId = nextPromptId();

  if (rt.status === 'running') {
    rt.queued.push({
      id: promptId,
      text: cleanText,
      attachments,
      source: null,
    });
    emitPreviewHostEvent(HOST_EVENT_NAMES.acpEvent, {
      sessionId: args.sessionId,
      kind: 'queueUpdated',
      queuedPrompts: toPublicQueuedPrompts(rt.queued),
    });
    return {
      ok: true,
      promptId,
      queued: true,
      sessionId: args.sessionId,
      status: rt.status,
    };
  }

  startImmediateTurn(args.sessionId, cleanText, attachments);
  return {
    ok: true,
    promptId,
    queued: false,
    sessionId: args.sessionId,
    status: 'running',
  };
}

export function previewAcpRemoveQueuedPrompt(sessionId: string, index: number): boolean {
  const rt = getOrInitRuntime(sessionId);
  if (index < 0 || index >= rt.queued.length) return false;
  rt.queued.splice(index, 1);
  emitPreviewHostEvent(HOST_EVENT_NAMES.acpEvent, {
    sessionId,
    kind: 'queueUpdated',
    queuedPrompts: toPublicQueuedPrompts(rt.queued),
  });
  return true;
}

export async function previewAcpRunQueuedPrompt(args: {
  sessionId: string;
  index: number;
  force?: boolean;
}): Promise<AcpSendOutcome | null> {
  const rt = getOrInitRuntime(args.sessionId);
  if (args.index < 0 || args.index >= rt.queued.length) return null;
  if (rt.status === 'running') {
    if (!args.force || rt.forceSwitching) return null;
    rt.forceSwitching = true;
    try {
      const [target] = rt.queued.splice(args.index, 1);
      rt.queued.unshift(target);
      rt.suppressAutoQueue = false;
      rt.cancelled = true;
      clearTimers(args.sessionId);
      emitPreviewHostEvent(HOST_EVENT_NAMES.acpEvent, {
        sessionId: args.sessionId,
        kind: 'queueUpdated',
        queuedPrompts: toPublicQueuedPrompts(rt.queued),
      });
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, 24);
      });
      if (rt.suppressAutoQueue || rt.queued.length === 0) {
        return null;
      }
      const nextItem = rt.queued.shift()!;
      pushStreamEvent({
        sessionId: args.sessionId,
        kind: 'turnFinished',
        stopReason: 'cancelled',
      });
      emitPreviewHostEvent(HOST_EVENT_NAMES.acpEvent, {
        sessionId: args.sessionId,
        kind: 'queueUpdated',
        queuedPrompts: toPublicQueuedPrompts(rt.queued),
      });
      startImmediateTurn(
        args.sessionId,
        nextItem.text,
        nextItem.attachments,
        nextItem.source ?? null,
        nextItem.sourceLabel ?? null,
      );
      return {
        ok: true,
        promptId: nextPromptId(),
        queued: false,
        sessionId: args.sessionId,
        status: 'running',
      };
    } finally {
      rt.forceSwitching = false;
    }
  }
  const [item] = rt.queued.splice(args.index, 1);
  emitPreviewHostEvent(HOST_EVENT_NAMES.acpEvent, {
    sessionId: args.sessionId,
    kind: 'queueUpdated',
    queuedPrompts: toPublicQueuedPrompts(rt.queued),
  });
  startImmediateTurn(
    args.sessionId,
    item.text,
    item.attachments,
    item.source ?? null,
    item.sourceLabel ?? null,
  );
  return {
    ok: true,
    promptId: nextPromptId(),
    queued: false,
    sessionId: args.sessionId,
    status: 'running',
  };
}

export function previewAcpGetSessionSnapshot(sessionId: string): AcpSessionTimelineSnapshot {
  const rec = findSessionRecord(sessionId);
  const rt = getOrInitRuntime(sessionId, rec?.status ?? 'idle');
  const rawItems = (rec?.timeline ?? []) as unknown as PreviewAcpTimelineItem[];
  const items = toTimelineRecordItems(rawItems);
  return {
    sessionId,
    status: rt.status,
    lastError: rec?.lastError ?? null,
    lastSeq: items.length,
    items,
    queuedPrompts: [...rt.queued],
    hasMoreHistory: false,
    oldestTimelineSeq: items.length > 0 ? 1 : null,
    totalTimelineCount: items.length,
  };
}

export function previewAcpGetSessionTimeline(sessionId: string): AcpTimelineEntry[] {
  const rec = findSessionRecord(sessionId);
  const rawItems = (rec?.timeline ?? []) as unknown as PreviewAcpTimelineItem[];
  return rawItems.map((item, idx) => ({
    id: item.id,
    seq: idx + 1,
    kind: item.kind as AcpTimelineEntry['kind'],
    text: 'text' in item ? item.text : null,
    title: 'title' in item ? item.title : null,
    status: item.kind === 'tool' ? item.status : null,
    toolCallId: 'toolCallId' in item ? (item.toolCallId ?? null) : null,
    toolKind: 'toolKind' in item ? (item.toolKind ?? null) : null,
    detail: 'detail' in item ? (item.detail ?? null) : null,
    rawInput: 'rawInput' in item ? item.rawInput : undefined,
    rawOutput: item.kind === 'tool' ? item.rawOutput : undefined,
    locations: item.kind === 'tool' ? item.locations : undefined,
    requestId: item.kind === 'permission' ? item.requestId : null,
    options: item.kind === 'permission' ? item.options : undefined,
    decision: item.kind === 'permission' ? (item.resolution ?? null) : null,
    promptId: item.kind === 'user' ? (item.promptId ?? null) : null,
    source: item.kind === 'user' ? (item.source ?? null) : null,
    attachments: item.kind === 'user' ? item.attachments : undefined,
    errorSummary: item.kind === 'error' ? item.summary : null,
    ts: item.ts,
  }));
}

export function previewAcpGetSessionTimelinePage(args: AcpListTimelinePageArgs): AcpTimelinePage {
  const all = previewAcpGetSessionTimeline(args.sessionId);
  const beforeSeq = args.beforeSeq ?? all.length + 1;
  const limit = args.limit ?? 80;
  const filtered = all.filter((e) => e.seq < beforeSeq);
  const sliced = filtered.slice(-limit);
  return {
    sessionId: args.sessionId,
    entries: sliced,
    hasMore: filtered.length > sliced.length,
    oldestSeq: sliced.length > 0 ? sliced[0].seq : null,
    newestSeq: sliced.length > 0 ? sliced[sliced.length - 1].seq : null,
    totalCount: all.length,
  };
}

export function previewAcpCancelSession(sessionId: string): boolean {
  const rt = getOrInitRuntime(sessionId);
  rt.suppressAutoQueue = true;
  rt.cancelled = true;
  clearTimers(sessionId);
  pushStreamEvent({
    sessionId,
    kind: 'statusChanged',
    status: 'idle',
    message: null,
  });
  return true;
}

export function previewAcpRespondPermission(args: AcpRespondPermissionArgs): void {
  if (args.decision === 'allow_session') {
    updateSessionRecord(args.sessionId, (rec) => ({
      ...rec,
      permissionMode: 'auto_session',
      updatedAt: Date.now(),
    }));
  }
  const rec = findSessionRecord(args.sessionId);
  emitPreviewPermissionDecision(
    args.sessionId,
    args.requestId,
    args.decision as AcpPermissionDecision,
    rec?.cwd,
    pushStreamEvent,
  );
}

export function previewAcpDisconnectSession(sessionId: string): boolean {
  clearTimers(sessionId);
  const rt = getOrInitRuntime(sessionId);
  rt.status = 'idle';
  updateSessionRecord(sessionId, (rec) => ({ ...rec, status: 'idle', updatedAt: Date.now() }));
  return true;
}

export function previewAcpShutdownAllHosts(): number {
  let count = 0;
  for (const sid of turnRuntimes.keys()) {
    clearTimers(sid);
    count += 1;
  }
  return count;
}

export function previewAcpResetSession(sessionId: string): boolean {
  const rt = getOrInitRuntime(sessionId);
  rt.cancelled = true;
  rt.suppressAutoQueue = true;
  rt.status = 'idle';
  rt.queued = [];
  rt.pendingPermissions = [];
  clearTimers(sessionId);
  updateSessionRecord(sessionId, (rec) => ({
    ...rec,
    status: 'idle',
    lastError: null,
    remoteSessionId: null,
    timeline: [],
    updatedAt: Date.now(),
  }));
  return true;
}

export function previewAcpDestroySession(
  sessionId: string,
  cascadeArtifacts?: CascadeArtifactsPolicy | null,
): boolean {
  clearTimers(sessionId);
  turnRuntimes.delete(sessionId);
  if (cascadeArtifacts && cascadeArtifacts !== 'keep') {
    applyArtifactCascade(sessionId, cascadeArtifacts);
  }
  const all = loadPreviewSessions();
  const next = all.filter((s) => s.sessionId !== sessionId);
  savePreviewSessions(next);
  return next.length !== all.length;
}

export function previewAcpSetSessionModel(args: AcpSetSessionModelArgs): AcpModelSetResult {
  const rec = findSessionRecord(args.sessionId);
  if (rec?.modelSwitchSupported === false) {
    return { appliedLive: false, currentModelId: rec.modelId ?? null, supported: false };
  }
  const clean = args.modelId.trim();
  updateSessionRecord(args.sessionId, (cur) => ({
    ...cur,
    modelId: clean,
    model: clean,
    updatedAt: Date.now(),
  }));
  return { appliedLive: true, currentModelId: clean, supported: true };
}

export function previewAcpSetSessionThoughtLevel(
  args: AcpSetSessionThoughtLevelArgs,
): AcpThoughtLevelSetResult {
  const rec = findSessionRecord(args.sessionId);
  if (rec?.thoughtLevelSwitchSupported === false) {
    return { appliedLive: false, currentThoughtLevel: rec.thoughtLevel ?? null, supported: false };
  }
  const clean = args.thoughtLevel.trim();
  updateSessionRecord(args.sessionId, (cur) => ({
    ...cur,
    thoughtLevel: clean,
    updatedAt: Date.now(),
  }));
  return { appliedLive: true, currentThoughtLevel: clean, supported: true };
}

export function previewAcpSetSessionPermissionMode(args: AcpSetPermissionModeArgs): boolean {
  updateSessionRecord(args.sessionId, (cur) => ({
    ...cur,
    permissionMode: args.permissionMode as AcpPermissionMode,
    updatedAt: Date.now(),
  }));
  const rt = getOrInitRuntime(args.sessionId);
  if (rt.pendingPermissions.length > 0 && args.permissionMode !== 'ask') {
    emitPreviewPermissionModeChange(
      args.sessionId,
      args.permissionMode as Exclude<AcpPermissionMode, 'ask'>,
      [...rt.pendingPermissions],
      pushStreamEvent,
    );
  }
  return true;
}

export function previewAcpSyncSessionTimeline(args: AcpSyncSessionTimelineArgs): boolean {
  updateSessionRecord(args.sessionId, (cur) => ({
    ...cur,
    timeline: args.timeline as unknown as AcpSessionCardRecord['timeline'],
    updatedAt: Date.now(),
  }));
  return true;
}

export function previewAcpArchiveSession(
  args: AcpArchiveSessionArgs,
): AcpSessionCardRecord | null {
  clearTimers(args.sessionId);
  const cascade = args.cascadeArtifacts === 'archive' ? 'archive' : 'keep';
  if (cascade === 'archive') {
    applyArtifactCascade(args.sessionId, 'archive');
  }
  const archivedAt = Date.now();
  return updateSessionRecord(args.sessionId, (cur) => ({
    ...cur,
    visible: false,
    archived: true,
    status: 'idle',
    archivedAt,
    timeline: args.timeline ?? cur.timeline,
    updatedAt: archivedAt,
  }));
}

function removeEmptyPreviewTaskZone(
  sessionId: string,
  cascade: CascadeArtifactsPolicy,
): string | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  const zoneId = previewTaskZoneIdForSession(sessionId);
  try {
    const raw = window.localStorage.getItem(PREVIEW_ZONES_BY_CANVAS_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, Array<{ id: string; canvasId?: string }>>;
    if (!map || typeof map !== 'object') return null;
    let targetCanvas: string | null = null;
    for (const [cid, list] of Object.entries(map)) {
      if (Array.isArray(list) && list.some((z) => z.id === zoneId)) {
        targetCanvas = cid;
        break;
      }
    }
    if (!targetCanvas) return null;
    if (cascade !== 'archive') {
      const layouts = loadPreviewLayoutsByCanvas()[targetCanvas] ?? [];
      const visibleIds = new Set(
        layouts.filter((l) => l.visible && !l.pinned).map((l) => l.widgetId),
      );
      const hasRemaining = loadCustomWidgets().some((pkg) => {
        const art = pkg.manifest.artifact;
        return (
          art &&
          art.archivedAt == null &&
          art.sourceSessionId?.trim() === sessionId &&
          visibleIds.has(pkg.manifest.id)
        );
      });
      if (hasRemaining) return null;
    }
    map[targetCanvas] = (map[targetCanvas] ?? []).filter((z) => z.id !== zoneId);
    window.localStorage.setItem(PREVIEW_ZONES_BY_CANVAS_KEY, JSON.stringify(map));
    return zoneId;
  } catch {
    return null;
  }
}

export function previewAcpArchiveSessionsBatch(
  args: AcpArchiveBatchArgs,
): AcpArchiveBatchResult {
  const cascade: CascadeArtifactsPolicy =
    args.cascadeArtifacts === 'keep' ? 'keep' : 'archive';
  const seen = new Set<string>();
  const archivedSessionIds: string[] = [];
  const archivedArtifactSet = new Set<string>();
  const archivedArtifactIds: string[] = [];
  const skippedRunningIds: string[] = [];
  const skippedSessionIds: string[] = [];
  const removedZoneIds: string[] = [];

  for (const rawId of args.sessionIds ?? []) {
    const sid = rawId.trim();
    if (!sid || seen.has(sid)) continue;
    seen.add(sid);
    if (sid === PREVIEW_ACP_DRAWER_SESSION_ID || isPreviewAcpObserverSessionId(sid)) {
      skippedSessionIds.push(sid);
      continue;
    }
    const existing = findSessionRecord(sid);
    if (!existing || existing.archived || existing.archivedAt != null) {
      skippedSessionIds.push(sid);
      continue;
    }
    const rt = turnRuntimes.get(sid);
    const effectiveStatus = rt?.status ?? existing.status;
    if (effectiveStatus === 'running' || effectiveStatus === 'waiting') {
      skippedRunningIds.push(sid);
      skippedSessionIds.push(sid);
      continue;
    }

    clearTimers(sid);
    const affectedArtifacts = applyArtifactCascade(sid, cascade);
    for (const wid of affectedArtifacts) {
      if (!archivedArtifactSet.has(wid)) {
        archivedArtifactSet.add(wid);
        archivedArtifactIds.push(wid);
      }
    }
    const archivedAt = Date.now();
    updateSessionRecord(sid, (cur) => ({
      ...cur,
      visible: false,
      archived: true,
      status: 'idle',
      archivedAt,
      updatedAt: archivedAt,
    }));
    archivedSessionIds.push(sid);

    const removedZone = removeEmptyPreviewTaskZone(sid, cascade);
    if (removedZone) {
      removedZoneIds.push(removedZone);
    }
  }

  return {
    archivedSessionIds,
    archivedArtifactIds,
    skippedRunningIds,
    skippedSessionIds,
    removedZoneIds,
  };
}

export function previewAcpRestoreSession(
  args: AcpRestoreSessionArgs,
): AcpSessionCardRecord | null {
  const all = loadPreviewSessions();
  const target = all.find((s) => s.sessionId === args.sessionId);
  if (!target) return null;
  const availableCanvasIds = loadPreviewCanvases().map((c) => c.id);
  const restored = buildPreviewRestoredSession(
    target,
    all,
    args.fallbackCanvasId ?? 'default',
    availableCanvasIds,
  );
  savePreviewSessions(all.map((s) => (s.sessionId === restored.sessionId ? restored : s)));
  getOrInitRuntime(restored.sessionId, restored.status);
  return restored;
}

export function previewAcpRemoveRecentCwd(cwd: string): string[] {
  const next = loadPreviewRecentCwds().filter((c) => c !== cwd);
  savePreviewRecentCwds(next);
  return next;
}

export function previewAcpSaveInlineAttachment(
  args: AcpSaveInlineAttachmentArgs,
): AcpPromptAttachment {
  const id = `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const path = `/preview-attachments/${args.sessionId}/${args.name}`;
  const approxBytes = Math.floor((args.base64Data.length * 3) / 4);
  if (args.kind === 'image' && typeof window !== 'undefined') {
    try {
      const raw = window.localStorage.getItem(PREVIEW_ACP_ATTACHMENT_THUMBS_KEY);
      const map: Record<string, string> = raw ? JSON.parse(raw) : {};
      map[path] = `data:${args.mimeType};base64,${args.base64Data}`;
      window.localStorage.setItem(PREVIEW_ACP_ATTACHMENT_THUMBS_KEY, JSON.stringify(map));
    } catch {
      // Ignore quota errors
    }
  }
  return {
    id,
    kind: args.kind ?? 'file',
    name: args.name,
    mimeType: args.mimeType,
    sizeBytes: approxBytes,
    path,
    width: null,
    height: null,
  };
}

export function previewAcpReadAttachmentPreview(path: string): string {
  if (typeof window !== 'undefined') {
    try {
      const raw = window.localStorage.getItem(PREVIEW_ACP_ATTACHMENT_THUMBS_KEY);
      if (raw) {
        const map = JSON.parse(raw) as Record<string, string>;
        if (typeof map[path] === 'string') {
          return map[path];
        }
      }
    } catch {
      // Ignore malformed cache
    }
  }
  throw new Error(`Preview attachment thumbnail not found for '${path}'`);
}

export function previewAcpProbeCapabilities(engine: string): {
  engine: string;
  modelId: string | null;
  availableModels: ReturnType<typeof previewGetEngineModelPreset>['availableModels'];
  modelSwitchSupported: boolean;
  thoughtLevel: string | null;
  availableThoughtLevels: ReturnType<typeof previewGetEngineModelPreset>['availableThoughtLevels'];
  thoughtLevelSwitchSupported: boolean;
  promptCapabilities: ReturnType<typeof previewGetDefaultPromptCapabilities>;
} {
  const preset = previewGetEngineModelPreset(engine);
  return {
    engine,
    modelId: preset.defaultModelId,
    availableModels: preset.availableModels,
    modelSwitchSupported: preset.modelSwitchSupported,
    thoughtLevel: preset.defaultThoughtLevel,
    availableThoughtLevels: preset.availableThoughtLevels,
    thoughtLevelSwitchSupported: preset.thoughtLevelSwitchSupported,
    promptCapabilities: previewGetDefaultPromptCapabilities(engine),
  };
}

export function previewAcpRemoveSessionsForCanvas(canvasId: string): void {
  const all = loadPreviewSessions();
  const next = all.filter((s) => {
    if (s.canvasId === canvasId && !isPreviewAcpObserverSessionId(s.sessionId)) {
      clearTimers(s.sessionId);
      turnRuntimes.delete(s.sessionId);
      return false;
    }
    return true;
  });
  savePreviewSessions(next);
}
