use super::tools_deliver::{
    assign_missing_sketch_ids_recursive, collect_sketch_block_ids,
    collect_used_block_ids_recursive, sanitize_artifact_slug, validate_block_faded,
    validate_rich_ink_style_value, validate_rich_surface_value, ARTIFACT_WIDGET_ID_PREFIX,
    RICH_BLOCK_TYPES,
};
use super::{McpError, McpServer, ResolvedCallerSession};
use core_bus::EventBus;
use hub_app::{ArtifactSourceSync, Origin, RichStepInput, UpsertArtifactWidgetInput};
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use widget_pkg::{
    contains_control_chars, detect_system_locale, ResolvedLocale, WidgetArtifactKind, WidgetPackage,
};

pub const MAX_RICH_PATCH_OPS: usize = 64;
const MAX_BLOCK_TRAVERSAL_DEPTH: usize = 8;

pub(super) const RICH_PATCH_OP_NAMES: &[&str] = &[
    "update_block",
    "replace_block",
    "append_block",
    "append_items",
    "upsert_tab",
];

/// Build a localized, concise final-reply nudge returned by `canvas_rich_patch` so agents keep
/// full updates on the delivered rich brief card and write only an executive brief in chat.
pub fn build_canvas_rich_patch_reply_hint(title: &str, locale: ResolvedLocale) -> String {
    let clean_title = title.trim();
    match locale {
        ResolvedLocale::ZhCn => format!(
            "简报卡「{clean_title}」已增量更新；最终对话回复保持极简导读（1–3 句核心结论、指向此卡片，以及待确认事项或下一步）。"
        ),
        ResolvedLocale::EnUs => format!(
            "Rich brief card updated on canvas (\"{clean_title}\"); keep your final chat reply concise (1-3 sentence outcome, pointer to this card, and any decisions/next steps)."
        ),
    }
}

/// Resolve a `kind: "rich"` artifact widget package by `artifactId` (deterministic widget ID or
/// exact `manifest.artifact.artifact_id` match). Rejects non-artifact widgets and non-`rich` kinds
/// with a clear error message.
pub fn resolve_rich_artifact_widget(
    bus: &EventBus,
    raw_artifact_id: &str,
) -> Result<(String, WidgetPackage), McpError> {
    let trimmed = raw_artifact_id.trim();
    if trimmed.is_empty() || trimmed.len() > 128 || contains_control_chars(trimmed) {
        return Err(McpError::InvalidParams(
            "missing or invalid 'artifactId' (must be 1..=128 chars with no control characters)"
                .into(),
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
                McpError::InvalidParams(format!("rich artifact '{trimmed}' not found"))
            })?,
    };

    let artifact_meta = pkg.manifest.artifact.as_ref().ok_or_else(|| {
        McpError::InvalidParams(format!(
            "widget '{}' is not an artifact card",
            pkg.manifest.id
        ))
    })?;
    if artifact_meta.kind != WidgetArtifactKind::Rich {
        return Err(McpError::InvalidParams(format!(
            "artifact '{}' has kind '{}', expected 'rich' (canvas_rich_patch only supports rich brief cards)",
            artifact_meta.artifact_id,
            artifact_meta.kind.as_str()
        )));
    }

    Ok((artifact_meta.artifact_id.clone(), pkg))
}

fn read_optional_meta_string(
    args: &Value,
    key: &str,
    max_len: usize,
) -> Result<Option<String>, McpError> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if trimmed.len() > max_len || contains_control_chars(trimmed) {
                return Err(McpError::InvalidParams(format!(
                    "invalid '{key}' (exceeds {max_len} chars or contains control characters)"
                )));
            }
            Ok(Some(trimmed.to_string()))
        }
        Some(_) => Err(McpError::InvalidParams(format!("'{key}' must be a string"))),
    }
}

fn read_required_id<'a>(
    obj: &'a Map<String, Value>,
    key: &str,
    op_idx: usize,
) -> Result<&'a str, McpError> {
    let raw = obj
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            McpError::InvalidParams(format!("rich patch op[{op_idx}] missing non-empty '{key}'"))
        })?;
    if raw.len() > 128 || contains_control_chars(raw) {
        return Err(McpError::InvalidParams(format!(
            "rich patch op[{op_idx}] invalid '{key}' (exceeds 128 chars or contains control characters)"
        )));
    }
    Ok(raw)
}

fn validate_rich_block(block: &mut Value, context: &str) -> Result<(), McpError> {
    let block_type = {
        let obj = block
            .as_object()
            .ok_or_else(|| McpError::InvalidParams(format!("{context} must be a JSON object")))?;
        let block_type = obj
            .get("type")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                McpError::InvalidParams(format!("{context} missing non-empty 'type' string"))
            })?;
        if !RICH_BLOCK_TYPES.contains(&block_type) {
            return Err(McpError::InvalidParams(format!(
                "{context} has unsupported block type '{block_type}' (allowed: {})",
                RICH_BLOCK_TYPES.join(", ")
            )));
        }
        if let Some(raw_id) = obj.get("id").filter(|v| !v.is_null()) {
            let id = raw_id
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    McpError::InvalidParams(format!("{context} 'id' must be a non-empty string"))
                })?;
            if id.len() > 128 || contains_control_chars(id) {
                return Err(McpError::InvalidParams(format!(
                    "{context} 'id' exceeds 128 chars or contains control characters"
                )));
            }
        }
        validate_block_faded(obj, context)?;
        block_type.to_string()
    };

    if block_type == "sketch" {
        widget_pkg::validate_and_normalize_sketch_block(block, context)?;
    } else if block_type == "callout" {
        widget_pkg::normalize_callout_block(block);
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
fn find_block_by_id_mut<'a>(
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
fn find_tab_by_id_mut<'a>(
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

fn push_unique_sketch_ids(dst: &mut Vec<String>, ids: impl IntoIterator<Item = String>) {
    for id in ids {
        if !id.is_empty() && !dst.iter().any(|existing| existing == &id) {
            dst.push(id);
        }
    }
}

fn merge_sketch_shapes(
    existing_shapes: &mut Vec<Value>,
    incoming: &[Value],
    op_label: &str,
) -> Result<(), McpError> {
    let mut used_ids: HashSet<String> = existing_shapes
        .iter()
        .filter_map(|shape| {
            shape
                .as_object()
                .and_then(|o| o.get("id"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
        })
        .collect();
    let mut removed_ids: HashSet<String> = HashSet::new();
    let mut next_auto_idx = existing_shapes.len();

    for (item_idx, entry) in incoming.iter().enumerate() {
        let entry_obj = entry.as_object().ok_or_else(|| {
            McpError::InvalidParams(format!(
                "{op_label}: shape[{item_idx}] for 'sketch' must be an object"
            ))
        })?;

        let is_remove = match entry_obj.get("remove") {
            None | Some(Value::Null) => false,
            Some(Value::Bool(b)) => *b,
            Some(_) => {
                return Err(McpError::InvalidParams(format!(
                    "{op_label}: shape[{item_idx}] 'remove' must be a boolean"
                )));
            }
        };

        let explicit_id = match entry_obj.get("id") {
            None | Some(Value::Null) => None,
            Some(Value::String(raw)) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    None
                } else if trimmed.len() > 128 || contains_control_chars(trimmed) {
                    return Err(McpError::InvalidParams(format!(
                        "{op_label}: shape[{item_idx}] invalid 'id'"
                    )));
                } else {
                    Some(trimmed.to_string())
                }
            }
            Some(_) => {
                return Err(McpError::InvalidParams(format!(
                    "{op_label}: shape[{item_idx}] 'id' must be a string"
                )));
            }
        };

        if is_remove {
            let target_id = explicit_id.ok_or_else(|| {
                McpError::InvalidParams(format!(
                    "{op_label}: shape[{item_idx}] with remove=true requires a non-empty 'id'"
                ))
            })?;
            existing_shapes.retain(|shape| {
                shape
                    .as_object()
                    .and_then(|o| o.get("id"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    != Some(target_id.as_str())
            });
            used_ids.remove(&target_id);
            removed_ids.insert(target_id);
            continue;
        }

        let shape_id = match explicit_id {
            Some(id) => id,
            None => loop {
                let candidate = format!("shape-{next_auto_idx}");
                next_auto_idx += 1;
                if used_ids.insert(candidate.clone()) {
                    break candidate;
                }
            },
        };
        removed_ids.remove(&shape_id);
        used_ids.insert(shape_id.clone());

        if let Some(existing_val) = existing_shapes.iter_mut().find(|shape| {
            shape
                .as_object()
                .and_then(|o| o.get("id"))
                .and_then(Value::as_str)
                .map(str::trim)
                == Some(shape_id.as_str())
        }) {
            if let Some(existing_obj) = existing_val.as_object_mut() {
                for (k, v) in entry_obj {
                    if k == "remove" {
                        continue;
                    }
                    if v.is_null() {
                        existing_obj.remove(k);
                    } else {
                        existing_obj.insert(k.clone(), v.clone());
                    }
                }
                existing_obj.insert("id".into(), Value::String(shape_id));
            }
        } else {
            let mut new_obj = Map::new();
            for (k, v) in entry_obj {
                if k == "remove" || v.is_null() {
                    continue;
                }
                new_obj.insert(k.clone(), v.clone());
            }
            new_obj.insert("id".into(), Value::String(shape_id));
            existing_shapes.push(Value::Object(new_obj));
        }
    }

    if !removed_ids.is_empty() {
        existing_shapes.retain(|shape| {
            let Some(obj) = shape.as_object() else {
                return true;
            };
            let has_explicit_points = obj
                .get("points")
                .and_then(Value::as_array)
                .is_some_and(|pts| !pts.is_empty());
            if has_explicit_points {
                return true;
            }
            let dangling_from = obj
                .get("from")
                .and_then(Value::as_str)
                .is_some_and(|id| removed_ids.contains(id.trim()));
            let dangling_to = obj
                .get("to")
                .and_then(Value::as_str)
                .is_some_and(|id| removed_ids.contains(id.trim()));
            !(dangling_from || dangling_to)
        });
    }

    Ok(())
}

fn apply_single_rich_op(
    blocks: &mut Vec<Value>,
    raw_op: &Value,
    op_idx: usize,
    touched_sketch_ids: &mut Vec<String>,
) -> Result<(), McpError> {
    let op_obj = raw_op.as_object().ok_or_else(|| {
        McpError::InvalidParams(format!("rich patch op[{op_idx}] must be a JSON object"))
    })?;
    let op_kind = op_obj
        .get("op")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            McpError::InvalidParams(format!(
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
                    McpError::InvalidParams(format!(
                        "rich patch op[{op_idx}] (update_block) requires object 'patch'"
                    ))
                })?;

            if let Some(raw_type) = patch.get("type") {
                let btype = raw_type
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| {
                        McpError::InvalidParams(format!(
                            "rich patch op[{op_idx}] patch.type must be a non-empty string"
                        ))
                    })?;
                if !RICH_BLOCK_TYPES.contains(&btype) {
                    return Err(McpError::InvalidParams(format!(
                        "rich patch op[{op_idx}] patch.type '{btype}' is unsupported (allowed: {})",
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
                        McpError::InvalidParams(format!(
                            "rich patch op[{op_idx}] patch.id must be a non-empty string"
                        ))
                    })?;
                if id.len() > 128 || contains_control_chars(id) {
                    return Err(McpError::InvalidParams(format!(
                        "rich patch op[{op_idx}] patch.id is invalid"
                    )));
                }
            }

            let merge_shapes = match patch.get("mergeShapes") {
                None | Some(Value::Null) => false,
                Some(Value::Bool(b)) => *b,
                Some(_) => {
                    return Err(McpError::InvalidParams(format!(
                        "rich patch op[{op_idx}] patch.mergeShapes must be a boolean"
                    )));
                }
            };
            validate_block_faded(patch, &format!("rich patch op[{op_idx}] patch"))?;

            let target = find_block_by_id_mut(blocks, block_id, 0).ok_or_else(|| {
                McpError::InvalidParams(format!(
                    "rich patch op[{op_idx}] (update_block): block '{block_id}' not found"
                ))
            })?;
            let target_obj = target.as_object_mut().ok_or_else(|| {
                McpError::InvalidParams(format!(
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
                        McpError::InvalidParams(format!(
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
                        McpError::InvalidParams(format!(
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
            let target_type = target_obj
                .get("type")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            if target_type == "sketch" {
                widget_pkg::validate_and_normalize_sketch_block(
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
            } else if target_type == "callout" {
                widget_pkg::normalize_callout_block(target);
            }
            Ok(())
        }
        "replace_block" => {
            let block_id = read_required_id(op_obj, "blockId", op_idx)?;
            let mut replacement = op_obj.get("block").cloned().ok_or_else(|| {
                McpError::InvalidParams(format!(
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

            let target = find_block_by_id_mut(blocks, block_id, 0).ok_or_else(|| {
                McpError::InvalidParams(format!(
                    "rich patch op[{op_idx}] (replace_block): block '{block_id}' not found"
                ))
            })?;
            *target = replacement;
            push_unique_sketch_ids(touched_sketch_ids, sketch_ids);
            Ok(())
        }
        "append_block" => {
            let mut new_block = op_obj.get("block").cloned().ok_or_else(|| {
                McpError::InvalidParams(format!(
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

            let tab_id = match op_obj.get("tabId") {
                None | Some(Value::Null) => None,
                Some(Value::String(raw)) => {
                    let trimmed = raw.trim();
                    if trimmed.is_empty() {
                        None
                    } else if trimmed.len() > 128 || contains_control_chars(trimmed) {
                        return Err(McpError::InvalidParams(format!(
                            "rich patch op[{op_idx}] (append_block) invalid 'tabId'"
                        )));
                    } else {
                        Some(trimmed.to_string())
                    }
                }
                Some(_) => {
                    return Err(McpError::InvalidParams(format!(
                        "rich patch op[{op_idx}] (append_block) 'tabId' must be a string"
                    )));
                }
            };

            if let Some(tid) = tab_id {
                let tab_obj = find_tab_by_id_mut(blocks, &tid, 0).ok_or_else(|| {
                    McpError::InvalidParams(format!(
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
                        McpError::InvalidParams(format!(
                            "rich patch op[{op_idx}] (append_block): tab '{tid}' has non-array 'blocks'"
                        ))
                    })?;
                tab_blocks.push(new_block);
            } else {
                blocks.push(new_block);
            }
            push_unique_sketch_ids(touched_sketch_ids, appended_sketch_ids);
            Ok(())
        }
        "append_items" => {
            let block_id = read_required_id(op_obj, "blockId", op_idx)?;
            let items = op_obj
                .get("items")
                .and_then(Value::as_array)
                .ok_or_else(|| {
                    McpError::InvalidParams(format!(
                        "rich patch op[{op_idx}] (append_items) requires 'items' array"
                    ))
                })?;
            if items.is_empty() {
                return Err(McpError::InvalidParams(format!(
                    "rich patch op[{op_idx}] (append_items) 'items' must contain at least 1 entry"
                )));
            }

            let target = find_block_by_id_mut(blocks, block_id, 0).ok_or_else(|| {
                McpError::InvalidParams(format!(
                    "rich patch op[{op_idx}] (append_items): block '{block_id}' not found"
                ))
            })?;
            let target_obj = target.as_object_mut().ok_or_else(|| {
                McpError::InvalidParams(format!(
                    "rich patch op[{op_idx}] (append_items): target block '{block_id}' is not an object"
                ))
            })?;
            let block_type = target_obj
                .get("type")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();

            if block_type == "sketch" {
                if !target_obj.contains_key("shapes") {
                    target_obj.insert("shapes".into(), Value::Array(Vec::new()));
                }
                let shapes_arr = target_obj
                    .get_mut("shapes")
                    .and_then(Value::as_array_mut)
                    .ok_or_else(|| {
                        McpError::InvalidParams(format!(
                            "rich patch op[{op_idx}] (append_items): block '{block_id}' field 'shapes' is not an array"
                        ))
                    })?;
                merge_sketch_shapes(
                    shapes_arr,
                    items,
                    &format!("rich patch op[{op_idx}] (append_items)"),
                )?;
                widget_pkg::validate_and_normalize_sketch_block(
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

            let target_field = match block_type.as_str() {
                "timeline" | "checklist" | "status_grid" | "bar_chart" => {
                    for (item_idx, entry) in items.iter().enumerate() {
                        if !entry.is_object() {
                            return Err(McpError::InvalidParams(format!(
                                "rich patch op[{op_idx}] (append_items): item[{item_idx}] for '{block_type}' must be an object"
                            )));
                        }
                    }
                    "items"
                }
                "table" => {
                    for (item_idx, entry) in items.iter().enumerate() {
                        if !entry.is_object() && !entry.is_array() {
                            return Err(McpError::InvalidParams(format!(
                                "rich patch op[{op_idx}] (append_items): row[{item_idx}] for 'table' must be an object or array"
                            )));
                        }
                    }
                    "rows"
                }
                "log" => {
                    for (item_idx, entry) in items.iter().enumerate() {
                        if !entry.is_string() && !entry.is_object() {
                            return Err(McpError::InvalidParams(format!(
                                "rich patch op[{op_idx}] (append_items): entry[{item_idx}] for 'log' must be a string or object"
                            )));
                        }
                    }
                    "entries"
                }
                other => {
                    return Err(McpError::InvalidParams(format!(
                        "rich patch op[{op_idx}] (append_items): block '{block_id}' of type '{other}' does not support append_items (supported: timeline, checklist, status_grid, bar_chart, table, log, sketch)"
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
                    McpError::InvalidParams(format!(
                        "rich patch op[{op_idx}] (append_items): block '{block_id}' field '{target_field}' is not an array"
                    ))
                })?;
            arr.extend(items.iter().cloned());
            Ok(())
        }
        "upsert_tab" => {
            let block_id = read_required_id(op_obj, "blockId", op_idx)?;
            let raw_tab = op_obj
                .get("tab")
                .and_then(Value::as_object)
                .ok_or_else(|| {
                    McpError::InvalidParams(format!(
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
                    McpError::InvalidParams(format!(
                        "rich patch op[{op_idx}] (upsert_tab) tab missing non-empty 'label'"
                    ))
                })?;
            if tab_label.len() > 128 || contains_control_chars(tab_label) {
                return Err(McpError::InvalidParams(format!(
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
                        return Err(McpError::InvalidParams(format!(
                            "rich patch op[{op_idx}] (upsert_tab) tab 'badge' is invalid"
                        )));
                    } else {
                        Some(trimmed.to_string())
                    }
                }
                Some(_) => {
                    return Err(McpError::InvalidParams(format!(
                        "rich patch op[{op_idx}] (upsert_tab) tab 'badge' must be a string"
                    )));
                }
            };
            let mut tab_blocks = raw_tab
                .get("blocks")
                .and_then(Value::as_array)
                .ok_or_else(|| {
                    McpError::InvalidParams(format!(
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

            let mut normalized_tab = Map::new();
            normalized_tab.insert("id".into(), json!(tab_id));
            normalized_tab.insert("label".into(), json!(tab_label));
            if let Some(badge) = tab_badge {
                normalized_tab.insert("badge".into(), json!(badge));
            }
            normalized_tab.insert("blocks".into(), Value::Array(tab_blocks));
            let tab_value = Value::Object(normalized_tab);

            let target = find_block_by_id_mut(blocks, block_id, 0).ok_or_else(|| {
                McpError::InvalidParams(format!(
                    "rich patch op[{op_idx}] (upsert_tab): block '{block_id}' not found"
                ))
            })?;
            let target_obj = target.as_object_mut().ok_or_else(|| {
                McpError::InvalidParams(format!(
                    "rich patch op[{op_idx}] (upsert_tab): target block '{block_id}' is not an object"
                ))
            })?;
            let block_type = target_obj
                .get("type")
                .and_then(Value::as_str)
                .unwrap_or_default();
            if block_type != "tabs" {
                return Err(McpError::InvalidParams(format!(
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
                    McpError::InvalidParams(format!(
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
            Ok(())
        }
        other => Err(McpError::InvalidParams(format!(
            "rich patch op[{op_idx}] unsupported op '{other}' (allowed: {})",
            RICH_PATCH_OP_NAMES.join(", ")
        ))),
    }
}

fn rich_block_object_schema() -> Value {
    json!({
        "type": "object",
        "required": ["type"],
        "additionalProperties": true,
        "properties": {
            "type": { "type": "string", "enum": RICH_BLOCK_TYPES },
            "id": { "type": "string" }
        }
    })
}

fn rich_patch_ops_schema() -> Value {
    json!({
        "type": "array",
        "description": "Ops: update_block(blockId,patch), replace_block(blockId,block), append_block(block,tabId?), append_items(blockId,items; sketch shapes upsert/remove by id), upsert_tab(blockId,tab)",
        "items": {
            "type": "object",
            "required": ["op"],
            "additionalProperties": true,
            "properties": {
                "op": { "type": "string", "enum": RICH_PATCH_OP_NAMES },
                "blockId": { "type": "string" },
                "tabId": { "type": "string" },
                "patch": { "type": "object", "additionalProperties": true },
                "block": rich_block_object_schema(),
                "items": {
                    "type": "array",
                    "items": {
                        "oneOf": [
                            { "type": "object", "additionalProperties": true },
                            { "type": "string" },
                            { "type": "array", "items": {} }
                        ]
                    }
                },
                "tab": {
                    "type": "object",
                    "required": ["id", "label", "blocks"],
                    "additionalProperties": true,
                    "properties": {
                        "id": { "type": "string" },
                        "label": { "type": "string" },
                        "badge": { "type": "string" },
                        "blocks": {
                            "type": "array",
                            "items": rich_block_object_schema()
                        }
                    }
                }
            }
        }
    })
}

impl McpServer {
    pub(super) fn canvas_rich_patch_tool_definition() -> Value {
        json!({
            "name": "canvas_rich_patch",
            "description": "Patch a kind='rich' artifact by artifactId via ops (update_block, replace_block, append_block, append_items, upsert_tab) & metadata. Match [Pulse Hub Context] or canvas_context.appLocale unless explicitly requested by the user; keep code/paths verbatim.",
            "inputSchema": {
                "type": "object",
                "required": ["artifactId"],
                "properties": {
                    "artifactId": { "type": "string" },
                    "title": { "type": "string" },
                    "subtitle": { "type": "string" },
                    "badge": { "type": "string" },
                    "badgeTone": { "type": "string" },
                    "footer": { "type": "string" },
                    "note": { "type": "string" },
                    "surface": { "type": "string", "enum": ["card", "whiteboard"] },
                    "inkStyle": { "type": "string", "enum": ["clean", "hand"] },
                    "ops": rich_patch_ops_schema()
                }
            }
        })
    }

    pub(super) fn tool_canvas_rich_patch(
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

        let (canonical_artifact_id, mut pkg) =
            resolve_rich_artifact_widget(&self.bus, raw_artifact_id)?;
        if let Some(obs_caller) = caller.filter(|c| c.is_observer) {
            if let Some(existing_owner) = pkg
                .manifest
                .artifact
                .as_ref()
                .and_then(|meta| meta.source_session_id.as_deref())
            {
                if existing_owner != obs_caller.session_id {
                    return Err(McpError::ObserverToolForbidden(format!(
                        "canvas_rich_patch: artifact '{canonical_artifact_id}' belongs to another session"
                    )));
                }
            }
        }
        let widget_id = pkg.manifest.id.clone();

        let title = read_optional_meta_string(&args, "title", 200)?;
        let subtitle = read_optional_meta_string(&args, "subtitle", 400)?;
        let badge = read_optional_meta_string(&args, "badge", 64)?;
        let badge_tone = read_optional_meta_string(&args, "badgeTone", 32)?;
        let footer = read_optional_meta_string(&args, "footer", 1024)?;
        let note = read_optional_meta_string(&args, "note", widget_pkg::MAX_RICH_NOTE_LEN)?;
        let surface = args
            .get("surface")
            .map(validate_rich_surface_value)
            .transpose()?
            .flatten();
        let ink_style = args
            .get("inkStyle")
            .map(validate_rich_ink_style_value)
            .transpose()?
            .flatten();

        let raw_ops: Vec<Value> = match args.get("ops") {
            None | Some(Value::Null) => Vec::new(),
            Some(Value::Array(arr)) => {
                if arr.len() > MAX_RICH_PATCH_OPS {
                    return Err(McpError::InvalidParams(format!(
                        "'ops' exceeds maximum batch size of {MAX_RICH_PATCH_OPS} operations"
                    )));
                }
                arr.clone()
            }
            Some(_) => {
                return Err(McpError::InvalidParams("'ops' must be an array".into()));
            }
        };

        let has_meta_update = title.is_some()
            || subtitle.is_some()
            || badge.is_some()
            || badge_tone.is_some()
            || footer.is_some()
            || surface.is_some()
            || ink_style.is_some();
        if raw_ops.is_empty() && !has_meta_update {
            return Err(McpError::InvalidParams(
                "provide at least one operation in 'ops' or a top-level metadata update (title, subtitle, badge, badgeTone, footer)"
                    .into(),
            ));
        }

        let store = self.bus.store();
        let existing_state = store
            .get_widget_state(&widget_id)?
            .map(|rec| rec.state)
            .unwrap_or_else(|| {
                json!({
                    "title": pkg.manifest.name,
                    "blocks": []
                })
            });

        let mut next_state = existing_state.as_object().cloned().ok_or_else(|| {
            McpError::InvalidParams(format!(
                "stored state for rich artifact '{canonical_artifact_id}' is not a JSON object"
            ))
        })?;

        if let Some(ref next_title) = title {
            pkg.manifest.name = next_title.clone();
            next_state.insert("title".into(), json!(next_title));
        }
        if let Some(sub) = subtitle {
            next_state.insert("subtitle".into(), json!(sub));
        }
        if let Some(b) = badge {
            next_state.insert("badge".into(), json!(b));
        }
        if let Some(bt) = badge_tone {
            next_state.insert("badgeTone".into(), json!(bt));
        }
        if let Some(f) = footer {
            next_state.insert("footer".into(), json!(f));
        }
        if let Some(s) = surface {
            next_state.insert("surface".into(), json!(s));
        }
        if let Some(ink) = ink_style {
            next_state.insert("inkStyle".into(), json!(ink));
        }

        let mut blocks = match next_state.get("blocks") {
            Some(Value::Array(arr)) => arr.clone(),
            None | Some(Value::Null) => Vec::new(),
            Some(_) => {
                return Err(McpError::InvalidParams(format!(
                    "stored state.blocks for rich artifact '{canonical_artifact_id}' is not an array"
                )));
            }
        };

        let mut touched_sketch_ids: Vec<String> = Vec::new();
        for (idx, op) in raw_ops.iter().enumerate() {
            apply_single_rich_op(&mut blocks, op, idx, &mut touched_sketch_ids)?;
        }

        let block_count = blocks.len();
        let layout_warnings = widget_pkg::collect_sketch_layout_warnings_in_blocks(&blocks);
        next_state.insert("blocks".into(), Value::Array(blocks));
        let next_state_val = Value::Object(next_state);

        let now_ms = EventBus::now_ms();
        let next_version = if let Some(ref mut meta) = pkg.manifest.artifact {
            meta.version = meta.version.saturating_add(1);
            meta.version
        } else {
            1
        };
        pkg.manifest.version = format!("0.{next_version}.0");
        let title_for_reply = pkg.manifest.name.clone();
        let applied_ops = raw_ops.len();

        let outcome = self
            .widget_service
            .upsert_artifact_widget(UpsertArtifactWidgetInput {
                package: pkg,
                state: Some(next_state_val.clone()),
                rich_step: Some(RichStepInput {
                    artifact_id: canonical_artifact_id.clone(),
                    note: note.clone(),
                }),
                layout: None,
                source_sync: ArtifactSourceSync::Unchanged,
                now_ms: Some(now_ms),
                event_payload: json!({
                    "widgetId": widget_id,
                    "artifactId": canonical_artifact_id,
                    "kind": WidgetArtifactKind::Rich.as_str(),
                    "title": title_for_reply,
                    "version": next_version,
                    "updatedAt": now_ms,
                    "updated": true,
                    "patched": true,
                    "appliedOps": applied_ops,
                    "blockCount": block_count,
                    "state": next_state_val,
                }),
                origin: Origin::McpCanvasRichPatch,
            })?;
        let step_seq = outcome.rich_step_seq.unwrap_or(1);

        tracing::info!(
            widget_id = %widget_id,
            artifact_id = %canonical_artifact_id,
            version = next_version,
            step_seq,
            applied_ops,
            block_count,
            "patched rich brief artifact via MCP"
        );

        let app_locale = store
            .load_desktop_settings()?
            .locale
            .resolve_with(detect_system_locale);
        let reply_hint = build_canvas_rich_patch_reply_hint(&title_for_reply, app_locale);

        let mut resp = json!({
            "ok": true,
            "widgetId": widget_id,
            "artifactId": canonical_artifact_id,
            "title": title_for_reply,
            "version": next_version,
            "stepSeq": step_seq,
            "updatedAt": now_ms,
            "appliedOps": applied_ops,
            "blockCount": block_count,
            "replyHint": reply_hint,
        });
        if !touched_sketch_ids.is_empty() {
            if let Some(obj) = resp.as_object_mut() {
                obj.insert("sketchBlockIds".into(), json!(touched_sketch_ids));
            }
        }
        if !layout_warnings.is_empty() {
            if let Some(obj) = resp.as_object_mut() {
                obj.insert("layoutWarnings".into(), json!(layout_warnings));
            }
        }
        Ok(resp)
    }
}
