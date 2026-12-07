import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  collectFamilyRenderedBoxes,
  countActiveChildSessions,
  resolveParentCardInfo,
  type ParentCardResolution,
} from './canvas-runtime/acpLineage';
import { computeAcpCardRenderedBox } from './canvas-runtime/cardGeometry';
import { loadPreviewCanvases } from './canvas-runtime/browserPreview';
import { isBlockedUiOverlayTarget } from './canvas-runtime/canvasInteraction';
import {
  isEditableTarget,
  isFitToViewShortcut,
  parseCanvasShortcut,
  resolveCanvasFromShortcut,
} from './canvas-runtime/canvasShortcuts';
import { AcpDrawer } from './components/AcpDrawer';
import { AcpFocusModal } from './components/AcpFocusModal';
import { ActionConfirmModal } from './components/ActionConfirmModal';
import { BottomDock } from './components/BottomDock';
import { ConfirmModal } from './components/ConfirmModal';
import { EdgeDrawerResizeHandle } from './components/EdgeDrawerResizeHandle';
import { FramelessTitleBar } from './components/FramelessTitleBar';
import { HitlTray } from './components/HitlTray';
import { HudToast } from './components/HudToast';
import { HybridCanvas } from './components/HybridCanvas';
import { SettingsModal, type SettingsTab } from './components/SettingsModal';
import { WidgetConfigModal } from './components/WidgetConfigModal';
import type {
  AcpRouteDispatchEvent,
  AcpSessionCardRecord,
  ActionSpec,
  BusEvent,
  CanvasLayoutItem,
  EdgeDirection,
  WidgetBundleDto,
} from './generated/protocol';
import { useAgentSession } from './hooks/useAgentSession';
import { useAcpSessions } from './hooks/useAcpSessions';
import { useBusEvents } from './hooks/useBusEvents';
import type { FocusSelectRequest } from './hooks/useCanvasGestures';
import { useCanvasState } from './hooks/useCanvasState';
import { useCardAiActions } from './hooks/useCardAiActions';
import { useConfirmDialog } from './hooks/useConfirmDialog';
import { isTauriRuntime, useDesktopSettings } from './hooks/useDesktopSettings';
import { useEdgeSummon } from './hooks/useEdgeSummon';
import { isHotkeyRecordingActive } from './hooks/useHotkeyRecorder';
import { useHitlInbox } from './hooks/useHitlInbox';
import { useNotifications, type PreviewAcpRouteDeliveryResult } from './hooks/useNotifications';
import { getDictionary, I18nProvider, resolveCanvasDisplayName } from './i18n';
import { useToast } from './hooks/useToast';
import { getEdgeDirectionMeta } from './theme/desktopConfig';
import {
  DeveloperModeContext,
  loadDeveloperMode,
  saveDeveloperMode,
} from './theme/developerMode';

const EMPTY_WIDGET_CONFIG: Record<string, unknown> = {};

export interface AppProps {
  initialActiveEdge?: EdgeDirection | null;
  initialFramelessGlass?: boolean;
}

export function getHudDragRegion(activeEdge: EdgeDirection | null): 'deep' | 'false' {
  return activeEdge ? 'false' : 'deep';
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
  const focusSelectSeqRef = useRef(0);
  const [focusSelectRequest, setFocusSelectRequest] = useState<FocusSelectRequest | null>(null);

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

  const hitl = useHitlInbox({ showToast });

  const notifications = useNotifications({
    activeThemeRef: desktop.activeThemeRef,
    bundlesRef: canvas.bundlesRef,
    recentTopicEventsRef,
    emitPulseEventsRef,
    deliverPreviewAcpRouteRef,
    onSummonEdge: edgeSummon.handleSummonEdge,
    setConfigTargetId: canvas.setConfigTargetId,
    setSettingsTab,
    setSettingsOpen,
    showToast,
  });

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

  const focusAcpSession = useMemo(
    () =>
      acpSessions.focusSessionId
        ? acpSessions.sessions.find((s) => s.sessionId === acpSessions.focusSessionId) ?? null
        : null,
    [acpSessions.focusSessionId, acpSessions.sessions],
  );

  const focusAcpParentInfo = useMemo(
    () =>
      focusAcpSession
        ? resolveParentCardInfo(
            focusAcpSession,
            acpSessions.sessions,
            canvas.canvases,
            desktop.activeCanvasId,
            desktop.resolvedLocale,
          )
        : null,
    [
      acpSessions.sessions,
      canvas.canvases,
      desktop.activeCanvasId,
      desktop.resolvedLocale,
      focusAcpSession,
    ],
  );

  const focusAcpChildCount = useMemo(() => {
    if (!focusAcpSession) return 0;
    return countActiveChildSessions(acpSessions.sessions).get(focusAcpSession.sessionId) ?? 0;
  }, [acpSessions.sessions, focusAcpSession]);

  const handleFocusParentAcpSession = useCallback(
    async (info: ParentCardResolution) => {
      if (!info.clickable || !info.parentSession) return;
      const target = info.parentSession;
      if (acpSessions.focusSessionId) {
        acpSessions.setFocusSessionId(null);
      }
      const targetCanvasId = target.canvasId || 'default';
      if (targetCanvasId !== desktop.activeCanvasId) {
        await canvas.handleSwitchCanvas(targetCanvasId);
      }
      canvas.handleCenterOnBox(computeAcpCardRenderedBox(target), undefined, targetCanvasId);
      focusSelectSeqRef.current += 1;
      setFocusSelectRequest({ cardId: target.sessionId, seq: focusSelectSeqRef.current });
    },
    [acpSessions, canvas, desktop.activeCanvasId],
  );

  const handleFocusAcpFamily = useCallback(
    (parentSessionId: string) => {
      const familyBoxes = collectFamilyRenderedBoxes(
        parentSessionId,
        acpSessions.sessions,
        desktop.activeCanvasId,
        computeAcpCardRenderedBox,
      );
      if (familyBoxes.length > 0) {
        canvas.handleFitBoxesToView(familyBoxes, undefined, desktop.activeCanvasId);
        focusSelectSeqRef.current += 1;
        setFocusSelectRequest({ cardId: parentSessionId, seq: focusSelectSeqRef.current });
      }
    },
    [acpSessions.sessions, canvas, desktop.activeCanvasId],
  );

  useEffect(() => {
    if (canvas.canvases.length === 0) return;
    const validIds = new Set(canvas.canvases.map((c) => c.id));
    for (const session of acpSessions.sessions) {
      if (session.visible && session.archivedAt == null && !validIds.has(session.canvasId)) {
        acpSessions.removeSessionsForCanvas(session.canvasId);
      }
    }
  }, [canvas.canvases, acpSessions.sessions, acpSessions.removeSessionsForCanvas]);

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

  const handleSwitchCanvasRef = useRef(canvas.handleSwitchCanvas);
  handleSwitchCanvasRef.current = canvas.handleSwitchCanvas;
  const handleFitToViewRef = useRef(canvas.handleFitToView);
  handleFitToViewRef.current = canvas.handleFitToView;
  const toggleAcpDrawerRef = useRef(agent.toggleAcpDrawer);
  toggleAcpDrawerRef.current = agent.toggleAcpDrawer;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isHotkeyRecordingActive()) {
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        toggleAcpDrawerRef.current();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === ',') {
        e.preventDefault();
        setSettingsOpen((prev) => !prev);
        return;
      }

      if (isFitToViewShortcut(e)) {
        const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
        if (
          isEditableTarget(e.target) ||
          isEditableTarget(activeEl) ||
          isBlockedUiOverlayTarget(e.target) ||
          (typeof document !== 'undefined' && document.querySelector('.modal-backdrop') !== null)
        ) {
          return;
        }
        e.preventDefault();
        handleFitToViewRef.current();
        return;
      }

      const action = parseCanvasShortcut(e);
      if (action) {
        const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
        if (isEditableTarget(e.target) || isEditableTarget(activeEl)) {
          return;
        }
        e.preventDefault();
        const target = resolveCanvasFromShortcut(
          canvas.canvasesRef.current,
          desktop.activeCanvasIdRef.current,
          action,
        );
        if (target && target.id !== desktop.activeCanvasIdRef.current) {
          void handleSwitchCanvasRef.current(target.id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canvas.canvasesRef, desktop.activeCanvasIdRef]);

  const hudDragRegion = getHudDragRegion(desktop.activeEdge);
  const dict = getDictionary(desktop.resolvedLocale);
  const activeEdgeMeta = desktop.activeEdge
    ? getEdgeDirectionMeta(desktop.activeEdge, desktop.resolvedLocale)
    : null;

  const openSettingsAt = (tab: SettingsTab) => {
    setSettingsTab(tab);
    setSettingsOpen(true);
    if (tab === 'notifications') {
      void notifications.refreshNotificationData();
    }
  };

  return (
    <I18nProvider
      localePreference={desktop.localePreference}
      resolvedLocale={desktop.resolvedLocale}
      onChangeLocalePreference={(locale) =>
        void desktop.handleUpdateDesktopSettings((prev) => ({ ...prev, locale }))
      }
    >
      <DeveloperModeContext.Provider value={developerMode}>
        <div
          className={`app-shell ${desktop.desktopSettings.framelessGlass ? 'glass-mode' : ''} ${
            desktop.activeEdge ? `edge-drawer-mode edge-drawer-${desktop.activeEdge}` : ''
          }`}
          data-edge-mode={desktop.activeEdge ?? 'standard'}
          data-developer-mode={developerMode ? 'true' : 'false'}
        >
      {desktop.desktopSettings.framelessGlass && (
        <FramelessTitleBar
          closeToTray={desktop.desktopSettings.closeToTray}
          edgeLocked={desktop.activeEdge !== null}
          onExitFrameless={() =>
            void desktop.handleUpdateDesktopSettings((prev) => ({ ...prev, framelessGlass: false }))
          }
          onFeedback={(message) => showToast(message)}
        />
      )}

      <header className="hud-dock hud-dock-minimal" data-tauri-drag-region={hudDragRegion}>
        <div className="hud-left" data-tauri-drag-region={hudDragRegion}>
          <span className="hud-brand-mark" />
          <span className="hud-brand">Pulse Hub</span>
          {desktop.activeEdge && activeEdgeMeta && (
            <button
              type="button"
              className="hud-status-pill"
              data-tauri-drag-region="false"
              onClick={() => void edgeSummon.handleSummonEdge(null)}
              title={dict.hud.restoreFromEdgeTitle}
            >
              <span>{activeEdgeMeta.glyph}</span>
              <span>
                {desktop.resolvedLocale === 'zh-CN'
                  ? `${activeEdgeMeta.shortLabel}${dict.hud.edgeSuffix}`
                  : `${activeEdgeMeta.shortLabel} ${dict.hud.edgeSuffix}`}
              </span>
              <span>{dict.hud.restoreHint}</span>
            </button>
          )}
        </div>

        <nav className="hud-actions">
          <button
            type="button"
            data-testid="hud-hitl-trigger"
            className={`dock-btn hitl-hud-btn ${hitl.hitlTrayOpen ? 'active' : ''} ${
              hitl.hitlSnapshot.hasAttention
                ? 'is-attention'
                : hitl.hitlSnapshot.pendingAskCount > 0
                  ? 'has-pending'
                  : ''
            }`}
            data-tauri-drag-region="false"
            onClick={() => hitl.setHitlTrayOpen((prev) => !prev)}
            title={dict.hud.openHitlTitle}
          >
            {hitl.hitlSnapshot.hasAttention && (
              <span className="hitl-hud-pulse-dot" aria-hidden="true" />
            )}
            <span>{dict.hud.hitlLabel}</span>
            {hitl.hitlSnapshot.totalCount > 0 && (
              <span className="hitl-hud-count" data-testid="hud-hitl-count">
                {hitl.hitlSnapshot.pendingAskCount > 0
                  ? hitl.hitlSnapshot.pendingAskCount
                  : hitl.hitlSnapshot.ephemeralCards.length}
              </span>
            )}
          </button>
          <button
            type="button"
            data-testid="hud-agent-trigger"
            className={`dock-btn dock-btn-primary ${agent.acpOpen ? 'active' : ''}`}
            data-tauri-drag-region="false"
            onClick={agent.toggleAcpDrawer}
            title={dict.hud.summonAgentTitle}
          >
            Agent <kbd>⌘K</kbd>
          </button>
          <button
            type="button"
            data-testid="hud-settings-trigger"
            className="dock-btn"
            data-tauri-drag-region="false"
            onClick={() => openSettingsAt('appearance')}
            title={dict.hud.openSettingsTitle}
          >
            {dict.hud.settingsLabel}
            {notifications.unreadNotificationCount > 0 && (
              <span
                className="dock-alert-badge"
                title={dict.hud.unreadRemindersTitle(notifications.unreadNotificationCount)}
              >
                {notifications.unreadNotificationCount}
              </span>
            )}
          </button>
        </nav>
      </header>

      <div className="hud-top-status-strip">
        <button
          type="button"
          data-testid="hud-pause-routing-btn"
          className={`hud-status-pill hud-routing-pill ${
            notifications.notificationSettings.autoRoutingPaused ? 'is-paused' : ''
          }`}
          aria-pressed={Boolean(notifications.notificationSettings.autoRoutingPaused)}
          onClick={() => void notifications.handleToggleAutoRoutingPaused()}
          title={
            notifications.notificationSettings.autoRoutingPaused
              ? dict.hud.routingPausedTitle
              : dict.hud.routingPauseTitle
          }
        >
          <span>{notifications.notificationSettings.autoRoutingPaused ? '⏸' : '⚡'}</span>
          <span className="hud-routing-pill-label">
            {notifications.notificationSettings.autoRoutingPaused
              ? dict.hud.routingPausedLabel
              : dict.hud.routingPauseLabel}
          </span>
        </button>
      </div>

      <HudToast
        toast={toast}
        detailsExpanded={detailsExpanded}
        onToggleDetails={() => setDetailsExpanded((prev) => !prev)}
        onDismiss={dismissToast}
      />

      <HybridCanvas
        activeCanvasId={desktop.activeCanvasId}
        activeCanvasName={activeCanvasDisplayName}
        canvases={canvas.canvases}
        activeEdge={desktop.activeEdge}
        edgeAutoAdapt={edgeSummon.activeEdgeAutoAdapt}
        acpDrawerOpen={agent.acpOpen}
        bundles={canvas.bundles}
        acpSessions={acpSessions.sessions}
        acpRuntimeById={acpSessions.runtimeById}
        states={canvas.states}
        configs={canvas.configs}
        secretKeySet={canvas.secretKeySet}
        tokens={desktop.activeTheme}
        viewport={canvas.viewport}
        viewportAnimating={canvas.viewportAnimating}
        marqueeMode={canvas.marqueeMode}
        spaceHeld={canvas.spaceHeld}
        windowHidden={desktop.windowHidden}
        lowPower={desktop.lowPower}
        pulseSignal={notifications.pulseSignal}
        highlightedWidgets={notifications.highlightedWidgets}
        pulseEvents={bus.pulseFeed}
        pulseTopologyEnabled={bus.pulseTopologyEnabled}
        runningActionKey={canvas.runningActionKey}
        lastActionOutcome={canvas.lastActionOutcome}
        aiRunsByWidget={cardAi.runsByWidget}
        lastAdoptedAiAction={cardAi.lastAdoptedAiAction}
        onCancelAiAction={(id) => void cardAi.cancelAiAction(id)}
        onCopyAiResult={(id) => void cardAi.copyAiResult(id)}
        onAdoptAiResult={(id) => void cardAi.adoptAiResult(id)}
        onDismissAiResult={cardAi.dismissAiResult}
        onViewportChange={canvas.setViewport}
        onEdgeAdaptViewportSync={canvas.handleEdgeAdaptViewportSync}
        onChangeMarqueeMode={canvas.setMarqueeMode}
        onSpaceHeldChange={canvas.setSpaceHeld}
        onSelectionCountChange={canvas.setSelectedCount}
        onLayoutChange={canvas.handleLayoutChange}
        onBatchLayoutChange={canvas.handleBatchLayoutChange}
        onUpdateWidgetState={canvas.handleUpdateWidgetState}
        onOpenConfig={(bundle) => canvas.setConfigTargetId(bundle.package.manifest.id)}
        onOpenWidgetNotifications={notifications.handleOpenNotificationsForWidget}
        onDismissWidgetHighlight={notifications.handleDismissWidgetHighlight}
        onTriggerAction={canvas.handleTriggerAction}
        onTriggerActionById={canvas.handleTriggerActionById}
        onSandboxStateUpdate={canvas.handleSandboxStateUpdate}
        onRemixWidget={agent.handleRemixWidget}
        onRemoveFromCanvas={(id) => void canvas.handleRemoveFromCanvas(id)}
        onExportWidget={(id) => void canvas.handleExportWidget(id)}
        onDeleteWidget={(id) => void canvas.handleDeleteWidget(id)}
        onAcpLayoutChange={(item, opts) =>
          acpSessions.updateSessionLayout(item, Boolean(opts?.persist))
        }
        onAcpBatchLayoutChange={(items, opts) =>
          acpSessions.updateSessionLayoutsBatch(items, Boolean(opts?.persist))
        }
        onOpenAcpFocus={(sid) => acpSessions.setFocusSessionId(sid)}
        onFocusParentAcpSession={(info) => void handleFocusParentAcpSession(info)}
        onFocusAcpFamily={handleFocusAcpFamily}
        focusSelectRequest={focusSelectRequest}
        onDeleteAcpSession={(sid) => void acpSessions.archiveSessionCard(sid)}
        onSendAcpPrompt={(sid, text) => void acpSessions.sendPrompt(sid, text)}
        onCancelAcpTurn={(sid) => void acpSessions.cancelTurn(sid)}
        onRespondAcpPermission={(sid, reqId, decision) =>
          void acpSessions.respondPermission(sid, reqId, decision)
        }
        onChangeAcpModel={(sid, modelId) => void acpSessions.setSessionModel(sid, modelId)}
        onChangeAcpPermissionMode={(sid, mode) =>
          void acpSessions.setSessionPermissionMode(sid, mode)
        }
        onRunAcpQueuedPrompt={(sid, idx) => void acpSessions.runQueuedPrompt(sid, idx)}
        onRemoveAcpQueuedPrompt={acpSessions.removeQueuedPrompt}
        onRequestUnhide={desktop.markWindowVisibleFromFrontend}
      />

      <WidgetConfigModal
        bundle={canvas.configBundle}
        currentConfig={
          canvas.configBundle
            ? canvas.configs[canvas.configBundle.package.manifest.id] ?? EMPTY_WIDGET_CONFIG
            : EMPTY_WIDGET_CONFIG
        }
        allowAiRead={
          canvas.configBundle
            ? (canvas.configBundle.allowAiRead ??
              canvas.configBundle.package.manifest.allowAiRead ??
              true)
            : true
        }
        secretKeys={canvas.secretKeys}
        saving={canvas.savingConfig}
        notificationRules={notifications.notificationRules}
        onCreateSecret={canvas.handleCreateSecret}
        onSave={canvas.handleSaveWidgetConfig}
        onToggleAiRead={canvas.handleToggleWidgetAiRead}
        onOpenNotificationsForWidget={notifications.handleOpenNotificationsForWidget}
        onEnableNotificationPreset={notifications.handleEnableNotificationPreset}
        onClose={() => canvas.setConfigTargetId(null)}
      />

      <ActionConfirmModal
        pending={canvas.pendingAction}
        busy={
          canvas.pendingAction !== null &&
          canvas.runningActionKey ===
            `${canvas.pendingAction.bundle.package.manifest.id}:${canvas.pendingAction.action.id}`
        }
        onConfirm={(pending) =>
          canvas.executeWidgetAction(pending.bundle, pending.action, true, pending.payload)
        }
        onCancel={() => {
          if (canvas.pendingAction) {
            canvas.actionOutcomeSeqRef.current += 1;
            canvas.setLastActionOutcome({
              seq: canvas.actionOutcomeSeqRef.current,
              widgetId: canvas.pendingAction.bundle.package.manifest.id,
              actionId: canvas.pendingAction.action.id,
              ok: false,
              error: 'cancelled',
            });
          }
          canvas.setPendingAction(null);
        }}
      />

      <EdgeDrawerResizeHandle
        activeEdge={desktop.activeEdge}
        currentSizePercent={edgeSummon.activeEdgeSizePercent}
        onResizeFrame={edgeSummon.handleEdgeResizeFrame}
        onResizeCommit={edgeSummon.handleEdgeResizeCommit}
        onResizePercentStep={edgeSummon.handleEdgeResizePercentStep}
      />

      <BottomDock
        viewport={canvas.viewport}
        marqueeMode={canvas.marqueeMode}
        selectedCount={canvas.selectedCount}
        canvases={canvas.canvases}
        activeCanvasId={desktop.activeCanvasId}
        activeEdge={desktop.activeEdge}
        edgeAutoAdapt={edgeSummon.activeEdgeAutoAdapt}
        bundles={canvas.bundles}
        galleryBusyId={canvas.galleryBusyId}
        pulseTopologyEnabled={bus.pulseTopologyEnabled}
        onViewportChange={canvas.setViewport}
        onToggleMarqueeMode={() => canvas.setMarqueeMode((prev) => !prev)}
        onResetViewport={canvas.handleResetViewport}
        onFitToView={() => canvas.handleFitToView()}
        onAutoLayout={(s) => void canvas.handleAutoLayout(s)}
        onTogglePulseTopology={() =>
          bus.handleSetPulseTopologyEnabled(!bus.pulseTopologyEnabledRef.current)
        }
        onSelectCanvas={(id) => void canvas.handleSwitchCanvas(id)}
        onCreateCanvas={(name) => void canvas.handleCreateCanvas(name)}
        onRenameCanvas={(id, name) => void canvas.handleRenameCanvas(id, name)}
        onDeleteCanvas={(id) => void canvas.handleDeleteCanvas(id)}
        onAddWidgetToCanvas={(id) => void canvas.handleAddWidgetToCanvas(id)}
        onRemoveWidgetFromCanvas={(id) => void canvas.handleRemoveFromCanvas(id)}
        onInstallBuiltinWidget={canvas.handleInstallBuiltinWidget}
        onInstallAllBuiltinWidgets={canvas.handleInstallAllBuiltinWidgets}
        agents={agent.agents}
        defaultAcpCwd={acpSessions.defaultCwd}
        defaultAcpPermissionMode={desktop.desktopSettings.defaultAcpPermissionMode}
        recentAcpCwds={acpSessions.recentCwds}
        archivedAcpSessions={acpSessions.archivedSessions}
        creatingAcpSession={acpSessions.creatingSession}
        onCreateAcpSessionCard={acpSessions.createSessionCard}
        onPickAcpDirectory={acpSessions.pickDirectory}
        onRemoveRecentAcpCwd={(dir) => void acpSessions.removeRecentCwd(dir)}
        onRestoreAcpSession={async (sid) => {
          const restored = await acpSessions.restoreSessionCard(
            sid,
            canvas.canvases.map((c) => c.id),
          );
          if (restored && restored.canvasId !== desktop.activeCanvasId) {
            await canvas.handleSwitchCanvas(restored.canvasId);
          }
          return restored;
        }}
        onDeleteArchivedAcpSession={(sid) => void acpSessions.deleteArchivedSession(sid)}
      />

      <AcpFocusModal
        session={focusAcpSession}
        runtime={
          focusAcpSession
            ? acpSessions.runtimeById[focusAcpSession.sessionId] ?? null
            : null
        }
        activeCanvasId={desktop.activeCanvasId}
        activeCanvasName={activeCanvasDisplayName}
        parentInfo={focusAcpParentInfo}
        childCount={focusAcpChildCount}
        onFocusParentSession={(info) => void handleFocusParentAcpSession(info)}
        onClose={() => acpSessions.setFocusSessionId(null)}
        onSendPrompt={(sid, text) => void acpSessions.sendPrompt(sid, text)}
        onCancelTurn={(sid) => void acpSessions.cancelTurn(sid)}
        onRespondPermission={(sid, reqId, decision) =>
          void acpSessions.respondPermission(sid, reqId, decision)
        }
        onChangeModel={(sid, modelId) => void acpSessions.setSessionModel(sid, modelId)}
        onChangePermissionMode={(sid, mode) =>
          void acpSessions.setSessionPermissionMode(sid, mode)
        }
        onRunQueuedPrompt={(sid, idx) => void acpSessions.runQueuedPrompt(sid, idx)}
        onRemoveQueuedPrompt={acpSessions.removeQueuedPrompt}
      />

      <HitlTray
        open={hitl.hitlTrayOpen}
        acpOpen={agent.acpOpen}
        snapshot={hitl.hitlSnapshot}
        busyId={hitl.hitlBusyId}
        onSubmitAsk={hitl.handleSubmitHitlAsk}
        onDismissPresent={hitl.handleDismissHitlPresent}
        onClose={() => hitl.setHitlTrayOpen(false)}
      />

      <AcpDrawer
        open={agent.acpOpen}
        runtime={bus.runtime}
        agents={agent.agents}
        agentPref={agent.agentPref}
        defaultPermissionMode={desktop.desktopSettings.defaultAcpPermissionMode}
        drawerSession={acpSessions.drawerSession}
        drawerRuntime={acpSessions.drawerRuntime}
        defaultCwd={acpSessions.defaultCwd}
        recentCwds={acpSessions.recentCwds}
        targetWidget={agent.targetWidget}
        activeCanvasId={desktop.activeCanvasId}
        activeCanvasName={activeCanvasDisplayName}
        acpSessions={acpSessions.sessions}
        onClearTarget={() => agent.setTargetWidget(null)}
        onChangeAgentPref={(next) => {
          agent.handleUpdateAgentPref(next);
          if (next.selectedId && next.selectedId !== agent.agentPref.selectedId) {
            void acpSessions.updateSessionConfig('acp-drawer', { engine: next.selectedId });
          }
        }}
        onSendPrompt={acpSessions.sendPrompt}
        onCancelTurn={acpSessions.cancelTurn}
        onRespondPermission={acpSessions.respondPermission}
        onChangeModel={acpSessions.setSessionModel}
        onChangePermissionMode={acpSessions.setSessionPermissionMode}
        onUpdateConfig={acpSessions.updateSessionConfig}
        onPickDirectory={acpSessions.pickDirectory}
        onRemoveRecentCwd={acpSessions.removeRecentCwd}
        onRunQueuedPrompt={acpSessions.runQueuedPrompt}
        onRemoveQueuedPrompt={acpSessions.removeQueuedPrompt}
        onResetSession={acpSessions.resetSession}
        onOpenSettings={() => openSettingsAt('agent')}
        onClose={() => {
          agent.setAcpOpen(false);
          agent.setTargetWidget(null);
        }}
      />

      <SettingsModal
        open={settingsOpen}
        tab={settingsTab}
        runtime={bus.runtime}
        activeTheme={desktop.activeTheme}
        desktopSettings={desktop.desktopSettings}
        hotkeyRegistered={desktop.hotkeyRegistered}
        hotkeyError={desktop.hotkeyError}
        edgeHotkeys={desktop.edgeHotkeys}
        edgeErrors={desktop.edgeErrors}
        activeEdge={desktop.activeEdge}
        canvases={canvas.canvases}
        agents={agent.agents}
        agentPref={agent.agentPref}
        installedWidgetIds={canvas.installedWidgetIds}
        galleryBusyId={canvas.galleryBusyId}
        bundles={canvas.bundles}
        acpSessions={acpSessions.sessions}
        notificationRules={notifications.notificationRules}
        notificationSettings={notifications.notificationSettings}
        notificationHistory={notifications.notificationHistory}
        acpRoutingHistory={notifications.acpRoutingHistory}
        busTopics={notifications.busTopics}
        osNotificationPermission={notifications.osNotificationPermission}
        notificationTopicFilter={notifications.notificationTopicFilter}
        onClearNotificationTopicFilter={() => notifications.setNotificationTopicFilter(null)}
        onSaveNotificationRule={notifications.handleSaveNotificationRule}
        onToggleNotificationRule={notifications.handleToggleNotificationRule}
        onDeleteNotificationRule={notifications.handleDeleteNotificationRule}
        onTestFireNotificationRule={notifications.handleTestFireNotificationRule}
        onUpdateNotificationSettings={notifications.handleUpdateNotificationSettings}
        onRequestOsNotificationPermission={notifications.handleRequestOsNotificationPermission}
        onSendTestOsNotification={notifications.handleSendTestOsNotification}
        onMarkNotificationHistoryRead={notifications.handleMarkNotificationHistoryRead}
        onClearNotificationHistory={notifications.handleClearNotificationHistory}
        onClearAcpRoutingHistory={notifications.handleClearAcpRoutingHistory}
        onRefreshNotificationData={notifications.refreshNotificationData}
        onFocusHighlightedWidget={notifications.handleFocusHighlightedWidget}
        pulseTopologyEnabled={bus.pulseTopologyEnabled}
        developerMode={developerMode}
        onToggleDeveloperMode={handleToggleDeveloperMode}
        onSelectTab={(nextTab) => {
          setSettingsTab(nextTab);
          if (nextTab === 'notifications') {
            void notifications.refreshNotificationData();
          }
        }}
        onSelectTheme={desktop.setThemeId}
        onTogglePulseTopology={bus.handleSetPulseTopologyEnabled}
        onUpdateDesktopSettings={desktop.handleUpdateDesktopSettings}
        onSummonEdge={(edge) => void edgeSummon.handleSummonEdge(edge)}
        onSwitchCanvas={(id) => void canvas.handleSwitchCanvas(id)}
        onCreateCanvas={(name) => void canvas.handleCreateCanvas(name)}
        onDeleteCanvas={(id) => void canvas.handleDeleteCanvas(id)}
        onToggleWindowVisibility={() => {
          if (isTauriRuntime()) {
            void invoke('toggle_window_visibility');
          }
        }}
        onChangeAgentPref={(next) => {
          agent.handleUpdateAgentPref(next);
          if (next.selectedId && next.selectedId !== agent.agentPref.selectedId) {
            void acpSessions.updateSessionConfig('acp-drawer', { engine: next.selectedId });
          }
        }}
        onDisconnectAgent={() => void agent.handleDisconnectAgent()}
        onPickDirectory={acpSessions.pickDirectory}
        onRecordRecentCwd={acpSessions.recordRecentCwd}
        onInstallBuiltinWidget={canvas.handleInstallBuiltinWidget}
        onInstallAllBuiltinWidgets={canvas.handleInstallAllBuiltinWidgets}
        onRemoveBuiltinWidget={canvas.handleRemoveBuiltinWidget}
        onWidgetInstalled={() => void canvas.loadWidgets()}
        onSecretsChanged={() => void canvas.refreshSecretKeys()}
        onSimulatePush={() => void bus.simulatePush()}
        onNotify={(msg) => showToast(msg)}
        onClose={() => setSettingsOpen(false)}
      />

      <ConfirmModal
        dialog={confirmDialog.dialog}
        busy={confirmDialog.busy}
        onConfirm={confirmDialog.handleConfirm}
        onCancel={confirmDialog.handleCancel}
      />
        </div>
      </DeveloperModeContext.Provider>
    </I18nProvider>
  );
};
