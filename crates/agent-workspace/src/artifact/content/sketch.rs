use crate::artifact::error::ArtifactServiceError;
use hub_contracts::validation::contains_control_chars;
use serde_json::{Map, Value};
use std::collections::HashSet;

pub fn merge_sketch_shapes(
    existing_shapes: &mut Vec<Value>,
    incoming: &[Value],
    op_label: &str,
) -> Result<(), ArtifactServiceError> {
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
            ArtifactServiceError::InvalidInput(format!(
                "{op_label}: shape[{item_idx}] for 'sketch' must be an object"
            ))
        })?;

        let is_remove = match entry_obj.get("remove") {
            None | Some(Value::Null) => false,
            Some(Value::Bool(b)) => *b,
            Some(_) => {
                return Err(ArtifactServiceError::InvalidInput(format!(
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
                    return Err(ArtifactServiceError::InvalidInput(format!(
                        "{op_label}: shape[{item_idx}] invalid 'id'"
                    )));
                } else {
                    Some(trimmed.to_string())
                }
            }
            Some(_) => {
                return Err(ArtifactServiceError::InvalidInput(format!(
                    "{op_label}: shape[{item_idx}] 'id' must be a string"
                )));
            }
        };

        if is_remove {
            let target_id = explicit_id.ok_or_else(|| {
                ArtifactServiceError::InvalidInput(format!(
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
