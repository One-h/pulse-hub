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

fn non_empty_trimmed_str(val: Option<&Value>) -> Option<String> {
    val.and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

fn coerce_rich_bool(val: Option<&Value>) -> Option<bool> {
    let val = val?;
    if let Some(b) = val.as_bool() {
        return Some(b);
    }
    if let Some(n) = val.as_i64() {
        return Some(n != 0);
    }
    if let Some(s) = val.as_str() {
        return match s.trim().to_ascii_lowercase().as_str() {
            "true" | "1" | "yes" => Some(true),
            "false" | "0" | "no" | "" => Some(false),
            _ => None,
        };
    }
    None
}

pub fn normalize_rich_tone_alias(raw: &str) -> Option<&'static str> {
    let s = raw.trim().to_ascii_lowercase();
    if matches!(
        s.as_str(),
        "danger" | "error" | "critical" | "failed" | "fail" | "alert" | "down"
    ) {
        return Some("danger");
    }
    if matches!(s.as_str(), "warning" | "warn" | "degraded" | "pending") || s.contains("dirty") {
        return Some("warning");
    }
    if matches!(
        s.as_str(),
        "accent" | "info" | "active" | "running" | "untracked"
    ) {
        return Some("accent");
    }
    if matches!(
        s.as_str(),
        "muted" | "no-repo" | "offline" | "idle" | "debug" | "unknown" | "disabled"
    ) {
        return Some("muted");
    }
    if matches!(
        s.as_str(),
        "success" | "ok" | "healthy" | "clean" | "passed" | "pass" | "up" | "online" | "ready"
    ) {
        return Some("success");
    }
    None
}

/// Tolerantly normalize `table.columns` entries:
/// - Non-empty strings map to `{ key, label }`.
/// - Objects backfill `label` from `title` or `key`, and `key` from `label`/`title`.
pub fn normalize_rich_table_columns(columns: &mut Vec<Value>) {
    let mut normalized = Vec::with_capacity(columns.len());
    for col in columns.drain(..) {
        match col {
            Value::String(raw) => {
                let trimmed = raw.trim();
                if !trimmed.is_empty() {
                    normalized.push(serde_json::json!({
                        "key": trimmed,
                        "label": trimmed,
                    }));
                }
            }
            Value::Object(mut rec) => {
                let key_opt = non_empty_trimmed_str(rec.get("key"));
                let label_opt = non_empty_trimmed_str(rec.get("label"))
                    .or_else(|| non_empty_trimmed_str(rec.get("title")));
                match (key_opt, label_opt) {
                    (Some(k), None) => {
                        rec.insert("label".into(), Value::String(k));
                    }
                    (None, Some(l)) => {
                        rec.insert("key".into(), Value::String(l.clone()));
                        rec.insert("label".into(), Value::String(l));
                    }
                    (Some(_), Some(l)) => {
                        if non_empty_trimmed_str(rec.get("label")).is_none() {
                            rec.insert("label".into(), Value::String(l));
                        }
                    }
                    (None, None) => {}
                }
                normalized.push(Value::Object(rec));
            }
            other => normalized.push(other),
        }
    }
    *columns = normalized;
}

/// Tolerantly normalize `checklist.items`:
/// - Label priority: `label` -> `text` -> `title` (string items also accepted).
/// - Checked priority: `checked` -> `done` (coerced to boolean).
pub fn normalize_rich_checklist_block(block: &mut Value) {
    let Some(obj) = block.as_object_mut() else {
        return;
    };
    let Some(items) = obj.get_mut("items").and_then(Value::as_array_mut) else {
        return;
    };
    let mut normalized = Vec::with_capacity(items.len());
    for item in items.drain(..) {
        match item {
            Value::String(raw) => {
                let trimmed = raw.trim();
                if !trimmed.is_empty() {
                    normalized.push(serde_json::json!({
                        "label": trimmed,
                        "checked": false,
                    }));
                }
            }
            Value::Object(mut rec) => {
                let Some(label) = non_empty_trimmed_str(rec.get("label"))
                    .or_else(|| non_empty_trimmed_str(rec.get("text")))
                    .or_else(|| non_empty_trimmed_str(rec.get("title")))
                else {
                    continue;
                };
                rec.insert("label".into(), Value::String(label));
                let checked = coerce_rich_bool(rec.get("checked"))
                    .or_else(|| coerce_rich_bool(rec.get("done")))
                    .unwrap_or(false);
                rec.insert("checked".into(), Value::Bool(checked));
                normalized.push(Value::Object(rec));
            }
            _ => {}
        }
    }
    *items = normalized;
}

/// Tolerantly normalize `kpi` blocks (including grouped `items: [...]` and tone aliases).
pub fn normalize_rich_kpi_block(block: &mut Value) {
    let Some(obj) = block.as_object_mut() else {
        return;
    };
    if non_empty_trimmed_str(obj.get("label")).is_none() {
        if let Some(title) = non_empty_trimmed_str(obj.get("title")) {
            obj.insert("label".into(), Value::String(title));
        }
    }
    if let Some(raw_tone) = obj.get("tone").and_then(Value::as_str) {
        if let Some(canonical) = normalize_rich_tone_alias(raw_tone) {
            obj.insert("tone".into(), Value::String(canonical.into()));
        }
    }
    if let Some(raw_delta_tone) = obj.get("deltaTone").and_then(Value::as_str) {
        if let Some(canonical) = normalize_rich_tone_alias(raw_delta_tone) {
            obj.insert("deltaTone".into(), Value::String(canonical.into()));
        }
    }
    if let Some(cols) = obj.get("columns").and_then(Value::as_i64) {
        obj.insert("columns".into(), Value::Number(cols.clamp(1, 4).into()));
    }
    let Some(items) = obj.get_mut("items").and_then(Value::as_array_mut) else {
        return;
    };
    for item in items.iter_mut() {
        let Some(rec) = item.as_object_mut() else {
            continue;
        };
        if non_empty_trimmed_str(rec.get("label")).is_none() {
            if let Some(title) = non_empty_trimmed_str(rec.get("title")) {
                rec.insert("label".into(), Value::String(title));
            }
        }
        if let Some(raw_tone) = rec.get("tone").and_then(Value::as_str) {
            if let Some(canonical) = normalize_rich_tone_alias(raw_tone) {
                rec.insert("tone".into(), Value::String(canonical.into()));
            }
        }
        if let Some(raw_delta_tone) = rec.get("deltaTone").and_then(Value::as_str) {
            if let Some(canonical) = normalize_rich_tone_alias(raw_delta_tone) {
                rec.insert("deltaTone".into(), Value::String(canonical.into()));
            }
        }
    }
}

/// Normalize tolerant aliases on leaf rich blocks (`table`, `checklist`, `kpi`, `callout`)
/// on write so newly persisted rich cards and graph nodes use canonical field shapes.
pub fn normalize_rich_block_fields(block: &mut Value) {
    let block_type = block
        .as_object()
        .and_then(|o| o.get("type"))
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    match block_type.as_str() {
        "table" => {
            if let Some(cols) = block
                .as_object_mut()
                .and_then(|o| o.get_mut("columns"))
                .and_then(Value::as_array_mut)
            {
                normalize_rich_table_columns(cols);
            }
        }
        "checklist" => normalize_rich_checklist_block(block),
        "kpi" => normalize_rich_kpi_block(block),
        "callout" => crate::graph::normalize_callout_block(block),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn normalizes_table_columns_strings_and_title_fallback() {
        let mut block = json!({
            "type": "table",
            "columns": ["需求", { "title": "当前阶段" }, { "key": "owner" }],
            "rows": [["REQ-000036", "draft_plan: pending", "alice"]]
        });
        normalize_rich_block_fields(&mut block);
        assert_eq!(
            block["columns"],
            json!([
                { "key": "需求", "label": "需求" },
                { "key": "当前阶段", "label": "当前阶段", "title": "当前阶段" },
                { "key": "owner", "label": "owner" }
            ])
        );
    }

    #[test]
    fn normalizes_checklist_text_title_and_done_aliases() {
        let mut block = json!({
            "type": "checklist",
            "items": [
                { "checked": true, "text": "REQ-000036 已确认" },
                { "done": true, "title": "REQ-000037 已上线" },
                { "done": false, "label": "待补充回归" }
            ]
        });
        normalize_rich_block_fields(&mut block);
        assert_eq!(block["items"][0]["label"], json!("REQ-000036 已确认"));
        assert_eq!(block["items"][0]["checked"], json!(true));
        assert_eq!(block["items"][1]["label"], json!("REQ-000037 已上线"));
        assert_eq!(block["items"][1]["checked"], json!(true));
        assert_eq!(block["items"][2]["label"], json!("待补充回归"));
        assert_eq!(block["items"][2]["checked"], json!(false));
    }

    #[test]
    fn normalizes_kpi_items_and_tone_aliases() {
        let mut block = json!({
            "type": "kpi",
            "title": "状态汇总",
            "columns": 2,
            "items": [
                { "label": "REQ-000036", "value": "未开发", "tone": "warning" },
                { "title": "REQ-000037", "value": "V1已上main", "tone": "info" },
                { "label": "健康度", "value": "OK", "tone": "ok" }
            ]
        });
        normalize_rich_block_fields(&mut block);
        assert_eq!(block["label"], json!("状态汇总"));
        assert_eq!(block["columns"], json!(2));
        assert_eq!(block["items"][0]["tone"], json!("warning"));
        assert_eq!(block["items"][1]["label"], json!("REQ-000037"));
        assert_eq!(block["items"][1]["tone"], json!("accent"));
        assert_eq!(block["items"][2]["tone"], json!("success"));
    }
}
