use super::tools_deliver::{sanitize_artifact_slug, ARTIFACT_WIDGET_ID_PREFIX};
use super::{McpError, McpServer, ResolvedCallerSession};
use crate::acp::{detect_available_agents, AcpSessionPool, AcpSpawnParams};
use core_bus::{normalize_engine_id, EventBus};
use serde_json::{json, Value};
use std::path::Path;
use widget_pkg::{
    build_graph_widget_state, build_truncated_fork_context, contains_control_chars,
    expand_tilde_path, validate_graph_branch_id, validate_graph_identifier,
    validate_graph_ops_batch, GraphEdgeKind, GraphForkResult, GraphGroupTone, GraphNodeStatus,
    GraphOp, WidgetArtifactKind, WidgetPackage, DEFAULT_GRAPH_BRANCH_ID, MAX_GRAPH_ID_LEN,
    MAX_GRAPH_PATCH_OPS, MAX_GRAPH_TAGS,
};

#[derive(Debug, Clone)]
pub struct ArtifactGraphForkParams {
    pub artifact_id: String,
    pub from_branch: String,
    pub from_seq: u64,
    pub focus_node_id: Option<String>,
    pub title: String,
    pub engine: Option<String>,
    pub prompt: String,
    pub cwd: Option<String>,
}

/// Convert initial `canvas_deliver(kind: "graph", content)` payload into validated `GraphOp`s.
/// Supports empty `{}` as well as `{ groups?, nodes?, edges?, milestones?, ops? }`.
pub(super) fn parse_initial_graph_ops(content: &Value) -> Result<Vec<GraphOp>, McpError> {
    if content.is_null() {
        return Ok(Vec::new());
    }
    let obj = content.as_object().ok_or_else(|| {
        McpError::InvalidParams(
            r#"content for kind 'graph' must be an object (may be {} or contain groups/nodes/edges/milestones/ops). Minimal valid example: {"nodes":[{"id":"n1","title":"Root","status":"exploring"}]}"#
                .into(),
        )
    })?;

    let mut ops: Vec<GraphOp> = Vec::new();

    if let Some(groups) = obj.get("groups") {
        let arr = groups.as_array().ok_or_else(|| {
            McpError::InvalidParams("graph content.groups must be an array".into())
        })?;
        for item in arr {
            let rec = item.as_object().ok_or_else(|| {
                McpError::InvalidParams("each graph group entry must be an object".into())
            })?;
            let id = rec
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| McpError::InvalidParams("graph group missing 'id'".into()))?
                .to_string();
            let title = rec
                .get("title")
                .and_then(Value::as_str)
                .ok_or_else(|| McpError::InvalidParams("graph group missing 'title'".into()))?
                .to_string();
            let tone = rec
                .get("tone")
                .and_then(Value::as_str)
                .map(ToString::to_string);
            ops.push(GraphOp::UpsertGroup { id, title, tone });
        }
    }

    if let Some(nodes) = obj.get("nodes") {
        let arr = nodes.as_array().ok_or_else(|| {
            McpError::InvalidParams("graph content.nodes must be an array".into())
        })?;
        for item in arr {
            let rec = item.as_object().ok_or_else(|| {
                McpError::InvalidParams("each graph node entry must be an object".into())
            })?;
            let id = rec
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| McpError::InvalidParams("graph node missing 'id'".into()))?
                .to_string();
            let title = rec
                .get("title")
                .and_then(Value::as_str)
                .ok_or_else(|| McpError::InvalidParams("graph node missing 'title'".into()))?
                .to_string();
            let status: GraphNodeStatus = match rec.get("status") {
                None | Some(Value::Null) => GraphNodeStatus::Exploring,
                Some(val) => serde_json::from_value(val.clone()).map_err(|e| {
                    McpError::InvalidParams(format!("invalid graph node status: {e}"))
                })?,
            };
            let tags: Vec<String> = match rec.get("tags") {
                None | Some(Value::Null) => Vec::new(),
                Some(val) => serde_json::from_value(val.clone()).map_err(|e| {
                    McpError::InvalidParams(format!("invalid graph node tags: {e}"))
                })?,
            };
            ops.push(GraphOp::AddNode {
                id,
                title,
                summary: rec
                    .get("summary")
                    .and_then(Value::as_str)
                    .map(ToString::to_string),
                status,
                group_id: rec
                    .get("groupId")
                    .and_then(Value::as_str)
                    .map(ToString::to_string),
                evidence: rec
                    .get("evidence")
                    .and_then(Value::as_str)
                    .map(ToString::to_string),
                file_ref: rec
                    .get("fileRef")
                    .and_then(Value::as_str)
                    .map(ToString::to_string),
                url: rec
                    .get("url")
                    .and_then(Value::as_str)
                    .map(ToString::to_string),
                session_id: rec
                    .get("sessionId")
                    .and_then(Value::as_str)
                    .map(ToString::to_string),
                tags,
            });
        }
    }

    if let Some(edges) = obj.get("edges") {
        let arr = edges.as_array().ok_or_else(|| {
            McpError::InvalidParams("graph content.edges must be an array".into())
        })?;
        for item in arr {
            let rec = item.as_object().ok_or_else(|| {
                McpError::InvalidParams("each graph edge entry must be an object".into())
            })?;
            let id = rec
                .get("id")
                .and_then(Value::as_str)
                .map(ToString::to_string);
            let from = rec
                .get("from")
                .and_then(Value::as_str)
                .ok_or_else(|| McpError::InvalidParams("graph edge missing 'from'".into()))?
                .to_string();
            let to = rec
                .get("to")
                .and_then(Value::as_str)
                .ok_or_else(|| McpError::InvalidParams("graph edge missing 'to'".into()))?
                .to_string();
            let kind: GraphEdgeKind = match rec.get("kind") {
                Some(val) => serde_json::from_value(val.clone()).map_err(|e| {
                    McpError::InvalidParams(format!("invalid graph edge kind: {e}"))
                })?,
                None => GraphEdgeKind::LeadsTo,
            };
            let label = rec
                .get("label")
                .and_then(Value::as_str)
                .map(ToString::to_string);
            ops.push(GraphOp::AddEdge {
                id,
                from,
                to,
                kind,
                label,
            });
        }
    }

    if let Some(milestones) = obj.get("milestones") {
        let arr = milestones.as_array().ok_or_else(|| {
            McpError::InvalidParams("graph content.milestones must be an array".into())
        })?;
        for item in arr {
            let rec = item.as_object().ok_or_else(|| {
                McpError::InvalidParams("each graph milestone entry must be an object".into())
            })?;
            let title = rec
                .get("title")
                .and_then(Value::as_str)
                .ok_or_else(|| McpError::InvalidParams("graph milestone missing 'title'".into()))?
                .to_string();
            let summary = rec
                .get("summary")
                .and_then(Value::as_str)
                .map(ToString::to_string);
            ops.push(GraphOp::MarkMilestone { title, summary });
        }
    }

    if let Some(raw_ops) = obj.get("ops") {
        let arr = raw_ops
            .as_array()
            .ok_or_else(|| McpError::InvalidParams("graph content.ops must be an array".into()))?;
        for item in arr {
            let parsed: GraphOp = serde_json::from_value(item.clone())
                .map_err(|e| McpError::InvalidParams(format!("invalid graph op: {e}")))?;
            ops.push(parsed);
        }
    }

    if ops.is_empty() {
        return Ok(Vec::new());
    }
    Ok(validate_graph_ops_batch(&ops)?)
}

/// Resolve a Living Graph widget package by `artifactId` (exact metadata match or deterministic widget ID).
pub fn resolve_graph_artifact_widget(
    bus: &EventBus,
    raw_artifact_id: &str,
) -> Result<(String, WidgetPackage), McpError> {
    let trimmed = raw_artifact_id.trim();
    if trimmed.is_empty() || trimmed.len() > 128 || contains_control_chars(trimmed) {
        return Err(McpError::InvalidParams(
            "missing or invalid 'artifactId'".into(),
        ));
    }
    let store = bus.store();
    let slug = sanitize_artifact_slug(trimmed)?;
    let candidate_widget_id = format!("{ARTIFACT_WIDGET_ID_PREFIX}{slug}");
    let pkg = match store.get_widget(&candidate_widget_id)? {
        Some(found) => found,
        None => store
            .list_widgets()?
            .into_iter()
            .find(|w| {
                w.manifest
                    .artifact
                    .as_ref()
                    .is_some_and(|a| a.artifact_id == trimmed)
            })
            .ok_or_else(|| {
                McpError::InvalidParams(format!("graph artifact '{trimmed}' not found"))
            })?,
    };

    let artifact_meta = pkg.manifest.artifact.as_ref().ok_or_else(|| {
        McpError::InvalidParams(format!(
            "widget '{}' is not an artifact card",
            pkg.manifest.id
        ))
    })?;
    if artifact_meta.kind != WidgetArtifactKind::Graph {
        return Err(McpError::InvalidParams(format!(
            "artifact '{}' has kind '{}', expected 'graph'",
            artifact_meta.artifact_id,
            artifact_meta.kind.as_str()
        )));
    }
    Ok((artifact_meta.artifact_id.clone(), pkg))
}

fn read_existing_graph_summary(bus: &EventBus, widget_id: &str) -> Option<String> {
    bus.store()
        .get_widget_state(widget_id)
        .ok()
        .flatten()
        .and_then(|rec| {
            rec.state
                .get("subtitle")
                .and_then(Value::as_str)
                .map(ToString::to_string)
        })
}

/// Fork a Living Graph at historical step `from_seq` (strictly isolating `> from_seq` history),
/// spawn a linked ACP session card with the truncated context snapshot, and switch the graph's
/// active branch to the newly created fork.
pub async fn fork_artifact_graph(
    bus: &EventBus,
    acp_pool: &AcpSessionPool,
    params: ArtifactGraphForkParams,
) -> Result<GraphForkResult, McpError> {
    let (canonical_artifact_id, pkg) = resolve_graph_artifact_widget(bus, &params.artifact_id)?;
    let widget_id = pkg.manifest.id.clone();
    let from_branch = validate_graph_branch_id(&params.from_branch)?;
    let focus_node_id = match params
        .focus_node_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(nid) => Some(validate_graph_identifier(
            nid,
            "focusNodeId",
            MAX_GRAPH_ID_LEN,
        )?),
        None => None,
    };

    let store = bus.store();
    let source_branch = store
        .get_graph_branch(&canonical_artifact_id, &from_branch)?
        .ok_or_else(|| {
            McpError::InvalidParams(format!(
                "source branch '{from_branch}' not found for graph artifact '{canonical_artifact_id}'"
            ))
        })?;

    // Strict historical projection <= from_seq (zero > from_seq leakage).
    let truncated_projection =
        store.project_graph_at_step(&canonical_artifact_id, &from_branch, Some(params.from_seq))?;
    if params.from_seq > truncated_projection.total_steps {
        return Err(McpError::InvalidParams(format!(
            "fromSeq ({}) exceeds latest step ({}) on branch '{}'",
            params.from_seq, truncated_projection.total_steps, from_branch
        )));
    }

    let parent_session_id = source_branch.source_session_id.clone().or_else(|| {
        pkg.manifest
            .artifact
            .as_ref()
            .and_then(|a| a.source_session_id.clone())
    });
    let parent_session = match parent_session_id.as_deref() {
        Some(sid) => store.get_acp_session(sid)?,
        None => None,
    };

    // Resolve target canvas: parent session canvas -> widget layout canvas -> active canvas.
    let settings = store.load_desktop_settings()?;
    let target_canvas_id = if let Some(ref ps) = parent_session {
        ps.canvas_id.clone()
    } else {
        let canvases = store.list_canvases()?;
        let mut found_canvas: Option<String> = None;
        for c in canvases {
            let layouts = store.list_layouts_for_canvas(&c.id)?;
            if layouts
                .iter()
                .any(|l| l.widget_id == widget_id && l.visible)
            {
                found_canvas = Some(c.id);
                break;
            }
        }
        found_canvas.unwrap_or_else(|| settings.active_canvas_id.clone())
    };

    // Resolve valid local working directory for spawned ACP session.
    let resolved_cwd = params
        .cwd
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(expand_tilde_path)
        .or_else(|| {
            parent_session
                .as_ref()
                .map(|ps| ps.cwd.clone())
                .filter(|p| Path::new(p).is_dir())
        })
        .or_else(|| {
            settings
                .default_cwd
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(expand_tilde_path)
                .filter(|p| Path::new(p).is_dir())
        })
        .or_else(|| {
            std::env::current_dir()
                .ok()
                .map(|p| p.to_string_lossy().to_string())
        })
        .ok_or_else(|| {
            McpError::InvalidParams("unable to resolve a valid working directory".into())
        })?;

    if !Path::new(&resolved_cwd).is_dir() {
        return Err(McpError::InvalidParams(format!(
            "invalid working directory '{resolved_cwd}'"
        )));
    }

    let engine = match params
        .engine
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => normalize_engine_id(raw)
            .ok_or_else(|| McpError::InvalidParams(format!("unknown ACP engine '{raw}'")))?
            .to_string(),
        None => parent_session
            .as_ref()
            .map(|ps| ps.engine.clone())
            .or_else(|| {
                detect_available_agents()
                    .into_iter()
                    .find(|a| a.installed)
                    .map(|a| a.id)
            })
            .unwrap_or_else(|| "claude".to_string()),
    };

    let now_ms = EventBus::now_ms();
    let new_branch = store.create_graph_fork_branch(
        &canonical_artifact_id,
        &from_branch,
        params.from_seq,
        focus_node_id.as_deref(),
        &params.title,
        None,
        now_ms,
    )?;

    let truncated_context = build_truncated_fork_context(
        &truncated_projection,
        &new_branch,
        focus_node_id.as_deref(),
        &params.prompt,
    );

    let fork_system_prompt = format!(
        "You are continuing a forked exploration of Living Graph artifact \"{canonical_artifact_id}\" on branch \"{}\" (forked from {from_branch} @ Step {}). Append incremental graph steps via MCP tool `canvas_graph_patch` targeting branchId=\"{}\".",
        new_branch.branch_id, params.from_seq, new_branch.branch_id
    );

    let session_title = format!("{} · {}", new_branch.title, new_branch.branch_id);
    let permission_mode = Some(
        settings
            .default_acp_permission_mode
            .to_acp_permission_mode(),
    );
    let parent_label = parent_session.as_ref().map(|ps| ps.title.clone());

    let spawned = match acp_pool
        .spawn_session_card(AcpSpawnParams {
            canvas_id: target_canvas_id.clone(),
            title: session_title,
            engine,
            cwd: resolved_cwd,
            initial_prompt: Some(truncated_context.clone()),
            system_prompt: Some(fork_system_prompt),
            permission_mode,
            auto_deliver_artifacts: None,
            model: None,
            parent_session_id: parent_session_id.clone(),
            parent_label,
        })
        .await
    {
        Ok(outcome) => outcome,
        Err(err) => {
            // Roll back empty branch metadata if spawning the ACP session failed (e.g. concurrency guardrail).
            let _ = store.delete_graph_branch(&canonical_artifact_id, &new_branch.branch_id);
            return Err(McpError::from(err));
        }
    };

    let _ = store.update_graph_branch_session(
        &canonical_artifact_id,
        &new_branch.branch_id,
        &spawned.session_id,
    );

    let updated_branch = store
        .get_graph_branch(&canonical_artifact_id, &new_branch.branch_id)?
        .unwrap_or(new_branch);

    let snapshot =
        store.get_graph_snapshot(&canonical_artifact_id, Some(&updated_branch.branch_id))?;
    let summary = read_existing_graph_summary(bus, &widget_id);
    let source_path = pkg
        .manifest
        .artifact
        .as_ref()
        .and_then(|a| a.source_path.as_deref());
    let next_state = build_graph_widget_state(
        &pkg.manifest.name,
        summary.as_deref(),
        source_path,
        &snapshot,
    );
    store.save_widget_state(&widget_id, &next_state, EventBus::now_ms())?;

    bus.publish(
        "hub.graph.patched",
        json!({
            "action": "forked",
            "widgetId": widget_id,
            "artifactId": canonical_artifact_id,
            "branchId": updated_branch.branch_id,
            "forkedFromBranch": updated_branch.forked_from_branch,
            "forkedFromSeq": updated_branch.forked_from_seq,
            "sessionId": spawned.session_id,
            "snapshot": snapshot,
            "state": next_state,
        }),
        "acp:artifact_graph_fork",
    );

    let session_record = store
        .get_acp_session(&spawned.session_id)?
        .ok_or_else(|| McpError::InvalidParams("spawned ACP session not persisted".into()))?;

    tracing::info!(
        artifact_id = %canonical_artifact_id,
        from_branch = %from_branch,
        from_seq = params.from_seq,
        new_branch = %updated_branch.branch_id,
        session_id = %session_record.session_id,
        "forked Living Graph artifact into new branch and ACP session"
    );

    Ok(GraphForkResult {
        ok: true,
        artifact_id: canonical_artifact_id,
        widget_id,
        branch: updated_branch,
        session: session_record,
        truncated_context,
    })
}

pub(super) fn graph_enum_hint() -> String {
    format!(
        "node.status: [{}] (default '{}'); edge.kind: [{}] (default '{}'); group.tone: [{}]; ops[].op: [{}]",
        GraphNodeStatus::ALL_STRS.join(" | "),
        GraphNodeStatus::Exploring.as_str(),
        GraphEdgeKind::ALL_STRS.join(" | "),
        GraphEdgeKind::LeadsTo.as_str(),
        GraphGroupTone::ALL_STRS.join(" | "),
        GraphOp::ALL_OP_NAMES.join(" | "),
    )
}

pub(super) fn graph_op_item_schema() -> Value {
    let op_enum = GraphOp::ALL_OP_NAMES;
    let status_enum = GraphNodeStatus::ALL_STRS;
    let edge_kind_enum = GraphEdgeKind::ALL_STRS;
    let group_tone_enum = GraphGroupTone::ALL_STRS;

    json!({
        "type": "object",
        "required": ["op"],
        "properties": {
            "op": {
                "type": "string",
                "enum": op_enum,
                "description": format!(
                    "Graph operation discriminator. Allowed values: {}.",
                    op_enum.join(", ")
                )
            },
            "id": {
                "type": "string",
                "description": "Identifier for upsert_group (required), add_node (required), update_node (required), or add_edge (optional deterministic default)."
            },
            "title": {
                "type": "string",
                "description": "Display title for upsert_group (required), add_node (required), mark_milestone (required), or update_node (optional)."
            },
            "tone": {
                "type": "string",
                "enum": group_tone_enum,
                "description": format!(
                    "Optional visual tone for upsert_group. Allowed values: {}.",
                    group_tone_enum.join(", ")
                )
            },
            "summary": {
                "type": "string",
                "description": "Optional summary text for add_node, update_node, or mark_milestone."
            },
            "status": {
                "type": "string",
                "enum": status_enum,
                "default": GraphNodeStatus::Exploring.as_str(),
                "description": format!(
                    "Node lifecycle status for add_node (defaults to '{}') or update_node. Allowed values: {}.",
                    GraphNodeStatus::Exploring.as_str(),
                    status_enum.join(", ")
                )
            },
            "groupId": {
                "type": "string",
                "description": "Optional group ID for add_node or update_node."
            },
            "evidence": {
                "type": "string",
                "description": "Optional supporting evidence text for add_node or update_node."
            },
            "fileRef": {
                "type": "string",
                "description": "Optional workspace file reference (e.g. 'src/main.rs:42') for add_node or update_node."
            },
            "url": {
                "type": "string",
                "description": "Optional http:// or https:// reference link for add_node or update_node."
            },
            "sessionId": {
                "type": "string",
                "description": "Optional ACP sessionId attribution for add_node."
            },
            "tags": {
                "type": "array",
                "items": { "type": "string" },
                "maxItems": MAX_GRAPH_TAGS,
                "description": "Optional deduplicated tags for add_node."
            },
            "reason": {
                "type": "string",
                "description": "Optional transition or rejection reason for update_node."
            },
            "from": {
                "type": "string",
                "description": "Source node ID for add_edge (required)."
            },
            "to": {
                "type": "string",
                "description": "Target node ID for add_edge (required; cannot self-loop)."
            },
            "kind": {
                "type": "string",
                "enum": edge_kind_enum,
                "description": format!(
                    "Directed relation kind for add_edge (required). Allowed values: {}.",
                    edge_kind_enum.join(", ")
                )
            },
            "label": {
                "type": "string",
                "description": "Optional short edge label for add_edge."
            }
        }
    })
}

pub(super) fn graph_content_object_schema() -> Value {
    let status_enum = GraphNodeStatus::ALL_STRS;
    let edge_kind_enum = GraphEdgeKind::ALL_STRS;
    let group_tone_enum = GraphGroupTone::ALL_STRS;

    json!({
        "type": "object",
        "description": "Structured object payload when kind is 'pr', 'rich', or 'graph'. For kind='graph', supports {} or initial { groups?, nodes?, edges?, milestones?, ops? }.",
        "properties": {
            "groups": {
                "type": "array",
                "description": "Initial Living Graph groups (kind='graph').",
                "items": {
                    "type": "object",
                    "required": ["id", "title"],
                    "properties": {
                        "id": { "type": "string" },
                        "title": { "type": "string" },
                        "tone": {
                            "type": "string",
                            "enum": group_tone_enum,
                            "description": format!(
                                "Optional group tone. Allowed values: {}.",
                                group_tone_enum.join(", ")
                            )
                        }
                    }
                }
            },
            "nodes": {
                "type": "array",
                "description": "Initial Living Graph nodes (kind='graph').",
                "items": {
                    "type": "object",
                    "required": ["id", "title"],
                    "properties": {
                        "id": { "type": "string" },
                        "title": { "type": "string" },
                        "summary": { "type": "string" },
                        "status": {
                            "type": "string",
                            "enum": status_enum,
                            "default": GraphNodeStatus::Exploring.as_str(),
                            "description": format!(
                                "Node status (defaults to '{}'). Allowed values: {}.",
                                GraphNodeStatus::Exploring.as_str(),
                                status_enum.join(", ")
                            )
                        },
                        "groupId": { "type": "string" },
                        "evidence": { "type": "string" },
                        "fileRef": { "type": "string" },
                        "url": { "type": "string" },
                        "sessionId": { "type": "string" },
                        "tags": {
                            "type": "array",
                            "items": { "type": "string" },
                            "maxItems": MAX_GRAPH_TAGS
                        }
                    }
                }
            },
            "edges": {
                "type": "array",
                "description": "Initial Living Graph edges (kind='graph').",
                "items": {
                    "type": "object",
                    "required": ["from", "to"],
                    "properties": {
                        "id": { "type": "string" },
                        "from": { "type": "string" },
                        "to": { "type": "string" },
                        "kind": {
                            "type": "string",
                            "enum": edge_kind_enum,
                            "default": GraphEdgeKind::LeadsTo.as_str(),
                            "description": format!(
                                "Directed edge kind (defaults to '{}'). Allowed values: {}.",
                                GraphEdgeKind::LeadsTo.as_str(),
                                edge_kind_enum.join(", ")
                            )
                        },
                        "label": { "type": "string" }
                    }
                }
            },
            "milestones": {
                "type": "array",
                "description": "Initial Living Graph milestones (kind='graph').",
                "items": {
                    "type": "object",
                    "required": ["title"],
                    "properties": {
                        "title": { "type": "string" },
                        "summary": { "type": "string" }
                    }
                }
            },
            "ops": {
                "type": "array",
                "maxItems": MAX_GRAPH_PATCH_OPS,
                "description": "Optional initial raw Living Graph operations (kind='graph').",
                "items": graph_op_item_schema()
            }
        }
    })
}

impl McpServer {
    pub(super) fn canvas_graph_patch_tool_definition() -> Value {
        let ops_description = format!(
            "Incremental graph operations. Each item must include `op` ({}): 'upsert_group' ({{ id, title, tone?: {} }}), 'add_node' ({{ id, title, summary?, status?: {} (default '{}'), groupId?, evidence?, fileRef?, url?, sessionId?, tags? }}), 'update_node' ({{ id, title?, summary?, status?: {}, groupId?, evidence?, fileRef?, url?, reason? }}), 'add_edge' ({{ id?, from, to, kind: {}, label? }}), or 'mark_milestone' ({{ title, summary? }}).",
            GraphOp::ALL_OP_NAMES.join(" | "),
            GraphGroupTone::ALL_STRS.join(" | "),
            GraphNodeStatus::ALL_STRS.join(" | "),
            GraphNodeStatus::Exploring.as_str(),
            GraphNodeStatus::ALL_STRS.join(" | "),
            GraphEdgeKind::ALL_STRS.join(" | "),
        );

        json!({
            "name": "canvas_graph_patch",
            "description": "Incrementally append low-token graph operations (upsert_group, add_node, update_node, add_edge, mark_milestone) to a Living Graph artifact card on a target branch (default 'main'). Persists each step to SQLite event storage and streams lightweight real-time updates to the canvas while keeping idle rendering at 0 FPS. Write user-facing display fields (group titles, node titles/summaries, edge labels, milestone text, timeline note) in the language explicitly requested by the user, or otherwise match the active app locale (see [Pulse Hub Context] or canvas_context.appLocale); keep code symbols, file paths, and commands verbatim.",
            "inputSchema": {
                "type": "object",
                "required": ["artifactId", "ops"],
                "properties": {
                    "artifactId": {
                        "type": "string",
                        "description": "Target Living Graph artifactId previously created via canvas_deliver(kind: 'graph')"
                    },
                    "branchId": {
                        "type": "string",
                        "description": "Optional target branch ID (defaults to 'main'; use the assigned fork-* branchId when continuing a forked branch)"
                    },
                    "sessionId": {
                        "type": "string",
                        "description": "Optional calling ACP sessionId for attribution"
                    },
                    "actor": {
                        "type": "string",
                        "description": "Optional concise actor display name (e.g. 'Claude Code', 'Codex')"
                    },
                    "note": {
                        "type": "string",
                        "description": "Optional concise step caption shown in the timeline replay bar"
                    },
                    "ops": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": MAX_GRAPH_PATCH_OPS,
                        "description": ops_description,
                        "items": graph_op_item_schema()
                    }
                }
            }
        })
    }

    pub(super) fn canvas_graph_read_tool_definition() -> Value {
        json!({
            "name": "canvas_graph_read",
            "description": "Read a deterministic projection of a Living Graph artifact for a specific branch (default 'main') and optional historical step cutoff `upToSeq` (strictly excluding steps > upToSeq), with optional raw operation history.",
            "inputSchema": {
                "type": "object",
                "required": ["artifactId"],
                "properties": {
                    "artifactId": {
                        "type": "string",
                        "description": "Target Living Graph artifactId"
                    },
                    "branchId": {
                        "type": "string",
                        "description": "Optional branch ID (defaults to 'main')"
                    },
                    "upToSeq": {
                        "type": "integer",
                        "minimum": 0,
                        "description": "Optional historical step sequence cutoff (strictly projects <= upToSeq)"
                    },
                    "includeHistory": {
                        "type": "boolean",
                        "default": false,
                        "description": "When true, includes the ordered list of GraphOpRecords up to upToSeq"
                    }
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
            .ok_or_else(|| McpError::InvalidParams("missing 'artifactId'".into()))?;

        let (canonical_artifact_id, pkg) =
            resolve_graph_artifact_widget(&self.bus, raw_artifact_id)?;
        let widget_id = pkg.manifest.id.clone();

        let branch_id = match args
            .get("branchId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(raw) => validate_graph_branch_id(raw)?,
            None => DEFAULT_GRAPH_BRANCH_ID.to_string(),
        };

        let session_id = args
            .get("sessionId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .or_else(|| caller.map(|c| c.session_id.clone()));

        let explicit_actor = args
            .get("actor")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);

        let actor = match explicit_actor {
            Some(a) => Some(a),
            None => match session_id.as_deref() {
                Some(sid) => self
                    .bus
                    .store()
                    .get_acp_session(sid)?
                    .map(|rec| rec.title)
                    .or_else(|| self.bus.acp_state().get_live_session(sid).map(|m| m.title)),
                None => None,
            },
        };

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

        let now_ms = EventBus::now_ms();
        let store = self.bus.store();
        let appended = store.append_graph_ops(
            &canonical_artifact_id,
            &branch_id,
            session_id.as_deref(),
            actor.as_deref(),
            note.as_deref(),
            &ops,
            now_ms,
        )?;

        let start_seq = appended.first().map_or(0, |r| r.seq);
        let end_seq = appended.last().map_or(0, |r| r.seq);

        let snapshot = store.get_graph_snapshot(&canonical_artifact_id, Some(&branch_id))?;
        let summary = read_existing_graph_summary(&self.bus, &widget_id);
        let source_path = pkg
            .manifest
            .artifact
            .as_ref()
            .and_then(|a| a.source_path.as_deref());
        let next_state = build_graph_widget_state(
            &pkg.manifest.name,
            summary.as_deref(),
            source_path,
            &snapshot,
        );
        store.save_widget_state(&widget_id, &next_state, now_ms)?;

        // Collect all nodes/edges/groups touched in this batch for live pulse highlight.
        let mut changed_node_ids = Vec::new();
        let mut changed_edge_ids = Vec::new();
        let mut changed_group_ids = Vec::new();
        for rec in &appended {
            match &rec.op {
                GraphOp::UpsertGroup { id, .. } => {
                    if !changed_group_ids.contains(id) {
                        changed_group_ids.push(id.clone());
                    }
                }
                GraphOp::AddNode { id, .. } | GraphOp::UpdateNode { id, .. } => {
                    if !changed_node_ids.contains(id) {
                        changed_node_ids.push(id.clone());
                    }
                }
                GraphOp::AddEdge {
                    id, from, to, kind, ..
                } => {
                    let eid = id
                        .clone()
                        .unwrap_or_else(|| widget_pkg::derive_graph_edge_id(from, to, *kind));
                    if !changed_edge_ids.contains(&eid) {
                        changed_edge_ids.push(eid);
                    }
                }
                GraphOp::MarkMilestone { .. } => {}
            }
        }

        self.bus.publish(
            "hub.graph.patched",
            json!({
                "action": "patched",
                "widgetId": widget_id,
                "artifactId": canonical_artifact_id,
                "branchId": branch_id,
                "startSeq": start_seq,
                "endSeq": end_seq,
                "totalSteps": snapshot.projection.total_steps,
                "changedNodeIds": changed_node_ids,
                "changedEdgeIds": changed_edge_ids,
                "changedGroupIds": changed_group_ids,
                "snapshot": snapshot,
                "state": next_state,
            }),
            "mcp:canvas_graph_patch",
        );

        tracing::info!(
            widget_id = %widget_id,
            artifact_id = %canonical_artifact_id,
            branch_id = %branch_id,
            start_seq,
            end_seq,
            ops_count = appended.len(),
            "patched Living Graph artifact via MCP"
        );

        Ok(json!({
            "ok": true,
            "widgetId": widget_id,
            "artifactId": canonical_artifact_id,
            "branchId": branch_id,
            "startSeq": start_seq,
            "endSeq": end_seq,
            "totalSteps": snapshot.projection.total_steps,
            "changedNodeIds": changed_node_ids,
            "changedEdgeIds": changed_edge_ids,
            "changedGroupIds": changed_group_ids,
        }))
    }

    pub(super) fn tool_canvas_graph_read(&self, args: Value) -> Result<Value, McpError> {
        let raw_artifact_id = args
            .get("artifactId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| McpError::InvalidParams("missing 'artifactId'".into()))?;

        let (canonical_artifact_id, pkg) =
            resolve_graph_artifact_widget(&self.bus, raw_artifact_id)?;
        let widget_id = pkg.manifest.id.clone();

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

        let store = self.bus.store();
        if store
            .get_graph_branch(&canonical_artifact_id, &branch_id)?
            .is_none()
        {
            return Err(McpError::InvalidParams(format!(
                "branch '{branch_id}' not found for graph artifact '{canonical_artifact_id}'"
            )));
        }

        let branches = store.list_graph_branches(&canonical_artifact_id)?;
        let projection =
            store.project_graph_at_step(&canonical_artifact_id, &branch_id, up_to_seq)?;

        let mut result = json!({
            "ok": true,
            "artifactId": canonical_artifact_id,
            "widgetId": widget_id,
            "branchId": branch_id,
            "branches": branches,
            "projection": projection,
        });

        if include_history {
            let ops =
                store.resolve_branch_lineage_ops(&canonical_artifact_id, &branch_id, up_to_seq)?;
            if let Some(obj) = result.as_object_mut() {
                obj.insert("ops".into(), serde_json::to_value(ops)?);
            }
        }

        Ok(result)
    }
}
