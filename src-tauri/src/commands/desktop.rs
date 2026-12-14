use crate::desktop;
use crate::state::AppContext;
use hub_app::{CreateCanvasInput, Origin, RenameCanvasInput};
use hub_contracts::canvas::{CanvasInfo, CanvasViewport};
use hub_contracts::desktop::{DesktopSettings, EdgeDirection};
use hub_contracts::ipc::{DesktopStateDto, EdgeDrawerResizeDto, RuntimeInfo};
use std::collections::HashMap;
use tauri::{AppHandle, Emitter, State};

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
) -> Result<EdgeDrawerResizeDto, String> {
    desktop::resize_active_edge_drawer(&app, edge, size_px, size_percent, persist.unwrap_or(false))
}

#[tauri::command]
pub fn list_canvases(ctx: State<'_, AppContext>) -> Result<Vec<CanvasInfo>, String> {
    ctx.services.canvas.list().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn create_canvas(
    app: AppHandle,
    ctx: State<'_, AppContext>,
    name: String,
    id: Option<String>,
) -> Result<CanvasInfo, String> {
    let created = ctx
        .services
        .canvas
        .create(CreateCanvasInput {
            id,
            name,
            origin: Origin::UiCanvasCreate,
        })
        .map_err(|e| e.to_string())?;
    desktop::refresh_tray_menu(&app);
    let _ = app.emit("canvas-list-changed", &created);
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
        .services
        .canvas
        .rename(RenameCanvasInput {
            id: id.clone(),
            name,
            origin: Origin::UiCanvasRename,
        })
        .map_err(|e| e.to_string())?;
    if updated {
        desktop::refresh_tray_menu(&app);
        let _ = app.emit("canvas-list-changed", &id);
    }
    Ok(updated)
}

#[tauri::command]
pub async fn delete_canvas(
    app: AppHandle,
    ctx: State<'_, AppContext>,
    id: String,
) -> Result<bool, String> {
    let result = ctx
        .services
        .canvas
        .delete(&id, Origin::UiCanvasDelete)
        .await
        .map_err(|e| e.to_string())?;
    if result.outcome.deleted {
        ctx.services
            .acp_pool
            .sync_drawer_canvas_id_sync(&result.active_canvas_id);
        if let Some(ref settings) = result.updated_settings {
            let _ = app.emit("desktop-settings-changed", settings);
        }
        desktop::refresh_tray_menu(&app);
        let _ = app.emit("canvas-list-changed", &id);
    }
    Ok(result.outcome.deleted)
}

#[tauri::command]
pub fn switch_canvas(app: AppHandle, canvas_id: String) -> Result<DesktopSettings, String> {
    desktop::switch_active_canvas(&app, &canvas_id)
}

#[tauri::command]
pub fn list_canvas_viewports(
    ctx: State<'_, AppContext>,
) -> Result<HashMap<String, CanvasViewport>, String> {
    ctx.services
        .canvas
        .list_viewports()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_canvas_viewport(
    ctx: State<'_, AppContext>,
    canvas_id: String,
    viewport: CanvasViewport,
) -> Result<CanvasViewport, String> {
    ctx.services
        .canvas
        .save_viewport(&canvas_id, viewport)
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
