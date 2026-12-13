import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isArtifactFeedbackRuleId } from '../../../../canvas-runtime/monitorFeedback'; // TODO(#378)
import type { AcpSessionCardRecord, BusEvent } from '@contracts';
import { getDictionary, resolveWidgetName } from '@shared/i18n';
import { createAcpRuntimeStore } from '../model/acpRuntimeStore';
import { defaultToAcpPermissionMode } from '@features/settings';
import {
  ACP_DRAWER_SESSION_ID,
  acpRecordToCanvasLayoutItem,
  createInitialAcpRuntimeState,
  isAcpObserverSessionId,
  markAcpSessionRead,
  type AcpSessionRuntimeState,
} from '../../timeline/model/acpSessionTimeline';
import {
  buildInitialPreviewRuntimeMap,
  loadPreviewDrawerSession,
  loadPreviewRecentCwds,
  loadPreviewSessions,
  savePreviewDrawerSession,
  savePreviewSessions,
} from '@platform/preview/acpPreviewRuntime';
import { isTauriRuntime } from '@platform/runtime';
import type {
  AcpRecordPatch,
  AcpSessionsCoordinator,
  AcpSessionsCoordinatorCommandMap,
  AcpSessionsCoordinatorEventMap,
  UseAcpSessionsParams,
  UseAcpSessionsResult,
} from '../model/acpTypes';
import { useAcpEventStream } from './useAcpEventStream';
import { useAcpSessionActions } from './useAcpSessionActions';
import { useAcpSessionLoader } from './useAcpSessionLoader';
import { useAcpTurnActions } from './useAcpTurnActions';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

function useAcpCoordinatorEvent<K extends keyof AcpSessionsCoordinatorEventMap>(
  coordinator: AcpSessionsCoordinator | null | undefined,
  event: K,
  listener: (payload: AcpSessionsCoordinatorEventMap[K]) => void,
): void {
  const listenerRef = useRef(listener);
  listenerRef.current = listener;

  useIsomorphicLayoutEffect(() => {
    if (!coordinator) return;
    return coordinator.on(event, (payload) => {
      listenerRef.current(payload);
    });
  }, [coordinator, event]);
}

function useAcpCoordinatorHandler<K extends keyof AcpSessionsCoordinatorCommandMap>(
  coordinator: AcpSessionsCoordinator | null | undefined,
  name: K,
  handler: AcpSessionsCoordinatorCommandMap[K],
): void {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useIsomorphicLayoutEffect(() => {
    if (!coordinator) return;
    const stableWrapper = ((...args: unknown[]) =>
      (handlerRef.current as (...a: unknown[]) => unknown)(
        ...args,
      )) as AcpSessionsCoordinatorCommandMap[K];
    return coordinator.registerHandler(name, stableWrapper);
  }, [coordinator, name]);
}

export type {
  AcpAutoResumeNotice,
  AcpModelSetResult,
  AcpSessionsCoordinator,
  AcpSessionsCoordinatorCommandMap,
  AcpSessionsCoordinatorEventMap,
  AcpThoughtLevelSetResult,
  CreateAcpSessionCardInput,
  RunQueuedPromptOptions,
  SendAcpPromptOptions,
  UpdateAcpSessionConfigPatch,
  UseAcpSessionsParams,
  UseAcpSessionsResult,
} from '../model/acpTypes';

function arePatchValuesEqual(prevVal: unknown, nextVal: unknown): boolean {
  if (Object.is(prevVal, nextVal)) return true;
  if (prevVal == null && nextVal == null) return true;
  if (
    prevVal != null &&
    nextVal != null &&
    typeof prevVal === 'object' &&
    typeof nextVal === 'object'
  ) {
    try {
      return JSON.stringify(prevVal) === JSON.stringify(nextVal);
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Pure dirty-check helper determining whether applying `patch` to `record`
 * would modify any field. Prevents redundant `setSessions` / `setDrawerSession`
 * state transitions and canvas-wide re-renders during streaming updates.
 */
export function hasAcpRecordPatchChanges(
  record: AcpSessionCardRecord,
  patch: AcpRecordPatch,
): boolean {
  const keys = Object.keys(patch) as Array<keyof AcpRecordPatch>;
  for (const key of keys) {
    const nextVal = patch[key];
    if (nextVal === undefined) continue;
    const prevVal = record[key];
    if (key === 'timeline') {
      if (prevVal !== nextVal) return true;
      continue;
    }
    if (!arePatchValuesEqual(prevVal, nextVal)) {
      return true;
    }
  }
  return false;
}

export function useAcpSessions({
  activeCanvasId,
  activeCanvasName,
  defaultPermissionMode = 'ask',
  defaultAutoDeliverArtifacts = false,
  defaultEngine = 'claude',
  bundles,
  agents,
  acpRuntimeStore: providedStore,
  coordinator,
  deferInitialTauriLoad = false,
  getViewportWorldRect,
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
          defaultAutoDeliverArtifacts,
        ),
  );
  const [acpRuntimeStore] = useState(() => {
    const initialMap = isTauriRuntime()
      ? { [ACP_DRAWER_SESSION_ID]: createInitialAcpRuntimeState('idle') }
      : buildInitialPreviewRuntimeMap(
          defaultEngine,
          initialDefaultCwd,
          initialDefaultPermMode,
          activeCanvasId,
          defaultAutoDeliverArtifacts,
        );
    if (providedStore) {
      if (Object.keys(providedStore.getSnapshot()).length === 0) {
        providedStore.replaceAll(initialMap);
      }
      return providedStore;
    }
    return createAcpRuntimeStore(initialMap);
  });
  const [defaultCwd, setDefaultCwd] = useState<string>(initialDefaultCwd);
  const [recentCwds, setRecentCwds] = useState<string[]>(() =>
    isTauriRuntime() ? [] : loadPreviewRecentCwds(),
  );
  const [focusSessionId, setFocusSessionIdRaw] = useState<string | null>(null);
  const focusSessionIdRef = useRef<string | null>(focusSessionId);
  focusSessionIdRef.current = focusSessionId;
  const manuallyRenamedIdsRef = useRef<Set<string>>(new Set());
  const autoTitledIdsRef = useRef<Set<string>>(new Set());

  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const drawerSessionRef = useRef(drawerSession);
  drawerSessionRef.current = drawerSession;
  const drawerPermOverriddenRef = useRef(false);
  const drawerAutoDeliverOverriddenRef = useRef(false);
  // runtimeRef is updated synchronously by every runtime mutator (including batched stream deltas)
  // so rapid streaming chunks reduce sequentially before frame commits into acpRuntimeStore.
  const runtimeRef = useRef<Record<string, AcpSessionRuntimeState>>({
    ...acpRuntimeStore.getSnapshot(),
  });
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
  const defaultAutoDeliverArtifactsRef = useRef(defaultAutoDeliverArtifacts);
  defaultAutoDeliverArtifactsRef.current = defaultAutoDeliverArtifacts;
  const emitPulseEventsViaCoordinator = useCallback(
    (events: readonly BusEvent[]) => {
      if (onEmitPulseEvents) {
        onEmitPulseEvents(events);
      } else {
        coordinator?.emitPulseEvents(events);
      }
    },
    [coordinator, onEmitPulseEvents],
  );
  const onEmitPulseEventsRef = useRef<((events: readonly BusEvent[]) => void) | undefined>(
    emitPulseEventsViaCoordinator,
  );
  onEmitPulseEventsRef.current = emitPulseEventsViaCoordinator;
  const getViewportWorldRectRef = useRef(getViewportWorldRect);
  getViewportWorldRectRef.current = getViewportWorldRect;
  const defaultEngineRef = useRef(defaultEngine);
  defaultEngineRef.current = defaultEngine;

  const cancelledPreviewRef = useRef<Set<string>>(new Set());
  const suppressAutoQueueRef = useRef<Set<string>>(new Set());
  const loadSessionsRef = useRef<(canvasId?: string) => Promise<void>>(async () => {});

  const findSessionRecord = useCallback((sessionId: string): AcpSessionCardRecord | null => {
    if (sessionId === ACP_DRAWER_SESSION_ID) {
      return drawerSessionRef.current;
    }
    return sessionsRef.current.find((s) => s.sessionId === sessionId) ?? null;
  }, []);

  const syncRecordState = useCallback(
    (sessionId: string, patch: AcpRecordPatch) => {
      const current = findSessionRecord(sessionId);
      if (!current || !hasAcpRecordPatchChanges(current, patch)) {
        return;
      }
      if (sessionId === ACP_DRAWER_SESSION_ID) {
        setDrawerSession((prev) => {
          if (!prev || !hasAcpRecordPatchChanges(prev, patch)) return prev;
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
          if (!hasAcpRecordPatchChanges(rec, patch)) return rec;
          changed = true;
          return { ...rec, ...patch, updatedAt: Date.now() };
        });
        if (!changed) return prev;
        sessionsRef.current = next;
        if (!isTauriRuntime()) {
          savePreviewSessions(next);
        }
        return next;
      });
    },
    [findSessionRecord],
  );

  const markSessionRead = useCallback(
    (sessionId: string) => {
      const cur = runtimeRef.current[sessionId];
      if (!cur?.hasUnreadReply) return;
      const next = markAcpSessionRead(cur);
      if (next === cur) return;
      runtimeRef.current = { ...runtimeRef.current, [sessionId]: next };
      acpRuntimeStore.set(sessionId, next);
    },
    [acpRuntimeStore],
  );

  const setFocusSessionId: React.Dispatch<React.SetStateAction<string | null>> = useCallback(
    (action) => {
      const next =
        typeof action === 'function' ? action(focusSessionIdRef.current) : action;
      focusSessionIdRef.current = next;
      setFocusSessionIdRaw(next);
      if (next) {
        markSessionRead(next);
      }
    },
    [markSessionRead],
  );

  const stream = useAcpEventStream({
    sessionsRef,
    runtimeRef,
    acpRuntimeStore,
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
  });

  const loader = useAcpSessionLoader({
    activeCanvasId,
    defaultPermissionMode,
    defaultAutoDeliverArtifacts,
    deferInitialTauriLoad,
    activeCanvasIdRef,
    defaultPermissionModeRef,
    defaultAutoDeliverArtifactsRef,
    defaultEngineRef,
    sessionsRef,
    drawerSessionRef,
    drawerPermOverriddenRef,
    drawerAutoDeliverOverriddenRef,
    runtimeRef,
    acpRuntimeStore,
    loadSessionsRef,
    setSessions,
    setDrawerSession,
    setDefaultCwd,
    setRecentCwds,
    showToast,
  });

  const turnActions = useAcpTurnActions({
    sessionsRef,
    runtimeRef,
    acpRuntimeStore,
    drawerPermOverriddenRef,
    drawerAutoDeliverOverriddenRef,
    cancelledPreviewRef,
    suppressAutoQueueRef,
    dispatchBackendPromptRef: stream.dispatchBackendPromptRef,
    findSessionRecord,
    syncRecordState,
    clearPreviewTimers: stream.clearPreviewTimers,
    buildCardWirePrompt: stream.buildCardWirePrompt,
    handleStreamEvent: stream.handleStreamEvent,
    markSessionRead,
    showToast,
  });

  const sessionActions = useAcpSessionActions({
    defaultCwd,
    sessionsRef,
    drawerSessionRef,
    runtimeRef,
    acpRuntimeStore,
    bundlesRef,
    agentsRef,
    activeCanvasIdRef,
    defaultPermissionModeRef,
    defaultAutoDeliverArtifactsRef,
    onEmitPulseEventsRef,
    getViewportWorldRectRef,
    cancelledPreviewRef,
    suppressAutoQueueRef,
    manuallyRenamedIdsRef,
    autoTitledIdsRef,
    setSessions,
    setDrawerSession,
    setRecentCwds,
    setFocusSessionId,
    findSessionRecord,
    syncRecordState,
    clearPreviewTimers: stream.clearPreviewTimers,
    showToast,
  });

  useIsomorphicLayoutEffect(
    () => coordinator?.registerAcpSessionsReader(() => sessionsRef.current),
    [coordinator],
  );

  useAcpCoordinatorHandler(coordinator, 'applyAcpLayouts', sessionActions.updateSessionLayoutsBatch);
  useAcpCoordinatorHandler(coordinator, 'loadAcpSessions', loader.loadSessions);

  useAcpCoordinatorHandler(coordinator, 'deliverPreviewAcpRoute', async (dispatch) => {
    let label = dispatch.ruleName;
    if (isArtifactFeedbackRuleId(dispatch.ruleId)) {
      const matchedWidget = dispatch.sourceWidgetId
        ? bundlesRef.current.find((b) => b.package.manifest.id === dispatch.sourceWidgetId)
        : undefined;
      const monitorTitle = matchedWidget
        ? resolveWidgetName(matchedWidget.package.manifest)
        : dispatch.ruleName;
      label = getDictionary().artifactCard.live.feedbackTimelineSourceLabel(monitorTitle);
    }
    return turnActions.sendRoutedPrompt(
      dispatch.targetSessionId,
      dispatch.renderedPrompt,
      label,
    );
  });

  useAcpCoordinatorEvent(coordinator, 'activeCanvasChanged', ({ nextCanvasId }) => {
    activeCanvasIdRef.current = nextCanvasId;
  });

  useAcpCoordinatorEvent(coordinator, 'canvasDeleted', ({ canvasId }) => {
    sessionActions.removeSessionsForCanvas(canvasId);
  });

  const visibleSessions = useMemo(
    () =>
      sessions.filter(
        (s) =>
          s.visible &&
          s.archivedAt == null &&
          s.canvasId === activeCanvasId &&
          !isAcpObserverSessionId(s.sessionId),
      ),
    [sessions, activeCanvasId],
  );

  const archivedSessions = useMemo(
    () =>
      sessions
        .filter(
          (s) =>
            (!s.visible || s.archivedAt != null) && !isAcpObserverSessionId(s.sessionId),
        )
        .sort((a, b) => (b.archivedAt ?? b.updatedAt ?? 0) - (a.archivedAt ?? a.updatedAt ?? 0)),
    [sessions],
  );

  const visibleLayoutItems = useMemo(
    () => visibleSessions.map(acpRecordToCanvasLayoutItem),
    [visibleSessions],
  );

  const getRuntimeSnapshot = useCallback(
    () => acpRuntimeStore.getSnapshot(),
    [acpRuntimeStore],
  );

  return {
    sessions,
    drawerSession,
    acpRuntimeStore,
    getRuntimeSnapshot,
    visibleSessions,
    archivedSessions,
    visibleLayoutItems,
    defaultCwd,
    recentCwds,
    focusSessionId,
    setFocusSessionId,
    markSessionRead,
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
    setSessionAutoDeliverArtifacts: turnActions.setSessionAutoDeliverArtifacts,
    setSessionObserverPaused: turnActions.setSessionObserverPaused,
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
    applyHubAcpLayoutPatch: sessionActions.applyHubAcpLayoutPatch,
    removeSessionsForCanvas: sessionActions.removeSessionsForCanvas,
  };
}
