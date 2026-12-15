use super::{MAX_RICH_BLOCK_NORMALIZE_DEPTH, RICH_BLOCK_TYPES};
use crate::artifact::error::ArtifactServiceError;
use hub_contracts::blocks::{RichBlock, RichTabItem};
use hub_contracts::validation::contains_control_chars;
use serde_json::Value;
use std::collections::HashSet;

const MAX_BLOCK_TRAVERSAL_DEPTH: usize = 8;

/// Parse a raw JSON value into a validated, strongly-typed `RichBlock`.
pub fn parse_and_validate_rich_block(
    raw: &Value,
    context: &str,
) -> Result<RichBlock, ArtifactServiceError> {
    let obj = raw.as_object().ok_or_else(|| {
        ArtifactServiceError::InvalidInput(format!("{context} must be a JSON object"))
    })?;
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
    let block: RichBlock = serde_json::from_value(raw.clone())
        .map_err(|err| ArtifactServiceError::InvalidInput(format!("{context}: {err}")))?;
    validate_rich_block(&block, context)?;
    Ok(block)
}

/// Lossy read-path parser for persisted/UI `state.blocks` arrays.
pub fn parse_rich_blocks_lossy(state: &Value) -> Vec<RichBlock> {
    let Some(arr) = state.get("blocks").and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|item| serde_json::from_value::<RichBlock>(item.clone()).ok())
        .collect()
}

pub fn collect_used_block_ids_recursive(
    blocks: &[RichBlock],
    depth: usize,
    used: &mut HashSet<String>,
) {
    if depth >= MAX_RICH_BLOCK_NORMALIZE_DEPTH {
        return;
    }
    for block in blocks {
        if let Some(id) = block.id() {
            used.insert(id.to_string());
        }
        match block {
            RichBlock::Row(row) => {
                collect_used_block_ids_recursive(&row.children, depth + 1, used);
            }
            RichBlock::Grid(grid) => {
                collect_used_block_ids_recursive(&grid.children, depth + 1, used);
            }
            RichBlock::Tabs(tabs) => {
                for tab in &tabs.tabs {
                    collect_used_block_ids_recursive(&tab.blocks, depth + 1, used);
                }
            }
            _ => {}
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
    blocks: &mut [RichBlock],
    depth: usize,
    used: &mut HashSet<String>,
    next_num: &mut usize,
) {
    if depth >= MAX_RICH_BLOCK_NORMALIZE_DEPTH {
        return;
    }
    for block in blocks.iter_mut() {
        match block {
            RichBlock::Sketch(sketch) => {
                let has_id = sketch.id.as_deref().is_some_and(|s| !s.trim().is_empty());
                if !has_id {
                    sketch.id = Some(next_deterministic_sketch_id(used, next_num));
                }
            }
            RichBlock::Flow(flow) => {
                let has_id = flow.id.as_deref().is_some_and(|s| !s.trim().is_empty());
                if !has_id {
                    flow.id = Some(next_deterministic_flow_id(used));
                }
            }
            RichBlock::Row(row) => {
                assign_missing_sketch_ids_recursive(&mut row.children, depth + 1, used, next_num);
            }
            RichBlock::Grid(grid) => {
                assign_missing_sketch_ids_recursive(&mut grid.children, depth + 1, used, next_num);
            }
            RichBlock::Tabs(tabs) => {
                for tab in &mut tabs.tabs {
                    assign_missing_sketch_ids_recursive(&mut tab.blocks, depth + 1, used, next_num);
                }
            }
            _ => {}
        }
    }
}

pub fn assign_missing_sketch_block_ids(blocks: &mut [RichBlock]) {
    let mut used = HashSet::new();
    collect_used_block_ids_recursive(blocks, 0, &mut used);
    let mut next_num = 2usize;
    assign_missing_sketch_ids_recursive(blocks, 0, &mut used, &mut next_num);
}

pub fn collect_sketch_block_ids(blocks: &[RichBlock]) -> Vec<String> {
    fn walk(items: &[RichBlock], depth: usize, out: &mut Vec<String>) {
        if depth >= MAX_RICH_BLOCK_NORMALIZE_DEPTH {
            return;
        }
        for block in items {
            match block {
                RichBlock::Sketch(sketch) => {
                    if let Some(id) = sketch
                        .id
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        if !out.iter().any(|existing| existing == id) {
                            out.push(id.to_string());
                        }
                    }
                }
                RichBlock::Row(row) => walk(&row.children, depth + 1, out),
                RichBlock::Grid(grid) => walk(&grid.children, depth + 1, out),
                RichBlock::Tabs(tabs) => {
                    for tab in &tabs.tabs {
                        walk(&tab.blocks, depth + 1, out);
                    }
                }
                _ => {}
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

pub fn collect_flow_block_summaries(blocks: &[RichBlock]) -> Vec<FlowBlockSummary> {
    fn walk(items: &[RichBlock], depth: usize, out: &mut Vec<FlowBlockSummary>) {
        if depth >= MAX_RICH_BLOCK_NORMALIZE_DEPTH {
            return;
        }
        for block in items {
            match block {
                RichBlock::Flow(flow) => {
                    if let Some(id) = flow.id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                        let node_ids: Vec<String> = flow
                            .nodes
                            .iter()
                            .filter_map(|n| {
                                let nid = n.id.trim();
                                (!nid.is_empty()).then(|| nid.to_string())
                            })
                            .collect();
                        if let Some(existing) = out.iter_mut().find(|entry| entry.block_id == id) {
                            existing.node_ids = node_ids;
                        } else {
                            out.push(FlowBlockSummary {
                                block_id: id.to_string(),
                                node_ids,
                            });
                        }
                    }
                }
                RichBlock::Row(row) => walk(&row.children, depth + 1, out),
                RichBlock::Grid(grid) => walk(&grid.children, depth + 1, out),
                RichBlock::Tabs(tabs) => {
                    for tab in &tabs.tabs {
                        walk(&tab.blocks, depth + 1, out);
                    }
                }
                _ => {}
            }
        }
    }
    let mut out = Vec::new();
    walk(blocks, 0, &mut out);
    out
}

pub fn collect_flow_block_ids(blocks: &[RichBlock]) -> Vec<String> {
    collect_flow_block_summaries(blocks)
        .into_iter()
        .map(|s| s.block_id)
        .collect()
}

pub fn validate_rich_block(block: &RichBlock, context: &str) -> Result<(), ArtifactServiceError> {
    if block.is_unknown() {
        return Err(ArtifactServiceError::InvalidInput(format!(
            "{context} has unsupported block type '{}' (allowed: {})",
            block.block_type(),
            RICH_BLOCK_TYPES.join(", ")
        )));
    }
    if let Some(id) = block.id() {
        if id.len() > 128 || contains_control_chars(id) {
            return Err(ArtifactServiceError::InvalidInput(format!(
                "{context} 'id' exceeds 128 chars or contains control characters"
            )));
        }
    }
    match block {
        RichBlock::Row(row) => {
            for (idx, child) in row.children.iter().enumerate() {
                validate_rich_block(child, &format!("{context}.children[{idx}]"))?;
            }
        }
        RichBlock::Grid(grid) => {
            for (idx, child) in grid.children.iter().enumerate() {
                validate_rich_block(child, &format!("{context}.children[{idx}]"))?;
            }
        }
        RichBlock::Tabs(tabs) => {
            for (t_idx, tab) in tabs.tabs.iter().enumerate() {
                for (b_idx, child) in tab.blocks.iter().enumerate() {
                    validate_rich_block(
                        child,
                        &format!("{context}.tabs[{t_idx}].blocks[{b_idx}]"),
                    )?;
                }
            }
        }
        _ => {}
    }
    Ok(())
}

/// Recursively locate a block by its `id` across top-level `blocks`, `row`/`grid` (`children`),
/// and `tabs` (`tabs[].blocks`), returning a mutable reference to the matching `RichBlock`.
pub fn find_block_by_id_mut<'a>(
    blocks: &'a mut [RichBlock],
    target_id: &str,
    depth: usize,
) -> Option<&'a mut RichBlock> {
    if depth > MAX_BLOCK_TRAVERSAL_DEPTH {
        return None;
    }

    for block in blocks.iter_mut() {
        if block.id() == Some(target_id) {
            return Some(block);
        }

        match block {
            RichBlock::Row(row) => {
                if let Some(found) = find_block_by_id_mut(&mut row.children, target_id, depth + 1) {
                    return Some(found);
                }
            }
            RichBlock::Grid(grid) => {
                if let Some(found) = find_block_by_id_mut(&mut grid.children, target_id, depth + 1)
                {
                    return Some(found);
                }
            }
            RichBlock::Tabs(tabs) => {
                for tab in &mut tabs.tabs {
                    if let Some(found) = find_block_by_id_mut(&mut tab.blocks, target_id, depth + 1)
                    {
                        return Some(found);
                    }
                }
            }
            _ => {}
        }
    }

    None
}

/// Recursively locate a tab entry by `tab.id` across any `tabs` block (including nested ones),
/// returning a mutable reference to the `RichTabItem`.
pub fn find_tab_by_id_mut<'a>(
    blocks: &'a mut [RichBlock],
    target_tab_id: &str,
    depth: usize,
) -> Option<&'a mut RichTabItem> {
    if depth > MAX_BLOCK_TRAVERSAL_DEPTH {
        return None;
    }

    for block in blocks.iter_mut() {
        match block {
            RichBlock::Tabs(tabs) => {
                for tab in &mut tabs.tabs {
                    if tab.id == target_tab_id {
                        return Some(tab);
                    }
                    if let Some(found) =
                        find_tab_by_id_mut(&mut tab.blocks, target_tab_id, depth + 1)
                    {
                        return Some(found);
                    }
                }
            }
            RichBlock::Row(row) => {
                if let Some(found) = find_tab_by_id_mut(&mut row.children, target_tab_id, depth + 1)
                {
                    return Some(found);
                }
            }
            RichBlock::Grid(grid) => {
                if let Some(found) =
                    find_tab_by_id_mut(&mut grid.children, target_tab_id, depth + 1)
                {
                    return Some(found);
                }
            }
            _ => {}
        }
    }

    None
}
