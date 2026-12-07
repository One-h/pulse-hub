import React from 'react';
import type { ParentCardResolution } from '../canvas-runtime/acpLineage';
import type { GraphForkRequestPayload } from '../canvas-runtime/artifactGraph';
import type { useAcpSessions } from '../hooks/useAcpSessions';
import type { useAgentSession } from '../hooks/useAgentSession';
import type { useBusEvents } from '../hooks/useBusEvents';
import type { FocusSelectRequest } from '../hooks/useCanvasGestures';
import type { useCanvasState } from '../hooks/useCanvasState';
import type { useCardAiActions } from '../hooks/useCardAiActions';
import type { useDesktopSettings } from '../hooks/useDesktopSettings';
import type { useEdgeSummon } from '../hooks/useEdgeSummon';
import type { useNotifications } from '../hooks/useNotifications';
import { BottomDock } from './BottomDock';
import { EdgeDrawerResizeHandle } from './EdgeDrawerResizeHandle';
import { HybridCanvas } from './HybridCanvas';

export interface CanvasWorkspaceProps {
  desktop: ReturnType<typeof useDesktopSettings>;
  canvas: ReturnType<typeof useCanvasState>;
  edgeSummon: ReturnType<typeof useEdgeSummon>;
  agent: ReturnType<typeof useAgentSession>;
  notifications: ReturnType<typeof useNotifications>;
  bus: ReturnType<typeof useBusEvents>;
  cardAi: ReturnType<typeof useCardAiActions>;
  acpSessions: ReturnType<typeof useAcpSessions>;
  activeCanvasDisplayName: string;
  focusSelectRequest: FocusSelectRequest | null;
  onFocusParentAcpSession: (info: ParentCardResolution) => Promise<void>;
  onFocusAcpFamily: (parentSessionId: string) => void;
  onOpenArtifactFocus: (widgetId: string) => void;
  onRequestGraphFork: (payload: GraphForkRequestPayload) => void;
}

export const CanvasWorkspace: React.FC<CanvasWorkspaceProps> = ({
  desktop,
  canvas,
  edgeSummon,
  agent,
  notifications,
  bus,
  cardAi,
  acpSessions,
  activeCanvasDisplayName,
  focusSelectRequest,
  onFocusParentAcpSession,
  onFocusAcpFamily,
  onOpenArtifactFocus,
  onRequestGraphFork,
}) => {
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
        onOpenArtifactFocus={onOpenArtifactFocus}
        onRequestGraphFork={onRequestGraphFork}
        artifactLiveBusyWidgetId={canvas.liveBusyWidgetId}
        artifactLivePulseByWidget={canvas.livePulseByWidget}
        onRequestActivateArtifactLive={canvas.handleRequestActivateArtifactLive}
        onPauseArtifactLive={(id) => void canvas.handlePauseArtifactLive(id)}
        onRefreshArtifactLive={(id) => void canvas.handleRefreshArtifactLive(id)}
        onPromoteArtifact={(id) => void canvas.handlePromoteArtifact(id)}
        onFocusParentAcpSession={(info) => void onFocusParentAcpSession(info)}
        onFocusAcpFamily={onFocusAcpFamily}
        focusSelectRequest={focusSelectRequest}
        onDeleteAcpSession={(sid) => void acpSessions.archiveSessionCard(sid)}
        onSendAcpPrompt={(sid, text, attachments) =>
          void acpSessions.sendPrompt(sid, text, attachments ? { attachments } : undefined)
        }
        onCancelAcpTurn={(sid) => void acpSessions.cancelTurn(sid)}
        onRespondAcpPermission={(sid, reqId, decision) =>
          void acpSessions.respondPermission(sid, reqId, decision)
        }
        onChangeAcpModel={(sid, modelId) => void acpSessions.setSessionModel(sid, modelId)}
        onChangeAcpThoughtLevel={(sid, thoughtLevel) =>
          void acpSessions.setSessionThoughtLevel(sid, thoughtLevel)
        }
        onChangeAcpPermissionMode={(sid, mode) =>
          void acpSessions.setSessionPermissionMode(sid, mode)
        }
        onRunAcpQueuedPrompt={(sid, idx) => void acpSessions.runQueuedPrompt(sid, idx)}
        onRemoveAcpQueuedPrompt={acpSessions.removeQueuedPrompt}
        onRequestUnhide={desktop.markWindowVisibleFromFrontend}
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
    </>
  );
};
