use crate::edge_geometry::{EdgeWindowPlacement, WindowGeometrySnapshot, WindowPresentationMode};
use crate::os_notifications::OsNotificationPolicyState;
use crate::updater::AppUpdaterManager;
use agent_workspace::Services;
use core_bus::EventBus;
use hub_contracts::ipc::{
    EdgeHotkeysStatus, HotkeyRuntimeStatus, QuickCaptureClipboardSnapshot, RuntimeInfo,
};
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Instant;

#[derive(Debug, Clone, Default)]
pub struct WindowPresentationState {
    pub mode: WindowPresentationMode,
    pub saved_standard_geometry: Option<WindowGeometrySnapshot>,
    pub last_summon_at: Option<Instant>,
    pub expected_edge_placement: Option<EdgeWindowPlacement>,
    pub last_edge_apply_at: Option<Instant>,
}

#[derive(Debug, Default)]
pub struct QuickCaptureRuntimeState {
    pub screenshot_in_progress: bool,
    pub last_summon_at: Option<Instant>,
    pub should_yield_app_focus: bool,
    pub pending_clipboard: Option<QuickCaptureClipboardSnapshot>,
}

pub struct AppContext {
    pub bus: EventBus,
    pub services: Services,
    pub runtime: RuntimeInfo,
    pub export_dir: PathBuf,
    pub quitting: Arc<AtomicBool>,
    pub window_focused: Arc<AtomicBool>,
    pub hotkey_recording_mode: Arc<AtomicBool>,
    pub hotkey_status: Arc<StdMutex<HotkeyRuntimeStatus>>,
    pub quick_capture_hotkey_status: Arc<StdMutex<HotkeyRuntimeStatus>>,
    pub edge_hotkey_statuses: Arc<StdMutex<EdgeHotkeysStatus>>,
    pub presentation: Arc<StdMutex<WindowPresentationState>>,
    pub quick_capture_state: Arc<StdMutex<QuickCaptureRuntimeState>>,
    pub os_notification_policy: Arc<StdMutex<OsNotificationPolicyState>>,
    pub updater: Arc<AppUpdaterManager>,
}
