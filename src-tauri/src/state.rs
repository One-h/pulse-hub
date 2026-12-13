use crate::edge_geometry::{EdgeWindowPlacement, WindowGeometrySnapshot, WindowPresentationMode};
use crate::os_notifications::OsNotificationPolicyState;
use crate::updater::AppUpdaterManager;
use agent_workspace::{
    AcpSessionPool, AcpSessionService, AnalyticsService, ArtifactService, GraphService,
    HitlCoordinator, RichService, SearchService, WidgetAiActionService,
};
use core_bus::EventBus;
use hub_app::{
    CanvasService, SecretService, SettingsService, SharedResolverService, WidgetService,
};
use hub_contracts::acp::{
    AcpAttachmentKind, AcpPermissionDecision, AcpPermissionMode, AcpTimelineItem,
};
use hub_contracts::artifact::CascadeArtifactsPolicy;
use hub_contracts::canvas::CanvasLayoutItem;
use hub_contracts::desktop::{DesktopSettings, EdgeDirection};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Instant;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInfo {
    pub base_url: String,
    pub ws_url: String,
    pub mcp_url: String,
    pub token: String,
}

pub type WidgetBundleDto = hub_app::WidgetBundle;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoLayoutCanvasResult {
    pub widgets: Vec<CanvasLayoutItem>,
    pub acp_sessions: Vec<CanvasLayoutItem>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpStatusDto {
    pub connected: bool,
    pub command: Option<String>,
    pub session_id: Option<String>,
    pub mcp_url: String,
    pub permission_mode: AcpPermissionMode,
}

#[derive(Deserialize)]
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

#[derive(Deserialize)]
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

pub type StartWidgetAiActionResp = agent_workspace::StartWidgetAiActionOutcome;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdoptWidgetAiActionArgs {
    pub widget_id: String,
    pub action_id: String,
    pub cwd: String,
    pub text: String,
    pub structured: Option<Value>,
    pub current_state: Option<Value>,
}

#[derive(Deserialize)]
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

#[derive(Deserialize)]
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

#[derive(Deserialize)]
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

#[derive(Deserialize, Default)]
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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpRespondPermissionArgs {
    pub session_id: String,
    pub request_id: String,
    pub decision: AcpPermissionDecision,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpSetSessionModelArgs {
    pub session_id: String,
    pub model_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpSetSessionThoughtLevelArgs {
    pub session_id: String,
    pub thought_level: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpSetPermissionModeArgs {
    pub session_id: String,
    pub permission_mode: AcpPermissionMode,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpSyncSessionTimelineArgs {
    pub session_id: String,
    pub timeline: Vec<AcpTimelineItem>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpListTimelinePageArgs {
    pub session_id: String,
    #[serde(default)]
    pub before_seq: Option<u64>,
    #[serde(default)]
    pub limit: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpArchiveSessionArgs {
    pub session_id: String,
    #[serde(default)]
    pub timeline: Option<Vec<AcpTimelineItem>>,
    #[serde(default)]
    pub cascade_artifacts: Option<CascadeArtifactsPolicy>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpRestoreSessionArgs {
    pub session_id: String,
    pub fallback_canvas_id: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AcpPickDirectoryArgs {
    pub default_path: Option<String>,
    pub title: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AcpPickAttachmentsArgs {
    pub session_id: String,
    pub default_path: Option<String>,
    pub title: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpPrepareAttachmentPathsArgs {
    pub session_id: String,
    pub paths: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpSaveInlineAttachmentArgs {
    pub session_id: String,
    pub name: String,
    pub mime_type: String,
    pub base64_data: String,
    #[serde(default)]
    pub kind: Option<AcpAttachmentKind>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpReadAttachmentPreviewArgs {
    pub path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpProbeEngineCapabilitiesArgs {
    pub engine: String,
    #[serde(default)]
    pub cwd: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpRecentCwdArgs {
    pub cwd: String,
}

#[derive(Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HotkeyRuntimeStatus {
    pub registered: bool,
    pub shortcut: String,
    pub error: Option<String>,
}

#[derive(Clone, Serialize, Default)]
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

#[derive(Debug, Clone, Default)]
pub struct WindowPresentationState {
    pub mode: WindowPresentationMode,
    pub saved_standard_geometry: Option<WindowGeometrySnapshot>,
    pub last_summon_at: Option<Instant>,
    pub expected_edge_placement: Option<EdgeWindowPlacement>,
    pub last_edge_apply_at: Option<Instant>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopStateDto {
    pub settings: DesktopSettings,
    pub hotkey_registered: bool,
    pub hotkey_error: Option<String>,
    pub edge_hotkeys: EdgeHotkeysStatus,
    pub active_edge: Option<EdgeDirection>,
    pub window_hidden: bool,
}

pub struct AppContext {
    pub bus: EventBus,
    pub hitl: Arc<HitlCoordinator>,
    pub widget_service: Arc<WidgetService>,
    pub canvas_service: Arc<CanvasService>,
    pub secret_service: Arc<SecretService>,
    pub settings_service: Arc<SettingsService>,
    pub shared_resolver_service: Arc<SharedResolverService>,
    pub artifact_service: Arc<ArtifactService>,
    pub graph_service: Arc<GraphService>,
    pub rich_service: Arc<RichService>,
    pub search_service: Arc<SearchService>,
    #[allow(dead_code)]
    pub analytics_service: Arc<AnalyticsService>,
    pub widget_ai_action_service: Arc<WidgetAiActionService>,
    pub acp_pool: Arc<AcpSessionPool>,
    pub acp_service: Arc<AcpSessionService>,
    pub runtime: RuntimeInfo,
    pub export_dir: PathBuf,
    pub acp_attachments_dir: PathBuf,
    pub quitting: Arc<AtomicBool>,
    pub window_focused: Arc<AtomicBool>,
    pub hotkey_recording_mode: Arc<AtomicBool>,
    pub hotkey_status: Arc<StdMutex<HotkeyRuntimeStatus>>,
    pub edge_hotkey_statuses: Arc<StdMutex<EdgeHotkeysStatus>>,
    pub presentation: Arc<StdMutex<WindowPresentationState>>,
    pub os_notification_policy: Arc<StdMutex<OsNotificationPolicyState>>,
    pub updater: Arc<AppUpdaterManager>,
}
