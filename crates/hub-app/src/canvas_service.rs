use crate::canvas_layout::{
    compute_auto_layout_for_canvas, AutoLayoutStrategy, ACP_DRAWER_SESSION_ID,
};
use crate::error::AppError;
use crate::origin::Origin;
use crate::paths::AppPaths;
use crate::widget_service::remove_widget_from_disk;
use async_trait::async_trait;
use core_bus::{CanvasDeleteOutcome, EventBus};
use serde_json::json;
use std::collections::HashMap;
use std::sync::Arc;
use uuid::Uuid;
use widget_pkg::{
    compute_acp_card_chrome, compute_rendered_layout_entry, is_acp_observer_session_id, CanvasInfo,
    CanvasLayoutItem, CanvasViewport, CanvasZone, DesktopSettings, EdgeDirection, RenderedBox,
    RenderedLayoutEntry, WidgetPackage, DEFAULT_CANVAS_ID,
};

/// Cross-domain hook notified after a canvas is deleted in SQLite so upper-layer runtimes
/// (such as `AcpSessionPool`) can terminate live sessions and remove managed attachments
/// without introducing a reverse dependency from `hub-app` to `core-protocol`.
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
    pub origin: Origin,
}

/// Outcome returned by [`CanvasService::auto_layout`].
#[derive(Debug, Clone)]
pub struct AutoLayoutResult {
    pub canvas_id: String,
    pub strategy: AutoLayoutStrategy,
    pub widgets: Vec<CanvasLayoutItem>,
    pub acp_sessions: Vec<CanvasLayoutItem>,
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
    bus: EventBus,
    paths: AppPaths,
    deletion_hook: Option<Arc<dyn CanvasDeletionHook>>,
}

impl CanvasService {
    pub fn new(bus: EventBus, paths: AppPaths) -> Self {
        Self {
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
        Ok(self.bus.store().list_canvases()?)
    }

    pub fn get(&self, id: &str) -> Result<Option<CanvasInfo>, AppError> {
        Ok(self.bus.store().get_canvas(id)?)
    }

    pub fn create(&self, input: CreateCanvasInput) -> Result<CanvasInfo, AppError> {
        let canvas_id = input
            .id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| format!("canvas-{}", &Uuid::new_v4().simple().to_string()[..8]));
        let created = self.bus.store().create_canvas(&canvas_id, &input.name)?;
        self.bus.publish(
            "hub.canvas.updated",
            json!({ "canvas": created }),
            input.origin.as_str(),
        );
        Ok(created)
    }

    pub fn rename(&self, input: RenameCanvasInput) -> Result<bool, AppError> {
        let updated = self.bus.store().rename_canvas(&input.id, &input.name)?;
        if updated {
            self.bus.publish(
                "hub.canvas.updated",
                json!({ "canvasId": input.id, "name": input.name }),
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
        let outcome = self.bus.delete_canvas(id)?;
        if !outcome.deleted {
            let active_canvas_id = self
                .bus
                .store()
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
            self.bus.publish(
                "hub.widget.deleted",
                json!({ "widgetId": widget_id }),
                origin.as_str(),
            );
        }

        let mut settings = self.bus.store().load_desktop_settings().unwrap_or_default();
        let mut settings_dirty = false;
        if settings.active_canvas_id == id
            || self
                .bus
                .store()
                .get_canvas(&settings.active_canvas_id)?
                .is_none()
        {
            settings.active_canvas_id = DEFAULT_CANVAS_ID.to_string();
            settings_dirty = true;
        }
        for dir in EdgeDirection::ALL {
            let slot = settings.edge_summon.slot_mut(dir);
            if slot.canvas_id == id || self.bus.store().get_canvas(&slot.canvas_id)?.is_none() {
                slot.canvas_id = DEFAULT_CANVAS_ID.to_string();
                settings_dirty = true;
            }
        }
        let updated_settings = if settings_dirty {
            Some(
                self.bus
                    .store()
                    .save_desktop_settings(&settings, EventBus::now_ms())?,
            )
        } else {
            None
        };
        let active_canvas_id = updated_settings
            .as_ref()
            .map(|s| s.active_canvas_id.clone())
            .unwrap_or(settings.active_canvas_id);

        self.bus.publish(
            "hub.canvas.updated",
            json!({ "canvasId": id, "deleted": true }),
            origin.as_str(),
        );

        Ok(CanvasDeleteResult {
            outcome,
            updated_settings,
            active_canvas_id,
        })
    }

    pub fn list_layouts(&self) -> Result<Vec<CanvasLayoutItem>, AppError> {
        Ok(self.bus.store().list_layouts()?)
    }

    pub fn list_layouts_for_canvas(
        &self,
        canvas_id: &str,
    ) -> Result<Vec<CanvasLayoutItem>, AppError> {
        Ok(self.bus.store().list_layouts_for_canvas(canvas_id)?)
    }

    pub fn save_layout(&self, mut item: CanvasLayoutItem) -> Result<(), AppError> {
        if item.w == 0 || item.h == 0 {
            return Err(AppError::InvalidInput(
                "layout width and height must be > 0".into(),
            ));
        }
        if item.canvas_id.trim().is_empty() {
            item.canvas_id = DEFAULT_CANVAS_ID.to_string();
        }
        self.bus.store().upsert_layout(&item)?;
        Ok(())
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

        let mut widget_cache: HashMap<String, Option<WidgetPackage>> = HashMap::new();
        let mut rendered_boxes = Vec::with_capacity(input.items.len());
        for item in &input.items {
            self.bus.store().upsert_layout(item)?;
            if !widget_cache.contains_key(&item.widget_id) {
                let pkg = self.bus.store().get_widget(&item.widget_id)?;
                widget_cache.insert(item.widget_id.clone(), pkg);
            }
            let pkg_ref = widget_cache.get(&item.widget_id).and_then(Option::as_ref);
            rendered_boxes.push(compute_rendered_layout_entry(item, pkg_ref));
        }

        let count = input.items.len();
        self.bus.publish(
            "hub.layout.updated",
            json!({ "items": input.items }),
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
        let removed = self
            .bus
            .store()
            .remove_layout_from_canvas(canvas_id, widget_id)?;
        if removed {
            self.bus.publish(
                "hub.layout.updated",
                json!({ "canvasId": canvas_id, "widgetId": widget_id, "removed": true }),
                origin.as_str(),
            );
        }
        Ok(removed)
    }

    pub fn auto_layout(&self, input: AutoLayoutInput) -> Result<AutoLayoutResult, AppError> {
        let cid = normalize_canvas_id(input.canvas_id.as_deref()).to_string();
        let all_widgets = self.bus.store().list_widgets()?;
        let existing_layouts = self.bus.store().list_layouts_for_canvas(&cid)?;
        let mut acp_sessions = self.bus.store().list_acp_sessions(Some(&cid))?;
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

        let mut outcome = compute_auto_layout_for_canvas(
            &target_widgets,
            &existing_layouts,
            &acp_sessions,
            input.strategy,
            input.columns,
            input.gap,
        );

        let widget_map: HashMap<&str, &WidgetPackage> = all_widgets
            .iter()
            .map(|pkg| (pkg.manifest.id.as_str(), pkg))
            .collect();
        let mut rendered_boxes =
            Vec::with_capacity(outcome.widgets.len() + outcome.acp_sessions.len());

        for item in &mut outcome.widgets {
            item.canvas_id = cid.clone();
            self.bus.store().upsert_layout(item)?;
            let pkg = widget_map.get(item.widget_id.as_str()).copied();
            rendered_boxes.push(compute_rendered_layout_entry(item, pkg));
        }

        let acp_chrome = compute_acp_card_chrome();
        let now_ms = EventBus::now_ms();
        for item in &mut outcome.acp_sessions {
            item.canvas_id = cid.clone();
            self.bus.store().update_acp_session_layout(item, now_ms)?;
            rendered_boxes.push(RenderedLayoutEntry {
                canvas_id: cid.clone(),
                widget_id: item.widget_id.clone(),
                visible: item.visible,
                z_index: item.z_index,
                pinned: item.pinned,
                rendered_box: RenderedBox {
                    x: item.x,
                    y: item.y,
                    width: f64::from(item.w) + acp_chrome.border_px,
                    height: f64::from(item.h.max(140)) + acp_chrome.total_height(),
                },
                chrome: acp_chrome,
            });
        }

        self.bus.publish(
            "hub.layout.updated",
            json!({
                "canvasId": cid,
                "strategy": input.strategy.as_str(),
                "items": outcome.widgets,
                "acpItems": outcome.acp_sessions,
            }),
            input.origin.as_str(),
        );
        if !outcome.acp_sessions.is_empty() {
            self.bus.publish(
                "hub.acp.updated",
                json!({
                    "canvasId": cid,
                    "action": "auto_layout",
                    "items": outcome.acp_sessions,
                }),
                input.origin.as_str(),
            );
        }

        Ok(AutoLayoutResult {
            canvas_id: cid,
            strategy: input.strategy,
            widgets: outcome.widgets,
            acp_sessions: outcome.acp_sessions,
            rendered_boxes,
        })
    }

    /// Place a widget at the next available grid slot on `canvas_id` if it has no layout there yet.
    pub fn place_widget(
        &self,
        canvas_id: &str,
        pkg: &WidgetPackage,
    ) -> Result<Option<CanvasLayoutItem>, AppError> {
        let cid = normalize_canvas_id(Some(canvas_id));
        let existing_layouts = self.bus.store().list_layouts_for_canvas(cid)?;
        if existing_layouts
            .iter()
            .any(|l| l.widget_id == pkg.manifest.id)
        {
            return Ok(None);
        }
        let idx = existing_layouts.len();
        let next_z = existing_layouts
            .iter()
            .map(|l| l.z_index)
            .max()
            .unwrap_or(0)
            + 1;
        let item = CanvasLayoutItem {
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
        };
        self.bus.store().upsert_layout(&item)?;
        Ok(Some(item))
    }

    pub fn list_zones(&self, canvas_id: Option<&str>) -> Result<Vec<CanvasZone>, AppError> {
        let cid = normalize_canvas_id(canvas_id);
        Ok(self.bus.store().list_canvas_zones(cid)?)
    }

    pub fn upsert_zone(&self, zone: &CanvasZone, origin: Origin) -> Result<CanvasZone, AppError> {
        let saved = self
            .bus
            .store()
            .upsert_canvas_zone(zone, EventBus::now_ms())?;
        self.bus.publish(
            "hub.zones.updated",
            json!({ "canvasId": saved.canvas_id, "zone": saved }),
            origin.as_str(),
        );
        Ok(saved)
    }

    pub fn delete_zone(&self, id: &str, origin: Origin) -> Result<bool, AppError> {
        let existing = self.bus.store().get_canvas_zone(id)?;
        let deleted = self.bus.store().delete_canvas_zone(id)?;
        if deleted {
            self.bus.publish(
                "hub.zones.updated",
                json!({
                    "canvasId": existing
                        .map(|z| z.canvas_id)
                        .unwrap_or_else(|| DEFAULT_CANVAS_ID.to_string()),
                    "deletedId": id,
                }),
                origin.as_str(),
            );
        }
        Ok(deleted)
    }

    pub fn list_viewports(&self) -> Result<HashMap<String, CanvasViewport>, AppError> {
        Ok(self.bus.store().load_canvas_viewports()?)
    }

    pub fn save_viewport(
        &self,
        canvas_id: &str,
        viewport: CanvasViewport,
    ) -> Result<CanvasViewport, AppError> {
        Ok(self
            .bus
            .store()
            .save_canvas_viewport(canvas_id, viewport, EventBus::now_ms())?)
    }
}
