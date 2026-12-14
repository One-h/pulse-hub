import { useCallback, useMemo } from 'react';
import {
  archiveArtifact,
  clearArchivedArtifacts,
  restoreArtifact,
} from '@platform/api/artifacts';
import { deleteWidget } from '@platform/api/widgets';
import { isArchivedArtifact } from '../../model/artifactDeliverables';
import type {
  CanvasInfo,
  CanvasLayoutItem,
  DesktopSettings,
  WidgetBundle,
} from '@contracts';
import { getDictionary, resolveWidgetName } from '@shared/i18n';
import type { WidgetRuntimeStore } from '@features/widgets';
import type { RequestConfirmFn } from '@shared/hooks/useConfirmDialog';
import type { ShowToastFn } from '@shared/hooks/useToast';

export interface RestoredArtifactResult {
  bundle: WidgetBundle;
  canvasId: string;
  layout: CanvasLayoutItem | null;
}

export interface UseArtifactArchiveParams {
  bundles: WidgetBundle[];
  bundlesRef: React.MutableRefObject<WidgetBundle[]>;
  canvasesRef: React.MutableRefObject<CanvasInfo[]>;
  desktopSettingsRef: React.MutableRefObject<DesktopSettings>;
  previewLayoutsByCanvasRef: React.MutableRefObject<Record<string, CanvasLayoutItem[]>>;
  applyBundles: (
    nextOrUpdater: WidgetBundle[] | ((prev: WidgetBundle[]) => WidgetBundle[]),
  ) => WidgetBundle[];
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

export function useArtifactArchive({
  bundles,
  bundlesRef,
  desktopSettingsRef,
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

      try {
        await archiveArtifact(widgetId);
        await loadWidgets();
        showToast(getDictionary().toasts.artifactArchived(name), 'info');
        return true;
      } catch (err) {
        showToast(getDictionary().toasts.artifactArchiveFailed, 'error', { details: err });
        return false;
      }
    },
    [bundlesRef, loadWidgets, showToast],
  );

  const handleRestoreArtifact = useCallback(
    async (widgetId: string): Promise<RestoredArtifactResult | null> => {
      const target = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      if (!target || !target.package.manifest.artifact) return null;
      const name = resolveWidgetName(target.package.manifest);
      const activeCanvasId = desktopSettingsRef.current.activeCanvasId || 'default';

      try {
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
      } catch (err) {
        showToast(getDictionary().toasts.artifactRestoreFailed, 'error', { details: err });
        return null;
      }
    },
    [bundlesRef, desktopSettingsRef, loadWidgets, onSwitchCanvas, showToast],
  );

  const handleDeleteArchivedArtifact = useCallback(
    async (widgetId: string): Promise<boolean> => {
      const target = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      const name = target ? resolveWidgetName(target.package.manifest) : widgetId;
      cancelPendingWidgetState?.(widgetId);

      try {
        await deleteWidget({ widgetId, confirmed: true });
        await loadWidgets();
        showToast(getDictionary().toasts.deletedWidget(name), 'info');
        return true;
      } catch (err) {
        showToast(getDictionary().toasts.deleteFailed, 'error', { details: err });
        return false;
      }
    },
    [bundlesRef, cancelPendingWidgetState, loadWidgets, showToast],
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
          const cleared = await clearArchivedArtifacts(true);
          deletedCount = Array.isArray(cleared)
            ? cleared.length
            : (cleared.widgetIds?.length ?? cleared.count ?? 0);
          await loadWidgets();
          showToast(getDictionary().toasts.archivedArtifactsCleared(deletedCount), 'info');
        } catch (err) {
          showToast(getDictionary().toasts.archivedArtifactsClearFailed, 'error', { details: err });
        }
      },
    });
    return confirmed ? deletedCount : 0;
  }, [
    bundlesRef,
    cancelPendingWidgetState,
    loadWidgets,
    requestConfirm,
    showToast,
  ]);

  const applyPreviewSessionArtifactCascade = useCallback(
    () => ({ count: 0, widgetIds: [] as string[] }),
    [],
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
