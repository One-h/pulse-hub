import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import {
  CanvasWorkspaceContext,
  useCanvasState,
} from './workspace';
import {
  canvasGeometry,
  resolveCardDescriptors,
  useCanvasMinimap,
  useCanvasZones,
  useViewportVisibilityGuard,
} from '@features/canvas';
import { useDesktopSettings } from '@features/settings';
import type { SettingsTab } from '@shared/ui/settings-kit';
import { archiveAcpSessionsBatch } from '@platform/api/acp';
import type {
  CanvasInfo,
  CanvasLayoutItem,
  CanvasZone,
  EdgeDirection,
  LocalePreference,
} from '@contracts';
import {
  agentHelpers,
  CanvasContextFeedProvider,
  useAcpFocusNavigation,
  useAcpSessions,
  useAcpStatusVersion,
  useAgentSession,
  useSessionCascadeDialog,
  useTimelineArtifactLocate,
  type BatchArchiveConfirmOptions,
  type CanvasContextFeedSource,
} from '@features/agent';
import { useAppKeyboardShortcuts } from './useAppKeyboardShortcuts';
import { useAppUpdater, useEdgeSummon } from '@features/desktop';
import {
  useArtifactGraphFork,
  useOffscreenArtifactLocate,
  type ArtifactInlineCommentSubmitHandler,
} from '@features/artifacts';
import { useArtifactInlineComment } from './workspace/useArtifactInlineComment';
import { useBusEvents } from './useBusEvents';
import { useCardAiActions, useSharedResolvers } from '@features/widgets';
import { useCommandPalette } from '@features/search';
import { useConfirmDialog } from '@shared/hooks/useConfirmDialog';
import { useHitlInbox } from '@features/hitl';
import { useNotifications } from '@features/notifications';
import { useToast, type ShowToastFn, type ToastState } from '@shared/hooks/useToast';
import { getDictionary, resolveCanvasDisplayName } from '@shared/i18n';
import { loadDeveloperMode, saveDeveloperMode } from '@shared/lib/developerMode';
import { useAppRuntimeStores } from './AppRuntimeProvider';

export interface AppShellOverlaysState {
  toast: ToastState | null;
  detailsExpanded: boolean;
  toggleToastDetails: () => void;
  dismissToast: () => void;
  showToast: ShowToastFn;
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  setSettingsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setSettingsTab: React.Dispatch<React.SetStateAction<SettingsTab>>;
  openSettingsAt: (tab: SettingsTab) => void;
  developerMode: boolean;
  toggleDeveloperMode: (enabled: boolean) => void;
  focusArtifactWidgetId: string | null;
  setFocusArtifactWidgetId: React.Dispatch<React.SetStateAction<string | null>>;
  closeArtifactFocus: () => void;
  locatedWidgetId: string | null;
  addCardOpen: boolean;
  addCardFocusSeq: number;
  setAddCardOpen: React.Dispatch<React.SetStateAction<boolean>>;
  toggleAddCardForAcp: () => void;
}

export interface AppWorkspaceValue {
  desktop: ReturnType<typeof useDesktopSettings>;
  canvas: ReturnType<typeof useCanvasState>;
  canvasZones: ReturnType<typeof useCanvasZones>;
  selectedIdsRef: React.MutableRefObject<ReadonlySet<string>>;
  onSelectedIdsChange: (ids: ReadonlySet<string>) => void;
  edgeSummon: ReturnType<typeof useEdgeSummon>;
  hitl: ReturnType<typeof useHitlInbox>;
  notifications: ReturnType<typeof useNotifications>;
  sharedResolvers: ReturnType<typeof useSharedResolvers>;
  agent: ReturnType<typeof useAgentSession>;
  cardAi: ReturnType<typeof useCardAiActions>;
  acpSessions: ReturnType<typeof useAcpSessions>;
  acpFocus: ReturnType<typeof useAcpFocusNavigation>;
  bus: ReturnType<typeof useBusEvents>;
  updater: ReturnType<typeof useAppUpdater>;
  graphFork: ReturnType<typeof useArtifactGraphFork>;
  submitInlineComment: ArtifactInlineCommentSubmitHandler;
  confirmDialog: ReturnType<typeof useConfirmDialog>;
  sessionCascade: ReturnType<typeof useSessionCascadeDialog>;
  batchArchive: {
    open: boolean;
    busy: boolean;
    candidates: ReturnType<typeof agentHelpers.selectArchivableCompletedSessions>;
    openModal: () => void;
    closeModal: () => void;
    confirmBatchArchive: (options: BatchArchiveConfirmOptions) => Promise<void>;
  };
  commandPalette: ReturnType<typeof useCommandPalette>;
  minimap: ReturnType<typeof useCanvasMinimap>;
  locateWidget: ReturnType<typeof useOffscreenArtifactLocate>['locateArtifact'];
  revealWidget: ReturnType<typeof useOffscreenArtifactLocate>['revealWidget'];
  timelineArtifactLocate: ReturnType<typeof useTimelineArtifactLocate>;
  overlays: AppShellOverlaysState;
  activeCanvasDisplayName: string;
  handleChangeLocalePreference: (locale: LocalePreference) => void;
}

export const AppWorkspaceContext = createContext<AppWorkspaceValue | null>(null);

export function useOptionalAppWorkspace(): AppWorkspaceValue | null {
  return useContext(AppWorkspaceContext);
}

export function useAppWorkspace(): AppWorkspaceValue {
  const ctx = useContext(AppWorkspaceContext);
  if (!ctx) {
    throw new Error('useAppWorkspace must be used inside <AppWorkspaceProvider>');
  }
  return ctx;
}

export interface AppWorkspaceProviderProps {
  initialActiveEdge?: EdgeDirection | null;
  initialFramelessGlass?: boolean;
  children: React.ReactNode;
}

/**
 * Coordinates domain hooks via the external stores (`widgetRuntimeStore`,
 * `acpRuntimeStore`, `pulseFeedStore`) and `AppCoordinator`, exposing grouped
 * workspace controllers via context without circular `MutableRefObject` bridges.
 */
export const AppWorkspaceProvider: React.FC<AppWorkspaceProviderProps> = ({
  initialActiveEdge = null,
  initialFramelessGlass,
  children,
}) => {
  const { widgetRuntimeStore, acpRuntimeStore, pulseFeedStore, viewportStore, coordinator } =
    useAppRuntimeStores();
  const { toast, detailsExpanded, setDetailsExpanded, showToast, dismissToast } = useToast();
  const confirmDialog = useConfirmDialog();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('appearance');
  const [developerMode, setDeveloperMode] = useState<boolean>(() => loadDeveloperMode());
  const [focusArtifactWidgetId, setFocusArtifactWidgetId] = useState<string | null>(null);
  const [addCardOpen, setAddCardOpenState] = useState(false);
  const [addCardFocusSeq, setAddCardFocusSeq] = useState(0);
  const [batchArchiveOpen, setBatchArchiveOpen] = useState(false);
  const [batchArchiveBusy, setBatchArchiveBusy] = useState(false);
  const onZonesUpdatedRef = useRef<
    ((zones: readonly CanvasZone[], canvasId?: string) => void) | null
  >(null);
  const loadZonesRef = useRef<((canvasId?: string) => Promise<void>) | null>(null);
  const addCardOpenRef = useRef(addCardOpen);
  addCardOpenRef.current = addCardOpen;

  const setAddCardOpen = useCallback<React.Dispatch<React.SetStateAction<boolean>>>((next) => {
    setAddCardOpenState((prev) => {
      const resolved = typeof next === 'function' ? next(prev) : next;
      addCardOpenRef.current = resolved;
      return resolved;
    });
  }, []);

  const toggleDeveloperMode = useCallback(
    (enabled: boolean) => {
      setDeveloperMode(enabled);
      saveDeveloperMode(enabled);
      const toasts = getDictionary().toasts;
      showToast(enabled ? toasts.developerModeOn : toasts.developerModeOff);
    },
    [showToast],
  );

  const toggleToastDetails = useCallback(() => {
    setDetailsExpanded((prev) => !prev);
  }, [setDetailsExpanded]);

  const closeArtifactFocus = useCallback(() => {
    setFocusArtifactWidgetId(null);
  }, []);

  const initialCanvases = useMemo<CanvasInfo[]>(
    () => [{ id: 'default', name: '默认画布', sortOrder: 0 }],
    [],
  );

  const desktop = useDesktopSettings({
    initialCanvases,
    initialActiveEdge,
    initialFramelessGlass,
    coordinator,
    showToast,
  });

  const canvas = useCanvasState({
    initialCanvases,
    desktopSettingsRef: desktop.desktopSettingsRef,
    canvasSyncRef: desktop.canvasSyncRef,
    applyDesktopSettings: desktop.applyDesktopSettings,
    commitDesktopSettingsState: desktop.commitDesktopSettingsState,
    refreshDesktopState: desktop.refreshDesktopState,
    widgetRuntimeStore,
    viewportStore,
    coordinator,
    requestConfirm: confirmDialog.requestConfirm,
    focusArtifactWidgetId,
    onZonesUpdatedRef,
    showToast,
  });

  const edgeSummon = useEdgeSummon({
    activeEdge: desktop.activeEdge,
    desktopSettings: desktop.desktopSettings,
    desktopSettingsRef: desktop.desktopSettingsRef,
    canvasesRef: canvas.canvasesRef,
    applyDesktopSettings: desktop.applyDesktopSettings,
    refreshDesktopState: desktop.refreshDesktopState,
    setActiveEdge: desktop.setActiveEdge,
    setSettingsOpen,
    showToast,
  });

  const hitl = useHitlInbox({
    coordinator,
    showToast,
  });

  const notifications = useNotifications({
    activeThemeRef: desktop.activeThemeRef,
    bundlesRef: canvas.bundlesRef,
    coordinator,
    onSummonEdge: edgeSummon.handleSummonEdge,
    setConfigTargetId: canvas.setConfigTargetId,
    setSettingsTab,
    setSettingsOpen,
    showToast,
  });

  const agent = useAgentSession({
    coordinator,
    showToast,
  });

  const cardAi = useCardAiActions({
    bundlesRef: canvas.bundlesRef,
    widgetRuntimeStore,
    configsRef: canvas.configsRef,
    desktopSettingsRef: desktop.desktopSettingsRef,
    agents: agent.agents,
    agentPref: agent.agentPref,
    resolveActiveAgentSpec: agentHelpers.resolveActiveAgentSpec,
    persistWidgetState: canvas.persistWidgetState,
    coordinator,
    actionOutcomeSeqRef: canvas.actionOutcomeSeqRef,
    setLastActionOutcome: canvas.setLastActionOutcome,
    setPendingAction: canvas.setPendingAction,
    showToast,
  });

  const activeCanvasDisplayName = useMemo(() => {
    const active = canvas.canvases.find((c) => c.id === desktop.activeCanvasId) ?? {
      id: desktop.activeCanvasId,
      name: desktop.activeCanvasId,
      sortOrder: 0,
    };
    return resolveCanvasDisplayName(active, desktop.resolvedLocale);
  }, [canvas.canvases, desktop.activeCanvasId, desktop.resolvedLocale]);

  const acpSessions = useAcpSessions({
    activeCanvasId: desktop.activeCanvasId,
    activeCanvasName: activeCanvasDisplayName,
    defaultPermissionMode: desktop.desktopSettings.defaultAcpPermissionMode ?? 'ask',
    defaultAutoDeliverArtifacts: desktop.desktopSettings.autoDeliverCanvasArtifacts ?? false,
    settingsHydrated: desktop.settingsHydrated,
    defaultEngine: agent.agentPref.selectedId,
    bundles: canvas.bundles,
    agents: agent.sessionAgents,
    acpRuntimeStore,
    coordinator,
    deferInitialTauriLoad: true,
    getViewportWorldRect: canvas.getViewportWorldRect,
    showToast,
  });

  const acpSessionsRef = useRef(acpSessions.sessions);
  acpSessionsRef.current = acpSessions.sessions;

  const getWorkspaceCards = useCallback(
    (cid: string) =>
      resolveCardDescriptors([...canvas.bundlesRef.current, ...acpSessionsRef.current], {
        canvasId: cid,
      }),
    [canvas.bundlesRef],
  );

  useViewportVisibilityGuard({
    coordinator,
    desktopSettingsRef: desktop.desktopSettingsRef,
    getCards: getWorkspaceCards,
    viewportRef: canvas.viewportRef,
    userViewportSeqRef: canvas.userViewportSeqRef,
    isEdgeAdapted: Boolean(desktop.activeEdge && edgeSummon.activeEdgeAutoAdapt),
    applyRecoveredViewport: canvas.applyRecoveredViewport,
  });

  const artifactLocate = useOffscreenArtifactLocate({
    coordinator,
    desktopSettingsRef: desktop.desktopSettingsRef,
    windowHiddenRef: desktop.windowHiddenRef,
    bundlesRef: canvas.bundlesRef,
    canvasesRef: canvas.canvasesRef,
    viewportRef: canvas.viewportRef,
    resolvedLocale: desktop.resolvedLocale,
    activeToastReplaceKey: toast?.replaceKey ?? null,
    onSwitchCanvas: canvas.handleSwitchCanvas,
    onCenterOnBox: canvas.handleCenterOnBox,
    onRevealBox: canvas.handleRevealBox,
    showToast,
  });

  const timelineArtifactLocate = useTimelineArtifactLocate({
    bundles: canvas.bundles,
    bundlesRef: canvas.bundlesRef,
    canvases: canvas.canvases,
    canvasesRef: canvas.canvasesRef,
    activeCanvasId: desktop.activeCanvasId,
    previewLayoutsByCanvasRef: canvas.previewLayoutsByCanvasRef,
    resolvedLocale: desktop.resolvedLocale,
    focusSessionId: acpSessions.focusSessionId,
    setFocusSessionId: acpSessions.setFocusSessionId,
    locateWidget: artifactLocate.locateArtifact,
    showToast,
  });

  const acpFocus = useAcpFocusNavigation({
    sessions: acpSessions.sessions,
    focusSessionId: acpSessions.focusSessionId,
    setFocusSessionId: acpSessions.setFocusSessionId,
    removeSessionsForCanvas: acpSessions.removeSessionsForCanvas,
    canvases: canvas.canvases,
    activeCanvasId: desktop.activeCanvasId,
    resolvedLocale: desktop.resolvedLocale,
    viewportRef: canvas.viewportRef,
    onSwitchCanvas: canvas.handleSwitchCanvas,
    onCenterOnBox: canvas.handleCenterOnBox,
    onRevealBox: canvas.handleRevealBox,
    onFitBoxesToView: canvas.handleFitBoxesToView,
    onHighlightCard: artifactLocate.triggerLocateHighlight,
  });

  const bus = useBusEvents({
    activeThemeRef: desktop.activeThemeRef,
    resolvedLocale: desktop.resolvedLocale,
    settingsHydrated: desktop.settingsHydrated,
    windowHiddenRef: desktop.windowHiddenRef,
    bundlesRef: canvas.bundlesRef,
    widgetRuntimeStore,
    pulseFeedStore,
    coordinator,
    configsRef: canvas.configsRef,
    persistWidgetState: canvas.persistWidgetState,
    cancelPendingWidgetState: canvas.cancelPendingWidgetState,
    desktopSettingsRef: desktop.desktopSettingsRef,
    canvasSyncRef: desktop.canvasSyncRef,
    applyDesktopSettings: desktop.applyDesktopSettings,
    commitDesktopSettingsState: desktop.commitDesktopSettingsState,
    refreshDesktopState: desktop.refreshDesktopState,
    hydrateCanvasViewports: canvas.hydrateCanvasViewports,
    syncViewportOnCanvasSwitch: canvas.syncViewportOnCanvasSwitch,
    refreshSecretKeys: canvas.refreshSecretKeys,
    loadCanvases: canvas.loadCanvases,
    loadWidgets: canvas.loadWidgets,
    loadAcpSessions: acpSessions.loadSessions,
    loadZones: (cid) => loadZonesRef.current?.(cid) ?? Promise.resolve(),
    applyWidgetPatch: canvas.applyHubWidgetPatch,
    applyLayoutPatch: canvas.applyHubLayoutPatch,
    applyLayoutRemoval: canvas.applyHubLayoutRemoval,
    applyAcpLayoutPatch: acpSessions.applyHubAcpLayoutPatch,
    onAcpAutoResumed: acpSessions.notifyAutoResumed,
    applyDetectedAgents: agent.applyDetectedAgents,
    applyHitlSnapshot: hitl.applyHitlSnapshot,
    applyNotificationTrigger: notifications.applyNotificationTrigger,
    applyNotificationSettings: notifications.applyNotificationSettings,
    applyAcpRoutingHistoryUpdate: notifications.applyAcpRoutingHistoryUpdate,
    refreshNotificationData: notifications.refreshNotificationData,
    setNativeWindowHidden: desktop.setNativeWindowHidden,
    setDocumentHidden: desktop.setDocumentHidden,
    setLowPower: desktop.setLowPower,
    setHotkeyRegistered: desktop.setHotkeyRegistered,
    setHotkeyError: desktop.setHotkeyError,
    setQuickCaptureHotkeyRegistered: desktop.setQuickCaptureHotkeyRegistered,
    setQuickCaptureHotkeyError: desktop.setQuickCaptureHotkeyError,
    setEdgeHotkeys: desktop.setEdgeHotkeys,
    setActiveEdge: desktop.setActiveEdge,
    setSettingsOpen,
    showToast,
  });

  const updater = useAppUpdater({
    desktopSettings: desktop.desktopSettings,
    resolvedLocale: desktop.resolvedLocale,
    acpSessions: acpSessions.sessions,
    acpRuntimeStore,
    drawerSession: acpSessions.drawerSession,
    onUpdateDesktopSettings: desktop.handleUpdateDesktopSettings,
    showToast,
  });

  const graphFork = useArtifactGraphFork({
    activeCanvasId: desktop.activeCanvasId,
    defaultEngine: agent.agentPref.selectedId,
    defaultCwd: acpSessions.defaultCwd,
    bundlesRef: canvas.bundlesRef,
    widgetRuntimeStore,
    onUpdateWidgetState: canvas.handleUpdateWidgetState,
    onCreateAcpSessionCard: acpSessions.createSessionCard,
    onSendAcpPrompt: (sid, text) => acpSessions.sendPrompt(sid, text),
    onReloadWidgets: () => canvas.loadWidgets(),
    onReloadAcpSessions: acpSessions.loadSessions,
    showToast,
  });

  const toggleSettings = useCallback(() => {
    setSettingsOpen((prev) => {
      const next = !prev;
      if (next) {
        setAddCardOpen(false);
      }
      return next;
    });
  }, [setAddCardOpen]);

  const openSettingsAt = useCallback(
    (tab: SettingsTab) => {
      setAddCardOpen(false);
      notifications.closeNotificationCenter();
      setSettingsTab(tab);
      setSettingsOpen(true);
      if (tab === 'notifications') {
        void notifications.refreshNotificationData();
      }
    },
    [notifications, setAddCardOpen],
  );

  const openHitlInbox = useCallback(() => {
    hitl.setHitlTrayOpen(true);
  }, [hitl.setHitlTrayOpen]);

  const sessionCascade = useSessionCascadeDialog({
    sessions: acpSessions.sessions,
    bundles: canvas.bundles,
    archiveSessionCard: acpSessions.archiveSessionCard,
    deleteArchivedSession: acpSessions.deleteArchivedSession,
    applyPreviewSessionArtifactCascade: canvas.applyPreviewSessionArtifactCascade,
    reloadWidgets: () => canvas.loadWidgets(),
  });

  const minimap = useCanvasMinimap();
  const selectedIdsRef = useRef<ReadonlySet<string>>(new Set());
  const onSelectedIdsChange = useCallback((ids: ReadonlySet<string>) => {
    selectedIdsRef.current = ids;
  }, []);

  const handleCommitZoneCardLayouts = useCallback<
    Parameters<typeof useCanvasZones>[0]['onCommitCardLayouts']
  >(
    (layouts, memberCards) => {
      const kindById = new Map(memberCards.map((c) => [c.id, c.kind]));
      const widgetItems: CanvasLayoutItem[] = [];
      const acpItems: CanvasLayoutItem[] = [];
      for (const item of layouts) {
        if (kindById.get(item.widgetId) === 'acp') {
          acpItems.push(item);
        } else {
          widgetItems.push(item);
        }
      }
      if (widgetItems.length > 0) {
        canvas.handleBatchLayoutChange(widgetItems, { persist: true });
      }
      if (acpItems.length > 0) {
        acpSessions.updateSessionLayoutsBatch(acpItems, true);
      }
    },
    [acpSessions, canvas],
  );

  const canvasZones = useCanvasZones({
    activeCanvasId: desktop.activeCanvasId,
    desktopSettingsRef: desktop.desktopSettingsRef,
    getCards: getWorkspaceCards,
    viewportRef: canvas.viewportRef,
    selectedIdsRef,
    onCommitCardLayouts: handleCommitZoneCardLayouts,
    coordinator,
    showToast,
  });

  onZonesUpdatedRef.current = canvasZones.replaceZones;
  loadZonesRef.current = canvasZones.loadZones;

  const { submitInlineComment } = useArtifactInlineComment({
    activeCanvasId: desktop.activeCanvasId,
    activeCanvasName: activeCanvasDisplayName,
    resolvedLocale: desktop.resolvedLocale,
    bundlesRef: canvas.bundlesRef,
    zonesRef: canvasZones.zonesRef,
    configsRef: canvas.configsRef,
    widgetRuntimeStore,
    acpSessions,
    acpFocus,
    agent,
    desktopSettingsRef: desktop.desktopSettingsRef,
    closeArtifactFocus,
    showToast,
  });

  const acpStatusVersion = useAcpStatusVersion(true, acpRuntimeStore);
  const archivableCompletedSessions = useMemo(() => {
    void acpStatusVersion;
    return agentHelpers.selectArchivableCompletedSessions({
      sessions: acpSessions.sessions,
      runtimeById: acpRuntimeStore.getSnapshot(),
      bundles: canvas.bundles,
      activeCanvasId: desktop.activeCanvasId,
      locale: desktop.resolvedLocale,
    });
  }, [
    acpRuntimeStore,
    acpSessions.sessions,
    acpStatusVersion,
    canvas.bundles,
    desktop.activeCanvasId,
    desktop.resolvedLocale,
  ]);

  const openBatchArchiveModal = useCallback(() => {
    setBatchArchiveOpen(true);
  }, []);

  const closeBatchArchiveModal = useCallback(() => {
    if (!batchArchiveBusy) {
      setBatchArchiveOpen(false);
    }
  }, [batchArchiveBusy]);

  const confirmBatchArchive = useCallback(
    async (options: BatchArchiveConfirmOptions) => {
      if (batchArchiveBusy || options.sessionIds.length === 0) return;
      setBatchArchiveBusy(true);
      try {
        const res = await archiveAcpSessionsBatch({
          sessionIds: options.sessionIds,
          cascadeArtifacts: options.cascadeArtifacts,
        });
        await Promise.all([
          acpSessions.loadSessions(),
          canvas.loadWidgets(),
          canvasZones.loadZones(),
        ]);
        if (options.rearrangeAfter) {
          await canvas.handleAutoLayout('cluster', { syncZones: true });
          canvas.handleFitToView();
        }
        setBatchArchiveOpen(false);
        const toasts = getDictionary().toasts;
        const archivedCount = (res.archivedSessionIds ?? []).length;
        const artifactCount = (res.archivedArtifactIds ?? []).length;
        const skippedRunning = (res.skippedRunningIds ?? []).length;
        if (archivedCount === 0) {
          showToast(toasts.acpBatchArchiveEmpty, 'info');
        } else if (skippedRunning > 0) {
          showToast(
            toasts.acpBatchArchivedWithSkipped(archivedCount, artifactCount, skippedRunning),
            'success',
          );
        } else {
          showToast(toasts.acpBatchArchived(archivedCount, artifactCount), 'success');
        }
      } catch (err) {
        showToast(getDictionary().toasts.acpBatchArchiveFailed, 'error', { details: err });
      } finally {
        setBatchArchiveBusy(false);
      }
    },
    [acpSessions, batchArchiveBusy, canvas, canvasZones, showToast],
  );

  const batchArchive = useMemo(
    () => ({
      open: batchArchiveOpen,
      busy: batchArchiveBusy,
      candidates: archivableCompletedSessions,
      openModal: openBatchArchiveModal,
      closeModal: closeBatchArchiveModal,
      confirmBatchArchive,
    }),
    [
      archivableCompletedSessions,
      batchArchiveBusy,
      batchArchiveOpen,
      closeBatchArchiveModal,
      confirmBatchArchive,
      openBatchArchiveModal,
    ],
  );

  const commandPalette = useCommandPalette({
    canvases: canvas.canvases,
    activeCanvasId: desktop.activeCanvasId,
    bundles: canvas.bundles,
    bundlesRef: canvas.bundlesRef,
    previewLayoutsByCanvasRef: canvas.previewLayoutsByCanvasRef,
    sessions: acpSessions.sessions,
    drawerSession: acpSessions.drawerSession,
    getRuntimeSnapshot: acpSessions.getRuntimeSnapshot,
    activeThemeId: desktop.themeId,
    acpDrawerOpen: agent.acpOpen,
    minimapVisible: minimap.visible,
    defaultEngine: agent.agentPref.selectedId,
    defaultAcpCwd: acpSessions.defaultCwd,
    recentAcpCwds: acpSessions.recentCwds,
    defaultAcpPermissionMode: desktop.desktopSettings.defaultAcpPermissionMode ?? 'ask',
    defaultAcpAutoDeliverArtifacts: desktop.desktopSettings.autoDeliverCanvasArtifacts ?? false,
    unreadNotificationCount: notifications.unreadNotificationCount,
    pendingHitlCount: hitl.hitlSnapshot.pendingAskCount,
    developerMode,
    resolvedLocale: desktop.resolvedLocale,
    onSwitchCanvas: canvas.handleSwitchCanvas,
    onCreateCanvas: canvas.handleCreateCanvas,
    onFitToView: canvas.handleFitToView,
    onResetViewport: canvas.handleResetViewport,
    onAutoLayout: canvas.handleAutoLayout,
    onAddWidgetToCanvas: canvas.handleAddWidgetToCanvas,
    onRevealWidget: artifactLocate.revealWidget,
    onLayoutChange: canvas.handleLayoutChange,
    onCenterOnBox: canvas.handleCenterOnBox,
    onLocateWidget: artifactLocate.locateArtifact,
    onLocateAcpSession: acpFocus.handleLocateAcpSession,
    onCreateAcpSessionCard: acpSessions.createSessionCard,
    onRestoreAcpSession: acpSessions.restoreSessionCard,
    onRestoreArtifact: canvas.handleRestoreArtifact,
    onToggleAcpDrawer: agent.toggleAcpDrawer,
    onOpenAcpDrawer: () => agent.setAcpOpen(true),
    onToggleMinimap: minimap.toggleMinimapVisible,
    onOpenSettingsAt: openSettingsAt,
    onSelectTheme: desktop.setThemeId,
    onOpenNotificationCenter: notifications.openNotificationCenter,
    onOpenHitlInbox: openHitlInbox,
    onOpenArtifactFocus: setFocusArtifactWidgetId,
    showToast,
  });

  const toggleCommandPaletteExclusive = useCallback(() => {
    if (!commandPalette.openRef.current) {
      setAddCardOpen(false);
    }
    commandPalette.toggleCommandPalette();
  }, [commandPalette, setAddCardOpen]);

  const openCommandPaletteExclusive = useCallback(() => {
    setAddCardOpen(false);
    commandPalette.openCommandPalette();
  }, [commandPalette, setAddCardOpen]);

  const toggleAddCardForAcp = useCallback(() => {
    if (addCardOpenRef.current) {
      setAddCardOpen(false);
      return;
    }
    if (commandPalette.openRef.current) {
      commandPalette.closeCommandPalette({ restoreFocus: false });
    }
    setAddCardOpen(true);
    setAddCardFocusSeq((prev) => prev + 1);
  }, [commandPalette, setAddCardOpen]);

  const coordinatedCommandPalette = useMemo(
    () => ({
      ...commandPalette,
      openCommandPalette: openCommandPaletteExclusive,
      toggleCommandPalette: toggleCommandPaletteExclusive,
    }),
    [commandPalette, openCommandPaletteExclusive, toggleCommandPaletteExclusive],
  );

  const handleShortcutZoomStep = useCallback(
    (factor: number) => {
      const rootRect =
        typeof document !== 'undefined'
          ? document.querySelector('.hybrid-canvas-root')?.getBoundingClientRect()
          : undefined;
      const centerX =
        rootRect && rootRect.width > 0
          ? rootRect.width / 2
          : typeof window !== 'undefined'
            ? window.innerWidth / 2
            : 640;
      const centerY =
        rootRect && rootRect.height > 0
          ? rootRect.height / 2
          : typeof window !== 'undefined'
            ? window.innerHeight / 2
            : 400;
      canvas.setViewport((prev) => canvasGeometry.zoomViewportAt(prev, factor, centerX, centerY));
    },
    [canvas.setViewport],
  );

  const handleShortcutZoomIn = useCallback(
    () => handleShortcutZoomStep(1.12),
    [handleShortcutZoomStep],
  );
  const handleShortcutZoomOut = useCallback(
    () => handleShortcutZoomStep(0.88),
    [handleShortcutZoomStep],
  );

  useAppKeyboardShortcuts({
    canvasesRef: canvas.canvasesRef,
    activeCanvasIdRef: desktop.activeCanvasIdRef,
    commandPaletteOpenRef: commandPalette.openRef,
    addCardOpenRef,
    onSwitchCanvas: canvas.handleSwitchCanvas,
    onFitToView: canvas.handleFitToView,
    onZoomIn: handleShortcutZoomIn,
    onZoomOut: handleShortcutZoomOut,
    onResetZoom: canvas.handleResetViewport,
    onToggleCommandPalette: toggleCommandPaletteExclusive,
    onToggleAddCardForAcp: toggleAddCardForAcp,
    onToggleSettings: toggleSettings,
  });

  const handleChangeLocalePreference = useCallback(
    (locale: LocalePreference) => {
      void desktop.handleUpdateDesktopSettings((prev) => ({ ...prev, locale }));
    },
    [desktop.handleUpdateDesktopSettings],
  );

  const sharedResolvers = useSharedResolvers();

  const overlays = useMemo<AppShellOverlaysState>(
    () => ({
      toast,
      detailsExpanded,
      toggleToastDetails,
      dismissToast,
      showToast,
      settingsOpen,
      settingsTab,
      setSettingsOpen,
      setSettingsTab,
      openSettingsAt,
      developerMode,
      toggleDeveloperMode,
      focusArtifactWidgetId,
      setFocusArtifactWidgetId,
      closeArtifactFocus,
      locatedWidgetId: artifactLocate.locatedWidgetId,
      addCardOpen,
      addCardFocusSeq,
      setAddCardOpen,
      toggleAddCardForAcp,
    }),
    [
      addCardFocusSeq,
      addCardOpen,
      artifactLocate.locatedWidgetId,
      closeArtifactFocus,
      detailsExpanded,
      developerMode,
      dismissToast,
      focusArtifactWidgetId,
      openSettingsAt,
      setAddCardOpen,
      settingsOpen,
      settingsTab,
      showToast,
      toast,
      toggleAddCardForAcp,
      toggleDeveloperMode,
      toggleToastDetails,
    ],
  );

  const value = useMemo<AppWorkspaceValue>(
    () => ({
      desktop,
      canvas,
      canvasZones,
      selectedIdsRef,
      onSelectedIdsChange,
      edgeSummon,
      hitl,
      notifications,
      sharedResolvers,
      agent,
      cardAi,
      acpSessions,
      acpFocus,
      bus,
      updater,
      graphFork,
      submitInlineComment,
      confirmDialog,
      sessionCascade,
      batchArchive,
      commandPalette: coordinatedCommandPalette,
      minimap,
      locateWidget: artifactLocate.locateArtifact,
      revealWidget: artifactLocate.revealWidget,
      timelineArtifactLocate,
      overlays,
      activeCanvasDisplayName,
      handleChangeLocalePreference,
    }),
    [
      acpFocus,
      acpSessions,
      activeCanvasDisplayName,
      agent,
      artifactLocate.locateArtifact,
      artifactLocate.revealWidget,
      batchArchive,
      bus,
      canvas,
      canvasZones,
      cardAi,
      coordinatedCommandPalette,
      confirmDialog,
      desktop,
      edgeSummon,
      graphFork,
      submitInlineComment,
      handleChangeLocalePreference,
      hitl,
      minimap,
      notifications,
      onSelectedIdsChange,
      overlays,
      sessionCascade,
      sharedResolvers,
      timelineArtifactLocate,
      updater,
    ],
  );

  const resolvedLocaleRef = useRef(desktop.resolvedLocale);
  resolvedLocaleRef.current = desktop.resolvedLocale;

  const contextFeedSource = useMemo<CanvasContextFeedSource>(
    () => ({
      chipsStore: agentHelpers.acpContextChipsStore,
      getBundlesSnapshot: () => canvas.bundlesRef.current,
      getZonesSnapshot: () => canvasZones.zonesRef.current,
      getStatesSnapshot: () => widgetRuntimeStore.getSnapshot(),
      getConfigsSnapshot: () => canvas.configsRef.current,
      getLocale: () => resolvedLocaleRef.current,
      notify: (message, tone) => showToast(message, tone),
    }),
    [canvas.bundlesRef, canvas.configsRef, canvasZones.zonesRef, showToast, widgetRuntimeStore],
  );

  return (
    <AppWorkspaceContext.Provider value={value}>
      <CanvasWorkspaceContext.Provider value={value}>
        <CanvasContextFeedProvider source={contextFeedSource}>{children}</CanvasContextFeedProvider>
      </CanvasWorkspaceContext.Provider>
    </AppWorkspaceContext.Provider>
  );
};
