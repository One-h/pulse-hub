import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  agentHelpers,
  useAcpRuntimeStore,
  ZoneFeedAgentMenu,
  type CreateAcpSessionCardInput,
  type RunQueuedPromptOptions,
  type ZoneFeedMenuRequest,
} from '@features/agent';
import type { ParentCardResolution } from '@features/artifacts';
import {
  deriveMonitorFeedbackPillState,
  type MonitorFeedbackPillState,
} from '@features/notifications';
import {
  CanvasMinimap,
  resolveCardDescriptors,
  type AutoLayoutStrategy,
} from '@features/canvas';

type ProjectedMinimapCard = Parameters<
  React.ComponentProps<typeof CanvasMinimap>['onFocusOffscreenCard']
>[0];
type ZoneCardGeometry = Parameters<
  NonNullable<React.ComponentProps<typeof HybridCanvas>['onZoneDragCommit']>
>[1][number];
import {
  ACP_DRAWER_SESSION_ID,
  type AcpPermissionDecision,
  type AcpPermissionMode,
  type AcpPromptAttachment,
  type AcpSessionCardRecord,
  type CanvasLayoutItem,
  type CanvasZone,
  type CanvasZoneColor,
  type RenderedBox,
  type WidgetBundle,
  type WidgetPackage,
} from '@contracts';
import { defaultToAcpPermissionMode } from '@shared/config/desktopSettings';
import { getDictionary } from '@shared/i18n';
import { useCanvasWorkspace } from './canvasWorkspaceContext';
import { BottomDock } from './BottomDock';
import { EdgeDrawerResizeHandle } from '@features/desktop';
import { HybridCanvas } from './HybridCanvas';

export const CanvasWorkspace: React.FC = React.memo(function CanvasWorkspace() {
  const {
    desktop,
    canvas,
    canvasZones,
    selectedIdsRef,
    onSelectedIdsChange,
    edgeSummon,
    agent,
    notifications,
    bus,
    cardAi,
    acpSessions,
    acpFocus,
    graphFork,
    submitInlineComment,
    sessionCascade,
    batchArchive,
    minimap,
    locateWidget,
    revealWidget,
    timelineArtifactLocate,
    overlays,
    activeCanvasDisplayName,
  } = useCanvasWorkspace();

  const onFocusParentAcpSession = acpFocus.handleFocusParentAcpSession;
  const onFocusAcpFamily = acpFocus.handleFocusAcpFamily;
  const focusSelectRequest = acpFocus.focusSelectRequest;
  const composerFocusRequest = acpFocus.composerFocusRequest;
  const onOpenArtifactFocus = overlays.setFocusArtifactWidgetId;
  const onRequestGraphFork = graphFork.openForkModal;
  const { cancelAiAction, copyAiResult, adoptAiResult } = cardAi;
  const {
    setConfigTargetId,
    setMarqueeMode,
    handleRemoveFromCanvas,
    handleExportWidget,
    handleDeleteWidget,
    handleToggleArtifactFeedback,
    handlePauseArtifactLive,
    handleRefreshArtifactLive,
    handlePromoteArtifact,
    handleArchiveArtifact,
    handleFitToView,
    handleAutoLayout,
    handleGatherSessionArtifacts,
    handleSwitchCanvas,
    handleCreateCanvas,
    handleRenameCanvas,
    handleDeleteCanvas,
    handleRestoreArtifact,
    handleDeleteArchivedArtifact,
    handleClearArchivedArtifacts,
    artifactSourceStateByWidget,
    handleReloadArtifactFromSource,
    handleRevealArtifactSourceFile,
    handleExportArtifactFile,
  } = canvas;
  const { handleSetPulseTopologyEnabled, pulseTopologyEnabledRef } = bus;
  const {
    updateSessionLayout,
    updateSessionLayoutsBatch,
    setFocusSessionId,
    markSessionRead,
    updateSessionConfig,
    sendPrompt,
    cancelTurn,
    respondPermission,
    setSessionModel,
    setSessionThoughtLevel,
    setSessionPermissionMode,
    setSessionAutoDeliverArtifacts,
    setSessionObserverPaused,
    runQueuedPrompt,
    loadEarlierHistory,
  } = acpSessions;
  const { requestArchiveSession, requestDeleteSession } = sessionCascade;

  const handleCancelAiAction = useCallback(
    (id: string) => {
      void cancelAiAction(id);
    },
    [cancelAiAction],
  );
  const handleCopyAiResult = useCallback(
    (id: string) => {
      void copyAiResult(id);
    },
    [copyAiResult],
  );
  const handleAdoptAiResult = useCallback(
    (id: string) => {
      void adoptAiResult(id);
    },
    [adoptAiResult],
  );
  const handleOpenConfig = useCallback(
    (bundle: WidgetBundle) => {
      setConfigTargetId(bundle.package.manifest.id);
    },
    [setConfigTargetId],
  );
  const handleRemoveWidget = useCallback(
    (id: string) => {
      void handleRemoveFromCanvas(id);
    },
    [handleRemoveFromCanvas],
  );
  const handleExportWidgetSync = useCallback(
    (id: string) => {
      void handleExportWidget(id);
    },
    [handleExportWidget],
  );
  const handleDeleteWidgetSync = useCallback(
    (id: string) => {
      void handleDeleteWidget(id);
    },
    [handleDeleteWidget],
  );
  const handleAcpLayoutChange = useCallback(
    (item: CanvasLayoutItem, opts?: { persist?: boolean }) => {
      updateSessionLayout(item, Boolean(opts?.persist));
    },
    [updateSessionLayout],
  );
  const handleAcpBatchLayoutChange = useCallback(
    (items: CanvasLayoutItem[], opts?: { persist?: boolean }) => {
      updateSessionLayoutsBatch(items, Boolean(opts?.persist));
    },
    [updateSessionLayoutsBatch],
  );
  const handleOpenAcpFocus = useCallback(
    (sid: string) => {
      setFocusSessionId(sid);
    },
    [setFocusSessionId],
  );
  const handleRenameAcpSession = useCallback(
    (sid: string, nextTitle: string) => {
      void updateSessionConfig(sid, { title: nextTitle });
    },
    [updateSessionConfig],
  );
  const handleToggleFeedback = useCallback(
    (id: string, enabled: boolean) => {
      void handleToggleArtifactFeedback(id, enabled);
    },
    [handleToggleArtifactFeedback],
  );
  const handleLocateFeedbackSession = useCallback(
    (session: AcpSessionCardRecord) => {
      void acpFocus.handleLocateAcpSession(session, { openFocus: false });
    },
    [acpFocus],
  );
  const handlePauseLive = useCallback(
    (id: string) => {
      void handlePauseArtifactLive(id);
    },
    [handlePauseArtifactLive],
  );
  const handleRefreshLive = useCallback(
    (id: string) => {
      void handleRefreshArtifactLive(id);
    },
    [handleRefreshArtifactLive],
  );
  const handlePromoteLive = useCallback(
    (id: string) => {
      void handlePromoteArtifact(id);
    },
    [handlePromoteArtifact],
  );
  const handleArchiveArtifactSync = useCallback(
    (id: string) => {
      void handleArchiveArtifact(id);
    },
    [handleArchiveArtifact],
  );
  const handleReloadSourceSync = useCallback(
    (id: string) => {
      void handleReloadArtifactFromSource(id, { explicit: true });
    },
    [handleReloadArtifactFromSource],
  );
  const handleRevealSourceSync = useCallback(
    (id: string) => {
      void handleRevealArtifactSourceFile(id);
    },
    [handleRevealArtifactSourceFile],
  );
  const handleExportFileSync = useCallback(
    (id: string) => {
      void handleExportArtifactFile(id);
    },
    [handleExportArtifactFile],
  );
  const handleFocusParentAcp = useCallback(
    (info: ParentCardResolution) => {
      void onFocusParentAcpSession(info);
    },
    [onFocusParentAcpSession],
  );
  const handleArchiveAcpSession = useCallback(
    (sid: string) => {
      void requestArchiveSession(sid);
    },
    [requestArchiveSession],
  );
  const handleSendAcpPrompt = useCallback(
    (sid: string, text: string, attachments?: AcpPromptAttachment[], wireText?: string) => {
      void sendPrompt(
        sid,
        text,
        wireText || attachments
          ? {
              ...(wireText ? { wireText } : {}),
              ...(attachments ? { attachments } : {}),
            }
          : undefined,
      );
    },
    [sendPrompt],
  );
  const handleCancelAcpTurn = useCallback(
    (sid: string) => {
      void cancelTurn(sid);
    },
    [cancelTurn],
  );
  const handleRespondAcpPermission = useCallback(
    (sid: string, reqId: string, decision: AcpPermissionDecision) => {
      void respondPermission(sid, reqId, decision);
    },
    [respondPermission],
  );
  const handleChangeAcpModel = useCallback(
    (sid: string, modelId: string) => {
      void setSessionModel(sid, modelId);
    },
    [setSessionModel],
  );
  const handleChangeAcpThoughtLevel = useCallback(
    (sid: string, thoughtLevel: string) => {
      void setSessionThoughtLevel(sid, thoughtLevel);
    },
    [setSessionThoughtLevel],
  );
  const handleChangeAcpPermissionMode = useCallback(
    (sid: string, mode: AcpPermissionMode) => {
      void setSessionPermissionMode(sid, mode);
    },
    [setSessionPermissionMode],
  );
  const handleToggleAcpAutoDeliverArtifacts = useCallback(
    (sid: string, enabled: boolean) => {
      void setSessionAutoDeliverArtifacts(sid, enabled);
    },
    [setSessionAutoDeliverArtifacts],
  );
  const handleToggleAcpObserverPaused = useCallback(
    (sid: string, paused: boolean) => {
      void setSessionObserverPaused(sid, paused);
    },
    [setSessionObserverPaused],
  );
  const handleRunAcpQueuedPrompt = useCallback(
    (sid: string, idx: number, options?: RunQueuedPromptOptions) => {
      void runQueuedPrompt(sid, idx, options);
    },
    [runQueuedPrompt],
  );
  const handleLoadEarlierAcpHistory = useCallback(
    async (sid: string) => {
      await loadEarlierHistory(sid);
    },
    [loadEarlierHistory],
  );

  const handleCreateUserAcpSessionCard = useCallback(
    async (input: CreateAcpSessionCardInput) => {
      const created = await acpSessions.createSessionCard(input);
      if (created) {
        await acpFocus.handleLocateAcpSession(created, {
          onlyPanIfOutsideViewport: true,
          highlight: true,
          focusComposer: true,
        });
      }
      return created;
    },
    [acpFocus, acpSessions],
  );

  const handleRestoreUserAcpSession = useCallback(
    async (sid: string) => {
      const restored = await acpSessions.restoreSessionCard(
        sid,
        canvas.canvases.map((c) => c.id),
      );
      if (restored) {
        await acpFocus.handleLocateAcpSession(restored, {
          onlyPanIfOutsideViewport: true,
          highlight: true,
        });
      }
      return restored;
    },
    [acpFocus, acpSessions, canvas.canvases],
  );

  const handleAddUserWidgetToCanvas = useCallback(
    (id: string) => {
      void canvas.handleAddWidgetToCanvas(id).then((layout) => {
        if (layout) {
          revealWidget(id, layout);
        }
      });
    },
    [canvas, revealWidget],
  );

  const handleInstallUserBuiltinWidget = useCallback(
    async (pkg: WidgetPackage) => {
      await canvas.handleInstallBuiltinWidget(pkg);
    },
    [canvas],
  );

  const handleFocusOffscreenCard = useCallback(
    (card: ProjectedMinimapCard) => {
      if (card.kind === 'acp') {
        const target = acpSessions.sessions.find((s) => s.sessionId === card.id);
        if (target) {
          void acpFocus.handleLocateAcpSession(target);
          return;
        }
      } else {
        const bundle = canvas.bundles.find((b) => b.package.manifest.id === card.id);
        if (bundle?.layout) {
          void locateWidget({
            widgetId: card.id,
            canvasId: desktop.activeCanvasId,
            title: card.title,
            isCrossCanvas: false,
            fallbackLayout: bundle.layout,
          });
          return;
        }
      }
      canvas.handleCenterOnBox(card.box, undefined, desktop.activeCanvasId);
    },
    [acpFocus, acpSessions.sessions, canvas, desktop.activeCanvasId, locateWidget],
  );

  const monitorFeedbackPillByWidgetId = useMemo(() => {
    const map = new Map<string, MonitorFeedbackPillState>();
    const autoRoutingPaused = Boolean(notifications.notificationSettings.autoRoutingPaused);
    for (const bundle of canvas.bundles) {
      if (!bundle.package.manifest.artifact) continue;
      const pill = deriveMonitorFeedbackPillState({
        manifest: bundle.package.manifest,
        notificationRules: notifications.notificationRules,
        acpRoutingHistory: notifications.acpRoutingHistory,
        autoRoutingPaused,
        acpSessions: acpSessions.sessions,
        locale: desktop.resolvedLocale,
      });
      if (pill) {
        map.set(bundle.package.manifest.id, pill);
      }
    }
    return map;
  }, [
    acpSessions.sessions,
    canvas.bundles,
    desktop.resolvedLocale,
    notifications.acpRoutingHistory,
    notifications.notificationRules,
    notifications.notificationSettings.autoRoutingPaused,
  ]);

  const handleDiveInBox = useCallback(
    (box: RenderedBox) => {
      canvas.handleCenterOnBox(box, undefined, desktop.activeCanvasId, {
        minComfortScale: 1.0,
        maxComfortScale: 1.0,
      });
    },
    [canvas, desktop.activeCanvasId],
  );

  const handleDiveInZone = useCallback(
    (box: RenderedBox) => {
      canvas.handleFitBoxesToView([box], undefined, desktop.activeCanvasId);
    },
    [canvas, desktop.activeCanvasId],
  );

  const handleZoneDragCommit = useCallback(
    (zoneId: string, memberCards: readonly ZoneCardGeometry[], dx: number, dy: number) => {
      void canvasZones.commitZoneDragAndCards(zoneId, memberCards, dx, dy);
    },
    [canvasZones],
  );

  const handleZoneResizeCommit = useCallback(
    (zone: CanvasZone, rect: { x: number; y: number; w: number; h: number }) => {
      void canvasZones.upsertZone({
        ...zone,
        x: rect.x,
        y: rect.y,
        w: rect.w,
        h: rect.h,
      });
    },
    [canvasZones],
  );

  const handleRenameZone = useCallback(
    (zoneId: string, nextTitle: string) => {
      void canvasZones.renameZone(zoneId, nextTitle);
    },
    [canvasZones],
  );

  const handleSetZoneColor = useCallback(
    (zoneId: string, color: CanvasZoneColor) => {
      void canvasZones.setZoneColor(zoneId, color);
    },
    [canvasZones],
  );

  const handleArrangeZone = useCallback(
    (zoneId: string) => {
      void canvasZones.arrangeZone(zoneId);
    },
    [canvasZones],
  );

  const [zoneFeedMenu, setZoneFeedMenu] = useState<ZoneFeedMenuRequest | null>(null);
  const closeZoneFeedMenu = useCallback(() => setZoneFeedMenu(null), []);

  const handleFeedZoneDragStart = useCallback(
    (zoneId: string, e: React.DragEvent<HTMLButtonElement>) => {
      agentHelpers.writeContextDragData(e.dataTransfer, { kind: 'zone', id: zoneId });
    },
    [],
  );

  const handleFeedZoneToAgent = useCallback(
    (
      zoneId: string,
      anchorRect: { left: number; top: number; right: number; bottom: number },
    ) => {
      const cf = getDictionary(desktop.resolvedLocale).contextFeed;
      const resolved = agentHelpers.resolveZoneFeedMembers({
        zoneId,
        zones: canvasZones.zonesRef.current,
        bundles: canvas.bundlesRef.current,
        canvasId: desktop.activeCanvasId,
        locale: desktop.resolvedLocale,
      });
      if (!resolved) return;
      if (resolved.readableChips.length === 0) {
        if (resolved.blockedNames.length > 0) {
          overlays.showToast(
            cf.zoneAllBlockedWarning(resolved.zone.title, resolved.blockedNames.length),
            'info',
          );
        } else {
          overlays.showToast(cf.zoneEmptyWarning(resolved.zone.title), 'info');
        }
        return;
      }
      setZoneFeedMenu({
        zoneId: resolved.zone.id,
        zoneTitle: resolved.zone.title,
        readableCount: resolved.readableChips.length,
        blockedCount: resolved.blockedNames.length,
        anchorRect,
      });
    },
    [canvas.bundlesRef, canvasZones.zonesRef, desktop.activeCanvasId, desktop.resolvedLocale, overlays],
  );

  const preferredZoneFeedSessionId = useMemo(() => {
    if (!zoneFeedMenu) return null;
    for (const id of selectedIdsRef.current) {
      if (acpSessions.sessions.some((s) => s.sessionId === id && s.visible && s.archivedAt == null)) {
        return id;
      }
    }
    return acpSessions.focusSessionId;
  }, [acpSessions.focusSessionId, acpSessions.sessions, selectedIdsRef, zoneFeedMenu]);

  const handleSelectZoneFeedTarget = useCallback(
    async (targetSessionId: string | 'new') => {
      const activeReq = zoneFeedMenu;
      setZoneFeedMenu(null);
      if (!activeReq) return;

      const cf = getDictionary(desktop.resolvedLocale).contextFeed;
      const resolved = agentHelpers.resolveZoneFeedMembers({
        zoneId: activeReq.zoneId,
        zones: canvasZones.zonesRef.current,
        bundles: canvas.bundlesRef.current,
        canvasId: desktop.activeCanvasId,
        locale: desktop.resolvedLocale,
      });
      if (!resolved || resolved.readableChips.length === 0) {
        if (resolved && resolved.blockedNames.length > 0) {
          overlays.showToast(
            cf.zoneAllBlockedWarning(resolved.zone.title, resolved.blockedNames.length),
            'info',
          );
        } else {
          overlays.showToast(cf.zoneEmptyWarning(activeReq.zoneTitle), 'info');
        }
        return;
      }

      const mountChipsAndNotify = (sid: string) => {
        const res = agentHelpers.acpContextChipsStore.addChips(
          sid,
          resolved.readableChips,
          agentHelpers.MAX_CONTEXT_CHIPS_PER_SESSION,
        );
        if (resolved.blockedNames.length > 0) {
          agentHelpers.acpContextChipsStore.setSkippedNames(sid, [
            ...agentHelpers.acpContextChipsStore.getSkippedNames(sid),
            ...resolved.blockedNames,
          ]);
        }
        if (res.hitLimit) {
          overlays.showToast(
            cf.cardAttachedLimitToast(agentHelpers.MAX_CONTEXT_CHIPS_PER_SESSION),
            'info',
          );
        } else if (res.addedCount > 0 || resolved.blockedNames.length > 0) {
          overlays.showToast(
            cf.zoneAttachedToast(resolved.zone.title, res.addedCount, resolved.blockedNames.length),
            resolved.blockedNames.length > 0 ? 'info' : 'success',
          );
        } else {
          overlays.showToast(cf.zoneAttachedNoneToast(resolved.zone.title), 'info');
        }
      };

      if (targetSessionId === ACP_DRAWER_SESSION_ID) {
        agent.setTargetWidget(null);
        mountChipsAndNotify(ACP_DRAWER_SESSION_ID);
        agent.setAcpOpen(true);
        return;
      }

      if (targetSessionId === 'new') {
        const activeSpec = agentHelpers.resolveActiveAgentSpec(agent.agents, agent.agentPref);
        const engine = activeSpec?.id || agent.agentPref.selectedId || 'claude';
        const cwd = acpSessions.defaultCwd || '.';
        const created = await acpSessions.createSessionCard({
          engine,
          cwd,
          canvasId: desktop.activeCanvasId,
          permissionMode: defaultToAcpPermissionMode(
            desktop.desktopSettings.defaultAcpPermissionMode,
          ),
          autoDeliverArtifacts: Boolean(desktop.desktopSettings.autoDeliverCanvasArtifacts),
        });
        if (!created) return;
        mountChipsAndNotify(created.sessionId);
        void acpFocus.handleLocateAcpSession(created, {
          openFocus: false,
          onlyPanIfOutsideViewport: true,
          focusComposer: true,
        });
        return;
      }

      const existing = acpSessions.sessions.find((s) => s.sessionId === targetSessionId);
      if (!existing) return;
      mountChipsAndNotify(existing.sessionId);
      void acpFocus.handleLocateAcpSession(existing, {
        openFocus: false,
        onlyPanIfOutsideViewport: true,
        focusComposer: true,
      });
    },
    [acpFocus, acpSessions, agent, canvas.bundlesRef, canvasZones.zonesRef, desktop, overlays, zoneFeedMenu],
  );

  const handleSelectZoneFeedTargetSync = useCallback(
    (target: string | 'new') => {
      void handleSelectZoneFeedTarget(target);
    },
    [handleSelectZoneFeedTarget],
  );

  const handleToggleZoneCollapse = useCallback(
    (zoneId: string) => {
      void canvasZones.toggleZoneCollapsed(zoneId);
    },
    [canvasZones],
  );

  const handleDeleteZone = useCallback(
    (zoneId: string) => {
      void canvasZones.deleteZone(zoneId);
    },
    [canvasZones],
  );

  const handleCreateZoneFromSelection = useCallback(() => {
    void canvasZones.createZoneFromSelection();
  }, [canvasZones]);

  const handleCreateEmptyZone = useCallback(() => {
    void canvasZones.createEmptyZone();
  }, [canvasZones]);

  const handleToggleMarqueeMode = useCallback(() => {
    setMarqueeMode((prev) => !prev);
  }, [setMarqueeMode]);

  const handleDockFitToView = useCallback(() => {
    handleFitToView();
  }, [handleFitToView]);

  const handleDockAutoLayout = useCallback(
    (strategy: AutoLayoutStrategy, options?: { syncZones?: boolean }) => {
      void handleAutoLayout(strategy, options);
    },
    [handleAutoLayout],
  );

  const handleGatherSessionArtifactsSync = useCallback(
    (sessionId: string) => {
      void handleGatherSessionArtifacts(sessionId);
    },
    [handleGatherSessionArtifacts],
  );

  const handleTogglePulseTopology = useCallback(() => {
    handleSetPulseTopologyEnabled(!pulseTopologyEnabledRef.current);
  }, [handleSetPulseTopologyEnabled, pulseTopologyEnabledRef]);

  const handleDockSelectCanvas = useCallback(
    (id: string) => {
      void handleSwitchCanvas(id);
    },
    [handleSwitchCanvas],
  );

  const handleDockCreateCanvas = useCallback(
    (name: string) => {
      void handleCreateCanvas(name);
    },
    [handleCreateCanvas],
  );

  const handleDockRenameCanvas = useCallback(
    (id: string, name: string) => {
      void handleRenameCanvas(id, name);
    },
    [handleRenameCanvas],
  );

  const handleDockDeleteCanvas = useCallback(
    (id: string) => {
      void handleDeleteCanvas(id);
    },
    [handleDeleteCanvas],
  );

  const handleDockDeleteArchivedAcpSession = useCallback(
    (sid: string) => {
      void requestDeleteSession(sid);
    },
    [requestDeleteSession],
  );

  const handleDockRestoreArtifact = useCallback(
    (wid: string) => {
      return handleRestoreArtifact(wid);
    },
    [handleRestoreArtifact],
  );

  const handleDockDeleteArchivedArtifact = useCallback(
    (wid: string) => {
      return handleDeleteArchivedArtifact(wid);
    },
    [handleDeleteArchivedArtifact],
  );

  const handleDockClearArchivedArtifacts = useCallback(() => {
    return handleClearArchivedArtifacts();
  }, [handleClearArchivedArtifacts]);

  const isEdgeAdapted = Boolean(desktop.activeEdge && edgeSummon.activeEdgeAutoAdapt);
  const acpRuntimeStore = useAcpRuntimeStore();

  const minimapContextRef = useRef({
    canvasId: desktop.activeCanvasId,
    bundles: canvas.bundles,
    sessions: acpSessions.sessions,
    highlightedWidgets: notifications.highlightedWidgets,
    locale: desktop.resolvedLocale,
  });
  minimapContextRef.current = {
    canvasId: desktop.activeCanvasId,
    bundles: canvas.bundles,
    sessions: acpSessions.sessions,
    highlightedWidgets: notifications.highlightedWidgets,
    locale: desktop.resolvedLocale,
  };

  const getMinimapCards = useCallback(() => {
    const snap = minimapContextRef.current;
    return resolveCardDescriptors([...snap.bundles, ...snap.sessions], {
      canvasId: snap.canvasId,
      locale: snap.locale,
      highlightedIds: snap.highlightedWidgets,
      runtimeById: acpRuntimeStore?.getSnapshot(),
    });
  }, [acpRuntimeStore]);

  const subscribeMinimapInvalidation = useCallback(
    (onInvalidate: () => void) => {
      if (!acpRuntimeStore) return () => {};
      return acpRuntimeStore.subscribeStatus(onInvalidate);
    },
    [acpRuntimeStore],
  );

  const minimapCards = useMemo(
    () =>
      resolveCardDescriptors([...canvas.bundles, ...acpSessions.sessions], {
        canvasId: desktop.activeCanvasId,
        locale: desktop.resolvedLocale,
        highlightedIds: notifications.highlightedWidgets,
        runtimeById: acpRuntimeStore?.getSnapshot(),
      }),
    [
      acpRuntimeStore,
      acpSessions.sessions,
      canvas.bundles,
      desktop.activeCanvasId,
      desktop.resolvedLocale,
      notifications.highlightedWidgets,
    ],
  );

  return (
    <>
      <HybridCanvas
        activeCanvasId={desktop.activeCanvasId}
        activeCanvasName={activeCanvasDisplayName}
        canvases={canvas.canvases}
        activeEdge={desktop.activeEdge}
        edgeAutoAdapt={edgeSummon.activeEdgeAutoAdapt}
        acpDrawerOpen={agent.acpOpen}
        bundles={canvas.bundles}
        acpSessions={acpSessions.sessions}
        zones={canvasZones.zones}
        configs={canvas.configs}
        secretKeySet={canvas.secretKeySet}
        tokens={desktop.activeTheme}
        marqueeMode={canvas.marqueeMode}
        spaceHeld={canvas.spaceHeld}
        windowHidden={desktop.windowHidden}
        lowPower={desktop.lowPower}
        pulseSignal={notifications.pulseSignal}
        highlightedWidgets={notifications.highlightedWidgets}
        locatedWidgetId={overlays.locatedWidgetId}
        pulseTopologyEnabled={bus.pulseTopologyEnabled}
        runningActionKey={canvas.runningActionKey}
        lastActionOutcome={canvas.lastActionOutcome}
        aiRunsByWidget={cardAi.runsByWidget}
        lastAdoptedAiAction={cardAi.lastAdoptedAiAction}
        onCancelAiAction={handleCancelAiAction}
        onCopyAiResult={handleCopyAiResult}
        onAdoptAiResult={handleAdoptAiResult}
        onDismissAiResult={cardAi.dismissAiResult}
        onViewportChange={canvas.setViewport}
        onFastPathViewport={canvas.applyFastPathViewport}
        onCommitFastPathViewport={canvas.commitFastPathViewport}
        onDiveInBox={handleDiveInBox}
        onEdgeAdaptViewportSync={canvas.handleEdgeAdaptViewportSync}
        onChangeMarqueeMode={canvas.setMarqueeMode}
        onSpaceHeldChange={canvas.setSpaceHeld}
        onSelectionCountChange={canvas.setSelectedCount}
        onSelectedIdsChange={onSelectedIdsChange}
        onZoneDragCommit={handleZoneDragCommit}
        onZoneResizeCommit={handleZoneResizeCommit}
        onRenameZone={handleRenameZone}
        onSetZoneColor={handleSetZoneColor}
        onArrangeZone={handleArrangeZone}
        onFeedZoneToAgent={handleFeedZoneToAgent}
        onFeedZoneDragStart={handleFeedZoneDragStart}
        onToggleZoneCollapse={handleToggleZoneCollapse}
        onDeleteZone={handleDeleteZone}
        onDiveInZone={handleDiveInZone}
        onLayoutChange={canvas.handleLayoutChange}
        onBatchLayoutChange={canvas.handleBatchLayoutChange}
        onUpdateWidgetState={canvas.handleUpdateWidgetState}
        onOpenConfig={handleOpenConfig}
        onOpenWidgetNotifications={notifications.handleOpenNotificationsForWidget}
        onDismissWidgetHighlight={notifications.handleDismissWidgetHighlight}
        onTriggerAction={canvas.handleTriggerAction}
        onTriggerActionById={canvas.handleTriggerActionById}
        onSandboxStateUpdate={canvas.handleSandboxStateUpdate}
        onRemixWidget={agent.handleRemixWidget}
        onRemoveFromCanvas={handleRemoveWidget}
        onExportWidget={handleExportWidgetSync}
        onDeleteWidget={handleDeleteWidgetSync}
        onAcpLayoutChange={handleAcpLayoutChange}
        onAcpBatchLayoutChange={handleAcpBatchLayoutChange}
        onOpenAcpFocus={handleOpenAcpFocus}
        onRenameAcpSession={handleRenameAcpSession}
        onMarkAcpSessionRead={markSessionRead}
        onOpenArtifactFocus={onOpenArtifactFocus}
        onRequestGraphFork={onRequestGraphFork}
        onSubmitInlineComment={submitInlineComment}
        artifactLiveBusyWidgetId={canvas.liveBusyWidgetId}
        artifactLivePulseByWidget={canvas.livePulseByWidget}
        monitorFeedbackPillByWidgetId={monitorFeedbackPillByWidgetId}
        onRequestActivateArtifactLive={canvas.handleRequestActivateArtifactLive}
        onToggleArtifactFeedback={handleToggleFeedback}
        onLocateFeedbackSession={handleLocateFeedbackSession}
        onPauseArtifactLive={handlePauseLive}
        onRefreshArtifactLive={handleRefreshLive}
        onPromoteArtifact={handlePromoteLive}
        onArchiveArtifact={handleArchiveArtifactSync}
        artifactSourceStateByWidget={artifactSourceStateByWidget}
        onReloadArtifactSource={handleReloadSourceSync}
        onRevealArtifactSourceFile={handleRevealSourceSync}
        onExportArtifactFile={handleExportFileSync}
        onFocusParentAcpSession={handleFocusParentAcp}
        onFocusAcpFamily={onFocusAcpFamily}
        onGatherSessionArtifacts={handleGatherSessionArtifactsSync}
        focusSelectRequest={focusSelectRequest}
        composerFocusRequest={composerFocusRequest}
        onDeleteAcpSession={handleArchiveAcpSession}
        onSendAcpPrompt={handleSendAcpPrompt}
        onCancelAcpTurn={handleCancelAcpTurn}
        onRespondAcpPermission={handleRespondAcpPermission}
        onChangeAcpModel={handleChangeAcpModel}
        onChangeAcpThoughtLevel={handleChangeAcpThoughtLevel}
        onChangeAcpPermissionMode={handleChangeAcpPermissionMode}
        onToggleAcpAutoDeliverArtifacts={handleToggleAcpAutoDeliverArtifacts}
        canvasObserverEnabled={Boolean(desktop.desktopSettings.canvasObserver?.enabled)}
        onToggleAcpObserverPaused={handleToggleAcpObserverPaused}
        onRunAcpQueuedPrompt={handleRunAcpQueuedPrompt}
        onRemoveAcpQueuedPrompt={acpSessions.removeQueuedPrompt}
        onLoadEarlierAcpHistory={handleLoadEarlierAcpHistory}
        resolveTimelineArtifact={timelineArtifactLocate.resolveArtifact}
        onLocateTimelineArtifact={timelineArtifactLocate.handleLocateTimelineArtifact}
        onRequestUnhide={desktop.markWindowVisibleFromFrontend}
      />

      <EdgeDrawerResizeHandle
        activeEdge={desktop.activeEdge}
        currentSizePercent={edgeSummon.activeEdgeSizePercent}
        onResizeFrame={edgeSummon.handleEdgeResizeFrame}
        onResizeCommit={edgeSummon.handleEdgeResizeCommit}
        onResizePercentStep={edgeSummon.handleEdgeResizePercentStep}
      />

      <ZoneFeedAgentMenu
        request={zoneFeedMenu}
        sessions={acpSessions.sessions}
        activeCanvasId={desktop.activeCanvasId}
        preferredSessionId={preferredZoneFeedSessionId}
        onSelectTarget={handleSelectZoneFeedTargetSync}
        onClose={closeZoneFeedMenu}
      />

      <CanvasMinimap
        activeCanvasId={desktop.activeCanvasId}
        cards={minimapCards}
        zones={canvasZones.zones}
        isEdgeAdapted={isEdgeAdapted}
        rightDrawerOpen={agent.acpOpen}
        visible={minimap.visible}
        collapsed={minimap.collapsed}
        subscribeInvalidation={subscribeMinimapInvalidation}
        getLatestCards={getMinimapCards}
        onToggleCollapsed={minimap.toggleMinimapCollapsed}
        onViewportChange={canvas.setViewport}
        onFastPathViewportChange={canvas.applyFastPathViewport}
        onViewportCommit={canvas.commitViewport}
        onViewportJump={canvas.jumpViewport}
        onFocusOffscreenCard={handleFocusOffscreenCard}
      />

      <BottomDock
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
        onToggleMarqueeMode={handleToggleMarqueeMode}
        onResetViewport={canvas.handleResetViewport}
        onFitToView={handleDockFitToView}
        onAutoLayout={handleDockAutoLayout}
        archivableCompletedCount={batchArchive.candidates.length}
        onOpenBatchArchive={batchArchive.openModal}
        onTogglePulseTopology={handleTogglePulseTopology}
        onSelectCanvas={handleDockSelectCanvas}
        onCreateCanvas={handleDockCreateCanvas}
        onRenameCanvas={handleDockRenameCanvas}
        onDeleteCanvas={handleDockDeleteCanvas}
        onAddWidgetToCanvas={handleAddUserWidgetToCanvas}
        onRemoveWidgetFromCanvas={handleRemoveWidget}
        onInstallBuiltinWidget={handleInstallUserBuiltinWidget}
        onInstallAllBuiltinWidgets={canvas.handleInstallAllBuiltinWidgets}
        agents={agent.sessionAgents}
        onOpenAgentSettings={() => overlays.openSettingsAt('agent')}
        acpSessions={acpSessions.sessions}
        defaultAcpEngine={agent.agentPref.selectedId}
        defaultAcpCwd={acpSessions.defaultCwd}
        defaultAcpPermissionMode={desktop.desktopSettings.defaultAcpPermissionMode}
        defaultAcpAutoDeliverArtifacts={desktop.desktopSettings.autoDeliverCanvasArtifacts}
        recentAcpCwds={acpSessions.recentCwds}
        addCardOpen={overlays.addCardOpen}
        addCardFocusSeq={overlays.addCardFocusSeq}
        onAddCardOpenChange={overlays.setAddCardOpen}
        archivedAcpSessions={acpSessions.archivedSessions}
        linkedArtifactCountBySessionId={sessionCascade.linkedArtifactCountBySessionId}
        archivedArtifacts={canvas.archivedArtifacts}
        creatingAcpSession={acpSessions.creatingSession}
        onCreateAcpSessionCard={handleCreateUserAcpSessionCard}
        onPickAcpDirectory={acpSessions.pickDirectory}
        onRemoveRecentAcpCwd={acpSessions.removeRecentCwd}
        onRestoreAcpSession={handleRestoreUserAcpSession}
        onDeleteArchivedAcpSession={handleDockDeleteArchivedAcpSession}
        onPreviewArchivedArtifact={onOpenArtifactFocus}
        onRestoreArchivedArtifact={handleDockRestoreArtifact}
        onDeleteArchivedArtifact={handleDockDeleteArchivedArtifact}
        onClearArchivedArtifacts={handleDockClearArchivedArtifacts}
        onCreateZoneFromSelection={handleCreateZoneFromSelection}
        onCreateEmptyZone={handleCreateEmptyZone}
      />
    </>
  );
});
