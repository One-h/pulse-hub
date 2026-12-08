use crate::desktop;
use crate::state::{AppContext, DesktopStateDto, RuntimeInfo};
use core_bus::EventBus;
use serde_json::json;
use std::collections::HashMap;
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;
use widget_pkg::{CanvasInfo, CanvasViewport, DesktopSettings, EdgeDirection, DEFAULT_CANVAS_ID};

#[tauri::command]
pub fn get_runtime_info(ctx: State<'_, AppContext>) -> RuntimeInfo {
    ctx.runtime.clone()
}

#[tauri::command]
pub fn get_desktop_state(ctx: State<'_, AppContext>) -> DesktopStateDto {
    desktop::build_desktop_state(&ctx)
}

#[tauri::command]
pub fn update_desktop_settings(
    app: AppHandle,
    settings: DesktopSettings,
) -> Result<DesktopSettings, String> {
    desktop::persist_and_apply_settings(&app, settings)
}

#[tauri::command]
pub fn set_hotkey_recording_mode(app: AppHandle, active: bool) -> Result<bool, String> {
    desktop::set_hotkey_recording_mode(&app, active)
}

#[tauri::command]
pub fn toggle_window_visibility(app: AppHandle) {
    desktop::toggle_main_window(&app);
}

#[tauri::command]
pub fn summon_edge(app: AppHandle, edge: Option<EdgeDirection>) {
    desktop::summon_edge_with_options(&app, edge, false);
}

#[tauri::command]
pub fn resize_edge_drawer(
    app: AppHandle,
    edge: EdgeDirection,
    size_px: Option<f64>,
    size_percent: Option<u8>,
    persist: Option<bool>,
) -> Result<desktop::EdgeDrawerResizeDto, String> {
    desktop::resize_active_edge_drawer(&app, edge, size_px, size_percent, persist.unwrap_or(false))
}

#[tauri::command]
pub fn list_canvases(ctx: State<'_, AppContext>) -> Result<Vec<CanvasInfo>, String> {
    ctx.bus.store().list_canvases().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn create_canvas(
    app: AppHandle,
    ctx: State<'_, AppContext>,
    name: String,
    id: Option<String>,
) -> Result<CanvasInfo, String> {
    let canvas_id = id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| format!("canvas-{}", &Uuid::new_v4().simple().to_string()[..8]));
    let created = ctx
        .bus
        .store()
        .create_canvas(&canvas_id, &name)
        .map_err(|e| e.to_string())?;
    desktop::refresh_tray_menu(&app);
    let _ = app.emit("canvas-list-changed", &created);
    ctx.bus.publish(
        "hub.canvas.updated",
        json!({ "canvas": created }),
        "ui:canvas.create",
    );
    Ok(created)
}

#[tauri::command]
pub fn rename_canvas(
    app: AppHandle,
    ctx: State<'_, AppContext>,
    id: String,
    name: String,
) -> Result<bool, String> {
    let updated = ctx
        .bus
        .store()
        .rename_canvas(&id, &name)
        .map_err(|e| e.to_string())?;
    if updated {
        desktop::refresh_tray_menu(&app);
        let _ = app.emit("canvas-list-changed", &id);
        ctx.bus.publish(
            "hub.canvas.updated",
            json!({ "canvasId": id, "name": name }),
            "ui:canvas.rename",
        );
    }
    Ok(updated)
}

#[tauri::command]
pub async fn delete_canvas(
    app: AppHandle,
    ctx: State<'_, AppContext>,
    id: String,
) -> Result<bool, String> {
    let outcome = ctx
        .acp_pool
        .delete_canvas(&id)
        .await
        .map_err(|e| e.to_string())?;
    if outcome.deleted {
        for session_id in &outcome.deleted_session_ids {
            if session_id == core_protocol::ACP_DRAWER_SESSION_ID {
                continue;
            }
            core_protocol::remove_managed_session_attachments(&ctx.acp_attachments_dir, session_id);
        }
        for widget_id in &outcome.deleted_artifact_widget_ids {
            crate::state::remove_widget_from_disk(&ctx.widgets_dir, widget_id);
            ctx.bus.publish(
                "hub.widget.deleted",
                json!({ "widgetId": widget_id }),
                "ui:canvas.delete",
            );
        }
        let mut settings = desktop::load_or_default_settings(&ctx);
        let mut settings_dirty = false;
        if settings.active_canvas_id == id {
            settings.active_canvas_id = DEFAULT_CANVAS_ID.to_string();
            settings_dirty = true;
        }
        ctx.acp_pool
            .sync_drawer_canvas_id_sync(&settings.active_canvas_id);
        for dir in EdgeDirection::ALL {
            let slot = settings.edge_summon.slot_mut(dir);
            if slot.canvas_id == id {
                slot.canvas_id = DEFAULT_CANVAS_ID.to_string();
                settings_dirty = true;
            }
        }
        if settings_dirty {
            let _ = ctx
                .bus
                .store()
                .save_desktop_settings(&settings, EventBus::now_ms());
            let _ = app.emit("desktop-settings-changed", &settings);
        }
        desktop::refresh_tray_menu(&app);
        let _ = app.emit("canvas-list-changed", &id);
        ctx.bus.publish(
            "hub.canvas.updated",
            json!({ "canvasId": id, "deleted": true }),
            "ui:canvas.delete",
        );
    }
    Ok(outcome.deleted)
}

#[tauri::command]
pub fn switch_canvas(app: AppHandle, canvas_id: String) -> Result<DesktopSettings, String> {
    desktop::switch_active_canvas(&app, &canvas_id)
}

#[tauri::command]
pub fn list_canvas_viewports(
    ctx: State<'_, AppContext>,
) -> Result<HashMap<String, CanvasViewport>, String> {
    ctx.bus
        .store()
        .load_canvas_viewports()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_canvas_viewport(
    ctx: State<'_, AppContext>,
    canvas_id: String,
    viewport: CanvasViewport,
) -> Result<CanvasViewport, String> {
    ctx.bus
        .store()
        .save_canvas_viewport(&canvas_id, viewport, EventBus::now_ms())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_window_hidden(app: AppHandle, hidden: bool) {
    desktop::sync_window_hidden(&app, hidden, false);
}

#[tauri::command]
pub async fn open_external_url(url: String) -> Result<(), String> {
    let validated = crate::platform::validate_external_url(&url)?;
    tokio::task::spawn_blocking(move || crate::platform::open_external_url(&validated))
        .await
        .map_err(|e| format!("Failed to run external URL launcher task: {e}"))?
}
