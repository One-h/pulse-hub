import { useCallback, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { computeUnifiedAutoLayout, type AutoLayoutStrategy } from '../../canvas-runtime/AutoLayout';
import {
  type CanvasSyncCoordinator,
  isLayoutVisibleOnCanvas,
  removeWidgetFromAllCanvases,
  removeWidgetFromCanvasLayoutMap,
  upsertCanvasLayoutMap,
  type WidgetBundleDto,
} from '../../canvas-runtime/canvasSync';
import { getVisibleBarActions } from '../../canvas-runtime/cardGeometry';
import { evaluateWidgetConfigReadiness } from '../../canvas-runtime/configSchema';
import type {
  CanvasLayoutItem,
  DesktopSettings,
  RenderedBox,
  WidgetPackage,
} from '@contracts';

interface AutoLayoutCanvasResult {
  widgets: CanvasLayoutItem[];
  acpSessions: CanvasLayoutItem[];
}
import { getCurrentLocale, getDictionary, resolveWidgetName } from '../../i18n';
import type { AppCoordinator } from '../../state/appCoordinator';
import type { WidgetRuntimeStore } from '../../state/widgetRuntimeStore';
import { computeNextWidgetLayout } from '../../widgets/builtinCatalog';
import { buildSampleEventsForWidget } from '../../widgets/previewRuntime';
import type { RequestConfirmFn } from '../useConfirmDialog';
import { isTauriRuntime } from '../useDesktopSettings';
import type { ShowToastFn } from '../useToast';
import { persistPreviewLayoutItems } from './canvasPreviewStorage';

export interface UseWidgetLayoutsParams {
  desktopSettingsRef: React.MutableRefObject<DesktopSettings>;
  canvasSyncRef: React.MutableRefObject<CanvasSyncCoordinator | null>;
  bundlesRef: React.MutableRefObject<WidgetBundleDto[]>;
  configsRef: React.MutableRefObject<Record<string, Record<string, unknown>>>;
  secretKeySetRef: React.MutableRefObject<Set<string>>;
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
  getViewportWorldRect?: () => RenderedBox | null;
  coordinator: AppCoordinator;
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
  secretKeySetRef,
  applyBundles,
  applyLayoutsByCanvas,
  widgetRuntimeStore,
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
      if (!isTauriRuntime()) {
        applyLayoutsByCanvas((prev) => upsertCanvasLayoutMap(prev, item));
        applyBundles((prev) =>
          prev.map((b) => (b.package.manifest.id === widgetId ? { ...b, layout: item } : b)),
        );
        return item;
      }
      applyBundles((prev) =>
        prev.map((b) => (b.package.manifest.id === widgetId ? { ...b, layout: item } : b)),
      );
      try {
        await invoke('save_layout', { item });
        return item;
      } catch (err) {
        showToast(getDictionary().toasts.addCardFailed, 'error', { details: err });
        return null;
      }
    },
    [
      applyBundles,
      applyLayoutsByCanvas,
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
      if (!isTauriRuntime()) {
        applyLayoutsByCanvas((prev) => removeWidgetFromCanvasLayoutMap(prev, cid, widgetId));
        applyBundles((prev) =>
          prev.map((b) => (b.package.manifest.id === widgetId ? { ...b, layout: null } : b)),
        );
        showToast(getDictionary().toasts.removedCardFromCanvas);
        return;
      }
      applyBundles((prev) =>
        prev.map((b) => (b.package.manifest.id === widgetId ? { ...b, layout: null } : b)),
      );
      try {
        await invoke('remove_widget_from_canvas', { canvasId: cid, widgetId });
        showToast(getDictionary().toasts.removedCardFromCanvas);
      } catch (err) {
        showToast(getDictionary().toasts.removeCardFailed, 'error', { details: err });
      }
    },
    [applyBundles, applyLayoutsByCanvas, desktopSettingsRef, showToast],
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
      if (!isTauriRuntime()) {
        persistPreviewLayoutItems(normalizedItems);
        applyLayoutsByCanvas((prev) => {
          let next = prev;
          for (const item of normalizedItems) {
            next = upsertCanvasLayoutMap(next, item);
          }
          return next;
        });
        return;
      }
      void Promise.all(
        normalizedItems.map((item) => invoke('save_layout', { item }).catch(() => {})),
      );
    },
    [applyBundles, applyLayoutsByCanvas, desktopSettingsRef],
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
        if (isTauriRuntime()) {
          await invoke('install_widget_package', { package: pkg });
          await invoke('save_layout', { item: layout });
          await loadWidgets();
        } else {
          const nextBundle: WidgetBundleDto = { package: pkg, state: null, layout };
          applyBundles((prev) => [...prev.filter((b) => b.package.manifest.id !== id), nextBundle]);
          applyLayoutsByCanvas((prev) => upsertCanvasLayoutMap(prev, layout));
          const readiness = evaluateWidgetConfigReadiness(
            pkg.manifest.configSchema,
            configsRef.current[id] ?? null,
            secretKeySetRef.current,
          );
          if (readiness.ready) {
            const samples = buildSampleEventsForWidget(id, Date.now(), getCurrentLocale());
            await coordinator.dispatchEventsToWidgets(samples, [nextBundle], false);
          }
        }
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
      applyBundles,
      applyLayoutsByCanvas,
      bundlesRef,
      configsRef,
      coordinator,
      desktopSettingsRef,
      getViewportWorldRect,
      loadWidgets,
      secretKeySetRef,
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
        const addedBundles: WidgetBundleDto[] = [];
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
          if (isTauriRuntime()) {
            await invoke('install_widget_package', { package: pkg });
            await invoke('save_layout', { item: layout });
          }
          const bundle: WidgetBundleDto = { package: pkg, state: null, layout };
          workingBundles = [...workingBundles.filter((b) => b.package.manifest.id !== id), bundle];
          addedBundles.push(bundle);
        }

        if (isTauriRuntime()) {
          await loadWidgets();
        } else {
          applyBundles(workingBundles);
          applyLayoutsByCanvas((prev) => {
            let next = prev;
            for (const b of addedBundles) {
              if (b.layout) {
                next = upsertCanvasLayoutMap(next, b.layout);
              }
            }
            return next;
          });
          const readyBundles = addedBundles.filter((b) =>
            evaluateWidgetConfigReadiness(
              b.package.manifest.configSchema,
              configsRef.current[b.package.manifest.id] ?? null,
              secretKeySetRef.current,
            ).ready,
          );
          const samples = readyBundles.flatMap((b) =>
            buildSampleEventsForWidget(b.package.manifest.id, Date.now(), getCurrentLocale()),
          );
          await coordinator.dispatchEventsToWidgets(samples, readyBundles, false);
        }
        showToast(getDictionary().toasts.installedBatchCards(pkgs.length));
      } catch (err) {
        showToast(getDictionary().toasts.batchInstallFailed, 'error', { details: err });
      } finally {
        setGalleryBusyId(null);
      }
    },
    [
      applyBundles,
      applyLayoutsByCanvas,
      bundlesRef,
      configsRef,
      coordinator,
      desktopSettingsRef,
      getViewportWorldRect,
      loadWidgets,
      secretKeySetRef,
      showToast,
    ],
  );

  const removeWidgetCore = useCallback(
    async (widgetId: string) => {
      cancelPendingWidgetState?.(widgetId);
      if (isTauriRuntime()) {
        await invoke('delete_widget', { widgetId, confirmed: true });
        cancelPendingWidgetState?.(widgetId);
        await loadWidgets();
      } else {
        applyBundles((prev) => prev.filter((b) => b.package.manifest.id !== widgetId));
        applyLayoutsByCanvas((prev) => removeWidgetFromAllCanvases(prev, widgetId));
        widgetRuntimeStore.deleteState(widgetId);
      }
    },
    [applyBundles, applyLayoutsByCanvas, cancelPendingWidgetState, loadWidgets, widgetRuntimeStore],
  );

  const handleAutoLayout = useCallback(
    async (strategy: AutoLayoutStrategy) => {
      const cid = desktopSettingsRef.current.activeCanvasId ?? 'default';
      if (isTauriRuntime()) {
        try {
          const result = await invoke<AutoLayoutCanvasResult>('auto_layout_canvas', {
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
        return;
      }

      const activeBundles = bundlesRef.current.filter((b) =>
        cid === 'default'
          ? !b.layout || isLayoutVisibleOnCanvas(b.layout, cid)
          : isLayoutVisibleOnCanvas(b.layout, cid),
      );
      const pinnedItems = activeBundles
        .map((b) => b.layout)
        .filter((l): l is CanvasLayoutItem => Boolean(l && l.pinned));
      const outcome = computeUnifiedAutoLayout(
        activeBundles,
        coordinator.getAcpSessions(),
        strategy,
        undefined,
        cid,
      );
      applyLayoutsByCanvas((prev) => {
        const replacedIds = new Set([
          ...pinnedItems.map((i) => i.widgetId),
          ...outcome.widgets.map((i) => i.widgetId),
        ]);
        const preservedHidden = (prev[cid] ?? []).filter(
          (item) => !item.visible && !replacedIds.has(item.widgetId),
        );
        return { ...prev, [cid]: [...pinnedItems, ...outcome.widgets, ...preservedHidden] };
      });
      applyBundles((prev) =>
        prev.map((b) => {
          const match = outcome.widgets.find((i) => i.widgetId === b.package.manifest.id);
          return match ? { ...b, layout: match } : b;
        }),
      );
      if (outcome.acpSessions.length > 0) {
        coordinator.applyAcpLayouts(outcome.acpSessions, true);
      }
      showToast(getDictionary().toasts.arrangedLayout(strategy), 'success');
    },
    [
      applyBundles,
      applyLayoutsByCanvas,
      bundlesRef,
      canvasSyncRef,
      coordinator,
      desktopSettingsRef,
      showToast,
    ],
  );

  const handleExportWidget = useCallback(
    async (widgetId: string) => {
      if (!isTauriRuntime()) {
        showToast(getDictionary().toasts.exportPreviewUnsupported);
        return;
      }
      try {
        const exportedPath = await invoke<string>('export_widget_package', { widgetId });
        showToast(getDictionary().toasts.exportedPackage(exportedPath), 'success');
      } catch (err) {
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
            showToast(
              isTauriRuntime()
                ? toasts.deletedWidget(targetName)
                : toasts.removedPreviewWidget(targetName),
              'success',
            );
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
