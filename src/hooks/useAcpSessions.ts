import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type {
  AcpPermissionDecision,
  AcpSessionCardRecord,
  AcpSessionStatus,
  CanvasLayoutItem,
  WidgetBundleDto,
} from '../generated/protocol';
import {
  acpRecordToCanvasLayoutItem,
  appendUserPrompt,
  computeNextAcpCardLayout,
  createInitialAcpRuntimeState,
  dequeuePromptAt,
  deriveDefaultAcpCardTitle,
  enqueuePrompt,
  extractCwdName,
  getAcpEngineMeta,
  getPendingPermissions,
  hydrateRuntimeFromSnapshot,
  normalizeAcpEngineId,
  reduceAcpEvent,
  type AcpSessionRuntimeState,
  type AcpSessionTimelineSnapshot,
  type AcpStreamEventPayload,
} from '../canvas-runtime/acpSessionTimeline';
import { buildAcpSessionCardPrompt, type DetectedAcpAgent } from '../theme/agentConfig';
import { getDictionary, isZhLocale } from '../i18n';

const PREVIEW_ACP_SESSIONS_KEY = 'pulse-hub:preview:acp-sessions';
const PREVIEW_ACP_EVENT_NAME = 'pulse-hub:preview-acp-event';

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

export interface CreateAcpSessionCardInput {
  engine: string;
  cwd: string;
  title?: string;
  canvasId?: string;
}

export interface UseAcpSessionsParams {
  activeCanvasId: string;
  activeCanvasName?: string;
  bundles: readonly WidgetBundleDto[];
  agents: readonly DetectedAcpAgent[];
  showToast: (text: string, variant?: 'info' | 'success' | 'error') => void;
}

export interface UseAcpSessionsResult {
  sessions: AcpSessionCardRecord[];
  visibleSessions: AcpSessionCardRecord[];
  visibleLayoutItems: CanvasLayoutItem[];
  defaultCwd: string;
  runtimeById: Record<string, AcpSessionRuntimeState>;
  focusSessionId: string | null;
  setFocusSessionId: React.Dispatch<React.SetStateAction<string | null>>;
  creatingSession: boolean;
  loadSessions: () => Promise<void>;
  createSessionCard: (input: CreateAcpSessionCardInput) => Promise<AcpSessionCardRecord | null>;
  sendPrompt: (sessionId: string, text: string) => Promise<void>;
  cancelTurn: (sessionId: string) => Promise<void>;
  respondPermission: (
    sessionId: string,
    requestId: string,
    decision: AcpPermissionDecision,
  ) => Promise<void>;
  runQueuedPrompt: (sessionId: string, index: number) => Promise<void>;
  removeQueuedPrompt: (sessionId: string, index: number) => void;
  removeSessionCard: (sessionId: string) => Promise<void>;
  updateSessionLayout: (layout: CanvasLayoutItem, persist?: boolean) => void;
  updateSessionLayoutsBatch: (items: readonly CanvasLayoutItem[], persist?: boolean) => void;
  removeSessionsForCanvas: (canvasId: string) => void;
}

export function useAcpSessions({
  activeCanvasId,
  activeCanvasName,
  bundles,
  agents,
  showToast,
}: UseAcpSessionsParams): UseAcpSessionsResult {
  const [sessions, setSessions] = useState<AcpSessionCardRecord[]>(() =>
    isTauriRuntime() ? [] : loadPreviewSessions(),
  );
  const [runtimeById, setRuntimeById] = useState<Record<string, AcpSessionRuntimeState>>(() => {
    if (isTauriRuntime()) return {};
    const initial = loadPreviewSessions();
    const map: Record<string, AcpSessionRuntimeState> = {};
    for (const s of initial) {
      map[s.sessionId] = createInitialAcpRuntimeState(s.status, s.lastError ?? null);
    }
    return map;
  });
  const [defaultCwd, setDefaultCwd] = useState<string>(() =>
    isTauriRuntime() ? '' : '~/workspace/pulse-hub',
  );
  const [focusSessionId, setFocusSessionId] = useState<string | null>(null);
  const [creatingSession, setCreatingSession] = useState(false);

  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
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

  const previewTimersRef = useRef<Map<string, number[]>>(new Map());
  const cancelledPreviewRef = useRef<Set<string>>(new Set());
  const suppressAutoQueueRef = useRef<Set<string>>(new Set());
  const hydratedOnceRef = useRef<Set<string>>(new Set());
  const unknownRefreshInFlightRef = useRef<Set<string>>(new Set());
  const loadSessionsRef = useRef<() => Promise<void>>(async () => {});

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

  const syncRecordStatus = useCallback(
    (sessionId: string, status: AcpSessionStatus, lastError: string | null) => {
      setSessions((prev) => {
        let changed = false;
        const next = prev.map((rec) => {
          if (rec.sessionId !== sessionId) return rec;
          if (rec.status === status && (rec.lastError ?? null) === lastError) return rec;
          changed = true;
          return { ...rec, status, lastError, updatedAt: Date.now() };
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
      const record = sessionsRef.current.find((s) => s.sessionId === sessionId);
      const dirName = extractCwdName(record?.cwd ?? 'workspace');
      const lower = text.toLowerCase();
      const needsPermission =
        text.includes('写入') ||
        text.includes('权限') ||
        text.includes('审批') ||
        lower.includes('permission') ||
        lower.includes('approve');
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
            ? `正在检查 ${dirName} 目录结构并梳理相关实现路径`
            : `Inspecting ${dirName} structure and tracing relevant code paths`,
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

      if (needsPermission) {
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

      addTimer(340, () => {
        pushEvent({
          sessionId,
          kind: 'textChunk',
          text: asksQuestion
            ? zh
              ? `已定位 ${dirName} 中的关键模块。接下来直接应用最小改动并运行测试吗？`
              : `Located key modules in ${dirName}. Apply the minimal fix and run tests next?`
            : zh
              ? `已在 ${dirName} 完成检查与整理：核心路径结构清晰，未发现阻塞问题。`
              : `Completed inspection in ${dirName}: core paths look healthy with no blockers.`,
        });
        pushEvent({
          sessionId,
          kind: 'turnFinished',
          stopReason: asksQuestion ? 'waiting' : 'end_turn',
        });
      });

      previewTimersRef.current.set(sessionId, timers);
    },
    [clearPreviewTimers],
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
      if (!payload || !payload.sessionId || payload.sessionId === 'acp-drawer') return;
      const sid = payload.sessionId;
      if (
        isTauriRuntime() &&
        !sessionsRef.current.some((rec) => rec.sessionId === sid) &&
        !unknownRefreshInFlightRef.current.has(sid)
      ) {
        unknownRefreshInFlightRef.current.add(sid);
        void loadSessionsRef.current().finally(() => {
          unknownRefreshInFlightRef.current.delete(sid);
        });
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

      syncRecordStatus(sid, finalState.status, finalState.lastError);

      if (queuedToRun) {
        const rec = sessionsRef.current.find((s) => s.sessionId === sid);
        const wirePrompt = buildAcpSessionCardPrompt(queuedToRun, {
          activeCanvasId: activeCanvasIdRef.current,
          canvasId: rec?.canvasId ?? activeCanvasIdRef.current,
          activeCanvasName: activeCanvasNameRef.current,
          sessionId: sid,
        });
        void dispatchBackendPromptRef.current(sid, wirePrompt, queuedToRun, handleStreamEvent);
      }
    },
    [syncRecordStatus],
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
    if (!isTauriRuntime()) {
      const local = loadPreviewSessions();
      setSessions(local);
      setRuntimeById((prev) => {
        const next: Record<string, AcpSessionRuntimeState> = {};
        for (const rec of local) {
          next[rec.sessionId] =
            prev[rec.sessionId] ?? createInitialAcpRuntimeState(rec.status, rec.lastError ?? null);
        }
        runtimeRef.current = next;
        return next;
      });
      return;
    }

    try {
      const [records, cwd] = await Promise.all([
        invoke<AcpSessionCardRecord[]>('acp_list_sessions'),
        invoke<string>('acp_default_cwd').catch(() => ''),
      ]);
      if (cwd) setDefaultCwd(cwd);
      setSessions(records);
      setRuntimeById((prev) => {
        const next: Record<string, AcpSessionRuntimeState> = {};
        for (const rec of records) {
          const existing = prev[rec.sessionId];
          next[rec.sessionId] = existing
            ? { ...existing, status: rec.status, lastError: rec.lastError ?? existing.lastError }
            : createInitialAcpRuntimeState(rec.status, rec.lastError ?? null);
        }
        runtimeRef.current = next;
        return next;
      });
      const needHydrate = records.filter((rec) => !hydratedOnceRef.current.has(rec.sessionId));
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
  }, [showToast]);
  loadSessionsRef.current = loadSessions;

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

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
      const slot = computeNextAcpCardLayout(bundlesRef.current, sessionsRef.current, targetCanvasId);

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
          created = {
            sessionId: `acp-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            canvasId: targetCanvasId,
            title,
            engine: effectiveEngine,
            command: matchedAgent?.command ?? null,
            args: matchedAgent?.args ?? [],
            cwd,
            remoteSessionId: null,
            model: null,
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
            createdAt: now,
            updatedAt: now,
          };
        }

        setSessions((prev) => {
          const next = [...prev, created];
          if (!isTauriRuntime()) savePreviewSessions(next);
          return next;
        });
        setRuntimeById((prev) => {
          const next = {
            ...prev,
            [created.sessionId]: createInitialAcpRuntimeState(
              created.status,
              created.lastError ?? null,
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
    async (sessionId: string, text: string) => {
      const clean = text.trim();
      if (!clean) return;
      if (isTauriRuntime()) {
        suppressAutoQueueRef.current.delete(sessionId);
        const rec = sessionsRef.current.find((s) => s.sessionId === sessionId);
        const wirePrompt = buildAcpSessionCardPrompt(clean, {
          activeCanvasId: activeCanvasIdRef.current,
          canvasId: rec?.canvasId ?? activeCanvasIdRef.current,
          activeCanvasName: activeCanvasNameRef.current,
          sessionId,
        });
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
      const nextState = appendUserPrompt(cur, clean);
      const nextMap = { ...runtimeRef.current, [sessionId]: nextState };
      runtimeRef.current = nextMap;
      setRuntimeById(nextMap);
      syncRecordStatus(sessionId, 'running', null);

      const rec = sessionsRef.current.find((s) => s.sessionId === sessionId);
      const wirePrompt = buildAcpSessionCardPrompt(clean, {
        activeCanvasId: activeCanvasIdRef.current,
        canvasId: rec?.canvasId ?? activeCanvasIdRef.current,
        activeCanvasName: activeCanvasNameRef.current,
        sessionId,
      });
      await dispatchBackendPromptRef.current(sessionId, wirePrompt, clean, handleStreamEvent);
    },
    [handleStreamEvent, syncRecordStatus],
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
        handleStreamEvent({
          sessionId,
          kind: 'permissionResolved',
          requestId,
          decision,
          title: zh ? '权限确认' : 'Permission Confirmation',
        });
        const record = sessionsRef.current.find((s) => s.sessionId === sessionId);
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
    [handleStreamEvent, showToast],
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
      suppressAutoQueueRef.current.delete(sessionId);
      const nextState = appendUserPrompt(dequeuePromptAt(cur, index), targetText, Date.now(), {
        source: targetSource,
      });
      const nextMap = { ...runtimeRef.current, [sessionId]: nextState };
      runtimeRef.current = nextMap;
      setRuntimeById(nextMap);
      syncRecordStatus(sessionId, 'running', null);
      const rec = sessionsRef.current.find((s) => s.sessionId === sessionId);
      const wirePrompt = buildAcpSessionCardPrompt(targetText, {
        activeCanvasId: activeCanvasIdRef.current,
        canvasId: rec?.canvasId ?? activeCanvasIdRef.current,
        activeCanvasName: activeCanvasNameRef.current,
        sessionId,
      });
      await dispatchBackendPromptRef.current(sessionId, wirePrompt, targetText, handleStreamEvent);
    },
    [handleStreamEvent, syncRecordStatus],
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

  const removeSessionCard = useCallback(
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
    () => sessions.filter((s) => s.visible && s.canvasId === activeCanvasId),
    [sessions, activeCanvasId],
  );

  const visibleLayoutItems = useMemo(
    () => visibleSessions.map(acpRecordToCanvasLayoutItem),
    [visibleSessions],
  );

  return {
    sessions,
    visibleSessions,
    visibleLayoutItems,
    defaultCwd,
    runtimeById,
    focusSessionId,
    setFocusSessionId,
    creatingSession,
    loadSessions,
    createSessionCard,
    sendPrompt,
    cancelTurn,
    respondPermission,
    runQueuedPrompt,
    removeQueuedPrompt,
    removeSessionCard,
    updateSessionLayout,
    updateSessionLayoutsBatch,
    removeSessionsForCanvas,
  };
}
