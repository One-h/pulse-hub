import { useCallback, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type {
  AcpSessionCardRecord,
  AcpTimelinePage,
  DefaultAcpPermissionMode,
} from '../../generated/protocol';
import { defaultToAcpPermissionMode } from '../../theme/desktopConfig';
import {
  ACP_DRAWER_SESSION_ID,
  ACP_TIMELINE_PAGE_LIMIT,
  createInitialAcpRuntimeState,
  hydrateRuntimeFromSnapshot,
  prependEarlierTimelinePage,
  type AcpSessionRuntimeState,
  type AcpSessionTimelineSnapshot,
} from '../../canvas-runtime/acpSessionTimeline';
import { getDictionary } from '../../i18n';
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
  activeCanvasIdRef: React.MutableRefObject<string>;
  defaultPermissionModeRef: React.MutableRefObject<DefaultAcpPermissionMode>;
  defaultEngineRef: React.MutableRefObject<string>;
  drawerSessionRef: React.MutableRefObject<AcpSessionCardRecord | null>;
  drawerPermOverriddenRef: React.MutableRefObject<boolean>;
  runtimeRef: React.MutableRefObject<Record<string, AcpSessionRuntimeState>>;
  loadSessionsRef: React.MutableRefObject<() => Promise<void>>;
  setSessions: React.Dispatch<React.SetStateAction<AcpSessionCardRecord[]>>;
  setDrawerSession: React.Dispatch<React.SetStateAction<AcpSessionCardRecord | null>>;
  setRuntimeById: React.Dispatch<React.SetStateAction<Record<string, AcpSessionRuntimeState>>>;
  setDefaultCwd: React.Dispatch<React.SetStateAction<string>>;
  setRecentCwds: React.Dispatch<React.SetStateAction<string[]>>;
  showToast: (text: string, variant?: 'info' | 'success' | 'error') => void;
}

export function useAcpSessionLoader({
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
}: UseAcpSessionLoaderParams) {
  const hydratedOnceRef = useRef<Set<string>>(new Set());
  const notifiedAutoResumeIdsRef = useRef<Set<string>>(new Set());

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

  const loadSessions = useCallback(async () => {
    const inheritedPermMode = defaultToAcpPermissionMode(defaultPermissionModeRef.current);
    if (!isAcpTauriRuntime()) {
      const local = hydratePreviewSessionDefaults(loadPreviewSessions());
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
              {
                totalTimelineCount: localDrawer.totalTimelineCount,
                hasMoreHistory: localDrawer.hasMoreHistory,
                oldestTimelineSeq: localDrawer.oldestTimelineSeq,
              },
            ),
        };
        for (const rec of local) {
          if (!rec.visible || rec.archivedAt != null) continue;
          next[rec.sessionId] =
            prev[rec.sessionId] ??
            createInitialAcpRuntimeState(rec.status, rec.lastError ?? null, rec.timeline ?? [], {
              totalTimelineCount: rec.totalTimelineCount,
              hasMoreHistory: rec.hasMoreHistory,
              oldestTimelineSeq: rec.oldestTimelineSeq,
            });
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
      if (
        autoResumeNotice &&
        Array.isArray(autoResumeNotice.sessionIds) &&
        autoResumeNotice.sessionIds.length > 0
      ) {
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
          const existingDrawer =
            runtimeRef.current[ACP_DRAWER_SESSION_ID] ?? prev[ACP_DRAWER_SESSION_ID];
          if (existingDrawer) {
            const nextError = resolvedDrawer.lastError ?? existingDrawer.lastError;
            next[ACP_DRAWER_SESSION_ID] =
              existingDrawer.status === resolvedDrawer.status &&
              existingDrawer.lastError === nextError
                ? existingDrawer
                : { ...existingDrawer, status: resolvedDrawer.status, lastError: nextError };
          } else {
            next[ACP_DRAWER_SESSION_ID] = createInitialAcpRuntimeState(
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
        } else if (runtimeRef.current[ACP_DRAWER_SESSION_ID] ?? prev[ACP_DRAWER_SESSION_ID]) {
          next[ACP_DRAWER_SESSION_ID] =
            runtimeRef.current[ACP_DRAWER_SESSION_ID] ?? prev[ACP_DRAWER_SESSION_ID];
        }
        for (const rec of records) {
          if (!rec.visible || rec.archivedAt != null) continue;
          const existing = runtimeRef.current[rec.sessionId] ?? prev[rec.sessionId];
          if (existing) {
            const nextError = rec.lastError ?? existing.lastError;
            next[rec.sessionId] =
              existing.status === rec.status && existing.lastError === nextError
                ? existing
                : { ...existing, status: rec.status, lastError: nextError };
          } else {
            next[rec.sessionId] = createInitialAcpRuntimeState(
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
              if (shouldApplyHydratedSnapshot(next[snap.sessionId], hydrated)) {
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
  }, [
    activeCanvasIdRef,
    defaultEngineRef,
    defaultPermissionModeRef,
    drawerPermOverriddenRef,
    drawerSessionRef,
    notifyAutoResumed,
    runtimeRef,
    setDefaultCwd,
    setDrawerSession,
    setRecentCwds,
    setRuntimeById,
    setSessions,
    showToast,
  ]);
  loadSessionsRef.current = loadSessions;

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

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
      if (!isAcpTauriRuntime() && hasSavedPreviewDrawerSession()) {
        savePreviewDrawerSession(next);
      }
      return next;
    });
  }, [activeCanvasId, defaultPermissionMode, drawerPermOverriddenRef, drawerSessionRef, setDrawerSession]);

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
      setRuntimeById((prev) => {
        const target = runtimeRef.current[sessionId] ?? prev[sessionId];
        if (!target || target.loadingEarlierHistory) return prev;
        const next = {
          ...prev,
          [sessionId]: { ...target, loadingEarlierHistory: true },
        };
        runtimeRef.current = next;
        return next;
      });
      try {
        const page = await invoke<AcpTimelinePage>('acp_get_session_timeline_page', {
          args: {
            sessionId,
            beforeSeq,
            limit: ACP_TIMELINE_PAGE_LIMIT,
          },
        });
        setRuntimeById((prev) => {
          const target = runtimeRef.current[sessionId] ?? prev[sessionId];
          if (!target) return prev;
          const next = {
            ...prev,
            [sessionId]: prependEarlierTimelinePage(target, page),
          };
          runtimeRef.current = next;
          return next;
        });
        return page.entries.length > 0;
      } catch {
        setRuntimeById((prev) => {
          const target = runtimeRef.current[sessionId] ?? prev[sessionId];
          if (!target || !target.loadingEarlierHistory) return prev;
          const next = {
            ...prev,
            [sessionId]: { ...target, loadingEarlierHistory: false },
          };
          runtimeRef.current = next;
          return next;
        });
        return false;
      }
    },
    [runtimeRef, setRuntimeById],
  );

  return {
    notifyAutoResumed,
    loadSessions,
    loadEarlierHistory,
  };
}
