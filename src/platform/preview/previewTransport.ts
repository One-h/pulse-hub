import type { BusEvent } from '@contracts';
import {
  PreviewUnsupportedError,
  type CommandArgs,
  type CommandName,
  type CommandResult,
  type Transport,
} from '@platform/api/transport';
import { TAURI_COMMANDS } from '@platform/api/commands';
import { loadPreviewRecentCwds } from './acpPreviewRuntime';
import { buildPreviewDemoBusEvents } from './previewRuntime';
import {
  loadPreviewCanvases,
  loadPreviewSecretKeys,
  loadPreviewViewportsByCanvas,
  savePreviewLayout,
  savePreviewState,
} from './browserPreview';
import {
  previewAcpArchiveSession,
  previewAcpArchiveSessionsBatch,
  previewAcpCancelSession,
  previewAcpCreateSession,
  previewAcpDestroySession,
  previewAcpDisconnectSession,
  previewAcpGetDrawerSession,
  previewAcpGetSessionSnapshot,
  previewAcpGetSessionTimeline,
  previewAcpGetSessionTimelinePage,
  previewAcpListSessions,
  previewAcpProbeCapabilities,
  previewAcpReadAttachmentPreview,
  previewAcpRemoveQueuedPrompt,
  previewAcpResetSession,
  previewAcpRespondPermission,
  previewAcpRestoreSession,
  previewAcpRemoveRecentCwd,
  previewAcpRunQueuedPrompt,
  previewAcpSaveInlineAttachment,
  previewAcpSendSessionPrompt,
  previewAcpSetSessionModel,
  previewAcpSetSessionPermissionMode,
  previewAcpSetSessionThoughtLevel,
  previewAcpShutdownAllHosts,
  previewAcpSyncSessionTimeline,
  previewAcpUpdateSessionConfig,
  previewAcpUpdateSessionLayout,
} from './previewAcpHandlers';
import {
  connectPreviewBusSocket,
  emitPreviewBusEvent,
  ensurePreviewWindowBridge,
  listenPreviewHostEvent,
  oncePreviewHostEvent,
} from './previewEventBridge';
import {
  evaluatePreviewBusEventsAndEmit,
  loadPreviewNotifHistory,
  loadPreviewNotifSettings,
  loadPreviewRoutingHistory,
  loadPreviewRules,
  previewClearAcpRoutingHistory,
  previewClearNotificationHistory,
  previewDeleteNotificationRule,
  previewGetOsNotificationPermission,
  previewMarkNotificationHistoryRead,
  previewRequestOsNotificationPermission,
  previewSaveNotificationRule,
  previewSendTestOsNotification,
  previewSetNotificationRuleEnabled,
  previewTestFireNotificationRule,
  previewUpdateNotificationSettings,
} from './previewNotificationHandlers';
import {
  previewArtifactSeriesCounts,
  previewArtifactSeriesHistoryRead,
} from './previewSeriesHandlers';
import {
  previewDeleteScheduledTrigger,
  previewListScheduledTriggers,
  previewSaveScheduledTrigger,
  previewSetScheduledTriggerEnabled,
  previewTestFireScheduledTrigger,
} from './previewScheduleHandlers';
import {
  previewClearWebhookDeliveries,
  previewDeleteWebhookTarget,
  previewListWebhookDeliveries,
  previewListWebhookTargets,
  previewSaveWebhookTarget,
  previewSetWebhookTargetEnabled,
  previewTestSendWebhookTarget,
} from './previewWebhookHandlers';
import {
  previewQuickCaptureDispatch,
  previewQuickCaptureGetContext,
  previewQuickCaptureReadClipboard,
  previewQuickCaptureSaveNote,
  previewQuickCaptureSummon,
} from './previewQuickCaptureHandlers';
import {
  previewCompactToolHistory,
  previewGetStorageStats,
} from './previewStorageHandlers';
import {
  previewActivateArtifactLive,
  previewAdoptWidgetAiAction,
  previewArchiveArtifact,
  previewArtifactGraphFork,
  previewArtifactGraphRead,
  previewAutoLayoutCanvas,
  previewGatherSessionArtifacts,
  previewCancelWidgetAiAction,
  previewClearAllPresentCards,
  previewClearArchivedArtifacts,
  previewClearCompletedPresentCards,
  previewCreateCanvas,
  previewDeleteCanvas,
  previewDeleteCanvasZone,
  previewDeleteSecret,
  previewDeleteSharedResolver,
  previewDeleteWidget,
  previewDismissHitlPresentCard,
  previewDownloadAndInstallAppUpdate,
  previewExecuteWidgetAction,
  previewExportArtifactFile,
  previewGetAppUpdateState,
  previewGetDesktopState,
  previewGetRecentTopicEvents,
  previewInstallWidgetPackage,
  previewListArchivedArtifacts,
  previewListBusTopicsForWorkspace,
  previewListCanvasZones,
  previewListHitlCards,
  previewListSharedResolvers,
  previewListWidgetsWithState,
  previewOpenExternalUrl,
  previewPauseArtifactLive,
  previewPlaceCard,
  previewPromoteArtifact,
  previewPromoteWidgetResolverToShared,
  previewRefreshArtifactLive,
  previewRemoveWidgetFromCanvas,
  previewRenameCanvas,
  previewResetSharedResolver,
  previewResizeEdgeDrawer,
  previewRestoreArtifact,
  previewRichHistoryMeta,
  previewRichStepRead,
  previewSaveCanvasViewport,
  previewSaveExportedMediaFile,
  previewSaveSharedResolver,
  previewSaveWidgetConfig,
  previewSearchWorkspaceContent,
  previewSetArtifactFeedbackEnabled,
  previewSetSecret,
  previewSetWidgetAiReadable,
  previewSetWindowHidden,
  previewSkipAppUpdateVersion,
  previewStartWidgetAiAction,
  previewSubmitHitlResponse,
  previewSummonEdge,
  previewSwitchCanvas,
  previewTestSharedResolver,
  previewUpdateDesktopSettings,
  previewUpsertCanvasZone,
} from './previewWorkspaceHandlers';

async function dispatchPreviewCommand<C extends CommandName>(
  cmd: C,
  args: CommandArgs<C>,
): Promise<CommandResult<C>> {
  switch (cmd) {
    // Desktop
    case TAURI_COMMANDS.getRuntimeInfo:
    case TAURI_COMMANDS.toggleWindowVisibility:
    case TAURI_COMMANDS.revealExportedMediaFile:
    case TAURI_COMMANDS.previewWidgetZip:
    case TAURI_COMMANDS.importWidgetZip:
    case TAURI_COMMANDS.exportWidgetPackage:
    case TAURI_COMMANDS.reloadArtifactFromSource:
    case TAURI_COMMANDS.syncArtifactSources:
    case TAURI_COMMANDS.revealArtifactSourceFile:
    case TAURI_COMMANDS.acpPickAttachments:
    case TAURI_COMMANDS.acpPickDirectory:
    case TAURI_COMMANDS.acpPrepareAttachmentPaths:
    case TAURI_COMMANDS.acpPromptSession:
    case TAURI_COMMANDS.acpStatus:
    case TAURI_COMMANDS.acpConnect:
    case TAURI_COMMANDS.acpPrompt:
    case TAURI_COMMANDS.acpDisconnect:
    case TAURI_COMMANDS.checkAppUpdate:
    case TAURI_COMMANDS.restartToApplyUpdate:
      throw new PreviewUnsupportedError(cmd);

    case TAURI_COMMANDS.getDesktopState:
      return previewGetDesktopState() as CommandResult<C>;
    case TAURI_COMMANDS.updateDesktopSettings: {
      const a = args as CommandArgs<'update_desktop_settings'>;
      return previewUpdateDesktopSettings(a.settings) as CommandResult<C>;
    }
    case TAURI_COMMANDS.setHotkeyRecordingMode:
      return false as CommandResult<C>;
    case TAURI_COMMANDS.summonEdge: {
      const a = args as CommandArgs<'summon_edge'>;
      previewSummonEdge(a.edge);
      return undefined as CommandResult<C>;
    }
    case TAURI_COMMANDS.resizeEdgeDrawer: {
      const a = args as CommandArgs<'resize_edge_drawer'>;
      return previewResizeEdgeDrawer(a) as CommandResult<C>;
    }
    case TAURI_COMMANDS.setWindowHidden: {
      const a = args as CommandArgs<'set_window_hidden'>;
      previewSetWindowHidden(a.hidden);
      return undefined as CommandResult<C>;
    }
    case TAURI_COMMANDS.openExternalUrl: {
      const a = args as CommandArgs<'open_external_url'>;
      previewOpenExternalUrl(a.url);
      return undefined as CommandResult<C>;
    }
    case TAURI_COMMANDS.getStorageStats:
      return previewGetStorageStats() as CommandResult<C>;
    case TAURI_COMMANDS.compactToolHistory: {
      const a = args as CommandArgs<'compact_tool_history'>;
      return previewCompactToolHistory(a?.options ?? undefined) as CommandResult<C>;
    }

    // Quick Capture
    case TAURI_COMMANDS.quickCaptureSummon:
      previewQuickCaptureSummon();
      return undefined as CommandResult<C>;
    case TAURI_COMMANDS.quickCaptureHide:
      return undefined as CommandResult<C>;
    case TAURI_COMMANDS.quickCaptureGetContext:
      return previewQuickCaptureGetContext() as CommandResult<C>;
    case TAURI_COMMANDS.quickCaptureReadClipboard:
      return previewQuickCaptureReadClipboard() as CommandResult<C>;
    case TAURI_COMMANDS.quickCaptureCaptureScreenshot:
      return null as CommandResult<C>;
    case TAURI_COMMANDS.quickCaptureDispatch: {
      const a = args as CommandArgs<'quick_capture_dispatch'>;
      return previewQuickCaptureDispatch(a.args) as CommandResult<C>;
    }
    case TAURI_COMMANDS.quickCaptureSaveNote: {
      const a = args as CommandArgs<'quick_capture_save_note'>;
      return previewQuickCaptureSaveNote(a.args) as CommandResult<C>;
    }

    // Canvas
    case TAURI_COMMANDS.listCanvases:
      return loadPreviewCanvases() as CommandResult<C>;
    case TAURI_COMMANDS.createCanvas: {
      const a = args as CommandArgs<'create_canvas'>;
      return previewCreateCanvas(a) as CommandResult<C>;
    }
    case TAURI_COMMANDS.renameCanvas: {
      const a = args as CommandArgs<'rename_canvas'>;
      return previewRenameCanvas(a.id, a.name) as CommandResult<C>;
    }
    case TAURI_COMMANDS.deleteCanvas: {
      const a = args as CommandArgs<'delete_canvas'>;
      return previewDeleteCanvas(a.id) as CommandResult<C>;
    }
    case TAURI_COMMANDS.switchCanvas: {
      const a = args as CommandArgs<'switch_canvas'>;
      return previewSwitchCanvas(a.canvasId) as CommandResult<C>;
    }
    case TAURI_COMMANDS.listCanvasViewports:
      return loadPreviewViewportsByCanvas() as CommandResult<C>;
    case TAURI_COMMANDS.saveCanvasViewport: {
      const a = args as CommandArgs<'save_canvas_viewport'>;
      return previewSaveCanvasViewport(a.canvasId, a.viewport) as CommandResult<C>;
    }
    case TAURI_COMMANDS.listCanvasZones: {
      const a = args as CommandArgs<'list_canvas_zones'>;
      return previewListCanvasZones(a.canvasId) as CommandResult<C>;
    }
    case TAURI_COMMANDS.upsertCanvasZone: {
      const a = args as CommandArgs<'upsert_canvas_zone'>;
      return previewUpsertCanvasZone(a.zone) as CommandResult<C>;
    }
    case TAURI_COMMANDS.deleteCanvasZone: {
      const a = args as CommandArgs<'delete_canvas_zone'>;
      return previewDeleteCanvasZone(a.id) as CommandResult<C>;
    }
    case TAURI_COMMANDS.removeWidgetFromCanvas: {
      const a = args as CommandArgs<'remove_widget_from_canvas'>;
      return previewRemoveWidgetFromCanvas(a.canvasId, a.widgetId) as CommandResult<C>;
    }
    case TAURI_COMMANDS.saveLayout: {
      const a = args as CommandArgs<'save_layout'>;
      savePreviewLayout(a.item);
      return undefined as CommandResult<C>;
    }
    case TAURI_COMMANDS.placeCard: {
      const a = args as CommandArgs<'place_card'>;
      return previewPlaceCard(a.args) as CommandResult<C>;
    }
    case TAURI_COMMANDS.autoLayoutCanvas: {
      const a = args as CommandArgs<'auto_layout_canvas'>;
      return previewAutoLayoutCanvas(a) as CommandResult<C>;
    }
    case TAURI_COMMANDS.gatherSessionArtifacts: {
      const a = args as CommandArgs<'gather_session_artifacts'>;
      return previewGatherSessionArtifacts(a) as CommandResult<C>;
    }

    // Widgets & Secrets & AI Actions & Media Export
    case TAURI_COMMANDS.listWidgetsWithState: {
      const a = args as CommandArgs<'list_widgets_with_state'>;
      return previewListWidgetsWithState(a.canvasId) as CommandResult<C>;
    }
    case TAURI_COMMANDS.saveWidgetState: {
      const a = args as CommandArgs<'save_widget_state'>;
      const stateRecord =
        a.state && typeof a.state === 'object' && !Array.isArray(a.state)
          ? (a.state as Record<string, unknown>)
          : {};
      savePreviewState(a.widgetId, stateRecord);
      return undefined as CommandResult<C>;
    }
    case TAURI_COMMANDS.saveWidgetConfig: {
      const a = args as CommandArgs<'save_widget_config'>;
      return previewSaveWidgetConfig(a.widgetId, a.config) as CommandResult<C>;
    }
    case TAURI_COMMANDS.setWidgetAiReadable: {
      const a = args as CommandArgs<'set_widget_ai_readable'>;
      return previewSetWidgetAiReadable(a.widgetId, a.allowAiRead) as CommandResult<C>;
    }
    case TAURI_COMMANDS.executeWidgetAction: {
      const a = args as CommandArgs<'execute_widget_action'>;
      return (await previewExecuteWidgetAction(a)) as CommandResult<C>;
    }
    case TAURI_COMMANDS.installWidgetPackage: {
      const a = args as CommandArgs<'install_widget_package'>;
      previewInstallWidgetPackage(a.package);
      return undefined as CommandResult<C>;
    }
    case TAURI_COMMANDS.getRecentTopicEvents: {
      const a = args as CommandArgs<'get_recent_topic_events'>;
      return previewGetRecentTopicEvents(a.topics) as CommandResult<C>;
    }
    case TAURI_COMMANDS.saveExportedMediaFile: {
      const a = args as CommandArgs<'save_exported_media_file'>;
      return previewSaveExportedMediaFile(a) as CommandResult<C>;
    }
    case TAURI_COMMANDS.setSecret: {
      const a = args as CommandArgs<'set_secret'>;
      previewSetSecret(a.key);
      return undefined as CommandResult<C>;
    }
    case TAURI_COMMANDS.deleteSecret: {
      const a = args as CommandArgs<'delete_secret'>;
      return previewDeleteSecret(a.key) as CommandResult<C>;
    }
    case TAURI_COMMANDS.listSecretKeys:
      return loadPreviewSecretKeys() as CommandResult<C>;
    case TAURI_COMMANDS.deleteWidget: {
      const a = args as CommandArgs<'delete_widget'>;
      return previewDeleteWidget(a.widgetId) as CommandResult<C>;
    }
    case TAURI_COMMANDS.startWidgetAiAction: {
      const a = args as CommandArgs<'start_widget_ai_action'>;
      return previewStartWidgetAiAction(a.args) as CommandResult<C>;
    }
    case TAURI_COMMANDS.cancelWidgetAiAction: {
      const a = args as CommandArgs<'cancel_widget_ai_action'>;
      return previewCancelWidgetAiAction(a.runId) as CommandResult<C>;
    }
    case TAURI_COMMANDS.adoptWidgetAiAction: {
      const a = args as CommandArgs<'adopt_widget_ai_action'>;
      return previewAdoptWidgetAiAction(a.args) as CommandResult<C>;
    }

    // Artifacts
    case TAURI_COMMANDS.widgetActivateArtifactLive: {
      const a = args as CommandArgs<'widget_activate_artifact_live'>;
      return previewActivateArtifactLive(a) as CommandResult<C>;
    }
    case TAURI_COMMANDS.widgetSetArtifactFeedbackEnabled: {
      const a = args as CommandArgs<'widget_set_artifact_feedback_enabled'>;
      return previewSetArtifactFeedbackEnabled(a.widgetId, a.enabled) as CommandResult<C>;
    }
    case TAURI_COMMANDS.widgetPauseArtifactLive: {
      const a = args as CommandArgs<'widget_pause_artifact_live'>;
      return previewPauseArtifactLive(a.widgetId) as CommandResult<C>;
    }
    case TAURI_COMMANDS.widgetRefreshArtifactLive: {
      const a = args as CommandArgs<'widget_refresh_artifact_live'>;
      return previewRefreshArtifactLive(a.widgetId) as CommandResult<C>;
    }
    case TAURI_COMMANDS.widgetPromoteArtifact: {
      const a = args as CommandArgs<'widget_promote_artifact'>;
      return previewPromoteArtifact(a.widgetId) as CommandResult<C>;
    }
    case TAURI_COMMANDS.widgetArchiveArtifact: {
      const a = args as CommandArgs<'widget_archive_artifact'>;
      return previewArchiveArtifact(a.widgetId) as CommandResult<C>;
    }
    case TAURI_COMMANDS.widgetRestoreArtifact: {
      const a = args as CommandArgs<'widget_restore_artifact'>;
      return previewRestoreArtifact(a) as CommandResult<C>;
    }
    case TAURI_COMMANDS.widgetListArchivedArtifacts:
      return previewListArchivedArtifacts() as CommandResult<C>;
    case TAURI_COMMANDS.widgetClearArchivedArtifacts: {
      const a = args as CommandArgs<'widget_clear_archived_artifacts'>;
      return previewClearArchivedArtifacts(a.confirmed) as CommandResult<C>;
    }
    case TAURI_COMMANDS.exportArtifactFile: {
      const a = args as CommandArgs<'export_artifact_file'>;
      return previewExportArtifactFile(a.widgetId) as CommandResult<C>;
    }

    // Shared Resolvers
    case TAURI_COMMANDS.listSharedResolvers:
      return previewListSharedResolvers() as CommandResult<C>;
    case TAURI_COMMANDS.saveSharedResolver: {
      const a = args as CommandArgs<'save_shared_resolver'>;
      return previewSaveSharedResolver(a.spec) as CommandResult<C>;
    }
    case TAURI_COMMANDS.deleteSharedResolver: {
      const a = args as CommandArgs<'delete_shared_resolver'>;
      return previewDeleteSharedResolver(a.id) as CommandResult<C>;
    }
    case TAURI_COMMANDS.resetSharedResolver: {
      const a = args as CommandArgs<'reset_shared_resolver'>;
      return previewResetSharedResolver(a.id) as CommandResult<C>;
    }
    case TAURI_COMMANDS.testSharedResolver: {
      const a = args as CommandArgs<'test_shared_resolver'>;
      return previewTestSharedResolver(a) as CommandResult<C>;
    }
    case TAURI_COMMANDS.promoteWidgetResolverToShared: {
      const a = args as CommandArgs<'promote_widget_resolver_to_shared'>;
      return previewPromoteWidgetResolverToShared(a) as CommandResult<C>;
    }

    // ACP
    case TAURI_COMMANDS.acpDetectAgents:
      return [] as CommandResult<C>;
    case TAURI_COMMANDS.acpDefaultCwd:
      return (loadPreviewRecentCwds()[0] ?? '~/workspace') as CommandResult<C>;
    case TAURI_COMMANDS.acpListSessions: {
      const a = (args as CommandArgs<'acp_list_sessions'>) ?? undefined;
      return previewAcpListSessions(a?.canvasId) as CommandResult<C>;
    }
    case TAURI_COMMANDS.acpGetDrawerSession: {
      const a = args as CommandArgs<'acp_get_drawer_session'>;
      return previewAcpGetDrawerSession(a.args) as CommandResult<C>;
    }
    case TAURI_COMMANDS.acpCreateSession: {
      const a = args as CommandArgs<'acp_create_session'>;
      return previewAcpCreateSession(a.args) as CommandResult<C>;
    }
    case TAURI_COMMANDS.acpUpdateSessionLayout: {
      const a = args as CommandArgs<'acp_update_session_layout'>;
      return previewAcpUpdateSessionLayout(a.args) as CommandResult<C>;
    }
    case TAURI_COMMANDS.acpUpdateSessionConfig: {
      const a = args as CommandArgs<'acp_update_session_config'>;
      return previewAcpUpdateSessionConfig(a.args) as CommandResult<C>;
    }
    case TAURI_COMMANDS.acpSendSessionPrompt: {
      const a = args as CommandArgs<'acp_send_session_prompt'>;
      return previewAcpSendSessionPrompt(a) as CommandResult<C>;
    }
    case TAURI_COMMANDS.acpRemoveQueuedPrompt: {
      const a = args as CommandArgs<'acp_remove_queued_prompt'>;
      return previewAcpRemoveQueuedPrompt(a.sessionId, a.index) as CommandResult<C>;
    }
    case TAURI_COMMANDS.acpRunQueuedPrompt: {
      const a = args as CommandArgs<'acp_run_queued_prompt'>;
      return (await previewAcpRunQueuedPrompt(a)) as CommandResult<C>;
    }
    case TAURI_COMMANDS.acpGetSessionSnapshot: {
      const a = args as CommandArgs<'acp_get_session_snapshot'>;
      return previewAcpGetSessionSnapshot(a.sessionId) as CommandResult<C>;
    }
    case TAURI_COMMANDS.acpGetSessionTimeline: {
      const a = args as CommandArgs<'acp_get_session_timeline'>;
      return previewAcpGetSessionTimeline(a.sessionId) as CommandResult<C>;
    }
    case TAURI_COMMANDS.acpGetSessionTimelinePage: {
      const a = args as CommandArgs<'acp_get_session_timeline_page'>;
      return previewAcpGetSessionTimelinePage(a.args) as CommandResult<C>;
    }
    case TAURI_COMMANDS.acpCancelSession: {
      const a = args as CommandArgs<'acp_cancel_session'>;
      return previewAcpCancelSession(a.sessionId) as CommandResult<C>;
    }
    case TAURI_COMMANDS.acpRespondPermission: {
      const a = args as CommandArgs<'acp_respond_permission'>;
      previewAcpRespondPermission(a.args);
      return undefined as CommandResult<C>;
    }
    case TAURI_COMMANDS.acpDisconnectSession: {
      const a = args as CommandArgs<'acp_disconnect_session'>;
      return previewAcpDisconnectSession(a.sessionId) as CommandResult<C>;
    }
    case TAURI_COMMANDS.acpShutdownAllHosts:
      return previewAcpShutdownAllHosts() as CommandResult<C>;
    case TAURI_COMMANDS.acpResetSession: {
      const a = args as CommandArgs<'acp_reset_session'>;
      return previewAcpResetSession(a.sessionId) as CommandResult<C>;
    }
    case TAURI_COMMANDS.acpDestroySession: {
      const a = args as CommandArgs<'acp_destroy_session'>;
      return previewAcpDestroySession(a.sessionId, a.cascadeArtifacts) as CommandResult<C>;
    }
    case TAURI_COMMANDS.acpSetSessionModel: {
      const a = args as CommandArgs<'acp_set_session_model'>;
      return previewAcpSetSessionModel(a.args) as CommandResult<C>;
    }
    case TAURI_COMMANDS.acpSetSessionThoughtLevel: {
      const a = args as CommandArgs<'acp_set_session_thought_level'>;
      return previewAcpSetSessionThoughtLevel(a.args) as CommandResult<C>;
    }
    case TAURI_COMMANDS.acpSetSessionPermissionMode: {
      const a = args as CommandArgs<'acp_set_session_permission_mode'>;
      return previewAcpSetSessionPermissionMode(a.args) as CommandResult<C>;
    }
    case TAURI_COMMANDS.acpSyncSessionTimeline: {
      const a = args as CommandArgs<'acp_sync_session_timeline'>;
      return previewAcpSyncSessionTimeline(a.args) as CommandResult<C>;
    }
    case TAURI_COMMANDS.acpArchiveSession: {
      const a = args as CommandArgs<'acp_archive_session'>;
      return previewAcpArchiveSession(a.args) as CommandResult<C>;
    }
    case TAURI_COMMANDS.acpArchiveSessionsBatch: {
      const a = args as CommandArgs<'acp_archive_sessions_batch'>;
      return previewAcpArchiveSessionsBatch(a.args) as CommandResult<C>;
    }
    case TAURI_COMMANDS.acpRestoreSession: {
      const a = args as CommandArgs<'acp_restore_session'>;
      return previewAcpRestoreSession(a.args) as CommandResult<C>;
    }
    case TAURI_COMMANDS.acpListRecentCwds:
      return loadPreviewRecentCwds() as CommandResult<C>;
    case TAURI_COMMANDS.acpRemoveRecentCwd: {
      const a = args as CommandArgs<'acp_remove_recent_cwd'>;
      return previewAcpRemoveRecentCwd(a.args.cwd) as CommandResult<C>;
    }
    case TAURI_COMMANDS.acpSaveInlineAttachment: {
      const a = args as CommandArgs<'acp_save_inline_attachment'>;
      return previewAcpSaveInlineAttachment(a.args) as CommandResult<C>;
    }
    case TAURI_COMMANDS.acpReadAttachmentPreview: {
      const a = args as CommandArgs<'acp_read_attachment_preview'>;
      return previewAcpReadAttachmentPreview(a.args.path) as CommandResult<C>;
    }
    case TAURI_COMMANDS.acpTakeAutoResumeNotice:
      return null as CommandResult<C>;
    case TAURI_COMMANDS.acpProbeEngineCapabilities: {
      const a = args as CommandArgs<'acp_probe_engine_capabilities'>;
      return previewAcpProbeCapabilities(a.args.engine) as CommandResult<C>;
    }
    case TAURI_COMMANDS.acpGetObserverStatus:
      return null as CommandResult<C>;

    // Graph
    case TAURI_COMMANDS.artifactGraphRead: {
      const a = args as CommandArgs<'artifact_graph_read'>;
      return previewArtifactGraphRead(a.args) as CommandResult<C>;
    }
    case TAURI_COMMANDS.artifactGraphFork: {
      const a = args as CommandArgs<'artifact_graph_fork'>;
      return previewArtifactGraphFork(a.args) as CommandResult<C>;
    }

    // Rich
    case TAURI_COMMANDS.artifactRichHistoryMeta: {
      const a = args as CommandArgs<'artifact_rich_history_meta'>;
      return previewRichHistoryMeta(a.args.artifactId) as CommandResult<C>;
    }
    case TAURI_COMMANDS.artifactRichStepRead: {
      const a = args as CommandArgs<'artifact_rich_step_read'>;
      return previewRichStepRead(a.args) as CommandResult<C>;
    }
    case TAURI_COMMANDS.artifactSeriesCounts: {
      const a = args as CommandArgs<'artifact_series_counts'>;
      return previewArtifactSeriesCounts(a.args.seriesKeys ?? []) as CommandResult<C>;
    }
    case TAURI_COMMANDS.artifactSeriesHistoryRead: {
      const a = args as CommandArgs<'artifact_series_history_read'>;
      return previewArtifactSeriesHistoryRead(a.args) as CommandResult<C>;
    }

    // Search
    case TAURI_COMMANDS.searchWorkspaceContent: {
      const a = args as CommandArgs<'search_workspace_content'>;
      return previewSearchWorkspaceContent(a.args) as CommandResult<C>;
    }

    // Notifications
    case TAURI_COMMANDS.listBusTopics:
      return previewListBusTopicsForWorkspace() as CommandResult<C>;
    case TAURI_COMMANDS.busSendTestPush: {
      const events = buildPreviewDemoBusEvents();
      emitLocalPreviewBusEvents(events);
      return {
        sentCount: events.length,
        events,
      } as CommandResult<C>;
    }
    case TAURI_COMMANDS.listNotificationRules:
      return loadPreviewRules() as CommandResult<C>;
    case TAURI_COMMANDS.saveNotificationRule: {
      const a = args as CommandArgs<'save_notification_rule'>;
      return previewSaveNotificationRule(a.rule) as CommandResult<C>;
    }
    case TAURI_COMMANDS.setNotificationRuleEnabled: {
      const a = args as CommandArgs<'set_notification_rule_enabled'>;
      return previewSetNotificationRuleEnabled(a.id, a.enabled) as CommandResult<C>;
    }
    case TAURI_COMMANDS.deleteNotificationRule: {
      const a = args as CommandArgs<'delete_notification_rule'>;
      return previewDeleteNotificationRule(a.id) as CommandResult<C>;
    }
    case TAURI_COMMANDS.testFireNotificationRule: {
      const a = args as CommandArgs<'test_fire_notification_rule'>;
      return previewTestFireNotificationRule(a) as CommandResult<C>;
    }
    case TAURI_COMMANDS.getNotificationSettings:
      return loadPreviewNotifSettings() as CommandResult<C>;
    case TAURI_COMMANDS.updateNotificationSettings: {
      const a = args as CommandArgs<'update_notification_settings'>;
      return previewUpdateNotificationSettings(a.settings) as CommandResult<C>;
    }
    case TAURI_COMMANDS.getOsNotificationPermission:
      return previewGetOsNotificationPermission() as CommandResult<C>;
    case TAURI_COMMANDS.requestOsNotificationPermission:
      return (await previewRequestOsNotificationPermission()) as CommandResult<C>;
    case TAURI_COMMANDS.sendTestOsNotification: {
      const a = args as CommandArgs<'send_test_os_notification'>;
      return previewSendTestOsNotification(a.title, a.body) as CommandResult<C>;
    }
    case TAURI_COMMANDS.listNotificationHistory: {
      const a = args as CommandArgs<'list_notification_history'>;
      const limit = a.limit ?? 200;
      return loadPreviewNotifHistory().slice(0, Math.max(0, limit)) as CommandResult<C>;
    }
    case TAURI_COMMANDS.markNotificationHistoryRead: {
      const a = args as CommandArgs<'mark_notification_history_read'>;
      return previewMarkNotificationHistoryRead(a.id) as CommandResult<C>;
    }
    case TAURI_COMMANDS.clearNotificationHistory:
      return previewClearNotificationHistory() as CommandResult<C>;
    case TAURI_COMMANDS.listAcpRoutingHistory: {
      const a = args as CommandArgs<'list_acp_routing_history'>;
      const limit = a.limit ?? 200;
      return loadPreviewRoutingHistory().slice(0, Math.max(0, limit)) as CommandResult<C>;
    }
    case TAURI_COMMANDS.clearAcpRoutingHistory:
      return previewClearAcpRoutingHistory() as CommandResult<C>;
    case TAURI_COMMANDS.listScheduledTriggers:
      return previewListScheduledTriggers() as CommandResult<C>;
    case TAURI_COMMANDS.saveScheduledTrigger: {
      const a = args as CommandArgs<'save_scheduled_trigger'>;
      return previewSaveScheduledTrigger(a.trigger) as CommandResult<C>;
    }
    case TAURI_COMMANDS.setScheduledTriggerEnabled: {
      const a = args as CommandArgs<'set_scheduled_trigger_enabled'>;
      return previewSetScheduledTriggerEnabled(a.id, a.enabled) as CommandResult<C>;
    }
    case TAURI_COMMANDS.deleteScheduledTrigger: {
      const a = args as CommandArgs<'delete_scheduled_trigger'>;
      return previewDeleteScheduledTrigger(a.id) as CommandResult<C>;
    }
    case TAURI_COMMANDS.testFireScheduledTrigger: {
      const a = args as CommandArgs<'test_fire_scheduled_trigger'>;
      return previewTestFireScheduledTrigger(a) as CommandResult<C>;
    }
    case TAURI_COMMANDS.listWebhookTargets:
      return previewListWebhookTargets() as CommandResult<C>;
    case TAURI_COMMANDS.saveWebhookTarget: {
      const a = args as CommandArgs<'save_webhook_target'>;
      return previewSaveWebhookTarget(a.target) as CommandResult<C>;
    }
    case TAURI_COMMANDS.setWebhookTargetEnabled: {
      const a = args as CommandArgs<'set_webhook_target_enabled'>;
      return previewSetWebhookTargetEnabled(a.id, a.enabled) as CommandResult<C>;
    }
    case TAURI_COMMANDS.deleteWebhookTarget: {
      const a = args as CommandArgs<'delete_webhook_target'>;
      return previewDeleteWebhookTarget(a.id) as CommandResult<C>;
    }
    case TAURI_COMMANDS.testSendWebhookTarget: {
      const a = args as CommandArgs<'test_send_webhook_target'>;
      return previewTestSendWebhookTarget(a) as CommandResult<C>;
    }
    case TAURI_COMMANDS.listWebhookDeliveries: {
      const a = args as CommandArgs<'list_webhook_deliveries'>;
      return previewListWebhookDeliveries(a?.targetId, a?.limit) as CommandResult<C>;
    }
    case TAURI_COMMANDS.clearWebhookDeliveries:
      return previewClearWebhookDeliveries() as CommandResult<C>;

    // HITL
    case TAURI_COMMANDS.listHitlCards:
      return previewListHitlCards() as CommandResult<C>;
    case TAURI_COMMANDS.submitHitlResponse: {
      const a = args as CommandArgs<'submit_hitl_response'>;
      return previewSubmitHitlResponse(a.submission) as CommandResult<C>;
    }
    case TAURI_COMMANDS.dismissHitlPresentCard: {
      const a = args as CommandArgs<'dismiss_hitl_present_card'>;
      return previewDismissHitlPresentCard(a.cardId) as CommandResult<C>;
    }
    case TAURI_COMMANDS.clearCompletedPresentCards:
      return previewClearCompletedPresentCards() as CommandResult<C>;
    case TAURI_COMMANDS.clearAllPresentCards:
      return previewClearAllPresentCards() as CommandResult<C>;

    // Updater
    case TAURI_COMMANDS.getAppUpdateState:
      return previewGetAppUpdateState() as CommandResult<C>;
    case TAURI_COMMANDS.downloadAndInstallAppUpdate:
      return previewDownloadAndInstallAppUpdate() as CommandResult<C>;
    case TAURI_COMMANDS.skipAppUpdateVersion: {
      const a = args as CommandArgs<'skip_app_update_version'>;
      return previewSkipAppUpdateVersion(a.version) as CommandResult<C>;
    }
  }
}

function emitLocalPreviewBusEvents(events: readonly BusEvent[]): void {
  ensurePreviewWindowBridge();
  for (const event of events) {
    emitPreviewBusEvent(event);
  }
  evaluatePreviewBusEventsAndEmit(events);
}

export const previewTransport: Transport = {
  mode: 'preview',

  invoke<C extends CommandName>(
    cmd: C,
    ...rest: undefined extends CommandArgs<C> ? [args?: CommandArgs<C>] : [args: CommandArgs<C>]
  ): Promise<CommandResult<C>> {
    ensurePreviewWindowBridge();
    const args = rest[0] as CommandArgs<C>;
    return dispatchPreviewCommand(cmd, args);
  },

  listenHostEvent(eventName, handler) {
    ensurePreviewWindowBridge();
    return listenPreviewHostEvent(eventName, handler);
  },

  onceHostEvent(eventName, handler) {
    ensurePreviewWindowBridge();
    return oncePreviewHostEvent(eventName, handler);
  },

  connectBusSocket(_wsUrl, handlers) {
    ensurePreviewWindowBridge();
    return connectPreviewBusSocket(handlers);
  },

  async listenWebviewDragDrop() {
    return () => {};
  },

  getHostWindowControls() {
    return null;
  },

  publishLocalBusEvents(events) {
    emitLocalPreviewBusEvents(events);
  },
};
