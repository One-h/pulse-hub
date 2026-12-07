import { useCallback, useRef, useState } from 'react';
import {
  type CanvasSyncCoordinator,
  clearStaleCanvasLayouts,
  projectBundlesForCanvas,
} from '../canvas-runtime/canvasSync';
import type {
  AcpSessionCardRecord,
  ActionSpec,
  BusEvent,
  CanvasInfo,
  CanvasLayoutItem,
  DesktopSettings,
  WidgetBundleDto,
} from '../generated/protocol';
import type { DesktopStateDto } from '../theme/desktopConfig';
import type { RequestConfirmFn } from './useConfirmDialog';
import { isTauriRuntime } from './useDesktopSettings';
import type { ShowToastFn } from './useToast';
import {
  loadInitialPreviewLayouts,
  persistPreviewLayouts,
} from './canvas/canvasPreviewStorage';
import { useArtifactLive } from './canvas/useArtifactLive';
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
  onActiveCanvasChangeRef: React.MutableRefObject<((nextCanvasId: string) => void) | null>;
  dispatchEventsRef: React.MutableRefObject<
    (events: BusEvent[], targetBundles: WidgetBundleDto[], persistInTauri: boolean) => Promise<void>
  >;
  lastEventsRef: React.MutableRefObject<Record<string, BusEvent>>;
  recentTopicEventsRef: React.MutableRefObject<Record<string, BusEvent>>;
  onExecuteAiActionRef?: React.MutableRefObject<
    (
      bundle: WidgetBundleDto,
      action: ActionSpec,
      confirmed: boolean,
      payload?: Record<string, unknown>,
    ) => Promise<void>
  >;
  acpSessionsRef?: React.MutableRefObject<readonly AcpSessionCardRecord[]>;
  onApplyAcpLayoutsRef?: React.MutableRefObject<
    ((items: CanvasLayoutItem[], persist: boolean) => void) | null
  >;
  onCanvasDeletedRef?: React.MutableRefObject<((canvasId: string) => void) | null>;
  requestConfirm: RequestConfirmFn;
  showToast: ShowToastFn;
}

export function useCanvasState({
  initialCanvases,
  desktopSettingsRef,
  canvasSyncRef,
  applyDesktopSettings,
  commitDesktopSettingsState,
  refreshDesktopState,
  onActiveCanvasChangeRef,
  dispatchEventsRef,
  lastEventsRef,
  recentTopicEventsRef,
  onExecuteAiActionRef,
  acpSessionsRef,
  onApplyAcpLayoutsRef,
  onCanvasDeletedRef,
  requestConfirm,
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
    dispatchEventsRef,
    lastEventsRef,
    recentTopicEventsRef,
    showToast,
  });

  const viewportState = useCanvasViewport({
    desktopSettingsRef,
    bundlesRef: widgetStore.bundlesRef,
    acpSessionsRef,
  });

  onActiveCanvasChangeRef.current = (nextCanvasId: string) => {
    widgetStore.flushPendingWidgetStates();
    viewportState.syncViewportOnCanvasSwitch(nextCanvasId);
    widgetStore.applyBundles((cur) =>
      isTauriRuntime()
        ? clearStaleCanvasLayouts(cur, nextCanvasId)
        : projectBundlesForCanvas(cur, demoLayoutsByCanvasRef.current, nextCanvasId),
    );
  };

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
    onCanvasDeletedRef,
    requestConfirm,
    showToast,
  });

  const widgetActions = useWidgetActions({
    bundles: widgetStore.bundles,
    bundlesRef: widgetStore.bundlesRef,
    statesRef: widgetStore.statesRef,
    configsRef: widgetStore.configsRef,
    setStates: widgetStore.setStates,
    setConfigs: widgetStore.setConfigs,
    applyBundles: widgetStore.applyBundles,
    persistWidgetState: widgetStore.persistWidgetState,
    dispatchEventsRef,
    lastEventsRef,
    recentTopicEventsRef,
    onExecuteAiActionRef,
    showToast,
  });

  const artifactLive = useArtifactLive({
    bundles: widgetStore.bundles,
    bundlesRef: widgetStore.bundlesRef,
    statesRef: widgetStore.statesRef,
    applyBundles: widgetStore.applyBundles,
    loadWidgets: widgetStore.loadWidgets,
    dispatchEventsRef,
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
    setStates: widgetStore.setStates,
    cancelPendingWidgetState: widgetStore.cancelPendingWidgetState,
    loadWidgets: widgetStore.loadWidgets,
    dispatchEventsRef,
    acpSessionsRef,
    onApplyAcpLayoutsRef,
    requestConfirm,
    showToast,
  });

  return {
    canvases: canvasCrud.canvases,
    canvasesRef: canvasCrud.canvasesRef,
    viewport: viewportState.viewport,
    viewportAnimating: viewportState.viewportAnimating,
    setViewport: viewportState.setViewport,
    hydrateCanvasViewports: viewportState.hydrateCanvasViewports,
    handleResetViewport: viewportState.handleResetViewport,
    handleFitToView: viewportState.handleFitToView,
    handleCenterOnBox: viewportState.handleCenterOnBox,
    handleFitBoxesToView: viewportState.handleFitBoxesToView,
    handleEdgeAdaptViewportSync: viewportState.handleEdgeAdaptViewportSync,
    marqueeMode,
    setMarqueeMode,
    spaceHeld,
    setSpaceHeld,
    selectedCount,
    setSelectedCount,
    bundles: widgetStore.bundles,
    bundlesRef: widgetStore.bundlesRef,
    states: widgetStore.states,
    statesRef: widgetStore.statesRef,
    setStates: widgetStore.setStates,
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
    handlePauseArtifactLive: artifactLive.handlePauseArtifactLive,
    handleRefreshArtifactLive: artifactLive.handleRefreshArtifactLive,
    handlePromoteArtifact: artifactLive.handlePromoteArtifact,
  };
}
