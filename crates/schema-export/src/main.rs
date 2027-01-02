#![recursion_limit = "256"]

use hub_contracts::acp::{
    AcpAttachmentKind, AcpDispatchSource, AcpListResult, AcpMcpSessionSummary, AcpModelOption,
    AcpPendingPermissionInfo, AcpPermissionDecision, AcpPermissionMode, AcpPermissionOption,
    AcpPromptAttachment, AcpPromptCapabilities, AcpReadResult, AcpReadTimelineMessage,
    AcpSessionCardRecord, AcpSessionStatus, AcpThoughtLevelOption, AcpThoughtLevelSetResult,
    AcpTimelineEntry, AcpTimelineItem, AcpTimelineMessageKind, AcpTimelinePage,
    ACP_CARD_MIN_CONTENT_HEIGHT, ACP_DRAWER_SESSION_ID, ACP_OBSERVER_SESSION_PREFIX,
    DEFAULT_ACP_CARD_HEIGHT, DEFAULT_ACP_CARD_WIDTH, DEFAULT_ACP_TIMELINE_WINDOW_LIMIT,
    MAX_RECENT_ACP_CWDS,
};
use hub_contracts::analytics::HubAnalyticsSummary;
use hub_contracts::artifact::{
    AffectedArtifactsSummary, ArtifactFileExportResult, ArtifactLiveStatus, ArtifactReloadStatus,
    CascadeArtifactsPolicy, WidgetArtifactKind,
};
use hub_contracts::blocks::RichBlock;
use hub_contracts::bus::{
    BusEvent, BusTestPushResult, SandboxContextRequest, SandboxContextResult, WidgetConfigRecord,
    WidgetStateRecord, WidgetVerifyResult,
};
use hub_contracts::canvas::{
    AutoLayoutStrategy, CanvasGeometry, CanvasInfo, CanvasLayoutItem, CanvasViewport, CanvasZone,
    CanvasZoneColor, CardChromeMetrics, RenderedBox, RenderedLayoutEntry,
    ARTIFACT_SOURCE_BAR_CHROME_HEIGHT, CANVAS_DEFAULT_ORIGIN_X, CANVAS_DEFAULT_ORIGIN_Y,
    CANVAS_GRID_SNAP, CANVAS_RECOMMENDED_GAP, CARD_FRAME_BORDER_PX, CARD_HEADER_HEIGHT,
    DEFAULT_ACTION_BAR_HEIGHT, DEFAULT_CANVAS_ID, TASK_ZONE_ID_PREFIX,
};
use hub_contracts::desktop::{
    AppUpdateProgress, AppUpdateReleaseInfo, AppUpdateState, AppUpdateStatus, DesktopSettings,
    ResolvedLocale, StorageCompactMode, StorageCompactOptionsDto, StorageCompactResultDto,
    StorageStatsDto, DEFAULT_MAX_ACTIVE_HTML_SANDBOXES, DEFAULT_MAX_CONCURRENT_ACP_SESSIONS,
    DEFAULT_QUICK_CAPTURE_HOTKEY, EDGE_SIZE_PERCENT_MAX, EDGE_SIZE_PERCENT_MIN,
    QUICK_CAPTURE_WINDOW_HEIGHT, QUICK_CAPTURE_WINDOW_LABEL, QUICK_CAPTURE_WINDOW_WIDTH,
};
use hub_contracts::events::{
    HubAcpDispatchedPayload, HubAcpUpdatedPayload, HubCanvasUpdatedPayload, HubEvent,
    HubGraphPatchedPayload, HubInternalPayload, HubLayoutUpdatedPayload,
    HubNotificationRoutedPayload, HubNotificationRulesUpdatedPayload,
    HubScheduledTriggersUpdatedPayload, HubSharedResolversUpdatedPayload, HubTopic,
    HubWebhookTargetsUpdatedPayload, HubWidgetDeletedPayload, HubWidgetUpdatedPayload,
    HubZonesUpdatedPayload, HUB_NOTIFICATION_TOPIC_PREFIX, HUB_SYNTHETIC_AI_ACTION_TOPIC,
    HUB_SYNTHETIC_CONFIG_UPDATED_TOPIC, HUB_SYNTHETIC_LOCALE_CHANGED_TOPIC, HUB_TOPIC_PREFIX,
    HUB_TOPIC_WILDCARD,
};
use hub_contracts::graph::{
    GraphArtifactSnapshot, GraphBranchMeta, GraphEdge, GraphEdgeKind, GraphForkResult, GraphGroup,
    GraphGroupTone, GraphMilestone, GraphNode, GraphNodeHistoryEntry, GraphNodeStatus, GraphOp,
    GraphOpRecord, GraphProjection,
};
use hub_contracts::hitl::{
    HitlAskCard, HitlAskRequest, HitlAskResult, HitlAskSubmission, HitlClearResult,
    HitlInboxSnapshot, HitlPresentCard, HitlPresentRequest,
};
use hub_contracts::ipc::{
    AcpArchiveBatchArgs, AcpArchiveBatchResult, AcpArchiveSessionArgs, AcpAutoResumeNotice,
    AcpCancelOutcome, AcpConnectArgs, AcpCreateSessionArgs, AcpEngineCapabilitiesProbe,
    AcpEnsureDrawerArgs, AcpEvent, AcpListTimelinePageArgs, AcpModelSetResult,
    AcpObserverSessionStatusSnapshot, AcpPickAttachmentsArgs, AcpPickDirectoryArgs,
    AcpPrepareAttachmentPathsArgs, AcpProbeEngineCapabilitiesArgs, AcpQueuedPromptItem,
    AcpReadAttachmentPreviewArgs, AcpRecentCwdArgs, AcpRespondPermissionArgs,
    AcpRestoreSessionArgs, AcpSaveInlineAttachmentArgs, AcpSendOutcome, AcpSessionEvent,
    AcpSessionTimelineSnapshot, AcpSetPermissionModeArgs, AcpSetSessionModelArgs,
    AcpSetSessionThoughtLevelArgs, AcpSpawnLayout, AcpSpawnOutcome, AcpStatusDto,
    AcpSyncSessionTimelineArgs, AcpTimelineItemRecord, AcpUpdateSessionConfigArgs,
    AcpUpdateSessionLayoutArgs, ActionExecutionResult, AdoptWidgetAiActionArgs,
    AiActionBackfillOutcome, ArtifactGraphForkArgs, ArtifactGraphReadArgs,
    ArtifactRichHistoryMetaArgs, ArtifactRichStepReadArgs, ArtifactSeriesCountsArgs,
    ArtifactSeriesReadArgs, AutoLayoutCanvasResult, DesktopStateDto, DetectedAcpAgent,
    EdgeDrawerResizeDto, EdgeHotkeysStatus, EdgeModeChangedPayload, ExportedMediaFileResult,
    GatherSessionArtifactsResult, HotkeyRuntimeStatus, PlaceCardArgs, PlaceCardResult,
    QuickCaptureAttachmentPreview, QuickCaptureClipboardSnapshot, QuickCaptureContextDto,
    QuickCaptureDispatchArgs, QuickCaptureDispatchOutcome, QuickCaptureMode,
    QuickCaptureSaveNoteArgs, QuickCaptureSaveNoteOutcome, RuntimeInfo, StartWidgetAiActionArgs,
    StartWidgetAiActionOutcome, WidgetAiActionStreamEvent, WidgetAiActionStreamEventKind,
};
use hub_contracts::notifications::{
    AcpRouteDispatchEvent, AcpRouteStatus, AcpRoutingHistoryEntry, NotificationHistoryEntry,
    NotificationRule, NotificationSettings, NotificationTriggerEvent, OsNotificationPermissionInfo,
    OsNotificationTestResult, RouteToAcpSessionAction, TopicSummary,
};
use hub_contracts::rich::{RichArtifactHistoryMeta, RichArtifactStepSnapshot, RichStepMeta};
use hub_contracts::schedules::{
    MissedPolicy, ScheduleFireEvent, ScheduleKind, ScheduleTestFireResult, ScheduledTrigger,
    DEFAULT_SCHEDULE_TIMEZONE, MIN_SCHEDULE_INTERVAL_SEC, SCHEDULE_TOPIC_PREFIX,
};
use hub_contracts::search::{
    WorkspaceSearchHit, WorkspaceSearchHitKind, WorkspaceSearchMatchRange, WorkspaceSearchQuery,
};
use hub_contracts::series::{
    ArtifactSeriesDelta, ArtifactSeriesHistoryResponse, ArtifactSeriesMetaSummary,
    ArtifactSeriesMetric, ArtifactSeriesMetricTrend, ArtifactSeriesPoint, ArtifactSeriesSnapshot,
    SeriesMetricKind, MAX_ARTIFACT_SERIES_SNAPSHOTS, MAX_SERIES_BASELINE_CONTEXT_CHARS,
};
use hub_contracts::webhooks::{
    WebhookDeliveryEntry, WebhookDeliveryStatus, WebhookDispatchRequest, WebhookPreset,
    WebhookTarget, WebhookTestSendResult, AWAY_APPROVAL_TIMEOUT_TOPIC,
    AWAY_LONG_TASK_FINISHED_TOPIC, DEFAULT_APPROVAL_TIMEOUT_THRESHOLD_SEC,
    DEFAULT_AWAY_APPROVAL_TIMEOUT_RULE_ID, DEFAULT_AWAY_LONG_TASK_RULE_ID,
    DEFAULT_LONG_TASK_THRESHOLD_SEC, DEFAULT_WEBHOOK_MAX_RETRIES, DEFAULT_WEBHOOK_TIMEOUT_MS,
};
use schemars::schema_for;
use std::fs;
use std::path::PathBuf;
use widget_pkg::{
    ArtifactAcpFeedbackProposal, ArtifactLiveProposal, ArtifactSourceReloadResult, HttpContentType,
    JsonPathEqualsCondition, PromoteWidgetResolverResult, ResolverExtractSource,
    ResolverExtractSpec, ResolverInvalidationRule, ResolverSpec, ResolverStepKind,
    ResolverStepSpec, SandboxVerifyRequest, SharedResolverRuntimeStatus, SharedResolverSpec,
    SharedResolverSummary, SharedResolverTestResult, SharedResolverTestVarPreview,
    WidgetArtifactMeta, WidgetBundle, WidgetManifest, WidgetPackage,
};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let out_dir = std::env::args()
        .nth(1)
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("schemas"));

    fs::create_dir_all(&out_dir)?;

    let schemas = [
        (
            "widget-manifest.schema.json",
            serde_json::to_string_pretty(&schema_for!(WidgetManifest))?,
        ),
        (
            "http-content-type.schema.json",
            serde_json::to_string_pretty(&schema_for!(HttpContentType))?,
        ),
        (
            "resolver-step-kind.schema.json",
            serde_json::to_string_pretty(&schema_for!(ResolverStepKind))?,
        ),
        (
            "resolver-extract-source.schema.json",
            serde_json::to_string_pretty(&schema_for!(ResolverExtractSource))?,
        ),
        (
            "resolver-extract-spec.schema.json",
            serde_json::to_string_pretty(&schema_for!(ResolverExtractSpec))?,
        ),
        (
            "resolver-step-spec.schema.json",
            serde_json::to_string_pretty(&schema_for!(ResolverStepSpec))?,
        ),
        (
            "resolver-spec.schema.json",
            serde_json::to_string_pretty(&schema_for!(ResolverSpec))?,
        ),
        (
            "json-path-equals-condition.schema.json",
            serde_json::to_string_pretty(&schema_for!(JsonPathEqualsCondition))?,
        ),
        (
            "resolver-invalidation-rule.schema.json",
            serde_json::to_string_pretty(&schema_for!(ResolverInvalidationRule))?,
        ),
        (
            "shared-resolver-spec.schema.json",
            serde_json::to_string_pretty(&schema_for!(SharedResolverSpec))?,
        ),
        (
            "shared-resolver-runtime-status.schema.json",
            serde_json::to_string_pretty(&schema_for!(SharedResolverRuntimeStatus))?,
        ),
        (
            "shared-resolver-summary.schema.json",
            serde_json::to_string_pretty(&schema_for!(SharedResolverSummary))?,
        ),
        (
            "shared-resolver-test-var-preview.schema.json",
            serde_json::to_string_pretty(&schema_for!(SharedResolverTestVarPreview))?,
        ),
        (
            "shared-resolver-test-result.schema.json",
            serde_json::to_string_pretty(&schema_for!(SharedResolverTestResult))?,
        ),
        (
            "promote-widget-resolver-result.schema.json",
            serde_json::to_string_pretty(&schema_for!(PromoteWidgetResolverResult))?,
        ),
        (
            "widget-artifact-kind.schema.json",
            serde_json::to_string_pretty(&schema_for!(WidgetArtifactKind))?,
        ),
        (
            "widget-artifact-meta.schema.json",
            serde_json::to_string_pretty(&schema_for!(WidgetArtifactMeta))?,
        ),
        (
            "artifact-reload-status.schema.json",
            serde_json::to_string_pretty(&schema_for!(ArtifactReloadStatus))?,
        ),
        (
            "artifact-source-reload-result.schema.json",
            serde_json::to_string_pretty(&schema_for!(ArtifactSourceReloadResult))?,
        ),
        (
            "artifact-file-export-result.schema.json",
            serde_json::to_string_pretty(&schema_for!(ArtifactFileExportResult))?,
        ),
        (
            "artifact-live-status.schema.json",
            serde_json::to_string_pretty(&schema_for!(ArtifactLiveStatus))?,
        ),
        (
            "artifact-acp-feedback-proposal.schema.json",
            serde_json::to_string_pretty(&schema_for!(ArtifactAcpFeedbackProposal))?,
        ),
        (
            "artifact-live-proposal.schema.json",
            serde_json::to_string_pretty(&schema_for!(ArtifactLiveProposal))?,
        ),
        (
            "cascade-artifacts-policy.schema.json",
            serde_json::to_string_pretty(&schema_for!(CascadeArtifactsPolicy))?,
        ),
        (
            "affected-artifacts-summary.schema.json",
            serde_json::to_string_pretty(&schema_for!(AffectedArtifactsSummary))?,
        ),
        (
            "widget-package.schema.json",
            serde_json::to_string_pretty(&schema_for!(WidgetPackage))?,
        ),
        (
            "bus-event.schema.json",
            serde_json::to_string_pretty(&schema_for!(BusEvent))?,
        ),
        (
            "bus-test-push-result.schema.json",
            serde_json::to_string_pretty(&schema_for!(BusTestPushResult))?,
        ),
        (
            "canvas-info.schema.json",
            serde_json::to_string_pretty(&schema_for!(CanvasInfo))?,
        ),
        (
            "canvas-layout-item.schema.json",
            serde_json::to_string_pretty(&schema_for!(CanvasLayoutItem))?,
        ),
        (
            "canvas-viewport.schema.json",
            serde_json::to_string_pretty(&schema_for!(CanvasViewport))?,
        ),
        (
            "canvas-zone-color.schema.json",
            serde_json::to_string_pretty(&schema_for!(CanvasZoneColor))?,
        ),
        (
            "canvas-zone.schema.json",
            serde_json::to_string_pretty(&schema_for!(CanvasZone))?,
        ),
        (
            "card-chrome-metrics.schema.json",
            serde_json::to_string_pretty(&schema_for!(CardChromeMetrics))?,
        ),
        (
            "rendered-box.schema.json",
            serde_json::to_string_pretty(&schema_for!(RenderedBox))?,
        ),
        (
            "canvas-geometry.schema.json",
            serde_json::to_string_pretty(&schema_for!(CanvasGeometry))?,
        ),
        (
            "rendered-layout-entry.schema.json",
            serde_json::to_string_pretty(&schema_for!(RenderedLayoutEntry))?,
        ),
        (
            "place-card-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(PlaceCardArgs))?,
        ),
        (
            "place-card-result.schema.json",
            serde_json::to_string_pretty(&schema_for!(PlaceCardResult))?,
        ),
        (
            "widget-state-record.schema.json",
            serde_json::to_string_pretty(&schema_for!(WidgetStateRecord))?,
        ),
        (
            "desktop-settings.schema.json",
            serde_json::to_string_pretty(&schema_for!(DesktopSettings))?,
        ),
        (
            "quick-capture-mode.schema.json",
            serde_json::to_string_pretty(&schema_for!(QuickCaptureMode))?,
        ),
        (
            "quick-capture-attachment-preview.schema.json",
            serde_json::to_string_pretty(&schema_for!(QuickCaptureAttachmentPreview))?,
        ),
        (
            "quick-capture-clipboard-snapshot.schema.json",
            serde_json::to_string_pretty(&schema_for!(QuickCaptureClipboardSnapshot))?,
        ),
        (
            "quick-capture-context-dto.schema.json",
            serde_json::to_string_pretty(&schema_for!(QuickCaptureContextDto))?,
        ),
        (
            "quick-capture-dispatch-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(QuickCaptureDispatchArgs))?,
        ),
        (
            "quick-capture-dispatch-outcome.schema.json",
            serde_json::to_string_pretty(&schema_for!(QuickCaptureDispatchOutcome))?,
        ),
        (
            "quick-capture-save-note-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(QuickCaptureSaveNoteArgs))?,
        ),
        (
            "quick-capture-save-note-outcome.schema.json",
            serde_json::to_string_pretty(&schema_for!(QuickCaptureSaveNoteOutcome))?,
        ),
        (
            "resolved-locale.schema.json",
            serde_json::to_string_pretty(&schema_for!(ResolvedLocale))?,
        ),
        (
            "app-update-status.schema.json",
            serde_json::to_string_pretty(&schema_for!(AppUpdateStatus))?,
        ),
        (
            "app-update-release-info.schema.json",
            serde_json::to_string_pretty(&schema_for!(AppUpdateReleaseInfo))?,
        ),
        (
            "app-update-progress.schema.json",
            serde_json::to_string_pretty(&schema_for!(AppUpdateProgress))?,
        ),
        (
            "app-update-state.schema.json",
            serde_json::to_string_pretty(&schema_for!(AppUpdateState))?,
        ),
        (
            "storage-compact-mode.schema.json",
            serde_json::to_string_pretty(&schema_for!(StorageCompactMode))?,
        ),
        (
            "storage-compact-options-dto.schema.json",
            serde_json::to_string_pretty(&schema_for!(StorageCompactOptionsDto))?,
        ),
        (
            "storage-stats-dto.schema.json",
            serde_json::to_string_pretty(&schema_for!(StorageStatsDto))?,
        ),
        (
            "storage-compact-result-dto.schema.json",
            serde_json::to_string_pretty(&schema_for!(StorageCompactResultDto))?,
        ),
        (
            "widget-config-record.schema.json",
            serde_json::to_string_pretty(&schema_for!(WidgetConfigRecord))?,
        ),
        (
            "sandbox-verify-request.schema.json",
            serde_json::to_string_pretty(&schema_for!(SandboxVerifyRequest))?,
        ),
        (
            "sandbox-context-request.schema.json",
            serde_json::to_string_pretty(&schema_for!(SandboxContextRequest))?,
        ),
        (
            "sandbox-context-result.schema.json",
            serde_json::to_string_pretty(&schema_for!(SandboxContextResult))?,
        ),
        (
            "widget-verify-result.schema.json",
            serde_json::to_string_pretty(&schema_for!(WidgetVerifyResult))?,
        ),
        (
            "notification-rule.schema.json",
            serde_json::to_string_pretty(&schema_for!(NotificationRule))?,
        ),
        (
            "notification-settings.schema.json",
            serde_json::to_string_pretty(&schema_for!(NotificationSettings))?,
        ),
        (
            "os-notification-permission-info.schema.json",
            serde_json::to_string_pretty(&schema_for!(OsNotificationPermissionInfo))?,
        ),
        (
            "os-notification-test-result.schema.json",
            serde_json::to_string_pretty(&schema_for!(OsNotificationTestResult))?,
        ),
        (
            "notification-history-entry.schema.json",
            serde_json::to_string_pretty(&schema_for!(NotificationHistoryEntry))?,
        ),
        (
            "notification-trigger-event.schema.json",
            serde_json::to_string_pretty(&schema_for!(NotificationTriggerEvent))?,
        ),
        (
            "topic-summary.schema.json",
            serde_json::to_string_pretty(&schema_for!(TopicSummary))?,
        ),
        (
            "schedule-kind.schema.json",
            serde_json::to_string_pretty(&schema_for!(ScheduleKind))?,
        ),
        (
            "missed-policy.schema.json",
            serde_json::to_string_pretty(&schema_for!(MissedPolicy))?,
        ),
        (
            "scheduled-trigger.schema.json",
            serde_json::to_string_pretty(&schema_for!(ScheduledTrigger))?,
        ),
        (
            "schedule-fire-event.schema.json",
            serde_json::to_string_pretty(&schema_for!(ScheduleFireEvent))?,
        ),
        (
            "schedule-test-fire-result.schema.json",
            serde_json::to_string_pretty(&schema_for!(ScheduleTestFireResult))?,
        ),
        (
            "webhook-preset.schema.json",
            serde_json::to_string_pretty(&schema_for!(WebhookPreset))?,
        ),
        (
            "webhook-delivery-status.schema.json",
            serde_json::to_string_pretty(&schema_for!(WebhookDeliveryStatus))?,
        ),
        (
            "webhook-target.schema.json",
            serde_json::to_string_pretty(&schema_for!(WebhookTarget))?,
        ),
        (
            "webhook-delivery-entry.schema.json",
            serde_json::to_string_pretty(&schema_for!(WebhookDeliveryEntry))?,
        ),
        (
            "webhook-test-send-result.schema.json",
            serde_json::to_string_pretty(&schema_for!(WebhookTestSendResult))?,
        ),
        (
            "webhook-dispatch-request.schema.json",
            serde_json::to_string_pretty(&schema_for!(WebhookDispatchRequest))?,
        ),
        (
            "hub-webhook-targets-updated-payload.schema.json",
            serde_json::to_string_pretty(&schema_for!(HubWebhookTargetsUpdatedPayload))?,
        ),
        (
            "hitl-ask-request.schema.json",
            serde_json::to_string_pretty(&schema_for!(HitlAskRequest))?,
        ),
        (
            "hitl-ask-result.schema.json",
            serde_json::to_string_pretty(&schema_for!(HitlAskResult))?,
        ),
        (
            "hitl-ask-card.schema.json",
            serde_json::to_string_pretty(&schema_for!(HitlAskCard))?,
        ),
        (
            "hitl-present-request.schema.json",
            serde_json::to_string_pretty(&schema_for!(HitlPresentRequest))?,
        ),
        (
            "hitl-present-card.schema.json",
            serde_json::to_string_pretty(&schema_for!(HitlPresentCard))?,
        ),
        (
            "hitl-ask-submission.schema.json",
            serde_json::to_string_pretty(&schema_for!(HitlAskSubmission))?,
        ),
        (
            "hitl-inbox-snapshot.schema.json",
            serde_json::to_string_pretty(&schema_for!(HitlInboxSnapshot))?,
        ),
        (
            "hitl-clear-result.schema.json",
            serde_json::to_string_pretty(&schema_for!(HitlClearResult))?,
        ),
        (
            "acp-session-status.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpSessionStatus))?,
        ),
        (
            "acp-permission-mode.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpPermissionMode))?,
        ),
        (
            "acp-permission-decision.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpPermissionDecision))?,
        ),
        (
            "acp-permission-option.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpPermissionOption))?,
        ),
        (
            "acp-model-option.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpModelOption))?,
        ),
        (
            "acp-thought-level-option.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpThoughtLevelOption))?,
        ),
        (
            "acp-thought-level-set-result.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpThoughtLevelSetResult))?,
        ),
        (
            "acp-prompt-capabilities.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpPromptCapabilities))?,
        ),
        (
            "acp-attachment-kind.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpAttachmentKind))?,
        ),
        (
            "acp-prompt-attachment.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpPromptAttachment))?,
        ),
        (
            "acp-timeline-item.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpTimelineItem))?,
        ),
        (
            "acp-session-card.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpSessionCardRecord))?,
        ),
        (
            "acp-dispatch-source.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpDispatchSource))?,
        ),
        (
            "route-to-acp-session-action.schema.json",
            serde_json::to_string_pretty(&schema_for!(RouteToAcpSessionAction))?,
        ),
        (
            "acp-route-status.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpRouteStatus))?,
        ),
        (
            "acp-routing-history-entry.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpRoutingHistoryEntry))?,
        ),
        (
            "acp-route-dispatch-event.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpRouteDispatchEvent))?,
        ),
        (
            "acp-timeline-message-kind.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpTimelineMessageKind))?,
        ),
        (
            "acp-timeline-entry.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpTimelineEntry))?,
        ),
        (
            "acp-timeline-page.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpTimelinePage))?,
        ),
        (
            "acp-mcp-session-summary.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpMcpSessionSummary))?,
        ),
        (
            "acp-list-result.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpListResult))?,
        ),
        (
            "acp-pending-permission-info.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpPendingPermissionInfo))?,
        ),
        (
            "acp-read-timeline-message.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpReadTimelineMessage))?,
        ),
        (
            "acp-read-result.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpReadResult))?,
        ),
        (
            "graph-node-status.schema.json",
            serde_json::to_string_pretty(&schema_for!(GraphNodeStatus))?,
        ),
        (
            "graph-edge-kind.schema.json",
            serde_json::to_string_pretty(&schema_for!(GraphEdgeKind))?,
        ),
        (
            "graph-group-tone.schema.json",
            serde_json::to_string_pretty(&schema_for!(GraphGroupTone))?,
        ),
        (
            "graph-op.schema.json",
            serde_json::to_string_pretty(&schema_for!(GraphOp))?,
        ),
        (
            "graph-op-record.schema.json",
            serde_json::to_string_pretty(&schema_for!(GraphOpRecord))?,
        ),
        (
            "graph-branch-meta.schema.json",
            serde_json::to_string_pretty(&schema_for!(GraphBranchMeta))?,
        ),
        (
            "graph-group.schema.json",
            serde_json::to_string_pretty(&schema_for!(GraphGroup))?,
        ),
        (
            "graph-node-history-entry.schema.json",
            serde_json::to_string_pretty(&schema_for!(GraphNodeHistoryEntry))?,
        ),
        (
            "graph-node.schema.json",
            serde_json::to_string_pretty(&schema_for!(GraphNode))?,
        ),
        (
            "graph-edge.schema.json",
            serde_json::to_string_pretty(&schema_for!(GraphEdge))?,
        ),
        (
            "graph-milestone.schema.json",
            serde_json::to_string_pretty(&schema_for!(GraphMilestone))?,
        ),
        (
            "graph-projection.schema.json",
            serde_json::to_string_pretty(&schema_for!(GraphProjection))?,
        ),
        (
            "graph-artifact-snapshot.schema.json",
            serde_json::to_string_pretty(&schema_for!(GraphArtifactSnapshot))?,
        ),
        (
            "graph-fork-result.schema.json",
            serde_json::to_string_pretty(&schema_for!(GraphForkResult))?,
        ),
        (
            "rich-step-meta.schema.json",
            serde_json::to_string_pretty(&schema_for!(RichStepMeta))?,
        ),
        (
            "rich-artifact-history-meta.schema.json",
            serde_json::to_string_pretty(&schema_for!(RichArtifactHistoryMeta))?,
        ),
        (
            "rich-artifact-step-snapshot.schema.json",
            serde_json::to_string_pretty(&schema_for!(RichArtifactStepSnapshot))?,
        ),
        (
            "workspace-search-hit-kind.schema.json",
            serde_json::to_string_pretty(&schema_for!(WorkspaceSearchHitKind))?,
        ),
        (
            "workspace-search-match-range.schema.json",
            serde_json::to_string_pretty(&schema_for!(WorkspaceSearchMatchRange))?,
        ),
        (
            "workspace-search-query.schema.json",
            serde_json::to_string_pretty(&schema_for!(WorkspaceSearchQuery))?,
        ),
        (
            "workspace-search-hit.schema.json",
            serde_json::to_string_pretty(&schema_for!(WorkspaceSearchHit))?,
        ),
        (
            "runtime-info.schema.json",
            serde_json::to_string_pretty(&schema_for!(RuntimeInfo))?,
        ),
        (
            "hotkey-runtime-status.schema.json",
            serde_json::to_string_pretty(&schema_for!(HotkeyRuntimeStatus))?,
        ),
        (
            "edge-hotkeys-status.schema.json",
            serde_json::to_string_pretty(&schema_for!(EdgeHotkeysStatus))?,
        ),
        (
            "desktop-state-dto.schema.json",
            serde_json::to_string_pretty(&schema_for!(DesktopStateDto))?,
        ),
        (
            "edge-mode-changed-payload.schema.json",
            serde_json::to_string_pretty(&schema_for!(EdgeModeChangedPayload))?,
        ),
        (
            "edge-drawer-resize-dto.schema.json",
            serde_json::to_string_pretty(&schema_for!(EdgeDrawerResizeDto))?,
        ),
        (
            "widget-bundle.schema.json",
            serde_json::to_string_pretty(&schema_for!(WidgetBundle))?,
        ),
        (
            "auto-layout-strategy.schema.json",
            serde_json::to_string_pretty(&schema_for!(AutoLayoutStrategy))?,
        ),
        (
            "auto-layout-canvas-result.schema.json",
            serde_json::to_string_pretty(&schema_for!(AutoLayoutCanvasResult))?,
        ),
        (
            "gather-session-artifacts-result.schema.json",
            serde_json::to_string_pretty(&schema_for!(GatherSessionArtifactsResult))?,
        ),
        (
            "action-execution-result.schema.json",
            serde_json::to_string_pretty(&schema_for!(ActionExecutionResult))?,
        ),
        (
            "ai-action-backfill-outcome.schema.json",
            serde_json::to_string_pretty(&schema_for!(AiActionBackfillOutcome))?,
        ),
        (
            "exported-media-file-result.schema.json",
            serde_json::to_string_pretty(&schema_for!(ExportedMediaFileResult))?,
        ),
        (
            "start-widget-ai-action-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(StartWidgetAiActionArgs))?,
        ),
        (
            "start-widget-ai-action-outcome.schema.json",
            serde_json::to_string_pretty(&schema_for!(StartWidgetAiActionOutcome))?,
        ),
        (
            "adopt-widget-ai-action-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(AdoptWidgetAiActionArgs))?,
        ),
        (
            "widget-ai-action-stream-event-kind.schema.json",
            serde_json::to_string_pretty(&schema_for!(WidgetAiActionStreamEventKind))?,
        ),
        (
            "widget-ai-action-stream-event.schema.json",
            serde_json::to_string_pretty(&schema_for!(WidgetAiActionStreamEvent))?,
        ),
        (
            "detected-acp-agent.schema.json",
            serde_json::to_string_pretty(&schema_for!(DetectedAcpAgent))?,
        ),
        (
            "acp-status-dto.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpStatusDto))?,
        ),
        (
            "acp-connect-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpConnectArgs))?,
        ),
        (
            "acp-create-session-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpCreateSessionArgs))?,
        ),
        (
            "acp-update-session-layout-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpUpdateSessionLayoutArgs))?,
        ),
        (
            "acp-update-session-config-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpUpdateSessionConfigArgs))?,
        ),
        (
            "acp-ensure-drawer-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpEnsureDrawerArgs))?,
        ),
        (
            "acp-respond-permission-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpRespondPermissionArgs))?,
        ),
        (
            "acp-set-session-model-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpSetSessionModelArgs))?,
        ),
        (
            "acp-model-set-result.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpModelSetResult))?,
        ),
        (
            "acp-set-session-thought-level-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpSetSessionThoughtLevelArgs))?,
        ),
        (
            "acp-set-permission-mode-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpSetPermissionModeArgs))?,
        ),
        (
            "acp-sync-session-timeline-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpSyncSessionTimelineArgs))?,
        ),
        (
            "acp-list-timeline-page-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpListTimelinePageArgs))?,
        ),
        (
            "acp-archive-session-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpArchiveSessionArgs))?,
        ),
        (
            "acp-archive-batch-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpArchiveBatchArgs))?,
        ),
        (
            "acp-archive-batch-result.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpArchiveBatchResult))?,
        ),
        (
            "acp-restore-session-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpRestoreSessionArgs))?,
        ),
        (
            "acp-pick-directory-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpPickDirectoryArgs))?,
        ),
        (
            "acp-pick-attachments-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpPickAttachmentsArgs))?,
        ),
        (
            "acp-prepare-attachment-paths-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpPrepareAttachmentPathsArgs))?,
        ),
        (
            "acp-save-inline-attachment-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpSaveInlineAttachmentArgs))?,
        ),
        (
            "acp-read-attachment-preview-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpReadAttachmentPreviewArgs))?,
        ),
        (
            "acp-probe-engine-capabilities-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpProbeEngineCapabilitiesArgs))?,
        ),
        (
            "acp-engine-capabilities-probe.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpEngineCapabilitiesProbe))?,
        ),
        (
            "acp-recent-cwd-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpRecentCwdArgs))?,
        ),
        (
            "acp-auto-resume-notice.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpAutoResumeNotice))?,
        ),
        (
            "acp-queued-prompt-item.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpQueuedPromptItem))?,
        ),
        (
            "acp-timeline-item-record.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpTimelineItemRecord))?,
        ),
        (
            "acp-session-timeline-snapshot.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpSessionTimelineSnapshot))?,
        ),
        (
            "acp-observer-session-status-snapshot.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpObserverSessionStatusSnapshot))?,
        ),
        (
            "acp-send-outcome.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpSendOutcome))?,
        ),
        (
            "acp-spawn-layout.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpSpawnLayout))?,
        ),
        (
            "acp-spawn-outcome.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpSpawnOutcome))?,
        ),
        (
            "acp-cancel-outcome.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpCancelOutcome))?,
        ),
        (
            "acp-event.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpEvent))?,
        ),
        (
            "acp-session-event.schema.json",
            serde_json::to_string_pretty(&schema_for!(AcpSessionEvent))?,
        ),
        (
            "artifact-graph-read-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(ArtifactGraphReadArgs))?,
        ),
        (
            "artifact-graph-fork-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(ArtifactGraphForkArgs))?,
        ),
        (
            "artifact-rich-history-meta-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(ArtifactRichHistoryMetaArgs))?,
        ),
        (
            "artifact-rich-step-read-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(ArtifactRichStepReadArgs))?,
        ),
        (
            "hub-layout-updated-payload.schema.json",
            serde_json::to_string_pretty(&schema_for!(HubLayoutUpdatedPayload))?,
        ),
        (
            "hub-widget-updated-payload.schema.json",
            serde_json::to_string_pretty(&schema_for!(HubWidgetUpdatedPayload))?,
        ),
        (
            "hub-widget-deleted-payload.schema.json",
            serde_json::to_string_pretty(&schema_for!(HubWidgetDeletedPayload))?,
        ),
        (
            "hub-graph-patched-payload.schema.json",
            serde_json::to_string_pretty(&schema_for!(HubGraphPatchedPayload))?,
        ),
        (
            "hub-acp-dispatched-payload.schema.json",
            serde_json::to_string_pretty(&schema_for!(HubAcpDispatchedPayload))?,
        ),
        (
            "hub-acp-updated-payload.schema.json",
            serde_json::to_string_pretty(&schema_for!(HubAcpUpdatedPayload))?,
        ),
        (
            "hub-analytics-summary.schema.json",
            serde_json::to_string_pretty(&schema_for!(HubAnalyticsSummary))?,
        ),
        (
            "hub-canvas-updated-payload.schema.json",
            serde_json::to_string_pretty(&schema_for!(HubCanvasUpdatedPayload))?,
        ),
        (
            "hub-internal-payload.schema.json",
            serde_json::to_string_pretty(&schema_for!(HubInternalPayload))?,
        ),
        (
            "hub-notification-routed-payload.schema.json",
            serde_json::to_string_pretty(&schema_for!(HubNotificationRoutedPayload))?,
        ),
        (
            "hub-notification-rules-updated-payload.schema.json",
            serde_json::to_string_pretty(&schema_for!(HubNotificationRulesUpdatedPayload))?,
        ),
        (
            "hub-scheduled-triggers-updated-payload.schema.json",
            serde_json::to_string_pretty(&schema_for!(HubScheduledTriggersUpdatedPayload))?,
        ),
        (
            "hub-shared-resolvers-updated-payload.schema.json",
            serde_json::to_string_pretty(&schema_for!(HubSharedResolversUpdatedPayload))?,
        ),
        (
            "hub-zones-updated-payload.schema.json",
            serde_json::to_string_pretty(&schema_for!(HubZonesUpdatedPayload))?,
        ),
        (
            "hub-topic.schema.json",
            serde_json::to_string_pretty(&schema_for!(HubTopic))?,
        ),
        (
            "hub-event.schema.json",
            serde_json::to_string_pretty(&schema_for!(HubEvent))?,
        ),
        (
            "rich-block.schema.json",
            serde_json::to_string_pretty(&schema_for!(RichBlock))?,
        ),
        (
            "artifact-series-counts-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(ArtifactSeriesCountsArgs))?,
        ),
        (
            "artifact-series-read-args.schema.json",
            serde_json::to_string_pretty(&schema_for!(ArtifactSeriesReadArgs))?,
        ),
        (
            "series-metric-kind.schema.json",
            serde_json::to_string_pretty(&schema_for!(SeriesMetricKind))?,
        ),
        (
            "artifact-series-metric.schema.json",
            serde_json::to_string_pretty(&schema_for!(ArtifactSeriesMetric))?,
        ),
        (
            "artifact-series-snapshot.schema.json",
            serde_json::to_string_pretty(&schema_for!(ArtifactSeriesSnapshot))?,
        ),
        (
            "artifact-series-delta.schema.json",
            serde_json::to_string_pretty(&schema_for!(ArtifactSeriesDelta))?,
        ),
        (
            "artifact-series-point.schema.json",
            serde_json::to_string_pretty(&schema_for!(ArtifactSeriesPoint))?,
        ),
        (
            "artifact-series-metric-trend.schema.json",
            serde_json::to_string_pretty(&schema_for!(ArtifactSeriesMetricTrend))?,
        ),
        (
            "artifact-series-meta-summary.schema.json",
            serde_json::to_string_pretty(&schema_for!(ArtifactSeriesMetaSummary))?,
        ),
        (
            "artifact-series-history-response.schema.json",
            serde_json::to_string_pretty(&schema_for!(ArtifactSeriesHistoryResponse))?,
        ),
    ];

    let count = schemas.len();
    for (name, content) in schemas {
        fs::write(out_dir.join(name), format!("{content}\n"))?;
    }

    let constants_json = serde_json::to_string_pretty(&exported_constants())?;
    fs::write(
        out_dir.join("constants.json"),
        format!("{constants_json}\n"),
    )?;

    println!(
        "Exported {count} schemas and constants.json to {}",
        out_dir.display()
    );
    Ok(())
}

fn exported_constants() -> serde_json::Value {
    serde_json::json!({
        "ACP_CARD_MIN_CONTENT_HEIGHT": ACP_CARD_MIN_CONTENT_HEIGHT,
        "ACP_DRAWER_SESSION_ID": ACP_DRAWER_SESSION_ID,
        "ACP_OBSERVER_SESSION_PREFIX": ACP_OBSERVER_SESSION_PREFIX,
        "ACP_TIMELINE_PAGE_LIMIT": DEFAULT_ACP_TIMELINE_WINDOW_LIMIT,
        "ARTIFACT_SOURCE_BAR_CHROME_HEIGHT": ARTIFACT_SOURCE_BAR_CHROME_HEIGHT,
        "AWAY_APPROVAL_TIMEOUT_TOPIC": AWAY_APPROVAL_TIMEOUT_TOPIC,
        "AWAY_LONG_TASK_FINISHED_TOPIC": AWAY_LONG_TASK_FINISHED_TOPIC,
        "CANVAS_DEFAULT_ORIGIN_X": CANVAS_DEFAULT_ORIGIN_X,
        "CANVAS_DEFAULT_ORIGIN_Y": CANVAS_DEFAULT_ORIGIN_Y,
        "CANVAS_GRID_SNAP": CANVAS_GRID_SNAP,
        "CANVAS_RECOMMENDED_GAP": CANVAS_RECOMMENDED_GAP,
        "CARD_FRAME_BORDER_PX": CARD_FRAME_BORDER_PX,
        "CARD_HEADER_HEIGHT": CARD_HEADER_HEIGHT,
        "DEFAULT_ACP_CARD_HEIGHT": DEFAULT_ACP_CARD_HEIGHT,
        "DEFAULT_ACP_CARD_WIDTH": DEFAULT_ACP_CARD_WIDTH,
        "DEFAULT_ACTION_BAR_HEIGHT": DEFAULT_ACTION_BAR_HEIGHT,
        "DEFAULT_APPROVAL_TIMEOUT_THRESHOLD_SEC": DEFAULT_APPROVAL_TIMEOUT_THRESHOLD_SEC,
        "DEFAULT_AWAY_APPROVAL_TIMEOUT_RULE_ID": DEFAULT_AWAY_APPROVAL_TIMEOUT_RULE_ID,
        "DEFAULT_AWAY_LONG_TASK_RULE_ID": DEFAULT_AWAY_LONG_TASK_RULE_ID,
        "DEFAULT_CANVAS_ID": DEFAULT_CANVAS_ID,
        "DEFAULT_LONG_TASK_THRESHOLD_SEC": DEFAULT_LONG_TASK_THRESHOLD_SEC,
        "DEFAULT_MAX_ACTIVE_HTML_SANDBOXES": DEFAULT_MAX_ACTIVE_HTML_SANDBOXES,
        "DEFAULT_MAX_CONCURRENT_ACP_SESSIONS": DEFAULT_MAX_CONCURRENT_ACP_SESSIONS,
        "DEFAULT_QUICK_CAPTURE_HOTKEY": DEFAULT_QUICK_CAPTURE_HOTKEY,
        "DEFAULT_SCHEDULE_TIMEZONE": DEFAULT_SCHEDULE_TIMEZONE,
        "DEFAULT_WEBHOOK_MAX_RETRIES": DEFAULT_WEBHOOK_MAX_RETRIES,
        "DEFAULT_WEBHOOK_TIMEOUT_MS": DEFAULT_WEBHOOK_TIMEOUT_MS,
        "EDGE_SIZE_PERCENT_MAX": EDGE_SIZE_PERCENT_MAX,
        "EDGE_SIZE_PERCENT_MIN": EDGE_SIZE_PERCENT_MIN,
        "QUICK_CAPTURE_WINDOW_HEIGHT": QUICK_CAPTURE_WINDOW_HEIGHT,
        "QUICK_CAPTURE_WINDOW_LABEL": QUICK_CAPTURE_WINDOW_LABEL,
        "QUICK_CAPTURE_WINDOW_WIDTH": QUICK_CAPTURE_WINDOW_WIDTH,
        "HUB_NOTIFICATION_TOPIC_PREFIX": HUB_NOTIFICATION_TOPIC_PREFIX,
        "HUB_SYNTHETIC_TOPICS": {
            "aiAction": HUB_SYNTHETIC_AI_ACTION_TOPIC,
            "configUpdated": HUB_SYNTHETIC_CONFIG_UPDATED_TOPIC,
            "localeChanged": HUB_SYNTHETIC_LOCALE_CHANGED_TOPIC,
        },
        "HUB_TOPICS": {
            "acpAutoResumed": HubTopic::AcpAutoResumed.as_str(),
            "acpDispatched": HubTopic::AcpDispatched.as_str(),
            "acpUpdated": HubTopic::AcpUpdated.as_str(),
            "analyticsSummary": HubTopic::AnalyticsSummary.as_str(),
            "canvasUpdated": HubTopic::CanvasUpdated.as_str(),
            "graphPatched": HubTopic::GraphPatched.as_str(),
            "hitlUpdated": HubTopic::HitlUpdated.as_str(),
            "internal": HubTopic::Internal.as_str(),
            "layoutUpdated": HubTopic::LayoutUpdated.as_str(),
            "notificationRouted": HubTopic::NotificationRouted.as_str(),
            "notificationRulesUpdated": HubTopic::NotificationRulesUpdated.as_str(),
            "scheduledTriggersUpdated": HubTopic::ScheduledTriggersUpdated.as_str(),
            "sharedResolversUpdated": HubTopic::SharedResolversUpdated.as_str(),
            "webhookTargetsUpdated": HubTopic::WebhookTargetsUpdated.as_str(),
            "widgetDeleted": HubTopic::WidgetDeleted.as_str(),
            "widgetUpdated": HubTopic::WidgetUpdated.as_str(),
            "zonesUpdated": HubTopic::ZonesUpdated.as_str(),
        },
        "HUB_TOPIC_PREFIX": HUB_TOPIC_PREFIX,
        "HUB_TOPIC_WILDCARD": HUB_TOPIC_WILDCARD,
        "MAX_ARTIFACT_SERIES_SNAPSHOTS": MAX_ARTIFACT_SERIES_SNAPSHOTS,
        "MAX_RECENT_ACP_CWDS": MAX_RECENT_ACP_CWDS,
        "MAX_SERIES_BASELINE_CONTEXT_CHARS": MAX_SERIES_BASELINE_CONTEXT_CHARS,
        "MIN_SCHEDULE_INTERVAL_SEC": MIN_SCHEDULE_INTERVAL_SEC,
        "SCHEDULE_TOPIC_PREFIX": SCHEDULE_TOPIC_PREFIX,
        "TASK_ZONE_ID_PREFIX": TASK_ZONE_ID_PREFIX,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exported_constants_match_hub_contracts() {
        let map = exported_constants();
        assert_eq!(map["ACP_DRAWER_SESSION_ID"], ACP_DRAWER_SESSION_ID);
        assert_eq!(
            map["ACP_OBSERVER_SESSION_PREFIX"],
            ACP_OBSERVER_SESSION_PREFIX
        );
        assert_eq!(
            map["ACP_CARD_MIN_CONTENT_HEIGHT"],
            ACP_CARD_MIN_CONTENT_HEIGHT
        );
        assert_eq!(map["DEFAULT_ACP_CARD_WIDTH"], DEFAULT_ACP_CARD_WIDTH);
        assert_eq!(map["DEFAULT_ACP_CARD_HEIGHT"], DEFAULT_ACP_CARD_HEIGHT);
        assert_eq!(
            map["ARTIFACT_SOURCE_BAR_CHROME_HEIGHT"],
            ARTIFACT_SOURCE_BAR_CHROME_HEIGHT
        );
        assert_eq!(map["CANVAS_DEFAULT_ORIGIN_X"], CANVAS_DEFAULT_ORIGIN_X);
        assert_eq!(map["CANVAS_DEFAULT_ORIGIN_Y"], CANVAS_DEFAULT_ORIGIN_Y);
        assert_eq!(map["CANVAS_GRID_SNAP"], CANVAS_GRID_SNAP);
        assert_eq!(map["CANVAS_RECOMMENDED_GAP"], CANVAS_RECOMMENDED_GAP);
        assert_eq!(map["CARD_HEADER_HEIGHT"], CARD_HEADER_HEIGHT);
        assert_eq!(map["DEFAULT_ACTION_BAR_HEIGHT"], DEFAULT_ACTION_BAR_HEIGHT);
        assert_eq!(map["CARD_FRAME_BORDER_PX"], CARD_FRAME_BORDER_PX);
        assert_eq!(
            map["DEFAULT_MAX_ACTIVE_HTML_SANDBOXES"],
            DEFAULT_MAX_ACTIVE_HTML_SANDBOXES
        );
        assert_eq!(
            map["DEFAULT_MAX_CONCURRENT_ACP_SESSIONS"],
            DEFAULT_MAX_CONCURRENT_ACP_SESSIONS
        );
        assert_eq!(map["EDGE_SIZE_PERCENT_MIN"], EDGE_SIZE_PERCENT_MIN);
        assert_eq!(map["EDGE_SIZE_PERCENT_MAX"], EDGE_SIZE_PERCENT_MAX);
    }
}
