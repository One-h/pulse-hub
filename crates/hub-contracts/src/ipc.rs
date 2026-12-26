use crate::acp::{
    AcpAttachmentKind, AcpDispatchSource, AcpModelOption, AcpPermissionDecision, AcpPermissionMode,
    AcpPermissionOption, AcpPromptAttachment, AcpPromptCapabilities, AcpSessionStatus,
    AcpThoughtLevelOption, AcpTimelineItem,
};
use crate::artifact::CascadeArtifactsPolicy;
use crate::bus::BusEvent;
use crate::canvas::{CanvasInfo, CanvasLayoutItem, CanvasZone, RenderedBox};
use crate::desktop::{DesktopSettings, EdgeDirection};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInfo {
    pub base_url: String,
    pub ws_url: String,
    pub mcp_url: String,
    pub token: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HotkeyRuntimeStatus {
    pub registered: bool,
    pub shortcut: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EdgeHotkeysStatus {
    pub left: HotkeyRuntimeStatus,
    pub right: HotkeyRuntimeStatus,
    pub top: HotkeyRuntimeStatus,
    pub bottom: HotkeyRuntimeStatus,
}

impl EdgeHotkeysStatus {
    pub fn slot_mut(&mut self, dir: EdgeDirection) -> &mut HotkeyRuntimeStatus {
        match dir {
            EdgeDirection::Left => &mut self.left,
            EdgeDirection::Right => &mut self.right,
            EdgeDirection::Top => &mut self.top,
            EdgeDirection::Bottom => &mut self.bottom,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopStateDto {
    pub settings: DesktopSettings,
    pub hotkey_registered: bool,
    pub hotkey_error: Option<String>,
    #[serde(default)]
    pub quick_capture_hotkey_registered: bool,
    #[serde(default)]
    pub quick_capture_hotkey_error: Option<String>,
    pub edge_hotkeys: EdgeHotkeysStatus,
    pub active_edge: Option<EdgeDirection>,
    pub window_hidden: bool,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum QuickCaptureMode {
    #[default]
    DispatchAcp,
    CanvasNote,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct QuickCaptureAttachmentPreview {
    pub attachment: AcpPromptAttachment,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_data_url: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct QuickCaptureClipboardSnapshot {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<QuickCaptureAttachmentPreview>,
    pub captured_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct QuickCaptureContextDto {
    pub canvases: Vec<CanvasInfo>,
    pub agents: Vec<DetectedAcpAgent>,
    pub recent_cwds: Vec<String>,
    pub default_cwd: String,
    pub preferred_canvas_id: String,
    pub preferred_engine: String,
    pub preferred_cwd: String,
    pub quick_capture_hotkey: String,
    pub quick_capture_hotkey_enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clipboard: Option<QuickCaptureClipboardSnapshot>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct QuickCaptureDispatchArgs {
    #[serde(default)]
    pub instruction: String,
    #[serde(default)]
    pub canvas_id: Option<String>,
    #[serde(default)]
    pub engine: Option<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub clipboard_text: Option<String>,
    #[serde(default)]
    pub attachments: Vec<AcpPromptAttachment>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct QuickCaptureDispatchOutcome {
    pub session_id: String,
    pub canvas_id: String,
    pub canvas_name: String,
    pub engine: String,
    pub title: String,
    pub zone_id: String,
    pub prompt_id: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct QuickCaptureSaveNoteArgs {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub clipboard_text: Option<String>,
    #[serde(default)]
    pub attachments: Vec<AcpPromptAttachment>,
    #[serde(default)]
    pub canvas_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct QuickCaptureSaveNoteOutcome {
    pub widget_id: String,
    pub artifact_id: String,
    pub canvas_id: String,
    pub canvas_name: String,
    pub title: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EdgeModeChangedPayload {
    pub edge: Option<EdgeDirection>,
    pub auto_adapt_layout: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EdgeDrawerResizeDto {
    pub edge: EdgeDirection,
    pub size_percent: u8,
    pub inner_width: u32,
    pub inner_height: u32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AutoLayoutCanvasResult {
    pub widgets: Vec<CanvasLayoutItem>,
    pub acp_sessions: Vec<CanvasLayoutItem>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub zones: Vec<CanvasZone>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GatherSessionArtifactsResult {
    pub canvas_id: String,
    pub session_id: String,
    pub widgets: Vec<CanvasLayoutItem>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub zones: Vec<CanvasZone>,
}

/// Kind of card being placed on a canvas via `place_card`.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum CardPlacementKind {
    Widget,
    Artifact,
    AcpSession,
}

/// Optional parent card anchor used to place child cards (e.g., delivered artifacts or spawned
/// child ACP sessions) adjacent to their originating card on the same canvas.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CardParentAnchor {
    Session {
        #[serde(rename = "sessionId")]
        session_id: String,
    },
    Widget {
        #[serde(rename = "widgetId")]
        widget_id: String,
    },
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlaceCardSize {
    pub w: u32,
    pub h: u32,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlaceCardViewportSize {
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlaceCardArgs {
    #[serde(default)]
    pub canvas_id: Option<String>,
    pub kind: CardPlacementKind,
    pub size: PlaceCardSize,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub parent_anchor: Option<CardParentAnchor>,
    #[serde(default)]
    pub extra_chrome_height: Option<f64>,
    #[serde(default)]
    pub exclude_widget_id: Option<String>,
    #[serde(default)]
    pub viewport_size: Option<PlaceCardViewportSize>,
    #[serde(default)]
    pub viewport_world_rect: Option<RenderedBox>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlaceCardResult {
    pub canvas_id: String,
    pub x: f64,
    pub y: f64,
    pub w: u32,
    pub h: u32,
    pub z_index: i32,
    pub pinned: bool,
    pub rendered_box: RenderedBox,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ActionExecutionResult {
    pub widget_id: String,
    pub action_id: String,
    pub label: String,
    pub status: u16,
    pub ok: bool,
    pub response: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AiActionBackfillOutcome {
    pub backfilled_state: Option<Value>,
    pub published_event: Option<BusEvent>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExportedMediaFileResult {
    pub path: String,
    pub filename: String,
    pub size_bytes: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StartWidgetAiActionArgs {
    pub widget_id: String,
    pub action_id: String,
    pub confirmed: bool,
    pub payload: Option<Value>,
    pub current_state: Option<Value>,
    pub agent_command: Option<String>,
    #[serde(default)]
    pub agent_args: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StartWidgetAiActionOutcome {
    pub run_id: String,
    pub widget_id: String,
    pub action_id: String,
    pub label: String,
    pub cwd: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AdoptWidgetAiActionArgs {
    pub widget_id: String,
    pub action_id: String,
    pub cwd: String,
    pub text: String,
    pub structured: Option<Value>,
    pub current_state: Option<Value>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum WidgetAiActionStreamEventKind {
    Started,
    ThoughtChunk,
    TextChunk,
    ToolCall,
    PermissionApproved,
    Completed,
    Cancelled,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WidgetAiActionStreamEvent {
    pub run_id: String,
    pub widget_id: String,
    pub action_id: String,
    pub label: String,
    pub cwd: String,
    pub kind: WidgetAiActionStreamEventKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub structured: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stop_reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result_topic: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result_target: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backfilled_state: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub published_event: Option<BusEvent>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DetectedAcpAgent {
    pub id: String,
    pub label: String,
    pub command: String,
    pub args: Vec<String>,
    pub installed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpStatusDto {
    pub connected: bool,
    pub command: Option<String>,
    pub session_id: Option<String>,
    pub mcp_url: String,
    pub permission_mode: AcpPermissionMode,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpConnectArgs {
    pub session_id: Option<String>,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    pub cwd: Option<String>,
    #[serde(default)]
    pub permission_mode: Option<AcpPermissionMode>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AcpCreateSessionArgs {
    pub session_id: Option<String>,
    pub canvas_id: Option<String>,
    pub title: Option<String>,
    pub engine: String,
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    pub cwd: String,
    #[serde(default)]
    pub system_prompt: Option<String>,
    pub model_id: Option<String>,
    #[serde(default)]
    pub thought_level: Option<String>,
    pub permission_mode: Option<AcpPermissionMode>,
    pub auto_deliver_artifacts: Option<bool>,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub w: Option<u32>,
    pub h: Option<u32>,
    pub z_index: Option<i32>,
    pub pinned: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AcpUpdateSessionLayoutArgs {
    pub session_id: String,
    pub canvas_id: String,
    pub x: f64,
    pub y: f64,
    pub w: u32,
    pub h: u32,
    pub visible: Option<bool>,
    pub z_index: Option<i32>,
    pub pinned: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpUpdateSessionConfigArgs {
    pub session_id: String,
    pub title: Option<String>,
    pub engine: Option<String>,
    pub cwd: Option<String>,
    pub command: Option<String>,
    pub args: Option<Vec<String>>,
    pub system_prompt: Option<String>,
    pub clear_system_prompt: Option<bool>,
    pub pinned: Option<bool>,
    pub auto_deliver_artifacts: Option<bool>,
    pub observer_paused: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpEnsureDrawerArgs {
    pub canvas_id: Option<String>,
    pub engine: Option<String>,
    pub title: Option<String>,
    pub cwd: Option<String>,
    pub permission_mode: Option<AcpPermissionMode>,
    pub model_id: Option<String>,
    pub system_prompt: Option<String>,
    pub auto_deliver_artifacts: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpRespondPermissionArgs {
    pub session_id: String,
    pub request_id: String,
    pub decision: AcpPermissionDecision,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpSetSessionModelArgs {
    pub session_id: String,
    pub model_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpModelSetResult {
    pub supported: bool,
    pub applied_live: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_model_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpSetSessionThoughtLevelArgs {
    pub session_id: String,
    pub thought_level: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpSetPermissionModeArgs {
    pub session_id: String,
    pub permission_mode: AcpPermissionMode,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AcpSyncSessionTimelineArgs {
    pub session_id: String,
    pub timeline: Vec<AcpTimelineItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpListTimelinePageArgs {
    pub session_id: String,
    #[serde(default)]
    pub before_seq: Option<u64>,
    #[serde(default)]
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AcpArchiveSessionArgs {
    pub session_id: String,
    #[serde(default)]
    pub timeline: Option<Vec<AcpTimelineItem>>,
    #[serde(default)]
    pub cascade_artifacts: Option<CascadeArtifactsPolicy>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpArchiveBatchArgs {
    pub session_ids: Vec<String>,
    #[serde(default)]
    pub cascade_artifacts: Option<CascadeArtifactsPolicy>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpArchiveBatchResult {
    #[serde(default)]
    pub archived_session_ids: Vec<String>,
    #[serde(default)]
    pub archived_artifact_ids: Vec<String>,
    #[serde(default)]
    pub skipped_running_ids: Vec<String>,
    #[serde(default)]
    pub skipped_session_ids: Vec<String>,
    #[serde(default)]
    pub removed_zone_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpRestoreSessionArgs {
    pub session_id: String,
    pub fallback_canvas_id: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpPickDirectoryArgs {
    pub default_path: Option<String>,
    pub title: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpPickAttachmentsArgs {
    pub session_id: String,
    pub default_path: Option<String>,
    pub title: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpPrepareAttachmentPathsArgs {
    pub session_id: String,
    pub paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpSaveInlineAttachmentArgs {
    pub session_id: String,
    pub name: String,
    pub mime_type: String,
    pub base64_data: String,
    #[serde(default)]
    pub kind: Option<AcpAttachmentKind>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpReadAttachmentPreviewArgs {
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpProbeEngineCapabilitiesArgs {
    pub engine: String,
    #[serde(default)]
    pub cwd: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpEngineCapabilitiesProbe {
    pub engine: String,
    pub available_models: Vec<AcpModelOption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_model_id: Option<String>,
    pub available_thought_levels: Vec<AcpThoughtLevelOption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_thought_level: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpRecentCwdArgs {
    pub cwd: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct AcpAutoResumeNotice {
    pub count: usize,
    pub session_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpQueuedPromptItem {
    pub id: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<AcpDispatchSource>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<AcpPromptAttachment>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AcpTimelineItemRecord {
    User {
        id: String,
        #[serde(default, rename = "promptId", skip_serializing_if = "Option::is_none")]
        prompt_id: Option<String>,
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        source: Option<AcpDispatchSource>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        attachments: Vec<AcpPromptAttachment>,
        ts: i64,
    },
    Thought {
        id: String,
        text: String,
        ts: i64,
    },
    Tool {
        id: String,
        #[serde(
            default,
            rename = "toolCallId",
            skip_serializing_if = "Option::is_none"
        )]
        tool_call_id: Option<String>,
        title: String,
        status: String,
        #[serde(default, rename = "toolKind", skip_serializing_if = "Option::is_none")]
        tool_kind: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        detail: Option<String>,
        #[serde(default, rename = "rawInput", skip_serializing_if = "Option::is_none")]
        raw_input: Option<Value>,
        #[serde(default, rename = "rawOutput", skip_serializing_if = "Option::is_none")]
        raw_output: Option<Value>,
        ts: i64,
    },
    Assistant {
        id: String,
        text: String,
        ts: i64,
    },
    Permission {
        id: String,
        #[serde(rename = "requestId")]
        request_id: String,
        title: String,
        #[serde(default, rename = "toolKind", skip_serializing_if = "Option::is_none")]
        tool_kind: Option<String>,
        #[serde(default, rename = "rawInput", skip_serializing_if = "Option::is_none")]
        raw_input: Option<Value>,
        options: Vec<AcpPermissionOption>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        resolution: Option<AcpPermissionDecision>,
        ts: i64,
    },
    Error {
        id: String,
        message: String,
        ts: i64,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AcpSessionTimelineSnapshot {
    pub session_id: String,
    pub status: AcpSessionStatus,
    pub last_error: Option<String>,
    pub items: Vec<AcpTimelineItemRecord>,
    pub queued_prompts: Vec<AcpQueuedPromptItem>,
    pub last_seq: u64,
    #[serde(default)]
    pub total_timeline_count: usize,
    #[serde(default)]
    pub has_more_history: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub oldest_timeline_seq: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpObserverSessionStatusSnapshot {
    pub session_id: String,
    pub observer_session_id: String,
    pub status: String,
    pub paused: bool,
    pub last_observed_seq: u64,
    pub updates_this_turn: u32,
    pub engine: Option<String>,
    pub model: Option<String>,
    pub last_error: Option<String>,
    pub cumulative_prompt_chars: usize,
    pub estimated_tokens: usize,
    pub rotation_count: u32,
    pub pending_rotation: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpSendOutcome {
    pub ok: bool,
    pub session_id: String,
    pub queued: bool,
    pub status: AcpSessionStatus,
    pub prompt_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AcpSpawnLayout {
    pub canvas_id: String,
    pub x: f64,
    pub y: f64,
    pub w: u32,
    pub h: u32,
    pub visible: bool,
    pub z_index: i32,
    pub rendered_box: RenderedBox,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AcpSpawnOutcome {
    pub session_id: String,
    pub canvas_id: String,
    pub status: AcpSessionStatus,
    pub layout: AcpSpawnLayout,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpCancelOutcome {
    pub ok: bool,
    pub session_id: String,
    pub cancelled: bool,
    pub status: AcpSessionStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AcpEvent {
    UserPrompt {
        #[serde(default, rename = "promptId", skip_serializing_if = "Option::is_none")]
        prompt_id: Option<String>,
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        source: Option<AcpDispatchSource>,
        #[serde(
            default,
            rename = "sourceLabel",
            skip_serializing_if = "Option::is_none"
        )]
        source_label: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        attachments: Vec<AcpPromptAttachment>,
    },
    QueueUpdated {
        #[serde(rename = "queuedPrompts")]
        queued_prompts: Vec<AcpQueuedPromptItem>,
    },
    TextChunk {
        text: String,
    },
    ThoughtChunk {
        text: String,
    },
    ToolCall {
        #[serde(
            default,
            rename = "toolCallId",
            skip_serializing_if = "Option::is_none"
        )]
        tool_call_id: Option<String>,
        title: String,
        status: String,
        #[serde(default, rename = "toolKind", skip_serializing_if = "Option::is_none")]
        tool_kind: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        detail: Option<String>,
        #[serde(default, rename = "rawInput", skip_serializing_if = "Option::is_none")]
        raw_input: Option<Value>,
        #[serde(default, rename = "rawOutput", skip_serializing_if = "Option::is_none")]
        raw_output: Option<Value>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        locations: Vec<String>,
    },
    ModelUpdated {
        model: String,
    },
    TitleUpdated {
        title: String,
    },
    PermissionRequest {
        #[serde(rename = "requestId")]
        request_id: String,
        #[serde(
            default,
            rename = "toolCallId",
            skip_serializing_if = "Option::is_none"
        )]
        tool_call_id: Option<String>,
        title: String,
        #[serde(default, rename = "toolKind", skip_serializing_if = "Option::is_none")]
        tool_kind: Option<String>,
        #[serde(default, rename = "rawInput", skip_serializing_if = "Option::is_none")]
        raw_input: Option<Value>,
        options: Vec<AcpPermissionOption>,
    },
    PermissionApproved {
        title: String,
    },
    PermissionResolved {
        #[serde(rename = "requestId")]
        request_id: String,
        decision: AcpPermissionDecision,
        title: String,
    },
    TurnFinished {
        stop_reason: String,
    },
    SessionMetaUpdated {
        #[serde(
            default,
            rename = "remoteSessionId",
            skip_serializing_if = "Option::is_none"
        )]
        remote_session_id: Option<String>,
        #[serde(default, rename = "modelId", skip_serializing_if = "Option::is_none")]
        model_id: Option<String>,
        #[serde(
            default,
            rename = "availableModels",
            skip_serializing_if = "Vec::is_empty"
        )]
        available_models: Vec<AcpModelOption>,
        #[serde(
            default,
            rename = "modelSwitchSupported",
            skip_serializing_if = "Option::is_none"
        )]
        model_switch_supported: Option<bool>,
        #[serde(
            default,
            rename = "thoughtLevel",
            skip_serializing_if = "Option::is_none"
        )]
        thought_level: Option<String>,
        #[serde(
            default,
            rename = "availableThoughtLevels",
            skip_serializing_if = "Option::is_none"
        )]
        available_thought_levels: Option<Vec<AcpThoughtLevelOption>>,
        #[serde(
            default,
            rename = "thoughtLevelSwitchSupported",
            skip_serializing_if = "Option::is_none"
        )]
        thought_level_switch_supported: Option<bool>,
        #[serde(
            default,
            rename = "permissionMode",
            skip_serializing_if = "Option::is_none"
        )]
        permission_mode: Option<AcpPermissionMode>,
        #[serde(default, rename = "modeId", skip_serializing_if = "Option::is_none")]
        mode_id: Option<String>,
        #[serde(
            default,
            rename = "promptCapabilities",
            skip_serializing_if = "Option::is_none"
        )]
        prompt_capabilities: Option<AcpPromptCapabilities>,
        #[serde(
            default,
            rename = "autoDeliverArtifacts",
            skip_serializing_if = "Option::is_none"
        )]
        auto_deliver_artifacts: Option<bool>,
        #[serde(
            default,
            rename = "observerPaused",
            skip_serializing_if = "Option::is_none"
        )]
        observer_paused: Option<bool>,
    },
    ObserverStatusChanged {
        status: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        paused: Option<bool>,
        #[serde(
            default,
            rename = "updateCount",
            skip_serializing_if = "Option::is_none"
        )]
        update_count: Option<u32>,
        #[serde(
            default,
            rename = "lastObservedSeq",
            skip_serializing_if = "Option::is_none"
        )]
        last_observed_seq: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        engine: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        message: Option<String>,
    },
    StatusChanged {
        status: AcpSessionStatus,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        message: Option<String>,
    },
    Error {
        message: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AcpSessionEvent {
    pub session_id: String,
    pub engine: String,
    pub seq: u64,
    pub ts: i64,
    #[serde(flatten)]
    pub event: AcpEvent,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactGraphReadArgs {
    pub artifact_id: String,
    #[serde(default)]
    pub branch_id: Option<String>,
    #[serde(default)]
    pub up_to_seq: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactGraphForkArgs {
    pub artifact_id: String,
    pub from_branch: String,
    pub from_seq: u64,
    #[serde(default)]
    pub focus_node_id: Option<String>,
    pub title: String,
    #[serde(default)]
    pub engine: Option<String>,
    #[serde(default)]
    pub prompt: String,
    #[serde(default)]
    pub cwd: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactRichHistoryMetaArgs {
    pub artifact_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactRichStepReadArgs {
    pub artifact_id: String,
    #[serde(default)]
    pub up_to_seq: Option<u64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactSeriesCountsArgs {
    #[serde(default)]
    pub series_keys: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactSeriesReadArgs {
    pub artifact_id: String,
    #[serde(default)]
    pub series_key: Option<String>,
    #[serde(default)]
    pub limit: Option<usize>,
}

pub use crate::events::{
    HubAcpDispatchedPayload, HubGraphPatchedPayload, HubLayoutUpdatedPayload,
    HubWidgetDeletedPayload, HubWidgetUpdatedPayload,
};
