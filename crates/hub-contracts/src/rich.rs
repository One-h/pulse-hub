use crate::error::ContractError;
use crate::validation::contains_control_chars;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

use crate::blocks::RichBlock;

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

enum CollectedItem {
    Shape(crate::blocks::RichSketchShape),
    FlowNode(crate::blocks::RichFlowNode),
}

struct CollectedRichState {
    blocks_by_id: HashMap<String, RichBlock>,
    sketch_shapes_by_block_key: HashMap<String, Vec<(String, CollectedItem)>>,
    flow_nodes_by_block_key: HashMap<String, Vec<(String, CollectedItem)>>,
}

#[derive(Default)]
struct AnonBlockCounters {
    sketch: usize,
    flow: usize,
}

fn parse_blocks_from_state(state: &Value) -> Vec<RichBlock> {
    let Some(arr) = state.get("blocks").and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|item| serde_json::from_value::<RichBlock>(item.clone()).ok())
        .collect()
}

fn collect_blocks_recursive(
    blocks: &[RichBlock],
    depth: usize,
    anon: &mut AnonBlockCounters,
    out: &mut CollectedRichState,
) {
    if depth > MAX_RICH_DIFF_DEPTH {
        return;
    }

    for block in blocks {
        let block_id = block.id().map(ToString::to_string);
        if let Some(ref id) = block_id {
            out.blocks_by_id.insert(id.clone(), block.clone());
        }

        match block {
            RichBlock::Sketch(sketch) => {
                let sketch_key = if let Some(ref id) = block_id {
                    format!("id:{id}")
                } else {
                    let idx = anon.sketch;
                    anon.sketch += 1;
                    format!("anon:{idx}")
                };
                let mut shapes_list = Vec::with_capacity(sketch.shapes.len());
                for (idx, shape) in sketch.shapes.iter().enumerate() {
                    let trimmed = shape.id.trim();
                    let shape_id = if trimmed.is_empty() {
                        format!("shape-{idx}")
                    } else {
                        trimmed.to_string()
                    };
                    shapes_list.push((shape_id, CollectedItem::Shape(shape.clone())));
                }
                out.sketch_shapes_by_block_key
                    .insert(sketch_key, shapes_list);
            }
            RichBlock::Flow(flow) => {
                let flow_key = if let Some(ref id) = block_id {
                    format!("id:{id}")
                } else {
                    let idx = anon.flow;
                    anon.flow += 1;
                    format!("anon:{idx}")
                };
                let mut nodes_list = Vec::with_capacity(flow.nodes.len());
                for (idx, node) in flow.nodes.iter().enumerate() {
                    let trimmed = node.id.trim();
                    let node_id = if trimmed.is_empty() {
                        format!("node-{idx}")
                    } else {
                        trimmed.to_string()
                    };
                    nodes_list.push((node_id, CollectedItem::FlowNode(node.clone())));
                }
                out.flow_nodes_by_block_key.insert(flow_key, nodes_list);
            }
            RichBlock::Row(row) => {
                collect_blocks_recursive(&row.children, depth + 1, anon, out);
            }
            RichBlock::Grid(grid) => {
                collect_blocks_recursive(&grid.children, depth + 1, anon, out);
            }
            RichBlock::Tabs(tabs) => {
                for tab in &tabs.tabs {
                    collect_blocks_recursive(&tab.blocks, depth + 1, anon, out);
                }
            }
            _ => {}
        }
    }
}

fn collect_rich_state(state: &Value) -> CollectedRichState {
    let mut out = CollectedRichState {
        blocks_by_id: HashMap::new(),
        sketch_shapes_by_block_key: HashMap::new(),
        flow_nodes_by_block_key: HashMap::new(),
    };
    let blocks = parse_blocks_from_state(state);
    let mut anon = AnonBlockCounters::default();
    collect_blocks_recursive(&blocks, 0, &mut anon, &mut out);
    out
}

fn walk_diff_blocks(
    blocks: &[RichBlock],
    depth: usize,
    anon: &mut AnonBlockCounters,
    prev: Option<&CollectedRichState>,
    seen_blocks: &mut HashSet<String>,
    seen_shapes: &mut HashSet<String>,
    diff: &mut RichStepDiff,
) {
    if depth > MAX_RICH_DIFF_DEPTH {
        return;
    }

    for block in blocks {
        let block_id = block.id().map(ToString::to_string);
        let is_container = block.is_container();

        if let Some(ref id) = block_id {
            let changed = match prev.and_then(|p| p.blocks_by_id.get(id)) {
                None => true,
                Some(prev_val) => !is_container && prev_val != block,
            };
            if changed && seen_blocks.insert(id.clone()) {
                diff.added_block_ids.push(id.clone());
            }
        }

        match block {
            RichBlock::Sketch(sketch) => {
                let sketch_key = if let Some(ref id) = block_id {
                    format!("id:{id}")
                } else {
                    let idx = anon.sketch;
                    anon.sketch += 1;
                    format!("anon:{idx}")
                };
                let prev_shape_map: HashMap<&str, &crate::blocks::RichSketchShape> = prev
                    .and_then(|p| p.sketch_shapes_by_block_key.get(&sketch_key))
                    .map(|list| {
                        list.iter()
                            .filter_map(|(sid, item)| match item {
                                CollectedItem::Shape(s) => Some((sid.as_str(), s)),
                                _ => None,
                            })
                            .collect()
                    })
                    .unwrap_or_default();

                for (idx, shape) in sketch.shapes.iter().enumerate() {
                    let trimmed = shape.id.trim();
                    let shape_id = if trimmed.is_empty() {
                        format!("shape-{idx}")
                    } else {
                        trimmed.to_string()
                    };
                    let shape_changed = match prev_shape_map.get(shape_id.as_str()) {
                        None => true,
                        Some(prev_shape) => *prev_shape != shape,
                    };
                    if shape_changed && seen_shapes.insert(shape_id.clone()) {
                        diff.added_shape_ids.push(shape_id);
                    }
                }
            }
            RichBlock::Flow(flow) => {
                let flow_key = if let Some(ref id) = block_id {
                    format!("id:{id}")
                } else {
                    let idx = anon.flow;
                    anon.flow += 1;
                    format!("anon:{idx}")
                };
                let prev_node_map: HashMap<&str, &crate::blocks::RichFlowNode> = prev
                    .and_then(|p| p.flow_nodes_by_block_key.get(&flow_key))
                    .map(|list| {
                        list.iter()
                            .filter_map(|(nid, item)| match item {
                                CollectedItem::FlowNode(n) => Some((nid.as_str(), n)),
                                _ => None,
                            })
                            .collect()
                    })
                    .unwrap_or_default();

                for (idx, node) in flow.nodes.iter().enumerate() {
                    let trimmed = node.id.trim();
                    let node_id = if trimmed.is_empty() {
                        format!("node-{idx}")
                    } else {
                        trimmed.to_string()
                    };
                    let node_changed = match prev_node_map.get(node_id.as_str()) {
                        None => true,
                        Some(prev_node) => *prev_node != node,
                    };
                    if node_changed && seen_shapes.insert(node_id.clone()) {
                        diff.added_shape_ids.push(node_id);
                    }
                }
            }
            RichBlock::Row(row) => {
                walk_diff_blocks(
                    &row.children,
                    depth + 1,
                    anon,
                    prev,
                    seen_blocks,
                    seen_shapes,
                    diff,
                );
            }
            RichBlock::Grid(grid) => {
                walk_diff_blocks(
                    &grid.children,
                    depth + 1,
                    anon,
                    prev,
                    seen_blocks,
                    seen_shapes,
                    diff,
                );
            }
            RichBlock::Tabs(tabs) => {
                for tab in &tabs.tabs {
                    walk_diff_blocks(
                        &tab.blocks,
                        depth + 1,
                        anon,
                        prev,
                        seen_blocks,
                        seen_shapes,
                        diff,
                    );
                }
            }
            _ => {}
        }
    }
}

/// Compute newly added or modified `blockIds`, `sketch` `shapeIds`, and `flow` `nodeIds` relative to `prev_state`.
pub fn compute_rich_step_diff(prev_state: Option<&Value>, next_state: &Value) -> RichStepDiff {
    let mut diff = RichStepDiff::default();
    let next_blocks = parse_blocks_from_state(next_state);
    if next_blocks.is_empty() {
        return diff;
    }

    let prev_collected = prev_state.map(collect_rich_state);
    let mut anon = AnonBlockCounters::default();
    let mut seen_blocks = HashSet::new();
    let mut seen_shapes = HashSet::new();
    walk_diff_blocks(
        &next_blocks,
        0,
        &mut anon,
        prev_collected.as_ref(),
        &mut seen_blocks,
        &mut seen_shapes,
        &mut diff,
    );
    diff
}
