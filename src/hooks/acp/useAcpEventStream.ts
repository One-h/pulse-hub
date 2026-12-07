import { useCallback, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { AcpPromptAttachment, AcpSessionCardRecord, BusEvent } from '../../generated/protocol';
import {
  ACP_DRAWER_SESSION_ID,
  appendUserPrompt,
  createInitialAcpRuntimeState,
  dequeuePromptAt,
  getPendingPermissions,
  reduceAcpEvent,
  type AcpSessionRuntimeState,
  type AcpStreamEventPayload,
} from '../../canvas-runtime/acpSessionTimeline';
import { buildAcpSessionCardPrompt } from '../../theme/agentConfig';
import {
  isAcpTauriRuntime,
  PREVIEW_ACP_EVENT_NAME,
  schedulePreviewAcpTurn,
  toDispatchedPulseEvent,
} from './acpPreviewRuntime';
import type { AcpDispatchBackendPromptFn, AcpRecordPatch } from './acpTypes';

export interface UseAcpEventStreamParams {
  sessionsRef: React.MutableRefObject<AcpSessionCardRecord[]>;
  runtimeRef: React.MutableRefObject<Record<string, AcpSessionRuntimeState>>;
  setRuntimeById: React.Dispatch<React.SetStateAction<Record<string, AcpSessionRuntimeState>>>;
  activeCanvasIdRef: React.MutableRefObject<string>;
  activeCanvasNameRef: React.MutableRefObject<string | undefined>;
  onEmitPulseEventsRef: React.MutableRefObject<((events: readonly BusEvent[]) => void) | undefined>;
  loadSessionsRef: React.MutableRefObject<() => Promise<void>>;
  cancelledPreviewRef: React.MutableRefObject<Set<string>>;
  suppressAutoQueueRef: React.MutableRefObject<Set<string>>;
  findSessionRecord: (sessionId: string) => AcpSessionCardRecord | null;
  syncRecordState: (sessionId: string, patch: AcpRecordPatch) => void;
}

export function useAcpEventStream({
  sessionsRef,
  runtimeRef,
  setRuntimeById,
  activeCanvasIdRef,
  activeCanvasNameRef,
  onEmitPulseEventsRef,
  loadSessionsRef,
  cancelledPreviewRef,
  suppressAutoQueueRef,
  findSessionRecord,
  syncRecordState,
}: UseAcpEventStreamParams) {
  const previewTimersRef = useRef<Map<string, number[]>>(new Map());
  const unknownRefreshInFlightRef = useRef<Set<string>>(new Set());
  const dispatchBackendPromptRef = useRef<AcpDispatchBackendPromptFn>(async () => {});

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
        isAcpTauriRuntime() &&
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
        syncRecordState(sid, metaPatch);
        return;
      }
      const prevState = runtimeRef.current[sid] ?? createInitialAcpRuntimeState();
      const nextState = reduceAcpEvent(prevState, payload);

      let queuedToRun: { text: string; attachments?: AcpPromptAttachment[] } | null = null;
      let finalState = nextState;

      const cancelledReason =
        payload.kind === 'turnFinished' &&
        ['cancelled', 'canceled'].includes(
          (payload.stopReason ?? payload.stop_reason ?? '').trim().toLowerCase(),
        );
      const suppressed = suppressAutoQueueRef.current.has(sid);
      const leftRunningNaturally =
        !isAcpTauriRuntime() &&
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

      const nextRuntimeMap = { ...runtimeRef.current, [sid]: finalState };
      runtimeRef.current = nextRuntimeMap;
      setRuntimeById(nextRuntimeMap);

      syncRecordState(sid, {
        status: finalState.status,
        lastError: finalState.lastError,
        ...(isAcpTauriRuntime() ? {} : { timeline: finalState.items }),
      });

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

      if (!isAcpTauriRuntime() && onEmitPulseEventsRef.current) {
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
      buildCardWirePrompt,
      loadSessionsRef,
      onEmitPulseEventsRef,
      runtimeRef,
      sessionsRef,
      setRuntimeById,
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
    if (!isAcpTauriRuntime()) {
      schedulePreviewTurn(sessionId, displayText, pushEvent, attachments);
      return;
    }

    try {
      await invoke<unknown>('acp_send_session_prompt', {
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
    if (!isAcpTauriRuntime()) {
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

  return {
    clearPreviewTimers,
    buildCardWirePrompt,
    handleStreamEvent,
    dispatchBackendPromptRef,
  };
}
