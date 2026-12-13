import { useCallback, useRef, useState } from 'react';
import {
  type CanvasSyncCoordinator,
  clearStaleCanvasLayouts,
  projectBundlesForCanvas,
} from '../canvas-runtime/canvasSync';
import type { CanvasInfo, CanvasLayoutItem, DesktopSettings } from '@contracts';
import { useCoordinatorEvent, type AppCoordinator } from '@app/appCoordinator';
import type { ViewportStore } from '../state/viewportStore';
import type { WidgetRuntimeStore } from '../state/widgetRuntimeStore';
import type { DesktopStateDto } from '@features/settings';
import type { RequestConfirmFn } from '@shared/hooks/useConfirmDialog';
import { isTauriRuntime } from '@platform/runtime';
import type { ShowToastFn } from '@shared/hooks/useToast';
import {
  loadInitialPreviewLayouts,
  persistPreviewLayouts,
} from '@platform/preview/canvasPreviewStorage';
import { useArtifactArchive } from './canvas/useArtifactArchive';
import { useArtifactLive } from './canvas/useArtifactLive';
import { useArtifactSourceFiles } from './canvas/useArtifactSourceFiles';
import { useCanvasCrud } from './canvas/useCanvasCrud';
import { useCanvasViewport } from './canvas/useCanvasViewport';
import { useWidgetActions } from './canvas/useWidgetActions';
import { useWidgetLayouts } from './canvas/useWidgetLayouts';
import { useWidgetStore } from './canvas/useWidgetStore';

export interface UseCanvasStateParams {
  initialCanvases: CanvasInfo[];
  desktopSettingsRef: React.MutableRefObject<DesktopSettings>;
  canvasSyncRef: React.MutableRefObject<CanvasSyncCoordinator | null>;
  applyDesktopSettings: (
    nextOrUpdater: DesktopSettings | ((prev: DesktopSettings) => DesktopSettings),
  ) => DesktopSettings;
  commitDesktopSettingsState: (next: DesktopSettings, prevCanvasId: string) => void;
  refreshDesktopState: () => Promise<DesktopStateDto | undefined>;
  widgetRuntimeStore: WidgetRuntimeStore;
  viewportStore?: ViewportStore;
  coordinator: AppCoordinator;
  requestConfirm: RequestConfirmFn;
  focusArtifactWidgetId?: string | null;
  showToast: ShowToastFn;
}

export function useCanvasState({
  initialCanvases,
  desktopSettingsRef,
  canvasSyncRef,
  applyDesktopSettings,
  commitDesktopSettingsState,
  refreshDesktopState,
  widgetRuntimeStore,
  viewportStore,
  coordinator,
  requestConfirm,
  focusArtifactWidgetId = null,
  showToast,
}: UseCanvasStateParams) {
  const demoLayoutsByCanvasRef = useRef<Record<string, CanvasLayoutItem[]>>(
    loadInitialPreviewLayouts(),
  );

  const applyLayoutsByCanvas = useCallback(
    (
      nextOrUpdater:
        | Record<string, CanvasLayoutItem[]>
        | ((prev: Record<string, CanvasLayoutItem[]>) => Record<string, CanvasLayoutItem[]>),
    ) => {
      const next =
        typeof nextOrUpdater === 'function'
          ? nextOrUpdater(demoLayoutsByCanvasRef.current)
          : nextOrUpdater;
      demoLayoutsByCanvasRef.current = next;
      if (!isTauriRuntime()) {
        persistPreviewLayouts(next);
      }
      return next;
    },
    [],
  );

  const [marqueeMode, setMarqueeMode] = useState(false);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [selectedCount, setSelectedCount] = useState(0);

  const widgetStore = useWidgetStore({
    desktopSettingsRef,
    canvasSyncRef,
    demoLayoutsByCanvasRef,
    widgetRuntimeStore,
    coordinator,
    showToast,
  });

  const viewportState = useCanvasViewport({
    desktopSettingsRef,
    bundlesRef: widgetStore.bundlesRef,
    coordinator,
    viewportStore,
  });

  useCoordinatorEvent(coordinator, 'activeCanvasChanged', ({ nextCanvasId }) => {
    widgetStore.flushPendingWidgetStates();
    viewportState.syncViewportOnCanvasSwitch(nextCanvasId);
    widgetStore.applyBundles((cur) =>
      isTauriRuntime()
        ? clearStaleCanvasLayouts(cur, nextCanvasId)
        : projectBundlesForCanvas(cur, demoLayoutsByCanvasRef.current, nextCanvasId),
    );
  });

  const canvasCrud = useCanvasCrud({
    initialCanvases,
    desktopSettingsRef,
    canvasSyncRef,
    applyDesktopSettings,
    commitDesktopSettingsState,
    refreshDesktopState,
    applyLayoutsByCanvas,
    removeCanvasViewport: viewportState.removeCanvasViewport,
    loadWidgets: widgetStore.loadWidgets,
    coordinator,
    requestConfirm,
    showToast,
  });

  const widgetActions = useWidgetActions({
    bundles: widgetStore.bundles,
    bundlesRef: widgetStore.bundlesRef,
    widgetRuntimeStore,
    configsRef: widgetStore.configsRef,
    setConfigs: widgetStore.setConfigs,
    applyBundles: widgetStore.applyBundles,
    persistWidgetState: widgetStore.persistWidgetState,
    coordinator,
    showToast,
  });

  const artifactLive = useArtifactLive({
    bundles: widgetStore.bundles,
    bundlesRef: widgetStore.bundlesRef,
    widgetRuntimeStore,
    applyBundles: widgetStore.applyBundles,
    loadWidgets: widgetStore.loadWidgets,
    coordinator,
    showToast,
  });

  const artifactArchive = useArtifactArchive({
    bundles: widgetStore.bundles,
    bundlesRef: widgetStore.bundlesRef,
    canvasesRef: canvasCrud.canvasesRef,
    desktopSettingsRef,
    previewLayoutsByCanvasRef: demoLayoutsByCanvasRef,
    applyBundles: widgetStore.applyBundles,
    applyLayoutsByCanvas,
    widgetRuntimeStore,
    cancelPendingWidgetState: widgetStore.cancelPendingWidgetState,
    loadWidgets: widgetStore.loadWidgets,
    onSwitchCanvas: canvasCrud.handleSwitchCanvas,
    requestConfirm,
    showToast,
  });

  const artifactSourceFiles = useArtifactSourceFiles({
    bundles: widgetStore.bundles,
    bundlesRef: widgetStore.bundlesRef,
    desktopSettingsRef,
    widgetRuntimeStore,
    applyBundles: widgetStore.applyBundles,
    focusArtifactWidgetId,
    showToast,
  });

  const widgetLayouts = useWidgetLayouts({
    desktopSettingsRef,
    canvasSyncRef,
    bundlesRef: widgetStore.bundlesRef,
    configsRef: widgetStore.configsRef,
    secretKeySetRef: widgetActions.secretKeySetRef,
    applyBundles: widgetStore.applyBundles,
    applyLayoutsByCanvas,
    widgetRuntimeStore,
    cancelPendingWidgetState: widgetStore.cancelPendingWidgetState,
    loadWidgets: widgetStore.loadWidgets,
    getViewportWorldRect: viewportState.getViewportWorldRect,
    coordinator,
    requestConfirm,
    showToast,
  });

  return {
    canvases: canvasCrud.canvases,
    canvasesRef: canvasCrud.canvasesRef,
    previewLayoutsByCanvasRef: demoLayoutsByCanvasRef,
    viewportStore: viewportState.viewportStore,
    viewportRef: viewportState.viewportRef,
    userViewportSeqRef: viewportState.userViewportSeqRef,
    setViewport: viewportState.setViewport,
    applyFastPathViewport: viewportState.applyFastPathViewport,
    commitFastPathViewport: viewportState.commitFastPathViewport,
    commitViewport: viewportState.commitViewport,
    jumpViewport: viewportState.jumpViewport,
    hydrateCanvasViewports: viewportState.hydrateCanvasViewports,
    applyRecoveredViewport: viewportState.applyRecoveredViewport,
    syncViewportOnCanvasSwitch: viewportState.syncViewportOnCanvasSwitch,
    handleResetViewport: viewportState.handleResetViewport,
    handleFitToView: viewportState.handleFitToView,
    handleCenterOnBox: viewportState.handleCenterOnBox,
    handleRevealBox: viewportState.handleRevealBox,
    handleFitBoxesToView: viewportState.handleFitBoxesToView,
    handleEdgeAdaptViewportSync: viewportState.handleEdgeAdaptViewportSync,
    getViewportWorldRect: viewportState.getViewportWorldRect,
    marqueeMode,
    setMarqueeMode,
    spaceHeld,
    setSpaceHeld,
    selectedCount,
    setSelectedCount,
    bundles: widgetStore.bundles,
    bundlesRef: widgetStore.bundlesRef,
    widgetRuntimeStore,
    configs: widgetStore.configs,
    configsRef: widgetStore.configsRef,
    secretKeys: widgetActions.secretKeys,
    secretKeySet: widgetActions.secretKeySet,
    galleryBusyId: widgetLayouts.galleryBusyId,
    installedWidgetIds: widgetStore.installedWidgetIds,
    configTargetId: widgetActions.configTargetId,
    setConfigTargetId: widgetActions.setConfigTargetId,
    configBundle: widgetActions.configBundle,
    savingConfig: widgetActions.savingConfig,
    pendingAction: widgetActions.pendingAction,
    setPendingAction: widgetActions.setPendingAction,
    runningActionKey: widgetActions.runningActionKey,
    lastActionOutcome: widgetActions.lastActionOutcome,
    setLastActionOutcome: widgetActions.setLastActionOutcome,
    actionOutcomeSeqRef: widgetActions.actionOutcomeSeqRef,
    persistWidgetState: widgetStore.persistWidgetState,
    flushPendingWidgetStates: widgetStore.flushPendingWidgetStates,
    cancelPendingWidgetState: widgetStore.cancelPendingWidgetState,
    handleUpdateWidgetState: widgetStore.handleUpdateWidgetState,
    applyHubWidgetPatch: widgetStore.applyHubWidgetPatch,
    refreshSecretKeys: widgetActions.refreshSecretKeys,
    handleCreateSecret: widgetActions.handleCreateSecret,
    loadCanvases: canvasCrud.loadCanvases,
    loadWidgets: widgetStore.loadWidgets,
    handleSwitchCanvas: canvasCrud.handleSwitchCanvas,
    handleCreateCanvas: canvasCrud.handleCreateCanvas,
    handleRenameCanvas: canvasCrud.handleRenameCanvas,
    handleDeleteCanvas: canvasCrud.handleDeleteCanvas,
    handleAddWidgetToCanvas: widgetLayouts.handleAddWidgetToCanvas,
    handleRemoveFromCanvas: widgetLayouts.handleRemoveFromCanvas,
    handleBatchLayoutChange: widgetLayouts.handleBatchLayoutChange,
    handleLayoutChange: widgetLayouts.handleLayoutChange,
    applyHubLayoutPatch: widgetLayouts.applyHubLayoutPatch,
    applyHubLayoutRemoval: widgetLayouts.applyHubLayoutRemoval,
    handleInstallBuiltinWidget: widgetLayouts.handleInstallBuiltinWidget,
    handleInstallAllBuiltinWidgets: widgetLayouts.handleInstallAllBuiltinWidgets,
    handleAutoLayout: widgetLayouts.handleAutoLayout,
    handleSaveWidgetConfig: widgetActions.handleSaveWidgetConfig,
    handleToggleWidgetAiRead: widgetActions.handleToggleWidgetAiRead,
    executeWidgetAction: widgetActions.executeWidgetAction,
    handleTriggerAction: widgetActions.handleTriggerAction,
    handleTriggerActionById: widgetActions.handleTriggerActionById,
    handleSandboxStateUpdate: widgetActions.handleSandboxStateUpdate,
    handleExportWidget: widgetLayouts.handleExportWidget,
    handleDeleteWidget: widgetLayouts.handleDeleteWidget,
    handleRemoveBuiltinWidget: widgetLayouts.handleRemoveBuiltinWidget,
    liveApprovalBundle: artifactLive.liveApprovalBundle,
    liveBusyWidgetId: artifactLive.liveBusyWidgetId,
    livePulseByWidget: artifactLive.livePulseByWidget,
    handleRequestActivateArtifactLive: artifactLive.handleRequestActivateArtifactLive,
    handleCloseArtifactLiveApproval: artifactLive.handleCloseArtifactLiveApproval,
    handleConfirmActivateArtifactLive: artifactLive.handleConfirmActivateArtifactLive,
    handleToggleArtifactFeedback: artifactLive.handleToggleArtifactFeedback,
    handlePauseArtifactLive: artifactLive.handlePauseArtifactLive,
    handleRefreshArtifactLive: artifactLive.handleRefreshArtifactLive,
    handlePromoteArtifact: artifactLive.handlePromoteArtifact,
    archivedArtifacts: artifactArchive.archivedArtifacts,
    handleArchiveArtifact: artifactArchive.handleArchiveArtifact,
    handleRestoreArtifact: artifactArchive.handleRestoreArtifact,
    handleDeleteArchivedArtifact: artifactArchive.handleDeleteArchivedArtifact,
    handleClearArchivedArtifacts: artifactArchive.handleClearArchivedArtifacts,
    applyPreviewSessionArtifactCascade: artifactArchive.applyPreviewSessionArtifactCascade,
    artifactSourceStateByWidget: artifactSourceFiles.sourceStateByWidget,
    handleReloadArtifactFromSource: artifactSourceFiles.handleReloadArtifactFromSource,
    handleRevealArtifactSourceFile: artifactSourceFiles.handleRevealArtifactSourceFile,
    handleExportArtifactFile: artifactSourceFiles.handleExportArtifactFile,
  };
}
