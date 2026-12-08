use super::tools_deliver::{sanitize_artifact_slug, ARTIFACT_WIDGET_ID_PREFIX, RICH_BLOCK_TYPES};
use super::{McpError, McpServer};
use core_bus::EventBus;
use serde_json::{json, Map, Value};
use widget_pkg::{contains_control_chars, ResolvedLocale, WidgetArtifactKind, WidgetPackage};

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

fn validate_rich_block(block: &Value, context: &str) -> Result<(), McpError> {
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

fn apply_single_rich_op(
    blocks: &mut Vec<Value>,
    raw_op: &Value,
    op_idx: usize,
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
            for (k, v) in patch {
                target_obj.insert(k.clone(), v.clone());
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
                &replacement,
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

            let target = find_block_by_id_mut(blocks, block_id, 0).ok_or_else(|| {
                McpError::InvalidParams(format!(
                    "rich patch op[{op_idx}] (replace_block): block '{block_id}' not found"
                ))
            })?;
            *target = replacement;
            Ok(())
        }
        "append_block" => {
            let new_block = op_obj.get("block").cloned().ok_or_else(|| {
                McpError::InvalidParams(format!(
                    "rich patch op[{op_idx}] (append_block) requires 'block' object"
                ))
            })?;
            validate_rich_block(
                &new_block,
                &format!("rich patch op[{op_idx}] (append_block) block"),
            )?;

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
                        "rich patch op[{op_idx}] (append_items): block '{block_id}' of type '{other}' does not support append_items (supported: timeline, checklist, status_grid, bar_chart, table, log)"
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
            let tab_blocks = raw_tab
                .get("blocks")
                .and_then(Value::as_array)
                .ok_or_else(|| {
                    McpError::InvalidParams(format!(
                        "rich patch op[{op_idx}] (upsert_tab) tab requires 'blocks' array"
                    ))
                })?;
            for (b_idx, b) in tab_blocks.iter().enumerate() {
                validate_rich_block(
                    b,
                    &format!("rich patch op[{op_idx}] (upsert_tab) tab.blocks[{b_idx}]"),
                )?;
            }

            let mut normalized_tab = Map::new();
            normalized_tab.insert("id".into(), json!(tab_id));
            normalized_tab.insert("label".into(), json!(tab_label));
            if let Some(badge) = tab_badge {
                normalized_tab.insert("badge".into(), json!(badge));
            }
            normalized_tab.insert("blocks".into(), Value::Array(tab_blocks.clone()));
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
            Ok(())
        }
        other => Err(McpError::InvalidParams(format!(
            "rich patch op[{op_idx}] unsupported op '{other}' (allowed: {})",
            RICH_PATCH_OP_NAMES.join(", ")
        ))),
    }
}

fn rich_block_object_schema(description: &str) -> Value {
    json!({
        "type": "object",
        "required": ["type"],
        "additionalProperties": true,
        "description": description,
        "properties": {
            "type": {
                "type": "string",
                "enum": RICH_BLOCK_TYPES,
                "description": format!(
                    "Rich Block discriminator. Allowed values: {}.",
                    RICH_BLOCK_TYPES.join(", ")
                )
            },
            "id": {
                "type": "string",
                "description": "Optional stable block ID for targeting future canvas_rich_patch operations."
            }
        }
    })
}

impl McpServer {
    pub(super) fn canvas_rich_patch_tool_definition() -> Value {
        json!({
            "name": "canvas_rich_patch",
            "description": "Incrementally patch an existing `kind: 'rich'` brief card in place by artifactId with low-token atomic operations (update_block, replace_block, append_block, append_items, upsert_tab) and optional top-level metadata updates (subtitle, badge, badgeTone, footer). Recursively targets blocks by `id` inside row, grid, and tabs containers, persists updated state, increments version, and broadcasts hub.widget.updated for flicker-free live refresh. Write user-facing display fields (subtitle, badge, footer, block labels/titles/summaries, timeline/checklist/table/log text) in the language explicitly requested by the user, or otherwise match the active app locale (see [Pulse Hub Context] or canvas_context.appLocale); keep code symbols, file paths, and commands verbatim.",
            "inputSchema": {
                "type": "object",
                "required": ["artifactId"],
                "properties": {
                    "artifactId": {
                        "type": "string",
                        "description": "Target rich artifactId previously created via canvas_deliver(kind: 'rich')."
                    },
                    "subtitle": {
                        "type": "string",
                        "description": "Optional top-level subtitle update."
                    },
                    "badge": {
                        "type": "string",
                        "description": "Optional top-level status badge text update."
                    },
                    "badgeTone": {
                        "type": "string",
                        "description": "Optional top-level badge tone (success | warning | danger | accent | muted)."
                    },
                    "footer": {
                        "type": "string",
                        "description": "Optional top-level footer text update."
                    },
                    "ops": {
                        "type": "array",
                        "maxItems": MAX_RICH_PATCH_OPS,
                        "description": "Ordered atomic patch operations applied to state.blocks (recursively resolving blockId inside row/grid/tabs): update_block({ op, blockId, patch }), replace_block({ op, blockId, block }), append_block({ op, block, tabId? }), append_items({ op, blockId, items }), or upsert_tab({ op, blockId, tab: { id, label, badge?, blocks } }).",
                        "items": {
                            "type": "object",
                            "required": ["op"],
                            "additionalProperties": true,
                            "properties": {
                                "op": {
                                    "type": "string",
                                    "enum": RICH_PATCH_OP_NAMES,
                                    "description": format!(
                                        "Rich patch operation discriminator. Allowed values: {}.",
                                        RICH_PATCH_OP_NAMES.join(", ")
                                    )
                                },
                                "blockId": {
                                    "type": "string",
                                    "description": "Target block `id` for update_block, replace_block, append_items, or upsert_tab (recursively matched inside row, grid, and tabs)."
                                },
                                "tabId": {
                                    "type": "string",
                                    "description": "Optional target tab `id` for append_block (appends to that tab's blocks instead of top-level blocks)."
                                },
                                "patch": {
                                    "type": "object",
                                    "additionalProperties": true,
                                    "description": "Shallow-merged property updates for update_block (e.g. { value, delta, tone, detail, label })."
                                },
                                "block": rich_block_object_schema(
                                    "Complete SchemaCard Rich Block object for replace_block or append_block."
                                ),
                                "items": {
                                    "type": "array",
                                    "minItems": 1,
                                    "description": "Entries to append for append_items: objects for timeline/checklist/status_grid/bar_chart, objects or cell arrays for table rows, strings or { time?, level?, message } objects for log entries.",
                                    "items": {
                                        "oneOf": [
                                            {
                                                "type": "object",
                                                "additionalProperties": true
                                            },
                                            {
                                                "type": "string"
                                            },
                                            {
                                                "type": "array",
                                                "items": {}
                                            }
                                        ]
                                    }
                                },
                                "tab": {
                                    "type": "object",
                                    "required": ["id", "label", "blocks"],
                                    "additionalProperties": true,
                                    "description": "Tab definition for upsert_tab ({ id, label, badge?, blocks }).",
                                    "properties": {
                                        "id": {
                                            "type": "string",
                                            "description": "Stable tab identifier."
                                        },
                                        "label": {
                                            "type": "string",
                                            "description": "Tab display label."
                                        },
                                        "badge": {
                                            "type": "string",
                                            "description": "Optional short tab badge."
                                        },
                                        "blocks": {
                                            "type": "array",
                                            "description": "Rich blocks rendered inside this tab.",
                                            "items": rich_block_object_schema(
                                                "Rich Block rendered inside the tab."
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        })
    }

    pub(super) fn tool_canvas_rich_patch(&self, args: Value) -> Result<Value, McpError> {
        let raw_artifact_id = args
            .get("artifactId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| McpError::InvalidParams("missing 'artifactId'".into()))?;

        let (canonical_artifact_id, mut pkg) =
            resolve_rich_artifact_widget(&self.bus, raw_artifact_id)?;
        let widget_id = pkg.manifest.id.clone();

        let subtitle = read_optional_meta_string(&args, "subtitle", 400)?;
        let badge = read_optional_meta_string(&args, "badge", 64)?;
        let badge_tone = read_optional_meta_string(&args, "badgeTone", 32)?;
        let footer = read_optional_meta_string(&args, "footer", 1024)?;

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

        let has_meta_update =
            subtitle.is_some() || badge.is_some() || badge_tone.is_some() || footer.is_some();
        if raw_ops.is_empty() && !has_meta_update {
            return Err(McpError::InvalidParams(
                "provide at least one operation in 'ops' or a top-level metadata update (subtitle, badge, badgeTone, footer)"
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

        let mut blocks = match next_state.get("blocks") {
            Some(Value::Array(arr)) => arr.clone(),
            None | Some(Value::Null) => Vec::new(),
            Some(_) => {
                return Err(McpError::InvalidParams(format!(
                    "stored state.blocks for rich artifact '{canonical_artifact_id}' is not an array"
                )));
            }
        };

        for (idx, op) in raw_ops.iter().enumerate() {
            apply_single_rich_op(&mut blocks, op, idx)?;
        }

        let block_count = blocks.len();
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

        store.upsert_widget(&pkg, now_ms)?;
        store.save_widget_state(&widget_id, &next_state_val, now_ms)?;

        let applied_ops = raw_ops.len();
        self.bus.publish(
            "hub.widget.updated",
            json!({
                "widgetId": widget_id,
                "artifactId": canonical_artifact_id,
                "kind": WidgetArtifactKind::Rich.as_str(),
                "version": next_version,
                "updatedAt": now_ms,
                "updated": true,
                "patched": true,
                "appliedOps": applied_ops,
                "blockCount": block_count,
                "state": next_state_val,
            }),
            "mcp:canvas_rich_patch",
        );

        tracing::info!(
            widget_id = %widget_id,
            artifact_id = %canonical_artifact_id,
            version = next_version,
            applied_ops,
            block_count,
            "patched rich brief artifact via MCP"
        );

        let app_locale = store.load_desktop_settings()?.locale.resolve();
        let reply_hint = build_canvas_rich_patch_reply_hint(&pkg.manifest.name, app_locale);

        Ok(json!({
            "ok": true,
            "widgetId": widget_id,
            "artifactId": canonical_artifact_id,
            "title": pkg.manifest.name,
            "version": next_version,
            "updatedAt": now_ms,
            "appliedOps": applied_ops,
            "blockCount": block_count,
            "replyHint": reply_hint,
        }))
    }
}
