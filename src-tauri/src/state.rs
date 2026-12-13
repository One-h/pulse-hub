use crate::edge_geometry::{EdgeWindowPlacement, WindowGeometrySnapshot, WindowPresentationMode};
use crate::os_notifications::OsNotificationPolicyState;
use crate::updater::AppUpdaterManager;
use core_bus::{EncryptedSqliteSecretResolver, EventBus};
use core_protocol::{AcpSessionPool, AcpSessionService};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Instant;
use tokio::sync::{oneshot, Mutex as AsyncMutex};
use widget_pkg::{
    AcpAttachmentKind, AcpPermissionDecision, AcpPermissionMode, AcpTimelineItem, BusEvent,
    CanvasLayoutItem, CascadeArtifactsPolicy, DesktopSettings, EdgeDirection, WidgetConfigRecord,
    WidgetPackage, WidgetStateRecord,
};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInfo {
    pub base_url: String,
    pub ws_url: String,
    pub mcp_url: String,
    pub token: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WidgetBundleDto {
    pub package: WidgetPackage,
    pub state: Option<WidgetStateRecord>,
    pub layout: Option<CanvasLayoutItem>,
    pub config: Option<WidgetConfigRecord>,
    pub allow_ai_read: bool,
}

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

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartWidgetAiActionResp {
    pub run_id: String,
    pub widget_id: String,
    pub action_id: String,
    pub label: String,
    pub cwd: String,
}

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

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WidgetAiStreamEvent {
    pub run_id: String,
    pub widget_id: String,
    pub action_id: String,
    pub label: String,
    pub cwd: String,
    pub kind: String,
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
    pub secrets: Arc<EncryptedSqliteSecretResolver>,
    pub acp_pool: Arc<AcpSessionPool>,
    pub acp_service: Arc<AcpSessionService>,
    pub ai_action_runs: Arc<AsyncMutex<HashMap<String, oneshot::Sender<()>>>>,
    pub runtime: RuntimeInfo,
    pub widgets_dir: PathBuf,
    pub export_dir: PathBuf,
    pub artifacts_dir: PathBuf,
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

/// Mirror a validated WidgetPackage onto disk at `<AppData>/widgets/<id>/` so plugins are
/// inspectable, debuggable, and cleanly separated from SQLite state/secrets.
pub fn write_widget_to_disk(
    widgets_dir: &std::path::Path,
    pkg: &WidgetPackage,
) -> Result<(), String> {
    let dir = widgets_dir.join(&pkg.manifest.id);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let manifest_str = serde_json::to_string_pretty(&pkg.manifest).map_err(|e| e.to_string())?;
    std::fs::write(dir.join("manifest.json"), manifest_str).map_err(|e| e.to_string())?;
    if let Some(logic) = &pkg.logic_js {
        std::fs::write(dir.join("logic.js"), logic).map_err(|e| e.to_string())?;
    } else if dir.join("logic.js").exists() {
        let _ = std::fs::remove_file(dir.join("logic.js"));
    }
    if let Some(html) = &pkg.view_html {
        std::fs::write(dir.join("view.html"), html).map_err(|e| e.to_string())?;
    } else if dir.join("view.html").exists() {
        let _ = std::fs::remove_file(dir.join("view.html"));
    }
    if !pkg.view_js.is_empty() {
        std::fs::write(dir.join("view.js"), &pkg.view_js).map_err(|e| e.to_string())?;
    } else if dir.join("view.js").exists() {
        let _ = std::fs::remove_file(dir.join("view.js"));
    }
    Ok(())
}

pub fn remove_widget_from_disk(widgets_dir: &std::path::Path, widget_id: &str) {
    let dir = widgets_dir.join(widget_id);
    if dir.exists() {
        let _ = std::fs::remove_dir_all(dir);
    }
}
