use super::{McpError, McpServer, ResolvedCallerSession};
use crate::services::{GraphPatchInput, GraphPatchOutcome};
use hub_app::Origin;
use hub_contracts::graph::{
    validate_graph_branch_id, GraphEdgeKind, GraphGroupTone, GraphNodeStatus, GraphOp,
    DEFAULT_GRAPH_BRANCH_ID,
};
use serde_json::{json, Value};

pub(super) fn graph_op_item_schema() -> Value {
    json!({
        "type": "object",
        "required": ["op"],
        "additionalProperties": true,
        "properties": {
            "op": { "type": "string", "enum": GraphOp::ALL_OP_NAMES },
            "id": { "type": "string" },
            "title": { "type": "string" },
            "tone": { "type": "string", "enum": GraphGroupTone::ALL_STRS },
            "summary": { "type": "string" },
            "status": {
                "type": "string",
                "enum": GraphNodeStatus::ALL_STRS,
                "default": GraphNodeStatus::Exploring.as_str()
            },
            "groupId": { "type": "string" },
            "evidence": { "type": "string" },
            "fileRef": { "type": "string" },
            "url": { "type": "string" },
            "sessionId": { "type": "string" },
            "tags": { "type": "array", "items": { "type": "string" } },
            "blocks": {
                "type": "array",
                "items": { "type": "object", "required": ["type"], "additionalProperties": true }
            },
            "reason": { "type": "string" },
            "from": { "type": "string" },
            "to": { "type": "string" },
            "kind": { "type": "string", "enum": GraphEdgeKind::ALL_STRS },
            "label": { "type": "string" }
        }
    })
}

impl McpServer {
    pub(super) fn canvas_graph_patch_tool_definition() -> Value {
        json!({
            "name": "canvas_graph_patch",
            "description": "Append graph ops (upsert_group, add_node, update_node, add_edge, mark_milestone) to a Living Graph artifact on branchId (default 'main'). Match [Pulse Hub Context] or canvas_context.appLocale unless explicitly requested by the user; keep code/paths verbatim.",
            "inputSchema": {
                "type": "object",
                "required": ["artifactId", "ops"],
                "properties": {
                    "artifactId": { "type": "string" },
                    "branchId": { "type": "string", "description": "Target branch (default 'main')" },
                    "sessionId": { "type": "string" },
                    "actor": { "type": "string" },
                    "note": { "type": "string", "description": "Timeline step caption" },
                    "ops": {
                        "type": "array",
                        "description": "Graph ops: upsert_group(id,title,tone?), add_node(id,title,status?,groupId?,summary?,evidence?,fileRef?,url?,tags?,blocks?), update_node(id,...), add_edge(from,to,kind,label?), mark_milestone(title,summary?)",
                        "items": graph_op_item_schema()
                    }
                }
            }
        })
    }

    pub(super) fn canvas_graph_read_tool_definition() -> Value {
        json!({
            "name": "canvas_graph_read",
            "description": "Read a Living Graph projection for branchId (default 'main') and optional step cutoff upToSeq.",
            "inputSchema": {
                "type": "object",
                "required": ["artifactId"],
                "properties": {
                    "artifactId": { "type": "string" },
                    "branchId": { "type": "string" },
                    "upToSeq": { "type": "integer", "minimum": 0 },
                    "includeHistory": { "type": "boolean", "default": false }
                }
            }
        })
    }

    pub(super) fn tool_canvas_graph_patch(
        &self,
        args: Value,
        caller: Option<&ResolvedCallerSession>,
    ) -> Result<Value, McpError> {
        let raw_artifact_id = args
            .get("artifactId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| McpError::InvalidParams("missing 'artifactId'".into()))?
            .to_string();

        let branch_id = match args
            .get("branchId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(raw) => validate_graph_branch_id(raw)?,
            None => DEFAULT_GRAPH_BRANCH_ID.to_string(),
        };

        let caller_is_observer = caller.is_some_and(|c| c.is_observer);
        let caller_session_id = caller.map(|c| c.session_id.clone());
        let explicit_session_id = args
            .get("sessionId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);

        let explicit_actor = args
            .get("actor")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);

        let note = args
            .get("note")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);

        let raw_ops = args
            .get("ops")
            .and_then(Value::as_array)
            .ok_or_else(|| McpError::InvalidParams("missing or invalid 'ops' array".into()))?;
        if raw_ops.is_empty() {
            return Err(McpError::InvalidParams(
                "'ops' must contain at least 1 graph operation".into(),
            ));
        }

        let mut ops = Vec::with_capacity(raw_ops.len());
        for (idx, item) in raw_ops.iter().enumerate() {
            let op: GraphOp = serde_json::from_value(item.clone()).map_err(|e| {
                McpError::InvalidParams(format!("invalid graph op at index {idx}: {e}"))
            })?;
            ops.push(op);
        }

        let GraphPatchOutcome {
            widget_id,
            artifact_id,
            branch_id,
            start_seq,
            end_seq,
            total_steps,
            changed_node_ids,
            changed_edge_ids,
            changed_group_ids,
            layout_warnings,
        } = self.services.graph.patch(GraphPatchInput {
            raw_artifact_id,
            branch_id,
            caller_is_observer,
            caller_session_id,
            explicit_session_id,
            explicit_actor,
            note,
            ops,
            origin: Origin::McpCanvasGraphPatch,
        })?;

        let mut resp = json!({
            "ok": true,
            "widgetId": widget_id,
            "artifactId": artifact_id,
            "branchId": branch_id,
            "startSeq": start_seq,
            "endSeq": end_seq,
            "totalSteps": total_steps,
            "changedNodeIds": changed_node_ids,
            "changedEdgeIds": changed_edge_ids,
            "changedGroupIds": changed_group_ids,
        });
        if !layout_warnings.is_empty() {
            if let Some(obj) = resp.as_object_mut() {
                obj.insert("layoutWarnings".into(), json!(layout_warnings));
            }
        }
        Ok(resp)
    }

    pub(super) fn tool_canvas_graph_read(&self, args: Value) -> Result<Value, McpError> {
        let raw_artifact_id = args
            .get("artifactId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| McpError::InvalidParams("missing 'artifactId'".into()))?;

        let branch_id = match args
            .get("branchId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(raw) => validate_graph_branch_id(raw)?,
            None => DEFAULT_GRAPH_BRANCH_ID.to_string(),
        };

        let up_to_seq = match args.get("upToSeq") {
            None | Some(Value::Null) => None,
            Some(val) => Some(val.as_u64().ok_or_else(|| {
                McpError::InvalidParams("'upToSeq' must be a non-negative integer".into())
            })?),
        };

        let include_history = args
            .get("includeHistory")
            .and_then(Value::as_bool)
            .unwrap_or(false);

        let outcome = self.services.graph.read_for_mcp(
            raw_artifact_id,
            &branch_id,
            up_to_seq,
            include_history,
        )?;

        let mut result = json!({
            "ok": true,
            "artifactId": outcome.artifact_id,
            "widgetId": outcome.widget_id,
            "branchId": outcome.branch_id,
            "branches": outcome.branches,
            "projection": outcome.projection,
        });

        if let Some(ops) = outcome.ops {
            if let Some(obj) = result.as_object_mut() {
                obj.insert("ops".into(), serde_json::to_value(ops)?);
            }
        }

        Ok(result)
    }
}
