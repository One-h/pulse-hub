use super::args::{
    mcp_input_schema, parse_mcp_args, req_trimmed_field, CanvasDeliverArgs, CanvasDeliverContentArg,
};
use super::{McpError, McpServer, ResolvedCallerSession};
pub use crate::artifact::build_canvas_deliver_reply_hint;
use crate::services::{DeliverOutcome, DeliverRequest};
use hub_app::Origin;
use hub_contracts::artifact::WidgetArtifactKind;
use serde_json::{json, Value};

fn parse_deliver_request(
    args: Value,
    caller: Option<&ResolvedCallerSession>,
) -> Result<DeliverRequest, McpError> {
    let parsed: CanvasDeliverArgs = parse_mcp_args(args)?;
    let artifact_id = req_trimmed_field(&parsed.artifact_id, "artifactId")?;
    let title = req_trimmed_field(&parsed.title, "title")?;
    let note = if parsed.kind == WidgetArtifactKind::Rich {
        parsed.note
    } else {
        None
    };
    let content = match parsed.content {
        None => None,
        Some(CanvasDeliverContentArg::Text(s)) => Some(Value::String(s)),
        Some(CanvasDeliverContentArg::Structured(obj)) => Some(serde_json::to_value(obj)?),
        Some(CanvasDeliverContentArg::Invalid(val)) => (!val.is_null()).then_some(val),
    };

    Ok(DeliverRequest {
        artifact_id,
        kind: parsed.kind,
        title,
        content,
        source_session_id: parsed.source_session_id,
        canvas_id: parsed.canvas_id,
        summary: parsed.summary,
        note,
        source_url: parsed.source_url,
        source_path: parsed.source_path,
        live_proposal: parsed.live_proposal.map(|lp| lp.0),
        schedule_id: parsed.schedule_id,
        series_key: parsed.series_key,
        w: parsed.w,
        h: parsed.h,
        caller_session_id: caller.map(|c| c.session_id.clone()),
        caller_is_observer: caller.is_some_and(|c| c.is_observer),
    })
}

fn deliver_outcome_to_json(out: DeliverOutcome) -> Value {
    let mut response = json!({
        "ok": true,
        "widgetId": out.widget_id,
        "artifactId": out.artifact_id,
        "title": out.title,
        "kind": out.kind.as_str(),
        "version": out.version,
        "sourceSessionId": out.source_session_id,
        "canvasId": out.canvas_id,
        "updated": out.updated,
        "liveStatus": out.live_status.as_str(),
        "hasLiveProposal": out.has_live_proposal,
        "permissionReset": out.permission_reset,
        "replyHint": out.reply_hint,
        "layout": {
            "canvasId": out.layout.canvas_id,
            "widgetId": out.layout.widget_id,
            "x": out.layout.x,
            "y": out.layout.y,
            "w": out.layout.w,
            "h": out.layout.h,
            "visible": out.layout.visible,
            "zIndex": out.layout.z_index,
            "pinned": out.layout.pinned,
            "renderedBox": out.rendered_box,
        }
    });
    if let Some(ref sp) = out.source_path {
        if let Some(obj) = response.as_object_mut() {
            obj.insert("sourcePath".into(), json!(sp));
            if let Some(mtime) = out.source_mtime_ms {
                obj.insert("sourceMtimeMs".into(), json!(mtime));
            }
            if let Some(ref hash) = out.source_hash {
                obj.insert("sourceHash".into(), json!(hash));
            }
            if let Some(managed) = out.source_managed {
                obj.insert("sourceManaged".into(), json!(managed));
            }
        }
    }
    if let (Some(obj), Some(seq)) = (response.as_object_mut(), out.step_seq) {
        obj.insert("stepSeq".into(), json!(seq));
    }
    if let (Some(obj), Some(count)) = (response.as_object_mut(), out.series_snapshot_count) {
        if let Some(ref key) = out.series_key {
            obj.insert("seriesKey".into(), json!(key));
        }
        if let Some(ref sid) = out.schedule_id {
            obj.insert("scheduleId".into(), json!(sid));
        }
        obj.insert("seriesSnapshotCount".into(), json!(count));
    }
    if out.kind == WidgetArtifactKind::Rich && !out.sketch_block_ids.is_empty() {
        if let Some(obj) = response.as_object_mut() {
            obj.insert("sketchBlockIds".into(), json!(out.sketch_block_ids));
        }
    }
    if out.kind == WidgetArtifactKind::Rich && !out.flow_block_ids.is_empty() {
        if let Some(obj) = response.as_object_mut() {
            obj.insert("flowBlockIds".into(), json!(out.flow_block_ids));
            obj.insert("flowBlocks".into(), json!(out.flow_blocks));
        }
    }
    if !out.layout_warnings.is_empty() {
        if let Some(obj) = response.as_object_mut() {
            obj.insert("layoutWarnings".into(), json!(out.layout_warnings));
        }
    }
    response
}

impl McpServer {
    pub(super) fn canvas_deliver_tool_definition() -> Value {
        json!({
            "name": "canvas_deliver",
            "description": "Deliver/update an artifact card by artifactId to hold full reports, then keep chat to a concise brief (1-3 sentence). Minimal valid content by kind: rich={\"blocks\":[{\"type\":\"kpi\",\"label\":\"Status\",\"value\":\"OK\"}]}, pr={\"url\":\"https://...\",\"status\":\"open\"}, graph={}, markdown=\"# Title\", html=\"<html>...</html>\" (or sourcePath). Match [Pulse Hub Context] or canvas_context.appLocale unless explicitly requested by the user; keep code/paths verbatim.",
            "inputSchema": mcp_input_schema::<CanvasDeliverArgs>()
        })
    }

    pub(super) fn tool_canvas_deliver(
        &self,
        args: Value,
        caller: Option<&ResolvedCallerSession>,
    ) -> Result<Value, McpError> {
        let req = parse_deliver_request(args, caller)?;
        let outcome = self
            .services
            .deliver
            .deliver(req, Origin::McpCanvasDeliver)?;
        Ok(deliver_outcome_to_json(outcome))
    }
}
