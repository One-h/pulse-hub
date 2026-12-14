import { useCallback, useState } from 'react';
import { isPreviewUnsupportedError } from '@platform/api';
import {
  autoLayoutCanvas,
  removeWidgetFromCanvas,
  saveLayout,
} from '@platform/api/canvas';
import {
  deleteWidget,
  exportWidgetPackage,
  installWidgetPackage,
} from '@platform/api/widgets';
import { type AutoLayoutStrategy } from '../engine/AutoLayout';
import {
  type CanvasSyncCoordinator,
  isLayoutVisibleOnCanvas,
} from '../engine/canvasSync';
import { getVisibleBarActions } from '../engine/cardGeometry';
import {
  computeNextWidgetLayout,
  type WidgetRuntimeStore,
} from '@features/widgets';
import type {
  CanvasLayoutItem,
  DesktopSettings,
  RenderedBox,
  WidgetBundle,
  WidgetPackage,
} from '@contracts';
import { getDictionary, resolveWidgetName } from '@shared/i18n';
import type { WidgetLayoutsCoordinatorPort } from '../model/canvasCoordinatorPort';
import type { RequestConfirmFn } from '@shared/hooks/useConfirmDialog';
import type { ShowToastFn } from '@shared/hooks/useToast';

export interface UseWidgetLayoutsParams {
  desktopSettingsRef: React.MutableRefObject<DesktopSettings>;
  canvasSyncRef: React.MutableRefObject<CanvasSyncCoordinator | null>;
  bundlesRef: React.MutableRefObject<WidgetBundle[]>;
  configsRef: React.MutableRefObject<Record<string, Record<string, unknown>>>;
  secretKeySetRef: React.MutableRefObject<Set<string>>;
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
  getViewportWorldRect?: () => RenderedBox | null;
  coordinator: WidgetLayoutsCoordinatorPort;
  requestConfirm: RequestConfirmFn;
  showToast: ShowToastFn;
}

function areLayoutItemsEqual(
  a: CanvasLayoutItem | null | undefined,
  b: CanvasLayoutItem,
): boolean {
  if (!a) return false;
  return (
    a.canvasId === b.canvasId &&
    a.widgetId === b.widgetId &&
    a.x === b.x &&
    a.y === b.y &&
    a.w === b.w &&
    a.h === b.h &&
    a.visible === b.visible &&
    a.zIndex === b.zIndex &&
    Boolean(a.pinned) === Boolean(b.pinned)
  );
}

export function useWidgetLayouts({
  desktopSettingsRef,
  canvasSyncRef,
  bundlesRef,
  applyBundles,
  cancelPendingWidgetState,
  loadWidgets,
  getViewportWorldRect,
  coordinator,
  requestConfirm,
  showToast,
}: UseWidgetLayoutsParams) {
  const [galleryBusyId, setGalleryBusyId] = useState<string | null>(null);

  const handleAddWidgetToCanvas = useCallback(
    async (widgetId: string): Promise<CanvasLayoutItem | null> => {
      const cid = desktopSettingsRef.current.activeCanvasId ?? 'default';
      const bundle = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      if (!bundle) return null;
      const placedOnCanvas = bundlesRef.current.filter((b) =>
        isLayoutVisibleOnCanvas(b.layout, cid),
      );
      const item = computeNextWidgetLayout(
        placedOnCanvas,
        widgetId,
        bundle.package.manifest.defaultSize,
        cid,
        getVisibleBarActions(bundle.package.manifest).length > 0,
        Boolean(bundle.layout?.pinned ?? bundle.package.manifest.defaultPinned),
        undefined,
        getViewportWorldRect?.() ?? null,
        coordinator.getAcpSessions(),
      );
      applyBundles((prev) =>
        prev.map((b) => (b.package.manifest.id === widgetId ? { ...b, layout: item } : b)),
      );
      try {
        await saveLayout(item);
        return item;
      } catch (err) {
        showToast(getDictionary().toasts.addCardFailed, 'error', { details: err });
        return null;
      }
    },
    [
      applyBundles,
      bundlesRef,
      coordinator,
      desktopSettingsRef,
      getViewportWorldRect,
      showToast,
    ],
  );

  const handleRemoveFromCanvas = useCallback(
    async (widgetId: string) => {
      const cid = desktopSettingsRef.current.activeCanvasId ?? 'default';
      applyBundles((prev) =>
        prev.map((b) => (b.package.manifest.id === widgetId ? { ...b, layout: null } : b)),
      );
      try {
        await removeWidgetFromCanvas({ canvasId: cid, widgetId });
        showToast(getDictionary().toasts.removedCardFromCanvas);
      } catch (err) {
        showToast(getDictionary().toasts.removeCardFailed, 'error', { details: err });
      }
    },
    [applyBundles, desktopSettingsRef, showToast],
  );

  const handleBatchLayoutChange = useCallback(
    (items: CanvasLayoutItem[], options?: { persist?: boolean }) => {
      if (items.length === 0) return;
      const currentCanvasId = desktopSettingsRef.current.activeCanvasId;
      const normalizedItems = items.map((item) => ({
        ...item,
        canvasId: item.canvasId || currentCanvasId,
      }));
      const activeItemsByWidget = new Map(
        normalizedItems
          .filter((item) => item.canvasId === currentCanvasId)
          .map((item) => [item.widgetId, item]),
      );
      if (activeItemsByWidget.size > 0) {
        applyBundles((prev) =>
          prev.map((b) => {
            const nextLayout = activeItemsByWidget.get(b.package.manifest.id);
            return nextLayout ? { ...b, layout: nextLayout } : b;
          }),
        );
      }
      if (options?.persist === false) return;
      void Promise.all(
        normalizedItems.map((item) => saveLayout(item).catch(() => {})),
      );
    },
    [applyBundles, desktopSettingsRef],
  );

  const handleLayoutChange = useCallback(
    (item: CanvasLayoutItem, options?: { persist?: boolean }) => {
      handleBatchLayoutChange([item], options);
    },
    [handleBatchLayoutChange],
  );

  const applyHubLayoutPatch = useCallback(
    (items: readonly CanvasLayoutItem[], payloadCanvasId?: string): boolean => {
      if (items.length === 0) return true;
      const currentBundles = bundlesRef.current;
      const knownIds = new Set(currentBundles.map((b) => b.package.manifest.id));
      for (const item of items) {
        if (!knownIds.has(item.widgetId)) {
          return false;
        }
      }
      const activeCanvasId = desktopSettingsRef.current.activeCanvasId;
      const patchByWidget = new Map<string, CanvasLayoutItem>();
      for (const item of items) {
        const resolvedCanvasId = item.canvasId?.trim() || payloadCanvasId || activeCanvasId;
        if (resolvedCanvasId === activeCanvasId) {
          patchByWidget.set(item.widgetId, {
            ...item,
            canvasId: resolvedCanvasId,
          });
        }
      }
      if (patchByWidget.size === 0) {
        return true;
      }
      let anyChanged = false;
      const nextBundles = currentBundles.map((b) => {
        const match = patchByWidget.get(b.package.manifest.id);
        if (!match || areLayoutItemsEqual(b.layout, match)) return b;
        anyChanged = true;
        return { ...b, layout: match };
      });
      if (anyChanged) {
        applyBundles(nextBundles);
      }
      return true;
    },
    [applyBundles, bundlesRef, desktopSettingsRef],
  );

  const applyHubLayoutRemoval = useCallback(
    (widgetId: string, payloadCanvasId?: string): boolean => {
      const currentBundles = bundlesRef.current;
      const target = currentBundles.find((b) => b.package.manifest.id === widgetId);
      if (!target) return false;
      const activeCanvasId = desktopSettingsRef.current.activeCanvasId;
      if (payloadCanvasId && payloadCanvasId !== activeCanvasId) {
        return true;
      }
      if (target.layout === null) {
        return true;
      }
      applyBundles(
        currentBundles.map((b) =>
          b.package.manifest.id === widgetId ? { ...b, layout: null } : b,
        ),
      );
      return true;
    },
    [applyBundles, bundlesRef, desktopSettingsRef],
  );

  const handleInstallBuiltinWidget = useCallback(
    async (pkg: WidgetPackage): Promise<CanvasLayoutItem | null> => {
      const id = pkg.manifest.id;
      const cid = desktopSettingsRef.current.activeCanvasId ?? 'default';
      setGalleryBusyId(id);
      try {
        const placedOnCanvas = bundlesRef.current.filter((b) =>
          isLayoutVisibleOnCanvas(b.layout, cid),
        );
        const layout = computeNextWidgetLayout(
          placedOnCanvas,
          id,
          pkg.manifest.defaultSize,
          cid,
          getVisibleBarActions(pkg.manifest).length > 0,
          Boolean(pkg.manifest.defaultPinned),
          undefined,
          getViewportWorldRect?.() ?? null,
          coordinator.getAcpSessions(),
        );
        await installWidgetPackage(pkg);
        await saveLayout(layout);
        await loadWidgets();
        showToast(getDictionary().toasts.installedExampleCard(resolveWidgetName(pkg.manifest)));
        return layout;
      } catch (err) {
        showToast(getDictionary().toasts.installFailed, 'error', { details: err });
        return null;
      } finally {
        setGalleryBusyId(null);
      }
    },
    [
      bundlesRef,
      coordinator,
      desktopSettingsRef,
      getViewportWorldRect,
      loadWidgets,
      showToast,
    ],
  );

  const handleInstallAllBuiltinWidgets = useCallback(
    async (pkgs: WidgetPackage[]) => {
      if (pkgs.length === 0) return;
      const cid = desktopSettingsRef.current.activeCanvasId ?? 'default';
      setGalleryBusyId('__all__');
      try {
        let workingBundles = [...bundlesRef.current];
        const viewportWorldRect = getViewportWorldRect?.() ?? null;
        const activeAcpSessions = coordinator.getAcpSessions();

        for (const pkg of pkgs) {
          const id = pkg.manifest.id;
          const placedOnCanvas = workingBundles.filter((b) =>
            isLayoutVisibleOnCanvas(b.layout, cid),
          );
          const layout = computeNextWidgetLayout(
            placedOnCanvas,
            id,
            pkg.manifest.defaultSize,
            cid,
            getVisibleBarActions(pkg.manifest).length > 0,
            Boolean(pkg.manifest.defaultPinned),
            undefined,
            viewportWorldRect,
            activeAcpSessions,
          );
          await installWidgetPackage(pkg);
          await saveLayout(layout);
          const bundle: WidgetBundle = {
            package: pkg,
            state: null,
            layout,
            allowAiRead: pkg.manifest.allowAiRead ?? true,
          };
          workingBundles = [...workingBundles.filter((b) => b.package.manifest.id !== id), bundle];
        }

        await loadWidgets();
        showToast(getDictionary().toasts.installedBatchCards(pkgs.length));
      } catch (err) {
        showToast(getDictionary().toasts.batchInstallFailed, 'error', { details: err });
      } finally {
        setGalleryBusyId(null);
      }
    },
    [
      bundlesRef,
      coordinator,
      desktopSettingsRef,
      getViewportWorldRect,
      loadWidgets,
      showToast,
    ],
  );

  const removeWidgetCore = useCallback(
    async (widgetId: string) => {
      cancelPendingWidgetState?.(widgetId);
      await deleteWidget({ widgetId, confirmed: true });
      cancelPendingWidgetState?.(widgetId);
      await loadWidgets();
    },
    [cancelPendingWidgetState, loadWidgets],
  );

  const handleAutoLayout = useCallback(
    async (strategy: AutoLayoutStrategy) => {
      const cid = desktopSettingsRef.current.activeCanvasId ?? 'default';
      try {
        const result = await autoLayoutCanvas({
          strategy,
          canvasId: cid,
        });
        if (cid === canvasSyncRef.current?.getActiveCanvasId()) {
          applyBundles((prev) =>
            prev.map((b) => {
              const match = result.widgets.find((i) => i.widgetId === b.package.manifest.id);
              return match ? { ...b, layout: match } : b;
            }),
          );
          if (result.acpSessions.length > 0) {
            coordinator.applyAcpLayouts(result.acpSessions, false);
          }
        }
        showToast(getDictionary().toasts.arrangedLayout(strategy), 'success');
      } catch (err) {
        showToast(getDictionary().toasts.arrangeLayoutFailed, 'error', { details: err });
      }
    },
    [
      applyBundles,
      canvasSyncRef,
      coordinator,
      desktopSettingsRef,
      showToast,
    ],
  );

  const handleExportWidget = useCallback(
    async (widgetId: string) => {
      try {
        const exportedPath = await exportWidgetPackage(widgetId);
        showToast(getDictionary().toasts.exportedPackage(exportedPath), 'success');
      } catch (err) {
        if (isPreviewUnsupportedError(err)) {
          showToast(getDictionary().toasts.exportPreviewUnsupported);
          return;
        }
        showToast(getDictionary().toasts.exportFailed, 'error', { details: err });
      }
    },
    [showToast],
  );

  const handleDeleteWidget = useCallback(
    async (widgetId: string) => {
      const targetBundle = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      const targetName = targetBundle ? resolveWidgetName(targetBundle.package.manifest) : widgetId;
      const cm = getDictionary().confirmModal;

      await requestConfirm({
        title: cm.deleteWidgetTitle,
        message: cm.deleteWidgetMessage(targetName),
        detail: cm.deleteWidgetDetail,
        confirmLabel: cm.deleteWidgetConfirmBtn,
        busyLabel: cm.deleting,
        tone: 'danger',
        onConfirm: async () => {
          const toasts = getDictionary().toasts;
          try {
            await removeWidgetCore(widgetId);
            showToast(toasts.deletedWidget(targetName), 'success');
          } catch (err) {
            showToast(toasts.deleteFailed, 'error', { details: err });
          }
        },
      });
    },
    [bundlesRef, removeWidgetCore, requestConfirm, showToast],
  );

  const handleRemoveBuiltinWidget = useCallback(
    async (widgetId: string) => {
      setGalleryBusyId(widgetId);
      const targetBundle = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      const targetName = targetBundle ? resolveWidgetName(targetBundle.package.manifest) : widgetId;
      try {
        await removeWidgetCore(widgetId);
        showToast(getDictionary().toasts.removedWidgetFromCanvas(targetName));
      } catch (err) {
        showToast(getDictionary().toasts.removeCardFailed, 'error', { details: err });
      } finally {
        setGalleryBusyId(null);
      }
    },
    [bundlesRef, removeWidgetCore, showToast],
  );

  return {
    galleryBusyId,
    handleAddWidgetToCanvas,
    handleRemoveFromCanvas,
    handleBatchLayoutChange,
    handleLayoutChange,
    applyHubLayoutPatch,
    applyHubLayoutRemoval,
    handleInstallBuiltinWidget,
    handleInstallAllBuiltinWidgets,
    handleAutoLayout,
    handleExportWidget,
    handleDeleteWidget,
    handleRemoveBuiltinWidget,
  };
}
