mod tools_acp;
mod tools_canvas;
pub(crate) mod tools_deliver;
mod tools_graph;
mod tools_hitl;
pub(crate) mod tools_rich_patch;
mod tools_rule;
mod tools_widget;

pub use crate::acp::{
    MCP_OBSERVER_TARGET_SESSION_ID_HEADER, MCP_ROLE_HEADER, MCP_ROLE_OBSERVER,
    MCP_SESSION_ID_HEADER,
};
pub use crate::services::{
    fork_artifact_graph, resolve_graph_artifact_widget, resolve_rich_artifact_widget,
    ArtifactGraphForkParams,
};
pub use tools_deliver::build_canvas_deliver_reply_hint;
pub use tools_rich_patch::build_canvas_rich_patch_reply_hint;

use crate::acp::{
    build_mcp_generic_instructions, AcpError, AcpSessionError, AcpSessionPool, AcpSessionService,
    ACP_DRAWER_SESSION_ID,
};
use crate::artifact::ArtifactServiceError;
use crate::hitl::{HitlCoordinator, HitlError};
use crate::services::{ArtifactService, DeliverService, GraphService, RichService};
use async_trait::async_trait;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use core_bus::EventBus;
use hub_app::{AppError, AppPaths, CanvasService, SettingsService, WidgetService};
use hub_contracts::acp::is_acp_observer_session_id;
use hub_contracts::bus::{SandboxContextResult, WidgetVerifyResult};
use hub_contracts::validation::contains_control_chars;
use hub_store::StateStore;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use thiserror::Error;
use widget_pkg::SandboxVerifyRequest;

/// Strict allowlist of MCP tools available to the sidecar visual observer role.
/// All scheduling, session-spawning, messaging, cancellation, archive, deletion, HITL,
/// and notification-rule mutation tools are hard-rejected.
pub const OBSERVER_ALLOWED_MCP_TOOLS: &[&str] = &[
    "canvas_context",
    "canvas_deliver",
    "canvas_rich_patch",
    "canvas_graph_patch",
    "canvas_graph_read",
    "acp_read",
    "acp_list",
    "canvas_list",
    "widget_list",
    "widget_read",
    "topic_list",
    "topic_inspect",
    "rule_list",
];

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum McpCallerRole {
    #[default]
    Standard,
    Observer,
}

/// Per-request caller context extracted from the MCP HTTP transport (optional; external direct
/// MCP clients omit `X-Pulse-Hub-Session-Id` and pass `McpRequestContext::default()`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct McpRequestContext {
    pub session_id: Option<String>,
    pub role: McpCallerRole,
    pub observer_target_session_id: Option<String>,
}

impl McpRequestContext {
    pub fn with_session_id(session_id: impl Into<String>) -> Self {
        let sid = sanitize_header_session_id(&session_id.into());
        let role = if sid.as_deref().is_some_and(is_acp_observer_session_id) {
            McpCallerRole::Observer
        } else {
            McpCallerRole::Standard
        };
        Self {
            session_id: sid,
            role,
            observer_target_session_id: None,
        }
    }

    pub fn with_observer_target(
        observer_session_id: Option<&str>,
        target_session_id: impl Into<String>,
    ) -> Self {
        Self {
            session_id: observer_session_id.and_then(sanitize_header_session_id),
            role: McpCallerRole::Observer,
            observer_target_session_id: sanitize_header_session_id(&target_session_id.into()),
        }
    }

    pub fn is_observer(&self) -> bool {
        matches!(self.role, McpCallerRole::Observer)
            || self
                .session_id
                .as_deref()
                .is_some_and(is_acp_observer_session_id)
    }
}

#[derive(Debug, Clone)]
pub(super) struct ResolvedCallerSession {
    pub session_id: String,
    pub canvas_id: String,
    pub is_observer: bool,
}

fn sanitize_header_session_id(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 128 || contains_control_chars(trimmed) {
        return None;
    }
    Some(trimmed.to_string())
}

fn extract_request_context(headers: &HeaderMap) -> McpRequestContext {
    let session_id = headers
        .get(MCP_SESSION_ID_HEADER)
        .and_then(|v| v.to_str().ok())
        .and_then(sanitize_header_session_id);
    let raw_role = headers
        .get(MCP_ROLE_HEADER)
        .and_then(|v| v.to_str().ok())
        .map(str::trim);
    let observer_target_session_id = headers
        .get(MCP_OBSERVER_TARGET_SESSION_ID_HEADER)
        .and_then(|v| v.to_str().ok())
        .and_then(sanitize_header_session_id);
    let role = if raw_role.is_some_and(|r| r.eq_ignore_ascii_case(MCP_ROLE_OBSERVER))
        || session_id
            .as_deref()
            .is_some_and(is_acp_observer_session_id)
    {
        McpCallerRole::Observer
    } else {
        McpCallerRole::Standard
    };
    McpRequestContext {
        session_id,
        role,
        observer_target_session_id,
    }
}

#[derive(Debug, Error)]
pub enum McpError {
    #[error("invalid params: {0}")]
    InvalidParams(String),
    #[error("permission denied: tool '{0}' is forbidden for observer role")]
    ObserverToolForbidden(String),
    #[error("{message}")]
    ObserverSingleBoardConflict { message: String, data: Value },
    #[error("confirmation required for high-risk tool: {0}")]
    ConfirmationRequired(String),
    #[error("CONCURRENCY_LIMIT_REACHED: {0}")]
    ConcurrencyLimitReached(String),
    #[error("bus error: {0}")]
    Bus(#[from] core_bus::BusError),
    #[error("store error: {0}")]
    Store(#[from] hub_store::StoreError),
    #[error("widget error: {0}")]
    Widget(#[from] widget_pkg::WidgetPkgError),
    #[error("acp error: {0}")]
    Acp(AcpError),
    #[error("hitl error: {0}")]
    Hitl(#[from] HitlError),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
}

impl From<hub_contracts::ContractError> for McpError {
    fn from(err: hub_contracts::ContractError) -> Self {
        Self::Widget(err.into())
    }
}

impl From<ArtifactServiceError> for McpError {
    fn from(err: ArtifactServiceError) -> Self {
        match err {
            ArtifactServiceError::InvalidInput(msg) => Self::InvalidParams(msg),
            ArtifactServiceError::ObserverForbidden(msg) => Self::ObserverToolForbidden(msg),
            ArtifactServiceError::ObserverSingleBoardConflict { message, data } => {
                Self::ObserverSingleBoardConflict { message, data }
            }
            ArtifactServiceError::Bus(err) => Self::Bus(err),
            ArtifactServiceError::Store(err) => Self::Store(err),
            ArtifactServiceError::Widget(err) => Self::Widget(err),
            ArtifactServiceError::App(err) => Self::from(err),
            ArtifactServiceError::Acp(err) => Self::from(err),
            ArtifactServiceError::Json(err) => Self::Json(err),
            ArtifactServiceError::Io(err) => Self::Io(err),
        }
    }
}

impl From<AppError> for McpError {
    fn from(err: AppError) -> Self {
        match err {
            AppError::Bus(err) => Self::Bus(err),
            AppError::Store(err) => Self::Store(err),
            AppError::Widget(err) => Self::Widget(err),
            AppError::Io(err) => Self::Io(err),
            AppError::Json(err) => Self::Json(err),
            AppError::InvalidInput(msg) => Self::InvalidParams(msg),
        }
    }
}

impl From<AcpError> for McpError {
    fn from(err: AcpError) -> Self {
        match err {
            AcpError::ConcurrencyLimitReached { running, limit } => Self::ConcurrencyLimitReached(
                format!(
                    "active running ACP sessions ({running}) reached maxConcurrentAcpSessions limit ({limit})"
                ),
            ),
            AcpError::InvalidParams(msg) => Self::InvalidParams(msg),
            other @ (AcpError::InvalidCwd(_) | AcpError::SessionNotFound(_)) => {
                Self::InvalidParams(other.to_string())
            }
            other => Self::Acp(other),
        }
    }
}

impl From<AcpSessionError> for McpError {
    fn from(err: AcpSessionError) -> Self {
        match err {
            AcpSessionError::InvalidParams(msg) => Self::InvalidParams(msg),
            AcpSessionError::EmptyEngine => {
                Self::InvalidParams("missing or invalid 'engine'".into())
            }
            AcpSessionError::InvalidCwd(cwd) => {
                Self::InvalidParams(format!("invalid working directory '{cwd}'"))
            }
            AcpSessionError::SessionNotFound(sid) => {
                Self::InvalidParams(format!("unknown sessionId '{sid}'"))
            }
            AcpSessionError::CanvasNotFound(cid) => {
                Self::InvalidParams(format!("unknown canvasId '{cid}'"))
            }
            AcpSessionError::ConfirmationRequired(msg) => Self::ConfirmationRequired(msg),
            AcpSessionError::ActiveSessionRequiresForce {
                action,
                session_id,
                status,
            } => Self::InvalidParams(format!(
                "cannot {action} active ACP session '{session_id}' while status is '{status}'; call acp_cancel first or pass force: true"
            )),
            AcpSessionError::ConcurrencyLimitReached { running, limit } => {
                Self::ConcurrencyLimitReached(format!(
                    "active running ACP sessions ({running}) reached maxConcurrentAcpSessions limit ({limit})"
                ))
            }
            AcpSessionError::Bus(err) => Self::Bus(err),
            AcpSessionError::Store(err) => Self::Store(err),
            AcpSessionError::Acp(err) => Self::from(err),
            AcpSessionError::Validation(err) => Self::Widget(err),
        }
    }
}

#[async_trait]
pub trait SandboxVerifier: Send + Sync {
    async fn verify(&self, req: SandboxVerifyRequest) -> WidgetVerifyResult;
}

struct WsSandboxVerifier {
    bus: EventBus,
    timeout: Duration,
}

#[async_trait]
impl SandboxVerifier for WsSandboxVerifier {
    async fn verify(&self, req: SandboxVerifyRequest) -> WidgetVerifyResult {
        self.bus
            .verify_in_frontend(
                &req.package,
                req.sample_event,
                req.sample_state,
                req.sample_config,
                self.timeout,
            )
            .await
    }
}

#[derive(Debug, Deserialize)]
pub struct JsonRpcRequest {
    pub jsonrpc: String,
    pub id: Option<Value>,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

#[derive(Debug, Serialize)]
pub struct JsonRpcResponse {
    pub jsonrpc: &'static str,
    pub id: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<JsonRpcError>,
}

#[derive(Debug, Serialize)]
pub struct JsonRpcError {
    pub code: i32,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

#[async_trait]
pub trait ContextEvaluator: Send + Sync {
    async fn evaluate_context(
        &self,
        bus: &EventBus,
        widget_id: &str,
        logic_js: &str,
        state: Value,
        config: Value,
        timeout: Duration,
    ) -> SandboxContextResult;
}

pub struct WsContextEvaluator;

#[async_trait]
impl ContextEvaluator for WsContextEvaluator {
    async fn evaluate_context(
        &self,
        bus: &EventBus,
        widget_id: &str,
        logic_js: &str,
        state: Value,
        config: Value,
        timeout: Duration,
    ) -> SandboxContextResult {
        bus.evaluate_context_in_frontend(widget_id, logic_js, state, config, timeout)
            .await
    }
}

fn default_app_paths(
    export_dir: &Path,
    artifacts_dir: Option<&Path>,
    acp_attachments_dir: Option<&Path>,
) -> AppPaths {
    let base_parent = if export_dir.file_name().and_then(|s| s.to_str()) == Some("exports") {
        export_dir.parent().map(Path::to_path_buf)
    } else {
        None
    };
    let resolved_widgets_dir = match &base_parent {
        Some(parent) => parent.join("widgets"),
        None => export_dir.join("pulse-hub-widgets"),
    };
    let resolved_artifacts_dir =
        artifacts_dir
            .map(Path::to_path_buf)
            .unwrap_or_else(|| match &base_parent {
                Some(parent) => parent.join("artifacts"),
                None => export_dir.join("pulse-hub-artifacts"),
            });
    let resolved_acp_attachments_dir =
        acp_attachments_dir
            .map(Path::to_path_buf)
            .unwrap_or_else(|| match &base_parent {
                Some(parent) => parent.join("acp-attachments"),
                None => export_dir.join("pulse-hub-acp-attachments"),
            });
    AppPaths {
        widgets_dir: resolved_widgets_dir,
        artifacts_dir: resolved_artifacts_dir,
        export_dir: export_dir.to_path_buf(),
        acp_attachments_dir: resolved_acp_attachments_dir,
    }
}

#[derive(Clone)]
pub struct McpServer {
    store: StateStore,
    bus: EventBus,
    hitl: Arc<HitlCoordinator>,
    widget_service: Arc<WidgetService>,
    has_custom_widget_service: bool,
    canvas_service: Arc<CanvasService>,
    has_custom_canvas_service: bool,
    settings_service: Arc<SettingsService>,
    has_custom_settings_service: bool,
    artifact_service: Arc<ArtifactService>,
    has_custom_artifact_service: bool,
    graph_service: Arc<GraphService>,
    has_custom_graph_service: bool,
    rich_service: Arc<RichService>,
    has_custom_rich_service: bool,
    deliver_service: Arc<DeliverService>,
    has_custom_deliver_service: bool,
    export_dir: PathBuf,
    bearer_token: String,
    verifier: Arc<dyn SandboxVerifier>,
    context_evaluator: Arc<dyn ContextEvaluator>,
    acp_pool: Arc<AcpSessionPool>,
    acp_service: Arc<AcpSessionService>,
    has_custom_acp_service: bool,
    acp_attachments_dir: Option<PathBuf>,
    artifacts_dir: Option<PathBuf>,
}

impl McpServer {
    pub fn new(
        store: StateStore,
        bus: EventBus,
        export_dir: PathBuf,
        bearer_token: String,
    ) -> Self {
        let verifier = Arc::new(WsSandboxVerifier {
            bus: bus.clone(),
            timeout: Duration::from_secs(3),
        });
        Self::with_verifier_and_context_evaluator(
            store,
            bus,
            export_dir,
            bearer_token,
            verifier,
            Arc::new(WsContextEvaluator),
        )
    }

    pub fn with_verifier(
        store: StateStore,
        bus: EventBus,
        export_dir: PathBuf,
        bearer_token: String,
        verifier: Arc<dyn SandboxVerifier>,
    ) -> Self {
        Self::with_verifier_and_context_evaluator(
            store,
            bus,
            export_dir,
            bearer_token,
            verifier,
            Arc::new(WsContextEvaluator),
        )
    }

    pub fn with_context_evaluator(
        store: StateStore,
        bus: EventBus,
        export_dir: PathBuf,
        bearer_token: String,
        context_evaluator: Arc<dyn ContextEvaluator>,
    ) -> Self {
        let verifier = Arc::new(WsSandboxVerifier {
            bus: bus.clone(),
            timeout: Duration::from_secs(3),
        });
        Self::with_verifier_and_context_evaluator(
            store,
            bus,
            export_dir,
            bearer_token,
            verifier,
            context_evaluator,
        )
    }

    pub fn with_verifier_and_context_evaluator(
        store: StateStore,
        bus: EventBus,
        export_dir: PathBuf,
        bearer_token: String,
        verifier: Arc<dyn SandboxVerifier>,
        context_evaluator: Arc<dyn ContextEvaluator>,
    ) -> Self {
        let hitl = Arc::new(HitlCoordinator::new(store.clone(), bus.event_sender()));
        let acp_pool = Arc::new(AcpSessionPool::new(
            store.clone(),
            bus.clone(),
            String::new(),
            bearer_token.clone(),
        ));
        let paths = default_app_paths(&export_dir, None, None);
        let artifact_service = Arc::new(ArtifactService::new(
            store.clone(),
            bus.clone(),
            paths.clone(),
        ));
        let widget_service = Arc::new(
            WidgetService::new(store.clone(), bus.clone(), paths.clone())
                .with_lifecycle_hook(artifact_service.clone()),
        );
        let canvas_service = Arc::new(
            CanvasService::new(store.clone(), bus.clone(), paths)
                .with_deletion_hook(acp_pool.clone()),
        );
        let settings_service = Arc::new(SettingsService::new(store.clone(), bus.clone()));
        let graph_service = Arc::new(GraphService::new(
            store.clone(),
            bus.clone(),
            acp_pool.clone(),
        ));
        let rich_service = Arc::new(RichService::new(
            store.clone(),
            bus.clone(),
            widget_service.clone(),
        ));
        let deliver_service = Arc::new(DeliverService::new(
            store.clone(),
            widget_service.clone(),
            canvas_service.clone(),
            settings_service.clone(),
            graph_service.clone(),
            acp_pool.clone(),
        ));
        let acp_service = Arc::new(
            AcpSessionService::new(store.clone(), bus.clone(), acp_pool.clone())
                .with_artifact_service(artifact_service.clone()),
        );
        Self {
            store,
            bus,
            hitl,
            widget_service,
            has_custom_widget_service: false,
            canvas_service,
            has_custom_canvas_service: false,
            settings_service,
            has_custom_settings_service: false,
            artifact_service,
            has_custom_artifact_service: false,
            graph_service,
            has_custom_graph_service: false,
            rich_service,
            has_custom_rich_service: false,
            deliver_service,
            has_custom_deliver_service: false,
            export_dir,
            bearer_token,
            verifier,
            context_evaluator,
            acp_pool,
            acp_service,
            has_custom_acp_service: false,
            acp_attachments_dir: None,
            artifacts_dir: None,
        }
    }

    pub fn with_hitl(mut self, hitl: Arc<HitlCoordinator>) -> Self {
        self.hitl = hitl;
        self
    }

    pub fn hitl(&self) -> &Arc<HitlCoordinator> {
        &self.hitl
    }

    fn rebuild_acp_service(&mut self) {
        if self.has_custom_acp_service {
            return;
        }
        let mut svc =
            AcpSessionService::new(self.store.clone(), self.bus.clone(), self.acp_pool.clone())
                .with_artifact_service(self.artifact_service.clone());
        if let Some(dir) = self
            .acp_attachments_dir
            .clone()
            .or_else(|| self.acp_pool.acp_attachments_dir().map(Path::to_path_buf))
        {
            svc = svc.with_acp_attachments_dir(dir);
        }
        self.acp_service = Arc::new(svc);
    }

    fn rebuild_default_deliver_service(&mut self) {
        if !self.has_custom_deliver_service {
            let mut svc = DeliverService::new(
                self.store.clone(),
                self.widget_service.clone(),
                self.canvas_service.clone(),
                self.settings_service.clone(),
                self.graph_service.clone(),
                self.acp_pool.clone(),
            );
            if let Some(ref dir) = self.artifacts_dir {
                svc = svc.with_artifacts_dir(dir.clone());
            }
            self.deliver_service = Arc::new(svc);
        }
    }

    fn rebuild_default_canvas_service(&mut self) {
        if !self.has_custom_canvas_service {
            let paths = default_app_paths(
                &self.export_dir,
                self.artifacts_dir.as_deref(),
                self.acp_attachments_dir.as_deref(),
            );
            self.canvas_service = Arc::new(
                CanvasService::new(self.store.clone(), self.bus.clone(), paths)
                    .with_deletion_hook(self.acp_pool.clone()),
            );
        }
        self.rebuild_default_deliver_service();
    }

    fn rebuild_default_artifact_and_rich_services(&mut self) {
        if !self.has_custom_artifact_service {
            let paths = default_app_paths(
                &self.export_dir,
                self.artifacts_dir.as_deref(),
                self.acp_attachments_dir.as_deref(),
            );
            self.artifact_service = Arc::new(ArtifactService::new(
                self.store.clone(),
                self.bus.clone(),
                paths,
            ));
        }
        if !self.has_custom_rich_service {
            self.rich_service = Arc::new(RichService::new(
                self.store.clone(),
                self.bus.clone(),
                self.widget_service.clone(),
            ));
        }
        self.rebuild_acp_service();
        self.rebuild_default_deliver_service();
    }

    fn rebuild_default_graph_service(&mut self) {
        if !self.has_custom_graph_service {
            self.graph_service = Arc::new(GraphService::new(
                self.store.clone(),
                self.bus.clone(),
                self.acp_pool.clone(),
            ));
        }
        self.rebuild_default_deliver_service();
    }

    pub fn with_acp_pool(mut self, acp_pool: Arc<AcpSessionPool>) -> Self {
        self.acp_pool = acp_pool;
        self.rebuild_acp_service();
        self.rebuild_default_canvas_service();
        self.rebuild_default_graph_service();
        self
    }

    pub fn with_acp_session_service(mut self, acp_service: Arc<AcpSessionService>) -> Self {
        self.acp_pool = acp_service.acp_pool().clone();
        self.acp_service = acp_service;
        self.has_custom_acp_service = true;
        self.rebuild_default_canvas_service();
        self.rebuild_default_graph_service();
        self
    }

    pub fn with_widget_service(mut self, widget_service: Arc<WidgetService>) -> Self {
        self.widget_service = widget_service;
        self.has_custom_widget_service = true;
        self.rebuild_default_artifact_and_rich_services();
        self
    }

    pub fn widget_service(&self) -> &Arc<WidgetService> {
        &self.widget_service
    }

    pub fn with_canvas_service(mut self, canvas_service: Arc<CanvasService>) -> Self {
        self.canvas_service = canvas_service;
        self.has_custom_canvas_service = true;
        self.rebuild_default_deliver_service();
        self
    }

    pub fn canvas_service(&self) -> &Arc<CanvasService> {
        &self.canvas_service
    }

    pub fn with_settings_service(mut self, settings_service: Arc<SettingsService>) -> Self {
        self.settings_service = settings_service;
        self.has_custom_settings_service = true;
        self.rebuild_default_deliver_service();
        self
    }

    pub fn settings_service(&self) -> &Arc<SettingsService> {
        &self.settings_service
    }

    pub fn with_artifact_service(mut self, artifact_service: Arc<ArtifactService>) -> Self {
        self.artifact_service = artifact_service;
        self.has_custom_artifact_service = true;
        self
    }

    pub fn with_graph_service(mut self, graph_service: Arc<GraphService>) -> Self {
        self.graph_service = graph_service;
        self.has_custom_graph_service = true;
        self.rebuild_default_deliver_service();
        self
    }

    pub fn with_rich_service(mut self, rich_service: Arc<RichService>) -> Self {
        self.rich_service = rich_service;
        self.has_custom_rich_service = true;
        self
    }

    pub fn with_deliver_service(mut self, deliver_service: Arc<DeliverService>) -> Self {
        self.deliver_service = deliver_service;
        self.has_custom_deliver_service = true;
        self
    }

    pub fn deliver_service(&self) -> &Arc<DeliverService> {
        &self.deliver_service
    }

    pub fn with_acp_attachments_dir(mut self, dir: impl Into<PathBuf>) -> Self {
        self.acp_attachments_dir = Some(dir.into());
        self.rebuild_default_artifact_and_rich_services();
        if !self.has_custom_widget_service {
            let paths = default_app_paths(
                &self.export_dir,
                self.artifacts_dir.as_deref(),
                self.acp_attachments_dir.as_deref(),
            );
            self.widget_service = Arc::new(
                WidgetService::new(self.store.clone(), self.bus.clone(), paths)
                    .with_lifecycle_hook(self.artifact_service.clone()),
            );
            if !self.has_custom_rich_service {
                self.rich_service = Arc::new(RichService::new(
                    self.store.clone(),
                    self.bus.clone(),
                    self.widget_service.clone(),
                ));
            }
        }
        self.rebuild_default_canvas_service();
        self.rebuild_default_deliver_service();
        self
    }

    pub fn with_artifacts_dir(mut self, dir: impl Into<PathBuf>) -> Self {
        let dir = dir.into();
        self.artifacts_dir = Some(dir);
        self.rebuild_default_artifact_and_rich_services();
        if !self.has_custom_widget_service {
            let paths = default_app_paths(
                &self.export_dir,
                self.artifacts_dir.as_deref(),
                self.acp_attachments_dir.as_deref(),
            );
            self.widget_service = Arc::new(
                WidgetService::new(self.store.clone(), self.bus.clone(), paths)
                    .with_lifecycle_hook(self.artifact_service.clone()),
            );
            if !self.has_custom_rich_service {
                self.rich_service = Arc::new(RichService::new(
                    self.store.clone(),
                    self.bus.clone(),
                    self.widget_service.clone(),
                ));
            }
        }
        self.rebuild_default_canvas_service();
        self.rebuild_default_deliver_service();
        self
    }

    pub fn artifacts_dir(&self) -> PathBuf {
        if let Some(ref dir) = self.artifacts_dir {
            return dir.clone();
        }
        self.widget_service.paths().artifacts_dir.clone()
    }

    pub fn acp_attachments_dir(&self) -> Option<&Path> {
        self.acp_attachments_dir
            .as_deref()
            .or_else(|| self.acp_pool.acp_attachments_dir())
    }

    pub fn acp_pool(&self) -> &Arc<AcpSessionPool> {
        &self.acp_pool
    }

    pub fn acp_service(&self) -> &Arc<AcpSessionService> {
        &self.acp_service
    }

    pub fn tool_definitions() -> Value {
        let mut defs = Vec::new();
        defs.extend(Self::widget_tool_definitions());
        defs.extend(Self::canvas_tool_definitions());
        defs.push(Self::ui_ask_tool_definition());
        defs.push(Self::ui_present_tool_definition());
        defs.push(Self::canvas_context_tool_definition());
        defs.push(Self::canvas_deliver_tool_definition());
        defs.push(Self::canvas_rich_patch_tool_definition());
        defs.push(Self::canvas_graph_patch_tool_definition());
        defs.push(Self::canvas_graph_read_tool_definition());
        defs.push(Self::acp_list_tool_definition());
        defs.push(Self::acp_read_tool_definition());
        defs.push(Self::acp_spawn_tool_definition());
        defs.push(Self::acp_send_tool_definition());
        defs.push(Self::acp_cancel_tool_definition());
        defs.push(Self::acp_archive_tool_definition());
        defs.push(Self::acp_delete_tool_definition());
        defs.extend(Self::rule_tool_definitions());
        Value::Array(defs)
    }

    pub async fn handle_rpc(&self, req: JsonRpcRequest) -> JsonRpcResponse {
        self.handle_request(req, McpRequestContext::default()).await
    }

    pub async fn handle_request(
        &self,
        req: JsonRpcRequest,
        ctx: McpRequestContext,
    ) -> JsonRpcResponse {
        let id = req.id.unwrap_or(Value::Null);
        match req.method.as_str() {
            "initialize" => {
                let instructions = self.build_initialize_instructions(&ctx).await;
                JsonRpcResponse {
                    jsonrpc: "2.0",
                    id,
                    result: Some(json!({
                        "protocolVersion": "2024-11-05",
                        "serverInfo": { "name": "pulse-hub-mcp", "version": env!("CARGO_PKG_VERSION") },
                        "capabilities": { "tools": {} },
                        "instructions": instructions
                    })),
                    error: None,
                }
            }
            "ping" => JsonRpcResponse {
                jsonrpc: "2.0",
                id,
                result: Some(json!({})),
                error: None,
            },
            "tools/list" => {
                let tools = if ctx.is_observer() {
                    let filtered = Self::tool_definitions()
                        .as_array()
                        .map(|arr| {
                            arr.iter()
                                .filter(|tool| {
                                    tool.get("name")
                                        .and_then(Value::as_str)
                                        .is_some_and(|n| OBSERVER_ALLOWED_MCP_TOOLS.contains(&n))
                                })
                                .cloned()
                                .collect::<Vec<_>>()
                        })
                        .unwrap_or_default();
                    Value::Array(filtered)
                } else {
                    Self::tool_definitions()
                };
                JsonRpcResponse {
                    jsonrpc: "2.0",
                    id,
                    result: Some(json!({ "tools": tools })),
                    error: None,
                }
            }
            "tools/call" => {
                let name = req
                    .params
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let args = req
                    .params
                    .get("arguments")
                    .filter(|v| !v.is_null())
                    .cloned()
                    .unwrap_or_else(|| json!({}));

                match self.dispatch_tool(name, args, &ctx).await {
                    Ok(payload) => JsonRpcResponse {
                        jsonrpc: "2.0",
                        id,
                        result: Some(json!({
                            "content": [{ "type": "text", "text": serde_json::to_string(&payload).unwrap_or_default() }],
                            "structuredContent": payload
                        })),
                        error: None,
                    },
                    Err(err) => {
                        let data = match &err {
                            McpError::ConcurrencyLimitReached(_) => {
                                Some(json!({ "code": "CONCURRENCY_LIMIT_REACHED" }))
                            }
                            McpError::ObserverSingleBoardConflict { data, .. } => {
                                Some(data.clone())
                            }
                            _ => None,
                        };
                        JsonRpcResponse {
                            jsonrpc: "2.0",
                            id,
                            result: None,
                            error: Some(JsonRpcError {
                                code: -32000,
                                message: err.to_string(),
                                data,
                            }),
                        }
                    }
                }
            }
            other => JsonRpcResponse {
                jsonrpc: "2.0",
                id,
                result: None,
                error: Some(JsonRpcError {
                    code: -32601,
                    message: format!("unknown method '{other}'"),
                    data: None,
                }),
            },
        }
    }

    async fn resolve_caller_session(
        &self,
        ctx: &McpRequestContext,
    ) -> Result<Option<ResolvedCallerSession>, McpError> {
        if ctx.is_observer() {
            let Some(target_sid) = ctx
                .observer_target_session_id
                .as_deref()
                .and_then(sanitize_header_session_id)
            else {
                return Err(McpError::InvalidParams(
                    "observer request missing X-Pulse-Hub-Observer-Target-Session-Id".into(),
                ));
            };
            let stored = self.acp_service.get_stored_session(&target_sid, 0)?;
            let live = self.acp_pool.acp_state().get_live_session(&target_sid);
            if stored.is_none() && live.is_none() {
                return Err(McpError::InvalidParams(format!(
                    "observer target ACP session '{target_sid}' not found"
                )));
            }
            let active_canvas = self.settings_service.active_canvas_id();
            let canvas_id = if target_sid == ACP_DRAWER_SESSION_ID {
                active_canvas
            } else {
                live.as_ref()
                    .map(|m| m.canvas_id.clone())
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| {
                        stored
                            .as_ref()
                            .map(|r| r.canvas_id.clone())
                            .filter(|s| !s.trim().is_empty())
                    })
                    .unwrap_or(active_canvas)
            };
            return Ok(Some(ResolvedCallerSession {
                session_id: target_sid,
                canvas_id,
                is_observer: true,
            }));
        }

        let Some(sid) = ctx
            .session_id
            .as_deref()
            .and_then(sanitize_header_session_id)
        else {
            return Ok(None);
        };

        let stored = self.acp_service.get_stored_session(&sid, 0)?;
        let live = self.acp_pool.acp_state().get_live_session(&sid);

        if stored.is_none() && live.is_none() {
            return Ok(None);
        }

        let active_canvas = self.settings_service.active_canvas_id();

        let canvas_id = if sid == ACP_DRAWER_SESSION_ID {
            active_canvas
        } else {
            live.as_ref()
                .map(|m| m.canvas_id.clone())
                .filter(|s| !s.trim().is_empty())
                .or_else(|| {
                    stored
                        .as_ref()
                        .map(|r| r.canvas_id.clone())
                        .filter(|s| !s.trim().is_empty())
                })
                .unwrap_or(active_canvas)
        };

        Ok(Some(ResolvedCallerSession {
            session_id: sid,
            canvas_id,
            is_observer: false,
        }))
    }

    async fn build_initialize_instructions(&self, ctx: &McpRequestContext) -> String {
        let locale = self.settings_service.resolve_locale();
        if ctx.is_observer() {
            let target_sid = ctx
                .observer_target_session_id
                .as_deref()
                .unwrap_or("unknown");
            return crate::acp::build_mcp_observer_instructions(target_sid, locale);
        }
        build_mcp_generic_instructions(locale)
    }

    async fn dispatch_tool(
        &self,
        name: &str,
        args: Value,
        ctx: &McpRequestContext,
    ) -> Result<Value, McpError> {
        // Backward-compatible alias mapping for legacy dotted tool names (e.g. `acp.list` -> `acp_list`).
        let canonical = name.replace('.', "_");
        if ctx.is_observer() && !OBSERVER_ALLOWED_MCP_TOOLS.contains(&canonical.as_str()) {
            return Err(McpError::ObserverToolForbidden(canonical));
        }
        match canonical.as_str() {
            "topic_list" => self.tool_topic_list(),
            "topic_inspect" => self.tool_topic_inspect(args),
            "widget_list" => self.tool_widget_list(args),
            "widget_read" => self.tool_widget_read(args),
            "widget_verify" => self.tool_widget_verify(args).await,
            "widget_write" => self.tool_widget_write(args),
            "widget_export" => self.tool_widget_export(args),
            "widget_delete" => self.tool_widget_delete(args),
            "canvas_list" => self.tool_canvas_list(),
            "canvas_create" => self.tool_canvas_create(args),
            "canvas_layout" => self.tool_canvas_layout(args),
            "canvas_auto_layout" => self.tool_canvas_auto_layout(args),
            "ui_ask" => self.tool_ui_ask(args).await,
            "ui_present" => self.tool_ui_present(args),
            "canvas_context" => {
                let caller = self.resolve_caller_session(ctx).await?;
                self.tool_canvas_context(args, caller.as_ref()).await
            }
            "canvas_deliver" => {
                let caller = self.resolve_caller_session(ctx).await?;
                self.tool_canvas_deliver(args, caller.as_ref())
            }
            "canvas_rich_patch" => {
                let caller = self.resolve_caller_session(ctx).await?;
                self.tool_canvas_rich_patch(args, caller.as_ref())
            }
            "canvas_graph_patch" => {
                let caller = self.resolve_caller_session(ctx).await?;
                self.tool_canvas_graph_patch(args, caller.as_ref())
            }
            "canvas_graph_read" => self.tool_canvas_graph_read(args),
            "acp_list" => self.tool_acp_list(args).await,
            "acp_read" => self.tool_acp_read(args).await,
            "acp_spawn" => {
                let caller = self.resolve_caller_session(ctx).await?;
                self.tool_acp_spawn(args, caller.as_ref()).await
            }
            "acp_send" => self.tool_acp_send(args).await,
            "acp_cancel" => self.tool_acp_cancel(args).await,
            "acp_archive" => self.tool_acp_archive(args).await,
            "acp_delete" => self.tool_acp_delete(args).await,
            "rule_list" => self.tool_rule_list(args),
            "rule_upsert" => self.tool_rule_upsert(args),
            "rule_delete" => self.tool_rule_delete(args),
            _ => Err(McpError::InvalidParams(format!("unknown tool '{name}'"))),
        }
    }
}

async fn handle_mcp_http(
    State(server): State<McpServer>,
    headers: HeaderMap,
    Json(req): Json<JsonRpcRequest>,
) -> Response {
    let authed = headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|raw| raw.strip_prefix("Bearer "))
        .is_some_and(|tok| tok == server.bearer_token);

    if !authed {
        return StatusCode::UNAUTHORIZED.into_response();
    }

    let ctx = extract_request_context(&headers);

    // Per MCP Streamable HTTP spec, JSON-RPC notifications (no id, e.g. notifications/initialized)
    // MUST return 202 Accepted with an empty body.
    if req.id.is_none() || req.method.starts_with("notifications/") {
        tracing::debug!(
            method = %req.method,
            has_session_header = ctx.session_id.is_some(),
            "received MCP notification"
        );
        return StatusCode::ACCEPTED.into_response();
    }

    tracing::info!(
        method = %req.method,
        has_session_header = ctx.session_id.is_some(),
        "handling MCP JSON-RPC request"
    );
    Json(server.handle_request(req, ctx).await).into_response()
}

pub fn build_mcp_router(server: McpServer) -> Router {
    Router::new()
        .route("/mcp", post(handle_mcp_http))
        .with_state(server)
}
