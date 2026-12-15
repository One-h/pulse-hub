use crate::artifact::error::ArtifactServiceError;
use hub_contracts::blocks::{RichFlowBlock, RichFlowEdge, RichFlowGroup, RichFlowNode};
use hub_contracts::flow::{MAX_FLOW_EDGES, MAX_FLOW_GROUPS, MAX_FLOW_NODES};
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

/// Incrementally upsert/remove `flow` nodes, edges, and groups for `canvas_rich_patch(append_items)`.
pub fn merge_flow_items(
    block: &mut RichFlowBlock,
    _block_id: &str,
    incoming: &[Value],
    op_label: &str,
) -> Result<(), ArtifactServiceError> {
    let mut removed_node_ids: HashSet<String> = HashSet::new();
    let mut removed_group_ids: HashSet<String> = HashSet::new();

    let mut used_node_ids: HashSet<String> = block
        .nodes
        .iter()
        .filter_map(|n| {
            let trimmed = n.id.trim();
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        })
        .collect();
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
                let groups = block.groups.get_or_insert_with(Vec::new);
                if is_remove {
                    groups.retain(|g| g.id.trim() != group_id);
                    removed_group_ids.insert(group_id);
                    continue;
                }
                removed_group_ids.remove(&group_id);

                if let Some(existing) = groups.iter_mut().find(|g| g.id.trim() == group_id) {
                    let mut existing_obj = match serde_json::to_value(&*existing) {
                        Ok(Value::Object(map)) => map,
                        _ => Map::new(),
                    };
                    merge_object_fields(&mut existing_obj, entry_obj, &["kind", "remove"]);
                    existing_obj.insert("id".into(), Value::String(group_id));
                    *existing =
                        serde_json::from_value::<RichFlowGroup>(Value::Object(existing_obj))
                            .map_err(|err| {
                                ArtifactServiceError::InvalidInput(format!(
                                    "{op_label}: item[{item_idx}] invalid flow group: {err}"
                                ))
                            })?;
                } else {
                    let mut new_obj = Map::new();
                    merge_object_fields(&mut new_obj, entry_obj, &["kind", "remove"]);
                    new_obj.insert("id".into(), Value::String(group_id));
                    let created = serde_json::from_value::<RichFlowGroup>(Value::Object(new_obj))
                        .map_err(|err| {
                        ArtifactServiceError::InvalidInput(format!(
                            "{op_label}: item[{item_idx}] invalid flow group: {err}"
                        ))
                    })?;
                    groups.push(created);
                }
            }
            "edge" => {
                let from_opt = read_optional_ref_str(entry_obj, "from", op_label, item_idx)?;
                let to_opt = read_optional_ref_str(entry_obj, "to", op_label, item_idx)?;

                if is_remove {
                    if explicit_id.is_none() && (from_opt.is_none() || to_opt.is_none()) {
                        return Err(ArtifactServiceError::InvalidInput(format!(
                            "{op_label}: flow edge item[{item_idx}] with remove=true requires 'id' or both 'from' and 'to'"
                        )));
                    }
                    block.edges.retain(|e| {
                        if let Some(ref target_id) = explicit_id {
                            if e.id.as_deref().map(str::trim) == Some(target_id.as_str()) {
                                return false;
                            }
                        }
                        if let (Some(ref f), Some(ref t)) = (&from_opt, &to_opt) {
                            if e.from.trim() == f.as_str() && e.to.trim() == t.as_str() {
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
                    block
                        .edges
                        .iter()
                        .position(|e| e.id.as_deref().map(str::trim) == Some(eid.as_str()))
                } else {
                    block
                        .edges
                        .iter()
                        .position(|e| e.from.trim() == from && e.to.trim() == to)
                };

                if let Some(idx) = matched_idx {
                    let existing = &mut block.edges[idx];
                    let mut existing_obj = match serde_json::to_value(&*existing) {
                        Ok(Value::Object(map)) => map,
                        _ => Map::new(),
                    };
                    merge_object_fields(&mut existing_obj, entry_obj, &["kind", "remove"]);
                    existing_obj.insert("from".into(), Value::String(from));
                    existing_obj.insert("to".into(), Value::String(to));
                    if let Some(eid) = explicit_id {
                        existing_obj.insert("id".into(), Value::String(eid));
                    }
                    *existing = serde_json::from_value::<RichFlowEdge>(Value::Object(existing_obj))
                        .map_err(|err| {
                            ArtifactServiceError::InvalidInput(format!(
                                "{op_label}: item[{item_idx}] invalid flow edge: {err}"
                            ))
                        })?;
                } else {
                    let mut new_obj = Map::new();
                    merge_object_fields(&mut new_obj, entry_obj, &["kind", "remove"]);
                    new_obj.insert("from".into(), Value::String(from));
                    new_obj.insert("to".into(), Value::String(to));
                    if let Some(eid) = explicit_id {
                        new_obj.insert("id".into(), Value::String(eid));
                    }
                    let created = serde_json::from_value::<RichFlowEdge>(Value::Object(new_obj))
                        .map_err(|err| {
                            ArtifactServiceError::InvalidInput(format!(
                                "{op_label}: item[{item_idx}] invalid flow edge: {err}"
                            ))
                        })?;
                    block.edges.push(created);
                }
            }
            _ => {
                if is_remove {
                    let target_id = explicit_id.ok_or_else(|| {
                        ArtifactServiceError::InvalidInput(format!(
                            "{op_label}: flow node item[{item_idx}] with remove=true requires a non-empty 'id'"
                        ))
                    })?;
                    block.nodes.retain(|n| n.id.trim() != target_id);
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

                if let Some(existing) = block.nodes.iter_mut().find(|n| n.id.trim() == node_id) {
                    let mut existing_obj = match serde_json::to_value(&*existing) {
                        Ok(Value::Object(map)) => map,
                        _ => Map::new(),
                    };
                    if entry_obj.contains_key("sub") && !entry_obj.contains_key("sublabel") {
                        existing_obj.remove("sublabel");
                    } else if entry_obj.contains_key("sublabel") {
                        existing_obj.remove("sub");
                    }
                    merge_object_fields(&mut existing_obj, entry_obj, &["kind", "remove"]);
                    existing_obj.insert("id".into(), Value::String(node_id));
                    *existing = serde_json::from_value::<RichFlowNode>(Value::Object(existing_obj))
                        .map_err(|err| {
                            ArtifactServiceError::InvalidInput(format!(
                                "{op_label}: item[{item_idx}] invalid flow node: {err}"
                            ))
                        })?;
                } else {
                    let mut new_obj = Map::new();
                    merge_object_fields(&mut new_obj, entry_obj, &["kind", "remove"]);
                    new_obj.insert("id".into(), Value::String(node_id));
                    let created = serde_json::from_value::<RichFlowNode>(Value::Object(new_obj))
                        .map_err(|err| {
                            ArtifactServiceError::InvalidInput(format!(
                                "{op_label}: item[{item_idx}] invalid flow node: {err}"
                            ))
                        })?;
                    block.nodes.push(created);
                }
            }
        }
    }

    if !removed_node_ids.is_empty() {
        block.edges.retain(|edge| {
            let dangling_from = removed_node_ids.contains(edge.from.trim());
            let dangling_to = removed_node_ids.contains(edge.to.trim());
            !(dangling_from || dangling_to)
        });
    }

    if !removed_group_ids.is_empty() {
        for node in &mut block.nodes {
            if node
                .group
                .as_deref()
                .is_some_and(|gid| removed_group_ids.contains(gid.trim()))
            {
                node.group = None;
            }
        }
    }

    if let Some(ref mut groups) = block.groups {
        if groups.len() > MAX_FLOW_GROUPS {
            groups.truncate(MAX_FLOW_GROUPS);
        }
    }
    if block.nodes.len() > MAX_FLOW_NODES {
        block.nodes.truncate(MAX_FLOW_NODES);
    }
    if block.edges.len() > MAX_FLOW_EDGES {
        block.edges.truncate(MAX_FLOW_EDGES);
    }

    Ok(())
}
