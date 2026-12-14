use super::{McpError, McpServer, ResolvedCallerSession};
pub use crate::artifact::build_canvas_deliver_reply_hint;
use crate::artifact::content::{RICH_BADGE_TONES, RICH_BLOCK_TYPES};
use crate::services::{DeliverOutcome, DeliverRequest};
use hub_app::Origin;
use hub_contracts::artifact::WidgetArtifactKind;
use hub_contracts::graph::GraphOp;
use serde_json::{json, Value};
use widget_pkg::ArtifactLiveProposal;

fn deliver_content_object_schema() -> Value {
    json!({
        "type": "object",
        "additionalProperties": true,
        "properties": {
            "blocks": {
                "type": "array",
                "items": {
                    "type": "object",
                    "required": ["type"],
                    "additionalProperties": true,
                    "properties": {
                        "type": { "type": "string", "enum": RICH_BLOCK_TYPES }
                    }
                }
            },
            "badgeTone": { "type": "string", "enum": RICH_BADGE_TONES },
            "url": { "type": "string" },
            "groups": { "type": "array", "items": { "type": "object", "additionalProperties": true } },
            "nodes": { "type": "array", "items": { "type": "object", "additionalProperties": true } },
            "edges": { "type": "array", "items": { "type": "object", "additionalProperties": true } },
            "ops": {
                "type": "array",
                "items": {
                    "type": "object",
                    "required": ["op"],
                    "additionalProperties": true,
                    "properties": { "op": { "type": "string", "enum": GraphOp::ALL_OP_NAMES } }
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

fn read_optional_u32_arg(args: &Value, key: &str) -> Result<Option<u32>, McpError> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(val) => {
            let raw = val.as_u64().ok_or_else(|| {
                McpError::InvalidParams(format!("'{key}' must be a positive integer"))
            })?;
            Ok(Some(raw.min(u64::from(u32::MAX)) as u32))
        }
    }
}

fn parse_deliver_request(
    args: Value,
    caller: Option<&ResolvedCallerSession>,
) -> Result<DeliverRequest, McpError> {
    let artifact_id = args
        .get("artifactId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| McpError::InvalidParams("missing 'artifactId'".into()))?
        .to_string();

    let raw_kind = args
        .get("kind")
        .and_then(Value::as_str)
        .ok_or_else(|| McpError::InvalidParams("missing 'kind'".into()))?;
    let kind = WidgetArtifactKind::parse(raw_kind).ok_or_else(|| {
        McpError::InvalidParams(format!(
            "unsupported artifact kind '{raw_kind}' (expected markdown, html, pr, rich, or graph)"
        ))
    })?;

    let title = args
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| McpError::InvalidParams("missing 'title'".into()))?
        .to_string();

    let source_path = read_optional_string_arg(&args, "sourcePath")?;
    let source_session_id = read_optional_string_arg(&args, "sourceSessionId")?;
    let canvas_id = read_optional_string_arg(&args, "canvasId")?;
    let summary = read_optional_string_arg(&args, "summary")?;
    let note = if kind == WidgetArtifactKind::Rich {
        read_optional_string_arg(&args, "note")?
    } else {
        None
    };
    let source_url = read_optional_string_arg(&args, "sourceUrl")?;
    let w = read_optional_u32_arg(&args, "w")?;
    let h = read_optional_u32_arg(&args, "h")?;

    let live_proposal: Option<ArtifactLiveProposal> = match args.get("liveProposal") {
        None | Some(Value::Null) => None,
        Some(raw_proposal) => {
            if !raw_proposal.is_object() {
                return Err(McpError::InvalidParams(
                    "'liveProposal' must be a JSON object".into(),
                ));
            }
            let parsed: ArtifactLiveProposal = serde_json::from_value(raw_proposal.clone())
                .map_err(|e| McpError::InvalidParams(format!("invalid 'liveProposal': {e}")))?;
            Some(parsed)
        }
    };

    let content = args.get("content").filter(|v| !v.is_null()).cloned();

    Ok(DeliverRequest {
        artifact_id,
        kind,
        title,
        content,
        source_session_id,
        canvas_id,
        summary,
        note,
        source_url,
        source_path,
        live_proposal,
        w,
        h,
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
            "inputSchema": {
                "type": "object",
                "required": ["artifactId", "kind", "title"],
                "properties": {
                    "artifactId": { "type": "string", "description": "Stable ID for updates" },
                    "kind": { "type": "string", "enum": ["markdown", "html", "pr", "rich", "graph"] },
                    "title": { "type": "string" },
                    "content": {
                        "description": "rich={blocks,surface?,inkStyle?,subtitle?,badge?,badgeTone?,footer?,metrics?,items?}; pr={url,number?,status?,branch?,base?,ci?,summary?,filesChanged?,additions?,deletions?,checklist?}; graph={groups?,nodes?,edges?,milestones?,ops?}; markdown/html=string",
                        "oneOf": [
                            { "type": "string" },
                            deliver_content_object_schema()
                        ]
                    },
                    "sourceSessionId": { "type": "string" },
                    "canvasId": { "type": "string" },
                    "summary": { "type": "string" },
                    "sourceUrl": { "type": "string" },
                    "sourcePath": { "type": "string", "description": "Local file path (md/html can omit content)" },
                    "liveProposal": {
                        "type": "object",
                        "additionalProperties": true,
                        "description": "Live proposal ({resolvers?,sources?,topics?,permissions?,actions?,acpFeedback?})"
                    },
                    "w": { "type": "integer", "minimum": 240, "maximum": 1600 },
                    "h": { "type": "integer", "minimum": 160, "maximum": 1200 }
                }
            }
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
