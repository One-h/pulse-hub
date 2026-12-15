use super::{build_artifact_static_logic_js, ArtifactService};
use core_bus::{BusError, EventBus};
use hub_app::{remove_managed_artifact_file_if_owned, remove_widget_from_disk, AppError};
use hub_contracts::artifact::{
    AffectedArtifactsSummary, ArtifactLiveStatus, CascadeArtifactsPolicy,
};
use hub_contracts::canvas::{CanvasLayoutItem, DEFAULT_CANVAS_ID};
use hub_contracts::events::{
    HubEvent, HubLayoutUpdatedPayload, HubWidgetDeletedPayload, HubWidgetUpdatedPayload,
};
use std::collections::HashMap;
use widget_pkg::{WidgetPackage, WidgetPermissions};

impl ArtifactService {
    /// Archive a single deliverable artifact widget:
    /// - Stops any running live sources and resets active live status back to `static` (preserving `liveProposal`)
    /// - Records `archivedAt` and `archivedFromCanvasId` in `manifest.artifact` and `widgets.archived_at`
    /// - Marks all `canvas_layout` placements `visible = false`
    /// - Preserves `widget_states`, `widget_configs`, `artifact_graph_ops`, and `artifact_graph_branches` untouched.
    pub fn archive(&self, widget_id: &str) -> Result<WidgetPackage, AppError> {
        let (pkg, hidden_layouts) =
            self.archive_artifact_widget_inner(widget_id, EventBus::now_ms())?;

        self.bus.publish_hub(
            HubEvent::WidgetUpdated(HubWidgetUpdatedPayload {
                widget_id: Some(widget_id.to_string()),
                artifact_id: pkg
                    .manifest
                    .artifact
                    .as_ref()
                    .map(|a| a.artifact_id.clone()),
                action: Some("archived".to_string()),
                archived: Some(true),
                archived_at: pkg.manifest.artifact.as_ref().and_then(|a| a.archived_at),
                ..Default::default()
            }),
            "ui:artifact.archive",
        );
        self.publish_layout_updates_by_canvas(&hidden_layouts, "ui:artifact.archive");

        Ok(pkg)
    }

    fn archive_artifact_widget_inner(
        &self,
        widget_id: &str,
        now_ms: i64,
    ) -> Result<(WidgetPackage, Vec<CanvasLayoutItem>), BusError> {
        let mut pkg = self
            .store
            .get_widget(widget_id)?
            .ok_or_else(|| BusError::WidgetNotFound(widget_id.to_string()))?;

        let mut artifact = pkg.manifest.artifact.clone().ok_or_else(|| {
            BusError::InvalidCanvas(format!(
                "widget '{widget_id}' is not a deliverable artifact"
            ))
        })?;

        self.bus.stop_widget_sources(widget_id);
        let _ = self.disable_artifact_feedback_rules(widget_id, "ui:artifact.archive")?;

        if artifact.live_status == ArtifactLiveStatus::Active {
            artifact.live_status = ArtifactLiveStatus::Static;
            let summary = artifact
                .live_proposal
                .as_ref()
                .and_then(|p| p.summary.as_deref());
            let static_logic_js =
                build_artifact_static_logic_js(&artifact, &pkg.manifest.name, summary)?;
            pkg.manifest.permissions = WidgetPermissions::default();
            pkg.manifest.sources.clear();
            pkg.manifest.topics.clear();
            pkg.manifest.actions.clear();
            pkg.logic_js = Some(static_logic_js);
        }

        let existing_layouts = self.store.list_layouts_for_widget(widget_id)?;
        let origin_canvas = artifact
            .archived_from_canvas_id
            .clone()
            .or_else(|| {
                existing_layouts
                    .iter()
                    .find(|l| l.visible)
                    .or_else(|| existing_layouts.first())
                    .map(|l| l.canvas_id.clone())
            })
            .unwrap_or_else(|| DEFAULT_CANVAS_ID.to_string());

        if artifact.archived_at.is_none() {
            artifact.archived_at = Some(now_ms);
        }
        artifact.archived_from_canvas_id = Some(origin_canvas);
        pkg.manifest.artifact = Some(artifact);

        pkg.validate()?;
        self.store.upsert_widget(&pkg, now_ms)?;
        let hidden_layouts = self.store.set_widget_layouts_visibility(widget_id, false)?;

        Ok((pkg, hidden_layouts))
    }

    /// Restore an archived deliverable artifact back to a canvas at the computed non-overlapping layout.
    /// Clears `archivedAt` / `archivedFromCanvasId`, sets `visible = true`, preserves all state and
    /// Living Graph history/branches, and broadcasts real-time updates to the desktop canvas.
    pub fn restore_artifact_widget_with_layout(
        &self,
        widget_id: &str,
        mut layout: CanvasLayoutItem,
    ) -> Result<(WidgetPackage, CanvasLayoutItem), BusError> {
        let mut pkg = self
            .store
            .get_widget(widget_id)?
            .ok_or_else(|| BusError::WidgetNotFound(widget_id.to_string()))?;

        let mut artifact = pkg.manifest.artifact.clone().ok_or_else(|| {
            BusError::InvalidCanvas(format!(
                "widget '{widget_id}' is not a deliverable artifact"
            ))
        })?;

        artifact.archived_at = None;
        artifact.archived_from_canvas_id = None;
        pkg.manifest.artifact = Some(artifact.clone());
        pkg.validate()?;

        layout.widget_id = widget_id.to_string();
        layout.visible = true;
        if layout.canvas_id.trim().is_empty() {
            layout.canvas_id = DEFAULT_CANVAS_ID.to_string();
        }

        let now_ms = EventBus::now_ms();
        self.store.upsert_widget(&pkg, now_ms)?;
        self.store.upsert_layout(&layout)?;

        self.bus.publish_hub(
            HubEvent::WidgetUpdated(HubWidgetUpdatedPayload {
                widget_id: Some(widget_id.to_string()),
                artifact_id: Some(artifact.artifact_id),
                canvas_id: Some(layout.canvas_id.clone()),
                action: Some("restored".to_string()),
                archived: Some(false),
                ..Default::default()
            }),
            "ui:artifact.restore",
        );
        self.bus.publish_hub(
            HubEvent::LayoutUpdated(HubLayoutUpdatedPayload {
                canvas_id: Some(layout.canvas_id.clone()),
                items: Some(vec![layout.clone()]),
                ..Default::default()
            }),
            "ui:artifact.restore",
        );

        Ok((pkg, layout))
    }

    /// Permanently delete all currently archived deliverable artifacts along with their states,
    /// configs, layouts, managed files, disk mirrors, and Living Graph operations/branches.
    pub fn clear_archived(&self, confirmed: bool) -> Result<AffectedArtifactsSummary, AppError> {
        if !confirmed {
            return Err(AppError::InvalidInput(
                "clearing archived artifacts requires explicit confirmation".into(),
            ));
        }
        let archived = self.store.list_archived_artifacts()?;
        let mut deleted_ids = Vec::with_capacity(archived.len());
        for pkg in &archived {
            let wid = &pkg.manifest.id;
            self.bus.stop_widget_sources(wid);
            let _ = self.cleanup_widget_feedback_rules(wid, "ui:artifact.clear_archived")?;
            if self.store.delete_widget(wid)? {
                deleted_ids.push(wid.clone());
            }
        }

        if !deleted_ids.is_empty() {
            for wid in &deleted_ids {
                self.bus.publish_hub(
                    HubEvent::WidgetDeleted(HubWidgetDeletedPayload {
                        widget_id: Some(wid.clone()),
                        action: Some("cleared_archive".to_string()),
                        ..Default::default()
                    }),
                    "ui:artifact.clear_archived",
                );
            }
        }

        for pkg in &archived {
            if deleted_ids.contains(&pkg.manifest.id) {
                remove_managed_artifact_file_if_owned(&self.paths.artifacts_dir, pkg);
            }
        }
        for wid in &deleted_ids {
            remove_widget_from_disk(&self.paths.widgets_dir, wid);
        }

        Ok(AffectedArtifactsSummary {
            action: CascadeArtifactsPolicy::Delete,
            count: deleted_ids.len(),
            widget_ids: deleted_ids,
        })
    }

    /// Apply a `CascadeArtifactsPolicy` (`keep`, `archive`, or `delete`) to all deliverable
    /// artifact widgets linked to `session_id` via `manifest.artifact.sourceSessionId`.
    /// Broadcasts `hub.widget.updated` / `hub.widget.deleted` / `hub.layout.updated` when `count > 0`.
    pub fn apply_session_artifact_cascade(
        &self,
        session_id: &str,
        policy: CascadeArtifactsPolicy,
        source: &str,
    ) -> Result<AffectedArtifactsSummary, BusError> {
        match policy {
            CascadeArtifactsPolicy::Keep => Ok(AffectedArtifactsSummary {
                action: CascadeArtifactsPolicy::Keep,
                count: 0,
                widget_ids: Vec::new(),
            }),
            CascadeArtifactsPolicy::Archive => {
                let widget_ids = self
                    .store
                    .list_artifact_widget_ids_by_source_session(session_id, false)?;
                if widget_ids.is_empty() {
                    return Ok(AffectedArtifactsSummary {
                        action: CascadeArtifactsPolicy::Archive,
                        count: 0,
                        widget_ids: Vec::new(),
                    });
                }

                let now_ms = EventBus::now_ms();
                let mut archived_ids = Vec::with_capacity(widget_ids.len());
                let mut all_hidden_layouts = Vec::new();
                for wid in widget_ids {
                    match self.archive_artifact_widget_inner(&wid, now_ms) {
                        Ok((_, hidden)) => {
                            archived_ids.push(wid);
                            all_hidden_layouts.extend(hidden);
                        }
                        Err(BusError::WidgetNotFound(_)) => continue,
                        Err(err) => return Err(err),
                    }
                }

                if !archived_ids.is_empty() {
                    self.bus.publish_hub(
                        HubEvent::WidgetUpdated(HubWidgetUpdatedPayload {
                            action: Some("cascade_archived".to_string()),
                            source_session_id: Some(session_id.to_string()),
                            widget_ids: Some(archived_ids.clone()),
                            count: Some(archived_ids.len()),
                            ..Default::default()
                        }),
                        source,
                    );
                    self.publish_layout_updates_by_canvas(&all_hidden_layouts, source);
                }

                Ok(AffectedArtifactsSummary {
                    action: CascadeArtifactsPolicy::Archive,
                    count: archived_ids.len(),
                    widget_ids: archived_ids,
                })
            }
            CascadeArtifactsPolicy::Delete => {
                let widget_ids = self
                    .store
                    .list_artifact_widget_ids_by_source_session(session_id, true)?;
                if widget_ids.is_empty() {
                    return Ok(AffectedArtifactsSummary {
                        action: CascadeArtifactsPolicy::Delete,
                        count: 0,
                        widget_ids: Vec::new(),
                    });
                }

                let mut deleted_ids = Vec::with_capacity(widget_ids.len());
                let mut removed_canvases: Vec<(String, String)> = Vec::new();
                for wid in widget_ids {
                    let prev_layouts = self.store.list_layouts_for_widget(&wid)?;
                    self.bus.stop_widget_sources(&wid);
                    let _ = self.cleanup_widget_feedback_rules(&wid, source)?;
                    if self.store.delete_widget(&wid)? {
                        for layout in prev_layouts {
                            removed_canvases.push((layout.canvas_id, wid.clone()));
                        }
                        deleted_ids.push(wid);
                    }
                }

                if !deleted_ids.is_empty() {
                    for wid in &deleted_ids {
                        self.bus.publish_hub(
                            HubEvent::WidgetDeleted(HubWidgetDeletedPayload {
                                widget_id: Some(wid.clone()),
                                source_session_id: Some(session_id.to_string()),
                                action: Some("cascade_deleted".to_string()),
                                ..Default::default()
                            }),
                            source,
                        );
                    }
                    for (canvas_id, wid) in removed_canvases {
                        self.bus.publish_hub(
                            HubEvent::LayoutUpdated(HubLayoutUpdatedPayload {
                                canvas_id: Some(canvas_id),
                                widget_id: Some(wid),
                                removed: Some(true),
                                ..Default::default()
                            }),
                            source,
                        );
                    }
                }

                Ok(AffectedArtifactsSummary {
                    action: CascadeArtifactsPolicy::Delete,
                    count: deleted_ids.len(),
                    widget_ids: deleted_ids,
                })
            }
        }
    }

    fn publish_layout_updates_by_canvas(&self, layouts: &[CanvasLayoutItem], source: &str) {
        if layouts.is_empty() {
            return;
        }
        let mut by_canvas: HashMap<&str, Vec<&CanvasLayoutItem>> = HashMap::new();
        for item in layouts {
            by_canvas
                .entry(item.canvas_id.as_str())
                .or_default()
                .push(item);
        }
        let mut canvas_ids: Vec<&str> = by_canvas.keys().copied().collect();
        canvas_ids.sort_unstable();
        for canvas_id in canvas_ids {
            if let Some(items) = by_canvas.get(canvas_id) {
                self.bus.publish_hub(
                    HubEvent::LayoutUpdated(HubLayoutUpdatedPayload {
                        canvas_id: Some(canvas_id.to_string()),
                        items: Some(items.iter().map(|item| (*item).clone()).collect()),
                        ..Default::default()
                    }),
                    source,
                );
            }
        }
    }
}
