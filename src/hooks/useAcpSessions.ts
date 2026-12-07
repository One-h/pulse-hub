import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type {
  AcpPermissionDecision,
  AcpPermissionMode,
  AcpSessionCardRecord,
  BusEvent,
  CanvasLayoutItem,
  DefaultAcpPermissionMode,
  WidgetBundleDto,
} from '../generated/protocol';
import { defaultToAcpPermissionMode } from '../theme/desktopConfig';
import {
  ACP_DRAWER_SESSION_ID,
  acpRecordToCanvasLayoutItem,
  appendUserPrompt,
  computeNextAcpCardLayout,
  createInitialAcpRuntimeState,
  DEFAULT_ACP_CARD_HEIGHT,
  DEFAULT_ACP_CARD_WIDTH,
  dequeuePromptAt,
  deriveDefaultAcpCardTitle,
  enqueuePrompt,
  extractCwdName,
  getAcpEngineMeta,
  getPendingPermissions,
  hydrateRuntimeFromSnapshot,
  getPreviewEngineModelPreset,
  normalizeAcpEngineId,
  recordRecentCwdList,
  reduceAcpEvent,
  removeRecentCwdList,
  type AcpSessionRuntimeState,
  type AcpSessionTimelineSnapshot,
  type AcpStreamEventPayload,
} from '../canvas-runtime/acpSessionTimeline';
import { buildAcpSessionCardPrompt, type DetectedAcpAgent } from '../theme/agentConfig';
import { getDictionary, isZhLocale } from '../i18n';

const PREVIEW_ACP_SESSIONS_KEY = 'pulse-hub:preview:acp-sessions';
const PREVIEW_ACP_DRAWER_KEY = 'pulse-hub:preview:acp-drawer';
const PREVIEW_ACP_RECENT_CWDS_KEY = 'pulse-hub:preview:acp-recent-cwds';
const PREVIEW_ACP_EVENT_NAME = 'pulse-hub:preview-acp-event';

export interface AcpModelSetResult {
  supported: boolean;
  appliedLive: boolean;
  currentModelId?: string | null;
  message?: string | null;
}

export interface AcpAutoResumeNotice {
  count: number;
  sessionIds: string[];
}

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function loadPreviewSessions(): AcpSessionCardRecord[] {
  try {
    const raw = window.localStorage.getItem(PREVIEW_ACP_SESSIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as AcpSessionCardRecord[]) : [];
  } catch {
    return [];
  }
}

function savePreviewSessions(records: readonly AcpSessionCardRecord[]): void {
  try {
    window.localStorage.setItem(PREVIEW_ACP_SESSIONS_KEY, JSON.stringify(records));
  } catch {
    // Ignore storage quota / private mode failures in browser preview
  }
}

function buildDefaultPreviewDrawerRecord(
  engine: string,
  cwd: string,
  permissionMode: AcpPermissionMode,
  canvasId: string,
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
    w: 360,
    h: 280,
    visible: false,
    zIndex: 0,
    pinned: false,
    status: 'idle',
    lastError: null,
    modelId: preset.defaultModelId,
    availableModels: preset.availableModels,
    modelSwitchSupported: preset.modelSwitchSupported,
    permissionMode,
    timeline: [],
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

function loadPreviewDrawerSession(
  fallbackEngine: string,
  fallbackCwd: string,
  fallbackPermissionMode: AcpPermissionMode,
  activeCanvasId: string,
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
          permissionMode: parsed.permissionMode ?? fallbackPermissionMode,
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
  );
}

function savePreviewDrawerSession(record: AcpSessionCardRecord): void {
  try {
    window.localStorage.setItem(
      PREVIEW_ACP_DRAWER_KEY,
      JSON.stringify({ ...record, sessionId: ACP_DRAWER_SESSION_ID, visible: false }),
    );
  } catch {
    // Ignore storage quota / private mode failures in browser preview
  }
}

function loadPreviewRecentCwds(): string[] {
  try {
    const raw = window.localStorage.getItem(PREVIEW_ACP_RECENT_CWDS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed.filter((v): v is string => typeof v === 'string')) : [];
  } catch {
    return [];
  }
}

function savePreviewRecentCwds(cwds: readonly string[]): void {
  try {
    window.localStorage.setItem(PREVIEW_ACP_RECENT_CWDS_KEY, JSON.stringify(cwds));
  } catch {
    // Ignore storage quota / private mode failures in browser preview
  }
}

function toDispatchedPulseEvent(
  targetSessionId: string,
  canvasId: string,
  action: string,
  sourceSessionId?: string | null,
): BusEvent {
  const trimmedSource = sourceSessionId?.trim() || undefined;
  return {
    topic: 'hub.acp.dispatched',
    source: trimmedSource ? `acp:${trimmedSource}` : 'acp:hub',
    payload: {
      action,
      targetSessionId,
      ...(trimmedSource ? { sourceSessionId: trimmedSource } : {}),
      canvasId,
    },
    ts: Date.now(),
  };
}

export interface CreateAcpSessionCardInput {
  engine: string;
  cwd: string;
  title?: string;
  canvasId?: string;
  systemPrompt?: string | null;
  modelId?: string;
  permissionMode?: AcpPermissionMode;
  parentSessionId?: string | null;
}

export interface SendAcpPromptOptions {
  sourceLabel?: string;
  wireText?: string;
}

export interface UpdateAcpSessionConfigPatch {
  title?: string;
  engine?: string;
  cwd?: string;
}

export interface UseAcpSessionsParams {
  activeCanvasId: string;
  activeCanvasName?: string;
  defaultPermissionMode?: DefaultAcpPermissionMode;
  defaultEngine?: string;
  bundles: readonly WidgetBundleDto[];
  agents: readonly DetectedAcpAgent[];
  showToast: (text: string, variant?: 'info' | 'success' | 'error') => void;
  onEmitPulseEvents?: (events: readonly BusEvent[]) => void;
}

export interface UseAcpSessionsResult {
  sessions: AcpSessionCardRecord[];
  drawerSession: AcpSessionCardRecord | null;
  drawerRuntime: AcpSessionRuntimeState;
  visibleSessions: AcpSessionCardRecord[];
  archivedSessions: AcpSessionCardRecord[];
  visibleLayoutItems: CanvasLayoutItem[];
  defaultCwd: string;
  recentCwds: string[];
  runtimeById: Record<string, AcpSessionRuntimeState>;
  focusSessionId: string | null;
  setFocusSessionId: React.Dispatch<React.SetStateAction<string | null>>;
  creatingSession: boolean;
  loadSessions: () => Promise<void>;
  notifyAutoResumed: (sessionIds: readonly string[]) => void;
  createSessionCard: (input: CreateAcpSessionCardInput) => Promise<AcpSessionCardRecord | null>;
  sendPrompt: (
    sessionId: string,
    text: string,
    options?: string | SendAcpPromptOptions,
  ) => Promise<void>;
  sendRoutedPrompt: (
    sessionId: string,
    text: string,
    sourceLabel?: string,
  ) => Promise<{ ok: boolean; sessionLabel?: string; error?: string }>;
  cancelTurn: (sessionId: string) => Promise<void>;
  respondPermission: (
    sessionId: string,
    requestId: string,
    decision: AcpPermissionDecision,
  ) => Promise<void>;
  setSessionModel: (sessionId: string, modelId: string) => Promise<void>;
  setSessionPermissionMode: (sessionId: string, permissionMode: AcpPermissionMode) => Promise<void>;
  updateSessionConfig: (
    sessionId: string,
    patch: UpdateAcpSessionConfigPatch,
  ) => Promise<AcpSessionCardRecord | null>;
  resetSession: (sessionId: string) => Promise<void>;
  disconnectSession: (sessionId: string) => Promise<void>;
  pickDirectory: (defaultPath?: string) => Promise<string | null>;
  recordRecentCwd: (cwd: string) => void;
  removeRecentCwd: (cwd: string) => Promise<void>;
  runQueuedPrompt: (sessionId: string, index: number) => Promise<void>;
  removeQueuedPrompt: (sessionId: string, index: number) => void;
  archiveSessionCard: (sessionId: string) => Promise<void>;
  restoreSessionCard: (
    sessionId: string,
    availableCanvasIds?: readonly string[],
  ) => Promise<AcpSessionCardRecord | null>;
  deleteArchivedSession: (sessionId: string) => Promise<void>;
  removeSessionCard: (sessionId: string) => Promise<void>;
  updateSessionLayout: (layout: CanvasLayoutItem, persist?: boolean) => void;
  updateSessionLayoutsBatch: (items: readonly CanvasLayoutItem[], persist?: boolean) => void;
  removeSessionsForCanvas: (canvasId: string) => void;
}

export function useAcpSessions({
  activeCanvasId,
  activeCanvasName,
  defaultPermissionMode = 'ask',
  defaultEngine = 'claude',
  bundles,
  agents,
  showToast,
  onEmitPulseEvents,
}: UseAcpSessionsParams): UseAcpSessionsResult {
  const initialDefaultPermMode = defaultToAcpPermissionMode(defaultPermissionMode);
  const initialDefaultCwd = isTauriRuntime() ? '' : '~/workspace/pulse-hub';
  const [sessions, setSessions] = useState<AcpSessionCardRecord[]>(() =>
    isTauriRuntime() ? [] : loadPreviewSessions(),
  );
  const [drawerSession, setDrawerSession] = useState<AcpSessionCardRecord | null>(() =>
    isTauriRuntime()
      ? null
      : loadPreviewDrawerSession(
          defaultEngine,
          initialDefaultCwd,
          initialDefaultPermMode,
          activeCanvasId,
        ),
  );
  const [runtimeById, setRuntimeById] = useState<Record<string, AcpSessionRuntimeState>>(() => {
    if (isTauriRuntime()) {
      return {
        [ACP_DRAWER_SESSION_ID]: createInitialAcpRuntimeState('idle'),
      };
    }
    const initial = loadPreviewSessions();
    const initialDrawer = loadPreviewDrawerSession(
      defaultEngine,
      initialDefaultCwd,
      initialDefaultPermMode,
      activeCanvasId,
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
  });
  const [defaultCwd, setDefaultCwd] = useState<string>(initialDefaultCwd);
  const [recentCwds, setRecentCwds] = useState<string[]>(() =>
    isTauriRuntime() ? [] : loadPreviewRecentCwds(),
  );
  const [focusSessionId, setFocusSessionId] = useState<string | null>(null);
  const [creatingSession, setCreatingSession] = useState(false);

  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const drawerSessionRef = useRef(drawerSession);
  drawerSessionRef.current = drawerSession;
  const drawerPermOverriddenRef = useRef(false);
  const runtimeRef = useRef(runtimeById);
  runtimeRef.current = runtimeById;
  const bundlesRef = useRef(bundles);
  bundlesRef.current = bundles;
  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  const activeCanvasIdRef = useRef(activeCanvasId);
  activeCanvasIdRef.current = activeCanvasId;
  const activeCanvasNameRef = useRef(activeCanvasName);
  activeCanvasNameRef.current = activeCanvasName;
  const defaultPermissionModeRef = useRef(defaultPermissionMode);
  defaultPermissionModeRef.current = defaultPermissionMode;
  const onEmitPulseEventsRef = useRef(onEmitPulseEvents);
  onEmitPulseEventsRef.current = onEmitPulseEvents;
  const defaultEngineRef = useRef(defaultEngine);
  defaultEngineRef.current = defaultEngine;

  const previewTimersRef = useRef<Map<string, number[]>>(new Map());
  const cancelledPreviewRef = useRef<Set<string>>(new Set());
  const suppressAutoQueueRef = useRef<Set<string>>(new Set());
  const hydratedOnceRef = useRef<Set<string>>(new Set());
  const notifiedAutoResumeIdsRef = useRef<Set<string>>(new Set());
  const unknownRefreshInFlightRef = useRef<Set<string>>(new Set());
  const loadSessionsRef = useRef<() => Promise<void>>(async () => {});

  const notifyAutoResumed = useCallback(
    (sessionIds: readonly string[]) => {
      const fresh = sessionIds
        .map((id) => id.trim())
        .filter((id) => id.length > 0 && !notifiedAutoResumeIdsRef.current.has(id));
      if (fresh.length === 0) return;
      for (const id of fresh) {
        notifiedAutoResumeIdsRef.current.add(id);
      }
      showToast(getDictionary().toasts.acpSessionsAutoResumed(fresh.length), 'info');
    },
    [showToast],
  );

  const clearPreviewTimers = useCallback((sessionId: string) => {
    const timers = previewTimersRef.current.get(sessionId);
    if (timers) {
      for (const timer of timers) {
        window.clearTimeout(timer);
      }
      previewTimersRef.current.delete(sessionId);
    }
  }, []);

  useEffect(() => {
    const timersMap = previewTimersRef.current;
    return () => {
      for (const timers of timersMap.values()) {
        for (const timer of timers) {
          window.clearTimeout(timer);
        }
      }
      timersMap.clear();
    };
  }, []);

  const findSessionRecord = useCallback((sessionId: string): AcpSessionCardRecord | null => {
    if (sessionId === ACP_DRAWER_SESSION_ID) {
      return drawerSessionRef.current;
    }
    return sessionsRef.current.find((s) => s.sessionId === sessionId) ?? null;
  }, []);

  const syncRecordState = useCallback(
    (
      sessionId: string,
      patch: Partial<
        Pick<
          AcpSessionCardRecord,
          | 'canvasId'
          | 'title'
          | 'engine'
          | 'cwd'
          | 'status'
          | 'lastError'
          | 'timeline'
          | 'model'
          | 'modelId'
          | 'availableModels'
          | 'modelSwitchSupported'
          | 'permissionMode'
          | 'archived'
          | 'remoteSessionId'
          | 'systemPrompt'
        >
      >,
    ) => {
      if (sessionId === ACP_DRAWER_SESSION_ID) {
        setDrawerSession((prev) => {
          if (!prev) return prev;
          const next: AcpSessionCardRecord = {
            ...prev,
            ...patch,
            sessionId: ACP_DRAWER_SESSION_ID,
            visible: false,
            updatedAt: Date.now(),
          };
          drawerSessionRef.current = next;
          if (!isTauriRuntime()) {
            savePreviewDrawerSession(next);
          }
          return next;
        });
        return;
      }
      setSessions((prev) => {
        let changed = false;
        const next = prev.map((rec) => {
          if (rec.sessionId !== sessionId) return rec;
          changed = true;
          return { ...rec, ...patch, updatedAt: Date.now() };
        });
        if (changed && !isTauriRuntime()) {
          savePreviewSessions(next);
        }
        return changed ? next : prev;
      });
    },
    [],
  );

  const schedulePreviewTurn = useCallback(
    (sessionId: string, text: string, pushEvent: (ev: AcpStreamEventPayload) => void) => {
      clearPreviewTimers(sessionId);
      cancelledPreviewRef.current.delete(sessionId);
      const record = findSessionRecord(sessionId);
      const dirName = extractCwdName(record?.cwd ?? 'workspace');
      const permMode: AcpPermissionMode = record?.permissionMode ?? 'ask';
      const activeModel =
        record?.modelId ??
        getPreviewEngineModelPreset(record?.engine ?? 'claude').defaultModelId;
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
          if (cancelledPreviewRef.current.has(sessionId)) return;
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
        previewTimersRef.current.set(sessionId, timers);
        return;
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
        previewTimersRef.current.set(sessionId, timers);
        return;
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
        pushEvent({
          sessionId,
          kind: 'textChunk',
          text: asksQuestion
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

      previewTimersRef.current.set(sessionId, timers);
    },
    [clearPreviewTimers, findSessionRecord],
  );

  const buildCardWirePrompt = useCallback(
    (sessionId: string, cleanText: string): string => {
      const rec = findSessionRecord(sessionId);
      const runtimeItems = runtimeRef.current[sessionId]?.items ?? rec?.timeline ?? [];
      const hasPriorUserTurn = runtimeItems.some((item) => item.kind === 'user');
      if (hasPriorUserTurn) {
        return cleanText;
      }
      return buildAcpSessionCardPrompt(cleanText, {
        activeCanvasId: activeCanvasIdRef.current,
        canvasId: rec?.canvasId ?? activeCanvasIdRef.current,
        activeCanvasName: activeCanvasNameRef.current,
        sessionId,
        systemPrompt: rec?.systemPrompt ?? null,
      });
    },
    [findSessionRecord],
  );

  const dispatchBackendPromptRef = useRef<
    (
      sessionId: string,
      wireText: string,
      displayText: string,
      pushEvent: (ev: AcpStreamEventPayload) => void,
    ) => Promise<void>
  >(async () => {});

  const handleStreamEvent = useCallback(
    (payload: AcpStreamEventPayload) => {
      if (!payload || !payload.sessionId) return;
      const sid = payload.sessionId;
      if (
        sid !== ACP_DRAWER_SESSION_ID &&
        isTauriRuntime() &&
        !sessionsRef.current.some((rec) => rec.sessionId === sid) &&
        !unknownRefreshInFlightRef.current.has(sid)
      ) {
        unknownRefreshInFlightRef.current.add(sid);
        void loadSessionsRef.current().finally(() => {
          unknownRefreshInFlightRef.current.delete(sid);
        });
      }

      if (payload.kind === 'sessionMetaUpdated') {
        const metaPatch: Partial<AcpSessionCardRecord> = {};
        if (payload.remoteSessionId !== undefined) {
          metaPatch.remoteSessionId = payload.remoteSessionId;
        }
        if (payload.modelId !== undefined) {
          metaPatch.modelId = payload.modelId;
          metaPatch.model = payload.modelId;
        }
        if (payload.availableModels && payload.availableModels.length > 0) {
          metaPatch.availableModels = payload.availableModels;
        }
        if (payload.modelSwitchSupported !== undefined) {
          metaPatch.modelSwitchSupported = payload.modelSwitchSupported;
        }
        if (payload.permissionMode !== undefined) {
          metaPatch.permissionMode = payload.permissionMode;
        }
        syncRecordState(sid, metaPatch);
        return;
      }
      const prevState = runtimeRef.current[sid] ?? createInitialAcpRuntimeState();
      const nextState = reduceAcpEvent(prevState, payload);

      let queuedToRun: string | null = null;
      let finalState = nextState;

      const cancelledReason =
        payload.kind === 'turnFinished' &&
        ['cancelled', 'canceled'].includes(
          (payload.stopReason ?? payload.stop_reason ?? '').trim().toLowerCase(),
        );
      const suppressed = suppressAutoQueueRef.current.has(sid);
      const leftRunningNaturally =
        !isTauriRuntime() &&
        prevState.status === 'running' &&
        (nextState.status === 'done' || nextState.status === 'idle') &&
        !cancelledReason &&
        !suppressed &&
        getPendingPermissions(nextState).length === 0 &&
        nextState.queuedPrompts.length > 0;
      if (suppressed && nextState.status !== 'running') {
        suppressAutoQueueRef.current.delete(sid);
      }

      if (leftRunningNaturally) {
        queuedToRun = nextState.queuedPrompts[0];
        const queuedSource = nextState.queuedPromptSources?.[0] ?? null;
        finalState = appendUserPrompt(dequeuePromptAt(nextState, 0), queuedToRun, Date.now(), {
          source: queuedSource,
        });
      }

      const nextRuntimeMap = { ...runtimeRef.current, [sid]: finalState };
      runtimeRef.current = nextRuntimeMap;
      setRuntimeById(nextRuntimeMap);

      syncRecordState(sid, {
        status: finalState.status,
        lastError: finalState.lastError,
        ...(isTauriRuntime() ? {} : { timeline: finalState.items }),
      });

      if (queuedToRun) {
        const wirePrompt = buildCardWirePrompt(sid, queuedToRun);
        void dispatchBackendPromptRef.current(sid, wirePrompt, queuedToRun, handleStreamEvent);
      }

      if (!isTauriRuntime() && onEmitPulseEventsRef.current) {
        const targetRecord = sessionsRef.current.find((rec) => rec.sessionId === sid);
        const canvasId = targetRecord?.canvasId ?? activeCanvasIdRef.current;
        if (
          payload.kind === 'userPrompt' &&
          (payload.source?.kind === 'acp_spawn' || payload.source?.kind === 'acp_send')
        ) {
          onEmitPulseEventsRef.current([
            toDispatchedPulseEvent(sid, canvasId, payload.source.kind, payload.source.sessionId),
          ]);
        } else if (
          payload.kind === 'queueUpdated' &&
          payload.queuedPrompts.length > prevState.queuedPrompts.length
        ) {
          const added = payload.queuedPrompts.slice(prevState.queuedPrompts.length);
          const events: BusEvent[] = [];
          for (const item of added) {
            if (item.source?.kind === 'acp_spawn' || item.source?.kind === 'acp_send') {
              events.push(
                toDispatchedPulseEvent(sid, canvasId, item.source.kind, item.source.sessionId),
              );
            }
          }
          if (events.length > 0) {
            onEmitPulseEventsRef.current(events);
          }
        }
      }
    },
    [buildCardWirePrompt, syncRecordState],
  );

  dispatchBackendPromptRef.current = async (
    sessionId: string,
    wireText: string,
    displayText: string,
    pushEvent: (ev: AcpStreamEventPayload) => void,
  ) => {
    if (!isTauriRuntime()) {
      schedulePreviewTurn(sessionId, displayText, pushEvent);
      return;
    }

    try {
      await invoke<unknown>('acp_send_session_prompt', {
        sessionId,
        text: wireText,
        displayText,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      pushEvent({
        sessionId,
        kind: 'error',
        message,
      });
    }
  };

  const loadSessions = useCallback(async () => {
    const inheritedPermMode = defaultToAcpPermissionMode(defaultPermissionModeRef.current);
    if (!isTauriRuntime()) {
      const local = loadPreviewSessions().map((rec) => {
        const preset = getPreviewEngineModelPreset(rec.engine);
        return {
          ...rec,
          modelId: rec.modelId ?? preset.defaultModelId,
          availableModels:
            rec.availableModels && rec.availableModels.length > 0
              ? rec.availableModels
              : preset.availableModels,
          modelSwitchSupported: rec.modelSwitchSupported ?? preset.modelSwitchSupported,
          permissionMode: rec.permissionMode ?? 'ask',
        };
      });
      const localDrawerBase = loadPreviewDrawerSession(
        defaultEngineRef.current,
        '~/workspace/pulse-hub',
        inheritedPermMode,
        activeCanvasIdRef.current,
      );
      const localDrawer =
        !drawerPermOverriddenRef.current && (localDrawerBase.timeline?.length ?? 0) === 0
          ? { ...localDrawerBase, permissionMode: inheritedPermMode }
          : localDrawerBase;
      setDrawerSession(localDrawer);
      drawerSessionRef.current = localDrawer;
      setSessions(local);
      setRecentCwds(loadPreviewRecentCwds());
      setRuntimeById((prev) => {
        const next: Record<string, AcpSessionRuntimeState> = {
          [ACP_DRAWER_SESSION_ID]:
            prev[ACP_DRAWER_SESSION_ID] ??
            createInitialAcpRuntimeState(
              localDrawer.status,
              localDrawer.lastError ?? null,
              localDrawer.timeline ?? [],
            ),
        };
        for (const rec of local) {
          if (!rec.visible || rec.archivedAt != null) continue;
          next[rec.sessionId] =
            prev[rec.sessionId] ??
            createInitialAcpRuntimeState(rec.status, rec.lastError ?? null, rec.timeline ?? []);
        }
        runtimeRef.current = next;
        return next;
      });
      return;
    }

    try {
      const [records, cwd, recents, rawDrawerRec, autoResumeNotice] = await Promise.all([
        invoke<AcpSessionCardRecord[]>('acp_list_sessions'),
        invoke<string>('acp_default_cwd').catch(() => ''),
        invoke<string[]>('acp_list_recent_cwds').catch(() => []),
        invoke<AcpSessionCardRecord | null>('acp_get_drawer_session', {
          args: {
            canvasId: activeCanvasIdRef.current,
            engine: defaultEngineRef.current,
            permissionMode: inheritedPermMode,
          },
        }).catch(() => null),
        invoke<AcpAutoResumeNotice | null>('acp_take_auto_resume_notice').catch(() => null),
      ]);
      if (autoResumeNotice && Array.isArray(autoResumeNotice.sessionIds) && autoResumeNotice.sessionIds.length > 0) {
        notifyAutoResumed(autoResumeNotice.sessionIds);
      }
      if (cwd) setDefaultCwd(cwd);
      setRecentCwds(recents);
      setSessions(records);

      const resolvedDrawer =
        rawDrawerRec &&
        !drawerPermOverriddenRef.current &&
        (rawDrawerRec.timeline?.length ?? 0) === 0 &&
        rawDrawerRec.permissionMode !== inheritedPermMode
          ? { ...rawDrawerRec, permissionMode: inheritedPermMode }
          : rawDrawerRec;
      if (resolvedDrawer) {
        setDrawerSession(resolvedDrawer);
        drawerSessionRef.current = resolvedDrawer;
      }

      setRuntimeById((prev) => {
        const next: Record<string, AcpSessionRuntimeState> = {};
        if (resolvedDrawer) {
          const existingDrawer = prev[ACP_DRAWER_SESSION_ID];
          next[ACP_DRAWER_SESSION_ID] = existingDrawer
            ? {
                ...existingDrawer,
                status: resolvedDrawer.status,
                lastError: resolvedDrawer.lastError ?? existingDrawer.lastError,
              }
            : createInitialAcpRuntimeState(
                resolvedDrawer.status,
                resolvedDrawer.lastError ?? null,
                resolvedDrawer.timeline ?? [],
              );
        } else if (prev[ACP_DRAWER_SESSION_ID]) {
          next[ACP_DRAWER_SESSION_ID] = prev[ACP_DRAWER_SESSION_ID];
        }
        for (const rec of records) {
          if (!rec.visible || rec.archivedAt != null) continue;
          const existing = prev[rec.sessionId];
          next[rec.sessionId] = existing
            ? { ...existing, status: rec.status, lastError: rec.lastError ?? existing.lastError }
            : createInitialAcpRuntimeState(
                rec.status,
                rec.lastError ?? null,
                rec.timeline ?? [],
              );
        }
        runtimeRef.current = next;
        return next;
      });
      const hydrateTargets = [...records, ...(resolvedDrawer ? [resolvedDrawer] : [])];
      const needHydrate = hydrateTargets.filter((rec) => {
        if (!hydratedOnceRef.current.has(rec.sessionId)) return true;
        const cur = runtimeRef.current[rec.sessionId];
        return (rec.timeline?.length ?? 0) > (cur?.items.length ?? 0);
      });
      if (needHydrate.length > 0) {
        const snapshots = await Promise.all(
          needHydrate.map(async (rec) => {
            hydratedOnceRef.current.add(rec.sessionId);
            try {
              return await invoke<AcpSessionTimelineSnapshot>('acp_get_session_snapshot', {
                sessionId: rec.sessionId,
              });
            } catch {
              return null;
            }
          }),
        );
        if (snapshots.some(Boolean)) {
          setRuntimeById((prev) => {
            let changed = false;
            const next = { ...prev };
            for (const snap of snapshots) {
              if (!snap) continue;
              const hydrated = hydrateRuntimeFromSnapshot(snap);
              const cur = next[snap.sessionId];
              if (
                !cur ||
                (cur.items.length === 0 &&
                  cur.queuedPrompts.length === 0 &&
                  (hydrated.items.length > 0 || hydrated.queuedPrompts.length > 0)) ||
                hydrated.items.length > cur.items.length ||
                (cur.hydratedSeq === undefined &&
                  hydrated.items.length >= cur.items.length &&
                  (hydrated.items.length > 0 || hydrated.queuedPrompts.length > 0)) ||
                (cur.queuedPrompts.length === 0 && hydrated.queuedPrompts.length > 0)
              ) {
                next[snap.sessionId] = hydrated;
                changed = true;
              }
            }
            if (!changed) return prev;
            runtimeRef.current = next;
            return next;
          });
        }
      }
    } catch (err) {
      showToast(
        `${getDictionary().toasts.acpSessionsLoadFailed}：${err instanceof Error ? err.message : String(err)}`,
        'error',
      );
    }
  }, [notifyAutoResumed, showToast]);
  loadSessionsRef.current = loadSessions;

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  // Keep built-in drawer canvas_id synced and inherit defaultPermissionMode while not explicitly overridden
  useEffect(() => {
    const inheritedPerm = defaultToAcpPermissionMode(defaultPermissionMode);
    setDrawerSession((prev) => {
      if (!prev) return prev;
      const shouldSyncPerm = !drawerPermOverriddenRef.current && (prev.timeline?.length ?? 0) === 0;
      const nextPerm = shouldSyncPerm ? inheritedPerm : prev.permissionMode;
      if (prev.canvasId === activeCanvasId && prev.permissionMode === nextPerm) {
        return prev;
      }
      const next = {
        ...prev,
        canvasId: activeCanvasId,
        permissionMode: nextPerm,
        updatedAt: Date.now(),
      };
      drawerSessionRef.current = next;
      if (!isTauriRuntime() && window.localStorage.getItem(PREVIEW_ACP_DRAWER_KEY)) {
        savePreviewDrawerSession(next);
      }
      return next;
    });
  }, [activeCanvasId, defaultPermissionMode]);

  useEffect(() => {
    if (!isTauriRuntime()) {
      const onPreviewEvent = (event: Event) => {
        const detail = (event as CustomEvent<AcpStreamEventPayload | AcpStreamEventPayload[]>).detail;
        if (!detail) return;
        const list = Array.isArray(detail) ? detail : [detail];
        for (const item of list) {
          handleStreamEvent(item);
        }
      };
      window.addEventListener(PREVIEW_ACP_EVENT_NAME, onPreviewEvent);
      return () => {
        window.removeEventListener(PREVIEW_ACP_EVENT_NAME, onPreviewEvent);
      };
    }

    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listen<AcpStreamEventPayload>('acp-event', (ev) => {
      if (disposed) return;
      handleStreamEvent(ev.payload);
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [handleStreamEvent]);

  const createSessionCard = useCallback(
    async (input: CreateAcpSessionCardInput): Promise<AcpSessionCardRecord | null> => {
      const targetCanvasId = input.canvasId?.trim() || activeCanvasIdRef.current;
      const engineId = normalizeAcpEngineId(input.engine);
      const effectiveEngine = engineId === 'custom' ? input.engine.trim() || 'claude' : engineId;
      const cwd = input.cwd.trim() || defaultCwd || '~/workspace/pulse-hub';
      const title = input.title?.trim() || deriveDefaultAcpCardTitle(effectiveEngine, cwd);
      const matchedAgent = agentsRef.current.find(
        (a) => normalizeAcpEngineId(a.id) === normalizeAcpEngineId(effectiveEngine),
      );
      const parentSessionId = input.parentSessionId?.trim() || null;
      const slot = computeNextAcpCardLayout(
        bundlesRef.current,
        sessionsRef.current.filter((s) => s.visible && s.archivedAt == null),
        targetCanvasId,
        DEFAULT_ACP_CARD_WIDTH,
        DEFAULT_ACP_CARD_HEIGHT,
        parentSessionId,
      );

      const systemPrompt = input.systemPrompt?.trim() || null;
      const initialPermissionMode =
        input.permissionMode ?? defaultToAcpPermissionMode(defaultPermissionModeRef.current);
      setCreatingSession(true);
      try {
        let created: AcpSessionCardRecord;
        if (isTauriRuntime()) {
          created = await invoke<AcpSessionCardRecord>('acp_create_session', {
            args: {
              canvasId: targetCanvasId,
              title,
              engine: effectiveEngine,
              command: matchedAgent?.command ?? null,
              args: matchedAgent?.args ?? [],
              cwd,
              systemPrompt,
              modelId: input.modelId ?? null,
              permissionMode: initialPermissionMode,
              x: slot.x,
              y: slot.y,
              w: slot.w,
              h: slot.h,
              zIndex: slot.zIndex,
              pinned: false,
            },
          });
        } else {
          const now = Date.now();
          const preset = getPreviewEngineModelPreset(effectiveEngine);
          const initialModelId = input.modelId ?? preset.defaultModelId;
          created = {
            sessionId: `acp-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            canvasId: targetCanvasId,
            title,
            engine: effectiveEngine,
            command: matchedAgent?.command ?? null,
            args: matchedAgent?.args ?? [],
            cwd,
            remoteSessionId: null,
            model: initialModelId,
            systemPrompt,
            parentSessionId,
            archived: false,
            x: slot.x,
            y: slot.y,
            w: slot.w,
            h: slot.h,
            visible: true,
            zIndex: slot.zIndex,
            pinned: false,
            status: 'idle',
            lastError: null,
            modelId: initialModelId,
            availableModels: preset.availableModels,
            modelSwitchSupported: preset.modelSwitchSupported,
            permissionMode: initialPermissionMode,
            timeline: [],
            archivedAt: null,
            createdAt: now,
            updatedAt: now,
          };
        }

        const nextSessionsSnapshot = [...sessionsRef.current, created];
        sessionsRef.current = nextSessionsSnapshot;
        setSessions((prev) => {
          const next = [...prev, created];
          sessionsRef.current = next;
          if (!isTauriRuntime()) savePreviewSessions(next);
          return next;
        });
        if (!isTauriRuntime() && parentSessionId && onEmitPulseEventsRef.current) {
          onEmitPulseEventsRef.current([
            toDispatchedPulseEvent(created.sessionId, targetCanvasId, 'acp_spawn', parentSessionId),
          ]);
        }
        recordRecentCwd(created.cwd);
        setRuntimeById((prev) => {
          const next = {
            ...prev,
            [created.sessionId]: createInitialAcpRuntimeState(
              created.status,
              created.lastError ?? null,
              created.timeline ?? [],
            ),
          };
          runtimeRef.current = next;
          return next;
        });

        const meta = getAcpEngineMeta(created.engine);
        showToast(
          getDictionary().toasts.acpSessionCreated(meta.label, extractCwdName(created.cwd)),
          'success',
        );
        return created;
      } catch (err) {
        showToast(
          `${getDictionary().toasts.acpSessionCreateFailed}：${err instanceof Error ? err.message : String(err)}`,
          'error',
        );
        return null;
      } finally {
        setCreatingSession(false);
      }
    },
    [defaultCwd, showToast],
  );

  const sendPrompt = useCallback(
    async (
      sessionId: string,
      text: string,
      options?: string | SendAcpPromptOptions,
    ) => {
      const clean = text.trim();
      if (!clean) return;
      const opts: SendAcpPromptOptions =
        typeof options === 'string' ? { sourceLabel: options } : options ?? {};
      const sourceLabel = opts.sourceLabel;
      const wirePrompt = opts.wireText?.trim() || buildCardWirePrompt(sessionId, clean);
      if (isTauriRuntime()) {
        suppressAutoQueueRef.current.delete(sessionId);
        await dispatchBackendPromptRef.current(sessionId, wirePrompt, clean, handleStreamEvent);
        return;
      }
      const cur = runtimeRef.current[sessionId] ?? createInitialAcpRuntimeState();
      if (cur.status === 'running') {
        const queued = enqueuePrompt(cur, clean);
        const nextMap = { ...runtimeRef.current, [sessionId]: queued };
        runtimeRef.current = nextMap;
        setRuntimeById(nextMap);
        return;
      }

      suppressAutoQueueRef.current.delete(sessionId);
      const nextState = appendUserPrompt(cur, clean, Date.now(), sourceLabel);
      const nextMap = { ...runtimeRef.current, [sessionId]: nextState };
      runtimeRef.current = nextMap;
      setRuntimeById(nextMap);
      syncRecordState(sessionId, {
        status: 'running',
        lastError: null,
        ...(isTauriRuntime() ? {} : { timeline: nextState.items }),
      });

      await dispatchBackendPromptRef.current(sessionId, wirePrompt, clean, handleStreamEvent);
    },
    [buildCardWirePrompt, handleStreamEvent, syncRecordState],
  );

  const sendRoutedPrompt = useCallback(
    async (
      sessionId: string,
      text: string,
      sourceLabel?: string,
    ): Promise<{ ok: boolean; sessionLabel?: string; error?: string }> => {
      const clean = text.trim();
      const targetId = sessionId.trim();
      if (!targetId || !clean) {
        return {
          ok: false,
          error: getDictionary().notificationRules.routeFailedMissingTarget,
        };
      }
      const record = sessionsRef.current.find((s) => s.sessionId === targetId);
      if (!record || !record.visible) {
        return {
          ok: false,
          error: getDictionary().notificationRules.routeFailedMissingTarget,
        };
      }
      const sessionLabel =
        record.title?.trim() || deriveDefaultAcpCardTitle(record.engine, record.cwd);
      await sendPrompt(targetId, clean, sourceLabel);
      return { ok: true, sessionLabel };
    },
    [sendPrompt],
  );

  const cancelTurn = useCallback(
    async (sessionId: string) => {
      suppressAutoQueueRef.current.add(sessionId);
      if (!isTauriRuntime()) {
        cancelledPreviewRef.current.add(sessionId);
        clearPreviewTimers(sessionId);
        handleStreamEvent({
          sessionId,
          kind: 'statusChanged',
          status: 'idle',
          message: null,
        });
        return;
      }

      try {
        await invoke<boolean>('acp_cancel_session', { sessionId });
      } catch (err) {
        showToast(
          `${getDictionary().toasts.acpCancelFailed}：${err instanceof Error ? err.message : String(err)}`,
          'error',
        );
      }
    },
    [clearPreviewTimers, handleStreamEvent, showToast],
  );

  const respondPermission = useCallback(
    async (sessionId: string, requestId: string, decision: AcpPermissionDecision) => {
      if (!isTauriRuntime()) {
        const zh = isZhLocale();
        if (decision === 'allow_session') {
          if (sessionId === ACP_DRAWER_SESSION_ID) {
            drawerPermOverriddenRef.current = true;
          }
          syncRecordState(sessionId, { permissionMode: 'auto_session' });
        }
        handleStreamEvent({
          sessionId,
          kind: 'permissionResolved',
          requestId,
          decision,
          title: zh ? '权限确认' : 'Permission Confirmation',
        });
        const record = findSessionRecord(sessionId);
        const dirName = extractCwdName(record?.cwd ?? 'workspace');
        if (decision === 'reject') {
          handleStreamEvent({
            sessionId,
            kind: 'textChunk',
            text: zh
              ? `已按你的选择跳过对 ${dirName} 的变更操作。`
              : `Skipped changes in ${dirName} per your choice.`,
          });
        } else {
          handleStreamEvent({
            sessionId,
            kind: 'toolCall',
            title: zh ? `完成 ${dirName} 授权操作` : `Apply authorized change in ${dirName}`,
            status: 'completed',
            toolKind: 'edit',
          });
          handleStreamEvent({
            sessionId,
            kind: 'textChunk',
            text: zh
              ? `已完成授权操作并验证 ${dirName} 变更通过。`
              : `Completed authorized change and verified ${dirName}.`,
          });
        }
        handleStreamEvent({
          sessionId,
          kind: 'turnFinished',
          stopReason: 'end_turn',
        });
        return;
      }

      try {
        await invoke<void>('acp_respond_permission', {
          args: { sessionId, requestId, decision },
        });
      } catch (err) {
        showToast(
          `${getDictionary().toasts.acpPermissionFailed}：${err instanceof Error ? err.message : String(err)}`,
          'error',
        );
      }
    },
    [findSessionRecord, handleStreamEvent, showToast, syncRecordState],
  );

  const setSessionModel = useCallback(
    async (sessionId: string, modelId: string) => {
      const cleanModel = modelId.trim();
      if (!cleanModel) return;
      const currentRec = findSessionRecord(sessionId);
      if (currentRec?.modelSwitchSupported === false) {
        showToast(getDictionary().toasts.acpSessionModelUnsupported, 'info');
        return;
      }

      if (!isTauriRuntime()) {
        syncRecordState(sessionId, { modelId: cleanModel, model: cleanModel });
        return;
      }

      try {
        const res = await invoke<AcpModelSetResult>('acp_set_session_model', {
          args: { sessionId, modelId: cleanModel },
        });
        const nextModel = res.currentModelId ?? (res.supported ? cleanModel : currentRec?.modelId);
        syncRecordState(sessionId, {
          modelId: nextModel,
          model: nextModel,
          modelSwitchSupported: res.supported,
        });
        if (!res.supported) {
          showToast(getDictionary().toasts.acpSessionModelUnsupported, 'info');
        }
      } catch (err) {
        syncRecordState(sessionId, { modelSwitchSupported: false });
        showToast(
          `${getDictionary().toasts.acpSessionModelUnsupported}${err instanceof Error && err.message ? ` (${err.message})` : ''}`,
          'info',
        );
      }
    },
    [findSessionRecord, showToast, syncRecordState],
  );

  const setSessionPermissionMode = useCallback(
    async (sessionId: string, permissionMode: AcpPermissionMode) => {
      if (sessionId === ACP_DRAWER_SESSION_ID) {
        drawerPermOverriddenRef.current = true;
      }
      syncRecordState(sessionId, { permissionMode });

      if (!isTauriRuntime()) {
        const cur = runtimeRef.current[sessionId];
        const pending = getPendingPermissions(cur);
        if (pending.length > 0 && permissionMode !== 'ask') {
          const decision: AcpPermissionDecision =
            permissionMode === 'auto_session' ? 'allow_session' : 'reject';
          for (const item of pending) {
            handleStreamEvent({
              sessionId,
              kind: 'permissionResolved',
              requestId: item.requestId,
              decision,
              title: item.title,
            });
          }
          if (decision === 'allow_session') {
            handleStreamEvent({
              sessionId,
              kind: 'textChunk',
              text: isZhLocale()
                ? '已切换为「本会话自动允许」，并自动放行待处理权限请求。'
                : 'Switched to Auto-Allow Session and approved pending requests.',
            });
          } else {
            handleStreamEvent({
              sessionId,
              kind: 'textChunk',
              text: isZhLocale()
                ? '已切换为「只读规划」，并拒绝当前写操作权限请求。'
                : 'Switched to Read-Only Plan and denied pending mutating request.',
            });
          }
          handleStreamEvent({
            sessionId,
            kind: 'turnFinished',
            stopReason: 'end_turn',
          });
        }
        return;
      }

      try {
        await invoke<boolean>('acp_set_session_permission_mode', {
          args: { sessionId, permissionMode },
        });
      } catch (err) {
        showToast(
          `${getDictionary().toasts.acpPermissionFailed}：${err instanceof Error ? err.message : String(err)}`,
          'error',
        );
      }
    },
    [handleStreamEvent, showToast, syncRecordState],
  );

  const pickDirectory = useCallback(
    async (defaultPath?: string): Promise<string | null> => {
      if (!isTauriRuntime()) {
        showToast(getDictionary().toasts.acpBrowsePreviewUnsupported, 'info');
        return null;
      }
      try {
        const picked = await invoke<string | null>('acp_pick_directory', {
          args: {
            defaultPath: defaultPath?.trim() || defaultCwd || undefined,
            title: getDictionary().acpSession.browseCwdTitle,
          },
        });
        return picked && picked.trim() ? picked.trim() : null;
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), 'error');
        return null;
      }
    },
    [defaultCwd, showToast],
  );

  const recordRecentCwd = useCallback((cwd: string) => {
    const clean = cwd.trim();
    if (!clean) return;
    setRecentCwds((prev) => {
      const next = recordRecentCwdList(prev, clean);
      if (!isTauriRuntime()) savePreviewRecentCwds(next);
      return next;
    });
  }, []);

  const updateSessionConfig = useCallback(
    async (
      sessionId: string,
      patch: UpdateAcpSessionConfigPatch,
    ): Promise<AcpSessionCardRecord | null> => {
      const existing = findSessionRecord(sessionId);
      const nextEngineRaw = patch.engine?.trim();
      const normalizedEngine = nextEngineRaw
        ? normalizeAcpEngineId(nextEngineRaw) === 'custom'
          ? nextEngineRaw
          : normalizeAcpEngineId(nextEngineRaw)
        : existing?.engine ?? 'claude';
      const nextCwd = patch.cwd?.trim() || existing?.cwd || defaultCwd || '~/workspace/pulse-hub';
      const nextTitle =
        patch.title?.trim() ||
        deriveDefaultAcpCardTitle(normalizedEngine, nextCwd);

      let updated: AcpSessionCardRecord | null = null;
      if (isTauriRuntime()) {
        try {
          const matchedAgent = agentsRef.current.find(
            (a) => normalizeAcpEngineId(a.id) === normalizeAcpEngineId(normalizedEngine),
          );
          updated = await invoke<AcpSessionCardRecord>('acp_update_session_config', {
            args: {
              sessionId,
              title: patch.title ?? null,
              engine: patch.engine ? normalizedEngine : null,
              cwd: patch.cwd ? nextCwd : null,
              command: patch.engine ? matchedAgent?.command ?? null : null,
              args: patch.engine ? matchedAgent?.args ?? [] : null,
            },
          });
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), 'error');
          return null;
        }
      } else if (existing) {
        const engineChanged = normalizedEngine !== existing.engine;
        const cwdChanged = nextCwd !== existing.cwd;
        const preset = getPreviewEngineModelPreset(normalizedEngine);
        updated = {
          ...existing,
          title: nextTitle,
          engine: normalizedEngine,
          cwd: nextCwd,
          remoteSessionId: engineChanged || cwdChanged ? null : existing.remoteSessionId,
          status: engineChanged || cwdChanged ? 'idle' : existing.status,
          lastError: engineChanged || cwdChanged ? null : existing.lastError,
          modelId: engineChanged ? preset.defaultModelId : existing.modelId,
          model: engineChanged ? preset.defaultModelId : existing.model,
          availableModels: engineChanged ? preset.availableModels : existing.availableModels,
          modelSwitchSupported: engineChanged
            ? preset.modelSwitchSupported
            : existing.modelSwitchSupported,
          updatedAt: Date.now(),
        };
      }

      if (!updated) return null;
      if (updated.cwd) {
        recordRecentCwd(updated.cwd);
      }
      if (sessionId === ACP_DRAWER_SESSION_ID) {
        const finalUpdated = { ...updated, visible: false, archived: false };
        setDrawerSession(finalUpdated);
        drawerSessionRef.current = finalUpdated;
        if (!isTauriRuntime()) savePreviewDrawerSession(finalUpdated);
      } else {
        setSessions((prev) => {
          const next = prev.map((rec) => (rec.sessionId === sessionId ? updated! : rec));
          if (!isTauriRuntime()) savePreviewSessions(next);
          return next;
        });
      }
      setRuntimeById((prev) => {
        const cur = prev[sessionId];
        if (!cur) return prev;
        const nextState = {
          ...cur,
          status: updated!.status,
          lastError: updated!.lastError ?? null,
        };
        const nextMap = { ...prev, [sessionId]: nextState };
        runtimeRef.current = nextMap;
        return nextMap;
      });
      return updated;
    },
    [defaultCwd, findSessionRecord, recordRecentCwd, showToast],
  );

  const resetSession = useCallback(
    async (sessionId: string) => {
      clearPreviewTimers(sessionId);
      cancelledPreviewRef.current.add(sessionId);
      suppressAutoQueueRef.current.add(sessionId);

      if (isTauriRuntime()) {
        try {
          await invoke<boolean>('acp_reset_session', { sessionId });
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), 'error');
          return;
        }
      }

      const freshRuntime = createInitialAcpRuntimeState('idle');
      const nextMap = { ...runtimeRef.current, [sessionId]: freshRuntime };
      runtimeRef.current = nextMap;
      setRuntimeById(nextMap);
      syncRecordState(sessionId, {
        status: 'idle',
        lastError: null,
        remoteSessionId: null,
        timeline: [],
      });
    },
    [clearPreviewTimers, showToast, syncRecordState],
  );

  const disconnectSession = useCallback(
    async (sessionId: string) => {
      clearPreviewTimers(sessionId);
      if (isTauriRuntime()) {
        await invoke<boolean>('acp_disconnect_session', { sessionId }).catch(() => false);
      }
      syncRecordState(sessionId, { status: 'idle' });
    },
    [clearPreviewTimers, syncRecordState],
  );

  const removeRecentCwd = useCallback(
    async (cwd: string) => {
      if (!isTauriRuntime()) {
        setRecentCwds((prev) => {
          const next = removeRecentCwdList(prev, cwd);
          savePreviewRecentCwds(next);
          return next;
        });
        return;
      }
      try {
        const next = await invoke<string[]>('acp_remove_recent_cwd', {
          args: { cwd },
        });
        setRecentCwds(next);
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), 'error');
      }
    },
    [showToast],
  );

  const runQueuedPrompt = useCallback(
    async (sessionId: string, index: number) => {
      if (isTauriRuntime()) {
        suppressAutoQueueRef.current.delete(sessionId);
        try {
          await invoke<unknown>('acp_run_queued_prompt', { sessionId, index });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          handleStreamEvent({
            sessionId,
            kind: 'error',
            message,
          });
        }
        return;
      }
      const cur = runtimeRef.current[sessionId];
      if (!cur || cur.status === 'running') return;
      const targetText = cur.queuedPrompts[index];
      if (!targetText) return;
      const targetSource = cur.queuedPromptSources?.[index] ?? null;
      const wirePrompt = buildCardWirePrompt(sessionId, targetText);
      suppressAutoQueueRef.current.delete(sessionId);
      const nextState = appendUserPrompt(dequeuePromptAt(cur, index), targetText, Date.now(), {
        source: targetSource,
      });
      const nextMap = { ...runtimeRef.current, [sessionId]: nextState };
      runtimeRef.current = nextMap;
      setRuntimeById(nextMap);
      syncRecordState(sessionId, {
        status: 'running',
        lastError: null,
        ...(isTauriRuntime() ? {} : { timeline: nextState.items }),
      });
      await dispatchBackendPromptRef.current(sessionId, wirePrompt, targetText, handleStreamEvent);
    },
    [buildCardWirePrompt, handleStreamEvent, syncRecordState],
  );

  const removeQueuedPrompt = useCallback(
    (sessionId: string, index: number) => {
      if (isTauriRuntime()) {
        void invoke<unknown>('acp_remove_queued_prompt', { sessionId, index }).catch((err) => {
          showToast(err instanceof Error ? err.message : String(err), 'error');
        });
        return;
      }
      const cur = runtimeRef.current[sessionId];
      if (!cur) return;
      const nextState = dequeuePromptAt(cur, index);
      const nextMap = { ...runtimeRef.current, [sessionId]: nextState };
      runtimeRef.current = nextMap;
      setRuntimeById(nextMap);
    },
    [showToast],
  );

  const deleteArchivedSession = useCallback(
    async (sessionId: string) => {
      clearPreviewTimers(sessionId);
      if (isTauriRuntime()) {
        try {
          await invoke<boolean>('acp_destroy_session', { sessionId });
        } catch (err) {
          showToast(
            `${getDictionary().toasts.acpDeleteFailed}：${err instanceof Error ? err.message : String(err)}`,
            'error',
          );
          return;
        }
      }

      setSessions((prev) => {
        const next = prev.filter((s) => s.sessionId !== sessionId);
        if (!isTauriRuntime()) savePreviewSessions(next);
        return next;
      });
      setRuntimeById((prev) => {
        const next = { ...prev };
        delete next[sessionId];
        runtimeRef.current = next;
        return next;
      });
      setFocusSessionId((cur) => (cur === sessionId ? null : cur));
    },
    [clearPreviewTimers, showToast],
  );

  const archiveSessionCard = useCallback(
    async (sessionId: string) => {
      clearPreviewTimers(sessionId);
      const target = sessionsRef.current.find((s) => s.sessionId === sessionId);
      const timeline = runtimeRef.current[sessionId]?.items ?? target?.timeline ?? [];

      let archivedRecord: AcpSessionCardRecord | null = null;
      if (isTauriRuntime()) {
        try {
          archivedRecord = await invoke<AcpSessionCardRecord | null>('acp_archive_session', {
            args: { sessionId, timeline },
          });
        } catch (err) {
          showToast(
            `${getDictionary().toasts.acpDeleteFailed}：${err instanceof Error ? err.message : String(err)}`,
            'error',
          );
          return;
        }
      }

      const archivedAt = archivedRecord?.archivedAt ?? Date.now();
      setSessions((prev) => {
        const next = prev.map((rec) => {
          if (rec.sessionId !== sessionId) return rec;
          return (
            archivedRecord ?? {
              ...rec,
              visible: false,
              archived: true,
              status: 'idle' as const,
              archivedAt,
              timeline,
              updatedAt: archivedAt,
            }
          );
        });
        if (!isTauriRuntime()) savePreviewSessions(next);
        return next;
      });
      setRuntimeById((prev) => {
        const next = { ...prev };
        delete next[sessionId];
        runtimeRef.current = next;
        return next;
      });
      setFocusSessionId((cur) => (cur === sessionId ? null : cur));
      if (target) {
        showToast(getDictionary().toasts.acpSessionArchived(target.title), 'info');
      }
    },
    [clearPreviewTimers, showToast],
  );

  const restoreSessionCard = useCallback(
    async (
      sessionId: string,
      availableCanvasIds?: readonly string[],
    ): Promise<AcpSessionCardRecord | null> => {
      const target = sessionsRef.current.find((s) => s.sessionId === sessionId);
      if (!target) return null;

      let restored: AcpSessionCardRecord | null = null;
      if (isTauriRuntime()) {
        try {
          restored = await invoke<AcpSessionCardRecord | null>('acp_restore_session', {
            args: {
              sessionId,
              fallbackCanvasId: activeCanvasIdRef.current,
            },
          });
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), 'error');
          return null;
        }
      } else {
        const canvasExists =
          !availableCanvasIds || availableCanvasIds.includes(target.canvasId);
        const targetCanvasId = canvasExists ? target.canvasId : activeCanvasIdRef.current;
        const maxZ = sessionsRef.current
          .filter((s) => s.visible && s.archivedAt == null && s.canvasId === targetCanvasId)
          .reduce((acc, s) => Math.max(acc, s.zIndex), 0);
        restored = {
          ...target,
          canvasId: targetCanvasId,
          visible: true,
          archived: false,
          archivedAt: null,
          status: 'idle',
          zIndex: Math.max(target.zIndex, maxZ + 1),
          updatedAt: Date.now(),
        };
      }

      if (!restored) return null;
      const finalRestored = restored;
      setSessions((prev) => {
        const exists = prev.some((s) => s.sessionId === finalRestored.sessionId);
        const next = exists
          ? prev.map((s) => (s.sessionId === finalRestored.sessionId ? finalRestored : s))
          : [...prev, finalRestored];
        if (!isTauriRuntime()) savePreviewSessions(next);
        return next;
      });
      setRuntimeById((prev) => {
        const next = {
          ...prev,
          [finalRestored.sessionId]: createInitialAcpRuntimeState(
            finalRestored.status,
            finalRestored.lastError ?? null,
            finalRestored.timeline ?? [],
          ),
        };
        runtimeRef.current = next;
        return next;
      });
      showToast(getDictionary().toasts.acpSessionRestored(finalRestored.title), 'success');
      return finalRestored;
    },
    [showToast],
  );

  const removeSessionCard = deleteArchivedSession;

  const updateSessionLayoutsBatch = useCallback(
    (items: readonly CanvasLayoutItem[], persist = false) => {
      if (items.length === 0) return;
      const byId = new Map(items.map((item) => [item.widgetId, item]));
      setSessions((prev) => {
        let changed = false;
        const next = prev.map((rec) => {
          const match = byId.get(rec.sessionId);
          if (!match) return rec;
          changed = true;
          return {
            ...rec,
            canvasId: match.canvasId,
            x: match.x,
            y: match.y,
            w: match.w,
            h: match.h,
            visible: match.visible,
            zIndex: match.zIndex,
            pinned: Boolean(match.pinned),
            updatedAt: Date.now(),
          };
        });
        if (changed && !isTauriRuntime()) {
          savePreviewSessions(next);
        }
        return changed ? next : prev;
      });

      if (persist && isTauriRuntime()) {
        for (const item of items) {
          if (!sessionsRef.current.some((s) => s.sessionId === item.widgetId)) continue;
          void invoke<boolean>('acp_update_session_layout', {
            args: {
              sessionId: item.widgetId,
              canvasId: item.canvasId,
              x: item.x,
              y: item.y,
              w: item.w,
              h: item.h,
              visible: item.visible,
              zIndex: item.zIndex,
              pinned: Boolean(item.pinned),
            },
          }).catch((err) => {
            console.warn('acp_update_session_layout failed:', err);
          });
        }
      }
    },
    [],
  );

  const updateSessionLayout = useCallback(
    (layout: CanvasLayoutItem, persist = false) => {
      updateSessionLayoutsBatch([layout], persist);
    },
    [updateSessionLayoutsBatch],
  );

  const removeSessionsForCanvas = useCallback(
    (canvasId: string) => {
      const removedIds = sessionsRef.current
        .filter((s) => s.canvasId === canvasId)
        .map((s) => s.sessionId);
      for (const sid of removedIds) {
        clearPreviewTimers(sid);
      }
      setSessions((prev) => {
        const next = prev.filter((s) => s.canvasId !== canvasId);
        if (!isTauriRuntime()) savePreviewSessions(next);
        return next;
      });
      setRuntimeById((prev) => {
        const next = { ...prev };
        for (const sid of removedIds) {
          delete next[sid];
        }
        runtimeRef.current = next;
        return next;
      });
      setFocusSessionId((cur) => (cur && removedIds.includes(cur) ? null : cur));
    },
    [clearPreviewTimers],
  );

  const visibleSessions = useMemo(
    () => sessions.filter((s) => s.visible && s.archivedAt == null && s.canvasId === activeCanvasId),
    [sessions, activeCanvasId],
  );

  const archivedSessions = useMemo(
    () =>
      sessions
        .filter((s) => !s.visible || s.archivedAt != null)
        .sort((a, b) => (b.archivedAt ?? b.updatedAt) - (a.archivedAt ?? a.updatedAt)),
    [sessions],
  );

  const visibleLayoutItems = useMemo(
    () => visibleSessions.map(acpRecordToCanvasLayoutItem),
    [visibleSessions],
  );

  const drawerRuntime = useMemo(
    () => runtimeById[ACP_DRAWER_SESSION_ID] ?? createInitialAcpRuntimeState('idle'),
    [runtimeById],
  );

  return {
    sessions,
    drawerSession,
    drawerRuntime,
    visibleSessions,
    archivedSessions,
    visibleLayoutItems,
    defaultCwd,
    recentCwds,
    runtimeById,
    focusSessionId,
    setFocusSessionId,
    creatingSession,
    loadSessions,
    notifyAutoResumed,
    createSessionCard,
    sendPrompt,
    sendRoutedPrompt,
    cancelTurn,
    respondPermission,
    setSessionModel,
    setSessionPermissionMode,
    updateSessionConfig,
    resetSession,
    disconnectSession,
    pickDirectory,
    recordRecentCwd,
    removeRecentCwd,
    runQueuedPrompt,
    removeQueuedPrompt,
    archiveSessionCard,
    restoreSessionCard,
    deleteArchivedSession,
    removeSessionCard,
    updateSessionLayout,
    updateSessionLayoutsBatch,
    removeSessionsForCanvas,
  };
}
