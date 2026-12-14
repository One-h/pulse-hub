use super::state::validate_block_faded;
use super::{MAX_RICH_BLOCK_NORMALIZE_DEPTH, RICH_BLOCK_TYPES};
use crate::artifact::error::ArtifactServiceError;
use hub_contracts::validation::contains_control_chars;
use serde_json::{Map, Value};
use std::collections::HashSet;

const MAX_BLOCK_TRAVERSAL_DEPTH: usize = 8;

pub fn collect_used_block_ids_recursive(
    blocks: &[Value],
    depth: usize,
    used: &mut HashSet<String>,
) {
    if depth >= MAX_RICH_BLOCK_NORMALIZE_DEPTH {
        return;
    }
    for block in blocks {
        let Some(obj) = block.as_object() else {
            continue;
        };
        if let Some(id) = obj
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            used.insert(id.to_string());
        }
        for key in ["children", "blocks"] {
            if let Some(arr) = obj.get(key).and_then(Value::as_array) {
                collect_used_block_ids_recursive(arr, depth + 1, used);
            }
        }
        if let Some(tabs) = obj.get("tabs").and_then(Value::as_array) {
            for tab in tabs {
                if let Some(tab_blocks) = tab
                    .as_object()
                    .and_then(|t| t.get("blocks"))
                    .and_then(Value::as_array)
                {
                    collect_used_block_ids_recursive(tab_blocks, depth + 1, used);
                }
            }
        }
    }
}

fn next_deterministic_sketch_id(used: &mut HashSet<String>, next_num: &mut usize) -> String {
    if !used.contains("sketch-main") {
        let id = "sketch-main".to_string();
        used.insert(id.clone());
        return id;
    }
    loop {
        let candidate = format!("sketch-{}", *next_num);
        *next_num += 1;
        if used.insert(candidate.clone()) {
            return candidate;
        }
    }
}

fn next_deterministic_flow_id(used: &mut HashSet<String>) -> String {
    if !used.contains("flow-main") {
        let id = "flow-main".to_string();
        used.insert(id.clone());
        return id;
    }
    let mut n = 2usize;
    loop {
        let candidate = format!("flow-{n}");
        n += 1;
        if used.insert(candidate.clone()) {
            return candidate;
        }
    }
}

pub fn assign_missing_sketch_ids_recursive(
    blocks: &mut [Value],
    depth: usize,
    used: &mut HashSet<String>,
    next_num: &mut usize,
) {
    if depth >= MAX_RICH_BLOCK_NORMALIZE_DEPTH {
        return;
    }
    for block in blocks.iter_mut() {
        let Some(obj) = block.as_object_mut() else {
            continue;
        };
        let raw_type = obj.get("type").and_then(Value::as_str).unwrap_or_default();
        let block_type = hub_contracts::flow::normalize_rich_block_type_alias(raw_type);
        if block_type == "sketch" {
            let has_id = obj
                .get("id")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty());
            if !has_id {
                let assigned = next_deterministic_sketch_id(used, next_num);
                obj.insert("id".into(), Value::String(assigned));
            }
            continue;
        }
        if block_type == "flow" {
            let has_id = obj
                .get("id")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty());
            if !has_id {
                let assigned = next_deterministic_flow_id(used);
                obj.insert("id".into(), Value::String(assigned));
            }
            continue;
        }
        for key in ["children", "blocks"] {
            if let Some(arr) = obj.get_mut(key).and_then(Value::as_array_mut) {
                assign_missing_sketch_ids_recursive(arr, depth + 1, used, next_num);
            }
        }
        if let Some(tabs) = obj.get_mut("tabs").and_then(Value::as_array_mut) {
            for tab in tabs.iter_mut() {
                if let Some(tab_blocks) = tab
                    .as_object_mut()
                    .and_then(|t| t.get_mut("blocks"))
                    .and_then(Value::as_array_mut)
                {
                    assign_missing_sketch_ids_recursive(tab_blocks, depth + 1, used, next_num);
                }
            }
        }
    }
}

pub fn assign_missing_sketch_block_ids(blocks: &mut [Value]) {
    let mut used = HashSet::new();
    collect_used_block_ids_recursive(blocks, 0, &mut used);
    let mut next_num = 2usize;
    assign_missing_sketch_ids_recursive(blocks, 0, &mut used, &mut next_num);
}

pub fn collect_sketch_block_ids(blocks: &[Value]) -> Vec<String> {
    fn walk(items: &[Value], depth: usize, out: &mut Vec<String>) {
        if depth >= MAX_RICH_BLOCK_NORMALIZE_DEPTH {
            return;
        }
        for block in items {
            let Some(obj) = block.as_object() else {
                continue;
            };
            if obj.get("type").and_then(Value::as_str) == Some("sketch") {
                if let Some(id) = obj
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    if !out.iter().any(|existing| existing == id) {
                        out.push(id.to_string());
                    }
                }
                continue;
            }
            for key in ["children", "blocks"] {
                if let Some(arr) = obj.get(key).and_then(Value::as_array) {
                    walk(arr, depth + 1, out);
                }
            }
            if let Some(tabs) = obj.get("tabs").and_then(Value::as_array) {
                for tab in tabs {
                    if let Some(tab_blocks) = tab
                        .as_object()
                        .and_then(|t| t.get("blocks"))
                        .and_then(Value::as_array)
                    {
                        walk(tab_blocks, depth + 1, out);
                    }
                }
            }
        }
    }
    let mut out = Vec::new();
    walk(blocks, 0, &mut out);
    out
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowBlockSummary {
    pub block_id: String,
    pub node_ids: Vec<String>,
}

pub fn collect_flow_block_summaries(blocks: &[Value]) -> Vec<FlowBlockSummary> {
    fn walk(items: &[Value], depth: usize, out: &mut Vec<FlowBlockSummary>) {
        if depth >= MAX_RICH_BLOCK_NORMALIZE_DEPTH {
            return;
        }
        for block in items {
            let Some(obj) = block.as_object() else {
                continue;
            };
            let raw_type = obj.get("type").and_then(Value::as_str).unwrap_or_default();
            if hub_contracts::flow::normalize_rich_block_type_alias(raw_type) == "flow" {
                if let Some(id) = obj
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    let node_ids: Vec<String> = obj
                        .get("nodes")
                        .and_then(Value::as_array)
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|n| {
                                    n.as_object()
                                        .and_then(|o| o.get("id"))
                                        .and_then(Value::as_str)
                                        .map(str::trim)
                                        .filter(|s| !s.is_empty())
                                        .map(ToString::to_string)
                                })
                                .collect()
                        })
                        .unwrap_or_default();
                    if let Some(existing) = out.iter_mut().find(|entry| entry.block_id == id) {
                        existing.node_ids = node_ids;
                    } else {
                        out.push(FlowBlockSummary {
                            block_id: id.to_string(),
                            node_ids,
                        });
                    }
                }
                continue;
            }
            for key in ["children", "blocks"] {
                if let Some(arr) = obj.get(key).and_then(Value::as_array) {
                    walk(arr, depth + 1, out);
                }
            }
            if let Some(tabs) = obj.get("tabs").and_then(Value::as_array) {
                for tab in tabs {
                    if let Some(tab_blocks) = tab
                        .as_object()
                        .and_then(|t| t.get("blocks"))
                        .and_then(Value::as_array)
                    {
                        walk(tab_blocks, depth + 1, out);
                    }
                }
            }
        }
    }
    let mut out = Vec::new();
    walk(blocks, 0, &mut out);
    out
}

pub fn collect_flow_block_ids(blocks: &[Value]) -> Vec<String> {
    collect_flow_block_summaries(blocks)
        .into_iter()
        .map(|s| s.block_id)
        .collect()
}

pub fn validate_rich_block(block: &mut Value, context: &str) -> Result<(), ArtifactServiceError> {
    let block_type = {
        let obj = block.as_object_mut().ok_or_else(|| {
            ArtifactServiceError::InvalidInput(format!("{context} must be a JSON object"))
        })?;
        let raw_block_type = obj
            .get("type")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                ArtifactServiceError::InvalidInput(format!(
                    "{context} missing non-empty 'type' string"
                ))
            })?
            .to_string();
        let block_type = hub_contracts::flow::normalize_rich_block_type_alias(&raw_block_type);
        if !RICH_BLOCK_TYPES.contains(&block_type) {
            return Err(ArtifactServiceError::InvalidInput(format!(
                "{context} has unsupported block type '{raw_block_type}' (allowed: {})",
                RICH_BLOCK_TYPES.join(", ")
            )));
        }
        let block_type = block_type.to_string();
        if raw_block_type != block_type {
            obj.insert("type".into(), Value::String(block_type.clone()));
        }
        if let Some(raw_id) = obj.get("id").filter(|v| !v.is_null()) {
            let id = raw_id
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    ArtifactServiceError::InvalidInput(format!(
                        "{context} 'id' must be a non-empty string"
                    ))
                })?;
            if id.len() > 128 || contains_control_chars(id) {
                return Err(ArtifactServiceError::InvalidInput(format!(
                    "{context} 'id' exceeds 128 chars or contains control characters"
                )));
            }
        }
        validate_block_faded(obj, context)?;
        block_type
    };

    if block_type == "sketch" {
        hub_contracts::sketch::validate_and_normalize_sketch_block(block, context)?;
    } else if block_type == "flow" {
        hub_contracts::flow::validate_and_normalize_flow_block(block, context)?;
    } else if matches!(
        block_type.as_str(),
        "table" | "checklist" | "kpi" | "callout"
    ) {
        hub_contracts::rich::normalize_rich_block_fields(block);
    } else if matches!(block_type.as_str(), "row" | "grid") {
        if let Some(obj) = block.as_object_mut() {
            for key in ["children", "blocks"] {
                if let Some(arr) = obj.get_mut(key).and_then(Value::as_array_mut) {
                    for (idx, child) in arr.iter_mut().enumerate() {
                        validate_rich_block(child, &format!("{context}.{key}[{idx}]"))?;
                    }
                }
            }
        }
    } else if block_type == "tabs" {
        if let Some(tabs) = block
            .as_object_mut()
            .and_then(|o| o.get_mut("tabs"))
            .and_then(Value::as_array_mut)
        {
            for (t_idx, tab) in tabs.iter_mut().enumerate() {
                if let Some(tab_blocks) = tab
                    .as_object_mut()
                    .and_then(|t| t.get_mut("blocks"))
                    .and_then(Value::as_array_mut)
                {
                    for (b_idx, child) in tab_blocks.iter_mut().enumerate() {
                        validate_rich_block(
                            child,
                            &format!("{context}.tabs[{t_idx}].blocks[{b_idx}]"),
                        )?;
                    }
                }
            }
        }
    }
    Ok(())
}

/// Recursively locate a block by its `id` across top-level `blocks`, `row`/`grid` (`children` or
/// `blocks`), and `tabs` (`tabs[].blocks`), returning a mutable reference to the matching object.
pub fn find_block_by_id_mut<'a>(
    blocks: &'a mut [Value],
    target_id: &str,
    depth: usize,
) -> Option<&'a mut Value> {
    if depth > MAX_BLOCK_TRAVERSAL_DEPTH {
        return None;
    }

    for block in blocks.iter_mut() {
        let matches = block
            .as_object()
            .and_then(|o| o.get("id"))
            .and_then(Value::as_str)
            .is_some_and(|id| id == target_id);
        if matches {
            return Some(block);
        }

        let Some(obj) = block.as_object_mut() else {
            continue;
        };
        let block_type = obj
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();

        match block_type.as_str() {
            "row" | "grid" => {
                for (key, val) in obj.iter_mut() {
                    if key == "children" || key == "blocks" {
                        if let Some(arr) = val.as_array_mut() {
                            if let Some(found) = find_block_by_id_mut(arr, target_id, depth + 1) {
                                return Some(found);
                            }
                        }
                    }
                }
            }
            "tabs" => {
                if let Some(tabs) = obj.get_mut("tabs").and_then(Value::as_array_mut) {
                    for tab in tabs.iter_mut() {
                        if let Some(tab_blocks) = tab
                            .as_object_mut()
                            .and_then(|t| t.get_mut("blocks"))
                            .and_then(Value::as_array_mut)
                        {
                            if let Some(found) =
                                find_block_by_id_mut(tab_blocks, target_id, depth + 1)
                            {
                                return Some(found);
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }

    None
}

/// Recursively locate a tab entry by `tab.id` across any `tabs` block (including nested ones),
/// returning a mutable reference to the tab object.
pub fn find_tab_by_id_mut<'a>(
    blocks: &'a mut [Value],
    target_tab_id: &str,
    depth: usize,
) -> Option<&'a mut Map<String, Value>> {
    if depth > MAX_BLOCK_TRAVERSAL_DEPTH {
        return None;
    }

    for block in blocks.iter_mut() {
        let Some(obj) = block.as_object_mut() else {
            continue;
        };
        let block_type = obj
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();

        match block_type.as_str() {
            "tabs" => {
                if let Some(tabs) = obj.get_mut("tabs").and_then(Value::as_array_mut) {
                    for tab in tabs.iter_mut() {
                        let Some(tab_obj) = tab.as_object_mut() else {
                            continue;
                        };
                        if tab_obj
                            .get("id")
                            .and_then(Value::as_str)
                            .is_some_and(|id| id == target_tab_id)
                        {
                            return Some(tab_obj);
                        }
                        if let Some(nested) =
                            tab_obj.get_mut("blocks").and_then(Value::as_array_mut)
                        {
                            if let Some(found) =
                                find_tab_by_id_mut(nested, target_tab_id, depth + 1)
                            {
                                return Some(found);
                            }
                        }
                    }
                }
            }
            "row" | "grid" => {
                for (key, val) in obj.iter_mut() {
                    if key == "children" || key == "blocks" {
                        if let Some(arr) = val.as_array_mut() {
                            if let Some(found) = find_tab_by_id_mut(arr, target_tab_id, depth + 1) {
                                return Some(found);
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }

    None
}
