use super::{opt_trimmed_str, req_trimmed_str, McpError, McpServer, ResolvedCallerSession};
use crate::services::{build_canvas_context_summary, build_widget_context_detail};
use hub_app::{AutoLayoutInput, AutoLayoutStrategy, CreateCanvasInput, Origin, SaveLayoutsInput};
use hub_contracts::canvas::CanvasLayoutItem;
use serde_json::{json, Value};

const DEFAULT_CONTEXT_EVENT_LIMIT: usize = 5;
const MAX_CONTEXT_EVENT_LIMIT: usize = 20;

impl McpServer {
    pub(super) fn canvas_tool_definitions() -> Vec<Value> {
        vec![
            json!({ "name": "canvas_list", "description": "List all user canvases", "inputSchema": { "type": "object", "properties": {} } }),
            json!({ "name": "canvas_create", "description": "Create a new customizable canvas", "inputSchema": { "type": "object", "required": ["name"], "properties": { "id": { "type": "string" }, "name": { "type": "string" } } } }),
            json!({
                "name": "canvas_layout",
                "description": "Update widget coordinates, inner .widget-content size (w, h), visibility, and optional pinning; returns outer renderedBoxes. Overlapping placements are allowed.",
                "inputSchema": {
                    "type": "object",
                    "required": ["items"],
                    "properties": {
                        "canvasId": { "type": "string" },
                        "items": {
                            "type": "array",
                            "items": {
                                "type": "object",
                                "required": ["widgetId", "x", "y", "w", "h"],
                                "properties": {
                                    "canvasId": { "type": "string" },
                                    "widgetId": { "type": "string" },
                                    "x": { "type": "number" },
                                    "y": { "type": "number" },
                                    "w": { "type": "integer" },
                                    "h": { "type": "integer" },
                                    "visible": { "type": "boolean" },
                                    "zIndex": { "type": "integer" },
                                    "pinned": { "type": "boolean" }
                                }
                            }
                        }
                    }
                }
            }),
            json!({ "name": "canvas_auto_layout", "description": "Auto-layout visible unpinned widgets and active ACP cards (grid, masonry, or focus).", "inputSchema": { "type": "object", "properties": { "canvasId": { "type": "string" }, "strategy": { "type": "string", "enum": ["grid", "masonry", "focus"], "default": "grid" }, "columns": { "type": "integer" }, "gap": { "type": "number" } } } }),
        ]
    }

    pub(super) fn canvas_context_tool_definition() -> Value {
        json!({
            "name": "canvas_context",
            "description": "Read canvas context and active appLocale. Omit widgetId for a summary of AI-shared widgets; pass widgetId for full sanitized detail and optional recent events.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "canvasId": { "type": "string" },
                    "widgetId": { "type": "string" },
                    "includeRecentEvents": { "type": "boolean" },
                    "eventLimit": { "type": "integer", "minimum": 1, "maximum": 20 }
                }
            }
        })
    }

    pub(super) fn tool_canvas_list(&self) -> Result<Value, McpError> {
        let canvases = self.services.canvas.list()?;
        Ok(json!({ "canvases": canvases }))
    }

    pub(super) fn tool_canvas_create(&self, args: Value) -> Result<Value, McpError> {
        let name = req_trimmed_str(&args, "name")?;
        let id = opt_trimmed_str(&args, "id");
        let canvas = self.services.canvas.create(CreateCanvasInput {
            id,
            name,
            origin: Origin::McpCanvasCreate,
        })?;
        Ok(json!({ "ok": true, "canvas": canvas }))
    }

    pub(super) fn tool_canvas_layout(&self, args: Value) -> Result<Value, McpError> {
        let fallback_canvas_id = opt_trimmed_str(&args, "canvasId");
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
            items.push(item);
        }
        let outcome = self.services.canvas.save_layouts(SaveLayoutsInput {
            items,
            origin: Origin::McpCanvasLayout,
        })?;
        Ok(json!({
            "ok": true,
            "count": outcome.count,
            "renderedBoxes": outcome.rendered_boxes
        }))
    }

    pub(super) fn tool_canvas_auto_layout(&self, args: Value) -> Result<Value, McpError> {
        let canvas_id = opt_trimmed_str(&args, "canvasId");
        let strategy = AutoLayoutStrategy::parse(args.get("strategy").and_then(Value::as_str));
        let columns = args
            .get("columns")
            .and_then(Value::as_u64)
            .map(|v| v as usize);
        let gap = args.get("gap").and_then(Value::as_f64);
        let outcome = self.services.canvas.auto_layout(AutoLayoutInput {
            canvas_id,
            strategy,
            columns,
            gap,
            origin: Origin::McpCanvasAutoLayout,
        })?;
        let count = outcome.widgets.len() + outcome.acp_sessions.len();
        Ok(json!({
            "ok": true,
            "canvasId": outcome.canvas_id,
            "strategy": outcome.strategy.as_str(),
            "count": count,
            "items": outcome.widgets,
            "acpItems": outcome.acp_sessions,
            "renderedBoxes": outcome.rendered_boxes
        }))
    }

    pub(super) async fn tool_canvas_context(
        &self,
        args: Value,
        caller: Option<&ResolvedCallerSession>,
    ) -> Result<Value, McpError> {
        let requested_canvas_id = args.get("canvasId").and_then(Value::as_str);
        let requested_widget_id = opt_trimmed_str(&args, "widgetId");
        let caller_sid = caller.map(|c| c.session_id.as_str());
        let caller_cid = caller.map(|c| c.canvas_id.as_str());

        if let Some(ref widget_id) = requested_widget_id {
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
            return Ok(build_widget_context_detail(
                &self.services,
                &self.bus,
                &self.context_evaluator,
                requested_canvas_id,
                widget_id,
                include_recent_events,
                event_limit,
                caller_sid,
                caller_cid,
            )
            .await?);
        }

        Ok(build_canvas_context_summary(
            &self.services,
            &self.bus,
            &self.context_evaluator,
            requested_canvas_id,
            caller_sid,
            caller_cid,
        )
        .await?)
    }
}
