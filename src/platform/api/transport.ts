import type {
  AcpArchiveBatchArgs,
  AcpArchiveBatchResult,
  AcpArchiveSessionArgs,
  AcpAutoResumeNotice,
  AcpConnectArgs,
  AcpCreateSessionArgs,
  AcpEngineCapabilitiesProbe,
  AcpEnsureDrawerArgs,
  AcpListTimelinePageArgs,
  AcpModelSetResult,
  AcpObserverSessionStatusSnapshot,
  AcpPickAttachmentsArgs,
  AcpPickDirectoryArgs,
  AcpPrepareAttachmentPathsArgs,
  AcpProbeEngineCapabilitiesArgs,
  AcpPromptAttachment,
  AcpRespondPermissionArgs,
  AcpRestoreSessionArgs,
  AcpRoutingHistoryEntry,
  AcpSaveInlineAttachmentArgs,
  AcpSendOutcome,
  AcpSessionCardRecord,
  AcpSessionTimelineSnapshot,
  AcpSetPermissionModeArgs,
  AcpSetSessionModelArgs,
  AcpSetSessionThoughtLevelArgs,
  AcpStatusDto,
  AcpSyncSessionTimelineArgs,
  AcpThoughtLevelSetResult,
  AcpTimelineEntry,
  AcpTimelinePage,
  AcpUpdateSessionConfigArgs,
  AcpUpdateSessionLayoutArgs,
  ActionExecutionResult,
  AdoptWidgetAiActionArgs,
  AffectedArtifactsSummary,
  AiActionBackfillOutcome,
  AppUpdateProgress,
  AppUpdateState,
  ArtifactFileExportResult,
  ArtifactGraphForkArgs,
  ArtifactGraphReadArgs,
  ArtifactRichHistoryMetaArgs,
  ArtifactRichStepReadArgs,
  ArtifactSeriesCountsArgs,
  ArtifactSeriesHistoryResponse,
  ArtifactSeriesMetaSummary,
  ArtifactSeriesReadArgs,
  ArtifactSourceReloadResult,
  AutoLayoutCanvasResult,
  BusEvent,
  BusTestPushResult,
  CanvasInfo,
  CanvasLayoutItem,
  CanvasViewport,
  CanvasZone,
  CascadeArtifactsPolicy,
  DesktopSettings,
  DesktopStateDto,
  DetectedAcpAgent,
  EdgeDirection,
  EdgeDrawerResizeDto,
  EdgeModeChangedPayload,
  ExportedMediaFileResult,
  GatherSessionArtifactsResult,
  GraphArtifactSnapshot,
  GraphForkResult,
  HitlAskResult,
  HitlAskSubmission,
  HitlClearResult,
  HitlInboxSnapshot,
  NotificationHistoryEntry,
  NotificationRule,
  NotificationSettings,
  NotificationTriggerEvent,
  OsNotificationPermissionInfo,
  OsNotificationTestResult,
  PlaceCardArgs,
  PlaceCardResult,
  PromoteWidgetResolverResult,
  QuickCaptureAttachmentPreview,
  QuickCaptureClipboardSnapshot,
  QuickCaptureContextDto,
  QuickCaptureDispatchArgs,
  QuickCaptureDispatchOutcome,
  QuickCaptureSaveNoteArgs,
  QuickCaptureSaveNoteOutcome,
  RichArtifactHistoryMeta,
  RichArtifactStepSnapshot,
  RuntimeInfo,
  SandboxContextRequest,
  SandboxContextResult,
  SandboxVerifyRequest,
  ScheduleTestFireResult,
  ScheduledTrigger,
  SharedResolverSpec,
  SharedResolverSummary,
  SharedResolverTestResult,
  StartWidgetAiActionArgs,
  StartWidgetAiActionOutcome,
  StorageCompactOptionsDto,
  StorageCompactResultDto,
  StorageStatsDto,
  TopicSummary,
  WebhookDeliveryEntry,
  WebhookTarget,
  WebhookTestSendResult,
  WidgetBundle,
  WidgetConfigRecord,
  WidgetPackage,
  WidgetVerifyResult,
  WorkspaceSearchHit,
  WorkspaceSearchQuery,
} from '@contracts';
import type { TauriCommandName } from './commands';

export type UnlistenFn = () => void;

export const HOST_EVENT_NAMES = {
  acpEvent: 'acp-event',
  widgetAiEvent: 'widget-ai-event',
  appUpdateStateChanged: 'app-update-state-changed',
  appUpdateProgress: 'app-update-progress',
  openAppUpdateModal: 'open-app-update-modal',
  appUpdateActiveAcpOverride: 'app-update-active-acp-override',
  windowFocusChanged: 'window-focus-changed',
  windowVisibilityChanged: 'window-visibility-changed',
  desktopStateChanged: 'desktop-state-changed',
  desktopSettingsChanged: 'desktop-settings-changed',
  edgeModeChanged: 'edge-mode-changed',
  canvasSwitched: 'canvas-switched',
  canvasListChanged: 'canvas-list-changed',
  openSettings: 'open-settings',
  notificationFired: 'notification-fired',
  notificationSettingsChanged: 'notification-settings-changed',
  acpRoutingUpdated: 'acp-routing-updated',
  quickCaptureOpened: 'quick-capture-opened',
  quickCaptureClipboard: 'quick-capture-clipboard',
} as const;

export interface ActiveAcpSessionsOverridePayload {
  count: number;
  runningCount: number;
  waitingCount: number;
  titles: string[];
}

export interface HostEventPayloadMap {
  'acp-event': unknown;
  'widget-ai-event': unknown;
  'app-update-state-changed': AppUpdateState;
  'app-update-progress': AppUpdateProgress;
  'open-app-update-modal': boolean;
  'app-update-active-acp-override': ActiveAcpSessionsOverridePayload | null;
  'window-focus-changed': boolean;
  'window-visibility-changed': boolean;
  'desktop-state-changed': DesktopStateDto;
  'desktop-settings-changed': DesktopSettings;
  'edge-mode-changed': EdgeModeChangedPayload;
  'canvas-switched': string;
  'canvas-list-changed': unknown;
  'open-settings': boolean;
  'notification-fired': NotificationTriggerEvent;
  'notification-settings-changed': NotificationSettings;
  'acp-routing-updated': AcpRoutingHistoryEntry;
  'quick-capture-opened': boolean;
  'quick-capture-clipboard': QuickCaptureClipboardSnapshot;
}

export type HostEventName = keyof HostEventPayloadMap;

export type HostDragDropPayload =
  | { type: 'enter'; paths: string[]; position: { x: number; y: number } }
  | { type: 'over'; position: { x: number; y: number } }
  | { type: 'drop'; paths: string[]; position: { x: number; y: number } }
  | { type: 'leave' };

export interface HostWindowControls {
  minimize: () => Promise<void>;
  toggleMaximize: () => Promise<void>;
  isMaximized: () => Promise<boolean>;
  close: () => Promise<void>;
  hide: () => Promise<void>;
  onResized: (handler: () => void) => Promise<UnlistenFn>;
}

export type BusSocketInboundMessage =
  | BusEvent
  | ({ type: 'widget.verify.request' } & SandboxVerifyRequest)
  | ({ type: 'widget.context.request' } & SandboxContextRequest)
  | { type: 'notification.fired'; notification: NotificationTriggerEvent }
  | { type: 'acp.routing.updated'; entry: AcpRoutingHistoryEntry };

export interface BusSocketHandlers {
  onWidgetVerifyRequest: (request: SandboxVerifyRequest) => Promise<WidgetVerifyResult>;
  onWidgetContextRequest: (request: SandboxContextRequest) => Promise<SandboxContextResult>;
  onNotificationFired: (notification: NotificationTriggerEvent) => void;
  onAcpRoutingUpdated: (entry: AcpRoutingHistoryEntry) => void;
  onBusEvent: (event: BusEvent) => Promise<void> | void;
}

export interface BusSocketConnection {
  close: () => void;
}

export interface CommandSpecMap {
  // Desktop
  get_runtime_info: { args: undefined; result: RuntimeInfo };
  get_desktop_state: { args: undefined; result: DesktopStateDto };
  update_desktop_settings: { args: { settings: DesktopSettings }; result: DesktopSettings };
  set_hotkey_recording_mode: { args: { active: boolean }; result: boolean };
  toggle_window_visibility: { args: undefined; result: void };
  summon_edge: { args: { edge: EdgeDirection | null }; result: void };
  resize_edge_drawer: {
    args: {
      edge: EdgeDirection;
      sizePx?: number | null;
      sizePercent?: number | null;
      persist?: boolean | null;
    };
    result: EdgeDrawerResizeDto;
  };
  set_window_hidden: { args: { hidden: boolean }; result: void };
  open_external_url: { args: { url: string }; result: void };
  get_storage_stats: { args: undefined; result: StorageStatsDto };
  compact_tool_history: {
    args: { options?: StorageCompactOptionsDto | null } | undefined;
    result: StorageCompactResultDto;
  };

  // Quick Capture
  quick_capture_summon: { args: undefined; result: void };
  quick_capture_hide: { args: { restoreFocus?: boolean | null }; result: void };
  quick_capture_get_context: { args: undefined; result: QuickCaptureContextDto };
  quick_capture_read_clipboard: { args: undefined; result: QuickCaptureClipboardSnapshot };
  quick_capture_capture_screenshot: {
    args: undefined;
    result: QuickCaptureAttachmentPreview | null;
  };
  quick_capture_dispatch: {
    args: { args: QuickCaptureDispatchArgs };
    result: QuickCaptureDispatchOutcome;
  };
  quick_capture_save_note: {
    args: { args: QuickCaptureSaveNoteArgs };
    result: QuickCaptureSaveNoteOutcome;
  };

  // Canvas
  list_canvases: { args: undefined; result: CanvasInfo[] };
  create_canvas: { args: { name: string; id?: string | null }; result: CanvasInfo };
  rename_canvas: { args: { id: string; name: string }; result: boolean };
  delete_canvas: { args: { id: string }; result: boolean };
  switch_canvas: { args: { canvasId: string }; result: DesktopSettings };
  list_canvas_viewports: { args: undefined; result: Record<string, CanvasViewport> };
  save_canvas_viewport: {
    args: { canvasId: string; viewport: CanvasViewport };
    result: CanvasViewport;
  };
  list_canvas_zones: { args: { canvasId: string | null }; result: CanvasZone[] };
  upsert_canvas_zone: { args: { zone: CanvasZone }; result: CanvasZone };
  delete_canvas_zone: { args: { id: string }; result: boolean };
  remove_widget_from_canvas: { args: { canvasId: string; widgetId: string }; result: boolean };
  save_layout: { args: { item: CanvasLayoutItem }; result: void };
  place_card: { args: { args: PlaceCardArgs }; result: PlaceCardResult };
  auto_layout_canvas: {
    args: {
      strategy: string;
      columns?: number | null;
      canvasId?: string | null;
      syncZones?: boolean | null;
    };
    result: AutoLayoutCanvasResult;
  };
  gather_session_artifacts: {
    args: { sessionId: string; canvasId?: string | null };
    result: GatherSessionArtifactsResult;
  };

  // Widgets & Secrets & AI Actions & Media Export
  list_widgets_with_state: { args: { canvasId: string | null }; result: WidgetBundle[] };
  save_widget_state: { args: { widgetId: string; state: unknown }; result: void };
  save_widget_config: {
    args: { widgetId: string; config: unknown };
    result: WidgetConfigRecord;
  };
  set_widget_ai_readable: { args: { widgetId: string; allowAiRead: boolean }; result: boolean };
  execute_widget_action: {
    args: { widgetId: string; actionId: string; confirmed: boolean; payload?: unknown };
    result: ActionExecutionResult;
  };
  install_widget_package: { args: { package: WidgetPackage }; result: void };
  get_recent_topic_events: { args: { topics: string[] }; result: BusEvent[] };
  export_widget_package: { args: { widgetId: string }; result: string };
  save_exported_media_file: {
    args: { filename: string; base64Data: string };
    result: ExportedMediaFileResult;
  };
  reveal_exported_media_file: { args: { path: string }; result: void };
  set_secret: { args: { key: string; value: string }; result: void };
  delete_secret: { args: { key: string }; result: boolean };
  list_secret_keys: { args: undefined; result: string[] };
  preview_widget_zip: { args: { bytes: number[] }; result: WidgetPackage };
  import_widget_zip: {
    args: { bytes: number[]; canvasId?: string | null };
    result: WidgetPackage;
  };
  delete_widget: { args: { widgetId: string; confirmed: boolean }; result: boolean };
  start_widget_ai_action: {
    args: { args: StartWidgetAiActionArgs };
    result: StartWidgetAiActionOutcome;
  };
  cancel_widget_ai_action: { args: { runId: string }; result: boolean };
  adopt_widget_ai_action: {
    args: { args: AdoptWidgetAiActionArgs };
    result: AiActionBackfillOutcome;
  };

  // Artifacts
  widget_activate_artifact_live: {
    args: { widgetId: string; enableFeedback?: boolean | null };
    result: WidgetPackage;
  };
  widget_set_artifact_feedback_enabled: {
    args: { widgetId: string; enabled: boolean };
    result: NotificationRule[];
  };
  widget_pause_artifact_live: { args: { widgetId: string }; result: WidgetPackage };
  widget_refresh_artifact_live: { args: { widgetId: string }; result: boolean };
  widget_promote_artifact: { args: { widgetId: string }; result: WidgetPackage };
  widget_archive_artifact: { args: { widgetId: string }; result: WidgetPackage };
  widget_restore_artifact: {
    args: { widgetId: string; fallbackCanvasId?: string | null };
    result: WidgetBundle;
  };
  widget_list_archived_artifacts: { args: undefined; result: WidgetBundle[] };
  widget_clear_archived_artifacts: {
    args: { confirmed: boolean };
    result: AffectedArtifactsSummary | string[];
  };
  reload_artifact_from_source: {
    args: { widgetId: string };
    result: ArtifactSourceReloadResult;
  };
  sync_artifact_sources: {
    args: { widgetIds: string[] };
    result: ArtifactSourceReloadResult[];
  };
  reveal_artifact_source_file: { args: { widgetId: string }; result: void };
  export_artifact_file: {
    args: { widgetId: string; targetPath?: string | null };
    result: ArtifactFileExportResult;
  };

  // Shared Resolvers
  list_shared_resolvers: { args: undefined; result: SharedResolverSummary[] };
  save_shared_resolver: { args: { spec: SharedResolverSpec }; result: SharedResolverSummary };
  delete_shared_resolver: { args: { id: string }; result: boolean };
  reset_shared_resolver: { args: { id: string }; result: SharedResolverSummary };
  test_shared_resolver: {
    args: { id: string | null; spec: SharedResolverSpec | null };
    result: SharedResolverTestResult;
  };
  promote_widget_resolver_to_shared: {
    args: {
      widgetId: string;
      privateResolverId: string;
      sharedId: string;
      name: string | null;
      description: string | null;
      allowedTargetHosts: string[] | null;
    };
    result: PromoteWidgetResolverResult;
  };

  // ACP
  acp_detect_agents: { args: undefined; result: DetectedAcpAgent[] };
  acp_default_cwd: { args: undefined; result: string };
  acp_list_sessions: { args: { canvasId?: string | null } | undefined; result: AcpSessionCardRecord[] };
  acp_get_drawer_session: {
    args: { args: AcpEnsureDrawerArgs | null };
    result: AcpSessionCardRecord | null;
  };
  acp_create_session: { args: { args: AcpCreateSessionArgs }; result: AcpSessionCardRecord };
  acp_update_session_layout: { args: { args: AcpUpdateSessionLayoutArgs }; result: boolean };
  acp_update_session_config: {
    args: { args: AcpUpdateSessionConfigArgs };
    result: AcpSessionCardRecord;
  };
  acp_prompt_session: {
    args: {
      sessionId: string;
      text: string;
      displayText?: string | null;
      attachments?: AcpPromptAttachment[] | null;
    };
    result: unknown;
  };
  acp_send_session_prompt: {
    args: {
      sessionId: string;
      text: string;
      displayText?: string | null;
      attachments?: AcpPromptAttachment[];
    };
    result: AcpSendOutcome;
  };
  acp_remove_queued_prompt: { args: { sessionId: string; index: number }; result: boolean };
  acp_run_queued_prompt: {
    args: { sessionId: string; index: number; force?: boolean };
    result: AcpSendOutcome | null;
  };
  acp_get_session_snapshot: { args: { sessionId: string }; result: AcpSessionTimelineSnapshot };
  acp_get_session_timeline: { args: { sessionId: string }; result: AcpTimelineEntry[] };
  acp_get_session_timeline_page: { args: { args: AcpListTimelinePageArgs }; result: AcpTimelinePage };
  acp_cancel_session: { args: { sessionId: string }; result: boolean };
  acp_respond_permission: { args: { args: AcpRespondPermissionArgs }; result: void };
  acp_disconnect_session: { args: { sessionId: string }; result: boolean };
  acp_shutdown_all_hosts: { args: undefined; result: number };
  acp_reset_session: { args: { sessionId: string }; result: boolean };
  acp_destroy_session: {
    args: { sessionId: string; cascadeArtifacts?: CascadeArtifactsPolicy | null };
    result: boolean;
  };
  acp_set_session_model: { args: { args: AcpSetSessionModelArgs }; result: AcpModelSetResult };
  acp_set_session_thought_level: {
    args: { args: AcpSetSessionThoughtLevelArgs };
    result: AcpThoughtLevelSetResult;
  };
  acp_set_session_permission_mode: {
    args: { args: AcpSetPermissionModeArgs };
    result: boolean;
  };
  acp_sync_session_timeline: { args: { args: AcpSyncSessionTimelineArgs }; result: boolean };
  acp_archive_session: {
    args: { args: AcpArchiveSessionArgs };
    result: AcpSessionCardRecord | null;
  };
  acp_archive_sessions_batch: {
    args: { args: AcpArchiveBatchArgs };
    result: AcpArchiveBatchResult;
  };
  acp_restore_session: {
    args: { args: AcpRestoreSessionArgs };
    result: AcpSessionCardRecord | null;
  };
  acp_list_recent_cwds: { args: undefined; result: string[] };
  acp_remove_recent_cwd: { args: { args: { cwd: string } }; result: string[] };
  acp_pick_directory: { args: { args: AcpPickDirectoryArgs | null }; result: string | null };
  acp_pick_attachments: { args: { args: AcpPickAttachmentsArgs }; result: AcpPromptAttachment[] };
  acp_prepare_attachment_paths: {
    args: { args: AcpPrepareAttachmentPathsArgs };
    result: AcpPromptAttachment[];
  };
  acp_save_inline_attachment: {
    args: { args: AcpSaveInlineAttachmentArgs };
    result: AcpPromptAttachment;
  };
  acp_read_attachment_preview: { args: { args: { path: string } }; result: string };
  acp_status: { args: { sessionId: string | null }; result: AcpStatusDto };
  acp_connect: { args: { args: AcpConnectArgs }; result: AcpStatusDto };
  acp_prompt: {
    args: { text: string; sessionId?: string | null; displayText?: string | null };
    result: unknown;
  };
  acp_disconnect: { args: { sessionId: string | null }; result: void };
  acp_take_auto_resume_notice: { args: undefined; result: AcpAutoResumeNotice | null };
  acp_probe_engine_capabilities: {
    args: { args: AcpProbeEngineCapabilitiesArgs };
    result: AcpEngineCapabilitiesProbe;
  };
  acp_get_observer_status: {
    args: { sessionId: string };
    result: AcpObserverSessionStatusSnapshot | null;
  };

  // Graph
  artifact_graph_read: { args: { args: ArtifactGraphReadArgs }; result: GraphArtifactSnapshot };
  artifact_graph_fork: { args: { args: ArtifactGraphForkArgs }; result: GraphForkResult };

  // Rich
  artifact_rich_history_meta: {
    args: { args: ArtifactRichHistoryMetaArgs };
    result: RichArtifactHistoryMeta;
  };
  artifact_rich_step_read: {
    args: { args: ArtifactRichStepReadArgs };
    result: RichArtifactStepSnapshot;
  };
  artifact_series_counts: {
    args: { args: ArtifactSeriesCountsArgs };
    result: ArtifactSeriesMetaSummary[];
  };
  artifact_series_history_read: {
    args: { args: ArtifactSeriesReadArgs };
    result: ArtifactSeriesHistoryResponse;
  };

  // Search
  search_workspace_content: { args: { args: WorkspaceSearchQuery }; result: WorkspaceSearchHit[] };

  // Notifications
  list_bus_topics: { args: undefined; result: TopicSummary[] };
  bus_send_test_push: { args: undefined; result: BusTestPushResult };
  list_notification_rules: { args: undefined; result: NotificationRule[] };
  save_notification_rule: { args: { rule: NotificationRule }; result: NotificationRule };
  set_notification_rule_enabled: { args: { id: string; enabled: boolean }; result: boolean };
  delete_notification_rule: { args: { id: string }; result: boolean };
  test_fire_notification_rule: {
    args: { id?: string | null; rule?: NotificationRule | null };
    result: NotificationTriggerEvent;
  };
  get_notification_settings: { args: undefined; result: NotificationSettings };
  update_notification_settings: {
    args: { settings: NotificationSettings };
    result: NotificationSettings;
  };
  get_os_notification_permission: { args: undefined; result: OsNotificationPermissionInfo };
  request_os_notification_permission: { args: undefined; result: OsNotificationPermissionInfo };
  send_test_os_notification: {
    args: { title: string | null; body: string | null };
    result: OsNotificationTestResult;
  };
  list_notification_history: { args: { limit: number | null }; result: NotificationHistoryEntry[] };
  mark_notification_history_read: { args: { id: string | null }; result: number };
  clear_notification_history: { args: undefined; result: number };
  list_acp_routing_history: { args: { limit: number | null }; result: AcpRoutingHistoryEntry[] };
  clear_acp_routing_history: { args: undefined; result: number };
  list_scheduled_triggers: { args: undefined; result: ScheduledTrigger[] };
  save_scheduled_trigger: { args: { trigger: ScheduledTrigger }; result: ScheduledTrigger };
  set_scheduled_trigger_enabled: {
    args: { id: string; enabled: boolean };
    result: ScheduledTrigger | null;
  };
  delete_scheduled_trigger: { args: { id: string }; result: boolean };
  test_fire_scheduled_trigger: {
    args: { id?: string | null; trigger?: ScheduledTrigger | null };
    result: ScheduleTestFireResult;
  };
  list_webhook_targets: { args: undefined; result: WebhookTarget[] };
  save_webhook_target: { args: { target: WebhookTarget }; result: WebhookTarget };
  set_webhook_target_enabled: {
    args: { id: string; enabled: boolean };
    result: WebhookTarget | null;
  };
  delete_webhook_target: { args: { id: string }; result: boolean };
  test_send_webhook_target: {
    args: { id?: string | null; target?: WebhookTarget | null };
    result: WebhookTestSendResult;
  };
  list_webhook_deliveries: {
    args: { targetId?: string | null; limit?: number | null };
    result: WebhookDeliveryEntry[];
  };
  clear_webhook_deliveries: { args: undefined; result: number };

  // HITL
  list_hitl_cards: { args: undefined; result: HitlInboxSnapshot };
  submit_hitl_response: { args: { submission: HitlAskSubmission }; result: HitlAskResult };
  dismiss_hitl_present_card: { args: { cardId: string }; result: boolean };
  clear_completed_present_cards: { args: undefined; result: HitlClearResult };
  clear_all_present_cards: { args: undefined; result: HitlClearResult };

  // Updater
  get_app_update_state: { args: undefined; result: AppUpdateState | null };
  check_app_update: { args: undefined; result: AppUpdateState | null };
  download_and_install_app_update: { args: undefined; result: AppUpdateState | null };
  restart_to_apply_update: { args: undefined; result: void };
  skip_app_update_version: { args: { version: string | null }; result: DesktopSettings };
}

export type CommandName = TauriCommandName;
export type CommandArgs<C extends CommandName> = CommandSpecMap[C]['args'];
export type CommandResult<C extends CommandName> = CommandSpecMap[C]['result'];

export interface Transport {
  readonly mode: 'tauri' | 'preview';
  invoke<C extends CommandName>(
    cmd: C,
    ...args: undefined extends CommandArgs<C>
      ? [args?: CommandArgs<C>]
      : [args: CommandArgs<C>]
  ): Promise<CommandResult<C>>;
  listenHostEvent<K extends HostEventName, P = HostEventPayloadMap[K]>(
    eventName: K,
    handler: (payload: P) => void,
  ): Promise<UnlistenFn>;
  onceHostEvent<K extends HostEventName, P = HostEventPayloadMap[K]>(
    eventName: K,
    handler: (payload: P) => void,
  ): Promise<UnlistenFn>;
  connectBusSocket(wsUrl: string, handlers: BusSocketHandlers): BusSocketConnection;
  listenWebviewDragDrop(
    handler: (payload: HostDragDropPayload) => void,
  ): Promise<UnlistenFn>;
  getHostWindowControls(): HostWindowControls | null;
  publishLocalBusEvents(events: readonly BusEvent[]): void;
}

export class PreviewUnsupportedError extends Error {
  readonly command: string;

  constructor(command: string) {
    super(`Command '${command}' is not supported in preview`);
    this.name = 'PreviewUnsupportedError';
    this.command = command;
  }
}

export function isPreviewUnsupportedError(err: unknown): boolean {
  return (
    err instanceof PreviewUnsupportedError ||
    (err instanceof Error && err.message.includes('not supported in preview'))
  );
}
