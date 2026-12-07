import React, { useCallback, useMemo, useRef, useState } from 'react';
import { loadPreviewCanvases } from './canvas-runtime/browserPreview';
import { AppHudHeader, getHudDragRegion } from './components/AppHudHeader';
import { AppModals } from './components/AppModals';
import { CanvasWorkspace } from './components/CanvasWorkspace';
import type { SettingsTab } from './components/SettingsModal';
import type {
  AcpRouteDispatchEvent,
  AcpSessionCardRecord,
  ActionSpec,
  BusEvent,
  CanvasLayoutItem,
  EdgeDirection,
  WidgetBundleDto,
} from './generated/protocol';
import { useAcpFocusNavigation } from './hooks/acp/useAcpFocusNavigation';
import { useAcpSessions } from './hooks/useAcpSessions';
import { useAgentSession } from './hooks/useAgentSession';
import { useAppKeyboardShortcuts } from './hooks/useAppKeyboardShortcuts';
import { useAppUpdater } from './hooks/useAppUpdater';
import { useArtifactGraphFork } from './hooks/useArtifactGraphFork';
import { useBusEvents } from './hooks/useBusEvents';
import { useCanvasState } from './hooks/useCanvasState';
import { useCardAiActions } from './hooks/useCardAiActions';
import { useConfirmDialog } from './hooks/useConfirmDialog';
import { isTauriRuntime, useDesktopSettings } from './hooks/useDesktopSettings';
import { useEdgeSummon } from './hooks/useEdgeSummon';
import { useHitlInbox } from './hooks/useHitlInbox';
import { useNotifications, type PreviewAcpRouteDeliveryResult } from './hooks/useNotifications';
import { useToast } from './hooks/useToast';
import { getDictionary, I18nProvider, resolveCanvasDisplayName } from './i18n';
import {
  DeveloperModeContext,
  loadDeveloperMode,
  saveDeveloperMode,
} from './theme/developerMode';

export { getHudDragRegion };

export interface AppProps {
  initialActiveEdge?: EdgeDirection | null;
  initialFramelessGlass?: boolean;
}

export const App: React.FC<AppProps> = ({
  initialActiveEdge = null,
  initialFramelessGlass,
}) => {
  const { toast, detailsExpanded, setDetailsExpanded, showToast, dismissToast } = useToast();
  const confirmDialog = useConfirmDialog();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('appearance');
  const [developerMode, setDeveloperMode] = useState<boolean>(() => loadDeveloperMode());
  const [focusArtifactWidgetId, setFocusArtifactWidgetId] = useState<string | null>(null);

  const handleToggleDeveloperMode = (enabled: boolean) => {
    setDeveloperMode(enabled);
    saveDeveloperMode(enabled);
    const toasts = getDictionary().toasts;
    showToast(enabled ? toasts.developerModeOn : toasts.developerModeOff);
  };

  const initialCanvases = useMemo(
    () =>
      isTauriRuntime() ? [{ id: 'default', name: '默认画布', sortOrder: 0 }] : loadPreviewCanvases(),
    [],
  );

  const onActiveCanvasChangeRef = useRef<((nextCanvasId: string) => void) | null>(null);
  const onWindowHiddenRef = useRef<(() => void) | null>(null);
  const lastEventsRef = useRef<Record<string, BusEvent>>({});
  const emitPulseEventsRef = useRef<(events: readonly BusEvent[]) => void>(() => {});
  const deliverPreviewAcpRouteRef = useRef<
    (dispatch: AcpRouteDispatchEvent) => Promise<PreviewAcpRouteDeliveryResult>
  >(async () => ({ ok: false, error: 'unavailable' }));
  const recentTopicEventsRef = useRef<Record<string, BusEvent>>({});
  const dispatchEventsRef = useRef<
    (events: BusEvent[], targetBundles: WidgetBundleDto[], persistInTauri: boolean) => Promise<void>
  >(async () => {});
  const onExecuteAiActionRef = useRef<
    (
      bundle: WidgetBundleDto,
      action: ActionSpec,
      confirmed: boolean,
      payload?: Record<string, unknown>,
    ) => Promise<void>
  >(async () => {});
  const acpSessionsRef = useRef<readonly AcpSessionCardRecord[]>([]);
  const onApplyAcpLayoutsRef = useRef<((items: CanvasLayoutItem[], persist: boolean) => void) | null>(
    null,
  );
  const onCanvasDeletedRef = useRef<((canvasId: string) => void) | null>(null);

  const desktop = useDesktopSettings({
    initialCanvases,
    initialActiveEdge,
    initialFramelessGlass,
    onActiveCanvasChangeRef,
    onWindowHiddenRef,
    showToast,
  });

  const canvas = useCanvasState({
    initialCanvases,
    desktopSettingsRef: desktop.desktopSettingsRef,
    canvasSyncRef: desktop.canvasSyncRef,
    applyDesktopSettings: desktop.applyDesktopSettings,
    commitDesktopSettingsState: desktop.commitDesktopSettingsState,
    refreshDesktopState: desktop.refreshDesktopState,
    onActiveCanvasChangeRef,
    dispatchEventsRef,
    lastEventsRef,
    recentTopicEventsRef,
    onExecuteAiActionRef,
    acpSessionsRef,
    onApplyAcpLayoutsRef,
    onCanvasDeletedRef,
    requestConfirm: confirmDialog.requestConfirm,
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

  const closeNotificationCenterRef = useRef<() => void>(() => {});
  const hitl = useHitlInbox({
    showToast,
    onTrayOpen: () => closeNotificationCenterRef.current(),
  });

  const notifications = useNotifications({
    activeThemeRef: desktop.activeThemeRef,
    bundlesRef: canvas.bundlesRef,
    recentTopicEventsRef,
    emitPulseEventsRef,
    deliverPreviewAcpRouteRef,
    onSummonEdge: edgeSummon.handleSummonEdge,
    onBeforeOpenCenter: () => hitl.setHitlTrayOpen(false),
    setConfigTargetId: canvas.setConfigTargetId,
    setSettingsTab,
    setSettingsOpen,
    showToast,
  });
  closeNotificationCenterRef.current = notifications.closeNotificationCenter;

  const runtimeRef = useRef<ReturnType<typeof useBusEvents>['runtime']>(null);
  const agent = useAgentSession({
    runtime: runtimeRef.current,
    showToast,
  });

  const cardAi = useCardAiActions({
    bundlesRef: canvas.bundlesRef,
    statesRef: canvas.statesRef,
    configsRef: canvas.configsRef,
    desktopSettingsRef: desktop.desktopSettingsRef,
    agents: agent.agents,
    agentPref: agent.agentPref,
    setStates: canvas.setStates,
    persistWidgetState: canvas.persistWidgetState,
    dispatchEventsRef,
    recentTopicEventsRef,
    actionOutcomeSeqRef: canvas.actionOutcomeSeqRef,
    setLastActionOutcome: canvas.setLastActionOutcome,
    setPendingAction: canvas.setPendingAction,
    showToast,
  });
  onExecuteAiActionRef.current = cardAi.startAiAction;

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
    defaultPermissionMode: desktop.desktopSettings.defaultAcpPermissionMode,
    defaultEngine: agent.agentPref.selectedId,
    bundles: canvas.bundles,
    agents: agent.agents,
    showToast,
    onEmitPulseEvents: (events) => emitPulseEventsRef.current(events),
  });
  acpSessionsRef.current = acpSessions.sessions;
  onApplyAcpLayoutsRef.current = acpSessions.updateSessionLayoutsBatch;
  onCanvasDeletedRef.current = acpSessions.removeSessionsForCanvas;
  deliverPreviewAcpRouteRef.current = async (dispatch) =>
    acpSessions.sendRoutedPrompt(
      dispatch.targetSessionId,
      dispatch.renderedPrompt,
      dispatch.ruleName,
    );

  const acpFocus = useAcpFocusNavigation({
    sessions: acpSessions.sessions,
    focusSessionId: acpSessions.focusSessionId,
    setFocusSessionId: acpSessions.setFocusSessionId,
    removeSessionsForCanvas: acpSessions.removeSessionsForCanvas,
    canvases: canvas.canvases,
    activeCanvasId: desktop.activeCanvasId,
    resolvedLocale: desktop.resolvedLocale,
    onSwitchCanvas: canvas.handleSwitchCanvas,
    onCenterOnBox: canvas.handleCenterOnBox,
    onFitBoxesToView: canvas.handleFitBoxesToView,
  });

  const bus = useBusEvents({
    activeThemeRef: desktop.activeThemeRef,
    resolvedLocale: desktop.resolvedLocale,
    windowHiddenRef: desktop.windowHiddenRef,
    onWindowHiddenRef,
    bundlesRef: canvas.bundlesRef,
    statesRef: canvas.statesRef,
    configsRef: canvas.configsRef,
    setStates: canvas.setStates,
    persistWidgetState: canvas.persistWidgetState,
    cancelPendingWidgetState: canvas.cancelPendingWidgetState,
    desktopSettingsRef: desktop.desktopSettingsRef,
    canvasSyncRef: desktop.canvasSyncRef,
    applyDesktopSettings: desktop.applyDesktopSettings,
    commitDesktopSettingsState: desktop.commitDesktopSettingsState,
    refreshDesktopState: desktop.refreshDesktopState,
    hydrateCanvasViewports: canvas.hydrateCanvasViewports,
    refreshSecretKeys: canvas.refreshSecretKeys,
    loadCanvases: canvas.loadCanvases,
    loadWidgets: canvas.loadWidgets,
    loadAcpSessions: acpSessions.loadSessions,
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
    evaluatePreviewNotificationEvents: notifications.evaluatePreviewEvents,
    setNativeWindowHidden: desktop.setNativeWindowHidden,
    setDocumentHidden: desktop.setDocumentHidden,
    setLowPower: desktop.setLowPower,
    setHotkeyRegistered: desktop.setHotkeyRegistered,
    setHotkeyError: desktop.setHotkeyError,
    setEdgeHotkeys: desktop.setEdgeHotkeys,
    setActiveEdge: desktop.setActiveEdge,
    setSettingsOpen,
    dispatchEventsRef,
    lastEventsRef,
    recentTopicEventsRef,
    showToast,
  });
  runtimeRef.current = bus.runtime;
  emitPulseEventsRef.current = bus.emitPulseEvents;

  const updater = useAppUpdater({
    desktopSettings: desktop.desktopSettings,
    resolvedLocale: desktop.resolvedLocale,
    acpSessions: acpSessions.sessions,
    acpRuntimeById: acpSessions.runtimeById,
    drawerSession: acpSessions.drawerSession,
    onUpdateDesktopSettings: desktop.handleUpdateDesktopSettings,
    showToast,
  });

  const graphFork = useArtifactGraphFork({
    activeCanvasId: desktop.activeCanvasId,
    defaultEngine: agent.agentPref.selectedId,
    defaultCwd: acpSessions.defaultCwd,
    bundlesRef: canvas.bundlesRef,
    statesRef: canvas.statesRef,
    onUpdateWidgetState: canvas.handleUpdateWidgetState,
    onCreateAcpSessionCard: acpSessions.createSessionCard,
    onSendAcpPrompt: (sid, text) => acpSessions.sendPrompt(sid, text),
    onReloadWidgets: () => canvas.loadWidgets(),
    onReloadAcpSessions: acpSessions.loadSessions,
    showToast,
  });

  const toggleSettings = useCallback(() => {
    setSettingsOpen((prev) => !prev);
  }, []);

  useAppKeyboardShortcuts({
    canvasesRef: canvas.canvasesRef,
    activeCanvasIdRef: desktop.activeCanvasIdRef,
    onSwitchCanvas: canvas.handleSwitchCanvas,
    onFitToView: canvas.handleFitToView,
    onToggleAcpDrawer: agent.toggleAcpDrawer,
    onToggleSettings: toggleSettings,
  });

  const openSettingsAt = useCallback(
    (tab: SettingsTab) => {
      notifications.closeNotificationCenter();
      setSettingsTab(tab);
      setSettingsOpen(true);
      if (tab === 'notifications') {
        void notifications.refreshNotificationData();
      }
    },
    [notifications],
  );

  const handleChangeLocalePreference = useCallback(
    (locale: typeof desktop.localePreference) => {
      void desktop.handleUpdateDesktopSettings((prev) => ({ ...prev, locale }));
    },
    [desktop.handleUpdateDesktopSettings],
  );

  return (
    <I18nProvider
      localePreference={desktop.localePreference}
      resolvedLocale={desktop.resolvedLocale}
      onChangeLocalePreference={handleChangeLocalePreference}
    >
      <DeveloperModeContext.Provider value={developerMode}>
        <div
          className={`app-shell ${desktop.desktopSettings.framelessGlass ? 'glass-mode' : ''} ${
            desktop.activeEdge ? `edge-drawer-mode edge-drawer-${desktop.activeEdge}` : ''
          }`}
          data-edge-mode={desktop.activeEdge ?? 'standard'}
          data-developer-mode={developerMode ? 'true' : 'false'}
        >
          <AppHudHeader
            desktop={desktop}
            edgeSummon={edgeSummon}
            hitl={hitl}
            agent={agent}
            notifications={notifications}
            updater={updater}
            toast={toast}
            detailsExpanded={detailsExpanded}
            onToggleDetails={() => setDetailsExpanded((prev) => !prev)}
            onDismissToast={dismissToast}
            onOpenSettings={openSettingsAt}
            onShowToast={showToast}
          />

          <CanvasWorkspace
            desktop={desktop}
            canvas={canvas}
            edgeSummon={edgeSummon}
            agent={agent}
            notifications={notifications}
            bus={bus}
            cardAi={cardAi}
            acpSessions={acpSessions}
            activeCanvasDisplayName={activeCanvasDisplayName}
            focusSelectRequest={acpFocus.focusSelectRequest}
            onFocusParentAcpSession={acpFocus.handleFocusParentAcpSession}
            onFocusAcpFamily={acpFocus.handleFocusAcpFamily}
            onOpenArtifactFocus={setFocusArtifactWidgetId}
            onRequestGraphFork={graphFork.openForkModal}
          />

          <AppModals
            desktop={desktop}
            canvas={canvas}
            edgeSummon={edgeSummon}
            hitl={hitl}
            notifications={notifications}
            agent={agent}
            acpSessions={acpSessions}
            bus={bus}
            updater={updater}
            confirmDialog={confirmDialog}
            activeCanvasDisplayName={activeCanvasDisplayName}
            focusAcpSession={acpFocus.focusAcpSession}
            focusAcpParentInfo={acpFocus.focusAcpParentInfo}
            focusAcpChildCount={acpFocus.focusAcpChildCount}
            focusArtifactWidgetId={focusArtifactWidgetId}
            onCloseArtifactFocus={() => setFocusArtifactWidgetId(null)}
            graphFork={graphFork}
            onRequestGraphFork={graphFork.openForkModal}
            onFocusParentAcpSession={acpFocus.handleFocusParentAcpSession}
            settingsOpen={settingsOpen}
            settingsTab={settingsTab}
            onSetSettingsOpen={setSettingsOpen}
            onSetSettingsTab={setSettingsTab}
            onOpenSettingsAt={openSettingsAt}
            developerMode={developerMode}
            onToggleDeveloperMode={handleToggleDeveloperMode}
            onShowToast={showToast}
          />
        </div>
      </DeveloperModeContext.Provider>
    </I18nProvider>
  );
};
