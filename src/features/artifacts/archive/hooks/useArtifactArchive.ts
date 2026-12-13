import { useCallback, useMemo } from 'react';
import {
  archiveArtifact,
  clearArchivedArtifacts,
  restoreArtifact,
} from '@platform/api/artifacts';
import { deleteWidget } from '@platform/api/widgets';
import {
  removePreviewCustomPackage,
  upsertPreviewCustomPackage,
} from '@platform/preview/browserPreview';
import { isTauriRuntime } from '@platform/runtime';
import {
  applyPreviewArtifactArchive,
  applyPreviewArtifactRestore,
  getLinkedArtifactsForSession,
  isArchivedArtifact,
} from '../../model/artifactDeliverables';
import {
  isLayoutVisibleOnCanvas,
  removeWidgetFromAllCanvases,
  upsertCanvasLayoutMap,
} from '../../../../canvas-runtime/canvasSync'; // TODO(#378)
import { getVisibleBarActions } from '../../../../canvas-runtime/cardGeometry'; // TODO(#378)
import type {
  CanvasInfo,
  CanvasLayoutItem,
  CascadeArtifactsPolicy,
  DesktopSettings,
} from '@contracts';
import type { WidgetBundleDto } from '../../../../canvas-runtime/canvasSync'; // TODO(#378)
import { getDictionary, resolveWidgetName } from '@shared/i18n';
import type { WidgetRuntimeStore } from '../../../../state/widgetRuntimeStore'; // TODO(#378)
import { computeNextWidgetLayout } from '../../../../widgets/builtinCatalog'; // TODO(#378)
import type { RequestConfirmFn } from '@shared/hooks/useConfirmDialog';
import type { ShowToastFn } from '@shared/hooks/useToast';

export interface RestoredArtifactResult {
  bundle: WidgetBundleDto;
  canvasId: string;
  layout: CanvasLayoutItem | null;
}

export interface UseArtifactArchiveParams {
  bundles: WidgetBundleDto[];
  bundlesRef: React.MutableRefObject<WidgetBundleDto[]>;
  canvasesRef: React.MutableRefObject<CanvasInfo[]>;
  desktopSettingsRef: React.MutableRefObject<DesktopSettings>;
  previewLayoutsByCanvasRef: React.MutableRefObject<Record<string, CanvasLayoutItem[]>>;
  applyBundles: (
    nextOrUpdater: WidgetBundleDto[] | ((prev: WidgetBundleDto[]) => WidgetBundleDto[]),
  ) => WidgetBundleDto[];
  applyLayoutsByCanvas: (
    nextOrUpdater:
      | Record<string, CanvasLayoutItem[]>
      | ((prev: Record<string, CanvasLayoutItem[]>) => Record<string, CanvasLayoutItem[]>),
  ) => Record<string, CanvasLayoutItem[]>;
  widgetRuntimeStore: WidgetRuntimeStore;
  cancelPendingWidgetState?: (widgetId: string) => boolean;
  loadWidgets: (canvasId?: string) => Promise<void>;
  onSwitchCanvas: (canvasId: string, options?: { silent?: boolean }) => Promise<void>;
  requestConfirm: RequestConfirmFn;
  showToast: ShowToastFn;
}

function hideWidgetInLayoutsMap(
  prev: Record<string, CanvasLayoutItem[]>,
  widgetId: string,
): Record<string, CanvasLayoutItem[]> {
  const next: Record<string, CanvasLayoutItem[]> = {};
  for (const [cid, list] of Object.entries(prev)) {
    next[cid] = list.map((item) =>
      item.widgetId === widgetId ? { ...item, visible: false } : item,
    );
  }
  return next;
}

export function useArtifactArchive({
  bundles,
  bundlesRef,
  canvasesRef,
  desktopSettingsRef,
  previewLayoutsByCanvasRef,
  applyBundles,
  applyLayoutsByCanvas,
  widgetRuntimeStore,
  cancelPendingWidgetState,
  loadWidgets,
  onSwitchCanvas,
  requestConfirm,
  showToast,
}: UseArtifactArchiveParams) {
  const archivedArtifacts = useMemo(
    () =>
      bundles
        .filter((b) => isArchivedArtifact(b))
        .sort(
          (a, b) =>
            (b.package.manifest.artifact?.archivedAt ?? 0) -
            (a.package.manifest.artifact?.archivedAt ?? 0),
        ),
    [bundles],
  );

  const handleArchiveArtifact = useCallback(
    async (widgetId: string): Promise<boolean> => {
      const target = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      if (!target || !target.package.manifest.artifact) return false;
      const name = resolveWidgetName(target.package.manifest);
      const activeCanvasId = desktopSettingsRef.current.activeCanvasId;

      try {
        if (isTauriRuntime()) {
          await archiveArtifact(widgetId);
          await loadWidgets();
        } else {
          const sourceCanvasId =
            target.layout?.canvasId?.trim() ||
            target.package.manifest.artifact.archivedFromCanvasId?.trim() ||
            activeCanvasId ||
            'default';
          const updatedPkg = applyPreviewArtifactArchive(target.package, sourceCanvasId);
          upsertPreviewCustomPackage(updatedPkg);
          applyLayoutsByCanvas((prev) => hideWidgetInLayoutsMap(prev, widgetId));
          applyBundles((prev) =>
            prev.map((item) =>
              item.package.manifest.id === widgetId
                ? {
                    ...item,
                    package: updatedPkg,
                    layout: item.layout ? { ...item.layout, visible: false } : null,
                  }
                : item,
            ),
          );
        }
        showToast(getDictionary().toasts.artifactArchived(name), 'info');
        return true;
      } catch (err) {
        showToast(getDictionary().toasts.artifactArchiveFailed, 'error', { details: err });
        return false;
      }
    },
    [
      applyBundles,
      applyLayoutsByCanvas,
      bundlesRef,
      desktopSettingsRef,
      loadWidgets,
      showToast,
    ],
  );

  const handleRestoreArtifact = useCallback(
    async (widgetId: string): Promise<RestoredArtifactResult | null> => {
      const target = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      if (!target || !target.package.manifest.artifact) return null;
      const name = resolveWidgetName(target.package.manifest);
      const activeCanvasId = desktopSettingsRef.current.activeCanvasId || 'default';

      try {
        if (isTauriRuntime()) {
          const restored = await restoreArtifact({
            widgetId,
            fallbackCanvasId: activeCanvasId,
          });
          const targetCanvasId = restored.layout?.canvasId?.trim() || activeCanvasId;
          if (targetCanvasId !== activeCanvasId) {
            await onSwitchCanvas(targetCanvasId, { silent: true });
          }
          await loadWidgets(targetCanvasId);
          showToast(getDictionary().toasts.artifactRestored(name), 'success');
          return {
            bundle: restored,
            canvasId: targetCanvasId,
            layout: restored.layout ?? null,
          };
        }

        const availableCanvasIds = new Set(canvasesRef.current.map((c) => c.id));
        const preferredCanvasId = target.package.manifest.artifact.archivedFromCanvasId?.trim();
        const targetCanvasId =
          preferredCanvasId && availableCanvasIds.has(preferredCanvasId)
            ? preferredCanvasId
            : activeCanvasId;

        const restoredPkg = applyPreviewArtifactRestore(target.package);
        upsertPreviewCustomPackage(restoredPkg);

        const targetCanvasLayouts = previewLayoutsByCanvasRef.current[targetCanvasId] ?? [];
        const visibleOnTarget: WidgetBundleDto[] = bundlesRef.current
          .filter((b) => b.package.manifest.id !== widgetId)
          .map((b) => {
            if (targetCanvasId === activeCanvasId) {
              return b;
            }
            const matchedLayout =
              targetCanvasLayouts.find((l) => l.widgetId === b.package.manifest.id) ?? null;
            return { ...b, layout: matchedLayout };
          })
          .filter((b) => isLayoutVisibleOnCanvas(b.layout, targetCanvasId));

        const restoredLayout = computeNextWidgetLayout(
          visibleOnTarget,
          widgetId,
          restoredPkg.manifest.defaultSize,
          targetCanvasId,
          getVisibleBarActions(restoredPkg.manifest).length > 0,
          false,
        );

        applyLayoutsByCanvas((prev) => upsertCanvasLayoutMap(prev, restoredLayout));
        const restoredBundle: WidgetBundleDto = {
          ...target,
          package: restoredPkg,
          layout: targetCanvasId === activeCanvasId ? restoredLayout : null,
        };
        applyBundles((prev) =>
          prev.map((item) => (item.package.manifest.id === widgetId ? restoredBundle : item)),
        );

        if (targetCanvasId !== activeCanvasId) {
          await onSwitchCanvas(targetCanvasId, { silent: true });
        }
        showToast(getDictionary().toasts.artifactRestored(name), 'success');
        return {
          bundle: { ...restoredBundle, layout: restoredLayout },
          canvasId: targetCanvasId,
          layout: restoredLayout,
        };
      } catch (err) {
        showToast(getDictionary().toasts.artifactRestoreFailed, 'error', { details: err });
        return null;
      }
    },
    [
      applyBundles,
      applyLayoutsByCanvas,
      bundlesRef,
      canvasesRef,
      desktopSettingsRef,
      loadWidgets,
      onSwitchCanvas,
      previewLayoutsByCanvasRef,
      showToast,
    ],
  );

  const handleDeleteArchivedArtifact = useCallback(
    async (widgetId: string): Promise<boolean> => {
      const target = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      const name = target ? resolveWidgetName(target.package.manifest) : widgetId;
      cancelPendingWidgetState?.(widgetId);

      try {
        if (isTauriRuntime()) {
          await deleteWidget({ widgetId, confirmed: true });
          await loadWidgets();
        } else {
          removePreviewCustomPackage(widgetId);
          applyLayoutsByCanvas((prev) => removeWidgetFromAllCanvases(prev, widgetId));
          applyBundles((prev) => prev.filter((item) => item.package.manifest.id !== widgetId));
          widgetRuntimeStore.deleteState(widgetId);
        }
        showToast(getDictionary().toasts.deletedWidget(name), 'info');
        return true;
      } catch (err) {
        showToast(getDictionary().toasts.deleteFailed, 'error', { details: err });
        return false;
      }
    },
    [
      applyBundles,
      applyLayoutsByCanvas,
      bundlesRef,
      cancelPendingWidgetState,
      loadWidgets,
      showToast,
      widgetRuntimeStore,
    ],
  );

  const handleClearArchivedArtifacts = useCallback(async (): Promise<number> => {
    const currentArchived = bundlesRef.current.filter((b) => isArchivedArtifact(b));
    if (currentArchived.length === 0) return 0;
    const copy = getDictionary().artifactCard.archivedDrawer;
    let deletedCount = 0;
    const confirmed = await requestConfirm({
      title: copy.clearAllConfirmTitle,
      message: copy.clearAllConfirmMsg(currentArchived.length),
      detail: copy.clearAllConfirmDetail,
      confirmLabel: copy.clearAllConfirmBtn,
      tone: 'danger',
      onConfirm: async () => {
        try {
          if (isTauriRuntime()) {
            const cleared = await clearArchivedArtifacts(true);
            deletedCount = Array.isArray(cleared)
              ? cleared.length
              : (cleared.widgetIds?.length ?? cleared.count ?? 0);
            await loadWidgets();
          } else {
            const idSet = new Set(currentArchived.map((b) => b.package.manifest.id));
            deletedCount = idSet.size;
            for (const id of idSet) {
              cancelPendingWidgetState?.(id);
              removePreviewCustomPackage(id);
              widgetRuntimeStore.deleteState(id);
            }
            applyLayoutsByCanvas((prev) => {
              let next = prev;
              for (const id of idSet) {
                next = removeWidgetFromAllCanvases(next, id);
              }
              return next;
            });
            applyBundles((prev) => prev.filter((item) => !idSet.has(item.package.manifest.id)));
          }
          showToast(getDictionary().toasts.archivedArtifactsCleared(deletedCount), 'info');
        } catch (err) {
          showToast(getDictionary().toasts.archivedArtifactsClearFailed, 'error', { details: err });
        }
      },
    });
    return confirmed ? deletedCount : 0;
  }, [
    applyBundles,
    applyLayoutsByCanvas,
    bundlesRef,
    cancelPendingWidgetState,
    loadWidgets,
    requestConfirm,
    showToast,
    widgetRuntimeStore,
  ]);

  const applyPreviewSessionArtifactCascade = useCallback(
    (
      sessionId: string,
      policy: CascadeArtifactsPolicy,
    ): { count: number; widgetIds: string[] } => {
      if (policy === 'keep') {
        return { count: 0, widgetIds: [] };
      }
      const includeArchived = policy === 'delete';
      const targets = getLinkedArtifactsForSession(bundlesRef.current, sessionId, {
        includeArchived,
      });
      if (targets.length === 0) {
        return { count: 0, widgetIds: [] };
      }
      const widgetIds = targets.map((b) => b.package.manifest.id);
      const idSet = new Set(widgetIds);
      const activeCanvasId = desktopSettingsRef.current.activeCanvasId || 'default';
      const now = Date.now();

      if (policy === 'archive') {
        const updatedPackages = new Map<string, ReturnType<typeof applyPreviewArtifactArchive>>();
        for (const target of targets) {
          const id = target.package.manifest.id;
          const sourceCanvasId =
            target.layout?.canvasId?.trim() ||
            target.package.manifest.artifact?.archivedFromCanvasId?.trim() ||
            activeCanvasId;
          const nextPkg = applyPreviewArtifactArchive(target.package, sourceCanvasId, now);
          upsertPreviewCustomPackage(nextPkg);
          updatedPackages.set(id, nextPkg);
        }
        applyLayoutsByCanvas((prev) => {
          let next = prev;
          for (const id of idSet) {
            next = hideWidgetInLayoutsMap(next, id);
          }
          return next;
        });
        applyBundles((prev) =>
          prev.map((item) => {
            const nextPkg = updatedPackages.get(item.package.manifest.id);
            if (!nextPkg) return item;
            return {
              ...item,
              package: nextPkg,
              layout: item.layout ? { ...item.layout, visible: false } : null,
            };
          }),
        );
        return { count: widgetIds.length, widgetIds };
      }

      // policy === 'delete'
      for (const id of idSet) {
        cancelPendingWidgetState?.(id);
        removePreviewCustomPackage(id);
        widgetRuntimeStore.deleteState(id);
      }
      applyLayoutsByCanvas((prev) => {
        let next = prev;
        for (const id of idSet) {
          next = removeWidgetFromAllCanvases(next, id);
        }
        return next;
      });
      applyBundles((prev) => prev.filter((item) => !idSet.has(item.package.manifest.id)));
      return { count: widgetIds.length, widgetIds };
    },
    [
      applyBundles,
      applyLayoutsByCanvas,
      bundlesRef,
      cancelPendingWidgetState,
      desktopSettingsRef,
      widgetRuntimeStore,
    ],
  );

  return {
    archivedArtifacts,
    handleArchiveArtifact,
    handleRestoreArtifact,
    handleDeleteArchivedArtifact,
    handleClearArchivedArtifacts,
    applyPreviewSessionArtifactCascade,
  };
}
