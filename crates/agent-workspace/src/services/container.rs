use crate::acp::{AcpSessionPool, AcpSessionService};
use crate::hitl::HitlCoordinator;
use crate::services::{
    AnalyticsService, ArtifactService, DeliverService, GraphService, QuickCaptureService,
    RichService, SearchService, WidgetAiActionService,
};
use hub_app::{
    CanvasService, SecretService, SettingsService, SharedResolverService, WidgetService,
};
use std::sync::Arc;

/// Unified application service container constructed once at the composition root
/// (`src-tauri/src/bootstrap.rs` in production, `test_services()` in integration tests)
/// and injected identically into `AppContext` and `McpServer`.
#[derive(Clone)]
pub struct Services {
    pub widget: Arc<WidgetService>,
    pub canvas: Arc<CanvasService>,
    pub secret: Arc<SecretService>,
    pub settings: Arc<SettingsService>,
    pub shared_resolver: Arc<SharedResolverService>,
    pub artifact: Arc<ArtifactService>,
    pub deliver: Arc<DeliverService>,
    pub graph: Arc<GraphService>,
    pub rich: Arc<RichService>,
    pub search: Arc<SearchService>,
    pub analytics: Arc<AnalyticsService>,
    pub widget_ai_action: Arc<WidgetAiActionService>,
    pub acp_session: Arc<AcpSessionService>,
    pub quick_capture: Arc<QuickCaptureService>,
    pub hitl: Arc<HitlCoordinator>,
    pub acp_pool: Arc<AcpSessionPool>,
}
