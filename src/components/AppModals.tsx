import React from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { ParentCardResolution } from '../canvas-runtime/acpLineage';
import { resolveArtifactSourceInfo } from '../canvas-runtime/artifactDeliverables';
import type { GraphForkRequestPayload } from '../canvas-runtime/artifactGraph';
import type { AcpSessionCardRecord } from '../generated/protocol';
import type { useAcpSessions } from '../hooks/useAcpSessions';
import type { useAgentSession } from '../hooks/useAgentSession';
import type { useAppUpdater } from '../hooks/useAppUpdater';
import type { useArtifactGraphFork } from '../hooks/useArtifactGraphFork';
import type { useBusEvents } from '../hooks/useBusEvents';
import type { useCanvasState } from '../hooks/useCanvasState';
import type { useConfirmDialog } from '../hooks/useConfirmDialog';
import { isTauriRuntime, type useDesktopSettings } from '../hooks/useDesktopSettings';
import type { useEdgeSummon } from '../hooks/useEdgeSummon';
import type { useHitlInbox } from '../hooks/useHitlInbox';
import type { useNotifications } from '../hooks/useNotifications';
import type { ShowToastFn } from '../hooks/useToast';
import { AcpDrawer } from './AcpDrawer';
import { AcpFocusModal } from './AcpFocusModal';
import { ActionConfirmModal } from './ActionConfirmModal';
import { AppUpdateModal } from './AppUpdateModal';
import { ArtifactFocusModal } from './ArtifactFocusModal';
import { ArtifactGraphForkModal } from './ArtifactGraphForkModal';
import { ArtifactLiveApprovalModal } from './ArtifactLiveApprovalModal';
import { ConfirmModal } from './ConfirmModal';
import { HitlTray } from './HitlTray';
import { NotificationCenterDrawer } from './NotificationCenterDrawer';
import { SettingsModal, type SettingsTab } from './SettingsModal';
import { WidgetConfigModal } from './WidgetConfigModal';

const EMPTY_WIDGET_CONFIG: Record<string, unknown> = {};

export interface AppModalsProps {
  desktop: ReturnType<typeof useDesktopSettings>;
  canvas: ReturnType<typeof useCanvasState>;
  edgeSummon: ReturnType<typeof useEdgeSummon>;
  hitl: ReturnType<typeof useHitlInbox>;
  notifications: ReturnType<typeof useNotifications>;
  agent: ReturnType<typeof useAgentSession>;
  acpSessions: ReturnType<typeof useAcpSessions>;
  bus: ReturnType<typeof useBusEvents>;
  updater: ReturnType<typeof useAppUpdater>;
  confirmDialog: ReturnType<typeof useConfirmDialog>;
  activeCanvasDisplayName: string;
  focusAcpSession: AcpSessionCardRecord | null;
  focusAcpParentInfo: ParentCardResolution | null;
  focusAcpChildCount: number;
  focusArtifactWidgetId: string | null;
  onCloseArtifactFocus: () => void;
  graphFork: ReturnType<typeof useArtifactGraphFork>;
  onRequestGraphFork: (payload: GraphForkRequestPayload) => void;
  onFocusParentAcpSession: (info: ParentCardResolution) => Promise<void>;
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  onSetSettingsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  onSetSettingsTab: React.Dispatch<React.SetStateAction<SettingsTab>>;
  onOpenSettingsAt: (tab: SettingsTab) => void;
  developerMode: boolean;
  onToggleDeveloperMode: (enabled: boolean) => void;
  onShowToast: ShowToastFn;
}

export const AppModals: React.FC<AppModalsProps> = ({
  desktop,
  canvas,
  edgeSummon,
  hitl,
  notifications,
  agent,
  acpSessions,
  bus,
  updater,
  confirmDialog,
  activeCanvasDisplayName,
  focusAcpSession,
  focusAcpParentInfo,
  focusAcpChildCount,
  focusArtifactWidgetId,
  onCloseArtifactFocus,
  graphFork,
  onRequestGraphFork,
  onFocusParentAcpSession,
  settingsOpen,
  settingsTab,
  onSetSettingsOpen,
  onSetSettingsTab,
  onOpenSettingsAt,
  developerMode,
  onToggleDeveloperMode,
  onShowToast,
}) => {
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
    ? resolveArtifactSourceInfo(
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
        widgetState={
          focusArtifactBundle
            ? canvas.states[focusArtifactBundle.package.manifest.id] ??
              focusArtifactBundle.state?.state ??
              {}
            : {}
        }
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
        onRequestActivateLive={canvas.handleRequestActivateArtifactLive}
        onPauseLive={(id) => void canvas.handlePauseArtifactLive(id)}
        onRefreshLive={(id) => void canvas.handleRefreshArtifactLive(id)}
        onPromoteArtifact={(id) => void canvas.handlePromoteArtifact(id)}
        onClose={onCloseArtifactFocus}
        onFocusSourceSession={(info) => void onFocusParentAcpSession(info)}
        onRequestGraphFork={onRequestGraphFork}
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
        busy={
          canvas.liveApprovalBundle !== null &&
          canvas.liveBusyWidgetId === canvas.liveApprovalBundle.package.manifest.id
        }
        developerMode={developerMode}
        onConfirm={canvas.handleConfirmActivateArtifactLive}
        onCancel={canvas.handleCloseArtifactLiveApproval}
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
        onFocusParentSession={(info) => void onFocusParentAcpSession(info)}
        onClose={() => acpSessions.setFocusSessionId(null)}
        onSendPrompt={(sid, text, attachments) =>
          void acpSessions.sendPrompt(sid, text, attachments ? { attachments } : undefined)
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
        onRunQueuedPrompt={(sid, idx) => void acpSessions.runQueuedPrompt(sid, idx)}
        onRemoveQueuedPrompt={acpSessions.removeQueuedPrompt}
        onLoadEarlierHistory={(sid) => void acpSessions.loadEarlierHistory(sid)}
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
        drawerSession={acpSessions.drawerSession}
        drawerRuntime={acpSessions.drawerRuntime}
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
        onUpdateConfig={acpSessions.updateSessionConfig}
        onPickDirectory={acpSessions.pickDirectory}
        onRemoveRecentCwd={acpSessions.removeRecentCwd}
        onRunQueuedPrompt={acpSessions.runQueuedPrompt}
        onRemoveQueuedPrompt={acpSessions.removeQueuedPrompt}
        onLoadEarlierHistory={(sid) => void acpSessions.loadEarlierHistory(sid)}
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
        unreadNotificationCount={notifications.unreadNotificationCount}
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
        onChangeAgentPref={handleChangeAgentPref}
        onDisconnectAgent={() => void agent.handleDisconnectAgent()}
        onPickDirectory={acpSessions.pickDirectory}
        onRecordRecentCwd={acpSessions.recordRecentCwd}
        onInstallBuiltinWidget={canvas.handleInstallBuiltinWidget}
        onInstallAllBuiltinWidgets={canvas.handleInstallAllBuiltinWidgets}
        onRemoveBuiltinWidget={canvas.handleRemoveBuiltinWidget}
        onWidgetInstalled={() => void canvas.loadWidgets()}
        onSecretsChanged={() => void canvas.refreshSecretKeys()}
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

      <ConfirmModal
        dialog={confirmDialog.dialog}
        busy={confirmDialog.busy}
        onConfirm={confirmDialog.handleConfirm}
        onCancel={confirmDialog.handleCancel}
      />
    </>
  );
};
