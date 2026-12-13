import { useCallback, useRef, useState } from 'react';
import {
  createCanvas,
  deleteCanvas,
  listCanvases,
  renameCanvas,
  switchCanvas,
} from '@platform/api/canvas';
import {
  cleanupDeletedCanvasSettings,
  persistPreviewCanvases,
} from '@platform/preview/canvasPreviewStorage';
import { isTauriRuntime } from '@platform/runtime';
import {
  type CanvasSyncCoordinator,
  createUniquePreviewCanvasId,
} from '../engine/canvasSync';
import type { CanvasInfo, CanvasLayoutItem, DesktopSettings } from '@contracts';
import { getDictionary, resolveCanvasDisplayName } from '@shared/i18n';
import type { CanvasCrudCoordinatorPort } from '../model/canvasCoordinatorPort';
import type { DesktopStateDto } from '@features/settings';
import type { RequestConfirmFn } from '@shared/hooks/useConfirmDialog';
import type { ShowToastFn } from '@shared/hooks/useToast';

export interface UseCanvasCrudParams {
  initialCanvases: CanvasInfo[];
  desktopSettingsRef: React.MutableRefObject<DesktopSettings>;
  canvasSyncRef: React.MutableRefObject<CanvasSyncCoordinator | null>;
  applyDesktopSettings: (
    nextOrUpdater: DesktopSettings | ((prev: DesktopSettings) => DesktopSettings),
  ) => DesktopSettings;
  commitDesktopSettingsState: (next: DesktopSettings, prevCanvasId: string) => void;
  refreshDesktopState: () => Promise<DesktopStateDto | undefined>;
  applyLayoutsByCanvas: (
    nextOrUpdater:
      | Record<string, CanvasLayoutItem[]>
      | ((prev: Record<string, CanvasLayoutItem[]>) => Record<string, CanvasLayoutItem[]>),
  ) => Record<string, CanvasLayoutItem[]>;
  removeCanvasViewport: (canvasId: string, persistPreview?: boolean) => void;
  loadWidgets: (canvasId?: string) => Promise<void>;
  coordinator: CanvasCrudCoordinatorPort;
  requestConfirm: RequestConfirmFn;
  showToast: ShowToastFn;
}

export function useCanvasCrud({
  initialCanvases,
  desktopSettingsRef,
  canvasSyncRef,
  applyDesktopSettings,
  commitDesktopSettingsState,
  refreshDesktopState,
  applyLayoutsByCanvas,
  removeCanvasViewport,
  loadWidgets,
  coordinator,
  requestConfirm,
  showToast,
}: UseCanvasCrudParams) {
  const [canvases, setCanvases] = useState<CanvasInfo[]>(initialCanvases);
  const canvasesRef = useRef<CanvasInfo[]>(canvases);

  const applyCanvases = useCallback(
    (nextOrUpdater: CanvasInfo[] | ((prev: CanvasInfo[]) => CanvasInfo[])) => {
      const next =
        typeof nextOrUpdater === 'function' ? nextOrUpdater(canvasesRef.current) : nextOrUpdater;
      canvasesRef.current = next;
      setCanvases(next);
      if (!isTauriRuntime()) {
        persistPreviewCanvases(next);
      }
      return next;
    },
    [],
  );

  const loadCanvases = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const sync = canvasSyncRef.current;
    const reqSeq = sync?.beginLoadCanvases() ?? 0;
    try {
      const list = await listCanvases();
      if (sync && !sync.shouldApplyCanvasesResult(reqSeq)) {
        return;
      }
      applyCanvases(list);
      const fallback = sync?.resolveMissingCanvasFallback(reqSeq, list) ?? null;
      if (fallback) {
        applyDesktopSettings((prev) => ({ ...prev, activeCanvasId: fallback }));
      }
    } catch (err) {
      showToast(getDictionary().toasts.loadCanvasFailed, 'error', { details: err });
    }
  }, [applyCanvases, applyDesktopSettings, canvasSyncRef, showToast]);

  const handleSwitchCanvas = useCallback(
    async (canvasId: string, options?: { silent?: boolean }) => {
      if (!isTauriRuntime()) {
        applyDesktopSettings((prev) => ({ ...prev, activeCanvasId: canvasId }));
        const target = canvasesRef.current.find((c) => c.id === canvasId);
        const targetName = target ? resolveCanvasDisplayName(target) : canvasId;
        if (!options?.silent) {
          showToast(getDictionary().toasts.switchedCanvas(targetName));
        }
        coordinator.emit('canvasHydrated', { canvasId, reason: 'switch' });
        return;
      }

      const sync = canvasSyncRef.current;
      const prevSettings = desktopSettingsRef.current;
      const prevActiveCanvasId = prevSettings.activeCanvasId ?? 'default';
      const switchSeq = sync?.beginSwitchCanvas(canvasId) ?? 0;
      const optimistic: DesktopSettings = { ...prevSettings, activeCanvasId: canvasId };
      commitDesktopSettingsState(optimistic, prevActiveCanvasId);

      try {
        const saved = sync
          ? await sync.enqueueSwitch(switchSeq, () => switchCanvas(canvasId))
          : await switchCanvas(canvasId);

        const savedCanvasId = saved?.activeCanvasId ?? 'default';
        if (!saved || (sync && !sync.commitSwitchCanvas(switchSeq, savedCanvasId))) {
          return;
        }
        commitDesktopSettingsState(saved, desktopSettingsRef.current.activeCanvasId ?? 'default');
        await Promise.all([
          loadWidgets(savedCanvasId),
          coordinator.loadAcpSessions(savedCanvasId),
        ]);
        if ((desktopSettingsRef.current.activeCanvasId ?? 'default') === savedCanvasId) {
          coordinator.emit('canvasHydrated', {
            canvasId: savedCanvasId,
            reason: 'switch',
          });
        }
        const target = canvasesRef.current.find((c) => c.id === savedCanvasId);
        const targetName = target ? resolveCanvasDisplayName(target) : savedCanvasId;
        if (!options?.silent) {
          showToast(getDictionary().toasts.switchedCanvas(targetName));
        }
      } catch (err) {
        if (!sync || sync.rollbackSwitchCanvas(switchSeq, prevActiveCanvasId)) {
          commitDesktopSettingsState(prevSettings, desktopSettingsRef.current.activeCanvasId ?? 'default');
          void loadWidgets(prevActiveCanvasId);
          showToast(getDictionary().toasts.switchCanvasFailed, 'error', { details: err });
        }
      }
    },
    [
      applyDesktopSettings,
      canvasSyncRef,
      commitDesktopSettingsState,
      coordinator,
      desktopSettingsRef,
      loadWidgets,
      showToast,
    ],
  );

  const handleCreateCanvas = useCallback(
    async (name: string) => {
      const clean = name.trim();
      if (!clean) return;
      if (!isTauriRuntime()) {
        const id = createUniquePreviewCanvasId(canvasesRef.current);
        const nextOrder =
          canvasesRef.current.reduce((max, c) => Math.max(max, c.sortOrder), 0) + 1;
        const created: CanvasInfo = { id, name: clean, sortOrder: nextOrder };
        applyCanvases((prev) => [...prev, created]);
        applyLayoutsByCanvas((prev) => ({ ...prev, [id]: [] }));
        applyDesktopSettings((prev) => ({ ...prev, activeCanvasId: id }));
        showToast(getDictionary().toasts.createdCanvas(clean), 'success');
        return;
      }

      const sync = canvasSyncRef.current;
      const createGuard = sync?.beginCreateCanvas();
      try {
        const created = await createCanvas({ name: clean });
        applyCanvases((prev) =>
          prev.some((c) => c.id === created.id) ? prev : [...prev, created],
        );
        void loadCanvases();
        if (
          !sync ||
          !createGuard ||
          sync.shouldSwitchToCreatedCanvas(createGuard.createSeq, createGuard.switchSeqAtStart)
        ) {
          await handleSwitchCanvas(created.id);
        }
      } catch (err) {
        showToast(getDictionary().toasts.createCanvasFailed, 'error', { details: err });
      }
    },
    [
      applyCanvases,
      applyDesktopSettings,
      applyLayoutsByCanvas,
      canvasSyncRef,
      handleSwitchCanvas,
      loadCanvases,
      showToast,
    ],
  );

  const handleRenameCanvas = useCallback(
    async (canvasId: string, name: string) => {
      const clean = name.trim();
      if (!clean) return;
      if (!isTauriRuntime()) {
        applyCanvases((prev) => prev.map((c) => (c.id === canvasId ? { ...c, name: clean } : c)));
        showToast(getDictionary().toasts.renamedCanvas(clean), 'success');
        return;
      }
      try {
        await renameCanvas({ id: canvasId, name: clean });
        await loadCanvases();
        showToast(getDictionary().toasts.renamedCanvas(clean), 'success');
      } catch (err) {
        showToast(getDictionary().toasts.renameCanvasFailed, 'error', { details: err });
      }
    },
    [applyCanvases, loadCanvases, showToast],
  );

  const handleDeleteCanvas = useCallback(
    async (canvasId: string) => {
      if (canvasId === 'default') return;
      const target = canvasesRef.current.find((c) => c.id === canvasId);
      const targetName = target ? resolveCanvasDisplayName(target) : canvasId;
      const cm = getDictionary().confirmModal;

      await requestConfirm({
        title: cm.deleteCanvasTitle,
        message: cm.deleteCanvasMessage(targetName),
        detail: cm.deleteCanvasDetail,
        confirmLabel: cm.deleteCanvasConfirmBtn,
        busyLabel: cm.deleting,
        tone: 'danger',
        onConfirm: async () => {
          if (!isTauriRuntime()) {
            applyCanvases((prev) => prev.filter((c) => c.id !== canvasId));
            applyLayoutsByCanvas((prev) => {
              const next = { ...prev };
              delete next[canvasId];
              return next;
            });
            removeCanvasViewport(canvasId, true);
            coordinator.emit('canvasDeleted', { canvasId });
            applyDesktopSettings((prev) => cleanupDeletedCanvasSettings(prev, canvasId));
            showToast(getDictionary().toasts.deletedCanvas(targetName), 'success');
            return;
          }

          try {
            const deleted = await deleteCanvas(canvasId);
            if (deleted) {
              removeCanvasViewport(canvasId, false);
              coordinator.emit('canvasDeleted', { canvasId });
              if (desktopSettingsRef.current.activeCanvasId === canvasId) {
                applyDesktopSettings((prev) => ({ ...prev, activeCanvasId: 'default' }));
              }
            }
            await loadCanvases();
            const dto = await refreshDesktopState();
            const nextCanvasId =
              dto?.settings.activeCanvasId ?? canvasSyncRef.current?.getActiveCanvasId() ?? 'default';
            await Promise.all([loadWidgets(nextCanvasId), coordinator.loadAcpSessions(nextCanvasId)]);
            if (desktopSettingsRef.current.activeCanvasId === nextCanvasId) {
              coordinator.emit('canvasHydrated', { canvasId: nextCanvasId, reason: 'switch' });
            }
            if (deleted) {
              showToast(getDictionary().toasts.deletedCanvas(targetName), 'success');
            }
          } catch (err) {
            showToast(getDictionary().toasts.deleteCanvasFailed, 'error', { details: err });
          }
        },
      });
    },
    [
      applyCanvases,
      applyDesktopSettings,
      applyLayoutsByCanvas,
      canvasSyncRef,
      coordinator,
      desktopSettingsRef,
      loadCanvases,
      loadWidgets,
      refreshDesktopState,
      removeCanvasViewport,
      requestConfirm,
      showToast,
    ],
  );

  return {
    canvases,
    canvasesRef,
    loadCanvases,
    handleSwitchCanvas,
    handleCreateCanvas,
    handleRenameCanvas,
    handleDeleteCanvas,
  };
}
