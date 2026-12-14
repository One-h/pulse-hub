import { useCallback, useRef } from 'react';
import {
  cancelAcpSession,
  removeQueuedAcpPrompt,
  respondAcpPermission,
  runQueuedAcpPrompt,
  setAcpSessionModel,
  setAcpSessionPermissionMode,
  setAcpSessionThoughtLevel,
  updateAcpSessionConfig,
} from '@platform/api/acp';
import {
  ACP_DRAWER_SESSION_ID,
  type AcpPermissionDecision,
  type AcpPermissionMode,
  type AcpSessionCardRecord,
} from '@contracts';
import { recordAcpEngineRuntimePreferences } from '../model/acpCreateDefaults';
import {
  deriveDefaultAcpCardTitle,
  type AcpSessionRuntimeState,
  type AcpStreamEventPayload,
} from '../../timeline/model/acpSessionTimeline';
import { getDictionary } from '@shared/i18n';
import type { AcpRuntimeStore } from '../model/acpRuntimeStore';
import type {
  AcpDispatchBackendPromptFn,
  AcpRecordPatch,
  RunQueuedPromptOptions,
  SendAcpPromptOptions,
} from '../model/acpTypes';

export interface UseAcpTurnActionsParams {
  sessionsRef: React.MutableRefObject<AcpSessionCardRecord[]>;
  runtimeRef: React.MutableRefObject<Record<string, AcpSessionRuntimeState>>;
  acpRuntimeStore: AcpRuntimeStore;
  drawerPermOverriddenRef: React.MutableRefObject<boolean>;
  drawerAutoDeliverOverriddenRef: React.MutableRefObject<boolean>;
  cancelledPreviewRef: React.MutableRefObject<Set<string>>;
  suppressAutoQueueRef: React.MutableRefObject<Set<string>>;
  dispatchBackendPromptRef: React.MutableRefObject<AcpDispatchBackendPromptFn>;
  findSessionRecord: (sessionId: string) => AcpSessionCardRecord | null;
  syncRecordState: (sessionId: string, patch: AcpRecordPatch) => void;
  clearPreviewTimers: (sessionId: string) => void;
  buildCardWirePrompt: (sessionId: string, cleanText: string) => string;
  handleStreamEvent: (payload: AcpStreamEventPayload) => void;
  markSessionRead?: (sessionId: string) => void;
  showToast: (text: string, variant?: 'info' | 'success' | 'error') => void;
}

export function useAcpTurnActions({
  sessionsRef,
  drawerPermOverriddenRef,
  drawerAutoDeliverOverriddenRef,
  suppressAutoQueueRef,
  dispatchBackendPromptRef,
  findSessionRecord,
  syncRecordState,
  buildCardWirePrompt,
  handleStreamEvent,
  markSessionRead,
  showToast,
}: UseAcpTurnActionsParams) {
  const forceSwitchInFlightRef = useRef<Set<string>>(new Set());

  const sendPrompt = useCallback(
    async (
      sessionId: string,
      text: string,
      options?: string | SendAcpPromptOptions,
    ) => {
      const clean = text.trim();
      const opts: SendAcpPromptOptions =
        typeof options === 'string' ? { sourceLabel: options } : options ?? {};
      const attachments =
        opts.attachments && opts.attachments.length > 0 ? opts.attachments : undefined;
      if (!clean && !attachments) return;
      markSessionRead?.(sessionId);
      const wirePrompt =
        opts.wireText?.trim() || (clean ? buildCardWirePrompt(sessionId, clean) : '');
      suppressAutoQueueRef.current.delete(sessionId);
      await dispatchBackendPromptRef.current(
        sessionId,
        wirePrompt,
        clean,
        handleStreamEvent,
        attachments,
      );
    },
    [
      buildCardWirePrompt,
      dispatchBackendPromptRef,
      handleStreamEvent,
      markSessionRead,
      suppressAutoQueueRef,
    ],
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
    [sendPrompt, sessionsRef],
  );

  const cancelTurn = useCallback(
    async (sessionId: string) => {
      suppressAutoQueueRef.current.add(sessionId);
      try {
        await cancelAcpSession(sessionId);
      } catch (err) {
        showToast(
          `${getDictionary().toasts.acpCancelFailed}：${err instanceof Error ? err.message : String(err)}`,
          'error',
        );
      }
    },
    [showToast, suppressAutoQueueRef],
  );

  const respondPermission = useCallback(
    async (sessionId: string, requestId: string, decision: AcpPermissionDecision) => {
      if (decision === 'allow_session' && sessionId === ACP_DRAWER_SESSION_ID) {
        drawerPermOverriddenRef.current = true;
      }
      try {
        await respondAcpPermission({ sessionId, requestId, decision });
      } catch (err) {
        showToast(
          `${getDictionary().toasts.acpPermissionFailed}：${err instanceof Error ? err.message : String(err)}`,
          'error',
        );
      }
    },
    [drawerPermOverriddenRef, showToast],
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
      const prevModelId = currentRec?.modelId ?? null;
      const prevModel = currentRec?.model ?? null;
      syncRecordState(sessionId, {
        modelId: cleanModel,
        model: cleanModel,
      });

      try {
        const res = await setAcpSessionModel({ sessionId, modelId: cleanModel });
        const nextModel = res.currentModelId ?? (res.supported ? cleanModel : prevModelId);
        syncRecordState(sessionId, {
          modelId: nextModel,
          model: nextModel ?? prevModel,
          modelSwitchSupported: res.supported,
        });
        if (res.supported && nextModel && currentRec) {
          recordAcpEngineRuntimePreferences({
            engine: currentRec.engine,
            modelId: nextModel,
            availableModels: currentRec.availableModels,
            rememberSelection: true,
          });
        }
        if (!res.supported) {
          showToast(getDictionary().toasts.acpSessionModelUnsupported, 'info');
        }
      } catch (err) {
        syncRecordState(sessionId, {
          modelId: prevModelId,
          model: prevModel,
          modelSwitchSupported: false,
        });
        showToast(
          `${getDictionary().toasts.acpSessionModelUnsupported}${err instanceof Error && err.message ? ` (${err.message})` : ''}`,
          'info',
        );
      }
    },
    [findSessionRecord, showToast, syncRecordState],
  );

  const setSessionThoughtLevel = useCallback(
    async (sessionId: string, thoughtLevel: string) => {
      const cleanLevel = thoughtLevel.trim();
      if (!cleanLevel) return;
      const currentRec = findSessionRecord(sessionId);
      if (currentRec?.thoughtLevelSwitchSupported === false) {
        showToast(getDictionary().toasts.acpSessionThoughtLevelUnsupported, 'info');
        return;
      }
      const prevThoughtLevel = currentRec?.thoughtLevel ?? null;
      syncRecordState(sessionId, {
        thoughtLevel: cleanLevel,
      });

      try {
        const res = await setAcpSessionThoughtLevel({ sessionId, thoughtLevel: cleanLevel });
        const nextLevel =
          res.currentThoughtLevel ??
          (res.supported ? cleanLevel : prevThoughtLevel);
        syncRecordState(sessionId, {
          thoughtLevel: nextLevel,
          thoughtLevelSwitchSupported: res.supported,
        });
        if (res.supported && nextLevel && currentRec) {
          recordAcpEngineRuntimePreferences({
            engine: currentRec.engine,
            thoughtLevel: nextLevel,
            availableThoughtLevels: currentRec.availableThoughtLevels,
            rememberSelection: true,
          });
        }
        if (!res.supported) {
          showToast(getDictionary().toasts.acpSessionThoughtLevelUnsupported, 'info');
        }
      } catch {
        syncRecordState(sessionId, {
          thoughtLevel: prevThoughtLevel,
          thoughtLevelSwitchSupported: false,
        });
        showToast(getDictionary().toasts.acpSessionThoughtLevelUnsupported, 'info');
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

      try {
        await setAcpSessionPermissionMode({ sessionId, permissionMode });
      } catch (err) {
        showToast(
          `${getDictionary().toasts.acpPermissionFailed}：${err instanceof Error ? err.message : String(err)}`,
          'error',
        );
      }
    },
    [drawerPermOverriddenRef, showToast, syncRecordState],
  );

  const setSessionAutoDeliverArtifacts = useCallback(
    async (sessionId: string, autoDeliverArtifacts: boolean) => {
      const prevValue = Boolean(findSessionRecord(sessionId)?.autoDeliverArtifacts);
      if (sessionId === ACP_DRAWER_SESSION_ID) {
        drawerAutoDeliverOverriddenRef.current = true;
      }
      syncRecordState(sessionId, { autoDeliverArtifacts });

      try {
        const updated = await updateAcpSessionConfig({
          sessionId,
          autoDeliverArtifacts,
        });
        syncRecordState(sessionId, {
          autoDeliverArtifacts: Boolean(updated.autoDeliverArtifacts),
        });
      } catch (err) {
        syncRecordState(sessionId, { autoDeliverArtifacts: prevValue });
        showToast(err instanceof Error ? err.message : String(err), 'error');
      }
    },
    [drawerAutoDeliverOverriddenRef, findSessionRecord, showToast, syncRecordState],
  );

  const setSessionObserverPaused = useCallback(
    async (sessionId: string, observerPaused: boolean) => {
      const prevValue = Boolean(findSessionRecord(sessionId)?.observerPaused);
      syncRecordState(sessionId, { observerPaused });
      handleStreamEvent({
        sessionId,
        kind: 'observerStatusChanged',
        status: observerPaused ? 'paused' : 'idle',
        paused: observerPaused,
      });

      try {
        const updated = await updateAcpSessionConfig({
          sessionId,
          observerPaused,
        });
        syncRecordState(sessionId, {
          observerPaused: Boolean(updated.observerPaused),
        });
      } catch (err) {
        syncRecordState(sessionId, { observerPaused: prevValue });
        handleStreamEvent({
          sessionId,
          kind: 'observerStatusChanged',
          status: prevValue ? 'paused' : 'idle',
          paused: prevValue,
        });
        showToast(err instanceof Error ? err.message : String(err), 'error');
      }
    },
    [findSessionRecord, handleStreamEvent, showToast, syncRecordState],
  );

  const runQueuedPrompt = useCallback(
    async (sessionId: string, index: number, options?: RunQueuedPromptOptions) => {
      const force = Boolean(options?.force);
      if (force) {
        if (forceSwitchInFlightRef.current.has(sessionId)) {
          return;
        }
        forceSwitchInFlightRef.current.add(sessionId);
      }
      suppressAutoQueueRef.current.delete(sessionId);
      try {
        await runQueuedAcpPrompt({
          sessionId,
          index,
          ...(force ? { force: true } : {}),
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        handleStreamEvent({
          sessionId,
          kind: 'error',
          message,
        });
      } finally {
        if (force) {
          forceSwitchInFlightRef.current.delete(sessionId);
        }
      }
    },
    [handleStreamEvent, suppressAutoQueueRef],
  );

  const removeQueuedPrompt = useCallback(
    (sessionId: string, index: number) => {
      void removeQueuedAcpPrompt({ sessionId, index }).catch((err) => {
        showToast(err instanceof Error ? err.message : String(err), 'error');
      });
    },
    [showToast],
  );

  return {
    sendPrompt,
    sendRoutedPrompt,
    cancelTurn,
    respondPermission,
    setSessionModel,
    setSessionThoughtLevel,
    setSessionPermissionMode,
    setSessionAutoDeliverArtifacts,
    setSessionObserverPaused,
    runQueuedPrompt,
    removeQueuedPrompt,
  };
}
