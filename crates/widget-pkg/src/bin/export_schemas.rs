use schemars::schema_for;
use std::fs;
use std::path::PathBuf;
use widget_pkg::{
    AcpAttachmentKind, AcpDispatchSource, AcpListResult, AcpMcpSessionSummary, AcpModelOption,
    AcpPendingPermissionInfo, AcpPermissionDecision, AcpPermissionMode, AcpPermissionOption,
    AcpPromptAttachment, AcpPromptCapabilities, AcpReadResult, AcpReadTimelineMessage,
    AcpRouteDispatchEvent, AcpRouteStatus, AcpRoutingHistoryEntry, AcpSessionCardRecord,
    AcpSessionStatus, AcpThoughtLevelOption, AcpThoughtLevelSetResult, AcpTimelineEntry,
    AcpTimelineItem, AcpTimelineMessageKind, AppUpdateProgress, AppUpdateReleaseInfo,
    AppUpdateState, AppUpdateStatus, BusEvent, CanvasGeometry, CanvasInfo, CanvasLayoutItem,
    CanvasViewport, CardChromeMetrics, DesktopSettings, GraphArtifactSnapshot, GraphBranchMeta,
    GraphEdge, GraphEdgeKind, GraphForkResult, GraphGroup, GraphMilestone, GraphNode,
    GraphNodeHistoryEntry, GraphNodeStatus, GraphOp, GraphOpRecord, GraphProjection, HitlAskCard,
    HitlAskRequest, HitlAskResult, HitlAskSubmission, HitlClearResult, HitlInboxSnapshot,
    HitlPresentCard, HitlPresentRequest, NotificationHistoryEntry, NotificationRule,
    NotificationSettings, NotificationTriggerEvent, OsNotificationPermissionInfo,
    OsNotificationTestResult, RenderedBox, RenderedLayoutEntry, RouteToAcpSessionAction,
    SandboxContextRequest, SandboxContextResult, SandboxVerifyRequest, TopicSummary,
    WidgetArtifactKind, WidgetArtifactMeta, WidgetConfigRecord, WidgetManifest, WidgetPackage,
    WidgetStateRecord, WidgetVerifyResult,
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
            "widget-artifact-kind.schema.json",
            serde_json::to_string_pretty(&schema_for!(WidgetArtifactKind))?,
        ),
        (
            "widget-artifact-meta.schema.json",
            serde_json::to_string_pretty(&schema_for!(WidgetArtifactMeta))?,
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
            "widget-state-record.schema.json",
            serde_json::to_string_pretty(&schema_for!(WidgetStateRecord))?,
        ),
        (
            "desktop-settings.schema.json",
            serde_json::to_string_pretty(&schema_for!(DesktopSettings))?,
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
    ];

    let count = schemas.len();
    for (name, content) in schemas {
        fs::write(out_dir.join(name), format!("{content}\n"))?;
    }

    println!("Exported {count} schemas to {}", out_dir.display());
    Ok(())
}
