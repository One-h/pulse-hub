import { useCallback, useMemo, useRef, useState } from 'react';
import type { AcpSessionCardRecord } from '../generated/protocol';
import { defaultToAcpPermissionMode } from '../theme/desktopConfig';
import {
  ACP_DRAWER_SESSION_ID,
  acpRecordToCanvasLayoutItem,
  createInitialAcpRuntimeState,
  type AcpSessionRuntimeState,
} from '../canvas-runtime/acpSessionTimeline';
import {
  buildInitialPreviewRuntimeMap,
  isAcpTauriRuntime,
  loadPreviewDrawerSession,
  loadPreviewRecentCwds,
  loadPreviewSessions,
  savePreviewDrawerSession,
  savePreviewSessions,
} from './acp/acpPreviewRuntime';
import type { AcpRecordPatch, UseAcpSessionsParams, UseAcpSessionsResult } from './acp/acpTypes';
import { useAcpEventStream } from './acp/useAcpEventStream';
import { useAcpSessionActions } from './acp/useAcpSessionActions';
import { useAcpSessionLoader } from './acp/useAcpSessionLoader';
import { useAcpTurnActions } from './acp/useAcpTurnActions';

export type {
  AcpAutoResumeNotice,
  AcpModelSetResult,
  AcpThoughtLevelSetResult,
  CreateAcpSessionCardInput,
  SendAcpPromptOptions,
  UpdateAcpSessionConfigPatch,
  UseAcpSessionsParams,
  UseAcpSessionsResult,
} from './acp/acpTypes';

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
  const initialDefaultCwd = isAcpTauriRuntime() ? '' : '~/workspace/pulse-hub';

  const [sessions, setSessions] = useState<AcpSessionCardRecord[]>(() =>
    isAcpTauriRuntime() ? [] : loadPreviewSessions(),
  );
  const [drawerSession, setDrawerSession] = useState<AcpSessionCardRecord | null>(() =>
    isAcpTauriRuntime()
      ? null
      : loadPreviewDrawerSession(
          defaultEngine,
          initialDefaultCwd,
          initialDefaultPermMode,
          activeCanvasId,
        ),
  );
  const [runtimeById, setRuntimeById] = useState<Record<string, AcpSessionRuntimeState>>(() =>
    isAcpTauriRuntime()
      ? { [ACP_DRAWER_SESSION_ID]: createInitialAcpRuntimeState('idle') }
      : buildInitialPreviewRuntimeMap(
          defaultEngine,
          initialDefaultCwd,
          initialDefaultPermMode,
          activeCanvasId,
        ),
  );
  const [defaultCwd, setDefaultCwd] = useState<string>(initialDefaultCwd);
  const [recentCwds, setRecentCwds] = useState<string[]>(() =>
    isAcpTauriRuntime() ? [] : loadPreviewRecentCwds(),
  );
  const [focusSessionId, setFocusSessionId] = useState<string | null>(null);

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

  const cancelledPreviewRef = useRef<Set<string>>(new Set());
  const suppressAutoQueueRef = useRef<Set<string>>(new Set());
  const loadSessionsRef = useRef<() => Promise<void>>(async () => {});

  const findSessionRecord = useCallback((sessionId: string): AcpSessionCardRecord | null => {
    if (sessionId === ACP_DRAWER_SESSION_ID) {
      return drawerSessionRef.current;
    }
    return sessionsRef.current.find((s) => s.sessionId === sessionId) ?? null;
  }, []);

  const syncRecordState = useCallback((sessionId: string, patch: AcpRecordPatch) => {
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
        if (!isAcpTauriRuntime()) {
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
      if (changed && !isAcpTauriRuntime()) {
        savePreviewSessions(next);
      }
      return changed ? next : prev;
    });
  }, []);

  const stream = useAcpEventStream({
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
  });

  const loader = useAcpSessionLoader({
    activeCanvasId,
    defaultPermissionMode,
    activeCanvasIdRef,
    defaultPermissionModeRef,
    defaultEngineRef,
    drawerSessionRef,
    drawerPermOverriddenRef,
    runtimeRef,
    loadSessionsRef,
    setSessions,
    setDrawerSession,
    setRuntimeById,
    setDefaultCwd,
    setRecentCwds,
    showToast,
  });

  const turnActions = useAcpTurnActions({
    sessionsRef,
    runtimeRef,
    setRuntimeById,
    drawerPermOverriddenRef,
    cancelledPreviewRef,
    suppressAutoQueueRef,
    dispatchBackendPromptRef: stream.dispatchBackendPromptRef,
    findSessionRecord,
    syncRecordState,
    clearPreviewTimers: stream.clearPreviewTimers,
    buildCardWirePrompt: stream.buildCardWirePrompt,
    handleStreamEvent: stream.handleStreamEvent,
    showToast,
  });

  const sessionActions = useAcpSessionActions({
    defaultCwd,
    sessionsRef,
    drawerSessionRef,
    runtimeRef,
    bundlesRef,
    agentsRef,
    activeCanvasIdRef,
    defaultPermissionModeRef,
    onEmitPulseEventsRef,
    cancelledPreviewRef,
    suppressAutoQueueRef,
    setSessions,
    setDrawerSession,
    setRuntimeById,
    setRecentCwds,
    setFocusSessionId,
    findSessionRecord,
    syncRecordState,
    clearPreviewTimers: stream.clearPreviewTimers,
    showToast,
  });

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
    creatingSession: sessionActions.creatingSession,
    loadSessions: loader.loadSessions,
    loadEarlierHistory: loader.loadEarlierHistory,
    notifyAutoResumed: loader.notifyAutoResumed,
    createSessionCard: sessionActions.createSessionCard,
    sendPrompt: turnActions.sendPrompt,
    sendRoutedPrompt: turnActions.sendRoutedPrompt,
    cancelTurn: turnActions.cancelTurn,
    respondPermission: turnActions.respondPermission,
    setSessionModel: turnActions.setSessionModel,
    setSessionThoughtLevel: turnActions.setSessionThoughtLevel,
    setSessionPermissionMode: turnActions.setSessionPermissionMode,
    updateSessionConfig: sessionActions.updateSessionConfig,
    resetSession: sessionActions.resetSession,
    disconnectSession: sessionActions.disconnectSession,
    pickDirectory: sessionActions.pickDirectory,
    recordRecentCwd: sessionActions.recordRecentCwd,
    removeRecentCwd: sessionActions.removeRecentCwd,
    runQueuedPrompt: turnActions.runQueuedPrompt,
    removeQueuedPrompt: turnActions.removeQueuedPrompt,
    archiveSessionCard: sessionActions.archiveSessionCard,
    restoreSessionCard: sessionActions.restoreSessionCard,
    deleteArchivedSession: sessionActions.deleteArchivedSession,
    removeSessionCard: sessionActions.removeSessionCard,
    updateSessionLayout: sessionActions.updateSessionLayout,
    updateSessionLayoutsBatch: sessionActions.updateSessionLayoutsBatch,
    removeSessionsForCanvas: sessionActions.removeSessionsForCanvas,
  };
}
