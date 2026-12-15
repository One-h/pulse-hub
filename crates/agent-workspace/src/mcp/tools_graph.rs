use super::args::{
    mcp_input_schema, opt_trimmed_field, parse_mcp_args, req_trimmed_field, CanvasGraphPatchArgs,
    CanvasGraphReadArgs,
};
use super::{McpError, McpServer, ResolvedCallerSession};
use crate::services::{GraphPatchInput, GraphPatchOutcome};
use hub_app::Origin;
use hub_contracts::graph::{validate_graph_branch_id, DEFAULT_GRAPH_BRANCH_ID};
use serde_json::{json, Value};

impl McpServer {
    pub(super) fn canvas_graph_patch_tool_definition() -> Value {
        json!({
            "name": "canvas_graph_patch",
            "description": "Append graph ops (upsert_group, add_node, update_node, add_edge, mark_milestone) to a Living Graph artifact on branchId (default 'main'). Match [Pulse Hub Context] or canvas_context.appLocale unless explicitly requested by the user; keep code/paths verbatim.",
            "inputSchema": mcp_input_schema::<CanvasGraphPatchArgs>()
        })
    }

    pub(super) fn canvas_graph_read_tool_definition() -> Value {
        json!({
            "name": "canvas_graph_read",
            "description": "Read a Living Graph projection for branchId (default 'main') and optional step cutoff upToSeq.",
            "inputSchema": mcp_input_schema::<CanvasGraphReadArgs>()
        })
    }

    pub(super) fn tool_canvas_graph_patch(
        &self,
        args: Value,
        caller: Option<&ResolvedCallerSession>,
    ) -> Result<Value, McpError> {
        let parsed: CanvasGraphPatchArgs = parse_mcp_args(args)?;
        let raw_artifact_id = req_trimmed_field(&parsed.artifact_id, "artifactId")?;

        let branch_id = match opt_trimmed_field(parsed.branch_id) {
            Some(raw) => validate_graph_branch_id(&raw)?,
            None => DEFAULT_GRAPH_BRANCH_ID.to_string(),
        };

        if parsed.ops.is_empty() {
            return Err(McpError::InvalidParams(
                "'ops' must contain at least 1 graph operation".into(),
            ));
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
            caller_is_observer: caller.is_some_and(|c| c.is_observer),
            caller_session_id: caller.map(|c| c.session_id.clone()),
            explicit_session_id: opt_trimmed_field(parsed.session_id),
            explicit_actor: opt_trimmed_field(parsed.actor),
            note: opt_trimmed_field(parsed.note),
            ops: parsed.ops,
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
        let parsed: CanvasGraphReadArgs = parse_mcp_args(args)?;
        let raw_artifact_id = req_trimmed_field(&parsed.artifact_id, "artifactId")?;

        let branch_id = match opt_trimmed_field(parsed.branch_id) {
            Some(raw) => validate_graph_branch_id(&raw)?,
            None => DEFAULT_GRAPH_BRANCH_ID.to_string(),
        };

        let outcome = self.services.graph.read_for_mcp(
            &raw_artifact_id,
            &branch_id,
            parsed.up_to_seq,
            parsed.include_history,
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
