mod tools_acp;
mod tools_canvas;
mod tools_deliver;
mod tools_graph;
mod tools_hitl;
mod tools_rich_patch;
mod tools_rule;
mod tools_widget;

pub use tools_deliver::build_canvas_deliver_reply_hint;
pub use tools_graph::{
    fork_artifact_graph, resolve_graph_artifact_widget, ArtifactGraphForkParams,
};
pub use tools_rich_patch::{build_canvas_rich_patch_reply_hint, resolve_rich_artifact_widget};

use crate::acp::{
    build_mcp_external_instructions, build_mcp_session_instructions, AcpError, AcpSessionPool,
    McpDeliveredInstructionsSnapshot, ACP_DRAWER_SESSION_ID,
};
use async_trait::async_trait;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use core_bus::EventBus;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use thiserror::Error;
use widget_pkg::{
    contains_control_chars, SandboxContextResult, SandboxVerifyRequest, WidgetVerifyResult,
    DEFAULT_CANVAS_ID,
};

/// HTTP request header injected into ACP `session/new` / `session/load` / `session/resume`
/// `mcpServers` configs so Pulse Hub's local MCP server can identify the calling ACP session.
pub const MCP_SESSION_ID_HEADER: &str = "X-Pulse-Hub-Session-Id";

/// Per-request caller context extracted from the MCP HTTP transport (optional; external direct
/// MCP clients omit `X-Pulse-Hub-Session-Id` and pass `McpRequestContext::default()`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct McpRequestContext {
    pub session_id: Option<String>,
}

impl McpRequestContext {
    pub fn with_session_id(session_id: impl Into<String>) -> Self {
        Self {
            session_id: sanitize_header_session_id(&session_id.into()),
        }
    }
}

#[derive(Debug, Clone)]
pub(super) struct ResolvedCallerSession {
    pub session_id: String,
    pub canvas_id: String,
    pub system_prompt: Option<String>,
    pub auto_deliver_artifacts: bool,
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
    McpRequestContext { session_id }
}

#[derive(Debug, Error)]
pub enum McpError {
    #[error("invalid params: {0}")]
    InvalidParams(String),
    #[error("confirmation required for high-risk tool: {0}")]
    ConfirmationRequired(String),
    #[error("CONCURRENCY_LIMIT_REACHED: {0}")]
    ConcurrencyLimitReached(String),
    #[error("bus error: {0}")]
    Bus(#[from] core_bus::BusError),
    #[error("widget error: {0}")]
    Widget(#[from] widget_pkg::WidgetPkgError),
    #[error("acp error: {0}")]
    Acp(AcpError),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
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

#[derive(Clone)]
pub struct McpServer {
    bus: EventBus,
    export_dir: PathBuf,
    bearer_token: String,
    verifier: Arc<dyn SandboxVerifier>,
    context_evaluator: Arc<dyn ContextEvaluator>,
    acp_pool: Arc<AcpSessionPool>,
    acp_attachments_dir: Option<PathBuf>,
}

impl McpServer {
    pub fn new(bus: EventBus, export_dir: PathBuf, bearer_token: String) -> Self {
        let verifier = Arc::new(WsSandboxVerifier {
            bus: bus.clone(),
            timeout: Duration::from_secs(3),
        });
        Self::with_verifier_and_context_evaluator(
            bus,
            export_dir,
            bearer_token,
            verifier,
            Arc::new(WsContextEvaluator),
        )
    }

    pub fn with_verifier(
        bus: EventBus,
        export_dir: PathBuf,
        bearer_token: String,
        verifier: Arc<dyn SandboxVerifier>,
    ) -> Self {
        Self::with_verifier_and_context_evaluator(
            bus,
            export_dir,
            bearer_token,
            verifier,
            Arc::new(WsContextEvaluator),
        )
    }

    pub fn with_context_evaluator(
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
            bus,
            export_dir,
            bearer_token,
            verifier,
            context_evaluator,
        )
    }

    pub fn with_verifier_and_context_evaluator(
        bus: EventBus,
        export_dir: PathBuf,
        bearer_token: String,
        verifier: Arc<dyn SandboxVerifier>,
        context_evaluator: Arc<dyn ContextEvaluator>,
    ) -> Self {
        let acp_pool = Arc::new(AcpSessionPool::new(
            bus.clone(),
            String::new(),
            bearer_token.clone(),
        ));
        Self {
            bus,
            export_dir,
            bearer_token,
            verifier,
            context_evaluator,
            acp_pool,
            acp_attachments_dir: None,
        }
    }

    pub fn with_acp_pool(mut self, acp_pool: Arc<AcpSessionPool>) -> Self {
        self.acp_pool = acp_pool;
        self
    }

    pub fn with_acp_attachments_dir(mut self, dir: impl Into<PathBuf>) -> Self {
        self.acp_attachments_dir = Some(dir.into());
        self
    }

    pub fn acp_attachments_dir(&self) -> Option<&Path> {
        self.acp_attachments_dir
            .as_deref()
            .or_else(|| self.acp_pool.acp_attachments_dir())
    }

    pub fn acp_pool(&self) -> &Arc<AcpSessionPool> {
        &self.acp_pool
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
            "tools/list" => JsonRpcResponse {
                jsonrpc: "2.0",
                id,
                result: Some(json!({ "tools": Self::tool_definitions() })),
                error: None,
            },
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
        let Some(sid) = ctx
            .session_id
            .as_deref()
            .and_then(sanitize_header_session_id)
        else {
            return Ok(None);
        };

        let store = self.bus.store();
        let stored = store.get_acp_session_with_timeline_limit(&sid, 0)?;
        let live = self.bus.acp_state().get_live_session(&sid);
        let pool_system_prompt = self.acp_pool.session_system_prompt(&sid).await;

        if stored.is_none() && live.is_none() {
            return Ok(None);
        }

        let active_canvas = store
            .load_desktop_settings()
            .ok()
            .map(|s| s.active_canvas_id)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_CANVAS_ID.to_string());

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

        let auto_deliver_artifacts = live
            .as_ref()
            .map(|m| m.auto_deliver_artifacts)
            .or_else(|| stored.as_ref().map(|r| r.auto_deliver_artifacts))
            .unwrap_or(false);

        let system_prompt = pool_system_prompt
            .or_else(|| stored.and_then(|r| r.system_prompt))
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        Ok(Some(ResolvedCallerSession {
            session_id: sid,
            canvas_id,
            system_prompt,
            auto_deliver_artifacts,
        }))
    }

    async fn build_initialize_instructions(&self, ctx: &McpRequestContext) -> String {
        let settings = self.bus.store().load_desktop_settings().unwrap_or_default();
        let locale = settings.locale.resolve();
        let active_canvas_id = {
            let trimmed = settings.active_canvas_id.trim();
            if trimmed.is_empty() {
                DEFAULT_CANVAS_ID.to_string()
            } else {
                trimmed.to_string()
            }
        };

        if let Ok(Some(caller)) = self.resolve_caller_session(ctx).await {
            let instructions = build_mcp_session_instructions(
                &caller.canvas_id,
                Some(&active_canvas_id),
                &caller.session_id,
                caller.system_prompt.as_deref(),
                caller.auto_deliver_artifacts,
                locale,
            );
            let tracking_canvas = if caller.session_id == ACP_DRAWER_SESSION_ID {
                active_canvas_id.clone()
            } else {
                caller.canvas_id.clone()
            };
            self.acp_pool
                .record_mcp_instructions_delivered(
                    &caller.session_id,
                    McpDeliveredInstructionsSnapshot {
                        canvas_id: tracking_canvas,
                        auto_deliver_artifacts: caller.auto_deliver_artifacts,
                        locale,
                        system_prompt: caller.system_prompt,
                    },
                )
                .await;
            return instructions;
        }

        build_mcp_external_instructions(&active_canvas_id, locale)
    }

    async fn dispatch_tool(
        &self,
        name: &str,
        args: Value,
        ctx: &McpRequestContext,
    ) -> Result<Value, McpError> {
        // Backward-compatible alias mapping for legacy dotted tool names (e.g. `acp.list` -> `acp_list`).
        let canonical = name.replace('.', "_");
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
            "canvas_rich_patch" => self.tool_canvas_rich_patch(args),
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
