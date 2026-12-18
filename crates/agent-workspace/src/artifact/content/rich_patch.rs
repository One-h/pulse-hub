use super::blocks::{
    assign_missing_sketch_ids_recursive, collect_flow_block_ids, collect_sketch_block_ids,
    collect_used_block_ids_recursive, find_block_by_id_mut, find_tab_by_id_mut,
    parse_and_validate_rich_block, validate_rich_block,
};
use super::flow::merge_flow_items;
use super::sketch::merge_sketch_shapes;
use super::sketch_audit::all_spatial_shapes_lack_coords;
use super::state::validate_block_faded;
use super::RICH_PATCH_OP_NAMES;
use crate::artifact::error::ArtifactServiceError;
use hub_contracts::blocks::{
    RichBarChartItem, RichBlock, RichChecklistItem, RichLogEntry, RichSketchLayout,
    RichStatusGridItem, RichTabItem, RichTableRow, RichTimelineItem,
};
use hub_contracts::sketch::MAX_SKETCH_HEIGHT;
use hub_contracts::validation::contains_control_chars;
use serde_json::{Map, Value};
use std::collections::HashSet;

fn read_required_id<'a>(
    obj: &'a Map<String, Value>,
    key: &str,
    op_idx: usize,
) -> Result<&'a str, ArtifactServiceError> {
    let raw = obj
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            ArtifactServiceError::InvalidInput(format!(
                "rich patch op[{op_idx}] missing non-empty '{key}'"
            ))
        })?;
    if raw.len() > 128 || contains_control_chars(raw) {
        return Err(ArtifactServiceError::InvalidInput(format!(
            "rich patch op[{op_idx}] invalid '{key}' (exceeds 128 chars or contains control characters)"
        )));
    }
    Ok(raw)
}

fn push_unique_sketch_ids(dst: &mut Vec<String>, ids: impl IntoIterator<Item = String>) {
    for id in ids {
        if !id.is_empty() && !dst.iter().any(|existing| existing == &id) {
            dst.push(id);
        }
    }
}

pub fn apply_single_rich_op(
    blocks: &mut Vec<RichBlock>,
    raw_op: &Value,
    op_idx: usize,
    touched_sketch_ids: &mut Vec<String>,
    touched_flow_ids: &mut Vec<String>,
) -> Result<(), ArtifactServiceError> {
    let op_obj = raw_op.as_object().ok_or_else(|| {
        ArtifactServiceError::InvalidInput(format!("rich patch op[{op_idx}] must be a JSON object"))
    })?;
    let op_kind = op_obj
        .get("op")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            ArtifactServiceError::InvalidInput(format!(
                "rich patch op[{op_idx}] missing 'op' discriminator"
            ))
        })?;

    match op_kind {
        "update_block" => {
            let block_id = read_required_id(op_obj, "blockId", op_idx)?;
            let patch = op_obj
                .get("patch")
                .and_then(Value::as_object)
                .ok_or_else(|| {
                    ArtifactServiceError::InvalidInput(format!(
                        "rich patch op[{op_idx}] (update_block) requires object 'patch'"
                    ))
                })?;

            if let Some(raw_id) = patch.get("id").filter(|v| !v.is_null()) {
                let id = raw_id
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| {
                        ArtifactServiceError::InvalidInput(format!(
                            "rich patch op[{op_idx}] patch.id must be a non-empty string"
                        ))
                    })?;
                if id.len() > 128 || contains_control_chars(id) {
                    return Err(ArtifactServiceError::InvalidInput(format!(
                        "rich patch op[{op_idx}] patch.id is invalid"
                    )));
                }
            }

            let merge_shapes = match patch.get("mergeShapes") {
                None | Some(Value::Null) => false,
                Some(Value::Bool(b)) => *b,
                Some(_) => {
                    return Err(ArtifactServiceError::InvalidInput(format!(
                        "rich patch op[{op_idx}] patch.mergeShapes must be a boolean"
                    )));
                }
            };
            validate_block_faded(patch, &format!("rich patch op[{op_idx}] patch"))?;

            let target = find_block_by_id_mut(blocks, block_id, 0).ok_or_else(|| {
                ArtifactServiceError::InvalidInput(format!(
                    "rich patch op[{op_idx}] (update_block): block '{block_id}' not found"
                ))
            })?;

            let mut target_obj = match serde_json::to_value(&*target) {
                Ok(Value::Object(map)) => map,
                _ => {
                    return Err(ArtifactServiceError::InvalidInput(format!(
                        "rich patch op[{op_idx}] (update_block): target block '{block_id}' is not an object"
                    )));
                }
            };

            let incoming_shapes = if merge_shapes && patch.contains_key("shapes") {
                let arr = patch
                    .get("shapes")
                    .and_then(Value::as_array)
                    .ok_or_else(|| {
                        ArtifactServiceError::InvalidInput(format!(
                            "rich patch op[{op_idx}] (update_block): patch.shapes must be an array when mergeShapes=true"
                        ))
                    })?;
                for (k, v) in patch {
                    if k == "shapes" || k == "mergeShapes" {
                        continue;
                    }
                    if v.is_null() {
                        target_obj.remove(k);
                    } else {
                        target_obj.insert(k.clone(), v.clone());
                    }
                }
                if !target_obj.contains_key("shapes") {
                    target_obj.insert("shapes".into(), Value::Array(Vec::new()));
                }
                Some(arr.as_slice())
            } else {
                for (k, v) in patch {
                    if k == "mergeShapes" {
                        continue;
                    }
                    if v.is_null() {
                        target_obj.remove(k);
                    } else {
                        target_obj.insert(k.clone(), v.clone());
                    }
                }
                None
            };
            target_obj.remove("mergeShapes");

            let mut updated: RichBlock = serde_json::from_value(Value::Object(target_obj))
                .map_err(|err| {
                    ArtifactServiceError::InvalidInput(format!(
                        "rich patch op[{op_idx}] (update_block): {err}"
                    ))
                })?;
            validate_rich_block(&updated, &format!("rich patch op[{op_idx}] (update_block)"))?;

            if let Some(shapes_to_merge) = incoming_shapes {
                if let RichBlock::Sketch(ref mut sketch) = updated {
                    merge_sketch_shapes(
                        sketch,
                        shapes_to_merge,
                        &format!("rich patch op[{op_idx}] (update_block)"),
                    )?;
                    if all_spatial_shapes_lack_coords(sketch) {
                        sketch.layout = RichSketchLayout::Stack;
                    } else if patch
                        .get("layout")
                        .and_then(Value::as_str)
                        .is_some_and(|raw| raw.trim().eq_ignore_ascii_case("free"))
                    {
                        sketch.layout = RichSketchLayout::Free;
                        if let Some(h) = sketch.height.as_mut() {
                            *h = (*h).min(MAX_SKETCH_HEIGHT);
                        }
                    }
                }
            }

            match &updated {
                RichBlock::Sketch(sketch) => {
                    let resolved_id = sketch
                        .id
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or(block_id)
                        .to_string();
                    push_unique_sketch_ids(touched_sketch_ids, [resolved_id]);
                }
                RichBlock::Flow(flow) => {
                    let resolved_id = flow
                        .id
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or(block_id)
                        .to_string();
                    push_unique_sketch_ids(touched_flow_ids, [resolved_id]);
                }
                _ => {}
            }

            *target = updated;
            Ok(())
        }
        "replace_block" => {
            let block_id = read_required_id(op_obj, "blockId", op_idx)?;
            let raw_block = op_obj.get("block").ok_or_else(|| {
                ArtifactServiceError::InvalidInput(format!(
                    "rich patch op[{op_idx}] (replace_block) requires 'block' object"
                ))
            })?;
            let mut replacement = parse_and_validate_rich_block(
                raw_block,
                &format!("rich patch op[{op_idx}] (replace_block) block"),
            )?;
            if replacement.id().is_none() {
                replacement.set_id(block_id.to_string());
            }

            let mut used = HashSet::new();
            collect_used_block_ids_recursive(blocks, 0, &mut used);
            let mut next_num = 2usize;
            assign_missing_sketch_ids_recursive(
                std::slice::from_mut(&mut replacement),
                0,
                &mut used,
                &mut next_num,
            );
            let sketch_ids = collect_sketch_block_ids(std::slice::from_ref(&replacement));
            let flow_ids = collect_flow_block_ids(std::slice::from_ref(&replacement));

            let target = find_block_by_id_mut(blocks, block_id, 0).ok_or_else(|| {
                ArtifactServiceError::InvalidInput(format!(
                    "rich patch op[{op_idx}] (replace_block): block '{block_id}' not found"
                ))
            })?;
            *target = replacement;
            push_unique_sketch_ids(touched_sketch_ids, sketch_ids);
            push_unique_sketch_ids(touched_flow_ids, flow_ids);
            Ok(())
        }
        "append_block" => {
            let raw_block = op_obj.get("block").ok_or_else(|| {
                ArtifactServiceError::InvalidInput(format!(
                    "rich patch op[{op_idx}] (append_block) requires 'block' object"
                ))
            })?;
            let mut new_block = parse_and_validate_rich_block(
                raw_block,
                &format!("rich patch op[{op_idx}] (append_block) block"),
            )?;
            let mut used = HashSet::new();
            collect_used_block_ids_recursive(blocks, 0, &mut used);
            let mut next_num = 2usize;
            assign_missing_sketch_ids_recursive(
                std::slice::from_mut(&mut new_block),
                0,
                &mut used,
                &mut next_num,
            );
            let appended_sketch_ids = collect_sketch_block_ids(std::slice::from_ref(&new_block));
            let appended_flow_ids = collect_flow_block_ids(std::slice::from_ref(&new_block));

            let tab_id = match op_obj.get("tabId") {
                None | Some(Value::Null) => None,
                Some(Value::String(raw)) => {
                    let trimmed = raw.trim();
                    if trimmed.is_empty() {
                        None
                    } else if trimmed.len() > 128 || contains_control_chars(trimmed) {
                        return Err(ArtifactServiceError::InvalidInput(format!(
                            "rich patch op[{op_idx}] (append_block) invalid 'tabId'"
                        )));
                    } else {
                        Some(trimmed.to_string())
                    }
                }
                Some(_) => {
                    return Err(ArtifactServiceError::InvalidInput(format!(
                        "rich patch op[{op_idx}] (append_block) 'tabId' must be a string"
                    )));
                }
            };

            if let Some(tid) = tab_id {
                let tab = find_tab_by_id_mut(blocks, &tid, 0).ok_or_else(|| {
                    ArtifactServiceError::InvalidInput(format!(
                        "rich patch op[{op_idx}] (append_block): tab '{tid}' not found"
                    ))
                })?;
                tab.blocks.push(new_block);
            } else {
                blocks.push(new_block);
            }
            push_unique_sketch_ids(touched_sketch_ids, appended_sketch_ids);
            push_unique_sketch_ids(touched_flow_ids, appended_flow_ids);
            Ok(())
        }
        "append_items" => {
            let block_id = read_required_id(op_obj, "blockId", op_idx)?;
            let items = op_obj
                .get("items")
                .and_then(Value::as_array)
                .ok_or_else(|| {
                    ArtifactServiceError::InvalidInput(format!(
                        "rich patch op[{op_idx}] (append_items) requires 'items' array"
                    ))
                })?;
            if items.is_empty() {
                return Err(ArtifactServiceError::InvalidInput(format!(
                    "rich patch op[{op_idx}] (append_items) 'items' must contain at least 1 entry"
                )));
            }

            let target = find_block_by_id_mut(blocks, block_id, 0).ok_or_else(|| {
                ArtifactServiceError::InvalidInput(format!(
                    "rich patch op[{op_idx}] (append_items): block '{block_id}' not found"
                ))
            })?;

            match target {
                RichBlock::Sketch(sketch) => {
                    merge_sketch_shapes(
                        sketch,
                        items,
                        &format!("rich patch op[{op_idx}] (append_items)"),
                    )?;
                    let resolved_id = sketch
                        .id
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or(block_id)
                        .to_string();
                    push_unique_sketch_ids(touched_sketch_ids, [resolved_id]);
                }
                RichBlock::Flow(flow) => {
                    merge_flow_items(
                        flow,
                        block_id,
                        items,
                        &format!("rich patch op[{op_idx}] (append_items)"),
                    )?;
                    let resolved_id = flow
                        .id
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or(block_id)
                        .to_string();
                    push_unique_sketch_ids(touched_flow_ids, [resolved_id]);
                }
                RichBlock::Timeline(timeline) => {
                    for (item_idx, entry) in items.iter().enumerate() {
                        if !entry.is_object() {
                            return Err(ArtifactServiceError::InvalidInput(format!(
                                "rich patch op[{op_idx}] (append_items): item[{item_idx}] for 'timeline' must be an object"
                            )));
                        }
                        let parsed: RichTimelineItem = serde_json::from_value(entry.clone())
                            .map_err(|err| {
                                ArtifactServiceError::InvalidInput(format!(
                                    "rich patch op[{op_idx}] (append_items): item[{item_idx}] invalid timeline item: {err}"
                                ))
                            })?;
                        timeline.items.push(parsed);
                    }
                }
                RichBlock::Checklist(checklist) => {
                    for (item_idx, entry) in items.iter().enumerate() {
                        if !entry.is_object() {
                            return Err(ArtifactServiceError::InvalidInput(format!(
                                "rich patch op[{op_idx}] (append_items): item[{item_idx}] for 'checklist' must be an object"
                            )));
                        }
                        let parsed: RichChecklistItem = serde_json::from_value(entry.clone())
                            .map_err(|err| {
                                ArtifactServiceError::InvalidInput(format!(
                                    "rich patch op[{op_idx}] (append_items): item[{item_idx}] invalid checklist item: {err}"
                                ))
                            })?;
                        checklist.items.push(parsed);
                    }
                }
                RichBlock::StatusGrid(grid) => {
                    for (item_idx, entry) in items.iter().enumerate() {
                        if !entry.is_object() {
                            return Err(ArtifactServiceError::InvalidInput(format!(
                                "rich patch op[{op_idx}] (append_items): item[{item_idx}] for 'status_grid' must be an object"
                            )));
                        }
                        let parsed: RichStatusGridItem = serde_json::from_value(entry.clone())
                            .map_err(|err| {
                                ArtifactServiceError::InvalidInput(format!(
                                    "rich patch op[{op_idx}] (append_items): item[{item_idx}] invalid status_grid item: {err}"
                                ))
                            })?;
                        grid.items.push(parsed);
                    }
                }
                RichBlock::BarChart(chart) => {
                    for (item_idx, entry) in items.iter().enumerate() {
                        if !entry.is_object() {
                            return Err(ArtifactServiceError::InvalidInput(format!(
                                "rich patch op[{op_idx}] (append_items): item[{item_idx}] for 'bar_chart' must be an object"
                            )));
                        }
                        let parsed: RichBarChartItem = serde_json::from_value(entry.clone())
                            .map_err(|err| {
                                ArtifactServiceError::InvalidInput(format!(
                                    "rich patch op[{op_idx}] (append_items): item[{item_idx}] invalid bar_chart item: {err}"
                                ))
                            })?;
                        chart.items.push(parsed);
                    }
                }
                RichBlock::Table(table) => {
                    for (item_idx, entry) in items.iter().enumerate() {
                        if !entry.is_object() && !entry.is_array() {
                            return Err(ArtifactServiceError::InvalidInput(format!(
                                "rich patch op[{op_idx}] (append_items): row[{item_idx}] for 'table' must be an object or array"
                            )));
                        }
                        let parsed: RichTableRow = serde_json::from_value(entry.clone())
                            .map_err(|err| {
                                ArtifactServiceError::InvalidInput(format!(
                                    "rich patch op[{op_idx}] (append_items): row[{item_idx}] invalid table row: {err}"
                                ))
                            })?;
                        table.rows.push(parsed);
                    }
                }
                RichBlock::Log(log) => {
                    for (item_idx, entry) in items.iter().enumerate() {
                        if !entry.is_string() && !entry.is_object() {
                            return Err(ArtifactServiceError::InvalidInput(format!(
                                "rich patch op[{op_idx}] (append_items): entry[{item_idx}] for 'log' must be a string or object"
                            )));
                        }
                        let parsed: RichLogEntry = serde_json::from_value(entry.clone())
                            .map_err(|err| {
                                ArtifactServiceError::InvalidInput(format!(
                                    "rich patch op[{op_idx}] (append_items): entry[{item_idx}] invalid log entry: {err}"
                                ))
                            })?;
                        log.entries.push(parsed);
                    }
                }
                other => {
                    return Err(ArtifactServiceError::InvalidInput(format!(
                        "rich patch op[{op_idx}] (append_items): block '{block_id}' of type '{}' does not support append_items (supported: timeline, checklist, status_grid, bar_chart, table, log, sketch, flow)",
                        other.block_type()
                    )));
                }
            }
            Ok(())
        }
        "upsert_tab" => {
            let block_id = read_required_id(op_obj, "blockId", op_idx)?;
            let raw_tab = op_obj
                .get("tab")
                .and_then(Value::as_object)
                .ok_or_else(|| {
                    ArtifactServiceError::InvalidInput(format!(
                        "rich patch op[{op_idx}] (upsert_tab) requires 'tab' object"
                    ))
                })?;

            let tab_id = read_required_id(raw_tab, "id", op_idx)?.to_string();
            let tab_label = raw_tab
                .get("label")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    ArtifactServiceError::InvalidInput(format!(
                        "rich patch op[{op_idx}] (upsert_tab) tab missing non-empty 'label'"
                    ))
                })?
                .to_string();
            if tab_label.len() > 128 || contains_control_chars(&tab_label) {
                return Err(ArtifactServiceError::InvalidInput(format!(
                    "rich patch op[{op_idx}] (upsert_tab) tab 'label' is invalid"
                )));
            }
            let tab_badge = match raw_tab.get("badge") {
                None | Some(Value::Null) => None,
                Some(Value::String(s)) => {
                    let trimmed = s.trim();
                    if trimmed.is_empty() {
                        None
                    } else if trimmed.len() > 64 || contains_control_chars(trimmed) {
                        return Err(ArtifactServiceError::InvalidInput(format!(
                            "rich patch op[{op_idx}] (upsert_tab) tab 'badge' is invalid"
                        )));
                    } else {
                        Some(trimmed.to_string())
                    }
                }
                Some(_) => {
                    return Err(ArtifactServiceError::InvalidInput(format!(
                        "rich patch op[{op_idx}] (upsert_tab) tab 'badge' must be a string"
                    )));
                }
            };
            let raw_tab_blocks =
                raw_tab
                    .get("blocks")
                    .and_then(Value::as_array)
                    .ok_or_else(|| {
                        ArtifactServiceError::InvalidInput(format!(
                            "rich patch op[{op_idx}] (upsert_tab) tab requires 'blocks' array"
                        ))
                    })?;
            let mut tab_blocks = Vec::with_capacity(raw_tab_blocks.len());
            for (b_idx, raw_b) in raw_tab_blocks.iter().enumerate() {
                tab_blocks.push(parse_and_validate_rich_block(
                    raw_b,
                    &format!("rich patch op[{op_idx}] (upsert_tab) tab.blocks[{b_idx}]"),
                )?);
            }
            let mut used = HashSet::new();
            collect_used_block_ids_recursive(blocks, 0, &mut used);
            collect_used_block_ids_recursive(&tab_blocks, 0, &mut used);
            let mut next_num = 2usize;
            assign_missing_sketch_ids_recursive(&mut tab_blocks, 0, &mut used, &mut next_num);
            let tab_sketch_ids = collect_sketch_block_ids(&tab_blocks);
            let tab_flow_ids = collect_flow_block_ids(&tab_blocks);

            let normalized_tab = RichTabItem {
                id: tab_id.clone(),
                label: tab_label,
                badge: tab_badge,
                blocks: tab_blocks,
            };

            let target = find_block_by_id_mut(blocks, block_id, 0).ok_or_else(|| {
                ArtifactServiceError::InvalidInput(format!(
                    "rich patch op[{op_idx}] (upsert_tab): block '{block_id}' not found"
                ))
            })?;
            let RichBlock::Tabs(tabs_blk) = target else {
                return Err(ArtifactServiceError::InvalidInput(format!(
                    "rich patch op[{op_idx}] (upsert_tab): block '{block_id}' has type '{}', expected 'tabs'",
                    target.block_type()
                )));
            };

            if let Some(existing) = tabs_blk.tabs.iter_mut().find(|t| t.id == tab_id) {
                *existing = normalized_tab;
            } else {
                tabs_blk.tabs.push(normalized_tab);
            }
            push_unique_sketch_ids(touched_sketch_ids, tab_sketch_ids);
            push_unique_sketch_ids(touched_flow_ids, tab_flow_ids);
            Ok(())
        }
        other => Err(ArtifactServiceError::InvalidInput(format!(
            "rich patch op[{op_idx}] unsupported op '{other}' (allowed: {})",
            RICH_PATCH_OP_NAMES.join(", ")
        ))),
    }
}
