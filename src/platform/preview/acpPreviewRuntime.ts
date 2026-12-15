import {
  HUB_TOPICS,
  type AcpPermissionDecision,
  type AcpPermissionMode,
  type AcpPromptAttachment,
  type AcpSessionCardRecord,
  type DetectedAcpAgent,
  type HubBusEvent,
} from '@contracts';
import {
  isPreviewAcpObserverSessionId as isAcpObserverSessionId,
  PREVIEW_ACP_DRAWER_SESSION_ID as ACP_DRAWER_SESSION_ID,
  PREVIEW_DEFAULT_ACP_CARD_HEIGHT as DEFAULT_ACP_CARD_HEIGHT,
  PREVIEW_DEFAULT_ACP_CARD_WIDTH as DEFAULT_ACP_CARD_WIDTH,
  previewAppendUserPrompt as appendUserPrompt,
  previewCreateInitialAcpRuntimeState as createInitialAcpRuntimeState,
  previewDequeuePromptAt as dequeuePromptAt,
  previewDeriveDefaultAcpCardTitle as deriveDefaultAcpCardTitle,
  previewExtractCwdName as extractCwdName,
  previewGetDefaultPromptCapabilities as getPreviewDefaultPromptCapabilities,
  previewGetEngineModelPreset as getPreviewEngineModelPreset,
  previewNormalizeAcpEngineId as normalizeAcpEngineId,
  previewPromoteQueuedPromptAt as promoteQueuedPromptAt,
  type PreviewAcpRuntimeState as AcpSessionRuntimeState,
  type PreviewAcpStreamEventPayload as AcpStreamEventPayload,
} from './previewHelpers';
import { getDictionary, isZhLocale } from '@shared/i18n';

export const PREVIEW_ACP_SESSIONS_KEY = 'pulse-hub:preview:acp-sessions';
export const PREVIEW_ACP_DRAWER_KEY = 'pulse-hub:preview:acp-drawer';
export const PREVIEW_ACP_RECENT_CWDS_KEY = 'pulse-hub:preview:acp-recent-cwds';
export const PREVIEW_ACP_EVENT_NAME = 'pulse-hub:preview-acp-event';

export function loadPreviewSessions(): AcpSessionCardRecord[] {
  try {
    const raw = window.localStorage.getItem(PREVIEW_ACP_SESSIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? (parsed as AcpSessionCardRecord[]).filter(
          (rec) => !isAcpObserverSessionId(rec?.sessionId),
        )
      : [];
  } catch {
    return [];
  }
}

export function savePreviewSessions(records: readonly AcpSessionCardRecord[]): void {
  try {
    window.localStorage.setItem(PREVIEW_ACP_SESSIONS_KEY, JSON.stringify(records));
  } catch {
    // Ignore storage quota / private mode failures in browser preview
  }
}

export function buildDefaultPreviewDrawerRecord(
  engine: string,
  cwd: string,
  permissionMode: AcpPermissionMode,
  canvasId: string,
  autoDeliverArtifacts = false,
): AcpSessionCardRecord {
  const effectiveEngine =
    normalizeAcpEngineId(engine) === 'custom' ? 'claude' : normalizeAcpEngineId(engine);
  const preset = getPreviewEngineModelPreset(effectiveEngine);
  const now = Date.now();
  return {
    sessionId: ACP_DRAWER_SESSION_ID,
    canvasId: canvasId || 'default',
    title: deriveDefaultAcpCardTitle(effectiveEngine, cwd),
    engine: effectiveEngine,
    command: null,
    args: [],
    cwd: cwd || '~/workspace/pulse-hub',
    remoteSessionId: null,
    model: preset.defaultModelId,
    systemPrompt: null,
    parentSessionId: null,
    archived: false,
    x: 0,
    y: 0,
    w: DEFAULT_ACP_CARD_WIDTH,
    h: DEFAULT_ACP_CARD_HEIGHT,
    visible: false,
    zIndex: 0,
    pinned: false,
    status: 'idle',
    lastError: null,
    modelId: preset.defaultModelId,
    availableModels: preset.availableModels,
    modelSwitchSupported: preset.modelSwitchSupported,
    thoughtLevel: preset.defaultThoughtLevel,
    availableThoughtLevels: preset.availableThoughtLevels,
    thoughtLevelSwitchSupported: preset.thoughtLevelSwitchSupported,
    permissionMode,
    autoDeliverArtifacts,
    observerPaused: false,
    promptCapabilities: getPreviewDefaultPromptCapabilities(effectiveEngine),
    timeline: [],
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

export function loadPreviewDrawerSession(
  fallbackEngine: string,
  fallbackCwd: string,
  fallbackPermissionMode: AcpPermissionMode,
  activeCanvasId: string,
  fallbackAutoDeliverArtifacts = false,
): AcpSessionCardRecord {
  try {
    const raw = window.localStorage.getItem(PREVIEW_ACP_DRAWER_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as AcpSessionCardRecord | null;
      if (parsed && typeof parsed === 'object') {
        const preset = getPreviewEngineModelPreset(parsed.engine || fallbackEngine);
        return {
          ...parsed,
          sessionId: ACP_DRAWER_SESSION_ID,
          canvasId: activeCanvasId || parsed.canvasId || 'default',
          visible: false,
          archived: false,
          archivedAt: null,
          modelId: parsed.modelId ?? preset.defaultModelId,
          model: parsed.model ?? parsed.modelId ?? preset.defaultModelId,
          availableModels:
            parsed.availableModels && parsed.availableModels.length > 0
              ? parsed.availableModels
              : preset.availableModels,
          modelSwitchSupported: parsed.modelSwitchSupported ?? preset.modelSwitchSupported,
          thoughtLevel:
            parsed.thoughtLevel !== undefined ? parsed.thoughtLevel : preset.defaultThoughtLevel,
          availableThoughtLevels:
            parsed.availableThoughtLevels !== undefined
              ? parsed.availableThoughtLevels
              : preset.availableThoughtLevels,
          thoughtLevelSwitchSupported:
            parsed.thoughtLevelSwitchSupported ?? preset.thoughtLevelSwitchSupported,
          permissionMode: parsed.permissionMode ?? fallbackPermissionMode,
          autoDeliverArtifacts:
            typeof parsed.autoDeliverArtifacts === 'boolean'
              ? parsed.autoDeliverArtifacts
              : fallbackAutoDeliverArtifacts,
          observerPaused: Boolean(parsed.observerPaused),
          promptCapabilities:
            parsed.promptCapabilities !== undefined
              ? parsed.promptCapabilities
              : getPreviewDefaultPromptCapabilities(parsed.engine || fallbackEngine),
        };
      }
    }
  } catch {
    // Ignore storage corruption in browser preview
  }
  return buildDefaultPreviewDrawerRecord(
    fallbackEngine,
    fallbackCwd,
    fallbackPermissionMode,
    activeCanvasId,
    fallbackAutoDeliverArtifacts,
  );
}

export function savePreviewDrawerSession(record: AcpSessionCardRecord): void {
  try {
    window.localStorage.setItem(
      PREVIEW_ACP_DRAWER_KEY,
      JSON.stringify({ ...record, sessionId: ACP_DRAWER_SESSION_ID, visible: false }),
    );
  } catch {
    // Ignore storage quota / private mode failures in browser preview
  }
}

export function hasSavedPreviewDrawerSession(): boolean {
  try {
    return typeof window !== 'undefined' && Boolean(window.localStorage.getItem(PREVIEW_ACP_DRAWER_KEY));
  } catch {
    return false;
  }
}

export function loadPreviewRecentCwds(): string[] {
  try {
    const raw = window.localStorage.getItem(PREVIEW_ACP_RECENT_CWDS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

export function savePreviewRecentCwds(cwds: readonly string[]): void {
  try {
    window.localStorage.setItem(PREVIEW_ACP_RECENT_CWDS_KEY, JSON.stringify(cwds));
  } catch {
    // Ignore storage quota / private mode failures in browser preview
  }
}

export function hydratePreviewSessionDefaults(
  records: readonly AcpSessionCardRecord[],
): AcpSessionCardRecord[] {
  return records.map((rec) => {
    const preset = getPreviewEngineModelPreset(rec.engine);
    return {
      ...rec,
      modelId: rec.modelId ?? preset.defaultModelId,
      availableModels:
        rec.availableModels && rec.availableModels.length > 0
          ? rec.availableModels
          : preset.availableModels,
      modelSwitchSupported: rec.modelSwitchSupported ?? preset.modelSwitchSupported,
      thoughtLevel: rec.thoughtLevel !== undefined ? rec.thoughtLevel : preset.defaultThoughtLevel,
      availableThoughtLevels:
        rec.availableThoughtLevels !== undefined
          ? rec.availableThoughtLevels
          : preset.availableThoughtLevels,
      thoughtLevelSwitchSupported:
        rec.thoughtLevelSwitchSupported ?? preset.thoughtLevelSwitchSupported,
      permissionMode: rec.permissionMode ?? 'ask',
      autoDeliverArtifacts: Boolean(rec.autoDeliverArtifacts),
      observerPaused: Boolean(rec.observerPaused),
      promptCapabilities:
        rec.promptCapabilities !== undefined
          ? rec.promptCapabilities
          : getPreviewDefaultPromptCapabilities(rec.engine),
    };
  });
}

export function buildInitialPreviewRuntimeMap(
  defaultEngine: string,
  initialDefaultCwd: string,
  initialDefaultPermMode: AcpPermissionMode,
  activeCanvasId: string,
  initialDefaultAutoDeliver = false,
): Record<string, AcpSessionRuntimeState> {
  const initial = loadPreviewSessions();
  const initialDrawer = loadPreviewDrawerSession(
    defaultEngine,
    initialDefaultCwd,
    initialDefaultPermMode,
    activeCanvasId,
    initialDefaultAutoDeliver,
  );
  const map: Record<string, AcpSessionRuntimeState> = {
    [ACP_DRAWER_SESSION_ID]: createInitialAcpRuntimeState(
      initialDrawer.status,
      initialDrawer.lastError ?? null,
      initialDrawer.timeline ?? [],
    ),
  };
  for (const s of initial) {
    map[s.sessionId] = createInitialAcpRuntimeState(
      s.status,
      s.lastError ?? null,
      s.timeline ?? [],
    );
  }
  return map;
}

export function buildPreviewSessionCardRecord(params: {
  targetCanvasId: string;
  title: string;
  effectiveEngine: string;
  matchedAgent: DetectedAcpAgent | undefined;
  cwd: string;
  systemPrompt: string | null;
  parentSessionId: string | null;
  modelId?: string;
  thoughtLevel?: string;
  initialPermissionMode: AcpPermissionMode;
  initialAutoDeliverArtifacts?: boolean;
  slot: { x: number; y: number; w: number; h: number; zIndex: number };
  now?: number;
}): AcpSessionCardRecord {
  const now = params.now ?? Date.now();
  const preset = getPreviewEngineModelPreset(params.effectiveEngine);
  const initialModelId = params.modelId?.trim() || preset.defaultModelId;
  const cleanThoughtLevel = params.thoughtLevel?.trim() || '';
  const initialThoughtLevel =
    preset.availableThoughtLevels.length > 0
      ? cleanThoughtLevel || preset.defaultThoughtLevel
      : null;
  return {
    sessionId: `acp-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    canvasId: params.targetCanvasId,
    title: params.title,
    engine: params.effectiveEngine,
    command: params.matchedAgent?.command ?? null,
    args: params.matchedAgent?.args ?? [],
    cwd: params.cwd,
    remoteSessionId: null,
    model: initialModelId,
    systemPrompt: params.systemPrompt,
    parentSessionId: params.parentSessionId,
    archived: false,
    x: params.slot.x,
    y: params.slot.y,
    w: params.slot.w,
    h: params.slot.h,
    visible: true,
    zIndex: params.slot.zIndex,
    pinned: false,
    status: 'idle',
    lastError: null,
    modelId: initialModelId,
    availableModels: preset.availableModels,
    modelSwitchSupported: preset.modelSwitchSupported,
    thoughtLevel: initialThoughtLevel,
    availableThoughtLevels: preset.availableThoughtLevels,
    thoughtLevelSwitchSupported: preset.thoughtLevelSwitchSupported,
    permissionMode: params.initialPermissionMode,
    autoDeliverArtifacts: Boolean(params.initialAutoDeliverArtifacts),
    observerPaused: false,
    promptCapabilities: getPreviewDefaultPromptCapabilities(params.effectiveEngine),
    timeline: [],
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

export function applyPreviewConfigPatch(
  existing: AcpSessionCardRecord,
  normalizedEngine: string,
  nextCwd: string,
  nextTitle: string,
  now = Date.now(),
  autoDeliverArtifacts?: boolean,
): AcpSessionCardRecord {
  const engineChanged = normalizedEngine !== existing.engine;
  const cwdChanged = nextCwd !== existing.cwd;
  const preset = getPreviewEngineModelPreset(normalizedEngine);
  return {
    ...existing,
    title: nextTitle,
    engine: normalizedEngine,
    cwd: nextCwd,
    autoDeliverArtifacts:
      autoDeliverArtifacts !== undefined
        ? autoDeliverArtifacts
        : Boolean(existing.autoDeliverArtifacts),
    remoteSessionId: engineChanged || cwdChanged ? null : existing.remoteSessionId,
    status: engineChanged || cwdChanged ? 'idle' : existing.status,
    lastError: engineChanged || cwdChanged ? null : existing.lastError,
    modelId: engineChanged ? preset.defaultModelId : existing.modelId,
    model: engineChanged ? preset.defaultModelId : existing.model,
    availableModels: engineChanged ? preset.availableModels : existing.availableModels,
    modelSwitchSupported: engineChanged
      ? preset.modelSwitchSupported
      : existing.modelSwitchSupported,
    thoughtLevel: engineChanged ? preset.defaultThoughtLevel : existing.thoughtLevel,
    availableThoughtLevels: engineChanged
      ? preset.availableThoughtLevels
      : existing.availableThoughtLevels,
    thoughtLevelSwitchSupported: engineChanged
      ? preset.thoughtLevelSwitchSupported
      : existing.thoughtLevelSwitchSupported,
    promptCapabilities: engineChanged
      ? getPreviewDefaultPromptCapabilities(normalizedEngine)
      : existing.promptCapabilities ?? getPreviewDefaultPromptCapabilities(normalizedEngine),
    updatedAt: now,
  };
}

export function buildPreviewRestoredSession(
  target: AcpSessionCardRecord,
  allSessions: readonly AcpSessionCardRecord[],
  activeCanvasId: string,
  availableCanvasIds?: readonly string[],
  now = Date.now(),
): AcpSessionCardRecord {
  const targetSessionCanvasId = target.canvasId ?? 'default';
  const canvasExists = !availableCanvasIds || availableCanvasIds.includes(targetSessionCanvasId);
  const targetCanvasId = canvasExists ? targetSessionCanvasId : activeCanvasId;
  const maxZ = allSessions
    .filter((s) => s.visible && s.archivedAt == null && (s.canvasId ?? 'default') === targetCanvasId)
    .reduce((acc, s) => Math.max(acc, s.zIndex ?? 0), 0);
  return {
    ...target,
    canvasId: targetCanvasId,
    visible: true,
    archived: false,
    archivedAt: null,
    status: 'idle',
    zIndex: Math.max(target.zIndex ?? 0, maxZ + 1),
    updatedAt: now,
  };
}

export function toDispatchedPulseEvent(
  targetSessionId: string,
  canvasId: string,
  action: string,
  sourceSessionId?: string | null,
): HubBusEvent<typeof HUB_TOPICS.acpDispatched> {
  const trimmedSource = sourceSessionId?.trim() || null;
  return {
    topic: HUB_TOPICS.acpDispatched,
    source: trimmedSource ? `acp:${trimmedSource}` : 'acp:hub',
    payload: {
      action,
      targetSessionId,
      sourceSessionId: trimmedSource,
      canvasId,
    },
    ts: Date.now(),
  };
}

export function schedulePreviewAcpTurn(params: {
  sessionId: string;
  text: string;
  attachments?: AcpPromptAttachment[];
  record: AcpSessionCardRecord | null;
  pushEvent: (ev: AcpStreamEventPayload) => void;
  isCancelled: () => boolean;
}): number[] {
  const { sessionId, text, attachments = [], record, pushEvent, isCancelled } = params;
  const dirName = extractCwdName(record?.cwd ?? 'workspace');
  const permMode: AcpPermissionMode = record?.permissionMode ?? 'ask';
  const activeModel =
    record?.modelId ?? getPreviewEngineModelPreset(record?.engine ?? 'claude').defaultModelId;
  const lower = text.toLowerCase();
  const needsPermission =
    text.includes('写入') ||
    text.includes('权限') ||
    text.includes('审批') ||
    text.includes('修改') ||
    lower.includes('permission') ||
    lower.includes('approve') ||
    lower.includes('write') ||
    lower.includes('edit');
  const asksQuestion =
    text.includes('确认') ||
    text.includes('方案') ||
    text.endsWith('?') ||
    text.endsWith('？');

  const zh = isZhLocale();
  const timers: number[] = [];
  const addTimer = (delayMs: number, fn: () => void) => {
    const id = window.setTimeout(() => {
      if (isCancelled()) return;
      fn();
    }, delayMs);
    timers.push(id);
  };

  addTimer(60, () => {
    pushEvent({
      sessionId,
      kind: 'thoughtChunk',
      text: zh
        ? `正在检查 ${dirName} 目录结构并梳理相关实现路径（${activeModel}）`
        : `Inspecting ${dirName} structure and tracing code paths (${activeModel})`,
    });
  });

  addTimer(140, () => {
    pushEvent({
      sessionId,
      kind: 'toolCall',
      toolCallId: `preview-tc-read-${Date.now()}`,
      title: zh ? `读取 ${dirName} 工作区文件` : `Read ${dirName} workspace files`,
      status: 'completed',
      toolKind: 'read',
    });
  });

  if (needsPermission && permMode === 'ask') {
    const s = getDictionary().acpSession;
    addTimer(220, () => {
      pushEvent({
        sessionId,
        kind: 'toolCall',
        toolCallId: `preview-tc-edit-${Date.now()}`,
        title: zh ? `准备更新 ${dirName} 配置文件` : `Prepare updates for ${dirName} config`,
        status: 'in_progress',
        toolKind: 'edit',
      });
      pushEvent({
        sessionId,
        kind: 'permissionRequest',
        requestId: `perm-${sessionId}-${Date.now()}`,
        title: zh
          ? `允许修改 ${dirName} 中的配置并运行验证吗？`
          : `Allow updating config in ${dirName} and running tests?`,
        toolKind: 'edit',
        rawInput: { directory: record?.cwd ?? dirName, command: 'pnpm test' },
        options: [
          { optionId: 'allow_once', name: s.allowOnce, kind: 'allow_once' },
          { optionId: 'allow_session', name: s.allowSession, kind: 'allow_session' },
          { optionId: 'reject', name: s.reject, kind: 'reject' },
        ],
      });
    });
    return timers;
  }

  if (needsPermission && permMode === 'read_only') {
    addTimer(220, () => {
      pushEvent({
        sessionId,
        kind: 'toolCall',
        toolCallId: `preview-tc-edit-${Date.now()}`,
        title: zh ? `尝试修改 ${dirName} 文件` : `Attempt to modify ${dirName} files`,
        status: 'rejected',
        toolKind: 'edit',
      });
      pushEvent({
        sessionId,
        kind: 'textChunk',
        text: zh
          ? `只读规划模式已生效：已拦截对 ${dirName} 的写入变更，仅提供只读分析方案。`
          : `Read-Only Plan is active: blocked write changes in ${dirName} and provided analysis only.`,
      });
      pushEvent({
        sessionId,
        kind: 'turnFinished',
        stopReason: 'end_turn',
      });
    });
    return timers;
  }

  if (needsPermission && permMode === 'auto_session') {
    addTimer(220, () => {
      pushEvent({
        sessionId,
        kind: 'permissionApproved',
        title: zh ? `自动允许修改 ${dirName}` : `Auto-approved edit in ${dirName}`,
      });
      pushEvent({
        sessionId,
        kind: 'toolCall',
        toolCallId: `preview-tc-edit-${Date.now()}`,
        title: zh ? `更新 ${dirName} 并运行检查` : `Update ${dirName} and run checks`,
        status: 'completed',
        toolKind: 'edit',
      });
    });
  } else {
    addTimer(240, () => {
      pushEvent({
        sessionId,
        kind: 'toolCall',
        toolCallId: `preview-tc-check-${Date.now()}`,
        title: zh ? '核对依赖边界与测试结果' : 'Verify module boundaries and test results',
        status: 'completed',
        toolKind: 'execute',
      });
    });
  }

  addTimer(340, () => {
    const attachmentSummary =
      attachments.length > 0
        ? zh
          ? `已接收 ${attachments.length} 个附件（${attachments.map((a) => a.name).join('、')}）并完成检查。`
          : `Received ${attachments.length} attachment(s) (${attachments.map((a) => a.name).join(', ')}) and completed review.`
        : null;
    pushEvent({
      sessionId,
      kind: 'textChunk',
      text: attachmentSummary
        ? attachmentSummary
        : asksQuestion
          ? zh
            ? `已定位 ${dirName} 中的关键模块。接下来直接应用最小改动并运行测试吗？`
            : `Located key modules in ${dirName}. Apply the minimal fix and run tests next?`
          : zh
            ? `已在 ${dirName} 完成检查与整理（${activeModel}）：核心路径结构清晰，未发现阻塞问题。`
            : `Completed inspection in ${dirName} (${activeModel}): core paths look healthy with no blockers.`,
    });
    pushEvent({
      sessionId,
      kind: 'turnFinished',
      stopReason: asksQuestion ? 'waiting' : 'end_turn',
    });
  });

  return timers;
}

export function emitPreviewPermissionDecision(
  sessionId: string,
  requestId: string,
  decision: AcpPermissionDecision,
  cwd: string | undefined,
  pushEvent: (ev: AcpStreamEventPayload) => void,
): void {
  const zh = isZhLocale();
  pushEvent({
    sessionId,
    kind: 'permissionResolved',
    requestId,
    decision,
    title: zh ? '权限确认' : 'Permission Confirmation',
  });
  const dirName = extractCwdName(cwd ?? 'workspace');
  if (decision === 'reject') {
    pushEvent({
      sessionId,
      kind: 'textChunk',
      text: zh
        ? `已按你的选择跳过对 ${dirName} 的变更操作。`
        : `Skipped changes in ${dirName} per your choice.`,
    });
  } else {
    pushEvent({
      sessionId,
      kind: 'toolCall',
      title: zh ? `完成 ${dirName} 授权操作` : `Apply authorized change in ${dirName}`,
      status: 'completed',
      toolKind: 'edit',
    });
    pushEvent({
      sessionId,
      kind: 'textChunk',
      text: zh
        ? `已完成授权操作并验证 ${dirName} 变更通过。`
        : `Completed authorized change and verified ${dirName}.`,
    });
  }
  pushEvent({
    sessionId,
    kind: 'turnFinished',
    stopReason: 'end_turn',
  });
}

export function emitPreviewPermissionModeChange(
  sessionId: string,
  permissionMode: Exclude<AcpPermissionMode, 'ask'>,
  pending: ReadonlyArray<{ requestId: string; title: string }>,
  pushEvent: (ev: AcpStreamEventPayload) => void,
): void {
  const decision: AcpPermissionDecision =
    permissionMode === 'auto_session' ? 'allow_session' : 'reject';
  for (const item of pending) {
    pushEvent({
      sessionId,
      kind: 'permissionResolved',
      requestId: item.requestId,
      decision,
      title: item.title,
    });
  }
  if (decision === 'allow_session') {
    pushEvent({
      sessionId,
      kind: 'textChunk',
      text: isZhLocale()
        ? '已切换为「本会话自动允许」，并自动放行待处理权限请求。'
        : 'Switched to Auto-Allow Session and approved pending requests.',
    });
  } else {
    pushEvent({
      sessionId,
      kind: 'textChunk',
      text: isZhLocale()
        ? '已切换为「只读规划」，并拒绝当前写操作权限请求。'
        : 'Switched to Read-Only Plan and denied pending mutating request.',
    });
  }
  pushEvent({
    sessionId,
    kind: 'turnFinished',
    stopReason: 'end_turn',
  });
}

export interface RunPreviewForceQueuedPromptParams {
  sessionId: string;
  index: number;
  runtimeRef: { current: Record<string, AcpSessionRuntimeState> };
  cancelledPreviewRef: { current: Set<string> };
  suppressAutoQueueRef: { current: Set<string> };
  clearPreviewTimers: (sessionId: string) => void;
  commitRuntime: (sessionId: string, nextState: AcpSessionRuntimeState) => void;
  syncRunningState: (sessionId: string, nextState: AcpSessionRuntimeState) => void;
  handleStreamEvent: (payload: AcpStreamEventPayload) => void;
  dispatchNext: (
    text: string,
    attachments: AcpPromptAttachment[] | undefined,
  ) => Promise<void> | void;
  switchDelayMs?: number;
}

/**
 * Browser preview counterpart of backend `force_run_queued_prompt`:
 * 1. Promotes the target queued item to front while preserving all remaining items,
 *    dispatch sources, and attachments in exact order.
 * 2. Interrupts the currently running preview turn (`turnFinished: cancelled`).
 * 3. Unless a manual `cancelTurn` intervened during the switch, automatically pops the
 *    promoted item and starts its turn immediately.
 */
export async function runPreviewForceQueuedPrompt({
  sessionId,
  index,
  runtimeRef,
  cancelledPreviewRef,
  suppressAutoQueueRef,
  clearPreviewTimers,
  commitRuntime,
  syncRunningState,
  handleStreamEvent,
  dispatchNext,
  switchDelayMs = 24,
}: RunPreviewForceQueuedPromptParams): Promise<boolean> {
  const cur = runtimeRef.current[sessionId];
  if (!cur || index < 0 || index >= cur.queuedPrompts.length) {
    return false;
  }
  const targetText = cur.queuedPrompts[index] ?? '';
  const targetAttachments = cur.queuedPromptAttachments?.[index] ?? undefined;
  if (!targetText && (!targetAttachments || targetAttachments.length === 0)) {
    return false;
  }

  suppressAutoQueueRef.current.delete(sessionId);
  cancelledPreviewRef.current.add(sessionId);
  clearPreviewTimers(sessionId);

  const promoted = promoteQueuedPromptAt(cur, index);
  if (promoted !== cur) {
    runtimeRef.current = { ...runtimeRef.current, [sessionId]: promoted };
    commitRuntime(sessionId, promoted);
  }

  if (switchDelayMs > 0) {
    await new Promise<void>((resolve) => {
      globalThis.setTimeout(resolve, switchDelayMs);
    });
  }

  // If the user explicitly clicked regular Cancel during the switch window, honor Cancel and do not auto-run.
  if (suppressAutoQueueRef.current.has(sessionId)) {
    return false;
  }

  handleStreamEvent({
    sessionId,
    kind: 'turnFinished',
    stopReason: 'cancelled',
  });

  const afterCancel = runtimeRef.current[sessionId];
  if (!afterCancel || afterCancel.queuedPrompts.length === 0) {
    return false;
  }

  const nextText = afterCancel.queuedPrompts[0] ?? '';
  const nextSource = afterCancel.queuedPromptSources?.[0] ?? null;
  const nextAttachments = afterCancel.queuedPromptAttachments?.[0] ?? undefined;
  if (!nextText && (!nextAttachments || nextAttachments.length === 0)) {
    return false;
  }

  cancelledPreviewRef.current.delete(sessionId);
  suppressAutoQueueRef.current.delete(sessionId);

  const nextState = appendUserPrompt(dequeuePromptAt(afterCancel, 0), nextText, Date.now(), {
    source: nextSource,
    attachments: nextAttachments,
  });
  runtimeRef.current = { ...runtimeRef.current, [sessionId]: nextState };
  commitRuntime(sessionId, nextState);
  syncRunningState(sessionId, nextState);

  await dispatchNext(nextText, nextAttachments);
  return true;
}
