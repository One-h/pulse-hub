import { useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type {
  AcpPermissionDecision,
  AcpPermissionMode,
  AcpSessionCardRecord,
} from '../../generated/protocol';
import { recordAcpEngineRuntimePreferences } from '../../canvas-runtime/acpCreateDefaults';
import {
  ACP_DRAWER_SESSION_ID,
  appendUserPrompt,
  createInitialAcpRuntimeState,
  dequeuePromptAt,
  deriveDefaultAcpCardTitle,
  enqueuePrompt,
  getPendingPermissions,
  type AcpSessionRuntimeState,
  type AcpStreamEventPayload,
} from '../../canvas-runtime/acpSessionTimeline';
import { getDictionary } from '../../i18n';
import type { AcpRuntimeStore } from '../../state/acpRuntimeStore';
import {
  emitPreviewPermissionDecision,
  emitPreviewPermissionModeChange,
  isAcpTauriRuntime,
  runPreviewForceQueuedPrompt,
} from './acpPreviewRuntime';
import type {
  AcpDispatchBackendPromptFn,
  AcpModelSetResult,
  AcpRecordPatch,
  AcpThoughtLevelSetResult,
  RunQueuedPromptOptions,
  SendAcpPromptOptions,
} from './acpTypes';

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
  runtimeRef,
  acpRuntimeStore,
  drawerPermOverriddenRef,
  drawerAutoDeliverOverriddenRef,
  cancelledPreviewRef,
  suppressAutoQueueRef,
  dispatchBackendPromptRef,
  findSessionRecord,
  syncRecordState,
  clearPreviewTimers,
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
      const sourceLabel = opts.sourceLabel;
      const wirePrompt =
        opts.wireText?.trim() || (clean ? buildCardWirePrompt(sessionId, clean) : '');
      if (isAcpTauriRuntime()) {
        suppressAutoQueueRef.current.delete(sessionId);
        await dispatchBackendPromptRef.current(
          sessionId,
          wirePrompt,
          clean,
          handleStreamEvent,
          attachments,
        );
        return;
      }
      const cur = runtimeRef.current[sessionId] ?? createInitialAcpRuntimeState();
      if (cur.status === 'running') {
        const queued = enqueuePrompt(cur, clean, null, attachments);
        runtimeRef.current = { ...runtimeRef.current, [sessionId]: queued };
        acpRuntimeStore.set(sessionId, queued);
        return;
      }

      suppressAutoQueueRef.current.delete(sessionId);
      const nextState = appendUserPrompt(cur, clean, Date.now(), {
        sourceLabel,
        attachments,
      });
      runtimeRef.current = { ...runtimeRef.current, [sessionId]: nextState };
      acpRuntimeStore.set(sessionId, nextState);
      syncRecordState(sessionId, {
        status: 'running',
        lastError: null,
        ...(isAcpTauriRuntime() ? {} : { timeline: nextState.items }),
      });

      await dispatchBackendPromptRef.current(
        sessionId,
        wirePrompt,
        clean,
        handleStreamEvent,
        attachments,
      );
    },
    [
      acpRuntimeStore,
      buildCardWirePrompt,
      dispatchBackendPromptRef,
      handleStreamEvent,
      markSessionRead,
      runtimeRef,
      suppressAutoQueueRef,
      syncRecordState,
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
      if (!isAcpTauriRuntime()) {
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
    [cancelledPreviewRef, clearPreviewTimers, handleStreamEvent, showToast, suppressAutoQueueRef],
  );

  const respondPermission = useCallback(
    async (sessionId: string, requestId: string, decision: AcpPermissionDecision) => {
      if (!isAcpTauriRuntime()) {
        if (decision === 'allow_session') {
          if (sessionId === ACP_DRAWER_SESSION_ID) {
            drawerPermOverriddenRef.current = true;
          }
          syncRecordState(sessionId, { permissionMode: 'auto_session' });
        }
        const record = findSessionRecord(sessionId);
        emitPreviewPermissionDecision(
          sessionId,
          requestId,
          decision,
          record?.cwd,
          handleStreamEvent,
        );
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
    [drawerPermOverriddenRef, findSessionRecord, handleStreamEvent, showToast, syncRecordState],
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

      if (!isAcpTauriRuntime()) {
        syncRecordState(sessionId, { modelId: cleanModel, model: cleanModel });
        if (currentRec) {
          recordAcpEngineRuntimePreferences({
            engine: currentRec.engine,
            modelId: cleanModel,
            availableModels: currentRec.availableModels,
            rememberSelection: true,
          });
        }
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
        syncRecordState(sessionId, { modelSwitchSupported: false });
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

      if (!isAcpTauriRuntime()) {
        syncRecordState(sessionId, { thoughtLevel: cleanLevel });
        if (currentRec) {
          recordAcpEngineRuntimePreferences({
            engine: currentRec.engine,
            thoughtLevel: cleanLevel,
            availableThoughtLevels: currentRec.availableThoughtLevels,
            rememberSelection: true,
          });
        }
        return;
      }

      try {
        const res = await invoke<AcpThoughtLevelSetResult>('acp_set_session_thought_level', {
          args: { sessionId, thoughtLevel: cleanLevel },
        });
        const nextLevel =
          res.currentThoughtLevel ??
          (res.supported ? cleanLevel : currentRec?.thoughtLevel ?? null);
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
        syncRecordState(sessionId, { thoughtLevelSwitchSupported: false });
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

      if (!isAcpTauriRuntime()) {
        const cur = runtimeRef.current[sessionId];
        const pending = getPendingPermissions(cur);
        if (pending.length > 0 && permissionMode !== 'ask') {
          emitPreviewPermissionModeChange(sessionId, permissionMode, pending, handleStreamEvent);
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
    [drawerPermOverriddenRef, handleStreamEvent, runtimeRef, showToast, syncRecordState],
  );

  const setSessionAutoDeliverArtifacts = useCallback(
    async (sessionId: string, autoDeliverArtifacts: boolean) => {
      const prevValue = Boolean(findSessionRecord(sessionId)?.autoDeliverArtifacts);
      if (sessionId === ACP_DRAWER_SESSION_ID) {
        drawerAutoDeliverOverriddenRef.current = true;
      }
      syncRecordState(sessionId, { autoDeliverArtifacts });

      if (!isAcpTauriRuntime()) {
        return;
      }

      try {
        const updated = await invoke<AcpSessionCardRecord>('acp_update_session_config', {
          args: {
            sessionId,
            autoDeliverArtifacts,
          },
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

      if (!isAcpTauriRuntime()) {
        return;
      }

      try {
        const updated = await invoke<AcpSessionCardRecord>('acp_update_session_config', {
          args: {
            sessionId,
            observerPaused,
          },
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
      if (isAcpTauriRuntime()) {
        if (force) {
          if (forceSwitchInFlightRef.current.has(sessionId)) {
            return;
          }
          forceSwitchInFlightRef.current.add(sessionId);
        }
        suppressAutoQueueRef.current.delete(sessionId);
        try {
          await invoke<unknown>('acp_run_queued_prompt', {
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
        return;
      }
      const cur = runtimeRef.current[sessionId];
      if (!cur) return;
      if (cur.status === 'running') {
        if (!force) return;
        if (forceSwitchInFlightRef.current.has(sessionId)) return;
        forceSwitchInFlightRef.current.add(sessionId);
        try {
          await runPreviewForceQueuedPrompt({
            sessionId,
            index,
            runtimeRef,
            cancelledPreviewRef,
            suppressAutoQueueRef,
            clearPreviewTimers,
            commitRuntime: (sid, nextState) => {
              acpRuntimeStore.set(sid, nextState);
            },
            syncRunningState: (sid, nextState) => {
              syncRecordState(sid, {
                status: 'running',
                lastError: null,
                timeline: nextState.items,
              });
            },
            handleStreamEvent,
            dispatchNext: async (nextText, nextAttachments) => {
              const wirePrompt = nextText ? buildCardWirePrompt(sessionId, nextText) : '';
              await dispatchBackendPromptRef.current(
                sessionId,
                wirePrompt,
                nextText,
                handleStreamEvent,
                nextAttachments,
              );
            },
          });
        } finally {
          forceSwitchInFlightRef.current.delete(sessionId);
        }
        return;
      }
      if (index < 0 || index >= cur.queuedPrompts.length) return;
      const targetText = cur.queuedPrompts[index] ?? '';
      const targetAttachments = cur.queuedPromptAttachments?.[index] ?? undefined;
      if (!targetText && (!targetAttachments || targetAttachments.length === 0)) return;
      const targetSource = cur.queuedPromptSources?.[index] ?? null;
      const wirePrompt = targetText ? buildCardWirePrompt(sessionId, targetText) : '';
      suppressAutoQueueRef.current.delete(sessionId);
      const nextState = appendUserPrompt(dequeuePromptAt(cur, index), targetText, Date.now(), {
        source: targetSource,
        attachments: targetAttachments,
      });
      runtimeRef.current = { ...runtimeRef.current, [sessionId]: nextState };
      acpRuntimeStore.set(sessionId, nextState);
      syncRecordState(sessionId, {
        status: 'running',
        lastError: null,
        ...(isAcpTauriRuntime() ? {} : { timeline: nextState.items }),
      });
      await dispatchBackendPromptRef.current(
        sessionId,
        wirePrompt,
        targetText,
        handleStreamEvent,
        targetAttachments,
      );
    },
    [
      acpRuntimeStore,
      buildCardWirePrompt,
      cancelledPreviewRef,
      clearPreviewTimers,
      dispatchBackendPromptRef,
      handleStreamEvent,
      markSessionRead,
      runtimeRef,
      suppressAutoQueueRef,
      syncRecordState,
    ],
  );

  const removeQueuedPrompt = useCallback(
    (sessionId: string, index: number) => {
      if (isAcpTauriRuntime()) {
        void invoke<unknown>('acp_remove_queued_prompt', { sessionId, index }).catch((err) => {
          showToast(err instanceof Error ? err.message : String(err), 'error');
        });
        return;
      }
      const cur = runtimeRef.current[sessionId];
      if (!cur) return;
      const nextState = dequeuePromptAt(cur, index);
      runtimeRef.current = { ...runtimeRef.current, [sessionId]: nextState };
      acpRuntimeStore.set(sessionId, nextState);
    },
    [acpRuntimeStore, runtimeRef, showToast],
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
