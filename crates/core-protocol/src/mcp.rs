use crate::layout::{compute_auto_layout, AutoLayoutStrategy};
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use core_bus::EventBus;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use thiserror::Error;
use widget_pkg::{CanvasLayoutItem, WidgetPackage};

#[derive(Debug, Error)]
pub enum McpError {
    #[error("invalid params: {0}")]
    InvalidParams(String),
    #[error("confirmation required for high-risk tool: {0}")]
    ConfirmationRequired(String),
    #[error("bus error: {0}")]
    Bus(#[from] core_bus::BusError),
    #[error("widget error: {0}")]
    Widget(#[from] widget_pkg::WidgetPkgError),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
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
}

#[derive(Clone)]
pub struct McpServer {
    bus: EventBus,
    export_dir: PathBuf,
    bearer_token: String,
}

impl McpServer {
    pub fn new(bus: EventBus, export_dir: PathBuf, bearer_token: String) -> Self {
        Self {
            bus,
            export_dir,
            bearer_token,
        }
    }

    pub fn tool_definitions() -> Value {
        json!([
            { "name": "topic.list", "description": "List active topics and recent timestamps", "inputSchema": { "type": "object", "properties": {} } },
            { "name": "topic.inspect", "description": "Inspect recent sanitized event samples for a topic", "inputSchema": { "type": "object", "required": ["topic"], "properties": { "topic": { "type": "string" }, "limit": { "type": "integer", "default": 5 } } } },
            { "name": "widget.list", "description": "List all installed widget packages and canvas layouts (optionally scoped to canvasId)", "inputSchema": { "type": "object", "properties": { "canvasId": { "type": "string" } } } },
            { "name": "widget.read", "description": "Read a widget package and its current state", "inputSchema": { "type": "object", "required": ["id"], "properties": { "id": { "type": "string" } } } },
            { "name": "widget.write", "description": "Create or update a Widget Package after strict validation", "inputSchema": { "type": "object", "required": ["package"], "properties": { "package": { "type": "object" } } } },
            { "name": "widget.verify", "description": "Validate a Widget Package schema, permissions, and sandbox static rules", "inputSchema": { "type": "object", "required": ["package"], "properties": { "package": { "type": "object" } } } },
            { "name": "widget.export", "description": "Export a widget to a shareable .pulsewidget ZIP file", "inputSchema": { "type": "object", "required": ["id"], "properties": { "id": { "type": "string" } } } },
            { "name": "widget.delete", "description": "Delete a widget (requires confirmed=true)", "inputSchema": { "type": "object", "required": ["id", "confirmed"], "properties": { "id": { "type": "string" }, "confirmed": { "type": "boolean" } } } },
            { "name": "canvas.list", "description": "List all user canvases", "inputSchema": { "type": "object", "properties": {} } },
            { "name": "canvas.create", "description": "Create a new customizable canvas", "inputSchema": { "type": "object", "required": ["name"], "properties": { "id": { "type": "string" }, "name": { "type": "string" } } } },
            { "name": "canvas.layout", "description": "Update canvas widget coordinates, sizes, and visibility (defaults to 'default' canvas unless canvasId is specified)", "inputSchema": { "type": "object", "required": ["items"], "properties": { "canvasId": { "type": "string" }, "items": { "type": "array" } } } },
            { "name": "canvas.auto_layout", "description": "One-click auto layout for all canvas widgets (grid, masonry, or focus)", "inputSchema": { "type": "object", "properties": { "canvasId": { "type": "string" }, "strategy": { "type": "string", "enum": ["grid", "masonry", "focus"], "default": "grid" }, "columns": { "type": "integer" }, "gap": { "type": "number" } } } }
        ])
    }

    pub fn handle_rpc(&self, req: JsonRpcRequest) -> JsonRpcResponse {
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

                match self.dispatch_tool(name, args) {
                    Ok(payload) => JsonRpcResponse {
                        jsonrpc: "2.0",
                        id,
                        result: Some(json!({
                            "content": [{ "type": "text", "text": serde_json::to_string(&payload).unwrap_or_default() }],
                            "structuredContent": payload
                        })),
                        error: None,
                    },
                    Err(err) => JsonRpcResponse {
                        jsonrpc: "2.0",
                        id,
                        result: None,
                        error: Some(JsonRpcError {
                            code: -32000,
                            message: err.to_string(),
                        }),
                    },
                }
            }
            other => JsonRpcResponse {
                jsonrpc: "2.0",
                id,
                result: None,
                error: Some(JsonRpcError {
                    code: -32601,
                    message: format!("unknown method '{other}'"),
                }),
            },
        }
    }

    fn dispatch_tool(&self, name: &str, args: Value) -> Result<Value, McpError> {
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
                Ok(json!({ "widgets": widgets, "layouts": layouts }))
            }
            "widget.read" => {
                let id = args
                    .get("id")
                    .and_then(Value::as_str)
                    .ok_or_else(|| McpError::InvalidParams("missing 'id'".into()))?;
                let widget = self.bus.store().get_widget(id)?;
                let state = self.bus.store().get_widget_state(id)?;
                Ok(json!({ "widget": widget, "state": state }))
            }
            "widget.verify" => {
                let pkg: WidgetPackage = serde_json::from_value(
                    args.get("package")
                        .cloned()
                        .ok_or_else(|| McpError::InvalidParams("missing 'package'".into()))?,
                )
                .map_err(|e| McpError::InvalidParams(e.to_string()))?;
                pkg.validate()?;
                Ok(json!({ "valid": true, "id": pkg.manifest.id }))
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
                    items.push(item);
                }
                self.bus.publish(
                    "hub.layout.updated",
                    json!({ "items": items }),
                    "mcp:canvas.layout",
                );
                Ok(json!({ "ok": true, "count": items.len() }))
            }
            "canvas.auto_layout" => {
                let strategy =
                    AutoLayoutStrategy::parse(args.get("strategy").and_then(Value::as_str));
                let columns = args
                    .get("columns")
                    .and_then(Value::as_u64)
                    .map(|v| v as usize);
                let gap = args.get("gap").and_then(Value::as_f64);
                let widgets = self.bus.store().list_widgets()?;
                let items = compute_auto_layout(&widgets, strategy, columns, gap);
                for item in &items {
                    self.bus.store().upsert_layout(item)?;
                }
                self.bus.publish(
                    "hub.layout.updated",
                    json!({ "strategy": strategy.as_str(), "items": items }),
                    "mcp:canvas.auto_layout",
                );
                Ok(json!({
                    "ok": true,
                    "strategy": strategy.as_str(),
                    "count": items.len(),
                    "items": items
                }))
            }
            other => Err(McpError::InvalidParams(format!("unknown tool '{other}'"))),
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

    // Per MCP Streamable HTTP spec, JSON-RPC notifications (no id, e.g. notifications/initialized)
    // MUST return 202 Accepted with an empty body.
    if req.id.is_none() || req.method.starts_with("notifications/") {
        tracing::debug!(method = %req.method, "received MCP notification");
        return StatusCode::ACCEPTED.into_response();
    }

    tracing::info!(method = %req.method, "handling MCP JSON-RPC request");
    Json(server.handle_rpc(req)).into_response()
}

pub fn build_mcp_router(server: McpServer) -> Router {
    Router::new()
        .route("/mcp", post(handle_mcp_http))
        .with_state(server)
}
