use crate::state::AppContext;
use crate::updater;
use hub_contracts::desktop::{AppUpdateState, DesktopSettings};
use tauri::{AppHandle, State};

#[tauri::command]
pub fn get_app_update_state(ctx: State<'_, AppContext>) -> AppUpdateState {
    ctx.updater.snapshot()
}

#[tauri::command]
pub async fn check_app_update(app: AppHandle) -> Result<AppUpdateState, String> {
    updater::check_for_updates(&app, false).await
}

#[tauri::command]
pub async fn download_and_install_app_update(app: AppHandle) -> Result<AppUpdateState, String> {
    updater::download_and_install_update(&app).await
}

#[tauri::command]
pub async fn restart_to_apply_update(app: AppHandle) -> Result<(), String> {
    updater::restart_to_apply_update(&app).await
}

#[tauri::command]
pub fn skip_app_update_version(
    app: AppHandle,
    version: Option<String>,
) -> Result<DesktopSettings, String> {
    updater::skip_update_version(&app, version)
}
