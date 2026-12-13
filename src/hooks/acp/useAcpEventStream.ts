import { useCallback, useEffect, useRef } from 'react';
import { sendAcpSessionPrompt } from '@platform/api/acp';
import { listenAcpEvent } from '@platform/events/hostEvents';
import {
  PREVIEW_ACP_EVENT_NAME,
  schedulePreviewAcpTurn,
  toDispatchedPulseEvent,
} from '@platform/preview/acpPreviewRuntime';
import { isTauriRuntime } from '@platform/runtime';
import type { AcpPromptAttachment, AcpSessionCardRecord, BusEvent } from '@contracts';
import { recordAcpEngineRuntimePreferences } from '../../canvas-runtime/acpCreateDefaults';
import {
  ACP_DRAWER_SESSION_ID,
  appendUserPrompt,
  createInitialAcpRuntimeState,
  dequeuePromptAt,
  deriveDefaultAcpCardTitle,
  getPendingPermissions,
  markAcpSessionRead,
  reduceAcpEvent,
  sanitizeAcpTitleInput,
  type AcpSessionRuntimeState,
  type AcpStreamEventPayload,
} from '../../canvas-runtime/acpSessionTimeline';
import { getCurrentLocale } from '../../i18n';
import { buildAcpSessionCardPrompt } from '../../theme/agentConfig';
import type { AcpRuntimeStore } from '../../state/acpRuntimeStore';
import type { AcpDispatchBackendPromptFn, AcpRecordPatch } from './acpTypes';

/**
 * Minimum window between consecutive batched React commits for high-frequency
 * ACP streaming deltas (`textChunk`, `thoughtChunk`, `toolCall`).
 * Aligns with `requestAnimationFrame` when visible and caps burst frequency to ~25Hz.
 */
export const ACP_STREAM_BATCH_WINDOW_MS = 40;

type TimerHandle = ReturnType<typeof globalThis.setTimeout>;

export interface AcpStreamBatcherOptions {
  batchWindowMs?: number;
  now?: () => number;
  requestFrame?: (cb: () => void) => number;
  cancelFrame?: (id: number) => void;
  scheduleTimer?: (cb: () => void, ms: number) => TimerHandle;
  clearTimer?: (id: TimerHandle) => void;
  isHidden?: () => boolean;
}

/**
 * Returns `true` when an ACP stream event represents a high-frequency incremental
 * delta that can safely be coalesced into a frame/window commit without delaying
 * state transitions (`status`, `lastError`, `queuedPrompts`, permissions, turn finish).
 */
export function isBatchableAcpStreamEvent(
  payload: AcpStreamEventPayload,
  prevState: AcpSessionRuntimeState,
  finalState: AcpSessionRuntimeState,
  hasQueuedToRun: boolean,
): boolean {
  if (hasQueuedToRun) return false;
  if (
    finalState.status !== prevState.status ||
    finalState.lastError !== prevState.lastError ||
    Boolean(finalState.hasUnreadReply) !== Boolean(prevState.hasUnreadReply) ||
    finalState.queuedPrompts !== prevState.queuedPrompts
  ) {
    return false;
  }
  return (
    payload.kind === 'textChunk' ||
    payload.kind === 'thoughtChunk' ||
    payload.kind === 'toolCall'
  );
}

/**
 * Coalesces per-session ACP runtime delta commits onto a single animation frame
 * (or ~40ms window during sustained bursts) while supporting synchronous immediate
 * flush on critical state transitions (`userPrompt`, `turnFinished`, `permissionRequest`,
 * `error`, `statusChanged`, `queueUpdated`).
 */
export class AcpStreamRuntimeBatcher {
  private readonly commitFn: (entries: ReadonlyMap<string, AcpSessionRuntimeState>) => void;
  private readonly batchWindowMs: number;
  private readonly now: () => number;
  private readonly requestFrame: ((cb: () => void) => number) | null;
  private readonly cancelFrame: ((id: number) => void) | null;
  private readonly scheduleTimer: (cb: () => void, ms: number) => TimerHandle;
  private readonly clearTimer: (id: TimerHandle) => void;
  private readonly isHidden: () => boolean;

  private readonly pending = new Map<string, AcpSessionRuntimeState>();
  private rafId: number | null = null;
  private timerId: TimerHandle | null = null;
  private lastCommitAt = -Infinity;
  private disposed = false;

  constructor(
    commitFn: (entries: ReadonlyMap<string, AcpSessionRuntimeState>) => void,
    options: AcpStreamBatcherOptions = {},
  ) {
    this.commitFn = commitFn;
    this.batchWindowMs = Math.max(0, Math.floor(options.batchWindowMs ?? ACP_STREAM_BATCH_WINDOW_MS));
    this.now = options.now ?? (() => Date.now());
    this.requestFrame =
      options.requestFrame ??
      (typeof globalThis.requestAnimationFrame === 'function'
        ? (cb) => globalThis.requestAnimationFrame(cb)
        : null);
    this.cancelFrame =
      options.cancelFrame ??
      (typeof globalThis.cancelAnimationFrame === 'function'
        ? (id) => globalThis.cancelAnimationFrame(id)
        : null);
    this.scheduleTimer = options.scheduleTimer ?? ((cb, ms) => globalThis.setTimeout(cb, ms));
    this.clearTimer = options.clearTimer ?? ((id) => globalThis.clearTimeout(id));
    this.isHidden =
      options.isHidden ?? (() => typeof document !== 'undefined' && Boolean(document.hidden));
  }

  enqueue(sessionId: string, state: AcpSessionRuntimeState): void {
    if (this.disposed) return;
    this.pending.set(sessionId, state);
    if (this.rafId !== null || this.timerId !== null) {
      return;
    }
    const elapsed = this.now() - this.lastCommitAt;
    const remaining = this.batchWindowMs - elapsed;
    if (remaining > 0) {
      this.timerId = this.scheduleTimer(() => {
        this.timerId = null;
        this.flush();
      }, remaining);
      return;
    }
    if (this.requestFrame && !this.isHidden()) {
      this.rafId = this.requestFrame(() => {
        this.rafId = null;
        this.flush();
      });
      return;
    }
    this.timerId = this.scheduleTimer(() => {
      this.timerId = null;
      this.flush();
    }, this.batchWindowMs > 0 ? Math.min(16, this.batchWindowMs) : 0);
  }

  flushNow(sessionId?: string, state?: AcpSessionRuntimeState): void {
    if (this.disposed) return;
    if (sessionId !== undefined && state !== undefined) {
      this.pending.set(sessionId, state);
    }
    this.cancelScheduled();
    this.flush();
  }

  pendingCount(): number {
    return this.pending.size;
  }

  dispose(): void {
    this.disposed = true;
    this.cancelScheduled();
    this.pending.clear();
  }

  private cancelScheduled(): void {
    if (this.rafId !== null) {
      this.cancelFrame?.(this.rafId);
      this.rafId = null;
    }
    if (this.timerId !== null) {
      this.clearTimer(this.timerId);
      this.timerId = null;
    }
  }

  private flush(): void {
    if (this.disposed || this.pending.size === 0) return;
    const snapshot = new Map(this.pending);
    this.pending.clear();
    this.lastCommitAt = this.now();
    this.commitFn(snapshot);
  }
}

export interface UseAcpEventStreamParams {
  sessionsRef: React.MutableRefObject<AcpSessionCardRecord[]>;
  runtimeRef: React.MutableRefObject<Record<string, AcpSessionRuntimeState>>;
  acpRuntimeStore?: AcpRuntimeStore;
  setRuntimeById?: React.Dispatch<React.SetStateAction<Record<string, AcpSessionRuntimeState>>>;
  activeCanvasIdRef: React.MutableRefObject<string>;
  activeCanvasNameRef: React.MutableRefObject<string | undefined>;
  onEmitPulseEventsRef: React.MutableRefObject<((events: readonly BusEvent[]) => void) | undefined>;
  loadSessionsRef: React.MutableRefObject<() => Promise<void>>;
  cancelledPreviewRef: React.MutableRefObject<Set<string>>;
  suppressAutoQueueRef: React.MutableRefObject<Set<string>>;
  focusSessionIdRef?: React.MutableRefObject<string | null>;
  manuallyRenamedIdsRef?: React.MutableRefObject<Set<string>>;
  autoTitledIdsRef?: React.MutableRefObject<Set<string>>;
  findSessionRecord: (sessionId: string) => AcpSessionCardRecord | null;
  syncRecordState: (sessionId: string, patch: AcpRecordPatch) => void;
  batchWindowMs?: number;
}

export function useAcpEventStream({
  sessionsRef,
  runtimeRef,
  acpRuntimeStore,
  setRuntimeById,
  activeCanvasIdRef,
  activeCanvasNameRef,
  onEmitPulseEventsRef,
  loadSessionsRef,
  cancelledPreviewRef,
  suppressAutoQueueRef,
  focusSessionIdRef,
  manuallyRenamedIdsRef,
  autoTitledIdsRef,
  findSessionRecord,
  syncRecordState,
  batchWindowMs = ACP_STREAM_BATCH_WINDOW_MS,
}: UseAcpEventStreamParams) {
  const previewTimersRef = useRef<Map<string, number[]>>(new Map());
  const unknownRefreshInFlightRef = useRef<Set<string>>(new Set());
  const dispatchBackendPromptRef = useRef<AcpDispatchBackendPromptFn>(async () => {});
  const batcherRef = useRef<AcpStreamRuntimeBatcher | null>(null);

  const commitBatchedRuntime = useCallback(
    (entries: ReadonlyMap<string, AcpSessionRuntimeState>) => {
      if (entries.size === 0) return;
      // Filter out any session whose runtimeRef was superseded (e.g. reset/archived)
      const activeEntries: Array<[string, AcpSessionRuntimeState]> = [];
      for (const [sid, state] of entries) {
        if (runtimeRef.current[sid] === state) {
          activeEntries.push([sid, state]);
        }
      }
      if (activeEntries.length === 0) return;
      if (acpRuntimeStore) {
        acpRuntimeStore.batchSet(activeEntries);
      }
      if (setRuntimeById) {
        setRuntimeById((prev) => {
          let changed = false;
          const next: Record<string, AcpSessionRuntimeState> = { ...prev };
          for (const [sid, state] of activeEntries) {
            if (next[sid] !== state) {
              next[sid] = state;
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      }
    },
    [acpRuntimeStore, runtimeRef, setRuntimeById],
  );

  const getBatcher = useCallback(() => {
    if (!batcherRef.current) {
      batcherRef.current = new AcpStreamRuntimeBatcher(commitBatchedRuntime, {
        batchWindowMs,
      });
    }
    return batcherRef.current;
  }, [batchWindowMs, commitBatchedRuntime]);

  useEffect(() => {
    batcherRef.current = new AcpStreamRuntimeBatcher(commitBatchedRuntime, {
      batchWindowMs,
    });
    return () => {
      batcherRef.current?.dispose();
      batcherRef.current = null;
    };
  }, [batchWindowMs, commitBatchedRuntime]);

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

  const schedulePreviewTurn = useCallback(
    (
      sessionId: string,
      text: string,
      pushEvent: (ev: AcpStreamEventPayload) => void,
      attachments?: AcpPromptAttachment[],
    ) => {
      clearPreviewTimers(sessionId);
      cancelledPreviewRef.current.delete(sessionId);
      const timers = schedulePreviewAcpTurn({
        sessionId,
        text,
        attachments,
        record: findSessionRecord(sessionId),
        pushEvent,
        isCancelled: () => cancelledPreviewRef.current.has(sessionId),
      });
      previewTimersRef.current.set(sessionId, timers);
    },
    [cancelledPreviewRef, clearPreviewTimers, findSessionRecord],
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
        autoDeliverArtifacts: Boolean(rec?.autoDeliverArtifacts),
        locale: getCurrentLocale(),
      });
    },
    [activeCanvasIdRef, activeCanvasNameRef, findSessionRecord, runtimeRef],
  );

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

      if (payload.kind === 'titleUpdated') {
        const cleanTitle = sanitizeAcpTitleInput(payload.title);
        if (!cleanTitle) return;
        const existingRec = findSessionRecord(sid);
        if (!isTauriRuntime() && existingRec) {
          const isManuallyRenamed = manuallyRenamedIdsRef?.current.has(sid) ?? false;
          const isAutoTitled = autoTitledIdsRef?.current.has(sid) ?? false;
          const defaultTitle = deriveDefaultAcpCardTitle(existingRec.engine, existingRec.cwd);
          const curTitle = existingRec.title?.trim() ?? '';
          const alreadyCustom =
            isManuallyRenamed ||
            (!isAutoTitled && curTitle.length > 0 && curTitle !== defaultTitle);
          if (alreadyCustom) {
            return;
          }
          autoTitledIdsRef?.current.add(sid);
        }
        syncRecordState(sid, { title: cleanTitle });
        return;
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
        if (payload.availableThoughtLevels !== undefined) {
          metaPatch.availableThoughtLevels = payload.availableThoughtLevels;
          if (payload.availableThoughtLevels.length === 0) {
            metaPatch.thoughtLevel = null;
          }
        }
        if (payload.thoughtLevel !== undefined) {
          metaPatch.thoughtLevel = payload.thoughtLevel;
        }
        if (payload.thoughtLevelSwitchSupported !== undefined) {
          metaPatch.thoughtLevelSwitchSupported = payload.thoughtLevelSwitchSupported;
        }
        if (payload.permissionMode !== undefined) {
          metaPatch.permissionMode = payload.permissionMode;
        }
        if (payload.promptCapabilities !== undefined) {
          metaPatch.promptCapabilities = payload.promptCapabilities;
        }
        if (payload.autoDeliverArtifacts !== undefined) {
          metaPatch.autoDeliverArtifacts = payload.autoDeliverArtifacts;
        }
        if (payload.observerPaused !== undefined) {
          metaPatch.observerPaused = payload.observerPaused;
        }
        syncRecordState(sid, metaPatch);
        const existingRec = findSessionRecord(sid);
        if (
          existingRec &&
          ((payload.availableModels && payload.availableModels.length > 0) ||
            (payload.availableThoughtLevels && payload.availableThoughtLevels.length > 0))
        ) {
          recordAcpEngineRuntimePreferences({
            engine: existingRec.engine,
            availableModels: payload.availableModels,
            availableThoughtLevels: payload.availableThoughtLevels,
            rememberSelection: false,
          });
        }
        return;
      }
      const prevState = runtimeRef.current[sid] ?? createInitialAcpRuntimeState();
      const nextState = reduceAcpEvent(prevState, payload);
      if (payload.kind === 'observerStatusChanged' && payload.paused !== undefined) {
        syncRecordState(sid, { observerPaused: payload.paused });
      }

      let queuedToRun: { text: string; attachments?: AcpPromptAttachment[] } | null = null;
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
        const queuedText = nextState.queuedPrompts[0];
        const queuedSource = nextState.queuedPromptSources?.[0] ?? null;
        const queuedAttachments = nextState.queuedPromptAttachments?.[0] ?? undefined;
        queuedToRun = { text: queuedText, attachments: queuedAttachments };
        finalState = appendUserPrompt(dequeuePromptAt(nextState, 0), queuedText, Date.now(), {
          source: queuedSource,
          attachments: queuedAttachments,
        });
      }

      if (finalState.hasUnreadReply && focusSessionIdRef?.current === sid) {
        finalState = markAcpSessionRead(finalState);
      }

      if (finalState === prevState && !queuedToRun) {
        return;
      }

      const nextRuntimeMap = { ...runtimeRef.current, [sid]: finalState };
      runtimeRef.current = nextRuntimeMap;

      const batcher = getBatcher();
      if (isBatchableAcpStreamEvent(payload, prevState, finalState, Boolean(queuedToRun))) {
        batcher.enqueue(sid, finalState);
      } else {
        batcher.flushNow(sid, finalState);
        syncRecordState(sid, {
          status: finalState.status,
          lastError: finalState.lastError,
          ...(isTauriRuntime() ? {} : { timeline: finalState.items }),
        });
      }

      if (queuedToRun) {
        const wirePrompt = queuedToRun.text ? buildCardWirePrompt(sid, queuedToRun.text) : '';
        void dispatchBackendPromptRef.current(
          sid,
          wirePrompt,
          queuedToRun.text,
          handleStreamEvent,
          queuedToRun.attachments,
        );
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
    [
      activeCanvasIdRef,
      autoTitledIdsRef,
      buildCardWirePrompt,
      findSessionRecord,
      focusSessionIdRef,
      getBatcher,
      loadSessionsRef,
      manuallyRenamedIdsRef,
      onEmitPulseEventsRef,
      runtimeRef,
      sessionsRef,
      suppressAutoQueueRef,
      syncRecordState,
    ],
  );

  dispatchBackendPromptRef.current = async (
    sessionId: string,
    wireText: string,
    displayText: string,
    pushEvent: (ev: AcpStreamEventPayload) => void,
    attachments?: AcpPromptAttachment[],
  ) => {
    if (!isTauriRuntime()) {
      schedulePreviewTurn(sessionId, displayText, pushEvent, attachments);
      return;
    }

    try {
      await sendAcpSessionPrompt({
        sessionId,
        text: wireText,
        displayText,
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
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
    void listenAcpEvent<AcpStreamEventPayload>((payload) => {
      if (disposed) return;
      handleStreamEvent(payload);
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

  return {
    clearPreviewTimers,
    buildCardWirePrompt,
    handleStreamEvent,
    dispatchBackendPromptRef,
  };
}
