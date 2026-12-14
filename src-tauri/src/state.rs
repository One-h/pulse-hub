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
use hub_contracts::ipc::{EdgeHotkeysStatus, HotkeyRuntimeStatus, RuntimeInfo};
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
