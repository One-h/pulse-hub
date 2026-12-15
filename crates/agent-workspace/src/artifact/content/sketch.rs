use crate::artifact::error::ArtifactServiceError;
use hub_contracts::blocks::{RichSketchBlock, RichSketchShape};
use hub_contracts::sketch::MAX_SKETCH_SHAPES;
use hub_contracts::validation::contains_control_chars;
use serde_json::{Map, Value};
use std::collections::HashSet;

pub fn merge_sketch_shapes(
    block: &mut RichSketchBlock,
    incoming: &[Value],
    op_label: &str,
) -> Result<(), ArtifactServiceError> {
    let mut used_ids: HashSet<String> = block
        .shapes
        .iter()
        .filter_map(|shape| {
            let trimmed = shape.id.trim();
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        })
        .collect();
    let mut removed_ids: HashSet<String> = HashSet::new();
    let mut next_auto_idx = block.shapes.len();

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
            block.shapes.retain(|shape| shape.id.trim() != target_id);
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

        if let Some(existing_shape) = block
            .shapes
            .iter_mut()
            .find(|shape| shape.id.trim() == shape_id)
        {
            let mut existing_obj = match serde_json::to_value(&*existing_shape) {
                Ok(Value::Object(map)) => map,
                _ => Map::new(),
            };
            for (k, v) in entry_obj {
                if k == "remove" {
                    continue;
                }
                if k == "content" && !entry_obj.contains_key("text") {
                    existing_obj.remove("text");
                }
                if v.is_null() {
                    existing_obj.remove(k);
                } else {
                    existing_obj.insert(k.clone(), v.clone());
                }
            }
            existing_obj.insert("id".into(), Value::String(shape_id));
            let updated: RichSketchShape = serde_json::from_value(Value::Object(existing_obj))
                .map_err(|err| {
                    ArtifactServiceError::InvalidInput(format!(
                        "{op_label}: shape[{item_idx}] invalid sketch shape: {err}"
                    ))
                })?;
            *existing_shape = updated;
        } else {
            let mut new_obj = Map::new();
            for (k, v) in entry_obj {
                if k == "remove" || v.is_null() {
                    continue;
                }
                new_obj.insert(k.clone(), v.clone());
            }
            new_obj.insert("id".into(), Value::String(shape_id));
            let created: RichSketchShape =
                serde_json::from_value(Value::Object(new_obj)).map_err(|err| {
                    ArtifactServiceError::InvalidInput(format!(
                        "{op_label}: shape[{item_idx}] invalid sketch shape: {err}"
                    ))
                })?;
            block.shapes.push(created);
        }
    }

    if !removed_ids.is_empty() {
        block.shapes.retain(|shape| {
            let has_explicit_points = shape.points.as_ref().is_some_and(|pts| !pts.is_empty());
            if has_explicit_points {
                return true;
            }
            let dangling_from = shape
                .from
                .as_deref()
                .is_some_and(|id| removed_ids.contains(id.trim()));
            let dangling_to = shape
                .to
                .as_deref()
                .is_some_and(|id| removed_ids.contains(id.trim()));
            !(dangling_from || dangling_to)
        });
    }

    if block.shapes.len() > MAX_SKETCH_SHAPES {
        block.shapes.truncate(MAX_SKETCH_SHAPES);
    }

    Ok(())
}
