pub mod acp;
pub mod canvas;
pub mod deliver;
pub mod graph;
pub mod hitl;
pub mod rich_patch;
pub mod rule;
pub mod schedule;
pub mod widget;

pub use acp::{
    AcpArchiveArgs, AcpCancelArgs, AcpDeleteArgs, AcpListArgs, AcpReadArgs, AcpSendArgs,
    AcpSpawnArgs,
};
pub use canvas::{
    CanvasAutoLayoutArgs, CanvasContextArgs, CanvasCreateArgs, CanvasLayoutArgs, CanvasListArgs,
};
pub use deliver::{CanvasDeliverArgs, CanvasDeliverContentArg};
pub use graph::{CanvasGraphPatchArgs, CanvasGraphReadArgs};
pub use hitl::{UiAskArgs, UiPresentArgs};
pub use rich_patch::CanvasRichPatchArgs;
pub use rule::{RuleDeleteArgs, RuleListArgs, RuleUpsertArgs};
pub use schedule::{ScheduleDeleteArgs, ScheduleListArgs, ScheduleUpsertArgs};
pub use widget::{
    TopicInspectArgs, TopicListArgs, VerifySampleEventArg, WidgetDeleteArgs, WidgetExportArgs,
    WidgetListArgs, WidgetReadArgs, WidgetVerifyArgs, WidgetWriteArgs,
};

use super::McpError;
use schemars::r#gen::SchemaSettings;
use schemars::JsonSchema;
use serde::{Deserialize, Deserializer};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet};

pub(crate) fn deserialize_null_default<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    T: Default + Deserialize<'de>,
    D: Deserializer<'de>,
{
    let opt = Option::<T>::deserialize(deserializer)?;
    Ok(opt.unwrap_or_default())
}

pub(crate) fn parse_mcp_args<T: for<'de> Deserialize<'de>>(args: Value) -> Result<T, McpError> {
    let normalized = if args.is_null() { json!({}) } else { args };
    serde_json::from_value::<T>(normalized).map_err(|e| McpError::InvalidParams(e.to_string()))
}

pub(crate) fn req_trimmed_field(raw: &str, key: &str) -> Result<String, McpError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(McpError::InvalidParams(format!("missing '{key}'")));
    }
    Ok(trimmed.to_string())
}

pub(crate) fn opt_trimmed_field(raw: Option<String>) -> Option<String> {
    raw.and_then(|s| {
        let trimmed = s.trim();
        (!trimmed.is_empty()).then(|| trimmed.to_string())
    })
}

/// Generate a compact, MCP-client-compatible JSON Schema from a Rust `JsonSchema` type.
///
/// - Strips `$schema` and root `title`.
/// - Represents `Option<T>` cleanly as `T` (without `["...", "null"]` unions).
/// - Strips `minItems` / `maxItems` (unsupported by Gemini/AGY strict validators).
/// - Flattens `RichBlock` `allOf` wrappers and drops its `Unknown` fallback from MCP input schemas.
/// - Inlines non-recursive definitions when small or single-use; keeps recursive / shared large
///   definitions (e.g. `RichBlock`) once under `definitions` to avoid schema bloat.
pub fn mcp_input_schema<T: JsonSchema>() -> Value {
    let settings = SchemaSettings::draft07().with(|s| {
        s.meta_schema = None;
        s.option_nullable = false;
        s.option_add_null_type = false;
        s.inline_subschemas = false;
    });
    let root = settings.into_generator().into_root_schema_for::<T>();
    let mut val = serde_json::to_value(root)
        .unwrap_or_else(|_| json!({ "type": "object", "properties": {} }));
    normalize_mcp_root_schema(&mut val);
    val
}

fn normalize_mcp_root_schema(root: &mut Value) {
    let Some(root_obj) = root.as_object_mut() else {
        return;
    };
    root_obj.remove("$schema");
    root_obj.remove("title");
    if root_obj.get("type").and_then(Value::as_str) == Some("object")
        && !root_obj.contains_key("properties")
    {
        root_obj.insert("properties".to_string(), json!({}));
    }

    if let Some(Value::Object(defs)) = root_obj.get_mut("definitions") {
        flatten_rich_block_definition(defs);
    }

    normalize_schema_node(root, false);

    inline_small_or_single_definitions(root);
    normalize_schema_node(root, false);
}

fn flatten_rich_block_definition(defs: &mut Map<String, Value>) {
    let Some(mut rich_block) = defs.remove("RichBlock") else {
        return;
    };

    if let Some(one_of) = rich_block.get_mut("oneOf").and_then(Value::as_array_mut) {
        let mut flattened_variants = Vec::new();
        for branch in one_of.drain(..) {
            let Some(all_of) = branch.get("allOf").and_then(Value::as_array) else {
                // Skip the untyped `Unknown` fallback branch (`{ type: "object", properties: { type: { type: "string" } } }`).
                continue;
            };
            if all_of.len() != 2 {
                flattened_variants.push(branch);
                continue;
            }
            let tag_branch = &all_of[0];
            let inner_ref = all_of[1]
                .get("$ref")
                .and_then(Value::as_str)
                .and_then(|r| r.strip_prefix("#/definitions/"));

            let Some(def_name) = inner_ref else {
                flattened_variants.push(branch);
                continue;
            };
            let Some(mut inner_schema) = defs.get(def_name).cloned() else {
                flattened_variants.push(branch);
                continue;
            };

            if let (Some(inner_obj), Some(tag_type_prop)) = (
                inner_schema.as_object_mut(),
                tag_branch.pointer("/properties/type").cloned(),
            ) {
                let props = inner_obj
                    .entry("properties")
                    .or_insert_with(|| Value::Object(Map::new()));
                if let Some(props_map) = props.as_object_mut() {
                    let mut ordered = Map::new();
                    ordered.insert("type".to_string(), tag_type_prop);
                    for (k, v) in std::mem::take(props_map) {
                        ordered.insert(k, v);
                    }
                    *props_map = ordered;
                }

                let req = inner_obj
                    .entry("required")
                    .or_insert_with(|| Value::Array(Vec::new()));
                if let Some(req_arr) = req.as_array_mut() {
                    if !req_arr.iter().any(|v| v.as_str() == Some("type")) {
                        req_arr.insert(0, Value::String("type".to_string()));
                    }
                }
                flattened_variants.push(inner_schema);
            } else {
                flattened_variants.push(branch);
            }
        }
        *one_of = flattened_variants;
    }

    defs.insert("RichBlock".to_string(), rich_block);
}

fn normalize_schema_node(node: &mut Value, allow_bool_schema: bool) {
    match node {
        Value::Bool(true) if !allow_bool_schema => {
            *node = Value::Object(Map::new());
        }
        Value::Array(arr) => {
            for item in arr {
                normalize_schema_node(item, false);
            }
        }
        Value::Object(obj) => {
            obj.remove("minItems");
            obj.remove("maxItems");

            // Collapse single-element `allOf: [sub]` (emitted when `default`/`description` sits next to `$ref`)
            if let Some(Value::Array(all_of)) = obj.get("allOf") {
                if all_of.len() == 1 {
                    let single = all_of[0].clone();
                    obj.remove("allOf");
                    if let Value::Object(inner) = single {
                        for (k, v) in inner {
                            obj.entry(k).or_insert(v);
                        }
                    }
                }
            }

            let keys: Vec<String> = obj.keys().cloned().collect();
            for key in keys {
                if matches!(key.as_str(), "default" | "enum" | "examples" | "example") {
                    continue;
                }
                let child_allow_bool = key == "additionalProperties";
                if let Some(child) = obj.get_mut(&key) {
                    normalize_schema_node(child, child_allow_bool);
                }
            }
        }
        _ => {}
    }
}

fn collect_ref_counts(node: &Value, counts: &mut HashMap<String, usize>) {
    match node {
        Value::Array(arr) => {
            for item in arr {
                collect_ref_counts(item, counts);
            }
        }
        Value::Object(obj) => {
            if let Some(def_name) = obj
                .get("$ref")
                .and_then(Value::as_str)
                .and_then(|r| r.strip_prefix("#/definitions/"))
            {
                *counts.entry(def_name.to_string()).or_insert(0) += 1;
            }
            for (k, v) in obj {
                if k != "definitions" {
                    collect_ref_counts(v, counts);
                }
            }
        }
        _ => {}
    }
}

fn can_reach(
    current: &str,
    target: &str,
    defs: &BTreeMap<String, Value>,
    visited: &mut HashSet<String>,
) -> bool {
    if !visited.insert(current.to_string()) {
        return false;
    }
    let Some(def) = defs.get(current) else {
        return false;
    };
    let mut direct_refs = HashMap::new();
    collect_ref_counts(def, &mut direct_refs);
    for next in direct_refs.keys() {
        if next == target || can_reach(next, target, defs, visited) {
            return true;
        }
    }
    false
}

fn is_recursive_definition(name: &str, defs: &BTreeMap<String, Value>) -> bool {
    let mut visited = HashSet::new();
    can_reach(name, name, defs, &mut visited)
}

fn replace_inlined_refs(
    node: &mut Value,
    inlined: &BTreeMap<String, Value>,
    active_refs: &mut HashSet<String>,
) {
    match node {
        Value::Array(arr) => {
            for item in arr {
                replace_inlined_refs(item, inlined, active_refs);
            }
        }
        Value::Object(obj) => {
            if let Some(def_name) = obj
                .get("$ref")
                .and_then(Value::as_str)
                .and_then(|r| r.strip_prefix("#/definitions/"))
                .map(ToString::to_string)
            {
                if !active_refs.contains(&def_name) {
                    if let Some(mut replacement) = inlined.get(&def_name).cloned() {
                        obj.remove("$ref");
                        if let Some(rep_obj) = replacement.as_object_mut() {
                            for (k, v) in std::mem::take(obj) {
                                rep_obj.entry(k).or_insert(v);
                            }
                        }
                        *node = replacement;
                        active_refs.insert(def_name.clone());
                        replace_inlined_refs(node, inlined, active_refs);
                        active_refs.remove(&def_name);
                        return;
                    }
                }
            }
            for (k, v) in obj {
                if k != "definitions" {
                    replace_inlined_refs(v, inlined, active_refs);
                }
            }
        }
        _ => {}
    }
}

fn inline_small_or_single_definitions(root: &mut Value) {
    let Some(defs_val) = root.get("definitions").cloned() else {
        return;
    };
    let Some(defs_obj) = defs_val.as_object() else {
        return;
    };
    let mut defs: BTreeMap<String, Value> = defs_obj
        .iter()
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();

    // Iteratively inline non-recursive definitions that are either small (<= 512 B)
    // or referenced at most once across the schema, then garbage-collect unreferenced definitions.
    for _ in 0..8 {
        let mut counts = HashMap::new();
        collect_ref_counts(root, &mut counts);
        for def in defs.values() {
            collect_ref_counts(def, &mut counts);
        }

        // Remove unreferenced definitions first.
        let unreferenced: Vec<String> = defs
            .keys()
            .filter(|name| counts.get(*name).copied().unwrap_or(0) == 0)
            .cloned()
            .collect();
        for name in unreferenced {
            defs.remove(&name);
        }

        let mut to_inline = BTreeMap::new();
        for (name, def_val) in &defs {
            if is_recursive_definition(name, &defs) {
                continue;
            }
            let ref_count = counts.get(name).copied().unwrap_or(0);
            let approx_bytes = serde_json::to_string(def_val)
                .map(|s| s.len())
                .unwrap_or(usize::MAX);
            if ref_count <= 1 || approx_bytes <= 512 {
                to_inline.insert(name.clone(), def_val.clone());
            }
        }

        if to_inline.is_empty() {
            break;
        }
        for name in to_inline.keys() {
            defs.remove(name);
        }

        let mut active_refs = HashSet::new();
        replace_inlined_refs(root, &to_inline, &mut active_refs);
        for def_val in defs.values_mut() {
            replace_inlined_refs(def_val, &to_inline, &mut active_refs);
        }

        if let Some(root_obj) = root.as_object_mut() {
            if defs.is_empty() {
                root_obj.remove("definitions");
                break;
            } else {
                let next_map: Map<String, Value> =
                    defs.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
                root_obj.insert("definitions".to_string(), Value::Object(next_map));
            }
        }
    }

    // Final GC for definitions no longer referenced anywhere in root or remaining definitions.
    let mut final_counts = HashMap::new();
    collect_ref_counts(root, &mut final_counts);
    for def in defs.values() {
        collect_ref_counts(def, &mut final_counts);
    }
    defs.retain(|name, _| final_counts.get(name).copied().unwrap_or(0) > 0);
    if let Some(root_obj) = root.as_object_mut() {
        if defs.is_empty() {
            root_obj.remove("definitions");
        } else {
            let next_map: Map<String, Value> = defs.into_iter().collect();
            root_obj.insert("definitions".to_string(), Value::Object(next_map));
        }
    }
}
