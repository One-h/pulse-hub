use crate::error::AppError;
use crate::origin::Origin;
use crate::paths::AppPaths;
use core_bus::EventBus;
use serde_json::{json, Value};
use std::path::{Component, Path};
use widget_pkg::{CanvasLayoutItem, WidgetPackage, DEFAULT_CANVAS_ID};

/// Optional layout placement policy applied during widget installation.
#[derive(Debug, Clone)]
pub enum Placement {
    /// Place at the next available grid slot on `canvas_id` if no layout already exists there.
    NextSlot { canvas_id: String },
    /// Upsert an explicit canvas layout item.
    Exact(CanvasLayoutItem),
}

/// Typed options for [`WidgetService::install`].
#[derive(Debug, Clone)]
pub struct InstallOptions {
    pub placement: Option<Placement>,
    pub origin: Origin,
}

/// Source scheduling and feedback-rule synchronization mode for artifact widget upserts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArtifactSourceSync {
    /// Leave source scheduling and feedback rules untouched (e.g. incremental rich patch).
    Unchanged,
    /// Stop all sources for the widget and optionally disable its artifact feedback rules.
    Stop { disable_feedback_rules: bool },
    /// Schedule non-push sources when present (otherwise stop) and sync active feedback rules.
    ActivateAndSyncRules,
}

/// Optional rich-artifact history step recorded alongside an artifact widget upsert.
#[derive(Debug, Clone)]
pub struct RichStepInput {
    pub artifact_id: String,
    pub note: Option<String>,
}

/// Typed input for [`WidgetService::upsert_artifact_widget`].
#[derive(Debug, Clone)]
pub struct UpsertArtifactWidgetInput {
    pub package: WidgetPackage,
    pub state: Option<Value>,
    pub rich_step: Option<RichStepInput>,
    pub layout: Option<CanvasLayoutItem>,
    pub source_sync: ArtifactSourceSync,
    pub now_ms: Option<i64>,
    pub event_payload: Value,
    pub origin: Origin,
}

/// Outcome returned by [`WidgetService::upsert_artifact_widget`].
#[derive(Debug, Clone)]
pub struct UpsertArtifactWidgetOutcome {
    pub now_ms: i64,
    pub rich_step_seq: Option<u64>,
}

/// Unified application service governing widget installation, artifact persistence, and deletion.
#[derive(Clone)]
pub struct WidgetService {
    bus: EventBus,
    paths: AppPaths,
}

impl WidgetService {
    pub fn new(bus: EventBus, paths: AppPaths) -> Self {
        Self { bus, paths }
    }

    pub fn bus(&self) -> &EventBus {
        &self.bus
    }

    pub fn paths(&self) -> &AppPaths {
        &self.paths
    }

    /// Validate, persist, optionally mirror to disk (non-artifact widgets only), optionally place
    /// on canvas, schedule data sources, and publish `hub.widget.updated`.
    pub fn install(
        &self,
        pkg: WidgetPackage,
        options: InstallOptions,
    ) -> Result<WidgetPackage, AppError> {
        pkg.validate()?;
        let now_ms = EventBus::now_ms();
        self.bus.store().upsert_widget(&pkg, now_ms)?;

        // SQLite is the single source of truth; non-artifact widgets always mirror to disk,
        // while deliverable artifact widgets never write disk mirrors.
        if pkg.manifest.artifact.is_none() {
            write_widget_to_disk(&self.paths.widgets_dir, &pkg)?;
        }

        match options.placement {
            Some(Placement::NextSlot { canvas_id }) => {
                self.place_next_slot(&canvas_id, &pkg)?;
            }
            Some(Placement::Exact(layout)) => {
                self.bus.store().upsert_layout(&layout)?;
            }
            None => {}
        }

        self.bus.schedule_widget_sources(&pkg)?;
        self.bus.publish(
            "hub.widget.updated",
            json!({ "widgetId": pkg.manifest.id }),
            options.origin.as_str(),
        );
        Ok(pkg)
    }

    /// Persist a validated artifact widget, its state/rich step/layout, synchronize sources, and
    /// publish `hub.widget.updated` (plus `hub.layout.updated` when a layout is provided).
    pub fn upsert_artifact_widget(
        &self,
        input: UpsertArtifactWidgetInput,
    ) -> Result<UpsertArtifactWidgetOutcome, AppError> {
        input.package.validate()?;
        let now_ms = input.now_ms.unwrap_or_else(EventBus::now_ms);
        let widget_id = input.package.manifest.id.clone();

        self.bus.store().upsert_widget(&input.package, now_ms)?;

        if input.package.manifest.artifact.is_none() {
            write_widget_to_disk(&self.paths.widgets_dir, &input.package)?;
        }

        if let Some(ref state) = input.state {
            self.bus
                .store()
                .save_widget_state(&widget_id, state, now_ms)?;
        }

        let rich_step_seq = match (&input.rich_step, &input.state) {
            (Some(rich), Some(state)) => {
                let meta = self.bus.store().append_rich_step(
                    &rich.artifact_id,
                    rich.note.as_deref(),
                    state,
                    now_ms,
                )?;
                Some(meta.seq)
            }
            _ => None,
        };

        if let Some(ref layout_item) = input.layout {
            self.bus.store().upsert_layout(layout_item)?;
        }

        match input.source_sync {
            ArtifactSourceSync::Unchanged => {}
            ArtifactSourceSync::Stop {
                disable_feedback_rules,
            } => {
                self.bus.stop_widget_sources(&widget_id);
                if disable_feedback_rules {
                    let _ = self
                        .bus
                        .disable_artifact_feedback_rules(&widget_id, input.origin.as_str())?;
                }
            }
            ArtifactSourceSync::ActivateAndSyncRules => {
                if input.package.manifest.sources.is_empty() {
                    self.bus.stop_widget_sources(&widget_id);
                } else {
                    self.bus.schedule_widget_sources(&input.package)?;
                }
                self.bus
                    .sync_active_artifact_feedback_rules(&input.package, input.origin.as_str())?;
            }
        }

        let mut event_payload = input.event_payload;
        if let (Some(obj), Some(seq)) = (event_payload.as_object_mut(), rich_step_seq) {
            obj.insert("stepSeq".into(), json!(seq));
        }

        self.bus
            .publish("hub.widget.updated", event_payload, input.origin.as_str());

        if let Some(ref layout_item) = input.layout {
            self.bus.publish(
                "hub.layout.updated",
                json!({
                    "canvasId": layout_item.canvas_id,
                    "items": [layout_item],
                }),
                input.origin.as_str(),
            );
        }

        Ok(UpsertArtifactWidgetOutcome {
            now_ms,
            rich_step_seq,
        })
    }

    /// Stop sources, clean up feedback rules, idempotently remove any owned managed artifact file
    /// and widget disk mirror, delete from SQLite, and publish `hub.widget.deleted`.
    pub fn delete(&self, widget_id: &str, origin: Origin) -> Result<bool, AppError> {
        self.bus.stop_widget_sources(widget_id);
        let _ = self
            .bus
            .cleanup_widget_feedback_rules(widget_id, origin.as_str())?;
        if let Some(existing) = self.bus.store().get_widget(widget_id)? {
            remove_managed_artifact_file_if_owned(&self.paths.artifacts_dir, &existing);
        }
        remove_widget_from_disk(&self.paths.widgets_dir, widget_id);
        let deleted = self.bus.store().delete_widget(widget_id)?;
        self.bus.publish(
            "hub.widget.deleted",
            json!({ "widgetId": widget_id }),
            origin.as_str(),
        );
        Ok(deleted)
    }

    /// Schedule data sources for all already-installed widgets stored in SQLite.
    pub fn schedule_installed_widgets(&self) -> Result<usize, AppError> {
        let existing = self.bus.store().list_widgets()?;
        let count = existing.len();
        for pkg in existing {
            if let Err(err) = self.bus.schedule_widget_sources(&pkg) {
                tracing::warn!(
                    widget_id = %pkg.manifest.id,
                    error = %err,
                    "failed to schedule installed widget sources"
                );
            }
        }
        Ok(count)
    }

    fn place_next_slot(&self, canvas_id: &str, pkg: &WidgetPackage) -> Result<(), AppError> {
        let cid = {
            let trimmed = canvas_id.trim();
            if trimmed.is_empty() {
                DEFAULT_CANVAS_ID
            } else {
                trimmed
            }
        };
        let existing_layouts = self.bus.store().list_layouts_for_canvas(cid)?;
        if !existing_layouts
            .iter()
            .any(|l| l.widget_id == pkg.manifest.id)
        {
            let idx = existing_layouts.len();
            let next_z = existing_layouts
                .iter()
                .map(|l| l.z_index)
                .max()
                .unwrap_or(0)
                + 1;
            let _ = self.bus.store().upsert_layout(&CanvasLayoutItem {
                canvas_id: cid.to_string(),
                widget_id: pkg.manifest.id.clone(),
                x: if pkg.manifest.default_pinned {
                    20.0
                } else {
                    60.0 + (idx % 3) as f64 * 360.0
                },
                y: if pkg.manifest.default_pinned {
                    80.0
                } else {
                    80.0 + (idx / 3) as f64 * 240.0
                },
                w: pkg.manifest.default_size.w,
                h: pkg.manifest.default_size.h,
                visible: true,
                z_index: next_z,
                pinned: pkg.manifest.default_pinned,
            });
        }
        Ok(())
    }
}

fn is_safe_widget_dir_segment(widget_id: &str) -> bool {
    if widget_id.is_empty()
        || widget_id == "."
        || widget_id == ".."
        || widget_id.contains('/')
        || widget_id.contains('\\')
        || widget_id.contains('\0')
    {
        return false;
    }
    let mut components = Path::new(widget_id).components();
    matches!(
        (components.next(), components.next()),
        (Some(Component::Normal(_)), None)
    )
}

/// Mirror a validated WidgetPackage onto disk at `<AppData>/widgets/<id>/` so plugins are
/// inspectable, debuggable, and cleanly separated from SQLite state/secrets.
pub fn write_widget_to_disk(widgets_dir: &Path, pkg: &WidgetPackage) -> Result<(), AppError> {
    if !is_safe_widget_dir_segment(&pkg.manifest.id) {
        return Err(AppError::InvalidInput(format!(
            "unsafe widget id for disk mirror: '{}'",
            pkg.manifest.id
        )));
    }
    let dir = widgets_dir.join(&pkg.manifest.id);
    std::fs::create_dir_all(&dir)?;
    let manifest_str = serde_json::to_string_pretty(&pkg.manifest)?;
    std::fs::write(dir.join("manifest.json"), manifest_str)?;
    if let Some(logic) = &pkg.logic_js {
        std::fs::write(dir.join("logic.js"), logic)?;
    } else if dir.join("logic.js").exists() {
        let _ = std::fs::remove_file(dir.join("logic.js"));
    }
    if let Some(html) = &pkg.view_html {
        std::fs::write(dir.join("view.html"), html)?;
    } else if dir.join("view.html").exists() {
        let _ = std::fs::remove_file(dir.join("view.html"));
    }
    if !pkg.view_js.is_empty() {
        std::fs::write(dir.join("view.js"), &pkg.view_js)?;
    } else if dir.join("view.js").exists() {
        let _ = std::fs::remove_file(dir.join("view.js"));
    }
    Ok(())
}

/// Idempotently remove `<widgets_dir>/<widget_id>` if it exists.
pub fn remove_widget_from_disk(widgets_dir: &Path, widget_id: &str) {
    if !is_safe_widget_dir_segment(widget_id) {
        return;
    }
    let dir = widgets_dir.join(widget_id);
    if dir.exists() {
        let _ = std::fs::remove_dir_all(dir);
    }
}

/// Idempotently remove a managed artifact source file if and only if `source_managed == Some(true)`
/// and the canonicalized file path resides strictly inside `artifacts_dir`.
pub fn remove_managed_artifact_file_if_owned(artifacts_dir: &Path, pkg: &WidgetPackage) {
    let Some(art) = pkg.manifest.artifact.as_ref() else {
        return;
    };
    if art.source_managed != Some(true) {
        return;
    }
    let Some(ref raw_path) = art.source_path else {
        return;
    };
    if let (Ok(canon_dir), Ok(canon_file)) = (
        std::fs::canonicalize(artifacts_dir),
        std::fs::canonicalize(raw_path),
    ) {
        if canon_file.starts_with(&canon_dir) && canon_file.is_file() {
            let _ = std::fs::remove_file(canon_file);
        }
    }
}
