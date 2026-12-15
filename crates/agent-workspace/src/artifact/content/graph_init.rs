use crate::artifact::error::ArtifactServiceError;
use hub_contracts::blocks::RichBlock;
use hub_contracts::graph::{validate_graph_ops_batch, GraphEdgeKind, GraphNodeStatus, GraphOp};
use serde_json::Value;

/// Convert initial `canvas_deliver(kind: "graph", content)` payload into validated `GraphOp`s.
/// Supports empty `{}` as well as `{ groups?, nodes?, edges?, milestones?, ops? }`.
pub fn parse_initial_graph_ops(content: &Value) -> Result<Vec<GraphOp>, ArtifactServiceError> {
    if content.is_null() {
        return Ok(Vec::new());
    }
    let obj = content.as_object().ok_or_else(|| {
        ArtifactServiceError::InvalidInput(
            r#"content for kind 'graph' must be an object (may be {} or contain groups/nodes/edges/milestones/ops). Minimal valid example: {"nodes":[{"id":"n1","title":"Root","status":"exploring"}]}"#
                .into(),
        )
    })?;

    let mut ops: Vec<GraphOp> = Vec::new();

    if let Some(groups) = obj.get("groups") {
        let arr = groups.as_array().ok_or_else(|| {
            ArtifactServiceError::InvalidInput("graph content.groups must be an array".into())
        })?;
        for item in arr {
            let rec = item.as_object().ok_or_else(|| {
                ArtifactServiceError::InvalidInput(
                    "each graph group entry must be an object".into(),
                )
            })?;
            let id = rec
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| {
                    ArtifactServiceError::InvalidInput("graph group missing 'id'".into())
                })?
                .to_string();
            let title = rec
                .get("title")
                .and_then(Value::as_str)
                .ok_or_else(|| {
                    ArtifactServiceError::InvalidInput("graph group missing 'title'".into())
                })?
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
            ArtifactServiceError::InvalidInput("graph content.nodes must be an array".into())
        })?;
        for item in arr {
            let rec = item.as_object().ok_or_else(|| {
                ArtifactServiceError::InvalidInput("each graph node entry must be an object".into())
            })?;
            let id = rec
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| {
                    ArtifactServiceError::InvalidInput("graph node missing 'id'".into())
                })?
                .to_string();
            let title = rec
                .get("title")
                .and_then(Value::as_str)
                .ok_or_else(|| {
                    ArtifactServiceError::InvalidInput("graph node missing 'title'".into())
                })?
                .to_string();
            let status: GraphNodeStatus = match rec.get("status") {
                None | Some(Value::Null) => GraphNodeStatus::Exploring,
                Some(val) => serde_json::from_value(val.clone()).map_err(|e| {
                    ArtifactServiceError::InvalidInput(format!("invalid graph node status: {e}"))
                })?,
            };
            let tags: Vec<String> = match rec.get("tags") {
                None | Some(Value::Null) => Vec::new(),
                Some(val) => serde_json::from_value(val.clone()).map_err(|e| {
                    ArtifactServiceError::InvalidInput(format!("invalid graph node tags: {e}"))
                })?,
            };
            let blocks: Vec<RichBlock> = match rec.get("blocks") {
                None | Some(Value::Null) => Vec::new(),
                Some(val) => serde_json::from_value(val.clone()).map_err(|e| {
                    ArtifactServiceError::InvalidInput(format!("invalid graph node blocks: {e}"))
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
                blocks,
            });
        }
    }

    if let Some(edges) = obj.get("edges") {
        let arr = edges.as_array().ok_or_else(|| {
            ArtifactServiceError::InvalidInput("graph content.edges must be an array".into())
        })?;
        for item in arr {
            let rec = item.as_object().ok_or_else(|| {
                ArtifactServiceError::InvalidInput("each graph edge entry must be an object".into())
            })?;
            let id = rec
                .get("id")
                .and_then(Value::as_str)
                .map(ToString::to_string);
            let from = rec
                .get("from")
                .and_then(Value::as_str)
                .ok_or_else(|| {
                    ArtifactServiceError::InvalidInput("graph edge missing 'from'".into())
                })?
                .to_string();
            let to = rec
                .get("to")
                .and_then(Value::as_str)
                .ok_or_else(|| {
                    ArtifactServiceError::InvalidInput("graph edge missing 'to'".into())
                })?
                .to_string();
            let kind: GraphEdgeKind = match rec.get("kind") {
                Some(val) => serde_json::from_value(val.clone()).map_err(|e| {
                    ArtifactServiceError::InvalidInput(format!("invalid graph edge kind: {e}"))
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
            ArtifactServiceError::InvalidInput("graph content.milestones must be an array".into())
        })?;
        for item in arr {
            let rec = item.as_object().ok_or_else(|| {
                ArtifactServiceError::InvalidInput(
                    "each graph milestone entry must be an object".into(),
                )
            })?;
            let title = rec
                .get("title")
                .and_then(Value::as_str)
                .ok_or_else(|| {
                    ArtifactServiceError::InvalidInput("graph milestone missing 'title'".into())
                })?
                .to_string();
            let summary = rec
                .get("summary")
                .and_then(Value::as_str)
                .map(ToString::to_string);
            ops.push(GraphOp::MarkMilestone { title, summary });
        }
    }

    if let Some(raw_ops) = obj.get("ops") {
        let arr = raw_ops.as_array().ok_or_else(|| {
            ArtifactServiceError::InvalidInput("graph content.ops must be an array".into())
        })?;
        for item in arr {
            let parsed: GraphOp = serde_json::from_value(item.clone()).map_err(|e| {
                ArtifactServiceError::InvalidInput(format!("invalid graph op: {e}"))
            })?;
            ops.push(parsed);
        }
    }

    if ops.is_empty() {
        return Ok(Vec::new());
    }
    Ok(validate_graph_ops_batch(&ops)?)
}
