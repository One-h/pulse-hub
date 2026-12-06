use crate::acp::{detect_available_agents, AcpError, AcpSessionPool, AcpSpawnParams};
use crate::layout::{
    compute_auto_layout_for_layouts, compute_card_chrome, compute_rendered_layout_entry,
    AutoLayoutStrategy, CanvasGeometry, RenderedLayoutEntry,
};
use async_trait::async_trait;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use core_bus::{
    normalize_engine_id, notifications::topic_matches, redact_sensitive_string,
    sanitize_context_value, sanitize_non_secret_config, EventBus,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use thiserror::Error;
use tokio::task::JoinSet;
use widget_pkg::{
    expand_tilde_path, normalize_acp_permission_mode, strip_injected_acp_prompt_context,
    summarize_acp_preview, AcpDispatchSource, AcpListResult, AcpMcpSessionSummary,
    AcpPendingPermissionInfo, AcpPermissionOption, AcpReadResult, AcpReadTimelineMessage,
    AcpSessionStatus, AcpTimelineEntry, AcpTimelineMessageKind, BusEvent, CanvasInfo,
    CanvasLayoutItem, HitlAskRequest, HitlPresentRequest, SandboxContextResult,
    SandboxVerifyRequest, WidgetPackage, WidgetVerifyResult, DEFAULT_CANVAS_ID,
};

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
}

const DEFAULT_CONTEXT_EVENT_LIMIT: usize = 5;
const MAX_CONTEXT_EVENT_LIMIT: usize = 20;
const CONTEXT_EVAL_TIMEOUT: Duration = Duration::from_millis(800);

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
        }
    }

    pub fn with_acp_pool(mut self, acp_pool: Arc<AcpSessionPool>) -> Self {
        self.acp_pool = acp_pool;
        self
    }

    pub fn acp_pool(&self) -> &Arc<AcpSessionPool> {
        &self.acp_pool
    }

    pub fn tool_definitions() -> Value {
        Value::Array(vec![
            json!({ "name": "topic.list", "description": "List active topics and recent timestamps", "inputSchema": { "type": "object", "properties": {} } }),
            json!({ "name": "topic.inspect", "description": "Inspect recent sanitized event samples for a topic", "inputSchema": { "type": "object", "required": ["topic"], "properties": { "topic": { "type": "string" }, "limit": { "type": "integer", "default": 5 } } } }),
            json!({
                "name": "widget.list",
                "description": "List all installed widget packages (including optional manifest.defaultPinned) and canvas layouts (including pinned?: boolean), along with canvasGeometry constants (safeOriginX=60, safeOriginY=80, recommendedGap=24, gridSnap=20, headerHeight=30, defaultActionBarHeight=40, frameBorderPx=2) and per-card outer renderedBoxes. Note: layout w and h specify the inner .widget-content area, NOT the outer frame; outer rendered height = h + headerHeight (30px) + actionBarHeight (40px when manifest.actions is non-empty, else 0px) + frameBorderPx (2px), and outer width = w + frameBorderPx (2px). When non-overlapping placement is desired, stack below renderedBox.y + renderedBox.height + recommendedGap (starting at safeOriginY: 80 to clear the top floating dock). When pinned=true, x/y are viewport-fixed logical coordinates above the canvas.",
                "inputSchema": { "type": "object", "properties": { "canvasId": { "type": "string" } } }
            }),
            json!({
                "name": "widget.read",
                "description": "Read a widget package (manifest, logicJs, viewJs/viewHtml), its current state, and outer chrome height metadata (headerHeight, actionBarHeight, borderPx)",
                "inputSchema": { "type": "object", "required": ["id"], "properties": { "id": { "type": "string" } } }
            }),
            json!({ "name": "widget.write", "description": "Create or update a Widget Package after strict validation", "inputSchema": { "type": "object", "required": ["package"], "properties": { "package": { "type": "object" } } } }),
            json!({
                "name": "widget.verify",
                "description": "Validate a Widget Package schema/permissions/static rules and execute a live trial in the frontend Worker or html-sandbox iframe with sample data",
                "inputSchema": {
                    "type": "object",
                    "required": ["package"],
                    "properties": {
                        "package": { "type": "object" },
                        "sampleEvent": { "type": "object" },
                        "sampleState": { "type": "object" },
                        "sampleConfig": { "type": "object" }
                    }
                }
            }),
            json!({ "name": "widget.export", "description": "Export a widget to a shareable .pulsewidget ZIP file", "inputSchema": { "type": "object", "required": ["id"], "properties": { "id": { "type": "string" } } } }),
            json!({ "name": "widget.delete", "description": "Delete a widget (requires confirmed=true)", "inputSchema": { "type": "object", "required": ["id", "confirmed"], "properties": { "id": { "type": "string" }, "confirmed": { "type": "boolean" } } } }),
            json!({ "name": "canvas.list", "description": "List all user canvases", "inputSchema": { "type": "object", "properties": {} } }),
            json!({ "name": "canvas.create", "description": "Create a new customizable canvas", "inputSchema": { "type": "object", "required": ["name"], "properties": { "id": { "type": "string" }, "name": { "type": "string" } } } }),
            json!({
                "name": "canvas.layout",
                "description": "Update canvas widget coordinates, inner content sizes (w, h), visibility, and optional viewport pinning (pinned?: boolean, defaults to false; when true, x/y are fixed viewport coordinates that do not pan/zoom with the canvas stage). Defaults to 'default' canvas unless canvasId is specified, returning computed outer renderedBoxes. Important: w and h specify the inner .widget-content area, NOT the outer card frame; outer rendered height equals h + headerHeight (30px) + actionBarHeight (40px when manifest.actions is non-empty, else 0px) + frameBorderPx (2px), and outer width equals w + frameBorderPx (2px). Overlapping placements are permitted; when non-overlapping spacing is desired, use renderedBox.y + renderedBox.height + recommendedGap (24px) and safeOriginY: 80 to clear the top floating dock.",
                "inputSchema": {
                    "type": "object",
                    "required": ["items"],
                    "properties": {
                        "canvasId": { "type": "string" },
                        "items": {
                            "type": "array",
                            "description": "Layout items where w and h represent the inner .widget-content area in logical pixels.",
                            "items": {
                                "type": "object",
                                "required": ["widgetId", "x", "y", "w", "h"],
                                "properties": {
                                    "canvasId": { "type": "string" },
                                    "widgetId": { "type": "string" },
                                    "x": { "type": "number" },
                                    "y": { "type": "number" },
                                    "w": { "type": "integer", "description": "Inner .widget-content width (outer card width is w + 2px border)" },
                                    "h": { "type": "integer", "description": "Inner .widget-content height (outer card height is h + 30px header + 40px if manifest.actions non-empty + 2px border)" },
                                    "visible": { "type": "boolean" },
                                    "zIndex": { "type": "integer" },
                                    "pinned": { "type": "boolean", "description": "Optional. When true, pin the card to fixed viewport coordinates above the canvas stage (immune to canvas pan/zoom)" }
                                }
                            }
                        }
                    }
                }
            }),
            json!({ "name": "canvas.auto_layout", "description": "One-click auto layout for unpinned canvas widgets (grid, masonry, or focus); viewport-pinned cards are automatically skipped and preserved.", "inputSchema": { "type": "object", "properties": { "canvasId": { "type": "string" }, "strategy": { "type": "string", "enum": ["grid", "masonry", "focus"], "default": "grid" }, "columns": { "type": "integer" }, "gap": { "type": "number" } } } }),
            Self::ui_ask_tool_definition(),
            Self::ui_present_tool_definition(),
            Self::canvas_context_tool_definition(),
            Self::acp_list_tool_definition(),
            Self::acp_read_tool_definition(),
            Self::acp_spawn_tool_definition(),
            Self::acp_send_tool_definition(),
            Self::acp_cancel_tool_definition(),
        ])
    }

    fn acp_spawn_tool_definition() -> Value {
        json!({
            "name": "acp.spawn",
            "description": "Spawn a new ACP session card on the target canvas (defaults to active canvas), automatically finding a non-overlapping slot using card outer renderedBox geometry. Protected by maxConcurrentAcpSessions guardrail (returns CONCURRENCY_LIMIT_REACHED when active running sessions reach limit). Returns { sessionId, canvasId, status, layout }.",
            "inputSchema": {
                "type": "object",
                "required": ["title", "cwd"],
                "properties": {
                    "canvasId": { "type": "string", "description": "Optional target canvas ID (defaults to active canvas from desktop settings, or 'default')" },
                    "title": { "type": "string", "description": "Display title for the new ACP session card" },
                    "engine": { "type": "string", "enum": ["claude", "codex", "agy", "opencode"], "description": "Optional ACP engine ID (defaults to an installed local engine, or 'claude')" },
                    "cwd": { "type": "string", "description": "Existing local working directory for the session" },
                    "initialPrompt": { "type": "string", "description": "Optional initial prompt to start running immediately (non-blocking)" },
                    "permissionMode": { "type": "string", "enum": ["ask", "auto_allow", "plan"], "description": "Optional permission mode ('ask' | 'auto_allow' | 'plan')" },
                    "model": { "type": "string", "description": "Optional model identifier" },
                    "parentSessionId": { "type": "string", "description": "Optional parent/caller session ID for timeline dispatch attribution" }
                }
            }
        })
    }

    fn acp_send_tool_definition() -> Value {
        json!({
            "name": "acp.send",
            "description": "Send a new prompt or reply to an existing ACP session card by sessionId. Non-blocking: if the target session is currently running, the prompt is queued FIFO and executed automatically when ready. Returns { ok, sessionId, queued, status }.",
            "inputSchema": {
                "type": "object",
                "required": ["sessionId", "prompt"],
                "properties": {
                    "sessionId": { "type": "string", "description": "Target ACP session card ID" },
                    "prompt": { "type": "string", "description": "Prompt or reply text to deliver" },
                    "source": {
                        "description": "Optional dispatch source attribution (calling sessionId string or { sessionId?, label?, kind? })",
                        "oneOf": [
                            { "type": "string" },
                            {
                                "type": "object",
                                "properties": {
                                    "sessionId": { "type": "string" },
                                    "label": { "type": "string" },
                                    "kind": { "type": "string" }
                                }
                            }
                        ]
                    }
                }
            }
        })
    }

    fn acp_cancel_tool_definition() -> Value {
        json!({
            "name": "acp.cancel",
            "description": "Gracefully cancel the currently running turn for an ACP session card without destroying the card or clearing its historical timeline messages. Returns { ok, sessionId, cancelled, status }.",
            "inputSchema": {
                "type": "object",
                "required": ["sessionId"],
                "properties": {
                    "sessionId": { "type": "string", "description": "Target ACP session card ID" }
                }
            }
        })
    }

    fn acp_list_tool_definition() -> Value {
        json!({
            "name": "acp.list",
            "description": "List ACP agent sessions across canvases with active canvas prioritization (isCurrentCanvas: true sessions pinned first, then updatedAt descending). Omit canvasId for cross-canvas awareness; pass excludeSessionId to filter out the caller's own session.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "canvasId": {
                        "type": "string",
                        "description": "Optional canvas ID to restrict results to a single canvas (omit for all canvases)"
                    },
                    "includeArchived": {
                        "type": "boolean",
                        "default": false,
                        "description": "Whether to include archived sessions (default false)"
                    },
                    "excludeSessionId": {
                        "type": "string",
                        "description": "Optional ACP sessionId to exclude from results (e.g. caller's own sessionId)"
                    }
                }
            }
        })
    }

    fn acp_read_tool_definition() -> Value {
        json!({
            "name": "acp.read",
            "description": "Read structured timeline content, pending permission requests, and metadata for any ACP session across engines (Claude, Codex, AGY, OpenCode). Returns concise single-line tool summaries by default, or full tool inputs/outputs when includeToolCalls is true.",
            "inputSchema": {
                "type": "object",
                "required": ["sessionId"],
                "properties": {
                    "sessionId": {
                        "type": "string",
                        "description": "Target ACP sessionId returned by acp.list"
                    },
                    "limit": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 200,
                        "default": 30,
                        "description": "Maximum number of most recent timeline entries to return (default 30, max 200)"
                    },
                    "includeToolCalls": {
                        "type": "boolean",
                        "default": false,
                        "description": "When false (default), returns concise single-line tool summaries; when true, expands full sanitized tool input/output, detail, and locations"
                    }
                }
            }
        })
    }

    fn canvas_context_tool_definition() -> Value {
        json!({
            "name": "canvas.context",
            "description": "Read Pulse Hub canvas context for external agents. Omit widgetId for a summary of all AI-shared widgets on the target canvas (defaults to active canvas); pass widgetId for full sanitized widget detail, optional toContext(state, config) output, subscribed topics, and optional recent bus events.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "canvasId": {
                        "type": "string",
                        "description": "Optional canvas ID (defaults to active canvas from desktop settings, or 'default')"
                    },
                    "widgetId": {
                        "type": "string",
                        "description": "Optional widget ID for single-widget detail mode"
                    },
                    "includeRecentEvents": {
                        "type": "boolean",
                        "description": "Optional (detail mode): include up to eventLimit recent sanitized bus events matching widget topics"
                    },
                    "eventLimit": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 20,
                        "description": "Optional (detail mode): max recent bus events when includeRecentEvents is true (default 5, max 20)"
                    }
                }
            }
        })
    }

    fn ui_ask_tool_definition() -> Value {
        let fields_schema = json!({
            "type": "array",
            "description": "Form inputs used when kind == 'form'.",
            "items": {
                "type": "object",
                "required": ["id", "type"],
                "properties": {
                    "id": { "type": "string" },
                    "label": { "type": "string" },
                    "type": { "type": "string", "enum": ["text", "select", "boolean", "number"] },
                    "required": { "type": "boolean", "default": false },
                    "placeholder": { "type": "string" },
                    "description": { "type": "string" },
                    "defaultValue": {},
                    "options": {
                        "type": "array",
                        "items": {
                            "oneOf": [
                                { "type": "string" },
                                {
                                    "type": "object",
                                    "required": ["value", "label"],
                                    "properties": {
                                        "value": { "type": "string" },
                                        "label": { "type": "string" }
                                    }
                                }
                            ]
                        }
                    },
                    "min": { "type": "number" },
                    "max": { "type": "number" },
                    "step": { "type": "number" }
                }
            }
        });

        let response_schema = json!({
            "type": "object",
            "description": "Interactive response configuration (confirm, choice, or form).",
            "properties": {
                "kind": { "type": "string", "enum": ["confirm", "choice", "form"], "default": "confirm" },
                "options": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "required": ["id", "label"],
                        "properties": {
                            "id": { "type": "string" },
                            "label": { "type": "string" },
                            "tone": { "type": "string", "enum": ["primary", "default", "danger"], "default": "default" }
                        }
                    }
                },
                "fields": fields_schema,
                "allowComment": { "type": "boolean", "default": false },
                "submitLabel": { "type": "string" },
                "cancelLabel": { "type": "string" }
            }
        });

        json!({
            "name": "ui.ask",
            "description": "Present a blocking Human-in-the-Loop interactive card (confirm, choice, or form) in Pulse Hub's dedicated inbox tray using SchemaCard Rich Blocks, and await the user's decision or timeout without cluttering persistent canvas layouts. Returns { requestId, status: 'answered' | 'dismissed' | 'timeout', choice?, values, comment?, answeredAt }.",
            "inputSchema": {
                "type": "object",
                "required": ["title"],
                "properties": {
                    "title": { "type": "string", "description": "Concise card title explaining the requested decision or input." },
                    "sourceAgent": { "type": "string", "default": "external-agent", "description": "Originating agent name (e.g. 'claude-code', 'codex', 'agy', 'opencode')." },
                    "urgency": { "type": "string", "enum": ["silent", "normal", "attention"], "default": "normal", "description": "Attention level; 'attention' auto-reveals the inbox tray with a gentle pulse." },
                    "timeoutSec": { "type": "number", "default": 300, "minimum": 0.05, "maximum": 86400, "description": "Seconds to wait before returning { status: 'timeout' }." },
                    "body": {
                        "type": "object",
                        "description": "SchemaCard Rich Block body payload ({ blocks: [...], subtitle?, badge?, badgeTone?, footer?, metrics?, items? })."
                    },
                    "response": response_schema
                }
            }
        })
    }

    fn ui_present_tool_definition() -> Value {
        json!({
            "name": "ui.present",
            "description": "Push or idempotently update a non-blocking ephemeral status/progress/summary card by cardId in the dedicated inbox tray without modifying persistent canvas widgets.",
            "inputSchema": {
                "type": "object",
                "required": ["title"],
                "properties": {
                    "cardId": { "type": "string", "description": "Stable card identifier for idempotent create/update (auto-generated if omitted)." },
                    "title": { "type": "string", "description": "Card title." },
                    "sourceAgent": { "type": "string", "default": "external-agent", "description": "Originating agent name (e.g. 'claude-code', 'codex', 'agy', 'opencode')." },
                    "status": { "type": "string", "enum": ["running", "success", "warning", "error"], "default": "running" },
                    "urgency": { "type": "string", "enum": ["silent", "normal", "attention"], "default": "normal" },
                    "dismissible": { "type": "boolean", "default": true, "description": "Whether the user can manually dismiss this card." },
                    "body": {
                        "type": "object",
                        "description": "SchemaCard Rich Block body payload ({ blocks: [...], subtitle?, badge?, badgeTone?, footer?, metrics?, items? })."
                    }
                }
            }
        })
    }

    pub async fn handle_rpc(&self, req: JsonRpcRequest) -> JsonRpcResponse {
        let id = req.id.unwrap_or(Value::Null);
        match req.method.as_str() {
            "initialize" => JsonRpcResponse {
                jsonrpc: "2.0",
                id,
                result: Some(json!({
                    "protocolVersion": "2024-11-05",
                    "serverInfo": { "name": "pulse-hub-mcp", "version": env!("CARGO_PKG_VERSION") },
                    "capabilities": { "tools": {} }
                })),
                error: None,
            },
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
                    .cloned()
                    .unwrap_or_else(|| json!({}));

                match self.dispatch_tool(name, args).await {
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

    fn resolve_verify_sample_event(
        &self,
        pkg: &WidgetPackage,
        args: &Value,
    ) -> Result<BusEvent, McpError> {
        if let Some(ev_val) = args.get("sampleEvent") {
            if let Ok(full) = serde_json::from_value::<BusEvent>(ev_val.clone()) {
                return Ok(full);
            }
            if let Some(obj) = ev_val.as_object() {
                let topic = obj
                    .get("topic")
                    .and_then(Value::as_str)
                    .map(ToString::to_string)
                    .or_else(|| pkg.manifest.topics.first().cloned())
                    .unwrap_or_else(|| "system.pulse".into());
                let payload = obj.get("payload").cloned().unwrap_or_else(|| json!({}));
                let ts = obj
                    .get("ts")
                    .and_then(Value::as_i64)
                    .unwrap_or_else(EventBus::now_ms);
                let source = obj
                    .get("source")
                    .and_then(Value::as_str)
                    .unwrap_or("mcp:widget.verify")
                    .to_string();
                return Ok(BusEvent {
                    topic,
                    payload,
                    ts,
                    source,
                });
            }
            return Err(McpError::InvalidParams(
                "sampleEvent must be a BusEvent object".into(),
            ));
        }

        for topic in &pkg.manifest.topics {
            if let Some(latest) = self.bus.inspect_topic(topic, 1).into_iter().next() {
                return Ok(latest);
            }
        }

        let fallback_topic = pkg
            .manifest
            .topics
            .first()
            .cloned()
            .unwrap_or_else(|| "system.pulse".into());
        Ok(BusEvent {
            topic: fallback_topic,
            payload: json!({
                "value": 42.5,
                "status": "ok",
                "cpuPercent": 42.5,
                "cpuCores": 8,
                "memoryUsedMb": 4096,
                "memoryTotalMb": 16384,
                "memoryPercent": 25.0,
                "service": "pulse-hub",
                "latencyMs": 12
            }),
            ts: EventBus::now_ms(),
            source: "mcp:widget.verify".into(),
        })
    }

    fn resolve_verify_sample_state(
        &self,
        pkg: &WidgetPackage,
        args: &Value,
    ) -> Result<Value, McpError> {
        if let Some(state) = args.get("sampleState") {
            return Ok(state.clone());
        }
        if let Some(record) = self.bus.store().get_widget_state(&pkg.manifest.id)? {
            return Ok(record.state);
        }
        Ok(json!({}))
    }

    fn resolve_verify_sample_config(&self, pkg: &WidgetPackage, args: &Value) -> Value {
        if let Some(cfg) = args.get("sampleConfig") {
            return cfg.clone();
        }
        let mut defaults = serde_json::Map::new();
        if let Some(props) = pkg
            .manifest
            .config_schema
            .get("properties")
            .and_then(Value::as_object)
        {
            for (key, spec) in props {
                if let Some(def) = spec.get("default") {
                    defaults.insert(key.clone(), def.clone());
                }
            }
        }
        Value::Object(defaults)
    }

    async fn dispatch_tool(&self, name: &str, args: Value) -> Result<Value, McpError> {
        match name {
            "topic.list" => Ok(json!({ "topics": self.bus.list_topics() })),
            "topic.inspect" => {
                let topic = args
                    .get("topic")
                    .and_then(Value::as_str)
                    .ok_or_else(|| McpError::InvalidParams("missing 'topic'".into()))?;
                let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(5) as usize;
                Ok(json!({ "samples": self.bus.inspect_topic(topic, limit) }))
            }
            "widget.list" => {
                let widgets = self.bus.store().list_widgets()?;
                let layouts = match args.get("canvasId").and_then(Value::as_str) {
                    Some(cid) => self.bus.store().list_layouts_for_canvas(cid)?,
                    None => self.bus.store().list_layouts()?,
                };
                let widget_map: HashMap<&str, &WidgetPackage> = widgets
                    .iter()
                    .map(|pkg| (pkg.manifest.id.as_str(), pkg))
                    .collect();
                let rendered_boxes: Vec<RenderedLayoutEntry> = layouts
                    .iter()
                    .map(|layout| {
                        let pkg = widget_map.get(layout.widget_id.as_str()).copied();
                        compute_rendered_layout_entry(layout, pkg)
                    })
                    .collect();
                Ok(json!({
                    "widgets": widgets,
                    "layouts": layouts,
                    "canvasGeometry": CanvasGeometry::default(),
                    "renderedBoxes": rendered_boxes
                }))
            }
            "widget.read" => {
                let id = args
                    .get("id")
                    .and_then(Value::as_str)
                    .ok_or_else(|| McpError::InvalidParams("missing 'id'".into()))?;
                let widget = self.bus.store().get_widget(id)?;
                let state = self.bus.store().get_widget_state(id)?;
                let chrome = widget.as_ref().map(|pkg| compute_card_chrome(Some(pkg)));
                Ok(json!({ "widget": widget, "state": state, "chrome": chrome }))
            }
            "widget.verify" => {
                let pkg: WidgetPackage = serde_json::from_value(
                    args.get("package")
                        .cloned()
                        .ok_or_else(|| McpError::InvalidParams("missing 'package'".into()))?,
                )
                .map_err(|e| McpError::InvalidParams(e.to_string()))?;
                if let Err(err) = pkg.validate() {
                    let failure = WidgetVerifyResult::failure(
                        pkg.manifest.id.clone(),
                        false,
                        false,
                        0.0,
                        err.to_string(),
                    );
                    return Ok(serde_json::to_value(failure)?);
                }

                let sample_event = self.resolve_verify_sample_event(&pkg, &args)?;
                let sample_state = self.resolve_verify_sample_state(&pkg, &args)?;
                let sample_config = self.resolve_verify_sample_config(&pkg, &args);

                let result = self
                    .verifier
                    .verify(SandboxVerifyRequest {
                        request_id: String::new(),
                        package: pkg,
                        sample_event,
                        sample_state,
                        sample_config,
                    })
                    .await;
                Ok(serde_json::to_value(result)?)
            }
            "widget.write" => {
                let pkg: WidgetPackage = serde_json::from_value(
                    args.get("package")
                        .cloned()
                        .ok_or_else(|| McpError::InvalidParams("missing 'package'".into()))?,
                )
                .map_err(|e| McpError::InvalidParams(e.to_string()))?;
                pkg.validate()?;
                self.bus.store().upsert_widget(&pkg, EventBus::now_ms())?;
                self.bus.schedule_widget_sources(&pkg)?;
                self.bus.publish(
                    "hub.widget.updated",
                    json!({ "widgetId": pkg.manifest.id }),
                    "mcp:widget.write",
                );
                Ok(json!({ "ok": true, "id": pkg.manifest.id }))
            }
            "widget.export" => {
                let id = args
                    .get("id")
                    .and_then(Value::as_str)
                    .ok_or_else(|| McpError::InvalidParams("missing 'id'".into()))?;
                let pkg =
                    self.bus.store().get_widget(id)?.ok_or_else(|| {
                        McpError::InvalidParams(format!("widget '{id}' not found"))
                    })?;
                let bytes = pkg.export_zip_bytes()?;
                std::fs::create_dir_all(&self.export_dir)?;
                let out_path = self.export_dir.join(format!("{id}.pulsewidget"));
                std::fs::write(&out_path, bytes)?;
                Ok(json!({ "ok": true, "path": out_path.to_string_lossy() }))
            }
            "widget.delete" => {
                let id = args
                    .get("id")
                    .and_then(Value::as_str)
                    .ok_or_else(|| McpError::InvalidParams("missing 'id'".into()))?;
                let confirmed = args
                    .get("confirmed")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                if !confirmed {
                    return Err(McpError::ConfirmationRequired(format!(
                        "widget.delete('{id}') requires explicit user confirmation"
                    )));
                }
                self.bus.stop_widget_sources(id);
                let deleted = self.bus.store().delete_widget(id)?;
                self.bus.publish(
                    "hub.widget.deleted",
                    json!({ "widgetId": id }),
                    "mcp:widget.delete",
                );
                Ok(json!({ "ok": true, "deleted": deleted }))
            }
            "canvas.list" => {
                let canvases = self.bus.store().list_canvases()?;
                Ok(json!({ "canvases": canvases }))
            }
            "canvas.create" => {
                let name = args
                    .get("name")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| McpError::InvalidParams("missing 'name'".into()))?;
                let id = args
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
                    .unwrap_or_else(|| format!("canvas-{}", EventBus::now_ms()));
                let canvas = self.bus.store().create_canvas(&id, name)?;
                self.bus.publish(
                    "hub.canvas.updated",
                    json!({ "canvas": canvas }),
                    "mcp:canvas.create",
                );
                Ok(json!({ "ok": true, "canvas": canvas }))
            }
            "canvas.layout" => {
                let fallback_canvas_id = args
                    .get("canvasId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                let raw_items = args
                    .get("items")
                    .and_then(Value::as_array)
                    .ok_or_else(|| McpError::InvalidParams("missing 'items'".into()))?;
                let mut items = Vec::with_capacity(raw_items.len());
                let mut widget_cache: HashMap<String, Option<WidgetPackage>> = HashMap::new();
                let mut rendered_boxes = Vec::with_capacity(raw_items.len());
                for raw in raw_items {
                    let has_explicit_canvas = raw.get("canvasId").and_then(Value::as_str).is_some();
                    let mut item: CanvasLayoutItem = serde_json::from_value(raw.clone())
                        .map_err(|e| McpError::InvalidParams(e.to_string()))?;
                    if !has_explicit_canvas {
                        if let Some(ref cid) = fallback_canvas_id {
                            item.canvas_id = cid.clone();
                        }
                    }
                    self.bus.store().upsert_layout(&item)?;
                    if !widget_cache.contains_key(&item.widget_id) {
                        let pkg = self.bus.store().get_widget(&item.widget_id)?;
                        widget_cache.insert(item.widget_id.clone(), pkg);
                    }
                    let pkg_ref = widget_cache.get(&item.widget_id).and_then(Option::as_ref);
                    rendered_boxes.push(compute_rendered_layout_entry(&item, pkg_ref));
                    items.push(item);
                }
                self.bus.publish(
                    "hub.layout.updated",
                    json!({ "items": items }),
                    "mcp:canvas.layout",
                );
                Ok(json!({
                    "ok": true,
                    "count": items.len(),
                    "renderedBoxes": rendered_boxes
                }))
            }
            "canvas.auto_layout" => {
                let cid = args
                    .get("canvasId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(DEFAULT_CANVAS_ID);
                let strategy =
                    AutoLayoutStrategy::parse(args.get("strategy").and_then(Value::as_str));
                let columns = args
                    .get("columns")
                    .and_then(Value::as_u64)
                    .map(|v| v as usize);
                let gap = args.get("gap").and_then(Value::as_f64);
                let all_widgets = self.bus.store().list_widgets()?;
                let existing_layouts = self.bus.store().list_layouts_for_canvas(cid)?;
                let target_widgets: Vec<WidgetPackage> = if cid == DEFAULT_CANVAS_ID {
                    all_widgets.clone()
                } else {
                    all_widgets
                        .iter()
                        .filter(|w| {
                            existing_layouts
                                .iter()
                                .any(|l| l.widget_id == w.manifest.id && l.visible)
                        })
                        .cloned()
                        .collect()
                };
                let mut items = compute_auto_layout_for_layouts(
                    &target_widgets,
                    &existing_layouts,
                    strategy,
                    columns,
                    gap,
                );
                let widget_map: HashMap<&str, &WidgetPackage> = all_widgets
                    .iter()
                    .map(|pkg| (pkg.manifest.id.as_str(), pkg))
                    .collect();
                let mut rendered_boxes = Vec::with_capacity(items.len());
                for item in &mut items {
                    item.canvas_id = cid.to_string();
                    self.bus.store().upsert_layout(item)?;
                    let pkg = widget_map.get(item.widget_id.as_str()).copied();
                    rendered_boxes.push(compute_rendered_layout_entry(item, pkg));
                }
                self.bus.publish(
                    "hub.layout.updated",
                    json!({ "canvasId": cid, "strategy": strategy.as_str(), "items": items }),
                    "mcp:canvas.auto_layout",
                );
                Ok(json!({
                    "ok": true,
                    "canvasId": cid,
                    "strategy": strategy.as_str(),
                    "count": items.len(),
                    "items": items,
                    "renderedBoxes": rendered_boxes
                }))
            }
            "ui.ask" => {
                let mut req: HitlAskRequest = serde_json::from_value(args.clone())
                    .map_err(|e| McpError::InvalidParams(e.to_string()))?;
                if args.get("body").is_none() {
                    if let Some(obj) = args.as_object() {
                        let mut fallback_body = serde_json::Map::new();
                        for key in [
                            "blocks",
                            "subtitle",
                            "badge",
                            "badgeTone",
                            "footer",
                            "metrics",
                            "items",
                        ] {
                            if let Some(v) = obj.get(key) {
                                fallback_body.insert(key.to_string(), v.clone());
                            }
                        }
                        if !fallback_body.is_empty() {
                            req.body = Value::Object(fallback_body);
                        }
                    }
                }
                let result = self.bus.hitl().ask(req).await?;
                Ok(serde_json::to_value(result)?)
            }
            "ui.present" => {
                let mut req: HitlPresentRequest = serde_json::from_value(args.clone())
                    .map_err(|e| McpError::InvalidParams(e.to_string()))?;
                if args.get("body").is_none() {
                    if let Some(obj) = args.as_object() {
                        let mut fallback_body = serde_json::Map::new();
                        for key in [
                            "blocks",
                            "subtitle",
                            "badge",
                            "badgeTone",
                            "footer",
                            "metrics",
                            "items",
                        ] {
                            if let Some(v) = obj.get(key) {
                                fallback_body.insert(key.to_string(), v.clone());
                            }
                        }
                        if !fallback_body.is_empty() {
                            req.body = Value::Object(fallback_body);
                        }
                    }
                }
                let card = self.bus.hitl().present(req)?;
                Ok(json!({
                    "ok": true,
                    "cardId": card.card_id,
                    "status": card.status,
                    "updatedAt": card.updated_at,
                    "card": card
                }))
            }
            "canvas.context" => self.tool_canvas_context(args).await,
            "acp.list" => self.tool_acp_list(args).await,
            "acp.read" => self.tool_acp_read(args).await,
            "acp.spawn" => self.tool_acp_spawn(args).await,
            "acp.send" => self.tool_acp_send(args).await,
            "acp.cancel" => self.tool_acp_cancel(args).await,
            other => Err(McpError::InvalidParams(format!("unknown tool '{other}'"))),
        }
    }

    async fn tool_acp_spawn(&self, args: Value) -> Result<Value, McpError> {
        let title = args
            .get("title")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| McpError::InvalidParams("missing 'title'".into()))?
            .to_string();

        let raw_cwd = args
            .get("cwd")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| McpError::InvalidParams("missing 'cwd'".into()))?;
        let cwd = expand_tilde_path(raw_cwd);
        if !Path::new(&cwd).is_dir() {
            return Err(McpError::InvalidParams(format!(
                "invalid working directory '{cwd}'"
            )));
        }

        let canvas = self.resolve_target_canvas(args.get("canvasId").and_then(Value::as_str))?;

        let engine = match args
            .get("engine")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(raw_engine) => normalize_engine_id(raw_engine)
                .ok_or_else(|| {
                    McpError::InvalidParams(format!("unknown ACP engine '{raw_engine}'"))
                })?
                .to_string(),
            None => detect_available_agents()
                .into_iter()
                .find(|a| a.installed)
                .map(|a| a.id)
                .unwrap_or_else(|| "claude".to_string()),
        };

        let permission_mode = match args
            .get("permissionMode")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(raw_mode) => Some(
                normalize_acp_permission_mode(raw_mode)
                    .ok_or_else(|| {
                        McpError::InvalidParams(format!("unsupported permissionMode '{raw_mode}'"))
                    })?
                    .to_string(),
            ),
            None => None,
        };

        let model = args
            .get("model")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);

        let initial_prompt = args
            .get("initialPrompt")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);

        let parent_session_id = args
            .get("parentSessionId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);

        let parent_label = match parent_session_id.as_deref() {
            Some(pid) => self.bus.store().get_acp_session(pid)?.map(|rec| rec.title),
            None => None,
        };

        let outcome = self
            .acp_pool
            .spawn_session_card(AcpSpawnParams {
                canvas_id: canvas.id,
                title,
                engine,
                cwd,
                initial_prompt,
                permission_mode,
                model,
                parent_session_id,
                parent_label,
            })
            .await?;

        Ok(serde_json::to_value(outcome)?)
    }

    fn resolve_dispatch_source(
        &self,
        raw_source: Option<&Value>,
        default_kind: &str,
    ) -> Result<AcpDispatchSource, McpError> {
        let store = self.bus.store();
        match raw_source {
            Some(Value::String(raw)) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    return Ok(AcpDispatchSource {
                        kind: default_kind.to_string(),
                        session_id: None,
                        label: None,
                    });
                }
                let stripped = trimmed.strip_prefix("session:").map(str::trim);
                let candidate = stripped.unwrap_or(trimmed);
                if let Some(rec) = store.get_acp_session(candidate)? {
                    return Ok(AcpDispatchSource {
                        kind: default_kind.to_string(),
                        session_id: Some(rec.session_id),
                        label: Some(rec.title),
                    });
                }
                if stripped.is_some() || candidate.starts_with("acp-") {
                    return Ok(AcpDispatchSource {
                        kind: default_kind.to_string(),
                        session_id: Some(candidate.to_string()),
                        label: None,
                    });
                }
                Ok(AcpDispatchSource {
                    kind: default_kind.to_string(),
                    session_id: None,
                    label: Some(trimmed.to_string()),
                })
            }
            Some(Value::Object(map)) => {
                let kind = map
                    .get("kind")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(default_kind)
                    .to_string();
                let session_id = map
                    .get("sessionId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                let explicit_label = map
                    .get("label")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                let label = match (explicit_label, session_id.as_deref()) {
                    (Some(lbl), _) => Some(lbl),
                    (None, Some(sid)) => store.get_acp_session(sid)?.map(|rec| rec.title),
                    (None, None) => None,
                };
                Ok(AcpDispatchSource {
                    kind,
                    session_id,
                    label,
                })
            }
            _ => Ok(AcpDispatchSource {
                kind: default_kind.to_string(),
                session_id: None,
                label: None,
            }),
        }
    }

    async fn tool_acp_send(&self, args: Value) -> Result<Value, McpError> {
        let session_id = args
            .get("sessionId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| McpError::InvalidParams("missing 'sessionId'".into()))?;
        let prompt = args
            .get("prompt")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| McpError::InvalidParams("missing 'prompt'".into()))?;
        let source = self.resolve_dispatch_source(args.get("source"), "acp.send")?;

        let out = self
            .acp_pool
            .send_prompt(session_id, prompt, Some(source))
            .await?;
        Ok(json!({
            "ok": out.ok,
            "sessionId": out.session_id,
            "queued": out.queued,
            "status": out.status,
            "promptId": out.prompt_id,
        }))
    }

    async fn tool_acp_cancel(&self, args: Value) -> Result<Value, McpError> {
        let session_id = args
            .get("sessionId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| McpError::InvalidParams("missing 'sessionId'".into()))?;
        let out = self
            .acp_pool
            .cancel_session_with_outcome(session_id)
            .await?;
        Ok(serde_json::to_value(out)?)
    }

    fn resolve_target_canvas(
        &self,
        requested_canvas_id: Option<&str>,
    ) -> Result<CanvasInfo, McpError> {
        let store = self.bus.store();
        if let Some(raw_id) = requested_canvas_id.map(str::trim).filter(|s| !s.is_empty()) {
            return store
                .get_canvas(raw_id)?
                .ok_or_else(|| McpError::InvalidParams(format!("unknown canvasId '{raw_id}'")));
        }
        let settings = store.load_desktop_settings()?;
        let preferred_id = settings.active_canvas_id.trim();
        if !preferred_id.is_empty() {
            if let Some(canvas) = store.get_canvas(preferred_id)? {
                return Ok(canvas);
            }
        }
        if let Some(default_canvas) = store.get_canvas(DEFAULT_CANVAS_ID)? {
            return Ok(default_canvas);
        }
        Ok(CanvasInfo {
            id: DEFAULT_CANVAS_ID.into(),
            name: "默认画布".into(),
            sort_order: 0,
        })
    }

    async fn tool_canvas_context(&self, args: Value) -> Result<Value, McpError> {
        let requested_canvas_id = args.get("canvasId").and_then(Value::as_str);
        let requested_widget_id = args
            .get("widgetId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());

        if let Some(widget_id) = requested_widget_id {
            let include_recent_events = args
                .get("includeRecentEvents")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let event_limit = args
                .get("eventLimit")
                .and_then(Value::as_u64)
                .map(|v| v as usize)
                .unwrap_or(DEFAULT_CONTEXT_EVENT_LIMIT)
                .clamp(1, MAX_CONTEXT_EVENT_LIMIT);
            return self
                .build_widget_context_detail(
                    requested_canvas_id,
                    widget_id,
                    include_recent_events,
                    event_limit,
                )
                .await;
        }

        self.build_canvas_context_summary(requested_canvas_id).await
    }

    fn prepare_sanitized_widget_snapshot(
        &self,
        pkg: &WidgetPackage,
        pkg_updated_at: i64,
    ) -> Result<PreparedWidgetSnapshot, McpError> {
        let store = self.bus.store();
        let state_record = store.get_widget_state(&pkg.manifest.id)?;
        let config_record = store.get_widget_config(&pkg.manifest.id)?;

        let secret_plaintexts = self
            .bus
            .collect_widget_secret_plaintexts(pkg, config_record.as_ref().map(|r| &r.config));
        let effective_config = self.bus.load_effective_config_map(pkg)?;
        let safe_config = sanitize_non_secret_config(
            &pkg.manifest.config_schema,
            &effective_config,
            &secret_plaintexts,
        );
        let raw_state = state_record
            .as_ref()
            .map(|r| r.state.clone())
            .unwrap_or_else(|| json!({}));
        let sanitized_state =
            sanitize_context_value(&pkg.manifest.config_schema, &raw_state, &secret_plaintexts);
        let updated_at = pkg_updated_at
            .max(state_record.as_ref().map_or(0, |r| r.updated_at))
            .max(config_record.as_ref().map_or(0, |r| r.updated_at));

        Ok(PreparedWidgetSnapshot {
            config_schema: pkg.manifest.config_schema.clone(),
            secret_plaintexts,
            safe_config,
            sanitized_state,
            updated_at,
        })
    }

    async fn resolve_widget_context_output(
        &self,
        pkg: &WidgetPackage,
        prepared: &PreparedWidgetSnapshot,
    ) -> (Value, bool) {
        let Some(logic_js) = pkg
            .logic_js
            .as_deref()
            .map(str::trim)
            .filter(|src| !src.is_empty() && src.contains("toContext"))
        else {
            return (prepared.sanitized_state.clone(), false);
        };

        let result = self
            .context_evaluator
            .evaluate_context(
                &self.bus,
                &pkg.manifest.id,
                logic_js,
                prepared.sanitized_state.clone(),
                prepared.safe_config.clone(),
                CONTEXT_EVAL_TIMEOUT,
            )
            .await;

        if result.ok && result.has_to_context {
            let raw_context = result.context.unwrap_or(Value::Null);
            let sanitized = sanitize_context_value(
                &prepared.config_schema,
                &raw_context,
                &prepared.secret_plaintexts,
            );
            (sanitized, true)
        } else {
            (prepared.sanitized_state.clone(), false)
        }
    }

    async fn build_canvas_context_summary(
        &self,
        requested_canvas_id: Option<&str>,
    ) -> Result<Value, McpError> {
        let canvas = self.resolve_target_canvas(requested_canvas_id)?;
        let store = self.bus.store();
        let layouts = store.list_layouts_for_canvas(&canvas.id)?;

        let mut seen_widget_ids = HashSet::new();
        let mut entries: Vec<(WidgetPackage, PreparedWidgetSnapshot)> = Vec::new();
        for item in layouts {
            if !item.visible || !seen_widget_ids.insert(item.widget_id.clone()) {
                continue;
            }
            let Some((pkg, pkg_updated_at)) = store.get_widget_with_updated_at(&item.widget_id)?
            else {
                continue;
            };
            if !self.bus.is_widget_ai_readable(&pkg)? {
                continue;
            }
            let prepared = self.prepare_sanitized_widget_snapshot(&pkg, pkg_updated_at)?;
            entries.push((pkg, prepared));
        }

        let mut resolved: Vec<Option<(Value, bool)>> = vec![None; entries.len()];
        let mut join_set = JoinSet::new();
        for (idx, (pkg, prepared)) in entries.iter().enumerate() {
            let Some(logic_js) = pkg
                .logic_js
                .as_ref()
                .filter(|src| !src.trim().is_empty() && src.contains("toContext"))
                .cloned()
            else {
                resolved[idx] = Some((prepared.sanitized_state.clone(), false));
                continue;
            };
            let evaluator = Arc::clone(&self.context_evaluator);
            let bus = self.bus.clone();
            let widget_id = pkg.manifest.id.clone();
            let state = prepared.sanitized_state.clone();
            let config = prepared.safe_config.clone();
            let config_schema = prepared.config_schema.clone();
            let secret_plaintexts = prepared.secret_plaintexts.clone();
            let fallback_state = prepared.sanitized_state.clone();
            join_set.spawn(async move {
                let res = evaluator
                    .evaluate_context(
                        &bus,
                        &widget_id,
                        &logic_js,
                        state,
                        config,
                        CONTEXT_EVAL_TIMEOUT,
                    )
                    .await;
                let pair = if res.ok && res.has_to_context {
                    let sanitized = sanitize_context_value(
                        &config_schema,
                        &res.context.unwrap_or(Value::Null),
                        &secret_plaintexts,
                    );
                    (sanitized, true)
                } else {
                    (fallback_state, false)
                };
                (idx, pair)
            });
        }

        while let Some(joined) = join_set.join_next().await {
            if let Ok((idx, pair)) = joined {
                resolved[idx] = Some(pair);
            }
        }

        let mut widgets = Vec::with_capacity(entries.len());
        for (idx, (pkg, prepared)) in entries.into_iter().enumerate() {
            let (context_val, has_custom_context) = resolved[idx]
                .take()
                .unwrap_or((prepared.sanitized_state, false));
            widgets.push(json!({
                "id": pkg.manifest.id,
                "widgetId": pkg.manifest.id,
                "title": pkg.manifest.name,
                "name": pkg.manifest.name,
                "renderer": pkg.manifest.renderer,
                "hasCustomContext": has_custom_context,
                "context": context_val,
                "updatedAt": prepared.updated_at,
            }));
        }

        Ok(json!({
            "mode": "summary",
            "canvasId": canvas.id,
            "canvasName": canvas.name,
            "count": widgets.len(),
            "widgets": widgets,
        }))
    }

    async fn build_widget_context_detail(
        &self,
        requested_canvas_id: Option<&str>,
        widget_id: &str,
        include_recent_events: bool,
        event_limit: usize,
    ) -> Result<Value, McpError> {
        let explicit_canvas = requested_canvas_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|cid| self.resolve_target_canvas(Some(cid)))
            .transpose()?;

        let (pkg, pkg_updated_at) = self
            .bus
            .store()
            .get_widget_with_updated_at(widget_id)?
            .ok_or_else(|| McpError::InvalidParams(format!("unknown widgetId '{widget_id}'")))?;

        if !self.bus.is_widget_ai_readable(&pkg)? {
            return Err(McpError::InvalidParams(format!(
                "widget '{widget_id}' has external AI reading disabled"
            )));
        }

        let canvas = match explicit_canvas {
            Some(c) => c,
            None => self.resolve_canvas_for_widget(widget_id)?,
        };

        let prepared = self.prepare_sanitized_widget_snapshot(&pkg, pkg_updated_at)?;
        let (context_val, has_custom_context) =
            self.resolve_widget_context_output(&pkg, &prepared).await;

        let mut out = serde_json::Map::new();
        out.insert("mode".into(), json!("detail"));
        out.insert("canvasId".into(), json!(canvas.id));
        out.insert("canvasName".into(), json!(canvas.name));
        out.insert("id".into(), json!(pkg.manifest.id));
        out.insert("widgetId".into(), json!(pkg.manifest.id));
        out.insert("title".into(), json!(pkg.manifest.name));
        out.insert("name".into(), json!(pkg.manifest.name));
        out.insert("renderer".into(), json!(pkg.manifest.renderer));
        out.insert("hasCustomContext".into(), json!(has_custom_context));
        out.insert("context".into(), context_val);
        out.insert("state".into(), prepared.sanitized_state);
        out.insert("config".into(), prepared.safe_config);
        out.insert("topics".into(), json!(pkg.manifest.topics));
        out.insert("updatedAt".into(), json!(prepared.updated_at));
        if include_recent_events {
            let recent_events = collect_recent_matching_events(
                &self.bus,
                &pkg.manifest.topics,
                event_limit,
                &prepared.config_schema,
                &prepared.secret_plaintexts,
            );
            out.insert("recentEvents".into(), Value::Array(recent_events));
        }

        Ok(Value::Object(out))
    }

    fn resolve_canvas_for_widget(&self, widget_id: &str) -> Result<CanvasInfo, McpError> {
        let active = self.resolve_target_canvas(None)?;
        let store = self.bus.store();
        let active_layouts = store.list_layouts_for_canvas(&active.id)?;
        if active_layouts
            .iter()
            .any(|item| item.widget_id == widget_id && item.visible)
        {
            return Ok(active);
        }
        let all_layouts = store.list_layouts()?;
        if let Some(found) = all_layouts
            .into_iter()
            .find(|item| item.widget_id == widget_id && item.visible)
        {
            if let Some(canvas) = store.get_canvas(&found.canvas_id)? {
                return Ok(canvas);
            }
        }
        Ok(active)
    }

    async fn tool_acp_list(&self, args: Value) -> Result<Value, McpError> {
        let store = self.bus.store();
        let requested_canvas_id = args
            .get("canvasId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if let Some(cid) = requested_canvas_id {
            if store.get_canvas(cid)?.is_none() {
                return Err(McpError::InvalidParams(format!("unknown canvasId '{cid}'")));
            }
        }
        let include_archived = args
            .get("includeArchived")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let exclude_session_id = args
            .get("excludeSessionId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let active_canvas = self.resolve_target_canvas(None)?;
        let canvas_names: HashMap<String, String> = store
            .list_canvases()?
            .into_iter()
            .map(|c| (c.id, c.name))
            .collect();

        let mut merged: HashMap<String, MergedAcpSession> = HashMap::new();
        for rec in store.list_acp_sessions(None)? {
            merged.insert(
                rec.session_id.clone(),
                MergedAcpSession {
                    session_id: rec.session_id,
                    canvas_id: rec.canvas_id,
                    title: rec.title,
                    engine: rec.engine,
                    model: rec.model,
                    cwd: rec.cwd,
                    remote_session_id: rec.remote_session_id,
                    status: rec.status,
                    last_error: rec.last_error,
                    archived: rec.archived,
                    connected: false,
                    is_drawer: false,
                    created_at: rec.created_at,
                    updated_at: rec.updated_at,
                },
            );
        }

        for live in self.bus.acp_state().list_live_sessions() {
            match merged.get_mut(&live.session_id) {
                Some(entry) => {
                    entry.canvas_id = live.canvas_id;
                    entry.title = live.title;
                    entry.engine = live.engine;
                    if live.model.is_some() {
                        entry.model = live.model;
                    }
                    entry.cwd = live.cwd;
                    if live.remote_session_id.is_some() {
                        entry.remote_session_id = live.remote_session_id;
                    }
                    entry.status = live.status;
                    entry.last_error = live.last_error;
                    entry.archived = live.archived;
                    entry.connected = live.connected;
                    entry.is_drawer = live.is_drawer;
                    entry.updated_at = entry.updated_at.max(live.updated_at);
                }
                None => {
                    merged.insert(
                        live.session_id.clone(),
                        MergedAcpSession {
                            session_id: live.session_id,
                            canvas_id: live.canvas_id,
                            title: live.title,
                            engine: live.engine,
                            model: live.model,
                            cwd: live.cwd,
                            remote_session_id: live.remote_session_id,
                            status: live.status,
                            last_error: live.last_error,
                            archived: live.archived,
                            connected: live.connected,
                            is_drawer: live.is_drawer,
                            created_at: live.created_at,
                            updated_at: live.updated_at,
                        },
                    );
                }
            }
        }

        let secret_plaintexts = self.bus.collect_all_secret_plaintexts();
        let acp_state = self.bus.acp_state();
        let mut summaries: Vec<AcpMcpSessionSummary> = Vec::new();

        for item in merged.into_values() {
            if let Some(ex) = exclude_session_id {
                if item.session_id == ex {
                    continue;
                }
            }
            if !include_archived && item.archived {
                continue;
            }
            if let Some(target_cid) = requested_canvas_id {
                if item.canvas_id != target_cid {
                    continue;
                }
            }

            let timeline = acp_state.get_timeline(&item.session_id).unwrap_or_default();
            if item.is_drawer && !item.connected && timeline.is_empty() {
                continue;
            }

            let canvas_name = canvas_names
                .get(&item.canvas_id)
                .cloned()
                .unwrap_or_else(|| {
                    if item.canvas_id == active_canvas.id {
                        active_canvas.name.clone()
                    } else {
                        item.canvas_id.clone()
                    }
                });
            let is_current_canvas = item.canvas_id == active_canvas.id;

            let last_user_prompt = timeline
                .iter()
                .rev()
                .find(|e| e.kind == AcpTimelineMessageKind::User)
                .and_then(|e| e.text.as_deref())
                .map(strip_injected_acp_prompt_context)
                .map(|t| redact_sensitive_string(&t, &secret_plaintexts))
                .and_then(|t| summarize_acp_preview(&t, 160));

            let last_assistant_summary = timeline
                .iter()
                .rev()
                .find(|e| {
                    matches!(
                        e.kind,
                        AcpTimelineMessageKind::Assistant | AcpTimelineMessageKind::Error
                    )
                })
                .and_then(|e| match e.kind {
                    AcpTimelineMessageKind::Assistant => e.text.as_deref(),
                    AcpTimelineMessageKind::Error => e
                        .error_summary
                        .as_deref()
                        .or(e.detail.as_deref())
                        .or(e.text.as_deref()),
                    _ => None,
                })
                .map(|t| redact_sensitive_string(t, &secret_plaintexts))
                .and_then(|t| summarize_acp_preview(&t, 200));

            let updated_at = item
                .updated_at
                .max(timeline.last().map_or(0, |entry| entry.ts));

            summaries.push(AcpMcpSessionSummary {
                session_id: item.session_id,
                canvas_id: item.canvas_id,
                canvas_name,
                is_current_canvas,
                title: redact_sensitive_string(&item.title, &secret_plaintexts),
                engine: item.engine,
                model: item.model,
                cwd: redact_sensitive_string(&item.cwd, &secret_plaintexts),
                remote_session_id: item.remote_session_id,
                status: item.status,
                archived: item.archived,
                last_user_prompt,
                last_assistant_summary,
                message_count: timeline.len(),
                updated_at,
            });
        }

        summaries.sort_by(|a, b| {
            b.is_current_canvas
                .cmp(&a.is_current_canvas)
                .then_with(|| b.updated_at.cmp(&a.updated_at))
                .then_with(|| a.session_id.cmp(&b.session_id))
        });

        let result = AcpListResult {
            active_canvas_id: active_canvas.id,
            active_canvas_name: active_canvas.name,
            count: summaries.len(),
            sessions: summaries,
        };
        Ok(serde_json::to_value(result)?)
    }

    async fn tool_acp_read(&self, args: Value) -> Result<Value, McpError> {
        let session_id = args
            .get("sessionId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| McpError::InvalidParams("sessionId is required".into()))?;
        let limit = args
            .get("limit")
            .and_then(Value::as_u64)
            .unwrap_or(30)
            .clamp(1, 200) as usize;
        let include_tool_calls = args
            .get("includeToolCalls")
            .and_then(Value::as_bool)
            .unwrap_or(false);

        let store = self.bus.store();
        let stored_opt = store.get_acp_session(session_id)?;
        let live_opt = self.bus.acp_state().get_live_session(session_id);
        let merged = merge_single_acp_session(stored_opt, live_opt)
            .ok_or_else(|| McpError::InvalidParams(format!("unknown sessionId '{session_id}'")))?;

        let active_canvas = self.resolve_target_canvas(None)?;
        let canvas_name = store
            .get_canvas(&merged.canvas_id)?
            .map(|c| c.name)
            .unwrap_or_else(|| {
                if merged.canvas_id == active_canvas.id {
                    active_canvas.name.clone()
                } else {
                    merged.canvas_id.clone()
                }
            });
        let is_current_canvas = merged.canvas_id == active_canvas.id;

        let secret_plaintexts = self.bus.collect_all_secret_plaintexts();
        let empty_schema = json!({});
        let entries = self.bus.acp_state().get_timeline(session_id)?;
        let total_messages = entries.len();
        let truncated = total_messages > limit;
        let start_idx = total_messages.saturating_sub(limit);
        let tail = &entries[start_idx..];

        let pending_permissions: Vec<AcpPendingPermissionInfo> = entries
            .iter()
            .filter(|entry| {
                entry.kind == AcpTimelineMessageKind::Permission
                    && entry.decision.is_none()
                    && entry.status.as_deref() != Some("resolved")
            })
            .map(|entry| AcpPendingPermissionInfo {
                request_id: entry.request_id.clone().unwrap_or_else(|| entry.id.clone()),
                tool_call_id: entry.tool_call_id.clone(),
                title: redact_sensitive_string(
                    entry.title.as_deref().unwrap_or("Permission request"),
                    &secret_plaintexts,
                ),
                tool_kind: entry.tool_kind.clone(),
                raw_input: entry
                    .raw_input
                    .as_ref()
                    .map(|val| sanitize_context_value(&empty_schema, val, &secret_plaintexts)),
                options: entry
                    .options
                    .iter()
                    .map(|opt| AcpPermissionOption {
                        option_id: opt.option_id.clone(),
                        name: redact_sensitive_string(&opt.name, &secret_plaintexts),
                        kind: opt.kind.clone(),
                    })
                    .collect(),
                ts: entry.ts,
            })
            .collect();

        let messages: Vec<AcpReadTimelineMessage> = tail
            .iter()
            .map(|entry| {
                format_acp_read_message(
                    entry,
                    include_tool_calls,
                    &empty_schema,
                    &secret_plaintexts,
                )
            })
            .collect();

        let updated_at = merged
            .updated_at
            .max(entries.last().map_or(0, |entry| entry.ts));
        let last_error = merged
            .last_error
            .as_deref()
            .map(|err| redact_sensitive_string(err, &secret_plaintexts));

        let result = AcpReadResult {
            session_id: merged.session_id,
            canvas_id: merged.canvas_id,
            canvas_name,
            is_current_canvas,
            title: redact_sensitive_string(&merged.title, &secret_plaintexts),
            engine: merged.engine,
            model: merged.model,
            cwd: redact_sensitive_string(&merged.cwd, &secret_plaintexts),
            remote_session_id: merged.remote_session_id,
            status: merged.status,
            last_error,
            archived: merged.archived,
            include_tool_calls,
            total_messages,
            truncated,
            pending_permissions,
            messages,
            created_at: merged.created_at,
            updated_at,
        };
        Ok(serde_json::to_value(result)?)
    }
}

struct MergedAcpSession {
    session_id: String,
    canvas_id: String,
    title: String,
    engine: String,
    model: Option<String>,
    cwd: String,
    remote_session_id: Option<String>,
    status: AcpSessionStatus,
    last_error: Option<String>,
    archived: bool,
    connected: bool,
    is_drawer: bool,
    created_at: i64,
    updated_at: i64,
}

fn merge_single_acp_session(
    stored: Option<widget_pkg::AcpSessionCardRecord>,
    live: Option<core_bus::AcpLiveSessionMeta>,
) -> Option<MergedAcpSession> {
    match (stored, live) {
        (Some(rec), Some(live)) => Some(MergedAcpSession {
            session_id: rec.session_id,
            canvas_id: live.canvas_id,
            title: live.title,
            engine: live.engine,
            model: live.model.or(rec.model),
            cwd: live.cwd,
            remote_session_id: live.remote_session_id.or(rec.remote_session_id),
            status: live.status,
            last_error: live.last_error.or(rec.last_error),
            archived: live.archived,
            connected: live.connected,
            is_drawer: live.is_drawer,
            created_at: rec.created_at,
            updated_at: rec.updated_at.max(live.updated_at),
        }),
        (Some(rec), None) => Some(MergedAcpSession {
            session_id: rec.session_id,
            canvas_id: rec.canvas_id,
            title: rec.title,
            engine: rec.engine,
            model: rec.model,
            cwd: rec.cwd,
            remote_session_id: rec.remote_session_id,
            status: rec.status,
            last_error: rec.last_error,
            archived: rec.archived,
            connected: false,
            is_drawer: false,
            created_at: rec.created_at,
            updated_at: rec.updated_at,
        }),
        (None, Some(live)) => Some(MergedAcpSession {
            session_id: live.session_id,
            canvas_id: live.canvas_id,
            title: live.title,
            engine: live.engine,
            model: live.model,
            cwd: live.cwd,
            remote_session_id: live.remote_session_id,
            status: live.status,
            last_error: live.last_error,
            archived: live.archived,
            connected: live.connected,
            is_drawer: live.is_drawer,
            created_at: live.created_at,
            updated_at: live.updated_at,
        }),
        (None, None) => None,
    }
}

fn format_tool_single_line_summary(
    title: &str,
    status: &str,
    tool_kind: Option<&str>,
    detail: Option<&str>,
    secret_plaintexts: &[String],
) -> String {
    let prefix = tool_kind
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("tool");
    let clean_title = redact_sensitive_string(title.trim(), secret_plaintexts);
    let clean_status = if status.trim().is_empty() {
        "running"
    } else {
        status.trim()
    };
    let mut base = format!("[{prefix}] {clean_title} ({clean_status})");
    if let Some(d) = detail.map(|s| redact_sensitive_string(s, secret_plaintexts)) {
        if let Some(one_line) = summarize_acp_preview(&d, 100) {
            base.push_str(" — ");
            base.push_str(&one_line);
        }
    }
    base
}

fn format_acp_read_message(
    entry: &AcpTimelineEntry,
    include_tool_calls: bool,
    empty_schema: &Value,
    secret_plaintexts: &[String],
) -> AcpReadTimelineMessage {
    let role = match entry.kind {
        AcpTimelineMessageKind::User => "user",
        AcpTimelineMessageKind::Assistant => "assistant",
        AcpTimelineMessageKind::Thought => "thought",
        AcpTimelineMessageKind::Tool => "tool",
        AcpTimelineMessageKind::Permission => "permission",
        AcpTimelineMessageKind::Error => "error",
    }
    .to_string();

    match entry.kind {
        AcpTimelineMessageKind::User => AcpReadTimelineMessage {
            id: entry.id.clone(),
            seq: entry.seq,
            kind: entry.kind,
            role,
            text: entry
                .text
                .as_deref()
                .map(strip_injected_acp_prompt_context)
                .map(|t| redact_sensitive_string(&t, secret_plaintexts)),
            tool_call_id: None,
            tool_kind: None,
            title: None,
            status: None,
            summary: None,
            input: None,
            output: None,
            detail: None,
            locations: Vec::new(),
            request_id: None,
            decision: None,
            options: Vec::new(),
            source: entry.source.clone(),
            ts: entry.ts,
        },
        AcpTimelineMessageKind::Assistant | AcpTimelineMessageKind::Thought => {
            AcpReadTimelineMessage {
                id: entry.id.clone(),
                seq: entry.seq,
                kind: entry.kind,
                role,
                text: entry
                    .text
                    .as_deref()
                    .map(|t| redact_sensitive_string(t, secret_plaintexts)),
                tool_call_id: None,
                tool_kind: None,
                title: None,
                status: None,
                summary: None,
                input: None,
                output: None,
                detail: None,
                locations: Vec::new(),
                request_id: None,
                decision: None,
                options: Vec::new(),
                source: None,
                ts: entry.ts,
            }
        }
        AcpTimelineMessageKind::Tool => {
            let title_raw = entry.title.as_deref().unwrap_or("tool");
            let status_raw = entry.status.as_deref().unwrap_or("running");
            let summary = Some(format_tool_single_line_summary(
                title_raw,
                status_raw,
                entry.tool_kind.as_deref(),
                entry.detail.as_deref(),
                secret_plaintexts,
            ));
            AcpReadTimelineMessage {
                id: entry.id.clone(),
                seq: entry.seq,
                kind: entry.kind,
                role,
                text: None,
                tool_call_id: entry.tool_call_id.clone(),
                tool_kind: entry.tool_kind.clone(),
                title: Some(redact_sensitive_string(title_raw, secret_plaintexts)),
                status: Some(status_raw.to_string()),
                summary,
                input: if include_tool_calls {
                    entry
                        .raw_input
                        .as_ref()
                        .map(|val| sanitize_context_value(empty_schema, val, secret_plaintexts))
                } else {
                    None
                },
                output: if include_tool_calls {
                    entry
                        .raw_output
                        .as_ref()
                        .map(|val| sanitize_context_value(empty_schema, val, secret_plaintexts))
                } else {
                    None
                },
                detail: if include_tool_calls {
                    entry
                        .detail
                        .as_deref()
                        .map(|d| redact_sensitive_string(d, secret_plaintexts))
                } else {
                    None
                },
                locations: if include_tool_calls {
                    entry
                        .locations
                        .iter()
                        .map(|l| redact_sensitive_string(l, secret_plaintexts))
                        .collect()
                } else {
                    Vec::new()
                },
                request_id: None,
                decision: None,
                options: Vec::new(),
                source: None,
                ts: entry.ts,
            }
        }
        AcpTimelineMessageKind::Permission => {
            let clean_title = redact_sensitive_string(
                entry.title.as_deref().unwrap_or("Permission request"),
                secret_plaintexts,
            );
            let status_str = entry
                .status
                .clone()
                .unwrap_or_else(|| "pending".to_string());
            let summary = Some(match entry.decision {
                Some(decision) => {
                    let dec_str = serde_json::to_value(decision)
                        .ok()
                        .and_then(|v| v.as_str().map(ToString::to_string))
                        .unwrap_or_else(|| "resolved".into());
                    format!("[permission] {clean_title} ({dec_str})")
                }
                None => format!("[permission] {clean_title} (pending)"),
            });
            AcpReadTimelineMessage {
                id: entry.id.clone(),
                seq: entry.seq,
                kind: entry.kind,
                role,
                text: None,
                tool_call_id: entry.tool_call_id.clone(),
                tool_kind: entry.tool_kind.clone(),
                title: Some(clean_title),
                status: Some(status_str),
                summary,
                input: if include_tool_calls {
                    entry
                        .raw_input
                        .as_ref()
                        .map(|val| sanitize_context_value(empty_schema, val, secret_plaintexts))
                } else {
                    None
                },
                output: None,
                detail: None,
                locations: Vec::new(),
                request_id: entry.request_id.clone(),
                decision: entry.decision,
                options: if entry.decision.is_none() || include_tool_calls {
                    entry
                        .options
                        .iter()
                        .map(|opt| AcpPermissionOption {
                            option_id: opt.option_id.clone(),
                            name: redact_sensitive_string(&opt.name, secret_plaintexts),
                            kind: opt.kind.clone(),
                        })
                        .collect()
                } else {
                    Vec::new()
                },
                source: None,
                ts: entry.ts,
            }
        }
        AcpTimelineMessageKind::Error => {
            let summary = entry
                .error_summary
                .as_deref()
                .or(entry.text.as_deref())
                .map(|s| redact_sensitive_string(s, secret_plaintexts))
                .and_then(|s| summarize_acp_preview(&s, 200));
            AcpReadTimelineMessage {
                id: entry.id.clone(),
                seq: entry.seq,
                kind: entry.kind,
                role,
                text: entry
                    .text
                    .as_deref()
                    .map(|t| redact_sensitive_string(t, secret_plaintexts)),
                tool_call_id: None,
                tool_kind: None,
                title: None,
                status: entry.status.clone(),
                summary,
                input: None,
                output: None,
                detail: if include_tool_calls {
                    entry
                        .detail
                        .as_deref()
                        .map(|d| redact_sensitive_string(d, secret_plaintexts))
                } else {
                    None
                },
                locations: Vec::new(),
                request_id: None,
                decision: None,
                options: Vec::new(),
                source: None,
                ts: entry.ts,
            }
        }
    }
}

struct PreparedWidgetSnapshot {
    config_schema: Value,
    secret_plaintexts: Vec<String>,
    safe_config: Value,
    sanitized_state: Value,
    updated_at: i64,
}

fn collect_recent_matching_events(
    bus: &EventBus,
    topics: &[String],
    limit: usize,
    config_schema: &Value,
    secret_plaintexts: &[String],
) -> Vec<Value> {
    if topics.is_empty() || limit == 0 {
        return Vec::new();
    }
    let active_topics = bus.list_topics();
    let mut seen_topics = HashSet::new();
    let mut candidates: Vec<BusEvent> = Vec::new();
    for summary in active_topics {
        if !seen_topics.insert(summary.topic.clone()) {
            continue;
        }
        if topics
            .iter()
            .any(|pat| pat == &summary.topic || topic_matches(pat, &summary.topic))
        {
            candidates.extend(bus.inspect_topic(&summary.topic, limit));
        }
    }
    candidates.sort_by(|a, b| b.ts.cmp(&a.ts).then_with(|| a.topic.cmp(&b.topic)));
    candidates.truncate(limit);
    candidates
        .into_iter()
        .map(|evt| {
            json!({
                "topic": redact_sensitive_string(&evt.topic, secret_plaintexts),
                "payload": sanitize_context_value(config_schema, &evt.payload, secret_plaintexts),
                "source": redact_sensitive_string(&evt.source, secret_plaintexts),
                "ts": evt.ts,
            })
        })
        .collect()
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

    // Per MCP Streamable HTTP spec, JSON-RPC notifications (no id, e.g. notifications/initialized)
    // MUST return 202 Accepted with an empty body.
    if req.id.is_none() || req.method.starts_with("notifications/") {
        tracing::debug!(method = %req.method, "received MCP notification");
        return StatusCode::ACCEPTED.into_response();
    }

    tracing::info!(method = %req.method, "handling MCP JSON-RPC request");
    Json(server.handle_rpc(req).await).into_response()
}

pub fn build_mcp_router(server: McpServer) -> Router {
    Router::new()
        .route("/mcp", post(handle_mcp_http))
        .with_state(server)
}
