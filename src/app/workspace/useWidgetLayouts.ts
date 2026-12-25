import { useCallback, useRef, useState } from 'react';
import { isPreviewUnsupportedError } from '@platform/api';
import {
  autoLayoutCanvas,
  gatherSessionArtifacts,
  placeCard,
  removeWidgetFromCanvas,
  saveLayout,
} from '@platform/api/canvas';
import {
  deleteWidget,
  exportWidgetPackage,
  installWidgetPackage,
} from '@platform/api/widgets';
import {
  canvasGeometry,
  type AutoLayoutStrategy,
  type CanvasSyncCoordinator,
} from '@features/canvas';
import {
  widgetHelpers,
  type WidgetRuntimeStore,
} from '@features/widgets';
import {
  ARTIFACT_SOURCE_BAR_CHROME_HEIGHT,
  WIDGET_ACTION_BAR_HEIGHT,
  type CanvasLayoutItem,
  type CanvasZone,
  type DesktopSettings,
  type RenderedBox,
  type WidgetBundle,
  type WidgetPackage,
} from '@contracts';
import { getCurrentLocale, getDictionary, resolveWidgetName } from '@shared/i18n';
import type { WidgetLayoutsCoordinatorPort } from './canvasCoordinatorPort';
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
  persistWidgetState?: (widgetId: string, nextState: Record<string, unknown>) => void;
  cancelPendingWidgetState?: (widgetId: string) => boolean;
  loadWidgets: (canvasId?: string) => Promise<void>;
  getViewportWorldRect?: () => RenderedBox | null;
  onZonesUpdatedRef?: React.MutableRefObject<
    ((zones: readonly CanvasZone[], canvasId?: string) => void) | null
  >;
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
  configsRef,
  applyBundles,
  widgetRuntimeStore,
  persistWidgetState,
  cancelPendingWidgetState,
  loadWidgets,
  getViewportWorldRect,
  onZonesUpdatedRef,
  coordinator,
  requestConfirm,
  showToast,
}: UseWidgetLayoutsParams) {
  const replayNewlyVisible = useCallback(
    (newlyVisibleBundles: readonly WidgetBundle[]) => {
      if (newlyVisibleBundles.length === 0) return;
      void widgetHelpers.replayLatestEventsForWidgets({
        bundles: newlyVisibleBundles,
        configs: configsRef.current,
        locale: getCurrentLocale(),
        widgetRuntimeStore,
        persistWidgetState,
        setLastWidgetEvent: (id, evt) => coordinator.setLastWidgetEvent(id, evt),
        setRecentTopicEvent: (topic, evt) => coordinator.setRecentTopicEvent(topic, evt),
      });
    },
    [configsRef, coordinator, persistWidgetState, widgetRuntimeStore],
  );
  const [galleryBusyId, setGalleryBusyId] = useState<string | null>(null);
  const placementQueueRef = useRef<Promise<unknown>>(Promise.resolve());

  const enqueuePlacement = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const next = placementQueueRef.current.then(task, task);
    placementQueueRef.current = next.catch(() => undefined);
    return next;
  }, []);

  const requestAuthoritativePlacement = useCallback(
    async (
      cid: string,
      widgetId: string,
      pkg: WidgetPackage,
      pinned: boolean,
      viewportWorldRect: RenderedBox | null,
    ): Promise<CanvasLayoutItem> => {
      const hasActions = widgetHelpers.getVisibleBarActions(pkg.manifest).length > 0;
      const isArtifact = Boolean(pkg.manifest.artifact);
      const extraChromeHeight =
        (hasActions ? WIDGET_ACTION_BAR_HEIGHT : 0) +
        (isArtifact ? ARTIFACT_SOURCE_BAR_CHROME_HEIGHT : 0);
      const metrics = canvasGeometry.measureViewportSafeMetrics();
      const placed = await placeCard({
        canvasId: cid,
        kind: isArtifact ? 'artifact' : 'widget',
        size: pkg.manifest.defaultSize,
        pinned,
        extraChromeHeight,
        excludeWidgetId: widgetId,
        viewportSize: { width: metrics.width, height: metrics.height },
        viewportWorldRect,
      });
      return {
        canvasId: placed.canvasId,
        widgetId,
        x: placed.x,
        y: placed.y,
        w: placed.w,
        h: placed.h,
        visible: true,
        zIndex: placed.zIndex,
        pinned: placed.pinned,
      };
    },
    [],
  );

  const handleAddWidgetToCanvas = useCallback(
    (widgetId: string): Promise<CanvasLayoutItem | null> =>
      enqueuePlacement(async () => {
        const cid = desktopSettingsRef.current.activeCanvasId ?? 'default';
        const bundle = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
        if (!bundle) return null;
        const prevLayout = bundle.layout ?? null;
        try {
          const item = await requestAuthoritativePlacement(
            cid,
            widgetId,
            bundle.package,
            Boolean(bundle.layout?.pinned ?? bundle.package.manifest.defaultPinned),
            getViewportWorldRect?.() ?? null,
          );
          applyBundles((prev) =>
            prev.map((b) => (b.package.manifest.id === widgetId ? { ...b, layout: item } : b)),
          );
          try {
            await saveLayout(item);
            if (prevLayout?.visible === false && item.visible === true) {
              replayNewlyVisible([{ ...bundle, layout: item }]);
            }
            return item;
          } catch (saveErr) {
            applyBundles((prev) =>
              prev.map((b) =>
                b.package.manifest.id === widgetId ? { ...b, layout: prevLayout } : b,
              ),
            );
            throw saveErr;
          }
        } catch (err) {
          showToast(getDictionary().toasts.addCardFailed, 'error', { details: err });
          return null;
        }
      }),
    [
      applyBundles,
      bundlesRef,
      desktopSettingsRef,
      enqueuePlacement,
      getViewportWorldRect,
      requestAuthoritativePlacement,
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
        const newlyVisibleBundles: WidgetBundle[] = [];
        for (const b of bundlesRef.current) {
          const nextLayout = activeItemsByWidget.get(b.package.manifest.id);
          if (nextLayout && b.layout?.visible === false && nextLayout.visible === true) {
            newlyVisibleBundles.push({ ...b, layout: nextLayout });
          }
        }
        applyBundles((prev) =>
          prev.map((b) => {
            const nextLayout = activeItemsByWidget.get(b.package.manifest.id);
            return nextLayout ? { ...b, layout: nextLayout } : b;
          }),
        );
        replayNewlyVisible(newlyVisibleBundles);
      }
      if (options?.persist === false) return;
      void Promise.all(
        normalizedItems.map((item) => saveLayout(item).catch(() => {})),
      );
    },
    [applyBundles, bundlesRef, desktopSettingsRef, replayNewlyVisible],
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
      const newlyVisibleBundles: WidgetBundle[] = [];
      const nextBundles = currentBundles.map((b) => {
        const match = patchByWidget.get(b.package.manifest.id);
        if (!match || areLayoutItemsEqual(b.layout, match)) return b;
        anyChanged = true;
        if (b.layout?.visible === false && match.visible === true) {
          newlyVisibleBundles.push({ ...b, layout: match });
        }
        return { ...b, layout: match };
      });
      if (anyChanged) {
        applyBundles(nextBundles);
        replayNewlyVisible(newlyVisibleBundles);
      }
      return true;
    },
    [applyBundles, bundlesRef, desktopSettingsRef, replayNewlyVisible],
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
    (pkg: WidgetPackage): Promise<CanvasLayoutItem | null> =>
      enqueuePlacement(async () => {
        const id = pkg.manifest.id;
        const cid = desktopSettingsRef.current.activeCanvasId ?? 'default';
        setGalleryBusyId(id);
        try {
          const layout = await requestAuthoritativePlacement(
            cid,
            id,
            pkg,
            Boolean(pkg.manifest.defaultPinned),
            getViewportWorldRect?.() ?? null,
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
      }),
    [
      desktopSettingsRef,
      enqueuePlacement,
      getViewportWorldRect,
      loadWidgets,
      requestAuthoritativePlacement,
      showToast,
    ],
  );

  const handleInstallAllBuiltinWidgets = useCallback(
    (pkgs: WidgetPackage[]) =>
      enqueuePlacement(async () => {
        if (pkgs.length === 0) return;
        const cid = desktopSettingsRef.current.activeCanvasId ?? 'default';
        setGalleryBusyId('__all__');
        try {
          const viewportWorldRect = getViewportWorldRect?.() ?? null;

          for (const pkg of pkgs) {
            const id = pkg.manifest.id;
            const layout = await requestAuthoritativePlacement(
              cid,
              id,
              pkg,
              Boolean(pkg.manifest.defaultPinned),
              viewportWorldRect,
            );
            await installWidgetPackage(pkg);
            await saveLayout(layout);
          }

          await loadWidgets();
          showToast(getDictionary().toasts.installedBatchCards(pkgs.length));
        } catch (err) {
          showToast(getDictionary().toasts.batchInstallFailed, 'error', { details: err });
        } finally {
          setGalleryBusyId(null);
        }
      }),
    [
      desktopSettingsRef,
      enqueuePlacement,
      getViewportWorldRect,
      loadWidgets,
      requestAuthoritativePlacement,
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
    async (strategy: AutoLayoutStrategy, options?: { syncZones?: boolean }) => {
      const cid = desktopSettingsRef.current.activeCanvasId ?? 'default';
      const syncZones =
        options?.syncZones !== undefined ? options.syncZones : strategy === 'cluster';
      try {
        const result = await autoLayoutCanvas({
          strategy,
          canvasId: cid,
          syncZones,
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
          if (strategy === 'cluster' && syncZones && Array.isArray(result.zones)) {
            onZonesUpdatedRef?.current?.(result.zones, cid);
          }
        }
        const dict = getDictionary();
        const layoutLabel = dict.dock.layouts[strategy]?.label ?? strategy;
        showToast(dict.toasts.arrangedLayout(layoutLabel), 'success');
      } catch (err) {
        showToast(getDictionary().toasts.arrangeLayoutFailed, 'error', { details: err });
      }
    },
    [
      applyBundles,
      canvasSyncRef,
      coordinator,
      desktopSettingsRef,
      onZonesUpdatedRef,
      showToast,
    ],
  );

  const handleGatherSessionArtifacts = useCallback(
    async (sessionId: string) => {
      const cid = desktopSettingsRef.current.activeCanvasId ?? 'default';
      try {
        const result = await gatherSessionArtifacts({
          sessionId,
          canvasId: cid,
        });
        const dict = getDictionary();
        if (result.widgets.length === 0) {
          showToast(dict.toasts.acpSessionArtifactsGatherEmpty, 'info');
          return;
        }
        if (cid === canvasSyncRef.current?.getActiveCanvasId()) {
          const movedById = new Map(result.widgets.map((i) => [i.widgetId, i]));
          applyBundles((prev) =>
            prev.map((b) => {
              const match = movedById.get(b.package.manifest.id);
              return match ? { ...b, layout: match } : b;
            }),
          );
          if (Array.isArray(result.zones) && result.zones.length > 0) {
            onZonesUpdatedRef?.current?.(result.zones, cid);
          }
        }
        showToast(dict.toasts.acpSessionArtifactsGathered(result.widgets.length), 'success');
      } catch (err) {
        showToast(getDictionary().toasts.acpSessionArtifactsGatherFailed, 'error', {
          details: err,
        });
      }
    },
    [applyBundles, canvasSyncRef, desktopSettingsRef, onZonesUpdatedRef, showToast],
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
    handleGatherSessionArtifacts,
    handleExportWidget,
    handleDeleteWidget,
    handleRemoveBuiltinWidget,
  };
}
