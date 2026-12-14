use crate::error::ContractError;
use crate::validation::contains_control_chars;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

pub const MAX_RICH_HISTORY_STEPS: usize = 120;
pub const MAX_RICH_NOTE_LEN: usize = 600;
const MAX_RICH_DIFF_DEPTH: usize = 16;

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RichStepMeta {
    pub seq: u64,
    pub ts: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default)]
    pub added_block_ids: Vec<String>,
    #[serde(default)]
    pub added_shape_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RichArtifactHistoryMeta {
    pub artifact_id: String,
    pub widget_id: String,
    pub total_steps: usize,
    pub min_seq: u64,
    pub latest_seq: u64,
    #[serde(default)]
    pub steps: Vec<RichStepMeta>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RichArtifactStepSnapshot {
    pub artifact_id: String,
    pub widget_id: String,
    pub seq: u64,
    pub ts: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default)]
    pub added_block_ids: Vec<String>,
    #[serde(default)]
    pub added_shape_ids: Vec<String>,
    pub state: Value,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RichStepDiff {
    pub added_block_ids: Vec<String>,
    pub added_shape_ids: Vec<String>,
}

pub fn sanitize_rich_step_note(raw: Option<&str>) -> Result<Option<String>, ContractError> {
    let Some(trimmed) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if trimmed.len() > MAX_RICH_NOTE_LEN || contains_control_chars(trimmed) {
        return Err(ContractError::InvalidManifest(format!(
            "rich step note exceeds {MAX_RICH_NOTE_LEN} chars or contains control characters"
        )));
    }
    Ok(Some(trimmed.to_string()))
}

struct CollectedRichState<'a> {
    blocks_by_id: HashMap<String, &'a Value>,
    sketch_shapes_by_block_key: HashMap<String, Vec<(String, &'a Value)>>,
    flow_nodes_by_block_key: HashMap<String, Vec<(String, &'a Value)>>,
}

#[derive(Default)]
struct AnonBlockCounters {
    sketch: usize,
    flow: usize,
}

fn collect_blocks_recursive<'a>(
    blocks: &'a [Value],
    depth: usize,
    anon: &mut AnonBlockCounters,
    out: &mut CollectedRichState<'a>,
) {
    if depth > MAX_RICH_DIFF_DEPTH {
        return;
    }

    for block in blocks {
        let Some(obj) = block.as_object() else {
            continue;
        };
        let block_id = obj
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);

        if let Some(ref id) = block_id {
            out.blocks_by_id.insert(id.clone(), block);
        }

        let raw_block_type = obj.get("type").and_then(Value::as_str).unwrap_or_default();
        let block_type = crate::flow::normalize_rich_block_type_alias(raw_block_type);
        match block_type {
            "sketch" => {
                let sketch_key = if let Some(ref id) = block_id {
                    format!("id:{id}")
                } else {
                    let idx = anon.sketch;
                    anon.sketch += 1;
                    format!("anon:{idx}")
                };
                let mut shapes_list = Vec::new();
                if let Some(shapes) = obj.get("shapes").and_then(Value::as_array) {
                    for (idx, shape) in shapes.iter().enumerate() {
                        let shape_id = shape
                            .as_object()
                            .and_then(|so| so.get("id"))
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(ToString::to_string)
                            .unwrap_or_else(|| format!("shape-{idx}"));
                        shapes_list.push((shape_id, shape));
                    }
                }
                out.sketch_shapes_by_block_key
                    .insert(sketch_key, shapes_list);
            }
            "flow" => {
                let flow_key = if let Some(ref id) = block_id {
                    format!("id:{id}")
                } else {
                    let idx = anon.flow;
                    anon.flow += 1;
                    format!("anon:{idx}")
                };
                let mut nodes_list = Vec::new();
                if let Some(nodes) = obj.get("nodes").and_then(Value::as_array) {
                    for (idx, node) in nodes.iter().enumerate() {
                        let node_id = node
                            .as_object()
                            .and_then(|no| no.get("id"))
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(ToString::to_string)
                            .unwrap_or_else(|| format!("node-{idx}"));
                        nodes_list.push((node_id, node));
                    }
                }
                out.flow_nodes_by_block_key.insert(flow_key, nodes_list);
            }
            "row" | "grid" => {
                for key in ["children", "blocks"] {
                    if let Some(arr) = obj.get(key).and_then(Value::as_array) {
                        collect_blocks_recursive(arr, depth + 1, anon, out);
                    }
                }
            }
            "tabs" => {
                if let Some(tabs) = obj.get("tabs").and_then(Value::as_array) {
                    for tab in tabs {
                        if let Some(tab_blocks) = tab
                            .as_object()
                            .and_then(|t| t.get("blocks"))
                            .and_then(Value::as_array)
                        {
                            collect_blocks_recursive(tab_blocks, depth + 1, anon, out);
                        }
                    }
                }
            }
            _ => {}
        }
    }
}

fn collect_rich_state<'a>(state: &'a Value) -> CollectedRichState<'a> {
    let mut out = CollectedRichState {
        blocks_by_id: HashMap::new(),
        sketch_shapes_by_block_key: HashMap::new(),
        flow_nodes_by_block_key: HashMap::new(),
    };
    let Some(blocks) = state.get("blocks").and_then(Value::as_array) else {
        return out;
    };
    let mut anon = AnonBlockCounters::default();
    collect_blocks_recursive(blocks, 0, &mut anon, &mut out);
    out
}

fn walk_diff_blocks(
    blocks: &[Value],
    depth: usize,
    anon: &mut AnonBlockCounters,
    prev: Option<&CollectedRichState<'_>>,
    seen_blocks: &mut HashSet<String>,
    seen_shapes: &mut HashSet<String>,
    diff: &mut RichStepDiff,
) {
    if depth > MAX_RICH_DIFF_DEPTH {
        return;
    }

    for block in blocks {
        let Some(obj) = block.as_object() else {
            continue;
        };
        let block_id = obj
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let raw_block_type = obj.get("type").and_then(Value::as_str).unwrap_or_default();
        let block_type = crate::flow::normalize_rich_block_type_alias(raw_block_type);
        let is_container = matches!(block_type, "row" | "grid" | "tabs");

        if let Some(ref id) = block_id {
            let changed = match prev.and_then(|p| p.blocks_by_id.get(id)) {
                None => true,
                Some(prev_val) => !is_container && *prev_val != block,
            };
            if changed && seen_blocks.insert(id.clone()) {
                diff.added_block_ids.push(id.clone());
            }
        }

        match block_type {
            "sketch" => {
                let sketch_key = if let Some(ref id) = block_id {
                    format!("id:{id}")
                } else {
                    let idx = anon.sketch;
                    anon.sketch += 1;
                    format!("anon:{idx}")
                };
                let prev_shape_map: HashMap<&str, &Value> = prev
                    .and_then(|p| p.sketch_shapes_by_block_key.get(&sketch_key))
                    .map(|list| {
                        list.iter()
                            .map(|(sid, sval)| (sid.as_str(), *sval))
                            .collect()
                    })
                    .unwrap_or_default();

                if let Some(shapes) = obj.get("shapes").and_then(Value::as_array) {
                    for (idx, shape) in shapes.iter().enumerate() {
                        let shape_id = shape
                            .as_object()
                            .and_then(|so| so.get("id"))
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(ToString::to_string)
                            .unwrap_or_else(|| format!("shape-{idx}"));

                        let shape_changed = match prev_shape_map.get(shape_id.as_str()) {
                            None => true,
                            Some(prev_shape) => *prev_shape != shape,
                        };
                        if shape_changed && seen_shapes.insert(shape_id.clone()) {
                            diff.added_shape_ids.push(shape_id);
                        }
                    }
                }
            }
            "flow" => {
                let flow_key = if let Some(ref id) = block_id {
                    format!("id:{id}")
                } else {
                    let idx = anon.flow;
                    anon.flow += 1;
                    format!("anon:{idx}")
                };
                let prev_node_map: HashMap<&str, &Value> = prev
                    .and_then(|p| p.flow_nodes_by_block_key.get(&flow_key))
                    .map(|list| {
                        list.iter()
                            .map(|(nid, nval)| (nid.as_str(), *nval))
                            .collect()
                    })
                    .unwrap_or_default();

                if let Some(nodes) = obj.get("nodes").and_then(Value::as_array) {
                    for (idx, node) in nodes.iter().enumerate() {
                        let node_id = node
                            .as_object()
                            .and_then(|no| no.get("id"))
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(ToString::to_string)
                            .unwrap_or_else(|| format!("node-{idx}"));

                        let node_changed = match prev_node_map.get(node_id.as_str()) {
                            None => true,
                            Some(prev_node) => *prev_node != node,
                        };
                        if node_changed && seen_shapes.insert(node_id.clone()) {
                            diff.added_shape_ids.push(node_id);
                        }
                    }
                }
            }
            "row" | "grid" => {
                for key in ["children", "blocks"] {
                    if let Some(arr) = obj.get(key).and_then(Value::as_array) {
                        walk_diff_blocks(
                            arr,
                            depth + 1,
                            anon,
                            prev,
                            seen_blocks,
                            seen_shapes,
                            diff,
                        );
                    }
                }
            }
            "tabs" => {
                if let Some(tabs) = obj.get("tabs").and_then(Value::as_array) {
                    for tab in tabs {
                        if let Some(tab_blocks) = tab
                            .as_object()
                            .and_then(|t| t.get("blocks"))
                            .and_then(Value::as_array)
                        {
                            walk_diff_blocks(
                                tab_blocks,
                                depth + 1,
                                anon,
                                prev,
                                seen_blocks,
                                seen_shapes,
                                diff,
                            );
                        }
                    }
                }
            }
            _ => {}
        }
    }
}

/// Compute newly added or modified `blockIds`, `sketch` `shapeIds`, and `flow` `nodeIds` relative to `prev_state`.
pub fn compute_rich_step_diff(prev_state: Option<&Value>, next_state: &Value) -> RichStepDiff {
    let mut diff = RichStepDiff::default();
    let Some(next_blocks) = next_state.get("blocks").and_then(Value::as_array) else {
        return diff;
    };

    let prev_collected = prev_state.map(collect_rich_state);
    let mut anon = AnonBlockCounters::default();
    let mut seen_blocks = HashSet::new();
    let mut seen_shapes = HashSet::new();
    walk_diff_blocks(
        next_blocks,
        0,
        &mut anon,
        prev_collected.as_ref(),
        &mut seen_blocks,
        &mut seen_shapes,
        &mut diff,
    );
    diff
}
