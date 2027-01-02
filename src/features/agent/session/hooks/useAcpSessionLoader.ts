import { useCallback, useEffect, useRef } from 'react';
import {
  getAcpDrawerSession,
  getAcpSessionSnapshot,
  getAcpSessionTimelinePage,
  getDefaultAcpCwd,
  listAcpSessions,
  listRecentAcpCwds,
  takeAcpAutoResumeNotice,
  updateAcpSessionConfig,
} from '@platform/api/acp';
import {
  ACP_DRAWER_SESSION_ID,
  type AcpSessionCardRecord,
  type DefaultAcpPermissionMode,
} from '@contracts';
import { defaultToAcpPermissionMode } from '@shared/config/desktopSettings';
import {
  ACP_TIMELINE_PAGE_LIMIT,
  createInitialAcpRuntimeState,
  hydrateRuntimeFromSnapshot,
  isAcpObserverSessionId,
  prependEarlierTimelinePage,
  type AcpSessionRuntimeState,
} from '../../timeline/model/acpSessionTimeline';
import { getDictionary } from '@shared/i18n';
import {
  compactArchivedSessionRecord,
  compactInactiveSessionRecord,
  trimAcpRuntimeForInactive,
  type AcpRuntimeStore,
} from '../model/acpRuntimeStore';

export function shouldApplyHydratedSnapshot(
  cur: AcpSessionRuntimeState | undefined,
  hydrated: AcpSessionRuntimeState,
): boolean {
  return (
    !cur ||
    (cur.items.length === 0 &&
      cur.queuedPrompts.length === 0 &&
      (hydrated.items.length > 0 || hydrated.queuedPrompts.length > 0)) ||
    hydrated.items.length > cur.items.length ||
    (cur.hydratedSeq === undefined &&
      hydrated.items.length >= cur.items.length &&
      (hydrated.items.length > 0 || hydrated.queuedPrompts.length > 0)) ||
    (cur.queuedPrompts.length === 0 && hydrated.queuedPrompts.length > 0)
  );
}

export interface UseAcpSessionLoaderParams {
  activeCanvasId: string;
  defaultPermissionMode: DefaultAcpPermissionMode;
  defaultAutoDeliverArtifacts: boolean;
  settingsHydrated?: boolean;
  deferInitialTauriLoad?: boolean;
  activeCanvasIdRef: React.MutableRefObject<string>;
  defaultPermissionModeRef: React.MutableRefObject<DefaultAcpPermissionMode>;
  defaultAutoDeliverArtifactsRef: React.MutableRefObject<boolean>;
  defaultEngineRef: React.MutableRefObject<string>;
  sessionsRef: React.MutableRefObject<AcpSessionCardRecord[]>;
  drawerSessionRef: React.MutableRefObject<AcpSessionCardRecord | null>;
  drawerPermOverriddenRef: React.MutableRefObject<boolean>;
  drawerAutoDeliverOverriddenRef: React.MutableRefObject<boolean>;
  runtimeRef: React.MutableRefObject<Record<string, AcpSessionRuntimeState>>;
  focusSessionIdRef?: React.MutableRefObject<string | null>;
  acpRuntimeStore: AcpRuntimeStore;
  loadSessionsRef: React.MutableRefObject<(canvasId?: string) => Promise<void>>;
  setSessions: React.Dispatch<React.SetStateAction<AcpSessionCardRecord[]>>;
  setDrawerSession: React.Dispatch<React.SetStateAction<AcpSessionCardRecord | null>>;
  setDefaultCwd: React.Dispatch<React.SetStateAction<string>>;
  setRecentCwds: React.Dispatch<React.SetStateAction<string[]>>;
  showToast: (text: string, variant?: 'info' | 'success' | 'error') => void;
}

export function useAcpSessionLoader({
  activeCanvasId,
  defaultPermissionMode,
  defaultAutoDeliverArtifacts,
  settingsHydrated = true,
  deferInitialTauriLoad = false,
  activeCanvasIdRef,
  defaultPermissionModeRef,
  defaultAutoDeliverArtifactsRef,
  defaultEngineRef,
  sessionsRef,
  drawerSessionRef,
  drawerPermOverriddenRef,
  drawerAutoDeliverOverriddenRef,
  runtimeRef,
  focusSessionIdRef,
  acpRuntimeStore,
  loadSessionsRef,
  setSessions,
  setDrawerSession,
  setDefaultCwd,
  setRecentCwds,
  showToast,
}: UseAcpSessionLoaderParams) {
  const hydratedOnceRef = useRef<Set<string>>(new Set());
  const notifiedAutoResumeIdsRef = useRef<Set<string>>(new Set());
  const prevDefaultAutoDeliverRef = useRef<boolean>(defaultAutoDeliverArtifacts);
  const wasSettingsHydratedRef = useRef<boolean>(settingsHydrated);
  const loadSeqRef = useRef<number>(0);

  const forgetHydratedSessions = useCallback((sessionIds: Iterable<string>) => {
    for (const id of sessionIds) {
      hydratedOnceRef.current.delete(id);
    }
  }, []);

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

  const loadSessions = useCallback(async (canvasIdOverride?: string) => {
    const reqSeq = (loadSeqRef.current += 1);
    const resolvedCanvasId = canvasIdOverride?.trim() || activeCanvasIdRef.current;
    if (resolvedCanvasId) {
      activeCanvasIdRef.current = resolvedCanvasId;
    }
    const inheritedPermMode = defaultToAcpPermissionMode(defaultPermissionModeRef.current);
    const inheritedAutoDeliver = Boolean(defaultAutoDeliverArtifactsRef.current);

    try {
      const [records, cwd, recents, rawDrawerRec, autoResumeNotice] = await Promise.all([
        listAcpSessions(),
        getDefaultAcpCwd().catch(() => ''),
        listRecentAcpCwds().catch(() => []),
        getAcpDrawerSession({
          canvasId: resolvedCanvasId,
          engine: defaultEngineRef.current,
          permissionMode: inheritedPermMode,
          autoDeliverArtifacts: inheritedAutoDeliver,
        }).catch(() => null),
        takeAcpAutoResumeNotice().catch(() => null),
      ]);
      if (
        autoResumeNotice &&
        Array.isArray(autoResumeNotice.sessionIds) &&
        autoResumeNotice.sessionIds.length > 0
      ) {
        notifyAutoResumed(autoResumeNotice.sessionIds);
      }
      if (reqSeq !== loadSeqRef.current) {
        return;
      }
      const focusedId = focusSessionIdRef?.current ?? null;
      const validKnownIds = new Set<string>([ACP_DRAWER_SESSION_ID]);
      for (const rec of records) {
        validKnownIds.add(rec.sessionId);
      }
      for (const id of Array.from(hydratedOnceRef.current)) {
        if (!validKnownIds.has(id)) {
          hydratedOnceRef.current.delete(id);
        }
      }
      for (const id of Array.from(notifiedAutoResumeIdsRef.current)) {
        if (!validKnownIds.has(id)) {
          notifiedAutoResumeIdsRef.current.delete(id);
        }
      }

      const visibleNonObserverRecords = records
        .filter((rec) => !isAcpObserverSessionId(rec.sessionId))
        .map((rec) => {
          if (!rec.visible || rec.archivedAt != null) {
            return compactArchivedSessionRecord(rec);
          }
          if (rec.canvasId !== resolvedCanvasId && rec.sessionId !== focusedId) {
            return compactInactiveSessionRecord(rec);
          }
          return rec;
        });
      if (cwd) setDefaultCwd(cwd);
      setRecentCwds(recents);
      sessionsRef.current = visibleNonObserverRecords;
      setSessions(visibleNonObserverRecords);

      const isFreshRawDrawer = (rawDrawerRec?.timeline?.length ?? 0) === 0;
      const resolvedDrawer = rawDrawerRec
        ? {
            ...rawDrawerRec,
            ...(!drawerPermOverriddenRef.current &&
            isFreshRawDrawer &&
            rawDrawerRec.permissionMode !== inheritedPermMode
              ? { permissionMode: inheritedPermMode }
              : {}),
          }
        : rawDrawerRec;
      if (resolvedDrawer) {
        setDrawerSession(resolvedDrawer);
        drawerSessionRef.current = resolvedDrawer;
      }

      const prevRuntime = runtimeRef.current;
      const nextRuntime: Record<string, AcpSessionRuntimeState> = {};
      if (resolvedDrawer) {
        const existingDrawer = prevRuntime[ACP_DRAWER_SESSION_ID];
        if (existingDrawer) {
          const nextError = resolvedDrawer.lastError ?? existingDrawer.lastError;
          const nextStatus = resolvedDrawer.status ?? existingDrawer.status;
          nextRuntime[ACP_DRAWER_SESSION_ID] =
            existingDrawer.status === nextStatus &&
            existingDrawer.lastError === nextError
              ? existingDrawer
              : { ...existingDrawer, status: nextStatus, lastError: nextError };
        } else {
          nextRuntime[ACP_DRAWER_SESSION_ID] = createInitialAcpRuntimeState(
            resolvedDrawer.status,
            resolvedDrawer.lastError ?? null,
            resolvedDrawer.timeline ?? [],
            {
              totalTimelineCount: resolvedDrawer.totalTimelineCount,
              hasMoreHistory: resolvedDrawer.hasMoreHistory,
              oldestTimelineSeq: resolvedDrawer.oldestTimelineSeq,
            },
          );
        }
      } else if (prevRuntime[ACP_DRAWER_SESSION_ID]) {
        nextRuntime[ACP_DRAWER_SESSION_ID] = prevRuntime[ACP_DRAWER_SESSION_ID];
      }
      for (const rec of records) {
        if (!rec.visible || rec.archivedAt != null) {
          hydratedOnceRef.current.delete(rec.sessionId);
          continue;
        }
        const isActiveCanvasSession =
          rec.canvasId === resolvedCanvasId || rec.sessionId === focusedId;
        const existing = prevRuntime[rec.sessionId];
        let resolvedRuntime: AcpSessionRuntimeState;
        if (existing) {
          const nextError = rec.lastError ?? existing.lastError;
          const nextStatus = rec.status ?? existing.status;
          resolvedRuntime =
            existing.status === nextStatus && existing.lastError === nextError
              ? existing
              : { ...existing, status: nextStatus, lastError: nextError };
        } else {
          resolvedRuntime = createInitialAcpRuntimeState(
            rec.status,
            rec.lastError ?? null,
            rec.timeline ?? [],
            {
              totalTimelineCount: rec.totalTimelineCount,
              hasMoreHistory: rec.hasMoreHistory,
              oldestTimelineSeq: rec.oldestTimelineSeq,
            },
          );
        }
        if (!isActiveCanvasSession) {
          const trimmed = trimAcpRuntimeForInactive(resolvedRuntime);
          if (trimmed !== resolvedRuntime) {
            hydratedOnceRef.current.delete(rec.sessionId);
            resolvedRuntime = trimmed;
          }
        }
        nextRuntime[rec.sessionId] = resolvedRuntime;
      }
      runtimeRef.current = nextRuntime;
      acpRuntimeStore.replaceAll(nextRuntime);

      const hydrateTargets = [
        ...records.filter(
          (rec) =>
            rec.visible &&
            rec.archivedAt == null &&
            (rec.canvasId === resolvedCanvasId || rec.sessionId === focusedId),
        ),
        ...(resolvedDrawer ? [resolvedDrawer] : []),
      ];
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
              return await getAcpSessionSnapshot(rec.sessionId);
            } catch {
              return null;
            }
          }),
        );
        if (reqSeq !== loadSeqRef.current) {
          return;
        }
        if (snapshots.some(Boolean)) {
          const hydratedEntries: Array<[string, AcpSessionRuntimeState]> = [];
          const nextHydratedMap = { ...runtimeRef.current };
          for (const snap of snapshots) {
            if (!snap) continue;
            const hydrated = hydrateRuntimeFromSnapshot(snap);
            if (shouldApplyHydratedSnapshot(nextHydratedMap[snap.sessionId], hydrated)) {
              nextHydratedMap[snap.sessionId] = hydrated;
              hydratedEntries.push([snap.sessionId, hydrated]);
            }
          }
          if (hydratedEntries.length > 0) {
            runtimeRef.current = nextHydratedMap;
            acpRuntimeStore.batchSet(hydratedEntries);
          }
        }
      }
    } catch (err) {
      showToast(
        `${getDictionary().toasts.acpSessionsLoadFailed}：${err instanceof Error ? err.message : String(err)}`,
        'error',
      );
    }
  }, [
    acpRuntimeStore,
    activeCanvasIdRef,
    defaultEngineRef,
    defaultPermissionModeRef,
    defaultAutoDeliverArtifactsRef,
    drawerPermOverriddenRef,
    drawerAutoDeliverOverriddenRef,
    drawerSessionRef,
    focusSessionIdRef,
    notifyAutoResumed,
    runtimeRef,
    sessionsRef,
    setDefaultCwd,
    setDrawerSession,
    setRecentCwds,
    setSessions,
    showToast,
  ]);
  loadSessionsRef.current = loadSessions;

  useEffect(() => {
    if (deferInitialTauriLoad) {
      return;
    }
    void loadSessions();
  }, [deferInitialTauriLoad, loadSessions]);

  // Keep built-in drawer canvas_id synced and inherit global defaults while not explicitly overridden
  useEffect(() => {
    const inheritedPerm = defaultToAcpPermissionMode(defaultPermissionMode);
    const inheritedAutoDeliver = Boolean(defaultAutoDeliverArtifacts);
    if (!settingsHydrated) {
      prevDefaultAutoDeliverRef.current = inheritedAutoDeliver;
      return;
    }
    const firstHydratedSync = !wasSettingsHydratedRef.current;
    wasSettingsHydratedRef.current = true;
    const globalAutoDeliverChanged =
      !firstHydratedSync && prevDefaultAutoDeliverRef.current !== inheritedAutoDeliver;
    prevDefaultAutoDeliverRef.current = inheritedAutoDeliver;
    setDrawerSession((prev) => {
      if (!prev) return prev;
      const isFresh = (prev.timeline?.length ?? 0) === 0;
      const shouldSyncPerm = !drawerPermOverriddenRef.current && isFresh;
      const shouldSyncAutoDeliver =
        !drawerAutoDeliverOverriddenRef.current &&
        isFresh &&
        globalAutoDeliverChanged;
      const nextPerm = shouldSyncPerm ? inheritedPerm : prev.permissionMode;
      const nextAutoDeliver = shouldSyncAutoDeliver
        ? inheritedAutoDeliver
        : Boolean(prev.autoDeliverArtifacts);
      if (
        prev.canvasId === activeCanvasId &&
        prev.permissionMode === nextPerm &&
        Boolean(prev.autoDeliverArtifacts) === nextAutoDeliver
      ) {
        return prev;
      }
      const next = {
        ...prev,
        canvasId: activeCanvasId,
        permissionMode: nextPerm,
        autoDeliverArtifacts: nextAutoDeliver,
        updatedAt: Date.now(),
      };
      drawerSessionRef.current = next;
      if (
        shouldSyncAutoDeliver &&
        Boolean(prev.autoDeliverArtifacts) !== nextAutoDeliver
      ) {
        void updateAcpSessionConfig({
          sessionId: ACP_DRAWER_SESSION_ID,
          autoDeliverArtifacts: nextAutoDeliver,
        }).catch(() => {});
      }
      return next;
    });
  }, [
    activeCanvasId,
    defaultPermissionMode,
    defaultAutoDeliverArtifacts,
    settingsHydrated,
    drawerPermOverriddenRef,
    drawerAutoDeliverOverriddenRef,
    drawerSessionRef,
    setDrawerSession,
  ]);

  const loadEarlierHistory = useCallback(
    async (sessionId: string): Promise<boolean> => {
      const cur = runtimeRef.current[sessionId];
      if (!cur || !cur.hasMoreHistory || cur.loadingEarlierHistory || cur.oldestTimelineSeq == null) {
        return false;
      }
      const beforeSeq = cur.oldestTimelineSeq;
      const loadingState: AcpSessionRuntimeState = { ...cur, loadingEarlierHistory: true };
      runtimeRef.current = { ...runtimeRef.current, [sessionId]: loadingState };
      acpRuntimeStore.set(sessionId, loadingState);
      try {
        const page = await getAcpSessionTimelinePage({
          sessionId,
          beforeSeq,
          limit: ACP_TIMELINE_PAGE_LIMIT,
        });
        const target = runtimeRef.current[sessionId];
        if (target) {
          const mergedState = prependEarlierTimelinePage(target, page);
          runtimeRef.current = { ...runtimeRef.current, [sessionId]: mergedState };
          acpRuntimeStore.set(sessionId, mergedState);
        }
        return (page.entries?.length ?? 0) > 0;
      } catch {
        const target = runtimeRef.current[sessionId];
        if (target && target.loadingEarlierHistory) {
          const recoveredState = { ...target, loadingEarlierHistory: false };
          runtimeRef.current = { ...runtimeRef.current, [sessionId]: recoveredState };
          acpRuntimeStore.set(sessionId, recoveredState);
        }
        return false;
      }
    },
    [acpRuntimeStore, runtimeRef],
  );

  return {
    notifyAutoResumed,
    forgetHydratedSessions,
    loadSessions,
    loadEarlierHistory,
  };
}
