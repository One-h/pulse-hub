use crate::artifact::error::ArtifactServiceError;
use hub_contracts::validation::contains_control_chars;
use serde_json::{Map, Value};
use std::collections::HashSet;

fn read_optional_id(
    obj: &Map<String, Value>,
    op_label: &str,
    item_idx: usize,
) -> Result<Option<String>, ArtifactServiceError> {
    match obj.get("id") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                Ok(None)
            } else if trimmed.len() > 128 || contains_control_chars(trimmed) {
                Err(ArtifactServiceError::InvalidInput(format!(
                    "{op_label}: item[{item_idx}] invalid 'id'"
                )))
            } else {
                Ok(Some(trimmed.to_string()))
            }
        }
        Some(_) => Err(ArtifactServiceError::InvalidInput(format!(
            "{op_label}: item[{item_idx}] 'id' must be a string"
        ))),
    }
}

fn read_optional_ref_str(
    obj: &Map<String, Value>,
    key: &str,
    op_label: &str,
    item_idx: usize,
) -> Result<Option<String>, ArtifactServiceError> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                Ok(None)
            } else if trimmed.len() > 128 || contains_control_chars(trimmed) {
                Err(ArtifactServiceError::InvalidInput(format!(
                    "{op_label}: item[{item_idx}] invalid '{key}'"
                )))
            } else {
                Ok(Some(trimmed.to_string()))
            }
        }
        Some(_) => Err(ArtifactServiceError::InvalidInput(format!(
            "{op_label}: item[{item_idx}] '{key}' must be a string"
        ))),
    }
}

fn merge_object_fields(dst: &mut Map<String, Value>, src: &Map<String, Value>, skip_keys: &[&str]) {
    for (k, v) in src {
        if skip_keys.contains(&k.as_str()) {
            continue;
        }
        if v.is_null() {
            dst.remove(k);
        } else {
            dst.insert(k.clone(), v.clone());
        }
    }
}

fn ensure_array_field<'a>(
    target_obj: &'a mut Map<String, Value>,
    field: &str,
    block_id: &str,
    op_label: &str,
) -> Result<&'a mut Vec<Value>, ArtifactServiceError> {
    if !target_obj.contains_key(field) || target_obj.get(field).is_some_and(Value::is_null) {
        target_obj.insert(field.into(), Value::Array(Vec::new()));
    }
    target_obj
        .get_mut(field)
        .and_then(Value::as_array_mut)
        .ok_or_else(|| {
            ArtifactServiceError::InvalidInput(format!(
                "{op_label}: flow block '{block_id}' field '{field}' is not an array"
            ))
        })
}

/// Incrementally upsert/remove `flow` nodes, edges, and groups for `canvas_rich_patch(append_items)`.
pub fn merge_flow_items(
    target_obj: &mut Map<String, Value>,
    block_id: &str,
    incoming: &[Value],
    op_label: &str,
) -> Result<(), ArtifactServiceError> {
    let mut removed_node_ids: HashSet<String> = HashSet::new();
    let mut removed_group_ids: HashSet<String> = HashSet::new();

    // Seed auto-node IDs from existing nodes
    let mut used_node_ids: HashSet<String> = target_obj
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
    let mut next_auto_node_idx = used_node_ids.len();

    for (item_idx, entry) in incoming.iter().enumerate() {
        let entry_obj = entry.as_object().ok_or_else(|| {
            ArtifactServiceError::InvalidInput(format!(
                "{op_label}: item[{item_idx}] for 'flow' must be an object"
            ))
        })?;

        let is_remove = match entry_obj.get("remove") {
            None | Some(Value::Null) => false,
            Some(Value::Bool(b)) => *b,
            Some(_) => {
                return Err(ArtifactServiceError::InvalidInput(format!(
                    "{op_label}: item[{item_idx}] 'remove' must be a boolean"
                )));
            }
        };

        let kind_str = match entry_obj.get("kind") {
            None | Some(Value::Null) => None,
            Some(Value::String(raw)) => Some(raw.trim().to_ascii_lowercase()),
            Some(_) => {
                return Err(ArtifactServiceError::InvalidInput(format!(
                    "{op_label}: item[{item_idx}] 'kind' must be a string"
                )));
            }
        };

        let has_from_or_to = entry_obj.contains_key("from") || entry_obj.contains_key("to");
        let item_role = match kind_str.as_deref() {
            Some("group") => "group",
            Some("edge") => "edge",
            Some("node") => "node",
            Some(other) => {
                return Err(ArtifactServiceError::InvalidInput(format!(
                    "{op_label}: item[{item_idx}] unsupported flow item kind '{other}' (expected node, edge, or group)"
                )));
            }
            None if has_from_or_to => "edge",
            None => "node",
        };

        let explicit_id = read_optional_id(entry_obj, op_label, item_idx)?;

        match item_role {
            "group" => {
                let group_id = explicit_id.ok_or_else(|| {
                    ArtifactServiceError::InvalidInput(format!(
                        "{op_label}: flow group item[{item_idx}] requires a non-empty 'id'"
                    ))
                })?;
                let groups_arr = ensure_array_field(target_obj, "groups", block_id, op_label)?;
                if is_remove {
                    groups_arr.retain(|g| {
                        g.as_object()
                            .and_then(|o| o.get("id"))
                            .and_then(Value::as_str)
                            .map(str::trim)
                            != Some(group_id.as_str())
                    });
                    removed_group_ids.insert(group_id);
                    continue;
                }
                removed_group_ids.remove(&group_id);

                if let Some(existing) = groups_arr.iter_mut().find(|g| {
                    g.as_object()
                        .and_then(|o| o.get("id"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        == Some(group_id.as_str())
                }) {
                    if let Some(existing_obj) = existing.as_object_mut() {
                        merge_object_fields(existing_obj, entry_obj, &["kind", "remove"]);
                        existing_obj.insert("id".into(), Value::String(group_id));
                    }
                } else {
                    let mut new_obj = Map::new();
                    merge_object_fields(&mut new_obj, entry_obj, &["kind", "remove"]);
                    new_obj.insert("id".into(), Value::String(group_id));
                    groups_arr.push(Value::Object(new_obj));
                }
            }
            "edge" => {
                let from_opt = read_optional_ref_str(entry_obj, "from", op_label, item_idx)?;
                let to_opt = read_optional_ref_str(entry_obj, "to", op_label, item_idx)?;
                let edges_arr = ensure_array_field(target_obj, "edges", block_id, op_label)?;

                if is_remove {
                    if explicit_id.is_none() && (from_opt.is_none() || to_opt.is_none()) {
                        return Err(ArtifactServiceError::InvalidInput(format!(
                            "{op_label}: flow edge item[{item_idx}] with remove=true requires 'id' or both 'from' and 'to'"
                        )));
                    }
                    edges_arr.retain(|e| {
                        let Some(eo) = e.as_object() else {
                            return true;
                        };
                        if let Some(ref target_id) = explicit_id {
                            if eo.get("id").and_then(Value::as_str).map(str::trim)
                                == Some(target_id.as_str())
                            {
                                return false;
                            }
                        }
                        if let (Some(ref f), Some(ref t)) = (&from_opt, &to_opt) {
                            let ef = eo.get("from").and_then(Value::as_str).map(str::trim);
                            let et = eo.get("to").and_then(Value::as_str).map(str::trim);
                            if ef == Some(f.as_str()) && et == Some(t.as_str()) {
                                return false;
                            }
                        }
                        true
                    });
                    continue;
                }

                let from = from_opt.ok_or_else(|| {
                    ArtifactServiceError::InvalidInput(format!(
                        "{op_label}: flow edge item[{item_idx}] requires non-empty 'from'"
                    ))
                })?;
                let to = to_opt.ok_or_else(|| {
                    ArtifactServiceError::InvalidInput(format!(
                        "{op_label}: flow edge item[{item_idx}] requires non-empty 'to'"
                    ))
                })?;

                let matched_idx = if let Some(ref eid) = explicit_id {
                    edges_arr.iter().position(|e| {
                        e.as_object()
                            .and_then(|o| o.get("id"))
                            .and_then(Value::as_str)
                            .map(str::trim)
                            == Some(eid.as_str())
                    })
                } else {
                    edges_arr.iter().position(|e| {
                        let Some(o) = e.as_object() else {
                            return false;
                        };
                        o.get("from").and_then(Value::as_str).map(str::trim) == Some(from.as_str())
                            && o.get("to").and_then(Value::as_str).map(str::trim)
                                == Some(to.as_str())
                    })
                };

                if let Some(idx) = matched_idx {
                    if let Some(existing_obj) = edges_arr[idx].as_object_mut() {
                        merge_object_fields(existing_obj, entry_obj, &["kind", "remove"]);
                        existing_obj.insert("from".into(), Value::String(from));
                        existing_obj.insert("to".into(), Value::String(to));
                        if let Some(eid) = explicit_id {
                            existing_obj.insert("id".into(), Value::String(eid));
                        }
                    }
                } else {
                    let mut new_obj = Map::new();
                    merge_object_fields(&mut new_obj, entry_obj, &["kind", "remove"]);
                    new_obj.insert("from".into(), Value::String(from));
                    new_obj.insert("to".into(), Value::String(to));
                    if let Some(eid) = explicit_id {
                        new_obj.insert("id".into(), Value::String(eid));
                    }
                    edges_arr.push(Value::Object(new_obj));
                }
            }
            _ => {
                // Node upsert/remove
                let nodes_arr = ensure_array_field(target_obj, "nodes", block_id, op_label)?;
                if is_remove {
                    let target_id = explicit_id.ok_or_else(|| {
                        ArtifactServiceError::InvalidInput(format!(
                            "{op_label}: flow node item[{item_idx}] with remove=true requires a non-empty 'id'"
                        ))
                    })?;
                    nodes_arr.retain(|n| {
                        n.as_object()
                            .and_then(|o| o.get("id"))
                            .and_then(Value::as_str)
                            .map(str::trim)
                            != Some(target_id.as_str())
                    });
                    used_node_ids.remove(&target_id);
                    removed_node_ids.insert(target_id);
                    continue;
                }

                let node_id = match explicit_id {
                    Some(id) => id,
                    None => loop {
                        let candidate = format!("node-{next_auto_node_idx}");
                        next_auto_node_idx += 1;
                        if used_node_ids.insert(candidate.clone()) {
                            break candidate;
                        }
                    },
                };
                removed_node_ids.remove(&node_id);
                used_node_ids.insert(node_id.clone());

                if let Some(existing) = nodes_arr.iter_mut().find(|n| {
                    n.as_object()
                        .and_then(|o| o.get("id"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        == Some(node_id.as_str())
                }) {
                    if let Some(existing_obj) = existing.as_object_mut() {
                        if entry_obj.contains_key("sub") && !entry_obj.contains_key("sublabel") {
                            existing_obj.remove("sublabel");
                        } else if entry_obj.contains_key("sublabel") {
                            existing_obj.remove("sub");
                        }
                        merge_object_fields(existing_obj, entry_obj, &["kind", "remove"]);
                        existing_obj.insert("id".into(), Value::String(node_id));
                    }
                } else {
                    let mut new_obj = Map::new();
                    merge_object_fields(&mut new_obj, entry_obj, &["kind", "remove"]);
                    new_obj.insert("id".into(), Value::String(node_id));
                    nodes_arr.push(Value::Object(new_obj));
                }
            }
        }
    }

    if !removed_node_ids.is_empty() {
        if let Some(edges_arr) = target_obj.get_mut("edges").and_then(Value::as_array_mut) {
            edges_arr.retain(|edge| {
                let Some(eo) = edge.as_object() else {
                    return true;
                };
                let dangling_from = eo
                    .get("from")
                    .and_then(Value::as_str)
                    .is_some_and(|id| removed_node_ids.contains(id.trim()));
                let dangling_to = eo
                    .get("to")
                    .and_then(Value::as_str)
                    .is_some_and(|id| removed_node_ids.contains(id.trim()));
                !(dangling_from || dangling_to)
            });
        }
    }

    if !removed_group_ids.is_empty() {
        if let Some(nodes_arr) = target_obj.get_mut("nodes").and_then(Value::as_array_mut) {
            for node in nodes_arr.iter_mut() {
                if let Some(no) = node.as_object_mut() {
                    if no
                        .get("group")
                        .and_then(Value::as_str)
                        .is_some_and(|gid| removed_group_ids.contains(gid.trim()))
                    {
                        no.remove("group");
                    }
                }
            }
        }
    }

    Ok(())
}
