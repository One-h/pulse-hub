use super::blocks::{
    assign_missing_sketch_ids_recursive, collect_flow_block_ids, collect_sketch_block_ids,
    collect_used_block_ids_recursive, find_block_by_id_mut, find_tab_by_id_mut,
    validate_rich_block,
};
use super::flow::merge_flow_items;
use super::sketch::merge_sketch_shapes;
use super::state::validate_block_faded;
use super::{RICH_BLOCK_TYPES, RICH_PATCH_OP_NAMES};
use crate::artifact::error::ArtifactServiceError;
use hub_contracts::validation::contains_control_chars;
use serde_json::{json, Map, Value};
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
    blocks: &mut Vec<Value>,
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

            if let Some(raw_type) = patch.get("type") {
                let raw_btype = raw_type
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| {
                        ArtifactServiceError::InvalidInput(format!(
                            "rich patch op[{op_idx}] patch.type must be a non-empty string"
                        ))
                    })?;
                let btype = hub_contracts::flow::normalize_rich_block_type_alias(raw_btype);
                if !RICH_BLOCK_TYPES.contains(&btype) {
                    return Err(ArtifactServiceError::InvalidInput(format!(
                        "rich patch op[{op_idx}] patch.type '{raw_btype}' is unsupported (allowed: {})",
                        RICH_BLOCK_TYPES.join(", ")
                    )));
                }
            }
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
            let target_obj = target.as_object_mut().ok_or_else(|| {
                ArtifactServiceError::InvalidInput(format!(
                    "rich patch op[{op_idx}] (update_block): target block '{block_id}' is not an object"
                ))
            })?;
            let is_sketch_target = patch
                .get("type")
                .and_then(Value::as_str)
                .or_else(|| target_obj.get("type").and_then(Value::as_str))
                == Some("sketch");
            if is_sketch_target && merge_shapes && patch.contains_key("shapes") {
                let incoming_shapes = patch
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
                    target_obj.insert(k.clone(), v.clone());
                }
                if !target_obj.contains_key("shapes") {
                    target_obj.insert("shapes".into(), Value::Array(Vec::new()));
                }
                let shapes_arr = target_obj
                    .get_mut("shapes")
                    .and_then(Value::as_array_mut)
                    .ok_or_else(|| {
                        ArtifactServiceError::InvalidInput(format!(
                            "rich patch op[{op_idx}] (update_block): block '{block_id}' field 'shapes' is not an array"
                        ))
                    })?;
                merge_sketch_shapes(
                    shapes_arr,
                    incoming_shapes,
                    &format!("rich patch op[{op_idx}] (update_block)"),
                )?;
            } else {
                for (k, v) in patch {
                    if k == "mergeShapes" {
                        continue;
                    }
                    target_obj.insert(k.clone(), v.clone());
                }
            }
            target_obj.remove("mergeShapes");
            let raw_target_type = target_obj
                .get("type")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            let target_type =
                hub_contracts::flow::normalize_rich_block_type_alias(&raw_target_type).to_string();
            if target_type == "sketch" {
                hub_contracts::sketch::validate_and_normalize_sketch_block(
                    target,
                    &format!("rich patch op[{op_idx}] (update_block)"),
                )?;
                let resolved_id = target
                    .as_object()
                    .and_then(|o| o.get("id"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(block_id)
                    .to_string();
                push_unique_sketch_ids(touched_sketch_ids, [resolved_id]);
            } else if target_type == "flow" {
                hub_contracts::flow::validate_and_normalize_flow_block(
                    target,
                    &format!("rich patch op[{op_idx}] (update_block)"),
                )?;
                let resolved_id = target
                    .as_object()
                    .and_then(|o| o.get("id"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(block_id)
                    .to_string();
                push_unique_sketch_ids(touched_flow_ids, [resolved_id]);
            } else if matches!(
                target_type.as_str(),
                "table" | "checklist" | "kpi" | "callout"
            ) {
                hub_contracts::rich::normalize_rich_block_fields(target);
            }
            Ok(())
        }
        "replace_block" => {
            let block_id = read_required_id(op_obj, "blockId", op_idx)?;
            let mut replacement = op_obj.get("block").cloned().ok_or_else(|| {
                ArtifactServiceError::InvalidInput(format!(
                    "rich patch op[{op_idx}] (replace_block) requires 'block' object"
                ))
            })?;
            validate_rich_block(
                &mut replacement,
                &format!("rich patch op[{op_idx}] (replace_block) block"),
            )?;
            if let Some(rep_obj) = replacement.as_object_mut() {
                let has_id = rep_obj
                    .get("id")
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.trim().is_empty());
                if !has_id {
                    rep_obj.insert("id".into(), json!(block_id));
                }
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
            let mut new_block = op_obj.get("block").cloned().ok_or_else(|| {
                ArtifactServiceError::InvalidInput(format!(
                    "rich patch op[{op_idx}] (append_block) requires 'block' object"
                ))
            })?;
            validate_rich_block(
                &mut new_block,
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
                let tab_obj = find_tab_by_id_mut(blocks, &tid, 0).ok_or_else(|| {
                    ArtifactServiceError::InvalidInput(format!(
                        "rich patch op[{op_idx}] (append_block): tab '{tid}' not found"
                    ))
                })?;
                if !tab_obj.contains_key("blocks") {
                    tab_obj.insert("blocks".into(), Value::Array(Vec::new()));
                }
                let tab_blocks = tab_obj
                    .get_mut("blocks")
                    .and_then(Value::as_array_mut)
                    .ok_or_else(|| {
                        ArtifactServiceError::InvalidInput(format!(
                            "rich patch op[{op_idx}] (append_block): tab '{tid}' has non-array 'blocks'"
                        ))
                    })?;
                tab_blocks.push(new_block);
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
            let target_obj = target.as_object_mut().ok_or_else(|| {
                ArtifactServiceError::InvalidInput(format!(
                    "rich patch op[{op_idx}] (append_items): target block '{block_id}' is not an object"
                ))
            })?;
            let raw_block_type = target_obj
                .get("type")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            let block_type =
                hub_contracts::flow::normalize_rich_block_type_alias(&raw_block_type).to_string();

            if block_type == "sketch" {
                if !target_obj.contains_key("shapes") {
                    target_obj.insert("shapes".into(), Value::Array(Vec::new()));
                }
                let shapes_arr = target_obj
                    .get_mut("shapes")
                    .and_then(Value::as_array_mut)
                    .ok_or_else(|| {
                        ArtifactServiceError::InvalidInput(format!(
                            "rich patch op[{op_idx}] (append_items): block '{block_id}' field 'shapes' is not an array"
                        ))
                    })?;
                merge_sketch_shapes(
                    shapes_arr,
                    items,
                    &format!("rich patch op[{op_idx}] (append_items)"),
                )?;
                hub_contracts::sketch::validate_and_normalize_sketch_block(
                    target,
                    &format!("rich patch op[{op_idx}] (append_items)"),
                )?;
                let resolved_id = target
                    .as_object()
                    .and_then(|o| o.get("id"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(block_id)
                    .to_string();
                push_unique_sketch_ids(touched_sketch_ids, [resolved_id]);
                return Ok(());
            }

            if block_type == "flow" {
                merge_flow_items(
                    target_obj,
                    block_id,
                    items,
                    &format!("rich patch op[{op_idx}] (append_items)"),
                )?;
                hub_contracts::flow::validate_and_normalize_flow_block(
                    target,
                    &format!("rich patch op[{op_idx}] (append_items)"),
                )?;
                let resolved_id = target
                    .as_object()
                    .and_then(|o| o.get("id"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(block_id)
                    .to_string();
                push_unique_sketch_ids(touched_flow_ids, [resolved_id]);
                return Ok(());
            }

            let target_field = match block_type.as_str() {
                "timeline" | "checklist" | "status_grid" | "bar_chart" => {
                    for (item_idx, entry) in items.iter().enumerate() {
                        if !entry.is_object() {
                            return Err(ArtifactServiceError::InvalidInput(format!(
                                "rich patch op[{op_idx}] (append_items): item[{item_idx}] for '{block_type}' must be an object"
                            )));
                        }
                    }
                    "items"
                }
                "table" => {
                    for (item_idx, entry) in items.iter().enumerate() {
                        if !entry.is_object() && !entry.is_array() {
                            return Err(ArtifactServiceError::InvalidInput(format!(
                                "rich patch op[{op_idx}] (append_items): row[{item_idx}] for 'table' must be an object or array"
                            )));
                        }
                    }
                    "rows"
                }
                "log" => {
                    for (item_idx, entry) in items.iter().enumerate() {
                        if !entry.is_string() && !entry.is_object() {
                            return Err(ArtifactServiceError::InvalidInput(format!(
                                "rich patch op[{op_idx}] (append_items): entry[{item_idx}] for 'log' must be a string or object"
                            )));
                        }
                    }
                    "entries"
                }
                other => {
                    return Err(ArtifactServiceError::InvalidInput(format!(
                        "rich patch op[{op_idx}] (append_items): block '{block_id}' of type '{other}' does not support append_items (supported: timeline, checklist, status_grid, bar_chart, table, log, sketch, flow)"
                    )));
                }
            };

            if !target_obj.contains_key(target_field) {
                target_obj.insert(target_field.into(), Value::Array(Vec::new()));
            }
            let arr = target_obj
                .get_mut(target_field)
                .and_then(Value::as_array_mut)
                .ok_or_else(|| {
                    ArtifactServiceError::InvalidInput(format!(
                        "rich patch op[{op_idx}] (append_items): block '{block_id}' field '{target_field}' is not an array"
                    ))
                })?;
            arr.extend(items.iter().cloned());
            if matches!(block_type.as_str(), "table" | "checklist") {
                hub_contracts::rich::normalize_rich_block_fields(target);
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
                })?;
            if tab_label.len() > 128 || contains_control_chars(tab_label) {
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
            let mut tab_blocks = raw_tab
                .get("blocks")
                .and_then(Value::as_array)
                .ok_or_else(|| {
                    ArtifactServiceError::InvalidInput(format!(
                        "rich patch op[{op_idx}] (upsert_tab) tab requires 'blocks' array"
                    ))
                })?
                .clone();
            for (b_idx, b) in tab_blocks.iter_mut().enumerate() {
                validate_rich_block(
                    b,
                    &format!("rich patch op[{op_idx}] (upsert_tab) tab.blocks[{b_idx}]"),
                )?;
            }
            let mut used = HashSet::new();
            collect_used_block_ids_recursive(blocks, 0, &mut used);
            collect_used_block_ids_recursive(&tab_blocks, 0, &mut used);
            let mut next_num = 2usize;
            assign_missing_sketch_ids_recursive(&mut tab_blocks, 0, &mut used, &mut next_num);
            let tab_sketch_ids = collect_sketch_block_ids(&tab_blocks);
            let tab_flow_ids = collect_flow_block_ids(&tab_blocks);

            let mut normalized_tab = Map::new();
            normalized_tab.insert("id".into(), json!(tab_id));
            normalized_tab.insert("label".into(), json!(tab_label));
            if let Some(badge) = tab_badge {
                normalized_tab.insert("badge".into(), json!(badge));
            }
            normalized_tab.insert("blocks".into(), Value::Array(tab_blocks));
            let tab_value = Value::Object(normalized_tab);

            let target = find_block_by_id_mut(blocks, block_id, 0).ok_or_else(|| {
                ArtifactServiceError::InvalidInput(format!(
                    "rich patch op[{op_idx}] (upsert_tab): block '{block_id}' not found"
                ))
            })?;
            let target_obj = target.as_object_mut().ok_or_else(|| {
                ArtifactServiceError::InvalidInput(format!(
                    "rich patch op[{op_idx}] (upsert_tab): target block '{block_id}' is not an object"
                ))
            })?;
            let block_type = target_obj
                .get("type")
                .and_then(Value::as_str)
                .unwrap_or_default();
            if block_type != "tabs" {
                return Err(ArtifactServiceError::InvalidInput(format!(
                    "rich patch op[{op_idx}] (upsert_tab): block '{block_id}' has type '{block_type}', expected 'tabs'"
                )));
            }

            if !target_obj.contains_key("tabs") {
                target_obj.insert("tabs".into(), Value::Array(Vec::new()));
            }
            let tabs_arr = target_obj
                .get_mut("tabs")
                .and_then(Value::as_array_mut)
                .ok_or_else(|| {
                    ArtifactServiceError::InvalidInput(format!(
                        "rich patch op[{op_idx}] (upsert_tab): block '{block_id}' field 'tabs' is not an array"
                    ))
                })?;

            if let Some(existing) = tabs_arr.iter_mut().find(|t| {
                t.as_object()
                    .and_then(|o| o.get("id"))
                    .and_then(Value::as_str)
                    .is_some_and(|id| id == tab_id)
            }) {
                *existing = tab_value;
            } else {
                tabs_arr.push(tab_value);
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
