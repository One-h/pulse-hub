use crate::mcp::tools_deliver::{sanitize_artifact_slug, ARTIFACT_WIDGET_ID_PREFIX};
use crate::mcp::tools_rich_patch::{apply_single_rich_op, build_canvas_rich_patch_reply_hint};
use crate::mcp::McpError;
use core_bus::EventBus;
use hub_app::{
    ArtifactSourceSync, Origin, RichStepInput, UpsertArtifactWidgetInput, WidgetService,
};
use hub_contracts::artifact::WidgetArtifactKind;
use hub_contracts::desktop::ResolvedLocale;
use hub_contracts::rich::{RichArtifactHistoryMeta, RichArtifactStepSnapshot};
use hub_contracts::validation::contains_control_chars;
use hub_store::StateStore;
use serde_json::{json, Value};
use std::sync::Arc;
use widget_pkg::WidgetPackage;

#[derive(Debug, Clone)]
pub struct RichPatchInput {
    pub raw_artifact_id: String,
    pub caller_is_observer: bool,
    pub caller_session_id: Option<String>,
    pub title: Option<String>,
    pub subtitle: Option<String>,
    pub badge: Option<String>,
    pub badge_tone: Option<String>,
    pub footer: Option<String>,
    pub note: Option<String>,
    pub surface: Option<String>,
    pub ink_style: Option<String>,
    pub raw_ops: Vec<Value>,
    pub origin: Origin,
}

#[derive(Debug, Clone)]
pub struct RichPatchOutcome {
    pub widget_id: String,
    pub artifact_id: String,
    pub title: String,
    pub version: u32,
    pub step_seq: u64,
    pub updated_at: i64,
    pub applied_ops: usize,
    pub block_count: usize,
    pub reply_hint: String,
    pub touched_sketch_ids: Vec<String>,
    pub layout_warnings: Vec<String>,
}

/// Resolve a `kind: "rich"` artifact widget package by `artifactId` (deterministic widget ID or
/// exact `manifest.artifact.artifact_id` match). Rejects non-artifact widgets and non-`rich` kinds
/// with a clear error message.
pub fn resolve_rich_artifact_widget(
    store: &StateStore,
    raw_artifact_id: &str,
) -> Result<(String, WidgetPackage), McpError> {
    let trimmed = raw_artifact_id.trim();
    if trimmed.is_empty() || trimmed.len() > 128 || contains_control_chars(trimmed) {
        return Err(McpError::InvalidParams(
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

/// Application service orchestrating Rich Brief artifacts: resolution, step history, and patching.
#[derive(Clone)]
pub struct RichService {
    store: StateStore,
    #[allow(dead_code)]
    bus: EventBus,
    widget_service: Arc<WidgetService>,
    locale_detector: Arc<dyn Fn() -> ResolvedLocale + Send + Sync>,
}

impl RichService {
    pub fn new(store: StateStore, bus: EventBus, widget_service: Arc<WidgetService>) -> Self {
        Self {
            store,
            bus,
            widget_service,
            locale_detector: Arc::new(|| ResolvedLocale::EnUs),
        }
    }

    pub fn with_locale_detector<F>(mut self, detector: F) -> Self
    where
        F: Fn() -> ResolvedLocale + Send + Sync + 'static,
    {
        self.locale_detector = Arc::new(detector);
        self
    }

    pub fn resolve_widget(
        &self,
        raw_artifact_id: &str,
    ) -> Result<(String, WidgetPackage), McpError> {
        resolve_rich_artifact_widget(&self.store, raw_artifact_id)
    }

    pub fn history_meta(&self, artifact_id: &str) -> Result<RichArtifactHistoryMeta, McpError> {
        let (canonical_id, pkg) = self.resolve_widget(artifact_id)?;
        Ok(self
            .store
            .get_rich_history_meta(&canonical_id, &pkg.manifest.id)?)
    }

    pub fn read_step(
        &self,
        artifact_id: &str,
        up_to_seq: Option<u64>,
    ) -> Result<RichArtifactStepSnapshot, McpError> {
        let (canonical_id, pkg) = self.resolve_widget(artifact_id)?;
        Ok(self
            .store
            .read_rich_step_snapshot(&canonical_id, &pkg.manifest.id, up_to_seq)?)
    }

    pub fn patch(&self, input: RichPatchInput) -> Result<RichPatchOutcome, McpError> {
        let (canonical_artifact_id, mut pkg) = self.resolve_widget(&input.raw_artifact_id)?;
        if input.caller_is_observer {
            if let Some(existing_owner) = pkg
                .manifest
                .artifact
                .as_ref()
                .and_then(|meta| meta.source_session_id.as_deref())
            {
                if Some(existing_owner) != input.caller_session_id.as_deref() {
                    return Err(McpError::ObserverToolForbidden(format!(
                        "canvas_rich_patch: artifact '{canonical_artifact_id}' belongs to another session"
                    )));
                }
            }
        }
        let widget_id = pkg.manifest.id.clone();

        let store = &self.store;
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

        if let Some(ref next_title) = input.title {
            pkg.manifest.name = next_title.clone();
            next_state.insert("title".into(), json!(next_title));
        }
        if let Some(sub) = input.subtitle {
            next_state.insert("subtitle".into(), json!(sub));
        }
        if let Some(b) = input.badge {
            next_state.insert("badge".into(), json!(b));
        }
        if let Some(bt) = input.badge_tone {
            next_state.insert("badgeTone".into(), json!(bt));
        }
        if let Some(f) = input.footer {
            next_state.insert("footer".into(), json!(f));
        }
        if let Some(s) = input.surface {
            next_state.insert("surface".into(), json!(s));
        }
        if let Some(ink) = input.ink_style {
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
        for (idx, op) in input.raw_ops.iter().enumerate() {
            apply_single_rich_op(&mut blocks, op, idx, &mut touched_sketch_ids)?;
        }

        let block_count = blocks.len();
        let layout_warnings =
            hub_contracts::sketch::collect_sketch_layout_warnings_in_blocks(&blocks);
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
        let applied_ops = input.raw_ops.len();

        let outcome = self
            .widget_service
            .upsert_artifact_widget(UpsertArtifactWidgetInput {
                package: pkg,
                state: Some(next_state_val.clone()),
                rich_step: Some(RichStepInput {
                    artifact_id: canonical_artifact_id.clone(),
                    note: input.note,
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
                origin: input.origin,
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
            .load_desktop_settings_with(|| (self.locale_detector)())?
            .locale
            .resolve_with(|| (self.locale_detector)());
        let reply_hint = build_canvas_rich_patch_reply_hint(&title_for_reply, app_locale);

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
            layout_warnings,
        })
    }
}
