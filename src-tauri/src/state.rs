use crate::edge_geometry::{EdgeWindowPlacement, WindowGeometrySnapshot, WindowPresentationMode};
use core_bus::{EncryptedSqliteSecretResolver, EventBus};
use core_protocol::AcpSessionPool;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Instant;
use widget_pkg::{
    AcpPermissionDecision, CanvasLayoutItem, DesktopSettings, EdgeDirection, WidgetConfigRecord,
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpStatusDto {
    pub connected: bool,
    pub command: Option<String>,
    pub session_id: Option<String>,
    pub mcp_url: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpConnectArgs {
    pub session_id: Option<String>,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    pub cwd: Option<String>,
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
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub w: Option<u32>,
    pub h: Option<u32>,
    pub z_index: Option<i32>,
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
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpUpdateSessionConfigArgs {
    pub session_id: String,
    pub title: Option<String>,
    pub engine: Option<String>,
    pub cwd: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpRespondPermissionArgs {
    pub session_id: String,
    pub request_id: String,
    pub decision: AcpPermissionDecision,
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
    pub runtime: RuntimeInfo,
    pub widgets_dir: PathBuf,
    pub export_dir: PathBuf,
    pub quitting: Arc<AtomicBool>,
    pub hotkey_status: Arc<StdMutex<HotkeyRuntimeStatus>>,
    pub edge_hotkey_statuses: Arc<StdMutex<EdgeHotkeysStatus>>,
    pub presentation: Arc<StdMutex<WindowPresentationState>>,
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
