use crate::error::ContractError;
use crate::sketch::{normalize_sketch_color, normalize_sketch_style};
use crate::validation::contains_control_chars;
use serde_json::{Map, Value};
use std::collections::HashSet;

pub const MAX_FLOW_NODES: usize = 120;
pub const MAX_FLOW_EDGES: usize = 300;
pub const MAX_FLOW_GROUPS: usize = 40;
pub const MAX_FLOW_ID_LEN: usize = 128;
pub const MAX_FLOW_LABEL_LEN: usize = 200;
pub const MAX_FLOW_SUBLABEL_LEN: usize = 400;

pub const FLOW_SHAPES: &[&str] = &["rect", "ellipse", "diamond"];
pub const FLOW_STATES: &[&str] = &["todo", "doing", "done", "failed", "dim"];
pub const FLOW_DIRECTIONS: &[&str] = &["LR", "TB"];

/// Normalize a `flow` direction string (`"LR" | "TB"`, accepting Drawcast `"right"` / `"down"` aliases).
pub fn normalize_flow_direction(raw: Option<&str>) -> &'static str {
    match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
        Some("tb") | Some("down") => "TB",
        Some("lr") | Some("right") => "LR",
        _ => "LR",
    }
}

/// Normalize a `flow` node shape (`"rect" | "ellipse" | "diamond"`, accepting common aliases).
pub fn normalize_flow_shape(raw: Option<&str>) -> &'static str {
    match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
        Some("ellipse") | Some("circle") | Some("oval") => "ellipse",
        Some("diamond") | Some("rhombus") => "diamond",
        _ => "rect",
    }
}

/// Normalize a `flow` node lifecycle state (`"todo" | "doing" | "done" | "failed" | "dim"`).
pub fn normalize_flow_state(raw: Option<&str>) -> Option<&'static str> {
    match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
        Some("todo") | Some("pending") | Some("queued") => Some("todo"),
        Some("doing") | Some("active") | Some("running") | Some("in_progress")
        | Some("in-progress") => Some("doing"),
        Some("done") | Some("completed") | Some("complete") | Some("success") | Some("ok") => {
            Some("done")
        }
        Some("failed") | Some("fail") | Some("error") => Some("failed"),
        Some("dim") | Some("muted") | Some("faded") | Some("skipped") => Some("dim"),
        _ => None,
    }
}

fn sanitize_trimmed_str(raw: &str, max_len: usize) -> Option<String> {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if matches!(c, '\r' | '\n' | '\t') {
                ' '
            } else {
                c
            }
        })
        .filter(|c| !c.is_control())
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed.chars().take(max_len).collect())
}

fn normalize_flow_group(
    raw: &Value,
    idx: usize,
    context: &str,
) -> Result<Option<Value>, ContractError> {
    let obj = raw.as_object().ok_or_else(|| {
        ContractError::InvalidManifest(format!("{context}.groups[{idx}] must be a JSON object"))
    })?;
    let raw_id = obj
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            ContractError::InvalidManifest(format!(
                "{context}.groups[{idx}] missing non-empty string 'id'"
            ))
        })?;
    if raw_id.len() > MAX_FLOW_ID_LEN || contains_control_chars(raw_id) {
        return Err(ContractError::InvalidManifest(format!(
            "{context}.groups[{idx}] 'id' exceeds {MAX_FLOW_ID_LEN} chars or contains control characters"
        )));
    }

    let mut out = Map::new();
    out.insert("id".into(), Value::String(raw_id.to_string()));
    if let Some(label) = obj
        .get("label")
        .or_else(|| obj.get("title"))
        .and_then(Value::as_str)
        .and_then(|s| sanitize_trimmed_str(s, MAX_FLOW_LABEL_LEN))
    {
        out.insert("label".into(), Value::String(label));
    }
    if let Some(raw_color) = obj.get("color").and_then(Value::as_str) {
        out.insert(
            "color".into(),
            Value::String(normalize_sketch_color(Some(raw_color)).into()),
        );
    }
    Ok(Some(Value::Object(out)))
}

fn normalize_flow_node(
    raw: &Value,
    idx: usize,
    context: &str,
    seen_ids: &mut HashSet<String>,
) -> Result<Option<Value>, ContractError> {
    let obj = raw.as_object().ok_or_else(|| {
        ContractError::InvalidManifest(format!("{context}.nodes[{idx}] must be a JSON object"))
    })?;

    let id = match obj.get("id").and_then(Value::as_str) {
        Some(raw_id) => {
            let trimmed = raw_id.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if contains_control_chars(trimmed) {
                return Err(ContractError::InvalidManifest(format!(
                    "{context}.nodes[{idx}] 'id' contains control characters"
                )));
            }
            trimmed.chars().take(MAX_FLOW_ID_LEN).collect::<String>()
        }
        None => format!("node-{idx}"),
    };

    if !seen_ids.insert(id.clone()) {
        return Ok(None);
    }

    let label = obj
        .get("label")
        .or_else(|| obj.get("text"))
        .or_else(|| obj.get("title"))
        .and_then(Value::as_str)
        .and_then(|s| sanitize_trimmed_str(s, MAX_FLOW_LABEL_LEN))
        .unwrap_or_else(|| id.clone());

    let mut out = Map::new();
    out.insert("id".into(), Value::String(id));
    out.insert("label".into(), Value::String(label));

    let sublabel = obj
        .get("sublabel")
        .and_then(Value::as_str)
        .and_then(|s| sanitize_trimmed_str(s, MAX_FLOW_SUBLABEL_LEN))
        .or_else(|| {
            obj.get("sub")
                .and_then(Value::as_str)
                .and_then(|s| sanitize_trimmed_str(s, MAX_FLOW_SUBLABEL_LEN))
        });
    if let Some(sub) = sublabel {
        out.insert("sublabel".into(), Value::String(sub));
    }

    if let Some(raw_shape) = obj.get("shape").and_then(Value::as_str) {
        out.insert(
            "shape".into(),
            Value::String(normalize_flow_shape(Some(raw_shape)).into()),
        );
    }

    if let Some(raw_color) = obj.get("color").and_then(Value::as_str) {
        out.insert(
            "color".into(),
            Value::String(normalize_sketch_color(Some(raw_color)).into()),
        );
    }

    if let Some(raw_state) = obj.get("state").and_then(Value::as_str) {
        if let Some(norm_state) = normalize_flow_state(Some(raw_state)) {
            out.insert("state".into(), Value::String(norm_state.into()));
        }
    }

    if let Some(raw_tone) = obj.get("tone").and_then(Value::as_str) {
        if let Some(clean_tone) = sanitize_trimmed_str(raw_tone, 32) {
            out.insert("tone".into(), Value::String(clean_tone));
        }
    }

    if let Some(raw_group) = obj.get("group").and_then(Value::as_str) {
        if let Some(clean_group) = sanitize_trimmed_str(raw_group, MAX_FLOW_ID_LEN) {
            out.insert("group".into(), Value::String(clean_group));
        }
    }

    if let Some(raw_tab) = obj.get("targetTab").and_then(Value::as_str) {
        if let Some(clean_tab) = sanitize_trimmed_str(raw_tab, MAX_FLOW_ID_LEN) {
            out.insert("targetTab".into(), Value::String(clean_tab));
        }
    }

    Ok(Some(Value::Object(out)))
}

fn normalize_flow_edge(
    raw: &Value,
    idx: usize,
    context: &str,
) -> Result<Option<Value>, ContractError> {
    let obj = raw.as_object().ok_or_else(|| {
        ContractError::InvalidManifest(format!("{context}.edges[{idx}] must be a JSON object"))
    })?;

    let Some(from) = obj
        .get("from")
        .and_then(Value::as_str)
        .and_then(|s| sanitize_trimmed_str(s, MAX_FLOW_ID_LEN))
    else {
        return Ok(None);
    };
    let Some(to) = obj
        .get("to")
        .and_then(Value::as_str)
        .and_then(|s| sanitize_trimmed_str(s, MAX_FLOW_ID_LEN))
    else {
        return Ok(None);
    };

    let mut out = Map::new();
    if let Some(id) = obj
        .get("id")
        .and_then(Value::as_str)
        .and_then(|s| sanitize_trimmed_str(s, MAX_FLOW_ID_LEN))
    {
        out.insert("id".into(), Value::String(id));
    }
    out.insert("from".into(), Value::String(from));
    out.insert("to".into(), Value::String(to));

    if let Some(label) = obj
        .get("label")
        .and_then(Value::as_str)
        .and_then(|s| sanitize_trimmed_str(s, MAX_FLOW_LABEL_LEN))
    {
        out.insert("label".into(), Value::String(label));
    }
    if obj.get("dashed").and_then(Value::as_bool) == Some(true) {
        out.insert("dashed".into(), Value::Bool(true));
    }
    if let Some(raw_tone) = obj.get("tone").and_then(Value::as_str) {
        if let Some(clean_tone) = sanitize_trimmed_str(raw_tone, 32) {
            out.insert("tone".into(), Value::String(clean_tone));
        }
    }
    if let Some(raw_color) = obj.get("color").and_then(Value::as_str) {
        out.insert(
            "color".into(),
            Value::String(normalize_sketch_color(Some(raw_color)).into()),
        );
    }

    Ok(Some(Value::Object(out)))
}

/// Validate and normalize a `type: "flow"` (or alias `"diagram"`) block across
/// `canvas_deliver`, `canvas_rich_patch`, and Living Graph node `blocks`.
pub fn validate_and_normalize_flow_block(
    block: &mut Value,
    context: &str,
) -> Result<(), ContractError> {
    let obj = block.as_object_mut().ok_or_else(|| {
        ContractError::InvalidManifest(format!("{context} (flow) must be a JSON object"))
    })?;

    obj.insert("type".into(), Value::String("flow".into()));

    if let Some(raw_label) = obj
        .get("label")
        .or_else(|| obj.get("title"))
        .and_then(Value::as_str)
        .and_then(|s| sanitize_trimmed_str(s, MAX_FLOW_LABEL_LEN))
    {
        obj.insert("label".into(), Value::String(raw_label));
    } else if obj.get("label").is_some_and(|v| !v.is_null()) {
        obj.remove("label");
    }

    let dir = normalize_flow_direction(obj.get("direction").and_then(Value::as_str));
    obj.insert("direction".into(), Value::String(dir.into()));

    if let Some(raw_style) = obj.get("style").and_then(Value::as_str) {
        obj.insert(
            "style".into(),
            Value::String(normalize_sketch_style(Some(raw_style)).into()),
        );
    } else if obj.get("style").is_some_and(|v| !v.is_null()) {
        obj.remove("style");
    }

    if let Some(raw_groups) = obj.get("groups").filter(|v| !v.is_null()) {
        let arr = raw_groups.as_array().ok_or_else(|| {
            ContractError::InvalidManifest(format!("{context} (flow) 'groups' must be an array"))
        })?;
        let mut norm_groups = Vec::with_capacity(arr.len().min(MAX_FLOW_GROUPS));
        let mut seen_group_ids = HashSet::new();
        for (idx, g) in arr.iter().take(MAX_FLOW_GROUPS).enumerate() {
            if let Some(clean_g) = normalize_flow_group(g, idx, context)? {
                if let Some(gid) = clean_g.get("id").and_then(Value::as_str) {
                    if seen_group_ids.insert(gid.to_string()) {
                        norm_groups.push(clean_g);
                    }
                }
            }
        }
        obj.insert("groups".into(), Value::Array(norm_groups));
    } else if obj.get("groups").is_some_and(Value::is_null) {
        obj.remove("groups");
    }

    let mut seen_node_ids = HashSet::new();
    let norm_nodes = match obj.get("nodes") {
        None | Some(Value::Null) => Vec::new(),
        Some(raw_nodes) => {
            let arr = raw_nodes.as_array().ok_or_else(|| {
                ContractError::InvalidManifest(format!("{context} (flow) 'nodes' must be an array"))
            })?;
            let mut out = Vec::with_capacity(arr.len().min(MAX_FLOW_NODES));
            for (idx, n) in arr.iter().take(MAX_FLOW_NODES).enumerate() {
                if let Some(clean_n) = normalize_flow_node(n, idx, context, &mut seen_node_ids)? {
                    out.push(clean_n);
                }
            }
            out
        }
    };
    obj.insert("nodes".into(), Value::Array(norm_nodes));

    let norm_edges = match obj.get("edges") {
        None | Some(Value::Null) => Vec::new(),
        Some(raw_edges) => {
            let arr = raw_edges.as_array().ok_or_else(|| {
                ContractError::InvalidManifest(format!("{context} (flow) 'edges' must be an array"))
            })?;
            let mut out = Vec::with_capacity(arr.len().min(MAX_FLOW_EDGES));
            for (idx, e) in arr.iter().take(MAX_FLOW_EDGES).enumerate() {
                if let Some(clean_e) = normalize_flow_edge(e, idx, context)? {
                    out.push(clean_e);
                }
            }
            out
        }
    };
    obj.insert("edges".into(), Value::Array(norm_edges));

    // Drop alias fields that have been normalized onto canonical keys
    obj.remove("title");

    Ok(())
}

/// Normalize a raw Rich Block type discriminator (`"diagram"` -> `"flow"`).
pub fn normalize_rich_block_type_alias(raw_type: &str) -> &str {
    if raw_type.trim().eq_ignore_ascii_case("diagram") {
        "flow"
    } else {
        raw_type.trim()
    }
}
