use crate::layout::{
    compute_auto_layout, compute_card_chrome, compute_rendered_layout_entry, AutoLayoutStrategy,
    CanvasGeometry, RenderedLayoutEntry,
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
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use thiserror::Error;
use widget_pkg::{
    BusEvent, CanvasLayoutItem, HitlAskRequest, HitlPresentRequest, SandboxVerifyRequest,
    WidgetPackage, WidgetVerifyResult,
};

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
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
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
}

#[derive(Clone)]
pub struct McpServer {
    bus: EventBus,
    export_dir: PathBuf,
    bearer_token: String,
    verifier: Arc<dyn SandboxVerifier>,
}

impl McpServer {
    pub fn new(bus: EventBus, export_dir: PathBuf, bearer_token: String) -> Self {
        let verifier = Arc::new(WsSandboxVerifier {
            bus: bus.clone(),
            timeout: Duration::from_secs(3),
        });
        Self {
            bus,
            export_dir,
            bearer_token,
            verifier,
        }
    }

    pub fn with_verifier(
        bus: EventBus,
        export_dir: PathBuf,
        bearer_token: String,
        verifier: Arc<dyn SandboxVerifier>,
    ) -> Self {
        Self {
            bus,
            export_dir,
            bearer_token,
            verifier,
        }
    }

    pub fn tool_definitions() -> Value {
        Value::Array(vec![
            json!({ "name": "topic.list", "description": "List active topics and recent timestamps", "inputSchema": { "type": "object", "properties": {} } }),
            json!({ "name": "topic.inspect", "description": "Inspect recent sanitized event samples for a topic", "inputSchema": { "type": "object", "required": ["topic"], "properties": { "topic": { "type": "string" }, "limit": { "type": "integer", "default": 5 } } } }),
            json!({
                "name": "widget.list",
                "description": "List all installed widget packages and canvas layouts (optionally scoped to canvasId), along with canvasGeometry constants (safeOriginX=60, safeOriginY=80, recommendedGap=24, gridSnap=20, headerHeight=30, defaultActionBarHeight=40, frameBorderPx=2) and per-card outer renderedBoxes. Note: layout w and h specify the inner .widget-content area, NOT the outer frame; outer rendered height = h + headerHeight (30px) + actionBarHeight (40px when manifest.actions is non-empty, else 0px) + frameBorderPx (2px), and outer width = w + frameBorderPx (2px). When non-overlapping placement is desired, stack below renderedBox.y + renderedBox.height + recommendedGap (starting at safeOriginY: 80 to clear the top floating dock).",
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
                "description": "Update canvas widget coordinates, inner content sizes (w, h), and visibility (defaults to 'default' canvas unless canvasId is specified), returning computed outer renderedBoxes. Important: w and h specify the inner .widget-content area, NOT the outer card frame; outer rendered height equals h + headerHeight (30px) + actionBarHeight (40px when manifest.actions is non-empty, else 0px) + frameBorderPx (2px), and outer width equals w + frameBorderPx (2px). Overlapping placements are permitted; when non-overlapping spacing is desired, use renderedBox.y + renderedBox.height + recommendedGap (24px) and safeOriginY: 80 to clear the top floating dock.",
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
                                    "zIndex": { "type": "integer" }
                                }
                            }
                        }
                    }
                }
            }),
            json!({ "name": "canvas.auto_layout", "description": "One-click auto layout for all canvas widgets (grid, masonry, or focus)", "inputSchema": { "type": "object", "properties": { "canvasId": { "type": "string" }, "strategy": { "type": "string", "enum": ["grid", "masonry", "focus"], "default": "grid" }, "columns": { "type": "integer" }, "gap": { "type": "number" } } } }),
            Self::ui_ask_tool_definition(),
            Self::ui_present_tool_definition(),
        ])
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
                let strategy =
                    AutoLayoutStrategy::parse(args.get("strategy").and_then(Value::as_str));
                let columns = args
                    .get("columns")
                    .and_then(Value::as_u64)
                    .map(|v| v as usize);
                let gap = args.get("gap").and_then(Value::as_f64);
                let widgets = self.bus.store().list_widgets()?;
                let items = compute_auto_layout(&widgets, strategy, columns, gap);
                let widget_map: HashMap<&str, &WidgetPackage> = widgets
                    .iter()
                    .map(|pkg| (pkg.manifest.id.as_str(), pkg))
                    .collect();
                let mut rendered_boxes = Vec::with_capacity(items.len());
                for item in &items {
                    self.bus.store().upsert_layout(item)?;
                    let pkg = widget_map.get(item.widget_id.as_str()).copied();
                    rendered_boxes.push(compute_rendered_layout_entry(item, pkg));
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
    Json(server.handle_rpc(req).await).into_response()
}

pub fn build_mcp_router(server: McpServer) -> Router {
    Router::new()
        .route("/mcp", post(handle_mcp_http))
        .with_state(server)
}
