use super::args::{mcp_input_schema, parse_mcp_args, req_trimmed_field, CanvasRichPatchArgs};
use super::{McpError, McpServer, ResolvedCallerSession};
pub use crate::artifact::build_canvas_rich_patch_reply_hint;
use crate::services::{RichPatchOutcome, RichPatchRequest};
use hub_app::Origin;
use serde_json::{json, Value};

fn parse_rich_patch_request(
    args: Value,
    caller: Option<&ResolvedCallerSession>,
) -> Result<RichPatchRequest, McpError> {
    let parsed: CanvasRichPatchArgs = parse_mcp_args(args)?;
    let artifact_id = req_trimmed_field(&parsed.artifact_id, "artifactId")?;
    let ops = parsed
        .ops
        .into_iter()
        .map(serde_json::to_value)
        .collect::<Result<Vec<Value>, _>>()?;

    Ok(RichPatchRequest {
        artifact_id,
        caller_is_observer: caller.is_some_and(|c| c.is_observer),
        caller_session_id: caller.map(|c| c.session_id.clone()),
        title: parsed.title,
        subtitle: parsed.subtitle,
        badge: parsed.badge,
        badge_tone: parsed.badge_tone,
        footer: parsed.footer,
        note: parsed.note,
        surface: parsed.surface.map(|s| s.as_str().to_string()),
        ink_style: parsed.ink_style.map(|s| s.as_str().to_string()),
        ops,
    })
}

fn rich_patch_outcome_to_json(out: RichPatchOutcome) -> Value {
    let mut resp = json!({
        "ok": true,
        "widgetId": out.widget_id,
        "artifactId": out.artifact_id,
        "title": out.title,
        "version": out.version,
        "stepSeq": out.step_seq,
        "updatedAt": out.updated_at,
        "appliedOps": out.applied_ops,
        "blockCount": out.block_count,
        "replyHint": out.reply_hint,
    });
    if !out.touched_sketch_ids.is_empty() {
        if let Some(obj) = resp.as_object_mut() {
            obj.insert("sketchBlockIds".into(), json!(out.touched_sketch_ids));
        }
    }
    if !out.touched_flow_ids.is_empty() {
        if let Some(obj) = resp.as_object_mut() {
            obj.insert("flowBlockIds".into(), json!(out.touched_flow_ids));
        }
    }
    if !out.flow_blocks.is_empty() {
        if let Some(obj) = resp.as_object_mut() {
            obj.insert("flowBlocks".into(), json!(out.flow_blocks));
        }
    }
    if !out.layout_warnings.is_empty() {
        if let Some(obj) = resp.as_object_mut() {
            obj.insert("layoutWarnings".into(), json!(out.layout_warnings));
        }
    }
    resp
}

impl McpServer {
    pub(super) fn canvas_rich_patch_tool_definition() -> Value {
        json!({
            "name": "canvas_rich_patch",
            "description": "Patch a kind='rich' artifact by artifactId via ops (update_block, replace_block, append_block, append_items, upsert_tab) & metadata. Match [Pulse Hub Context] or canvas_context.appLocale unless explicitly requested by the user; keep code/paths verbatim.",
            "inputSchema": mcp_input_schema::<CanvasRichPatchArgs>()
        })
    }

    pub(super) fn tool_canvas_rich_patch(
        &self,
        args: Value,
        caller: Option<&ResolvedCallerSession>,
    ) -> Result<Value, McpError> {
        let req = parse_rich_patch_request(args, caller)?;
        let outcome = self
            .services
            .deliver
            .patch_rich(req, Origin::McpCanvasRichPatch)?;
        Ok(rich_patch_outcome_to_json(outcome))
    }
}
