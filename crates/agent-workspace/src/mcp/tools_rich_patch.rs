use super::{McpError, McpServer, ResolvedCallerSession};
pub use crate::artifact::build_canvas_rich_patch_reply_hint;
use crate::artifact::content::{
    validate_rich_ink_style_value, validate_rich_surface_value, RICH_BLOCK_TYPES,
    RICH_PATCH_OP_NAMES,
};
use crate::services::{RichPatchOutcome, RichPatchRequest};
use hub_app::Origin;
use serde_json::{json, Value};

fn rich_block_object_schema() -> Value {
    json!({
        "type": "object",
        "required": ["type"],
        "additionalProperties": true,
        "properties": {
            "type": { "type": "string", "enum": RICH_BLOCK_TYPES },
            "id": { "type": "string" }
        }
    })
}

fn rich_patch_ops_schema() -> Value {
    json!({
        "type": "array",
        "description": "Ops: update_block(blockId,patch), replace_block(blockId,block), append_block(block,tabId?), append_items(blockId,items; sketch shapes upsert/remove by id), upsert_tab(blockId,tab)",
        "items": {
            "type": "object",
            "required": ["op"],
            "additionalProperties": true,
            "properties": {
                "op": { "type": "string", "enum": RICH_PATCH_OP_NAMES },
                "blockId": { "type": "string" },
                "tabId": { "type": "string" },
                "patch": { "type": "object", "additionalProperties": true },
                "block": rich_block_object_schema(),
                "items": {
                    "type": "array",
                    "items": {
                        "oneOf": [
                            { "type": "object", "additionalProperties": true },
                            { "type": "string" },
                            { "type": "array", "items": {} }
                        ]
                    }
                },
                "tab": {
                    "type": "object",
                    "required": ["id", "label", "blocks"],
                    "additionalProperties": true,
                    "properties": {
                        "id": { "type": "string" },
                        "label": { "type": "string" },
                        "badge": { "type": "string" },
                        "blocks": {
                            "type": "array",
                            "items": rich_block_object_schema()
                        }
                    }
                }
            }
        }
    })
}

fn read_optional_string_arg(args: &Value, key: &str) -> Result<Option<String>, McpError> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => Ok(Some(raw.clone())),
        Some(_) => Err(McpError::InvalidParams(format!("'{key}' must be a string"))),
    }
}

fn parse_rich_patch_request(
    args: Value,
    caller: Option<&ResolvedCallerSession>,
) -> Result<RichPatchRequest, McpError> {
    let artifact_id = args
        .get("artifactId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| McpError::InvalidParams("missing 'artifactId'".into()))?
        .to_string();

    let title = read_optional_string_arg(&args, "title")?;
    let subtitle = read_optional_string_arg(&args, "subtitle")?;
    let badge = read_optional_string_arg(&args, "badge")?;
    let badge_tone = read_optional_string_arg(&args, "badgeTone")?;
    let footer = read_optional_string_arg(&args, "footer")?;
    let note = read_optional_string_arg(&args, "note")?;
    let surface = args
        .get("surface")
        .map(validate_rich_surface_value)
        .transpose()?
        .flatten();
    let ink_style = args
        .get("inkStyle")
        .map(validate_rich_ink_style_value)
        .transpose()?
        .flatten();

    let ops: Vec<Value> = match args.get("ops") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(arr)) => arr.clone(),
        Some(_) => return Err(McpError::InvalidParams("'ops' must be an array".into())),
    };

    Ok(RichPatchRequest {
        artifact_id,
        caller_is_observer: caller.is_some_and(|c| c.is_observer),
        caller_session_id: caller.map(|c| c.session_id.clone()),
        title,
        subtitle,
        badge,
        badge_tone,
        footer,
        note,
        surface,
        ink_style,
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
            "inputSchema": {
                "type": "object",
                "required": ["artifactId"],
                "properties": {
                    "artifactId": { "type": "string" },
                    "title": { "type": "string" },
                    "subtitle": { "type": "string" },
                    "badge": { "type": "string" },
                    "badgeTone": { "type": "string" },
                    "footer": { "type": "string" },
                    "note": { "type": "string" },
                    "surface": { "type": "string", "enum": ["card", "whiteboard"] },
                    "inkStyle": { "type": "string", "enum": ["clean", "hand"] },
                    "ops": rich_patch_ops_schema()
                }
            }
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
