use crate::canvas_service::CanvasService;
use crate::error::AppError;
use crate::origin::Origin;
use crate::paths::AppPaths;
use core_bus::{BusError, EventBus};
use hub_contracts::bus::{BusEvent, WidgetConfigRecord, WidgetStateRecord};
use hub_contracts::canvas::{CanvasLayoutItem, DEFAULT_CANVAS_ID};
use hub_contracts::events::{
    HubEvent, HubLayoutUpdatedPayload, HubWidgetDeletedPayload, HubWidgetUpdatedPayload,
};
use hub_contracts::ipc::ActionExecutionResult;
use hub_contracts::notifications::TopicSummary;
use hub_store::StateStore;
use serde_json::{Map, Value};
use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use widget_pkg::{WidgetBundle, WidgetPackage};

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
#[derive(Debug, Clone, Default)]
pub struct RichStepInput {
    pub artifact_id: String,
    pub note: Option<String>,
    pub added_block_ids: Vec<String>,
    pub added_shape_ids: Vec<String>,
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
    pub event_payload: HubWidgetUpdatedPayload,
    pub origin: Origin,
}

/// Outcome returned by [`WidgetService::upsert_artifact_widget`].
#[derive(Debug, Clone)]
pub struct UpsertArtifactWidgetOutcome {
    pub now_ms: i64,
    pub rich_step_seq: Option<u64>,
}

/// Cross-domain lifecycle hook notified when an artifact widget's feedback rules need
/// disabling, synchronization, or cleanup (implemented by `ArtifactService` in `agent-workspace`
/// so `hub-app` never depends on `agent-workspace`).
pub trait WidgetLifecycleHook: Send + Sync {
    fn on_artifact_feedback_disable(&self, widget_id: &str, source: &str) -> Result<(), AppError>;
    fn on_artifact_feedback_sync(&self, pkg: &WidgetPackage, source: &str) -> Result<(), AppError>;
    fn on_widget_deleted(&self, widget_id: &str, source: &str) -> Result<(), AppError>;
}

/// Unified application service governing widget installation, artifact persistence, and deletion.
#[derive(Clone)]
pub struct WidgetService {
    store: StateStore,
    bus: EventBus,
    paths: AppPaths,
    lifecycle_hook: Option<Arc<dyn WidgetLifecycleHook>>,
}

impl WidgetService {
    pub fn new(store: StateStore, bus: EventBus, paths: AppPaths) -> Self {
        Self {
            store,
            bus,
            paths,
            lifecycle_hook: None,
        }
    }

    pub fn with_lifecycle_hook(mut self, hook: Arc<dyn WidgetLifecycleHook>) -> Self {
        self.lifecycle_hook = Some(hook);
        self
    }

    pub fn store(&self) -> &StateStore {
        &self.store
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
        self.store.upsert_widget(&pkg, now_ms)?;

        // SQLite is the single source of truth; non-artifact widgets always mirror to disk,
        // while deliverable artifact widgets never write disk mirrors.
        if pkg.manifest.artifact.is_none() {
            write_widget_to_disk(&self.paths.widgets_dir, &pkg)?;
        }

        match options.placement {
            Some(Placement::NextSlot { canvas_id }) => {
                let _ =
                    CanvasService::new(self.store.clone(), self.bus.clone(), self.paths.clone())
                        .place_widget(&canvas_id, &pkg)?;
            }
            Some(Placement::Exact(layout)) => {
                CanvasService::new(self.store.clone(), self.bus.clone(), self.paths.clone())
                    .save_layout_no_sync(layout)?;
            }
            None => {}
        }

        self.bus.schedule_widget_sources(&pkg)?;
        self.bus.publish_hub(
            HubEvent::WidgetUpdated(HubWidgetUpdatedPayload {
                widget_id: Some(pkg.manifest.id.clone()),
                ..Default::default()
            }),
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

        self.store.upsert_widget(&input.package, now_ms)?;

        if input.package.manifest.artifact.is_none() {
            write_widget_to_disk(&self.paths.widgets_dir, &input.package)?;
        }

        if let Some(ref state) = input.state {
            self.store.save_widget_state(&widget_id, state, now_ms)?;
        }

        let rich_step_seq = match (&input.rich_step, &input.state) {
            (Some(rich), Some(state)) => {
                let meta = self.store.append_rich_step(
                    &rich.artifact_id,
                    rich.note.as_deref(),
                    &rich.added_block_ids,
                    &rich.added_shape_ids,
                    state,
                    now_ms,
                )?;
                Some(meta.seq)
            }
            _ => None,
        };

        if let Some(ref layout_item) = input.layout {
            CanvasService::new(self.store.clone(), self.bus.clone(), self.paths.clone())
                .save_layout_no_sync(layout_item.clone())?;
        }

        match input.source_sync {
            ArtifactSourceSync::Unchanged => {}
            ArtifactSourceSync::Stop {
                disable_feedback_rules,
            } => {
                self.bus.stop_widget_sources(&widget_id);
                if disable_feedback_rules {
                    if let Some(ref hook) = self.lifecycle_hook {
                        hook.on_artifact_feedback_disable(&widget_id, input.origin.as_str())?;
                    }
                }
            }
            ArtifactSourceSync::ActivateAndSyncRules => {
                if input.package.manifest.sources.is_empty() {
                    self.bus.stop_widget_sources(&widget_id);
                } else {
                    self.bus.schedule_widget_sources(&input.package)?;
                }
                if let Some(ref hook) = self.lifecycle_hook {
                    hook.on_artifact_feedback_sync(&input.package, input.origin.as_str())?;
                }
            }
        }

        let mut event_payload = input.event_payload;
        if let Some(seq) = rich_step_seq {
            event_payload.step_seq = Some(seq);
        }

        self.bus.publish_hub(
            HubEvent::WidgetUpdated(event_payload),
            input.origin.as_str(),
        );

        if let Some(ref layout_item) = input.layout {
            self.bus.publish_hub(
                HubEvent::LayoutUpdated(HubLayoutUpdatedPayload {
                    canvas_id: Some(layout_item.canvas_id.clone()),
                    items: Some(vec![layout_item.clone()]),
                    ..Default::default()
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
        if let Some(ref hook) = self.lifecycle_hook {
            hook.on_widget_deleted(widget_id, origin.as_str())?;
        }
        if let Some(existing) = self.store.get_widget(widget_id)? {
            remove_managed_artifact_file_if_owned(&self.paths.artifacts_dir, &existing);
        }
        remove_widget_from_disk(&self.paths.widgets_dir, widget_id);
        let deleted = self.store.delete_widget(widget_id)?;
        self.bus.publish_hub(
            HubEvent::WidgetDeleted(HubWidgetDeletedPayload {
                widget_id: Some(widget_id.to_string()),
                ..Default::default()
            }),
            origin.as_str(),
        );
        Ok(deleted)
    }

    /// Schedule data sources for all already-installed widgets stored in SQLite.
    pub fn schedule_installed_widgets(&self) -> Result<usize, AppError> {
        let existing = self.store.list_widgets()?;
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

    pub fn list(&self) -> Result<Vec<WidgetPackage>, AppError> {
        Ok(self.store.list_widgets()?)
    }

    pub fn get(&self, widget_id: &str) -> Result<Option<WidgetPackage>, AppError> {
        Ok(self.store.get_widget(widget_id)?)
    }

    pub fn get_with_updated_at(
        &self,
        widget_id: &str,
    ) -> Result<Option<(WidgetPackage, i64)>, AppError> {
        Ok(self.store.get_widget_with_updated_at(widget_id)?)
    }

    pub fn get_state(&self, widget_id: &str) -> Result<Option<WidgetStateRecord>, AppError> {
        Ok(self.store.get_widget_state(widget_id)?)
    }

    pub fn save_state(&self, widget_id: &str, state: &Value) -> Result<(), AppError> {
        self.save_state_at(widget_id, state, EventBus::now_ms())
    }

    pub fn save_state_at(
        &self,
        widget_id: &str,
        state: &Value,
        now_ms: i64,
    ) -> Result<(), AppError> {
        self.store.save_widget_state(widget_id, state, now_ms)?;
        Ok(())
    }

    pub fn get_config(&self, widget_id: &str) -> Result<Option<WidgetConfigRecord>, AppError> {
        Ok(self.store.get_widget_config(widget_id)?)
    }

    pub fn save_config(
        &self,
        widget_id: &str,
        config: Value,
    ) -> Result<WidgetConfigRecord, AppError> {
        Ok(self.bus.update_widget_config(widget_id, config)?)
    }

    pub fn load_effective_config(
        &self,
        pkg: &WidgetPackage,
    ) -> Result<Map<String, Value>, AppError> {
        Ok(self.bus.load_effective_config(pkg)?)
    }

    pub fn collect_secret_plaintexts(
        &self,
        pkg: &WidgetPackage,
        raw_config: Option<&Value>,
    ) -> Vec<String> {
        self.bus.collect_widget_secret_plaintexts(pkg, raw_config)
    }

    pub fn is_ai_readable(&self, pkg: &WidgetPackage) -> Result<bool, AppError> {
        Ok(self.bus.is_widget_ai_readable(pkg)?)
    }

    pub fn set_ai_readable(
        &self,
        widget_id: &str,
        allow_ai_read: bool,
        origin: Origin,
    ) -> Result<bool, AppError> {
        let updated = self.bus.set_widget_ai_readable(widget_id, allow_ai_read)?;
        self.bus.publish_hub(
            HubEvent::WidgetUpdated(HubWidgetUpdatedPayload {
                widget_id: Some(widget_id.to_string()),
                allow_ai_read: Some(updated),
                ..Default::default()
            }),
            origin.as_str(),
        );
        Ok(updated)
    }

    pub fn list_with_state(&self, canvas_id: Option<&str>) -> Result<Vec<WidgetBundle>, AppError> {
        let cid = canvas_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(DEFAULT_CANVAS_ID);
        let widgets = self.store.list_widgets()?;
        let layouts = self.store.list_layouts_for_canvas(cid)?;
        let mut out = Vec::with_capacity(widgets.len());
        for pkg in widgets {
            let state = self.store.get_widget_state(&pkg.manifest.id)?;
            let layout = layouts
                .iter()
                .find(|l| l.widget_id == pkg.manifest.id)
                .cloned();
            let config = self.store.get_widget_config(&pkg.manifest.id)?;
            let allow_ai_read = self.bus.is_widget_ai_readable(&pkg)?;
            out.push(WidgetBundle {
                package: pkg,
                state,
                layout,
                config,
                allow_ai_read,
            });
        }
        Ok(out)
    }

    pub fn export_package(&self, widget_id: &str) -> Result<PathBuf, AppError> {
        self.export_package_to_dir(widget_id, &self.paths.export_dir)
    }

    pub fn export_package_to_dir(
        &self,
        widget_id: &str,
        export_dir: &Path,
    ) -> Result<PathBuf, AppError> {
        let pkg = self
            .store
            .get_widget(widget_id)?
            .ok_or_else(|| AppError::Bus(BusError::WidgetNotFound(widget_id.to_string())))?;
        let bytes = pkg.export_zip_bytes()?;
        std::fs::create_dir_all(export_dir)?;
        let path = export_dir.join(format!("{widget_id}.pulsewidget"));
        std::fs::write(&path, bytes)?;
        Ok(path)
    }

    pub async fn execute_action(
        &self,
        widget_id: &str,
        action_id: &str,
        confirmed: bool,
        payload: Option<Value>,
    ) -> Result<ActionExecutionResult, AppError> {
        Ok(self
            .bus
            .execute_widget_action_with_payload(widget_id, action_id, confirmed, payload)
            .await?)
    }

    pub fn list_topics(&self) -> Vec<TopicSummary> {
        self.bus.list_topics()
    }

    pub fn inspect_topic(&self, topic: &str, limit: usize) -> Vec<BusEvent> {
        self.bus.inspect_topic(topic, limit)
    }

    pub fn get_recent_topic_events(&self, topics: &[String]) -> Vec<BusEvent> {
        let mut out = Vec::new();
        let mut seen = HashSet::new();
        for topic in topics {
            if !seen.insert(topic.clone()) {
                continue;
            }
            if let Some(evt) = self.bus.inspect_topic(topic, 1).into_iter().next() {
                out.push(evt);
            }
        }
        out
    }

    pub fn save_exported_media_bytes(
        &self,
        filename: &str,
        bytes: &[u8],
    ) -> Result<hub_contracts::ipc::ExportedMediaFileResult, AppError> {
        crate::media_export::save_exported_media_bytes_app(&self.paths.export_dir, filename, bytes)
    }

    pub fn resolve_exported_media_path(&self, raw_path: &str) -> Result<PathBuf, AppError> {
        crate::media_export::resolve_exported_media_path_app(&self.paths.export_dir, raw_path)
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
