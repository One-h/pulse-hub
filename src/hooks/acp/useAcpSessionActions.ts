import { useCallback, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type {
  AcpSessionCardRecord,
  BusEvent,
  CanvasLayoutItem,
  CascadeArtifactsPolicy,
  DefaultAcpPermissionMode,
  RenderedBox,
} from '@contracts';
import type { WidgetBundleDto } from '../../canvas-runtime/canvasSync';
import { getLinkedArtifactsForSession } from '../../canvas-runtime/artifactDeliverables';
import { defaultToAcpPermissionMode } from '../../theme/desktopConfig';
import {
  ACP_DRAWER_SESSION_ID,
  computeNextAcpCardLayout,
  createInitialAcpRuntimeState,
  DEFAULT_ACP_CARD_HEIGHT,
  DEFAULT_ACP_CARD_WIDTH,
  deriveDefaultAcpCardTitle,
  extractCwdName,
  getAcpEngineMeta,
  normalizeAcpEngineId,
  recordRecentCwdList,
  removeRecentCwdList,
  sanitizeAcpTitleInput,
  type AcpSessionRuntimeState,
} from '../../canvas-runtime/acpSessionTimeline';
import type { DetectedAcpAgent } from '../../theme/agentConfig';
import { getDictionary } from '../../i18n';
import type { AcpRuntimeStore } from '../../state/acpRuntimeStore';
import {
  applyPreviewConfigPatch,
  buildPreviewRestoredSession,
  buildPreviewSessionCardRecord,
  isAcpTauriRuntime,
  savePreviewDrawerSession,
  savePreviewRecentCwds,
  savePreviewSessions,
  toDispatchedPulseEvent,
} from './acpPreviewRuntime';
import type {
  AcpRecordPatch,
  CreateAcpSessionCardInput,
  UpdateAcpSessionConfigPatch,
} from './acpTypes';

export interface ApplyAcpLayoutUpdatesResult {
  nextSessions: AcpSessionCardRecord[];
  changed: boolean;
  matchedItems: CanvasLayoutItem[];
}

/**
 * Pure layout updater for ACP session cards. Normalizes finite coordinates/dimensions and
 * non-empty `canvasId` so neither optimistic state nor `acp_update_session_layout` IPC can
 * overwrite a card with invalid geometry or clobber its canvas assignment.
 */
export function applyAcpLayoutUpdates(
  sessions: readonly AcpSessionCardRecord[],
  items: readonly CanvasLayoutItem[],
  fallbackCanvasId: string,
  now = Date.now(),
): ApplyAcpLayoutUpdatesResult {
  if (items.length === 0 || sessions.length === 0) {
    return { nextSessions: sessions as AcpSessionCardRecord[], changed: false, matchedItems: [] };
  }
  const byId = new Map(items.map((item) => [item.widgetId, item]));
  let changed = false;
  const matchedById = new Map<string, CanvasLayoutItem>();
  const nextSessions = sessions.map((rec) => {
    const match = byId.get(rec.sessionId);
    if (!match) return rec;
    const cleanCanvasId = match.canvasId?.trim() || rec.canvasId || fallbackCanvasId || 'default';
    const nextX = Number.isFinite(match.x) ? match.x : rec.x;
    const nextY = Number.isFinite(match.y) ? match.y : rec.y;
    const nextW = Number.isFinite(match.w) && match.w > 0 ? Math.round(match.w) : rec.w;
    const nextH = Number.isFinite(match.h) && match.h > 0 ? Math.round(match.h) : rec.h;
    const nextZ = Number.isFinite(match.zIndex) ? Math.round(match.zIndex ?? 0) : (rec.zIndex ?? 0);
    const nextVisible = typeof match.visible === 'boolean' ? match.visible : rec.visible;
    const nextPinned = Boolean(match.pinned);
    const normalized: CanvasLayoutItem = {
      canvasId: cleanCanvasId,
      widgetId: rec.sessionId,
      x: nextX,
      y: nextY,
      w: nextW,
      h: nextH,
      visible: nextVisible,
      zIndex: nextZ,
      pinned: nextPinned,
    };
    matchedById.set(rec.sessionId, normalized);
    changed = true;
    return {
      ...rec,
      canvasId: cleanCanvasId,
      x: nextX,
      y: nextY,
      w: nextW,
      h: nextH,
      visible: nextVisible,
      zIndex: nextZ,
      pinned: nextPinned,
      updatedAt: now,
    };
  });
  const matchedItems: CanvasLayoutItem[] = [];
  for (const item of items) {
    const normalized = matchedById.get(item.widgetId);
    if (normalized) {
      matchedItems.push(normalized);
    }
  }
  return {
    nextSessions: changed ? nextSessions : (sessions as AcpSessionCardRecord[]),
    changed,
    matchedItems,
  };
}

export interface UseAcpSessionActionsParams {
  defaultCwd: string;
  sessionsRef: React.MutableRefObject<AcpSessionCardRecord[]>;
  drawerSessionRef: React.MutableRefObject<AcpSessionCardRecord | null>;
  runtimeRef: React.MutableRefObject<Record<string, AcpSessionRuntimeState>>;
  acpRuntimeStore: AcpRuntimeStore;
  bundlesRef: React.MutableRefObject<readonly WidgetBundleDto[]>;
  agentsRef: React.MutableRefObject<readonly DetectedAcpAgent[]>;
  activeCanvasIdRef: React.MutableRefObject<string>;
  defaultPermissionModeRef: React.MutableRefObject<DefaultAcpPermissionMode>;
  defaultAutoDeliverArtifactsRef: React.MutableRefObject<boolean>;
  onEmitPulseEventsRef: React.MutableRefObject<((events: readonly BusEvent[]) => void) | undefined>;
  getViewportWorldRectRef?: React.MutableRefObject<(() => RenderedBox | null) | undefined>;
  cancelledPreviewRef: React.MutableRefObject<Set<string>>;
  suppressAutoQueueRef: React.MutableRefObject<Set<string>>;
  manuallyRenamedIdsRef?: React.MutableRefObject<Set<string>>;
  autoTitledIdsRef?: React.MutableRefObject<Set<string>>;
  setSessions: React.Dispatch<React.SetStateAction<AcpSessionCardRecord[]>>;
  setDrawerSession: React.Dispatch<React.SetStateAction<AcpSessionCardRecord | null>>;
  setRecentCwds: React.Dispatch<React.SetStateAction<string[]>>;
  setFocusSessionId: React.Dispatch<React.SetStateAction<string | null>>;
  findSessionRecord: (sessionId: string) => AcpSessionCardRecord | null;
  syncRecordState: (sessionId: string, patch: AcpRecordPatch) => void;
  clearPreviewTimers: (sessionId: string) => void;
  showToast: (text: string, variant?: 'info' | 'success' | 'error') => void;
}

export function useAcpSessionActions({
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
  clearPreviewTimers,
  showToast,
}: UseAcpSessionActionsParams) {
  const [creatingSession, setCreatingSession] = useState(false);

  const pickDirectory = useCallback(
    async (defaultPath?: string): Promise<string | null> => {
      if (!isAcpTauriRuntime()) {
        showToast(getDictionary().toasts.acpBrowsePreviewUnsupported, 'info');
        return null;
      }
      try {
        const picked = await invoke<string | null>('acp_pick_directory', {
          args: {
            defaultPath: defaultPath?.trim() || defaultCwd || undefined,
            title: getDictionary().acpSession.browseCwdTitle,
          },
        });
        return picked && picked.trim() ? picked.trim() : null;
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), 'error');
        return null;
      }
    },
    [defaultCwd, showToast],
  );

  const recordRecentCwd = useCallback(
    (cwd: string) => {
      const clean = cwd.trim();
      if (!clean) return;
      setRecentCwds((prev) => {
        const next = recordRecentCwdList(prev, clean);
        if (!isAcpTauriRuntime()) savePreviewRecentCwds(next);
        return next;
      });
    },
    [setRecentCwds],
  );

  const removeRecentCwd = useCallback(
    async (cwd: string) => {
      if (!isAcpTauriRuntime()) {
        setRecentCwds((prev) => {
          const next = removeRecentCwdList(prev, cwd);
          savePreviewRecentCwds(next);
          return next;
        });
        return;
      }
      try {
        const next = await invoke<string[]>('acp_remove_recent_cwd', {
          args: { cwd },
        });
        setRecentCwds(next);
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), 'error');
      }
    },
    [setRecentCwds, showToast],
  );

  const createSessionCard = useCallback(
    async (input: CreateAcpSessionCardInput): Promise<AcpSessionCardRecord | null> => {
      const targetCanvasId = input.canvasId?.trim() || activeCanvasIdRef.current;
      const engineId = normalizeAcpEngineId(input.engine);
      const effectiveEngine = engineId === 'custom' ? input.engine.trim() || 'claude' : engineId;
      const cwd = input.cwd.trim() || defaultCwd || '~/workspace/pulse-hub';
      const defaultTitle = deriveDefaultAcpCardTitle(effectiveEngine, cwd);
      const explicitTitle = input.title ? sanitizeAcpTitleInput(input.title) : null;
      const title = explicitTitle || defaultTitle;
      const matchedAgent = agentsRef.current.find(
        (a) => normalizeAcpEngineId(a.id) === normalizeAcpEngineId(effectiveEngine),
      );
      const parentSessionId = input.parentSessionId?.trim() || null;
      const viewportWorldRect =
        !parentSessionId && targetCanvasId === activeCanvasIdRef.current
          ? (getViewportWorldRectRef?.current?.() ?? null)
          : null;
      const slot = computeNextAcpCardLayout(
        bundlesRef.current,
        sessionsRef.current.filter((s) => s.visible && s.archivedAt == null),
        targetCanvasId,
        DEFAULT_ACP_CARD_WIDTH,
        DEFAULT_ACP_CARD_HEIGHT,
        parentSessionId,
        viewportWorldRect,
      );

      const systemPrompt = input.systemPrompt?.trim() || null;
      const initialPermissionMode =
        input.permissionMode ?? defaultToAcpPermissionMode(defaultPermissionModeRef.current);
      const initialAutoDeliverArtifacts =
        input.autoDeliverArtifacts ?? Boolean(defaultAutoDeliverArtifactsRef.current);
      setCreatingSession(true);
      try {
        let created: AcpSessionCardRecord;
        if (isAcpTauriRuntime()) {
          created = await invoke<AcpSessionCardRecord>('acp_create_session', {
            args: {
              canvasId: targetCanvasId,
              title,
              engine: effectiveEngine,
              command: matchedAgent?.command ?? null,
              args: matchedAgent?.args ?? [],
              cwd,
              systemPrompt,
              modelId: input.modelId?.trim() || null,
              thoughtLevel: input.thoughtLevel?.trim() || null,
              permissionMode: initialPermissionMode,
              autoDeliverArtifacts: initialAutoDeliverArtifacts,
              x: slot.x,
              y: slot.y,
              w: slot.w,
              h: slot.h,
              zIndex: slot.zIndex,
              pinned: false,
            },
          });
        } else {
          created = buildPreviewSessionCardRecord({
            targetCanvasId,
            title,
            effectiveEngine,
            matchedAgent,
            cwd,
            systemPrompt,
            parentSessionId,
            modelId: input.modelId?.trim() || undefined,
            thoughtLevel: input.thoughtLevel?.trim() || undefined,
            initialPermissionMode,
            initialAutoDeliverArtifacts,
            slot,
          });
        }

        const nextSessionsSnapshot = [...sessionsRef.current, created];
        sessionsRef.current = nextSessionsSnapshot;
        if (explicitTitle && explicitTitle !== defaultTitle) {
          manuallyRenamedIdsRef?.current.add(created.sessionId);
        } else {
          manuallyRenamedIdsRef?.current.delete(created.sessionId);
        }
        autoTitledIdsRef?.current.delete(created.sessionId);
        setSessions((prev) => {
          const next = [...prev, created];
          sessionsRef.current = next;
          if (!isAcpTauriRuntime()) savePreviewSessions(next);
          return next;
        });
        if (!isAcpTauriRuntime() && parentSessionId && onEmitPulseEventsRef.current) {
          onEmitPulseEventsRef.current([
            toDispatchedPulseEvent(created.sessionId, targetCanvasId, 'acp_spawn', parentSessionId),
          ]);
        }
        recordRecentCwd(created.cwd);
        const createdRuntime = createInitialAcpRuntimeState(
          created.status,
          created.lastError ?? null,
          created.timeline ?? [],
        );
        runtimeRef.current = { ...runtimeRef.current, [created.sessionId]: createdRuntime };
        acpRuntimeStore.set(created.sessionId, createdRuntime);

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
    [
      acpRuntimeStore,
      activeCanvasIdRef,
      agentsRef,
      autoTitledIdsRef,
      bundlesRef,
      defaultCwd,
      defaultPermissionModeRef,
      defaultAutoDeliverArtifactsRef,
      getViewportWorldRectRef,
      manuallyRenamedIdsRef,
      onEmitPulseEventsRef,
      recordRecentCwd,
      runtimeRef,
      sessionsRef,
      setSessions,
      showToast,
    ],
  );

  const updateSessionConfig = useCallback(
    async (
      sessionId: string,
      patch: UpdateAcpSessionConfigPatch,
    ): Promise<AcpSessionCardRecord | null> => {
      const existing = findSessionRecord(sessionId);
      const nextEngineRaw = patch.engine?.trim();
      const normalizedEngine = nextEngineRaw
        ? normalizeAcpEngineId(nextEngineRaw) === 'custom'
          ? nextEngineRaw
          : normalizeAcpEngineId(nextEngineRaw)
        : existing?.engine ?? 'claude';
      const nextCwd = patch.cwd?.trim() || existing?.cwd || defaultCwd || '~/workspace/pulse-hub';
      const envChanged =
        existing !== null &&
        (normalizedEngine !== existing.engine || nextCwd !== existing.cwd);
      const explicitTitle = patch.title ? sanitizeAcpTitleInput(patch.title) : null;
      const nextTitle =
        explicitTitle ||
        (!envChanged && existing?.title?.trim()
          ? existing.title.trim()
          : deriveDefaultAcpCardTitle(normalizedEngine, nextCwd));

      let updated: AcpSessionCardRecord | null = null;
      if (isAcpTauriRuntime()) {
        try {
          const matchedAgent = agentsRef.current.find(
            (a) => normalizeAcpEngineId(a.id) === normalizeAcpEngineId(normalizedEngine),
          );
          updated = await invoke<AcpSessionCardRecord>('acp_update_session_config', {
            args: {
              sessionId,
              title: explicitTitle ?? null,
              engine: patch.engine ? normalizedEngine : null,
              cwd: patch.cwd ? nextCwd : null,
              command: patch.engine ? matchedAgent?.command ?? null : null,
              args: patch.engine ? matchedAgent?.args ?? [] : null,
              autoDeliverArtifacts: patch.autoDeliverArtifacts ?? null,
            },
          });
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), 'error');
          return null;
        }
      } else if (existing) {
        updated = applyPreviewConfigPatch(
          existing,
          normalizedEngine,
          nextCwd,
          nextTitle,
          Date.now(),
          patch.autoDeliverArtifacts,
        );
      }

      if (!updated) return null;
      const finalRecord = updated;
      if (explicitTitle) {
        manuallyRenamedIdsRef?.current.add(sessionId);
        autoTitledIdsRef?.current.delete(sessionId);
      } else if (envChanged) {
        manuallyRenamedIdsRef?.current.delete(sessionId);
        autoTitledIdsRef?.current.delete(sessionId);
      }
      if (finalRecord.cwd) {
        recordRecentCwd(finalRecord.cwd);
      }
      if (sessionId === ACP_DRAWER_SESSION_ID) {
        const finalUpdated = { ...finalRecord, visible: false, archived: false };
        setDrawerSession(finalUpdated);
        drawerSessionRef.current = finalUpdated;
        if (!isAcpTauriRuntime()) savePreviewDrawerSession(finalUpdated);
      } else {
        const nextSnapshot = sessionsRef.current.map((rec) =>
          rec.sessionId === sessionId ? finalRecord : rec,
        );
        sessionsRef.current = nextSnapshot;
        setSessions((prev) => {
          const next = prev.map((rec) => (rec.sessionId === sessionId ? finalRecord : rec));
          sessionsRef.current = next;
          if (!isAcpTauriRuntime()) savePreviewSessions(next);
          return next;
        });
      }
      const curRuntime = runtimeRef.current[sessionId];
      if (curRuntime && envChanged) {
        const nextState = {
          ...curRuntime,
          status: finalRecord.status ?? curRuntime.status,
          lastError: finalRecord.lastError ?? null,
          hasUnreadReply: false,
        };
        runtimeRef.current = { ...runtimeRef.current, [sessionId]: nextState };
        acpRuntimeStore.set(sessionId, nextState);
      }
      return finalRecord;
    },
    [
      acpRuntimeStore,
      agentsRef,
      autoTitledIdsRef,
      defaultCwd,
      drawerSessionRef,
      findSessionRecord,
      manuallyRenamedIdsRef,
      recordRecentCwd,
      runtimeRef,
      setDrawerSession,
      setSessions,
      showToast,
    ],
  );

  const resetSession = useCallback(
    async (sessionId: string) => {
      clearPreviewTimers(sessionId);
      cancelledPreviewRef.current.add(sessionId);
      suppressAutoQueueRef.current.add(sessionId);

      if (isAcpTauriRuntime()) {
        try {
          await invoke<boolean>('acp_reset_session', { sessionId });
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), 'error');
          return;
        }
      }

      const freshRuntime = createInitialAcpRuntimeState('idle');
      runtimeRef.current = { ...runtimeRef.current, [sessionId]: freshRuntime };
      acpRuntimeStore.set(sessionId, freshRuntime);
      syncRecordState(sessionId, {
        status: 'idle',
        lastError: null,
        remoteSessionId: null,
        timeline: [],
      });
    },
    [
      acpRuntimeStore,
      cancelledPreviewRef,
      clearPreviewTimers,
      runtimeRef,
      showToast,
      suppressAutoQueueRef,
      syncRecordState,
    ],
  );

  const disconnectSession = useCallback(
    async (sessionId: string) => {
      clearPreviewTimers(sessionId);
      if (isAcpTauriRuntime()) {
        await invoke<boolean>('acp_disconnect_session', { sessionId }).catch(() => false);
      }
      syncRecordState(sessionId, { status: 'idle' });
    },
    [clearPreviewTimers, syncRecordState],
  );

  const deleteArchivedSession = useCallback(
    async (sessionId: string, cascadeArtifacts: CascadeArtifactsPolicy = 'keep') => {
      clearPreviewTimers(sessionId);
      const target = sessionsRef.current.find((s) => s.sessionId === sessionId);
      const linkedCount =
        cascadeArtifacts === 'keep'
          ? 0
          : getLinkedArtifactsForSession(bundlesRef.current, sessionId, {
              includeArchived: cascadeArtifacts === 'delete',
            }).length;

      if (isAcpTauriRuntime()) {
        try {
          await invoke<boolean>('acp_destroy_session', {
            sessionId,
            cascadeArtifacts,
          });
        } catch (err) {
          showToast(
            `${getDictionary().toasts.acpDeleteFailed}：${err instanceof Error ? err.message : String(err)}`,
            'error',
          );
          return;
        }
      }

      const nextAfterDelete = sessionsRef.current.filter((s) => s.sessionId !== sessionId);
      sessionsRef.current = nextAfterDelete;
      setSessions((prev) => {
        const next = prev.filter((s) => s.sessionId !== sessionId);
        sessionsRef.current = next;
        if (!isAcpTauriRuntime()) savePreviewSessions(next);
        return next;
      });
      const nextMapAfterDelete = { ...runtimeRef.current };
      delete nextMapAfterDelete[sessionId];
      runtimeRef.current = nextMapAfterDelete;
      acpRuntimeStore.delete(sessionId);
      setFocusSessionId((cur) => (cur === sessionId ? null : cur));
      if (target && cascadeArtifacts !== 'keep' && linkedCount > 0) {
        showToast(
          getDictionary().toasts.acpSessionDeletedWithArtifacts(
            target.title,
            cascadeArtifacts,
            linkedCount,
          ),
          'info',
        );
      }
    },
    [
      acpRuntimeStore,
      bundlesRef,
      clearPreviewTimers,
      runtimeRef,
      sessionsRef,
      setFocusSessionId,
      setSessions,
      showToast,
    ],
  );

  const archiveSessionCard = useCallback(
    async (sessionId: string, cascadeArtifacts: CascadeArtifactsPolicy = 'keep') => {
      clearPreviewTimers(sessionId);
      const target = sessionsRef.current.find((s) => s.sessionId === sessionId);
      const timeline = runtimeRef.current[sessionId]?.items ?? target?.timeline ?? [];
      const effectiveCascade: CascadeArtifactsPolicy =
        cascadeArtifacts === 'archive' ? 'archive' : 'keep';
      const linkedCount =
        effectiveCascade === 'archive'
          ? getLinkedArtifactsForSession(bundlesRef.current, sessionId, {
              includeArchived: false,
            }).length
          : 0;

      let archivedRecord: AcpSessionCardRecord | null = null;
      if (isAcpTauriRuntime()) {
        try {
          archivedRecord = await invoke<AcpSessionCardRecord | null>('acp_archive_session', {
            args: { sessionId, timeline, cascadeArtifacts: effectiveCascade },
          });
        } catch (err) {
          showToast(
            `${getDictionary().toasts.acpDeleteFailed}：${err instanceof Error ? err.message : String(err)}`,
            'error',
          );
          return;
        }
      }

      const archivedAt = archivedRecord?.archivedAt ?? Date.now();
      const mapArchived = (list: AcpSessionCardRecord[]) =>
        list.map((rec) => {
          if (rec.sessionId !== sessionId) return rec;
          return (
            archivedRecord ?? {
              ...rec,
              visible: false,
              archived: true,
              status: 'idle' as const,
              archivedAt,
              timeline,
              updatedAt: archivedAt,
            }
          );
        });
      sessionsRef.current = mapArchived(sessionsRef.current);
      setSessions((prev) => {
        const next = mapArchived(prev);
        sessionsRef.current = next;
        if (!isAcpTauriRuntime()) savePreviewSessions(next);
        return next;
      });
      const nextMapAfterArchive = { ...runtimeRef.current };
      delete nextMapAfterArchive[sessionId];
      runtimeRef.current = nextMapAfterArchive;
      acpRuntimeStore.delete(sessionId);
      setFocusSessionId((cur) => (cur === sessionId ? null : cur));
      if (target) {
        if (effectiveCascade === 'archive' && linkedCount > 0) {
          showToast(
            getDictionary().toasts.acpSessionArchivedWithArtifacts(target.title, linkedCount),
            'info',
          );
        } else {
          showToast(getDictionary().toasts.acpSessionArchived(target.title), 'info');
        }
      }
    },
    [
      acpRuntimeStore,
      bundlesRef,
      clearPreviewTimers,
      runtimeRef,
      sessionsRef,
      setFocusSessionId,
      setSessions,
      showToast,
    ],
  );

  const restoreSessionCard = useCallback(
    async (
      sessionId: string,
      availableCanvasIds?: readonly string[],
    ): Promise<AcpSessionCardRecord | null> => {
      const target = sessionsRef.current.find((s) => s.sessionId === sessionId);
      if (!target) return null;

      let restored: AcpSessionCardRecord | null = null;
      if (isAcpTauriRuntime()) {
        try {
          restored = await invoke<AcpSessionCardRecord | null>('acp_restore_session', {
            args: {
              sessionId,
              fallbackCanvasId: activeCanvasIdRef.current,
            },
          });
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), 'error');
          return null;
        }
      } else {
        restored = buildPreviewRestoredSession(
          target,
          sessionsRef.current,
          activeCanvasIdRef.current,
          availableCanvasIds,
        );
      }

      if (!restored) return null;
      const finalRestored = restored;
      const mergeRestored = (list: AcpSessionCardRecord[]) => {
        const exists = list.some((s) => s.sessionId === finalRestored.sessionId);
        return exists
          ? list.map((s) => (s.sessionId === finalRestored.sessionId ? finalRestored : s))
          : [...list, finalRestored];
      };
      sessionsRef.current = mergeRestored(sessionsRef.current);
      setSessions((prev) => {
        const next = mergeRestored(prev);
        sessionsRef.current = next;
        if (!isAcpTauriRuntime()) savePreviewSessions(next);
        return next;
      });
      const restoredRuntime = createInitialAcpRuntimeState(
        finalRestored.status,
        finalRestored.lastError ?? null,
        finalRestored.timeline ?? [],
      );
      runtimeRef.current = { ...runtimeRef.current, [finalRestored.sessionId]: restoredRuntime };
      acpRuntimeStore.set(finalRestored.sessionId, restoredRuntime);
      showToast(getDictionary().toasts.acpSessionRestored(finalRestored.title), 'success');
      return finalRestored;
    },
    [acpRuntimeStore, activeCanvasIdRef, runtimeRef, sessionsRef, setSessions, showToast],
  );

  const updateSessionLayoutsBatch = useCallback(
    (items: readonly CanvasLayoutItem[], persist = false) => {
      if (items.length === 0) return;
      const now = Date.now();
      const fallbackCanvasId = activeCanvasIdRef.current;
      const syncResult = applyAcpLayoutUpdates(sessionsRef.current, items, fallbackCanvasId, now);
      if (syncResult.changed) {
        sessionsRef.current = syncResult.nextSessions;
        if (!isAcpTauriRuntime()) {
          savePreviewSessions(syncResult.nextSessions);
        }
      }
      setSessions((prev) => {
        const res = applyAcpLayoutUpdates(prev, items, fallbackCanvasId, now);
        if (!res.changed) return prev;
        sessionsRef.current = res.nextSessions;
        if (!isAcpTauriRuntime()) {
          savePreviewSessions(res.nextSessions);
        }
        return res.nextSessions;
      });

      if (persist && isAcpTauriRuntime()) {
        for (const item of syncResult.matchedItems) {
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
    [activeCanvasIdRef, sessionsRef, setSessions],
  );

  const updateSessionLayout = useCallback(
    (layout: CanvasLayoutItem, persist = false) => {
      updateSessionLayoutsBatch([layout], persist);
    },
    [updateSessionLayoutsBatch],
  );

  const applyHubAcpLayoutPatch = useCallback(
    (items: readonly CanvasLayoutItem[], payloadCanvasId?: string): boolean => {
      if (items.length === 0) return true;
      const current = sessionsRef.current;
      const knownIds = new Set(current.map((s) => s.sessionId));
      for (const item of items) {
        if (!knownIds.has(item.widgetId)) {
          return false;
        }
      }
      const byId = new Map<string, CanvasLayoutItem>();
      for (const item of items) {
        byId.set(item.widgetId, {
          ...item,
          canvasId: item.canvasId?.trim() || payloadCanvasId || activeCanvasIdRef.current,
        });
      }
      const hasDiff = current.some((rec) => {
        const match = byId.get(rec.sessionId);
        if (!match) return false;
        const nextPinned = Boolean(match.pinned);
        return (
          rec.canvasId !== match.canvasId ||
          rec.x !== match.x ||
          rec.y !== match.y ||
          rec.w !== match.w ||
          rec.h !== match.h ||
          rec.visible !== match.visible ||
          rec.zIndex !== match.zIndex ||
          Boolean(rec.pinned) !== nextPinned
        );
      });
      if (!hasDiff) {
        return true;
      }
      setSessions((prev) => {
        let changed = false;
        const next = prev.map((rec) => {
          const match = byId.get(rec.sessionId);
          if (!match) return rec;
          const nextPinned = Boolean(match.pinned);
          if (
            rec.canvasId === match.canvasId &&
            rec.x === match.x &&
            rec.y === match.y &&
            rec.w === match.w &&
            rec.h === match.h &&
            rec.visible === match.visible &&
            rec.zIndex === match.zIndex &&
            Boolean(rec.pinned) === nextPinned
          ) {
            return rec;
          }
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
            pinned: nextPinned,
            updatedAt: Date.now(),
          };
        });
        if (changed) {
          sessionsRef.current = next;
          if (!isAcpTauriRuntime()) {
            savePreviewSessions(next);
          }
        }
        return changed ? next : prev;
      });
      return true;
    },
    [activeCanvasIdRef, sessionsRef, setSessions],
  );

  const removeSessionsForCanvas = useCallback(
    (canvasId: string) => {
      const removedIds = sessionsRef.current
        .filter((s) => s.canvasId === canvasId)
        .map((s) => s.sessionId);
      for (const sid of removedIds) {
        clearPreviewTimers(sid);
      }
      const remainingSnapshot = sessionsRef.current.filter((s) => s.canvasId !== canvasId);
      sessionsRef.current = remainingSnapshot;
      setSessions((prev) => {
        const next = prev.filter((s) => s.canvasId !== canvasId);
        sessionsRef.current = next;
        if (!isAcpTauriRuntime()) savePreviewSessions(next);
        return next;
      });
      const nextMapAfterCanvasDelete = { ...runtimeRef.current };
      for (const sid of removedIds) {
        delete nextMapAfterCanvasDelete[sid];
      }
      runtimeRef.current = nextMapAfterCanvasDelete;
      acpRuntimeStore.deleteMany(removedIds);
      setFocusSessionId((cur) => (cur && removedIds.includes(cur) ? null : cur));
    },
    [acpRuntimeStore, clearPreviewTimers, runtimeRef, sessionsRef, setFocusSessionId, setSessions],
  );

  return {
    creatingSession,
    createSessionCard,
    updateSessionConfig,
    resetSession,
    disconnectSession,
    pickDirectory,
    recordRecentCwd,
    removeRecentCwd,
    archiveSessionCard,
    restoreSessionCard,
    deleteArchivedSession,
    removeSessionCard: deleteArchivedSession,
    updateSessionLayout,
    updateSessionLayoutsBatch,
    applyHubAcpLayoutPatch,
    removeSessionsForCanvas,
  };
}
