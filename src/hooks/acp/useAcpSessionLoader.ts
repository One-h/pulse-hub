import { useCallback, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { AcpSessionCardRecord, AcpTimelinePage, DefaultAcpPermissionMode } from '@contracts';
import { defaultToAcpPermissionMode } from '../../theme/desktopConfig';
import {
  ACP_DRAWER_SESSION_ID,
  ACP_TIMELINE_PAGE_LIMIT,
  createInitialAcpRuntimeState,
  hydrateRuntimeFromSnapshot,
  isAcpObserverSessionId,
  prependEarlierTimelinePage,
  type AcpSessionRuntimeState,
  type AcpSessionTimelineSnapshot,
} from '../../canvas-runtime/acpSessionTimeline';
import { getDictionary } from '../../i18n';
import type { AcpRuntimeStore } from '../../state/acpRuntimeStore';
import {
  hasSavedPreviewDrawerSession,
  hydratePreviewSessionDefaults,
  isAcpTauriRuntime,
  loadPreviewDrawerSession,
  loadPreviewRecentCwds,
  loadPreviewSessions,
  savePreviewDrawerSession,
} from './acpPreviewRuntime';
import type { AcpAutoResumeNotice } from './acpTypes';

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
  const loadSeqRef = useRef<number>(0);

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
    if (!isAcpTauriRuntime()) {
      const local = hydratePreviewSessionDefaults(loadPreviewSessions());
      const localDrawerBase = loadPreviewDrawerSession(
        defaultEngineRef.current,
        '~/workspace/pulse-hub',
        inheritedPermMode,
        resolvedCanvasId,
        inheritedAutoDeliver,
      );
      const isFreshDrawer = (localDrawerBase.timeline?.length ?? 0) === 0;
      const hasSavedDrawer = hasSavedPreviewDrawerSession();
      const localDrawer = {
        ...localDrawerBase,
        ...(!drawerPermOverriddenRef.current && isFreshDrawer
          ? { permissionMode: inheritedPermMode }
          : {}),
        ...(!drawerAutoDeliverOverriddenRef.current && !hasSavedDrawer && isFreshDrawer
          ? { autoDeliverArtifacts: inheritedAutoDeliver }
          : {}),
      };
      setDrawerSession(localDrawer);
      drawerSessionRef.current = localDrawer;
      sessionsRef.current = local;
      setSessions(local);
      setRecentCwds(loadPreviewRecentCwds());
      const prevMap = runtimeRef.current;
      const nextMap: Record<string, AcpSessionRuntimeState> = {
        [ACP_DRAWER_SESSION_ID]:
          prevMap[ACP_DRAWER_SESSION_ID] ??
          createInitialAcpRuntimeState(
            localDrawer.status,
            localDrawer.lastError ?? null,
            localDrawer.timeline ?? [],
            {
              totalTimelineCount: localDrawer.totalTimelineCount,
              hasMoreHistory: localDrawer.hasMoreHistory,
              oldestTimelineSeq: localDrawer.oldestTimelineSeq,
            },
          ),
      };
      for (const rec of local) {
        if (!rec.visible || rec.archivedAt != null) continue;
        nextMap[rec.sessionId] =
          prevMap[rec.sessionId] ??
          createInitialAcpRuntimeState(rec.status, rec.lastError ?? null, rec.timeline ?? [], {
            totalTimelineCount: rec.totalTimelineCount,
            hasMoreHistory: rec.hasMoreHistory,
            oldestTimelineSeq: rec.oldestTimelineSeq,
          });
      }
      runtimeRef.current = nextMap;
      acpRuntimeStore.replaceAll(nextMap);
      return;
    }

    try {
      const [records, cwd, recents, rawDrawerRec, autoResumeNotice] = await Promise.all([
        invoke<AcpSessionCardRecord[]>('acp_list_sessions'),
        invoke<string>('acp_default_cwd').catch(() => ''),
        invoke<string[]>('acp_list_recent_cwds').catch(() => []),
        invoke<AcpSessionCardRecord | null>('acp_get_drawer_session', {
          args: {
            canvasId: resolvedCanvasId,
            engine: defaultEngineRef.current,
            permissionMode: inheritedPermMode,
            autoDeliverArtifacts: inheritedAutoDeliver,
          },
        }).catch(() => null),
        invoke<AcpAutoResumeNotice | null>('acp_take_auto_resume_notice').catch(() => null),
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
      const visibleNonObserverRecords = records.filter(
        (rec) => !isAcpObserverSessionId(rec.sessionId),
      );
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
        if (!rec.visible || rec.archivedAt != null) continue;
        const existing = prevRuntime[rec.sessionId];
        if (existing) {
          const nextError = rec.lastError ?? existing.lastError;
          const nextStatus = rec.status ?? existing.status;
          nextRuntime[rec.sessionId] =
            existing.status === nextStatus && existing.lastError === nextError
              ? existing
              : { ...existing, status: nextStatus, lastError: nextError };
        } else {
          nextRuntime[rec.sessionId] = createInitialAcpRuntimeState(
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
      }
      runtimeRef.current = nextRuntime;
      acpRuntimeStore.replaceAll(nextRuntime);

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
    if (deferInitialTauriLoad && isAcpTauriRuntime()) {
      return;
    }
    void loadSessions();
  }, [deferInitialTauriLoad, loadSessions]);

  // Allow browser preview harnesses to reload seeded ACP session additions dynamically
  useEffect(() => {
    if (isAcpTauriRuntime() || typeof window === 'undefined') {
      return;
    }
    const onPreviewSessionsUpdated = () => {
      void loadSessionsRef.current();
    };
    window.addEventListener('pulse-hub:preview-acp-sessions-updated', onPreviewSessionsUpdated);
    return () => {
      window.removeEventListener(
        'pulse-hub:preview-acp-sessions-updated',
        onPreviewSessionsUpdated,
      );
    };
  }, [loadSessionsRef]);

  // Keep built-in drawer canvas_id synced and inherit global defaults while not explicitly overridden
  useEffect(() => {
    const inheritedPerm = defaultToAcpPermissionMode(defaultPermissionMode);
    const inheritedAutoDeliver = Boolean(defaultAutoDeliverArtifacts);
    const globalAutoDeliverChanged =
      prevDefaultAutoDeliverRef.current !== inheritedAutoDeliver;
    prevDefaultAutoDeliverRef.current = inheritedAutoDeliver;
    setDrawerSession((prev) => {
      if (!prev) return prev;
      const isFresh = (prev.timeline?.length ?? 0) === 0;
      const shouldSyncPerm = !drawerPermOverriddenRef.current && isFresh;
      const shouldSyncAutoDeliver =
        !drawerAutoDeliverOverriddenRef.current &&
        isFresh &&
        (globalAutoDeliverChanged || (!isAcpTauriRuntime() && !hasSavedPreviewDrawerSession()));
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
        isAcpTauriRuntime() &&
        shouldSyncAutoDeliver &&
        Boolean(prev.autoDeliverArtifacts) !== nextAutoDeliver
      ) {
        void invoke<AcpSessionCardRecord>('acp_update_session_config', {
          args: {
            sessionId: ACP_DRAWER_SESSION_ID,
            autoDeliverArtifacts: nextAutoDeliver,
          },
        }).catch(() => {});
      }
      if (!isAcpTauriRuntime() && hasSavedPreviewDrawerSession()) {
        savePreviewDrawerSession(next);
      }
      return next;
    });
  }, [
    activeCanvasId,
    defaultPermissionMode,
    defaultAutoDeliverArtifacts,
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
      if (!isAcpTauriRuntime()) {
        return false;
      }
      const beforeSeq = cur.oldestTimelineSeq;
      const loadingState: AcpSessionRuntimeState = { ...cur, loadingEarlierHistory: true };
      runtimeRef.current = { ...runtimeRef.current, [sessionId]: loadingState };
      acpRuntimeStore.set(sessionId, loadingState);
      try {
        const page = await invoke<AcpTimelinePage>('acp_get_session_timeline_page', {
          args: {
            sessionId,
            beforeSeq,
            limit: ACP_TIMELINE_PAGE_LIMIT,
          },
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
    loadSessions,
    loadEarlierHistory,
  };
}
