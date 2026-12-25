use crate::canvas_geometry::{
    compute_acp_card_chrome, compute_acp_card_rendered_box,
    compute_acp_card_rendered_box_from_size, compute_artifact_card_rendered_box,
    compute_auto_layout_for_canvas, compute_card_chrome, compute_cluster_layout_for_canvas,
    compute_gather_session_artifacts_layout, compute_rendered_layout_entry,
    compute_restore_artifact_layout, compute_zone_bounds_from_boxes, place_card_in_store,
    task_zone_id_for_session, AutoLayoutOutcome, AutoLayoutStrategy, CardPlacementKind,
    CardPlacementRequest, CardPlacementResult, ACP_DRAWER_SESSION_ID,
    ARTIFACT_SOURCE_BAR_CHROME_HEIGHT,
};
use crate::error::AppError;
use crate::origin::Origin;
use crate::paths::AppPaths;
use crate::widget_service::remove_widget_from_disk;
use async_trait::async_trait;
use core_bus::EventBus;
use hub_contracts::acp::is_acp_observer_session_id;
use hub_contracts::canvas::{
    is_task_zone_id, CanvasInfo, CanvasLayoutItem, CanvasViewport, CanvasZone, RenderedLayoutEntry,
    DEFAULT_CANVAS_ID,
};
use hub_contracts::desktop::{DesktopSettings, EdgeDirection};
use hub_contracts::events::{
    HubAcpUpdatedPayload, HubCanvasUpdatedPayload, HubEvent, HubLayoutUpdatedPayload,
    HubWidgetDeletedPayload, HubZonesUpdatedPayload,
};
use hub_contracts::ipc::GatherSessionArtifactsResult;
use hub_store::{CanvasDeleteOutcome, StateStore};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use uuid::Uuid;
use widget_pkg::WidgetPackage;

/// Cross-domain hook notified after a canvas is deleted in SQLite so upper-layer runtimes
/// (such as `AcpSessionPool`) can terminate live sessions and remove managed attachments
/// without introducing a reverse dependency from `hub-app` to `agent-workspace`.
#[async_trait]
pub trait CanvasDeletionHook: Send + Sync {
    async fn on_canvas_deleted(&self, canvas_id: &str, outcome: &CanvasDeleteOutcome);
}

/// Typed input for [`CanvasService::create`].
#[derive(Debug, Clone)]
pub struct CreateCanvasInput {
    pub id: Option<String>,
    pub name: String,
    pub origin: Origin,
}

/// Typed input for [`CanvasService::rename`].
#[derive(Debug, Clone)]
pub struct RenameCanvasInput {
    pub id: String,
    pub name: String,
    pub origin: Origin,
}

/// Outcome returned by [`CanvasService::delete`].
#[derive(Debug, Clone)]
pub struct CanvasDeleteResult {
    pub outcome: CanvasDeleteOutcome,
    pub updated_settings: Option<DesktopSettings>,
    pub active_canvas_id: String,
}

/// Typed input for [`CanvasService::save_layouts`].
#[derive(Debug, Clone)]
pub struct SaveLayoutsInput {
    pub items: Vec<CanvasLayoutItem>,
    pub origin: Origin,
}

/// Outcome returned by [`CanvasService::save_layouts`].
#[derive(Debug, Clone)]
pub struct SaveLayoutsOutcome {
    pub count: usize,
    pub rendered_boxes: Vec<RenderedLayoutEntry>,
}

/// Typed input for [`CanvasService::auto_layout`].
#[derive(Debug, Clone)]
pub struct AutoLayoutInput {
    pub canvas_id: Option<String>,
    pub strategy: AutoLayoutStrategy,
    pub columns: Option<usize>,
    pub gap: Option<f64>,
    pub sync_zones: bool,
    pub origin: Origin,
}

/// Outcome returned by [`CanvasService::auto_layout`].
#[derive(Debug, Clone)]
pub struct AutoLayoutResult {
    pub canvas_id: String,
    pub strategy: AutoLayoutStrategy,
    pub widgets: Vec<CanvasLayoutItem>,
    pub acp_sessions: Vec<CanvasLayoutItem>,
    pub zones: Vec<CanvasZone>,
    pub rendered_boxes: Vec<RenderedLayoutEntry>,
}

fn normalize_canvas_id(canvas_id: Option<&str>) -> &str {
    canvas_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_CANVAS_ID)
}

/// Unified application service governing canvases, layouts, auto-layout, zones, and viewports.
#[derive(Clone)]
pub struct CanvasService {
    store: StateStore,
    bus: EventBus,
    paths: AppPaths,
    deletion_hook: Option<Arc<dyn CanvasDeletionHook>>,
}

impl CanvasService {
    pub fn new(store: StateStore, bus: EventBus, paths: AppPaths) -> Self {
        Self {
            store,
            bus,
            paths,
            deletion_hook: None,
        }
    }

    pub fn with_deletion_hook(mut self, hook: Arc<dyn CanvasDeletionHook>) -> Self {
        self.deletion_hook = Some(hook);
        self
    }

    pub fn bus(&self) -> &EventBus {
        &self.bus
    }

    pub fn paths(&self) -> &AppPaths {
        &self.paths
    }

    pub fn list(&self) -> Result<Vec<CanvasInfo>, AppError> {
        Ok(self.store.list_canvases()?)
    }

    pub fn get(&self, id: &str) -> Result<Option<CanvasInfo>, AppError> {
        Ok(self.store.get_canvas(id)?)
    }

    pub fn create(&self, input: CreateCanvasInput) -> Result<CanvasInfo, AppError> {
        let canvas_id = input
            .id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| format!("canvas-{}", &Uuid::new_v4().simple().to_string()[..8]));
        let created = self.store.create_canvas(&canvas_id, &input.name)?;
        self.bus.publish_hub(
            HubEvent::CanvasUpdated(HubCanvasUpdatedPayload {
                canvas: Some(created.clone()),
                ..Default::default()
            }),
            input.origin.as_str(),
        );
        Ok(created)
    }

    pub fn rename(&self, input: RenameCanvasInput) -> Result<bool, AppError> {
        let updated = self.store.rename_canvas(&input.id, &input.name)?;
        if updated {
            self.bus.publish_hub(
                HubEvent::CanvasUpdated(HubCanvasUpdatedPayload {
                    canvas_id: Some(input.id),
                    name: Some(input.name),
                    ..Default::default()
                }),
                input.origin.as_str(),
            );
        }
        Ok(updated)
    }

    /// Delete a canvas atomically in SQLite, stop scheduled sources for exclusive artifact cards,
    /// invoke the injected [`CanvasDeletionHook`], remove exclusive widget disk mirrors, clean up
    /// dangling `DesktopSettings` canvas references, and publish `hub.widget.deleted` /
    /// `hub.canvas.updated`.
    pub async fn delete(&self, id: &str, origin: Origin) -> Result<CanvasDeleteResult, AppError> {
        let prev_layouts = self.store.list_layouts_for_canvas(id).unwrap_or_default();
        let outcome = self.bus.delete_canvas(id)?;
        if !outcome.deleted {
            let active_canvas_id = self
                .store
                .load_desktop_settings()
                .map(|s| s.active_canvas_id)
                .unwrap_or_else(|_| DEFAULT_CANVAS_ID.to_string());
            return Ok(CanvasDeleteResult {
                outcome,
                updated_settings: None,
                active_canvas_id,
            });
        }

        if let Some(ref hook) = self.deletion_hook {
            hook.on_canvas_deleted(id, &outcome).await;
        }

        for widget_id in &outcome.deleted_artifact_widget_ids {
            remove_widget_from_disk(&self.paths.widgets_dir, widget_id);
            self.bus.publish_hub(
                HubEvent::WidgetDeleted(HubWidgetDeletedPayload {
                    widget_id: Some(widget_id.clone()),
                    ..Default::default()
                }),
                origin.as_str(),
            );
        }
        let deleted_set: HashSet<&str> = outcome
            .deleted_artifact_widget_ids
            .iter()
            .map(String::as_str)
            .collect();
        self.sync_sources_for_widgets(
            prev_layouts
                .into_iter()
                .filter(|l| !deleted_set.contains(l.widget_id.as_str()))
                .map(|l| l.widget_id),
        );

        let mut settings = self.store.load_desktop_settings().unwrap_or_default();
        let mut settings_dirty = false;
        if settings.active_canvas_id == id
            || self.store.get_canvas(&settings.active_canvas_id)?.is_none()
        {
            settings.active_canvas_id = DEFAULT_CANVAS_ID.to_string();
            settings_dirty = true;
        }
        for dir in EdgeDirection::ALL {
            let slot = settings.edge_summon.slot_mut(dir);
            if slot.canvas_id == id || self.store.get_canvas(&slot.canvas_id)?.is_none() {
                slot.canvas_id = DEFAULT_CANVAS_ID.to_string();
                settings_dirty = true;
            }
        }
        if let Some(qc_canvas_id) = settings.quick_capture_canvas_id.clone() {
            if qc_canvas_id == id || self.store.get_canvas(&qc_canvas_id)?.is_none() {
                settings.quick_capture_canvas_id = None;
                settings_dirty = true;
            }
        }
        let updated_settings = if settings_dirty {
            Some(
                self.store
                    .save_desktop_settings(&settings, EventBus::now_ms())?,
            )
        } else {
            None
        };
        let active_canvas_id = updated_settings
            .as_ref()
            .map(|s| s.active_canvas_id.clone())
            .unwrap_or(settings.active_canvas_id);

        self.bus.publish_hub(
            HubEvent::CanvasUpdated(HubCanvasUpdatedPayload {
                canvas_id: Some(id.to_string()),
                deleted: Some(true),
                ..Default::default()
            }),
            origin.as_str(),
        );

        Ok(CanvasDeleteResult {
            outcome,
            updated_settings,
            active_canvas_id,
        })
    }

    pub fn list_layouts(&self) -> Result<Vec<CanvasLayoutItem>, AppError> {
        Ok(self.store.list_layouts()?)
    }

    pub fn list_layouts_for_canvas(
        &self,
        canvas_id: &str,
    ) -> Result<Vec<CanvasLayoutItem>, AppError> {
        Ok(self.store.list_layouts_for_canvas(canvas_id)?)
    }

    fn sync_sources_for_widgets(&self, widget_ids: impl IntoIterator<Item = String>) {
        let mut seen = HashSet::new();
        for widget_id in widget_ids {
            if !seen.insert(widget_id.clone()) {
                continue;
            }
            match self.store.get_widget(&widget_id) {
                Ok(Some(pkg)) => {
                    if let Err(err) = self.bus.sync_widget_sources(&pkg) {
                        tracing::warn!(
                            widget_id = %widget_id,
                            error = %err,
                            "failed to sync widget sources after layout change"
                        );
                    }
                }
                Ok(None) => self.bus.stop_widget_sources(&widget_id),
                Err(err) => {
                    tracing::warn!(
                        widget_id = %widget_id,
                        error = %err,
                        "failed to load widget for source scheduling sync"
                    );
                }
            }
        }
    }

    pub(crate) fn save_layout_no_sync(&self, item: CanvasLayoutItem) -> Result<(), AppError> {
        self.save_layout_inner(item, false)
    }

    fn save_layout_inner(
        &self,
        mut item: CanvasLayoutItem,
        sync_sources: bool,
    ) -> Result<(), AppError> {
        if item.w == 0 || item.h == 0 {
            return Err(AppError::InvalidInput(
                "layout width and height must be > 0".into(),
            ));
        }
        if item.canvas_id.trim().is_empty() {
            item.canvas_id = DEFAULT_CANVAS_ID.to_string();
        }
        let was_any_visible = if sync_sources {
            self.store
                .list_layouts_for_widget(&item.widget_id)?
                .into_iter()
                .any(|l| l.visible)
        } else {
            false
        };
        self.store.upsert_layout(&item)?;
        if sync_sources {
            let now_any_visible = item.visible
                || self
                    .store
                    .list_layouts_for_widget(&item.widget_id)?
                    .into_iter()
                    .any(|l| l.visible);
            if was_any_visible != now_any_visible {
                self.sync_sources_for_widgets([item.widget_id]);
            }
        }
        Ok(())
    }

    pub fn save_layout(&self, item: CanvasLayoutItem) -> Result<(), AppError> {
        self.save_layout_inner(item, true)
    }

    pub fn save_layouts(
        &self,
        mut input: SaveLayoutsInput,
    ) -> Result<SaveLayoutsOutcome, AppError> {
        for item in &mut input.items {
            if item.w == 0 || item.h == 0 {
                return Err(AppError::InvalidInput(
                    "layout width and height must be > 0".into(),
                ));
            }
            if item.canvas_id.trim().is_empty() {
                item.canvas_id = DEFAULT_CANVAS_ID.to_string();
            }
        }

        let mut prev_any_visible: HashMap<String, bool> = HashMap::new();
        for item in &input.items {
            if !prev_any_visible.contains_key(&item.widget_id) {
                let visible = self
                    .store
                    .list_layouts_for_widget(&item.widget_id)?
                    .into_iter()
                    .any(|l| l.visible);
                prev_any_visible.insert(item.widget_id.clone(), visible);
            }
        }

        let mut widget_cache: HashMap<String, Option<WidgetPackage>> = HashMap::new();
        let mut rendered_boxes = Vec::with_capacity(input.items.len());
        for item in &input.items {
            self.store.upsert_layout(item)?;
            if !widget_cache.contains_key(&item.widget_id) {
                let pkg = self.store.get_widget(&item.widget_id)?;
                widget_cache.insert(item.widget_id.clone(), pkg);
            }
            let pkg_ref = widget_cache.get(&item.widget_id).and_then(Option::as_ref);
            rendered_boxes.push(compute_rendered_layout_entry(item, pkg_ref));
        }

        let mut changed_widget_ids = Vec::new();
        for (widget_id, was_visible) in prev_any_visible {
            let now_visible = self
                .store
                .list_layouts_for_widget(&widget_id)?
                .into_iter()
                .any(|l| l.visible);
            if was_visible != now_visible {
                changed_widget_ids.push(widget_id);
            }
        }
        if !changed_widget_ids.is_empty() {
            self.sync_sources_for_widgets(changed_widget_ids);
        }

        let count = input.items.len();
        self.bus.publish_hub(
            HubEvent::LayoutUpdated(HubLayoutUpdatedPayload {
                items: Some(input.items),
                ..Default::default()
            }),
            input.origin.as_str(),
        );
        Ok(SaveLayoutsOutcome {
            count,
            rendered_boxes,
        })
    }

    pub fn remove_widget(
        &self,
        canvas_id: &str,
        widget_id: &str,
        origin: Origin,
    ) -> Result<bool, AppError> {
        let removed = self.store.remove_layout_from_canvas(canvas_id, widget_id)?;
        if removed {
            self.sync_sources_for_widgets([widget_id.to_string()]);
            self.bus.publish_hub(
                HubEvent::LayoutUpdated(HubLayoutUpdatedPayload {
                    canvas_id: Some(canvas_id.to_string()),
                    widget_id: Some(widget_id.to_string()),
                    removed: Some(true),
                    ..Default::default()
                }),
                origin.as_str(),
            );
        }
        Ok(removed)
    }

    pub fn auto_layout(&self, input: AutoLayoutInput) -> Result<AutoLayoutResult, AppError> {
        let cid = normalize_canvas_id(input.canvas_id.as_deref()).to_string();
        let all_widgets = self.store.list_widgets()?;
        let existing_layouts = self.store.list_layouts_for_canvas(&cid)?;
        let mut acp_sessions = self.store.list_acp_sessions(Some(&cid))?;
        acp_sessions.retain(|s| {
            s.session_id != ACP_DRAWER_SESSION_ID && !is_acp_observer_session_id(&s.session_id)
        });

        let target_widgets: Vec<WidgetPackage> = if cid == DEFAULT_CANVAS_ID {
            all_widgets.clone()
        } else {
            all_widgets
                .iter()
                .filter(|w| {
                    existing_layouts
                        .iter()
                        .any(|l| l.widget_id == w.manifest.id && l.visible)
                })
                .cloned()
                .collect()
        };

        let (mut outcome, planned_task_zones) = if input.strategy == AutoLayoutStrategy::Cluster {
            let cluster = compute_cluster_layout_for_canvas(
                &target_widgets,
                &existing_layouts,
                &acp_sessions,
                input.columns,
                input.gap,
                input.sync_zones,
            );
            (
                AutoLayoutOutcome {
                    widgets: cluster.widgets,
                    acp_sessions: cluster.acp_sessions,
                },
                cluster.task_zones,
            )
        } else {
            (
                compute_auto_layout_for_canvas(
                    &target_widgets,
                    &existing_layouts,
                    &acp_sessions,
                    input.strategy,
                    input.columns,
                    input.gap,
                ),
                Vec::new(),
            )
        };

        let widget_map: HashMap<&str, &WidgetPackage> = all_widgets
            .iter()
            .map(|pkg| (pkg.manifest.id.as_str(), pkg))
            .collect();
        let mut rendered_boxes =
            Vec::with_capacity(outcome.widgets.len() + outcome.acp_sessions.len());

        for item in &mut outcome.widgets {
            item.canvas_id = cid.clone();
            self.store.upsert_layout(item)?;
            let pkg = widget_map.get(item.widget_id.as_str()).copied();
            rendered_boxes.push(compute_rendered_layout_entry(item, pkg));
        }

        let acp_chrome = compute_acp_card_chrome();
        let now_ms = EventBus::now_ms();
        for item in &mut outcome.acp_sessions {
            item.canvas_id = cid.clone();
            self.store.update_acp_session_layout(item, now_ms)?;
            rendered_boxes.push(RenderedLayoutEntry {
                canvas_id: cid.clone(),
                widget_id: item.widget_id.clone(),
                visible: item.visible,
                z_index: item.z_index,
                pinned: item.pinned,
                rendered_box: compute_acp_card_rendered_box_from_size(
                    item.x, item.y, item.w, item.h,
                ),
                chrome: acp_chrome,
            });
        }

        let zones = if input.strategy == AutoLayoutStrategy::Cluster && input.sync_zones {
            let existing_zones = self.store.list_canvas_zones(&cid)?;
            let existing_by_id: HashMap<String, CanvasZone> = existing_zones
                .iter()
                .cloned()
                .map(|z| (z.id.clone(), z))
                .collect();
            let mut next_z = existing_zones.iter().map(|z| z.z_index).max().unwrap_or(0);
            let mut planned_ids: HashSet<String> = HashSet::new();

            for plan in planned_task_zones {
                planned_ids.insert(plan.id.clone());
                let (collapsed, z_index) = match existing_by_id.get(&plan.id) {
                    Some(prev) => (prev.collapsed, prev.z_index),
                    None => {
                        next_z += 1;
                        (false, next_z)
                    }
                };
                let zone = CanvasZone {
                    id: plan.id,
                    canvas_id: cid.clone(),
                    title: plan.title,
                    color: plan.color,
                    x: plan.x,
                    y: plan.y,
                    w: plan.w,
                    h: plan.h,
                    z_index,
                    collapsed,
                    updated_at: now_ms,
                };
                let saved = self.store.upsert_canvas_zone(&zone, now_ms)?;
                self.bus.publish_hub(
                    HubEvent::ZonesUpdated(HubZonesUpdatedPayload {
                        canvas_id: cid.clone(),
                        zone: Some(saved),
                        deleted_id: None,
                    }),
                    input.origin.as_str(),
                );
            }

            // Clean up stale auto-managed `zone-task-*` frames on this canvas whose session is
            // no longer an active multi-card task cluster; never touch manual user zones.
            for existing in &existing_zones {
                if is_task_zone_id(&existing.id)
                    && !planned_ids.contains(&existing.id)
                    && self.store.delete_canvas_zone(&existing.id)?
                {
                    self.bus.publish_hub(
                        HubEvent::ZonesUpdated(HubZonesUpdatedPayload {
                            canvas_id: cid.clone(),
                            zone: None,
                            deleted_id: Some(existing.id.clone()),
                        }),
                        input.origin.as_str(),
                    );
                }
            }

            self.store.list_canvas_zones(&cid)?
        } else {
            Vec::new()
        };

        self.bus.publish_hub(
            HubEvent::LayoutUpdated(HubLayoutUpdatedPayload {
                canvas_id: Some(cid.clone()),
                strategy: Some(input.strategy.as_str().to_string()),
                items: Some(outcome.widgets.clone()),
                acp_items: Some(outcome.acp_sessions.clone()),
                ..Default::default()
            }),
            input.origin.as_str(),
        );
        if !outcome.acp_sessions.is_empty() {
            self.bus.publish_hub(
                HubEvent::AcpUpdated(HubAcpUpdatedPayload {
                    canvas_id: Some(cid.clone()),
                    action: Some("auto_layout".to_string()),
                    items: Some(outcome.acp_sessions.clone()),
                    ..Default::default()
                }),
                input.origin.as_str(),
            );
        }

        Ok(AutoLayoutResult {
            canvas_id: cid,
            strategy: input.strategy,
            widgets: outcome.widgets,
            acp_sessions: outcome.acp_sessions,
            zones,
            rendered_boxes,
        })
    }

    /// Gather all visible, unpinned artifact cards produced by `session_id` on the session's canvas
    /// and align them neatly to the right of the session card without disturbing other cards.
    pub fn gather_session_artifacts(
        &self,
        canvas_id: Option<&str>,
        session_id: &str,
        origin: Origin,
    ) -> Result<GatherSessionArtifactsResult, AppError> {
        let clean_sid = session_id.trim();
        if clean_sid.is_empty() {
            return Err(AppError::InvalidInput("missing 'sessionId'".into()));
        }
        let target_session = self
            .store
            .get_acp_session_with_timeline_limit(clean_sid, 0)?
            .ok_or_else(|| AppError::InvalidInput(format!("unknown sessionId '{clean_sid}'")))?;
        if target_session.archived || target_session.archived_at.is_some() {
            return Err(AppError::InvalidInput(format!(
                "cannot gather artifacts for archived session '{clean_sid}'"
            )));
        }

        let cid = canvas_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(target_session.canvas_id.as_str())
            .to_string();

        let all_widgets = self.store.list_widgets()?;
        let existing_layouts = self.store.list_layouts_for_canvas(&cid)?;
        let mut acp_sessions = self.store.list_acp_sessions(Some(&cid))?;
        acp_sessions.retain(|s| {
            s.session_id != ACP_DRAWER_SESSION_ID && !is_acp_observer_session_id(&s.session_id)
        });

        let target_widgets: Vec<WidgetPackage> = all_widgets
            .iter()
            .filter(|w| {
                existing_layouts
                    .iter()
                    .any(|l| l.widget_id == w.manifest.id && l.visible)
            })
            .cloned()
            .collect();

        let mut moved = compute_gather_session_artifacts_layout(
            &target_session,
            &target_widgets,
            &existing_layouts,
            &acp_sessions,
            None,
        );

        let widget_map: HashMap<&str, &WidgetPackage> = all_widgets
            .iter()
            .map(|pkg| (pkg.manifest.id.as_str(), pkg))
            .collect();
        for item in &mut moved {
            item.canvas_id = cid.clone();
            self.store.upsert_layout(item)?;
        }

        let mut updated_zones = Vec::new();
        if !moved.is_empty() {
            self.bus.publish_hub(
                HubEvent::LayoutUpdated(HubLayoutUpdatedPayload {
                    canvas_id: Some(cid.clone()),
                    items: Some(moved.clone()),
                    ..Default::default()
                }),
                origin.as_str(),
            );

            // If an auto-managed task zone already exists for this session, refit its bounds.
            let zone_id = task_zone_id_for_session(clean_sid);
            if let Some(existing_zone) = self.store.get_canvas_zone(&zone_id)? {
                if existing_zone.canvas_id == cid {
                    let mut boxes = vec![compute_acp_card_rendered_box(&target_session)];
                    for item in &moved {
                        let pkg = widget_map.get(item.widget_id.as_str()).copied();
                        boxes.push(compute_artifact_card_rendered_box(item, pkg));
                    }
                    if let Some((zx, zy, zw, zh)) = compute_zone_bounds_from_boxes(&boxes) {
                        let now_ms = EventBus::now_ms();
                        let updated = CanvasZone {
                            x: zx,
                            y: zy,
                            w: zw,
                            h: zh,
                            updated_at: now_ms,
                            ..existing_zone
                        };
                        let saved = self.store.upsert_canvas_zone(&updated, now_ms)?;
                        self.bus.publish_hub(
                            HubEvent::ZonesUpdated(HubZonesUpdatedPayload {
                                canvas_id: cid.clone(),
                                zone: Some(saved),
                                deleted_id: None,
                            }),
                            origin.as_str(),
                        );
                        updated_zones = self.store.list_canvas_zones(&cid)?;
                    }
                }
            }
        }

        Ok(GatherSessionArtifactsResult {
            canvas_id: cid,
            session_id: clean_sid.to_string(),
            widgets: moved,
            zones: updated_zones,
        })
    }

    /// Single authoritative placement entry point for widgets, deliverable artifacts, and ACP
    /// session cards. Computes a non-overlapping, grid-snapped position on `canvas_id`
    /// (anchoring near `parent_anchor` when present) without persisting to SQLite.
    pub fn place_card(
        &self,
        canvas_id: &str,
        request: CardPlacementRequest,
    ) -> Result<CardPlacementResult, AppError> {
        let cid = normalize_canvas_id(Some(canvas_id));
        place_card_in_store(&self.store, cid, request)
    }

    /// Compute a non-overlapping restoration layout for an archived deliverable artifact back to its
    /// original canvas (or fallback/default canvas if the original was deleted).
    pub fn restore_layout(
        &self,
        pkg: &WidgetPackage,
        fallback_canvas_id: Option<&str>,
    ) -> Result<CanvasLayoutItem, AppError> {
        compute_restore_artifact_layout(&self.store, pkg, fallback_canvas_id)
    }

    /// Place a widget at the next available non-overlapping slot on `canvas_id` if it has no
    /// layout there yet.
    pub fn place_widget(
        &self,
        canvas_id: &str,
        pkg: &WidgetPackage,
    ) -> Result<Option<CanvasLayoutItem>, AppError> {
        let cid = normalize_canvas_id(Some(canvas_id));
        let existing_layouts = self.store.list_layouts_for_canvas(cid)?;
        if existing_layouts
            .iter()
            .any(|l| l.widget_id == pkg.manifest.id)
        {
            return Ok(None);
        }
        let chrome = compute_card_chrome(Some(pkg));
        let is_artifact = pkg.manifest.artifact.is_some();
        let extra_chrome = chrome.action_bar_height
            + if is_artifact {
                ARTIFACT_SOURCE_BAR_CHROME_HEIGHT
            } else {
                0.0
            };
        let placement = self.place_card(
            cid,
            CardPlacementRequest {
                kind: if is_artifact {
                    CardPlacementKind::Artifact
                } else {
                    CardPlacementKind::Widget
                },
                size: (pkg.manifest.default_size.w, pkg.manifest.default_size.h),
                parent_anchor: None,
                pinned: pkg.manifest.default_pinned,
                extra_chrome_height: Some(extra_chrome),
                exclude_widget_id: None,
                ..Default::default()
            },
        )?;
        let item = CanvasLayoutItem {
            canvas_id: placement.canvas_id,
            widget_id: pkg.manifest.id.clone(),
            x: placement.x,
            y: placement.y,
            w: placement.w,
            h: placement.h,
            visible: true,
            z_index: placement.z_index,
            pinned: placement.pinned,
        };
        self.store.upsert_layout(&item)?;
        Ok(Some(item))
    }

    pub fn list_zones(&self, canvas_id: Option<&str>) -> Result<Vec<CanvasZone>, AppError> {
        let cid = normalize_canvas_id(canvas_id);
        Ok(self.store.list_canvas_zones(cid)?)
    }

    pub fn upsert_zone(&self, zone: &CanvasZone, origin: Origin) -> Result<CanvasZone, AppError> {
        let saved = self.store.upsert_canvas_zone(zone, EventBus::now_ms())?;
        self.bus.publish_hub(
            HubEvent::ZonesUpdated(HubZonesUpdatedPayload {
                canvas_id: saved.canvas_id.clone(),
                zone: Some(saved.clone()),
                deleted_id: None,
            }),
            origin.as_str(),
        );
        Ok(saved)
    }

    pub fn delete_zone(&self, id: &str, origin: Origin) -> Result<bool, AppError> {
        let existing = self.store.get_canvas_zone(id)?;
        let deleted = self.store.delete_canvas_zone(id)?;
        if deleted {
            self.bus.publish_hub(
                HubEvent::ZonesUpdated(HubZonesUpdatedPayload {
                    canvas_id: existing
                        .map(|z| z.canvas_id)
                        .unwrap_or_else(|| DEFAULT_CANVAS_ID.to_string()),
                    zone: None,
                    deleted_id: Some(id.to_string()),
                }),
                origin.as_str(),
            );
        }
        Ok(deleted)
    }

    pub fn list_viewports(&self) -> Result<HashMap<String, CanvasViewport>, AppError> {
        Ok(self.store.load_canvas_viewports()?)
    }

    pub fn save_viewport(
        &self,
        canvas_id: &str,
        viewport: CanvasViewport,
    ) -> Result<CanvasViewport, AppError> {
        Ok(self
            .store
            .save_canvas_viewport(canvas_id, viewport, EventBus::now_ms())?)
    }
}
