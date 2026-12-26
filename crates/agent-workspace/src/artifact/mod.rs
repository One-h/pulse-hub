pub mod archive;
pub mod content;
pub mod deliver;
pub mod error;
pub mod live;
pub mod logic_js;
pub mod series;
pub mod source;

pub use content::{
    audit_sketch_block, build_canvas_deliver_reply_hint, build_canvas_rich_patch_reply_hint,
    build_graph_widget_state, build_truncated_fork_context,
    collect_sketch_layout_warnings_in_blocks, compute_rich_step_diff, derive_graph_edge_id,
    fnv1a_64_hex, normalize_artifact_slug_lossy, project_graph_ops, sanitize_artifact_slug,
    RichStepDiff, ARTIFACT_WIDGET_ID_PREFIX, MAX_SKETCH_LAYOUT_WARNINGS,
};
pub use deliver::{
    resolve_rich_artifact_widget, DeliverOutcome, DeliverRequest, DeliverService, RichPatchOutcome,
    RichPatchRequest,
};
pub use error::ArtifactServiceError;
pub use logic_js::{build_artifact_live_logic_js, build_artifact_static_logic_js};
pub use series::{
    compute_metric_trends, extract_series_snapshot, format_previous_baseline_context,
    parse_scalar_metric,
};
pub use source::{
    extract_artifact_export_content, is_file_backed_artifact_kind, managed_extension_for_kind,
    read_validated_artifact_source, sanitize_managed_path_segment, sha256_hex,
    validate_source_extension, write_managed_artifact_source, ArtifactSourceFileRead,
    MAX_ARTIFACT_SOURCE_BYTES,
};

use core_bus::{BusError, EventBus, ScheduleBaselineProvider};
use hub_app::{AppError, AppPaths, CanvasService, WidgetLifecycleHook};
use hub_contracts::artifact::{ArtifactFileExportResult, WidgetArtifactKind};
use hub_contracts::series::{
    ArtifactSeriesHistoryResponse, ArtifactSeriesMetaSummary, MAX_ARTIFACT_SERIES_SNAPSHOTS,
};
use hub_store::StateStore;
use std::path::{Path, PathBuf};
use widget_pkg::WidgetBundle;
use widget_pkg::WidgetPackage;

/// Exportable content and dialog defaults prepared by [`ArtifactService::prepare_export`].
#[derive(Debug, Clone)]
pub struct PreparedArtifactExport {
    pub content: String,
    pub ext: &'static str,
    pub filename: String,
    pub default_dir: Option<PathBuf>,
}

/// Derive a safe default export filename for a file-backed or generated artifact.
pub fn default_artifact_export_filename(pkg: &WidgetPackage, default_ext: &str) -> String {
    let artifact = pkg.manifest.artifact.as_ref();
    if let Some(raw_path) = artifact.and_then(|a| a.source_path.as_deref()) {
        if let Some(name) = Path::new(raw_path).file_name().and_then(|n| n.to_str()) {
            let trimmed = name.trim();
            if !trimmed.is_empty()
                && !trimmed.chars().any(char::is_control)
                && !trimmed.contains('/')
                && !trimmed.contains('\\')
            {
                let ext = Path::new(trimmed)
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(str::to_ascii_lowercase)
                    .unwrap_or_default();
                let valid_ext = match artifact.map(|a| a.kind) {
                    Some(WidgetArtifactKind::Markdown) => {
                        matches!(ext.as_str(), "md" | "markdown" | "txt")
                    }
                    Some(WidgetArtifactKind::Html) => matches!(ext.as_str(), "html" | "htm"),
                    _ => false,
                };
                if valid_ext {
                    return trimmed.to_string();
                }
            }
        }
    }
    let slug = artifact
        .map(|a| sanitize_managed_path_segment(&a.artifact_id, "artifact"))
        .unwrap_or_else(|| sanitize_managed_path_segment(&pkg.manifest.id, "artifact"));
    format!("{slug}.{default_ext}")
}

/// Application service orchestrating deliverable artifact live mode, archiving, restoration,
/// promotion, source-file syncing, and file export/reveal.
#[derive(Clone)]
pub struct ArtifactService {
    pub(crate) store: StateStore,
    pub(crate) bus: EventBus,
    pub(crate) paths: AppPaths,
}

impl ArtifactService {
    pub fn new(store: StateStore, bus: EventBus, paths: AppPaths) -> Self {
        Self { store, bus, paths }
    }

    pub fn restore(
        &self,
        widget_id: &str,
        fallback_canvas_id: Option<&str>,
    ) -> Result<WidgetBundle, AppError> {
        let pkg = self
            .store
            .get_widget(widget_id)?
            .ok_or_else(|| AppError::Bus(BusError::WidgetNotFound(widget_id.to_string())))?;
        let next_layout =
            CanvasService::new(self.store.clone(), self.bus.clone(), self.paths.clone())
                .restore_layout(&pkg, fallback_canvas_id)?;
        let (restored_pkg, applied_layout) =
            self.restore_artifact_widget_with_layout(widget_id, next_layout)?;
        let state = self.store.get_widget_state(widget_id)?;
        let config = self.store.get_widget_config(widget_id)?;
        let allow_ai_read = self.bus.is_widget_ai_readable(&restored_pkg)?;
        Ok(WidgetBundle {
            package: restored_pkg,
            state,
            layout: Some(applied_layout),
            config,
            allow_ai_read,
        })
    }

    pub fn list_archived(&self) -> Result<Vec<WidgetBundle>, AppError> {
        let archived = self.store.list_archived_artifacts()?;
        let mut out = Vec::with_capacity(archived.len());
        for pkg in archived {
            let id = pkg.manifest.id.clone();
            let state = self.store.get_widget_state(&id)?;
            let layout = self.store.list_layouts_for_widget(&id)?.into_iter().next();
            let config = self.store.get_widget_config(&id)?;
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

    pub fn resolve_source_file_for_reveal(&self, widget_id: &str) -> Result<PathBuf, AppError> {
        let pkg = self
            .store
            .get_widget(widget_id)?
            .ok_or_else(|| AppError::Bus(BusError::WidgetNotFound(widget_id.to_string())))?;
        let source_path = pkg
            .manifest
            .artifact
            .and_then(|a| a.source_path)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                AppError::InvalidInput("artifact does not have a bound local file".into())
            })?;
        let target = PathBuf::from(&source_path);
        if !target.is_absolute() {
            return Err(AppError::InvalidInput(
                "artifact sourcePath must be an absolute path".into(),
            ));
        }
        let meta = std::fs::metadata(&target).map_err(|_| {
            AppError::InvalidInput(format!("source file does not exist: {source_path}"))
        })?;
        if !meta.is_file() {
            return Err(AppError::InvalidInput(format!(
                "source path is not a regular file: {source_path}"
            )));
        }
        Ok(target)
    }

    pub fn prepare_export(&self, widget_id: &str) -> Result<PreparedArtifactExport, AppError> {
        let pkg = self
            .store
            .get_widget(widget_id)?
            .ok_or_else(|| AppError::Bus(BusError::WidgetNotFound(widget_id.to_string())))?;
        let state = self.store.get_widget_state(widget_id)?;
        let (content, ext) =
            extract_artifact_export_content(&pkg, state.as_ref().map(|s| &s.state))?;
        let filename = default_artifact_export_filename(&pkg, ext);
        let default_dir = pkg
            .manifest
            .artifact
            .as_ref()
            .and_then(|a| a.source_path.as_deref())
            .and_then(|p| Path::new(p).parent())
            .filter(|d| d.is_dir())
            .map(Path::to_path_buf);
        Ok(PreparedArtifactExport {
            content,
            ext,
            filename,
            default_dir,
        })
    }

    pub fn write_exported_file(
        &self,
        dest_path: &Path,
        content: &str,
        fallback_filename: &str,
    ) -> Result<ArtifactFileExportResult, AppError> {
        if let Some(parent) = dest_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(dest_path, content.as_bytes())?;
        let resolved_name = dest_path
            .file_name()
            .and_then(|n| n.to_str())
            .map(ToString::to_string)
            .unwrap_or_else(|| fallback_filename.to_string());
        Ok(ArtifactFileExportResult {
            saved: true,
            cancelled: false,
            path: Some(dest_path.to_string_lossy().to_string()),
            filename: resolved_name,
            size_bytes: content.len(),
        })
    }

    pub fn series_counts(
        &self,
        series_keys: &[String],
    ) -> Result<Vec<ArtifactSeriesMetaSummary>, AppError> {
        Ok(self.store.batch_artifact_series_meta(series_keys)?)
    }

    pub fn series_history(
        &self,
        artifact_id: &str,
        series_key_override: Option<&str>,
        limit: Option<usize>,
    ) -> Result<ArtifactSeriesHistoryResponse, AppError> {
        let clean_artifact_id = artifact_id.trim();
        let slug = sanitize_artifact_slug(clean_artifact_id)
            .map_err(|e| AppError::InvalidInput(e.to_string()))?;
        let widget_id = format!("{ARTIFACT_WIDGET_ID_PREFIX}{slug}");
        let widget = self.store.get_widget(&widget_id)?;
        let meta = widget.as_ref().and_then(|w| w.manifest.artifact.as_ref());

        let resolved_series_key = series_key_override
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .or_else(|| meta.and_then(|m| m.series_key.clone()))
            .unwrap_or_else(|| clean_artifact_id.to_string());

        let clamped_limit = limit.unwrap_or(30).clamp(1, MAX_ARTIFACT_SERIES_SNAPSHOTS);
        let (snapshots, total_snapshots) = self
            .store
            .list_artifact_series_snapshots(&resolved_series_key, clamped_limit)?;
        let metric_trends = compute_metric_trends(&snapshots);
        let resolved_schedule_id = snapshots
            .last()
            .and_then(|s| s.schedule_id.clone())
            .or_else(|| meta.and_then(|m| m.schedule_id.clone()));

        Ok(ArtifactSeriesHistoryResponse {
            series_key: resolved_series_key,
            artifact_id: clean_artifact_id.to_string(),
            widget_id,
            schedule_id: resolved_schedule_id,
            total_snapshots,
            snapshots,
            metric_trends,
        })
    }
}

impl ScheduleBaselineProvider for ArtifactService {
    fn load_baseline_context(
        &self,
        schedule_id: &str,
        series_key: Option<&str>,
        max_chars: usize,
    ) -> Option<String> {
        let snapshot = self
            .store
            .get_latest_series_snapshot_for_schedule(schedule_id, series_key)
            .ok()
            .flatten()?;
        Some(format_previous_baseline_context(&snapshot, max_chars))
    }
}

impl WidgetLifecycleHook for ArtifactService {
    fn on_artifact_feedback_disable(&self, widget_id: &str, source: &str) -> Result<(), AppError> {
        let _ = self.disable_artifact_feedback_rules(widget_id, source)?;
        Ok(())
    }

    fn on_artifact_feedback_sync(&self, pkg: &WidgetPackage, source: &str) -> Result<(), AppError> {
        Ok(self.sync_active_artifact_feedback_rules(pkg, source)?)
    }

    fn on_widget_deleted(&self, widget_id: &str, source: &str) -> Result<(), AppError> {
        let _ = self.cleanup_widget_feedback_rules(widget_id, source)?;
        Ok(())
    }
}
