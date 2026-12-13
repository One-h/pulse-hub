use crate::layout::compute_restore_artifact_layout;
use core_bus::{
    extract_artifact_export_content, sanitize_managed_path_segment, BusError, EventBus,
};
use hub_app::{
    remove_managed_artifact_file_if_owned, remove_widget_from_disk, write_widget_to_disk, AppError,
    AppPaths, WidgetBundle,
};
use std::path::{Path, PathBuf};
use widget_pkg::{
    AffectedArtifactsSummary, ArtifactFileExportResult, ArtifactSourceReloadResult,
    NotificationRule, WidgetArtifactKind, WidgetPackage,
};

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
    bus: EventBus,
    paths: AppPaths,
}

impl ArtifactService {
    pub fn new(bus: EventBus, paths: AppPaths) -> Self {
        Self { bus, paths }
    }

    pub fn activate_live(
        &self,
        widget_id: &str,
        enable_feedback: bool,
    ) -> Result<WidgetPackage, AppError> {
        Ok(self
            .bus
            .activate_artifact_live_with_options(widget_id, enable_feedback)?)
    }

    pub fn set_feedback_enabled(
        &self,
        widget_id: &str,
        enabled: bool,
    ) -> Result<Vec<NotificationRule>, AppError> {
        Ok(self.bus.set_artifact_feedback_enabled(widget_id, enabled)?)
    }

    pub fn pause_live(&self, widget_id: &str) -> Result<WidgetPackage, AppError> {
        Ok(self.bus.pause_artifact_live(widget_id)?)
    }

    pub fn refresh_live(&self, widget_id: &str) -> Result<bool, AppError> {
        Ok(self.bus.refresh_artifact_live(widget_id)?)
    }

    pub fn promote(&self, widget_id: &str) -> Result<WidgetPackage, AppError> {
        let pkg = self.bus.promote_artifact(widget_id)?;
        write_widget_to_disk(&self.paths.widgets_dir, &pkg)?;
        Ok(pkg)
    }

    pub fn archive(&self, widget_id: &str) -> Result<WidgetPackage, AppError> {
        Ok(self.bus.archive_artifact_widget(widget_id)?)
    }

    pub fn restore(
        &self,
        widget_id: &str,
        fallback_canvas_id: Option<&str>,
    ) -> Result<WidgetBundle, AppError> {
        let pkg = self
            .bus
            .store()
            .get_widget(widget_id)?
            .ok_or_else(|| AppError::Bus(BusError::WidgetNotFound(widget_id.to_string())))?;
        let next_layout =
            compute_restore_artifact_layout(self.bus.store(), &pkg, fallback_canvas_id)?;
        let (restored_pkg, applied_layout) = self
            .bus
            .restore_artifact_widget_with_layout(widget_id, next_layout)?;
        let state = self.bus.store().get_widget_state(widget_id)?;
        let config = self.bus.store().get_widget_config(widget_id)?;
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
        let archived = self.bus.store().list_archived_artifacts()?;
        let mut out = Vec::with_capacity(archived.len());
        for pkg in archived {
            let id = pkg.manifest.id.clone();
            let state = self.bus.store().get_widget_state(&id)?;
            let layout = self
                .bus
                .store()
                .list_layouts_for_widget(&id)?
                .into_iter()
                .next();
            let config = self.bus.store().get_widget_config(&id)?;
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

    pub fn clear_archived(&self, confirmed: bool) -> Result<AffectedArtifactsSummary, AppError> {
        if !confirmed {
            return Err(AppError::InvalidInput(
                "clearing archived artifacts requires explicit confirmation".into(),
            ));
        }
        let archived_pkgs = self.bus.store().list_archived_artifacts()?;
        let summary = self.bus.clear_archived_artifacts()?;
        for pkg in &archived_pkgs {
            if summary.widget_ids.contains(&pkg.manifest.id) {
                remove_managed_artifact_file_if_owned(&self.paths.artifacts_dir, pkg);
            }
        }
        for wid in &summary.widget_ids {
            remove_widget_from_disk(&self.paths.widgets_dir, wid);
        }
        Ok(summary)
    }

    pub fn reload_from_source(
        &self,
        widget_id: &str,
    ) -> Result<ArtifactSourceReloadResult, AppError> {
        Ok(self.bus.reload_artifact_from_source(widget_id)?)
    }

    pub fn sync_sources(
        &self,
        widget_ids: &[String],
    ) -> Result<Vec<ArtifactSourceReloadResult>, AppError> {
        Ok(self.bus.sync_artifact_sources(widget_ids)?)
    }

    pub fn resolve_source_file_for_reveal(&self, widget_id: &str) -> Result<PathBuf, AppError> {
        let pkg = self
            .bus
            .store()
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
            .bus
            .store()
            .get_widget(widget_id)?
            .ok_or_else(|| AppError::Bus(BusError::WidgetNotFound(widget_id.to_string())))?;
        let state = self.bus.store().get_widget_state(widget_id)?;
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
}
