use super::args::{
    mcp_input_schema, opt_trimmed_field, parse_mcp_args, req_trimmed_field, CanvasAutoLayoutArgs,
    CanvasContextArgs, CanvasCreateArgs, CanvasLayoutArgs, CanvasListArgs,
};
use super::{McpError, McpServer, ResolvedCallerSession};
use crate::services::{build_canvas_context_summary, build_widget_context_detail};
use hub_app::{AutoLayoutInput, CreateCanvasInput, Origin, SaveLayoutsInput};
use hub_contracts::canvas::{default_canvas_id, CanvasLayoutItem};
use serde_json::{json, Value};

const DEFAULT_CONTEXT_EVENT_LIMIT: usize = 5;
const MAX_CONTEXT_EVENT_LIMIT: usize = 20;

impl McpServer {
    pub(super) fn canvas_tool_definitions() -> Vec<Value> {
        vec![
            json!({
                "name": "canvas_list",
                "description": "List all user canvases",
                "inputSchema": mcp_input_schema::<CanvasListArgs>()
            }),
            json!({
                "name": "canvas_create",
                "description": "Create a new customizable canvas",
                "inputSchema": mcp_input_schema::<CanvasCreateArgs>()
            }),
            json!({
                "name": "canvas_layout",
                "description": "Update widget coordinates, inner .widget-content size (w, h), visibility, and optional pinning; returns outer renderedBoxes. Overlapping placements are allowed.",
                "inputSchema": mcp_input_schema::<CanvasLayoutArgs>()
            }),
            json!({
                "name": "canvas_auto_layout",
                "description": "Auto-layout visible unpinned widgets and active ACP cards (grid, masonry, focus, or cluster; optional syncZones for cluster).",
                "inputSchema": mcp_input_schema::<CanvasAutoLayoutArgs>()
            }),
        ]
    }

    pub(super) fn canvas_context_tool_definition() -> Value {
        json!({
            "name": "canvas_context",
            "description": "Read canvas context and active appLocale. Omit widgetId for a summary of AI-shared widgets; pass widgetId for full sanitized detail and optional recent events.",
            "inputSchema": mcp_input_schema::<CanvasContextArgs>()
        })
    }

    pub(super) fn tool_canvas_list(&self, args: Value) -> Result<Value, McpError> {
        let _parsed: CanvasListArgs = parse_mcp_args(args)?;
        let canvases = self.services.canvas.list()?;
        Ok(json!({ "canvases": canvases }))
    }

    pub(super) fn tool_canvas_create(&self, args: Value) -> Result<Value, McpError> {
        let parsed: CanvasCreateArgs = parse_mcp_args(args)?;
        let name = req_trimmed_field(&parsed.name, "name")?;
        let id = opt_trimmed_field(parsed.id);
        let canvas = self.services.canvas.create(CreateCanvasInput {
            id,
            name,
            origin: Origin::McpCanvasCreate,
        })?;
        Ok(json!({ "ok": true, "canvas": canvas }))
    }

    pub(super) fn tool_canvas_layout(&self, args: Value) -> Result<Value, McpError> {
        let parsed: CanvasLayoutArgs = parse_mcp_args(args)?;
        let fallback_canvas_id = opt_trimmed_field(parsed.canvas_id);
        let items = parsed
            .items
            .into_iter()
            .map(|item| CanvasLayoutItem {
                canvas_id: item
                    .canvas_id
                    .or_else(|| fallback_canvas_id.clone())
                    .unwrap_or_else(default_canvas_id),
                widget_id: item.widget_id,
                x: item.x,
                y: item.y,
                w: item.w,
                h: item.h,
                visible: item.visible.unwrap_or(true),
                z_index: item.z_index.unwrap_or(0),
                pinned: item.pinned.unwrap_or(false),
            })
            .collect();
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
        let parsed: CanvasAutoLayoutArgs = parse_mcp_args(args)?;
        let canvas_id = opt_trimmed_field(parsed.canvas_id);
        let outcome = self.services.canvas.auto_layout(AutoLayoutInput {
            canvas_id,
            strategy: parsed.strategy.into(),
            columns: parsed.columns,
            gap: parsed.gap,
            sync_zones: parsed.sync_zones.unwrap_or(false),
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
            "zones": outcome.zones,
            "renderedBoxes": outcome.rendered_boxes
        }))
    }

    pub(super) async fn tool_canvas_context(
        &self,
        args: Value,
        caller: Option<&ResolvedCallerSession>,
    ) -> Result<Value, McpError> {
        let parsed: CanvasContextArgs = parse_mcp_args(args)?;
        let requested_canvas_id = parsed.canvas_id.as_deref();
        let requested_widget_id = opt_trimmed_field(parsed.widget_id);
        let caller_sid = caller.map(|c| c.session_id.as_str());
        let caller_cid = caller.map(|c| c.canvas_id.as_str());

        if let Some(ref widget_id) = requested_widget_id {
            let event_limit = parsed
                .event_limit
                .unwrap_or(DEFAULT_CONTEXT_EVENT_LIMIT)
                .clamp(1, MAX_CONTEXT_EVENT_LIMIT);
            return Ok(build_widget_context_detail(
                &self.services,
                &self.bus,
                &self.context_evaluator,
                requested_canvas_id,
                widget_id,
                parsed.include_recent_events,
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
