import React, { useCallback } from 'react';
import { toggleWindowVisibility } from '@platform/api/desktop';
import { artifactHelpers } from '@features/artifacts';
import type { WidgetBundle } from '@contracts';
import { resolveWidgetName } from '@shared/i18n';
import { useAppWorkspace } from './AppWorkspaceContext';
import {
  AcpDrawer,
  AcpFocusModal,
  BatchArchiveSessionsModal,
  SessionCascadeModal,
} from '@features/agent';
import { ActionConfirmModal, WidgetConfigModal } from '@features/widgets';
import { AppUpdateModal } from '@features/desktop';
import {
  ArtifactFocusModal,
  ArtifactGraphForkModal,
  ArtifactLiveApprovalModal,
} from '@features/artifacts';
import { CommandPaletteModal } from '@features/search';
import { ConfirmModal } from '@shared/ui/ConfirmModal';
import { HitlTray } from '@features/hitl';
import {
  isPresetInstalled,
  NotificationCenterDrawer,
} from '@features/notifications';
import { SettingsModal } from '@features/settings';

const EMPTY_WIDGET_CONFIG: Record<string, unknown> = {};

export const AppModals: React.FC = React.memo(function AppModals() {
  const {
    desktop,
    canvas,
    edgeSummon,
    hitl,
    notifications,
    sharedResolvers,
    agent,
    acpSessions,
    acpFocus,
    bus,
    updater,
    graphFork,
    submitInlineComment,
    confirmDialog,
    sessionCascade,
    batchArchive,
    commandPalette,
    locateWidget,
    timelineArtifactLocate,
    overlays,
    activeCanvasDisplayName,
  } = useAppWorkspace();

  const {
    focusAcpSession,
    focusAcpParentInfo,
    focusAcpChildCount,
    handleFocusParentAcpSession: onFocusParentAcpSession,
  } = acpFocus;
  const {
    focusArtifactWidgetId,
    setFocusArtifactWidgetId,
    closeArtifactFocus: onCloseArtifactFocus,
    settingsOpen,
    settingsTab,
    setSettingsOpen: onSetSettingsOpen,
    setSettingsTab: onSetSettingsTab,
    openSettingsAt: onOpenSettingsAt,
    developerMode,
    toggleDeveloperMode: onToggleDeveloperMode,
    showToast: onShowToast,
  } = overlays;
  const onRequestGraphFork = graphFork.openForkModal;

  const handleLocateLinkedArtifactOnCanvas = useCallback(
    async (bundle: WidgetBundle) => {
      const manifest = bundle.package.manifest;
      const widgetId = manifest.id;
      const title = resolveWidgetName(manifest, desktop.resolvedLocale);

      if (bundle.layout && !bundle.layout.visible) {
        const targetCanvasId = bundle.layout.canvasId || desktop.activeCanvasId || 'default';
        const visibleLayout = {
          ...bundle.layout,
          canvasId: targetCanvasId,
          visible: true,
        };
        await canvas.handleLayoutChange(visibleLayout);
        acpSessions.setFocusSessionId(null);
        await locateWidget({
          widgetId,
          canvasId: targetCanvasId,
          title,
          isCrossCanvas: targetCanvasId !== desktop.activeCanvasId,
          fallbackLayout: visibleLayout,
        });
        return;
      }

      const resolved = timelineArtifactLocate.resolveArtifact({
        toolKind: 'canvas_deliver',
        widgetId,
        artifactId: manifest.artifact?.artifactId ?? null,
        canvasId: bundle.layout?.canvasId ?? null,
        title,
        artifactKind: manifest.artifact?.kind ?? null,
        version: manifest.artifact?.version ?? null,
        fallbackLayout: bundle.layout ?? null,
      });
      await timelineArtifactLocate.handleLocateTimelineArtifact(resolved);
    },
    [acpSessions, canvas, desktop.activeCanvasId, desktop.resolvedLocale, locateWidget, timelineArtifactLocate],
  );

  const handleOpenLinkedArtifactFullscreen = useCallback(
    (widgetId: string) => {
      acpSessions.setFocusSessionId(null);
      setFocusArtifactWidgetId(widgetId);
    },
    [acpSessions, setFocusArtifactWidgetId],
  );
  const handleChangeAgentPref = (next: typeof agent.agentPref) => {
    agent.handleUpdateAgentPref(next);
    if (next.selectedId && next.selectedId !== agent.agentPref.selectedId) {
      void acpSessions.updateSessionConfig('acp-drawer', { engine: next.selectedId });
    }
  };

  const focusArtifactBundle = focusArtifactWidgetId
    ? canvas.bundles.find(
        (b) => b.package.manifest.id === focusArtifactWidgetId && Boolean(b.package.manifest.artifact),
      ) ?? null
    : null;
  const focusArtifactSourceInfo = focusArtifactBundle
    ? artifactHelpers.resolveArtifactSourceInfo(
        focusArtifactBundle.package.manifest.artifact,
        acpSessions.sessions,
        canvas.canvases,
        desktop.activeCanvasId,
        desktop.resolvedLocale,
      )
    : null;

  return (
    <>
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
        isPresetInstalled={isPresetInstalled}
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

      <ArtifactFocusModal
        bundle={focusArtifactBundle}
        sourceInfo={focusArtifactSourceInfo}
        tokens={desktop.activeTheme}
        windowHidden={desktop.windowHidden}
        lowPower={desktop.lowPower}
        lastActionOutcome={canvas.lastActionOutcome}
        lastAdoptedAiAction={null}
        developerMode={developerMode}
        liveBusy={
          focusArtifactBundle !== null &&
          canvas.liveBusyWidgetId === focusArtifactBundle.package.manifest.id
        }
        sourceFileState={
          focusArtifactBundle !== null
            ? canvas.artifactSourceStateByWidget[focusArtifactBundle.package.manifest.id] ?? null
            : null
        }
        onReloadSourceFile={(id) => void canvas.handleReloadArtifactFromSource(id, { explicit: true })}
        onRevealSourceFile={(id) => void canvas.handleRevealArtifactSourceFile(id)}
        onExportSourceFile={(id) => void canvas.handleExportArtifactFile(id)}
        onRequestActivateLive={canvas.handleRequestActivateArtifactLive}
        onPauseLive={(id) => void canvas.handlePauseArtifactLive(id)}
        onRefreshLive={(id) => void canvas.handleRefreshArtifactLive(id)}
        onPromoteArtifact={(id) => void canvas.handlePromoteArtifact(id)}
        onArchiveArtifact={(id) => canvas.handleArchiveArtifact(id)}
        onRestoreArtifact={(id) => canvas.handleRestoreArtifact(id)}
        onClose={onCloseArtifactFocus}
        onFocusSourceSession={(info) => void onFocusParentAcpSession(info)}
        onRequestGraphFork={onRequestGraphFork}
        onSubmitInlineComment={submitInlineComment}
        onOpenWidgetConfig={(bundle) => canvas.setConfigTargetId(bundle.package.manifest.id)}
        onUpdateWidgetState={canvas.handleUpdateWidgetState}
        onSandboxStateUpdate={canvas.handleSandboxStateUpdate}
        onTriggerActionById={canvas.handleTriggerActionById}
      />

      <AcpFocusModal
        session={focusAcpSession}
        activeCanvasId={desktop.activeCanvasId}
        activeCanvasName={activeCanvasDisplayName}
        parentInfo={focusAcpParentInfo}
        childCount={focusAcpChildCount}
        bundles={canvas.bundles}
        tokens={desktop.activeTheme}
        windowHidden={desktop.windowHidden}
        lowPower={desktop.lowPower}
        lastActionOutcome={canvas.lastActionOutcome}
        lastAdoptedAiAction={null}
        developerMode={developerMode}
        liveBusyWidgetId={canvas.liveBusyWidgetId}
        artifactSourceStateByWidget={canvas.artifactSourceStateByWidget}
        onReloadSourceFile={(id) => void canvas.handleReloadArtifactFromSource(id, { explicit: true })}
        onRevealSourceFile={(id) => void canvas.handleRevealArtifactSourceFile(id)}
        onExportSourceFile={(id) => void canvas.handleExportArtifactFile(id)}
        onFocusParentSession={(info) => void onFocusParentAcpSession(info)}
        onRenameTitle={(sid, nextTitle) =>
          void acpSessions.updateSessionConfig(sid, { title: nextTitle })
        }
        onClose={() => acpSessions.setFocusSessionId(null)}
        onSendPrompt={(sid, text, attachments, wireText) =>
          void acpSessions.sendPrompt(
            sid,
            text,
            wireText || attachments
              ? {
                  ...(wireText ? { wireText } : {}),
                  ...(attachments ? { attachments } : {}),
                }
              : undefined,
          )
        }
        onCancelTurn={(sid) => void acpSessions.cancelTurn(sid)}
        onRespondPermission={(sid, reqId, decision) =>
          void acpSessions.respondPermission(sid, reqId, decision)
        }
        onChangeModel={(sid, modelId) => void acpSessions.setSessionModel(sid, modelId)}
        onChangeThoughtLevel={(sid, thoughtLevel) =>
          void acpSessions.setSessionThoughtLevel(sid, thoughtLevel)
        }
        onChangePermissionMode={(sid, mode) =>
          void acpSessions.setSessionPermissionMode(sid, mode)
        }
        onToggleAutoDeliverArtifacts={(sid, enabled) =>
          void acpSessions.setSessionAutoDeliverArtifacts(sid, enabled)
        }
        canvasObserverEnabled={Boolean(desktop.desktopSettings.canvasObserver?.enabled)}
        onToggleObserverPaused={(sid, paused) =>
          void acpSessions.setSessionObserverPaused(sid, paused)
        }
        onRunQueuedPrompt={(sid, idx, options) => void acpSessions.runQueuedPrompt(sid, idx, options)}
        onRemoveQueuedPrompt={acpSessions.removeQueuedPrompt}
        onLoadEarlierHistory={(sid) => void acpSessions.loadEarlierHistory(sid)}
        resolveTimelineArtifact={timelineArtifactLocate.resolveArtifact}
        onLocateTimelineArtifact={timelineArtifactLocate.handleLocateTimelineArtifact}
        onLocateLinkedArtifactOnCanvas={handleLocateLinkedArtifactOnCanvas}
        onOpenArtifactFullscreen={handleOpenLinkedArtifactFullscreen}
        onDeleteArtifact={canvas.handleDeleteWidget}
        onRequestActivateLive={canvas.handleRequestActivateArtifactLive}
        onPauseLive={(id) => void canvas.handlePauseArtifactLive(id)}
        onRefreshLive={(id) => void canvas.handleRefreshArtifactLive(id)}
        onPromoteArtifact={(id) => void canvas.handlePromoteArtifact(id)}
        onRequestGraphFork={onRequestGraphFork}
        onSubmitInlineComment={submitInlineComment}
        onOpenWidgetConfig={(bundle) => canvas.setConfigTargetId(bundle.package.manifest.id)}
        onUpdateWidgetState={canvas.handleUpdateWidgetState}
        onSandboxStateUpdate={canvas.handleSandboxStateUpdate}
        onTriggerActionById={canvas.handleTriggerActionById}
      />

      <ArtifactGraphForkModal
        request={graphFork.forkRequest}
        agents={agent.agents}
        submitting={graphFork.submitting}
        onSubmit={graphFork.submitFork}
        onClose={graphFork.closeForkModal}
      />

      <ArtifactLiveApprovalModal
        bundle={canvas.liveApprovalBundle}
        acpSessions={acpSessions.sessions}
        sharedResolvers={sharedResolvers.sharedResolvers}
        busy={
          canvas.liveApprovalBundle !== null &&
          canvas.liveBusyWidgetId === canvas.liveApprovalBundle.package.manifest.id
        }
        developerMode={developerMode}
        onConfirm={canvas.handleConfirmActivateArtifactLive}
        onCancel={canvas.handleCloseArtifactLiveApproval}
      />

      <HitlTray
        open={hitl.hitlTrayOpen}
        acpOpen={agent.acpOpen}
        snapshot={hitl.hitlSnapshot}
        busyId={hitl.hitlBusyId}
        onSubmitAsk={hitl.handleSubmitHitlAsk}
        onDismissPresent={hitl.handleDismissHitlPresent}
        onClearCompleted={hitl.handleClearCompletedHitlPresents}
        onClearAll={hitl.handleClearAllHitlPresents}
        onClose={() => hitl.setHitlTrayOpen(false)}
      />

      <NotificationCenterDrawer
        open={notifications.notificationCenterOpen}
        acpOpen={agent.acpOpen}
        settings={notifications.notificationSettings}
        history={notifications.notificationHistory}
        acpRoutingHistory={notifications.acpRoutingHistory}
        acpSessions={acpSessions.sessions}
        developerMode={developerMode}
        onMarkHistoryRead={notifications.handleMarkNotificationHistoryRead}
        onClearHistory={notifications.handleClearNotificationHistory}
        onClearRoutingHistory={notifications.handleClearAcpRoutingHistory}
        onFocusWidget={notifications.handleFocusHighlightedWidget}
        onOpenRuleSettings={() => {
          notifications.closeNotificationCenter();
          onOpenSettingsAt('notifications');
        }}
        onClose={notifications.closeNotificationCenter}
      />

      <AcpDrawer
        open={agent.acpOpen}
        runtime={bus.runtime}
        agents={agent.agents}
        agentPref={agent.agentPref}
        defaultPermissionMode={desktop.desktopSettings.defaultAcpPermissionMode}
        defaultAutoDeliverArtifacts={desktop.desktopSettings.autoDeliverCanvasArtifacts}
        drawerSession={acpSessions.drawerSession}
        defaultCwd={acpSessions.defaultCwd}
        recentCwds={acpSessions.recentCwds}
        targetWidget={agent.targetWidget}
        activeCanvasId={desktop.activeCanvasId}
        activeCanvasName={activeCanvasDisplayName}
        acpSessions={acpSessions.sessions}
        onClearTarget={() => agent.setTargetWidget(null)}
        onChangeAgentPref={handleChangeAgentPref}
        onSendPrompt={acpSessions.sendPrompt}
        onCancelTurn={acpSessions.cancelTurn}
        onRespondPermission={acpSessions.respondPermission}
        onChangeModel={acpSessions.setSessionModel}
        onChangeThoughtLevel={acpSessions.setSessionThoughtLevel}
        onChangePermissionMode={acpSessions.setSessionPermissionMode}
        onToggleAutoDeliverArtifacts={acpSessions.setSessionAutoDeliverArtifacts}
        onUpdateConfig={acpSessions.updateSessionConfig}
        onPickDirectory={acpSessions.pickDirectory}
        onRemoveRecentCwd={acpSessions.removeRecentCwd}
        onRunQueuedPrompt={acpSessions.runQueuedPrompt}
        onRemoveQueuedPrompt={acpSessions.removeQueuedPrompt}
        onLoadEarlierHistory={(sid) => void acpSessions.loadEarlierHistory(sid)}
        resolveTimelineArtifact={timelineArtifactLocate.resolveArtifact}
        onLocateTimelineArtifact={timelineArtifactLocate.handleLocateTimelineArtifact}
        onResetSession={acpSessions.resetSession}
        onOpenSettings={() => onOpenSettingsAt('agent')}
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
        quickCaptureHotkeyRegistered={desktop.quickCaptureHotkeyRegistered}
        quickCaptureHotkeyError={desktop.quickCaptureHotkeyError}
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
        scheduledTriggers={notifications.scheduledTriggers}
        webhookTargets={notifications.webhookTargets}
        webhookDeliveries={notifications.webhookDeliveries}
        notificationSettings={notifications.notificationSettings}
        unreadNotificationCount={notifications.unreadNotificationCount}
        busTopics={notifications.busTopics}
        osNotificationPermission={notifications.osNotificationPermission}
        notificationTopicFilter={notifications.notificationTopicFilter}
        onClearNotificationTopicFilter={() => notifications.setNotificationTopicFilter(null)}
        onSaveNotificationRule={notifications.handleSaveNotificationRule}
        onToggleNotificationRule={notifications.handleToggleNotificationRule}
        onDeleteNotificationRule={notifications.handleDeleteNotificationRule}
        onTestFireNotificationRule={notifications.handleTestFireNotificationRule}
        onSaveScheduledTrigger={notifications.handleSaveScheduledTrigger}
        onToggleScheduledTrigger={notifications.handleToggleScheduledTrigger}
        onDeleteScheduledTrigger={notifications.handleDeleteScheduledTrigger}
        onTestFireScheduledTrigger={notifications.handleTestFireScheduledTrigger}
        onSaveWebhookTarget={notifications.handleSaveWebhookTarget}
        onToggleWebhookTarget={notifications.handleToggleWebhookTarget}
        onDeleteWebhookTarget={notifications.handleDeleteWebhookTarget}
        onTestSendWebhookTarget={notifications.handleTestSendWebhookTarget}
        onClearWebhookDeliveries={notifications.handleClearWebhookDeliveries}
        onUpdateNotificationSettings={notifications.handleUpdateNotificationSettings}
        onRequestOsNotificationPermission={notifications.handleRequestOsNotificationPermission}
        onSendTestOsNotification={notifications.handleSendTestOsNotification}
        onRefreshNotificationData={notifications.refreshNotificationData}
        onOpenNotificationCenter={notifications.openNotificationCenter}
        pulseTopologyEnabled={bus.pulseTopologyEnabled}
        developerMode={developerMode}
        appUpdateState={updater.updateState}
        onCheckAppUpdate={() =>
          void updater.checkForUpdates({ openModal: true, notifyUpToDate: true })
        }
        onOpenAppUpdateModal={updater.openModal}
        onClearSkippedUpdateVersion={updater.clearSkippedVersion}
        onToggleDeveloperMode={onToggleDeveloperMode}
        onSelectTab={(nextTab) => {
          onSetSettingsTab(nextTab);
          if (nextTab === 'notifications') {
            void notifications.refreshNotificationData();
          } else if (nextTab === 'extensions') {
            void sharedResolvers.refreshSharedResolvers();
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
          void toggleWindowVisibility().catch(() => {});
        }}
        onChangeAgentPref={handleChangeAgentPref}
        onDisconnectAgent={() => void agent.handleDisconnectAgent()}
        onPickDirectory={acpSessions.pickDirectory}
        onRecordRecentCwd={acpSessions.recordRecentCwd}
        onInstallBuiltinWidget={async (pkg) => {
          await canvas.handleInstallBuiltinWidget(pkg);
        }}
        onInstallAllBuiltinWidgets={canvas.handleInstallAllBuiltinWidgets}
        onRemoveBuiltinWidget={canvas.handleRemoveBuiltinWidget}
        onWidgetInstalled={() => {
          void canvas.loadWidgets();
          void sharedResolvers.refreshSharedResolvers();
        }}
        onSecretsChanged={() => {
          void canvas.refreshSecretKeys();
          void sharedResolvers.refreshSharedResolvers();
        }}
        sharedResolvers={sharedResolvers.sharedResolvers}
        onSaveSharedResolver={sharedResolvers.saveSharedResolver}
        onDeleteSharedResolver={sharedResolvers.deleteSharedResolver}
        onResetSharedResolver={sharedResolvers.resetSharedResolver}
        onTestSharedResolver={sharedResolvers.testSharedResolver}
        onPromoteWidgetResolver={sharedResolvers.promoteWidgetResolver}
        onRefreshSharedResolvers={sharedResolvers.refreshSharedResolvers}
        onSimulatePush={() => void bus.simulatePush()}
        onNotify={(msg) => onShowToast(msg)}
        onClose={() => onSetSettingsOpen(false)}
      />

      <AppUpdateModal
        open={updater.modalOpen}
        state={updater.updateState}
        activeAcpSummary={updater.activeAcpSummary}
        restarting={updater.restarting}
        developerMode={developerMode}
        onCheckAgain={() => void updater.checkForUpdates({ openModal: true, notifyUpToDate: true })}
        onUpdateNow={updater.startDownloadAndInstall}
        onRestartNow={updater.restartToApply}
        onRemindLater={updater.remindLater}
        onSkipVersion={updater.skipVersion}
        onOpenReleasePage={updater.openReleasePage}
        onClose={updater.closeModal}
      />

      <CommandPaletteModal
        open={commandPalette.open}
        items={commandPalette.items}
        developerMode={developerMode}
        onSearchContent={commandPalette.searchContent}
        onExecute={commandPalette.executeItem}
        onClose={commandPalette.closeCommandPalette}
      />

      <ConfirmModal
        dialog={confirmDialog.dialog}
        busy={confirmDialog.busy}
        onConfirm={confirmDialog.handleConfirm}
        onCancel={confirmDialog.handleCancel}
      />

      <SessionCascadeModal
        dialog={sessionCascade.dialog}
        busy={sessionCascade.submitting}
        onConfirm={sessionCascade.confirmCascade}
        onCancel={sessionCascade.cancelCascade}
      />

      <BatchArchiveSessionsModal
        open={batchArchive.open}
        canvasName={activeCanvasDisplayName}
        candidates={batchArchive.candidates}
        busy={batchArchive.busy}
        onConfirm={batchArchive.confirmBatchArchive}
        onCancel={batchArchive.closeModal}
      />
    </>
  );
});
