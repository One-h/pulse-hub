use super::types::{RichPatchOutcome, RichPatchRequest};
use crate::artifact::content::{
    apply_single_rich_op, build_canvas_rich_patch_reply_hint, collect_flow_block_summaries,
    collect_sketch_layout_warnings_in_blocks, compute_rich_step_diff, sanitize_artifact_slug,
    validate_optional_trimmed_string, validate_rich_ink_style_str, validate_rich_surface_str,
    ARTIFACT_WIDGET_ID_PREFIX, MAX_RICH_PATCH_OPS,
};
use crate::artifact::error::ArtifactServiceError;
use core_bus::EventBus;
use hub_app::{
    ArtifactSourceSync, Origin, RichStepInput, UpsertArtifactWidgetInput, WidgetService,
};
use hub_contracts::artifact::WidgetArtifactKind;
use hub_contracts::blocks::RichBlock;
use hub_contracts::desktop::ResolvedLocale;
use hub_contracts::events::HubWidgetUpdatedPayload;
use hub_contracts::validation::contains_control_chars;
use hub_store::StateStore;
use serde_json::{json, Value};
use widget_pkg::WidgetPackage;

/// Resolve a `kind: "rich"` artifact widget package by `artifactId` (deterministic widget ID or
/// exact `manifest.artifact.artifact_id` match). Rejects non-artifact widgets and non-`rich` kinds
/// with a clear error message.
pub fn resolve_rich_artifact_widget(
    store: &StateStore,
    raw_artifact_id: &str,
) -> Result<(String, WidgetPackage), ArtifactServiceError> {
    let trimmed = raw_artifact_id.trim();
    if trimmed.is_empty() || trimmed.len() > 128 || contains_control_chars(trimmed) {
        return Err(ArtifactServiceError::InvalidInput(
            "missing or invalid 'artifactId' (must be 1..=128 chars with no control characters)"
                .into(),
        ));
    }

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
                ArtifactServiceError::InvalidInput(format!("rich artifact '{trimmed}' not found"))
            })?,
    };

    let artifact_meta = pkg.manifest.artifact.as_ref().ok_or_else(|| {
        ArtifactServiceError::InvalidInput(format!(
            "widget '{}' is not an artifact card",
            pkg.manifest.id
        ))
    })?;
    if artifact_meta.kind != WidgetArtifactKind::Rich {
        return Err(ArtifactServiceError::InvalidInput(format!(
            "artifact '{}' has kind '{}', expected 'rich' (canvas_rich_patch only supports rich brief cards)",
            artifact_meta.artifact_id,
            artifact_meta.kind.as_str()
        )));
    }

    Ok((artifact_meta.artifact_id.clone(), pkg))
}

/// Core domain execution for `DeliverService::patch_rich` (also delegated to by `RichService::patch`).
pub(crate) fn apply_rich_patch(
    store: &StateStore,
    widget_service: &WidgetService,
    app_locale: ResolvedLocale,
    req: RichPatchRequest,
    origin: Origin,
) -> Result<RichPatchOutcome, ArtifactServiceError> {
    let raw_artifact_id = req.artifact_id.trim().to_string();
    if raw_artifact_id.is_empty() {
        return Err(ArtifactServiceError::InvalidInput(
            "missing 'artifactId'".into(),
        ));
    }

    let title = validate_optional_trimmed_string(req.title.as_deref(), "title", 200)?;
    let subtitle = validate_optional_trimmed_string(req.subtitle.as_deref(), "subtitle", 400)?;
    let badge = validate_optional_trimmed_string(req.badge.as_deref(), "badge", 64)?;
    let badge_tone = validate_optional_trimmed_string(req.badge_tone.as_deref(), "badgeTone", 32)?;
    let footer = validate_optional_trimmed_string(req.footer.as_deref(), "footer", 1024)?;
    let note = validate_optional_trimmed_string(
        req.note.as_deref(),
        "note",
        hub_contracts::rich::MAX_RICH_NOTE_LEN,
    )?;
    let surface = req
        .surface
        .as_deref()
        .map(validate_rich_surface_str)
        .transpose()?;
    let ink_style = req
        .ink_style
        .as_deref()
        .map(validate_rich_ink_style_str)
        .transpose()?;

    if req.ops.len() > MAX_RICH_PATCH_OPS {
        return Err(ArtifactServiceError::InvalidInput(format!(
            "'ops' exceeds maximum batch size of {MAX_RICH_PATCH_OPS} operations"
        )));
    }

    let has_meta_update = title.is_some()
        || subtitle.is_some()
        || badge.is_some()
        || badge_tone.is_some()
        || footer.is_some()
        || surface.is_some()
        || ink_style.is_some();
    if req.ops.is_empty() && !has_meta_update {
        return Err(ArtifactServiceError::InvalidInput(
            "provide at least one operation in 'ops' or a top-level metadata update (title, subtitle, badge, badgeTone, footer)"
                .into(),
        ));
    }

    let (canonical_artifact_id, mut pkg) = resolve_rich_artifact_widget(store, &raw_artifact_id)?;
    if req.caller_is_observer {
        if let Some(existing_owner) = pkg
            .manifest
            .artifact
            .as_ref()
            .and_then(|meta| meta.source_session_id.as_deref())
        {
            if Some(existing_owner) != req.caller_session_id.as_deref() {
                return Err(ArtifactServiceError::ObserverForbidden(format!(
                    "canvas_rich_patch: artifact '{canonical_artifact_id}' belongs to another session"
                )));
            }
        }
    }
    let widget_id = pkg.manifest.id.clone();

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
        ArtifactServiceError::InvalidInput(format!(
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

    let mut blocks: Vec<RichBlock> = match next_state.get("blocks") {
        Some(Value::Array(arr)) => {
            let mut parsed = Vec::with_capacity(arr.len());
            for (idx, item) in arr.iter().enumerate() {
                let block: RichBlock = serde_json::from_value(item.clone()).map_err(|err| {
                    ArtifactServiceError::InvalidInput(format!(
                        "stored state.blocks[{idx}] for rich artifact '{canonical_artifact_id}' is invalid: {err}"
                    ))
                })?;
                parsed.push(block);
            }
            parsed
        }
        None | Some(Value::Null) => Vec::new(),
        Some(_) => {
            return Err(ArtifactServiceError::InvalidInput(format!(
                "stored state.blocks for rich artifact '{canonical_artifact_id}' is not an array"
            )));
        }
    };

    let mut touched_sketch_ids: Vec<String> = Vec::new();
    let mut touched_flow_ids: Vec<String> = Vec::new();
    for (idx, op) in req.ops.iter().enumerate() {
        apply_single_rich_op(
            &mut blocks,
            op,
            idx,
            &mut touched_sketch_ids,
            &mut touched_flow_ids,
        )?;
    }

    let block_count = blocks.len();
    let layout_warnings = collect_sketch_layout_warnings_in_blocks(&blocks);
    let flow_blocks = collect_flow_block_summaries(&blocks);
    next_state.insert(
        "blocks".into(),
        serde_json::to_value(&blocks)
            .map_err(|err| ArtifactServiceError::InvalidInput(err.to_string()))?,
    );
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
    let applied_ops = req.ops.len();

    let prev_rich_state = store.get_latest_rich_step_state(&canonical_artifact_id)?;
    let diff = compute_rich_step_diff(prev_rich_state.as_ref(), &next_state_val);

    let outcome = widget_service.upsert_artifact_widget(UpsertArtifactWidgetInput {
        package: pkg,
        state: Some(next_state_val.clone()),
        rich_step: Some(RichStepInput {
            artifact_id: canonical_artifact_id.clone(),
            note,
            added_block_ids: diff.added_block_ids,
            added_shape_ids: diff.added_shape_ids,
        }),
        layout: None,
        source_sync: ArtifactSourceSync::Unchanged,
        now_ms: Some(now_ms),
        event_payload: HubWidgetUpdatedPayload {
            widget_id: Some(widget_id.clone()),
            artifact_id: Some(canonical_artifact_id.clone()),
            kind: Some(WidgetArtifactKind::Rich.as_str().to_string()),
            title: Some(title_for_reply.clone()),
            version: Some(next_version),
            updated_at: Some(now_ms),
            updated: Some(true),
            patched: Some(true),
            applied_ops: Some(applied_ops),
            block_count: Some(block_count),
            state: Some(next_state_val.clone()),
            ..Default::default()
        },
        origin,
    })?;
    let step_seq = outcome.rich_step_seq.unwrap_or(1);

    tracing::info!(
        widget_id = %widget_id,
        artifact_id = %canonical_artifact_id,
        version = next_version,
        step_seq,
        applied_ops,
        block_count,
        "patched rich brief artifact via DeliverService"
    );

    let base_reply_hint = build_canvas_rich_patch_reply_hint(&title_for_reply, app_locale);
    let reply_hint = if layout_warnings
        .first()
        .is_some_and(|w| w.starts_with("SEVERE SKETCH OVERLAP"))
    {
        format!(
            "[WARNING] Severe sketch overlap detected — see layoutWarnings[0] (prefer type: \"flow\" or suggested coordinates). {base_reply_hint}"
        )
    } else {
        base_reply_hint
    };

    Ok(RichPatchOutcome {
        widget_id,
        artifact_id: canonical_artifact_id,
        title: title_for_reply,
        version: next_version,
        step_seq,
        updated_at: now_ms,
        applied_ops,
        block_count,
        reply_hint,
        touched_sketch_ids,
        touched_flow_ids,
        flow_blocks,
        layout_warnings,
    })
}
