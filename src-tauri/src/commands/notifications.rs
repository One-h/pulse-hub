use crate::desktop;
use crate::os_notifications::default_test_notification_copy;
use crate::platform;
use crate::state::AppContext;
use hub_contracts::notifications::{
    AcpRoutingHistoryEntry, NotificationHistoryEntry, NotificationRule, NotificationSettings,
    NotificationTriggerEvent, OsNotificationPermissionInfo, OsNotificationTestResult, TopicSummary,
};
use tauri::{AppHandle, Emitter, State};

#[tauri::command]
pub fn list_bus_topics(ctx: State<'_, AppContext>) -> Vec<TopicSummary> {
    ctx.services.settings.list_bus_topics()
}

#[tauri::command]
pub fn list_notification_rules(
    ctx: State<'_, AppContext>,
) -> Result<Vec<NotificationRule>, String> {
    ctx.services
        .settings
        .list_notification_rules()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_notification_rule(
    ctx: State<'_, AppContext>,
    rule: NotificationRule,
) -> Result<NotificationRule, String> {
    ctx.services
        .settings
        .save_notification_rule(&rule)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_notification_rule_enabled(
    ctx: State<'_, AppContext>,
    id: String,
    enabled: bool,
) -> Result<bool, String> {
    ctx.services
        .settings
        .set_notification_rule_enabled(&id, enabled)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_notification_rule(ctx: State<'_, AppContext>, id: String) -> Result<bool, String> {
    ctx.services
        .settings
        .delete_notification_rule(&id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn test_fire_notification_rule(
    ctx: State<'_, AppContext>,
    id: Option<String>,
    rule: Option<NotificationRule>,
) -> Result<NotificationTriggerEvent, String> {
    ctx.services
        .settings
        .test_fire_notification_rule(id.as_deref(), rule)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_notification_settings(
    ctx: State<'_, AppContext>,
) -> Result<NotificationSettings, String> {
    ctx.services
        .settings
        .get_notification_settings()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn update_notification_settings(
    app: AppHandle,
    ctx: State<'_, AppContext>,
    settings: NotificationSettings,
) -> Result<NotificationSettings, String> {
    let saved = ctx
        .services
        .settings
        .update_notification_settings(&settings)
        .map_err(|e| e.to_string())?;
    let _ = app.emit("notification-settings-changed", &saved);
    Ok(saved)
}

#[tauri::command]
pub fn list_notification_history(
    ctx: State<'_, AppContext>,
    limit: Option<usize>,
) -> Result<Vec<NotificationHistoryEntry>, String> {
    ctx.services
        .settings
        .list_notification_history(limit)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn mark_notification_history_read(
    ctx: State<'_, AppContext>,
    id: Option<String>,
) -> Result<usize, String> {
    ctx.services
        .settings
        .mark_notification_history_read(id.as_deref())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn clear_notification_history(ctx: State<'_, AppContext>) -> Result<usize, String> {
    ctx.services
        .settings
        .clear_notification_history()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_acp_routing_history(
    ctx: State<'_, AppContext>,
    limit: Option<usize>,
) -> Result<Vec<AcpRoutingHistoryEntry>, String> {
    ctx.services
        .settings
        .list_acp_routing_history(limit)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn clear_acp_routing_history(ctx: State<'_, AppContext>) -> Result<usize, String> {
    ctx.services
        .settings
        .clear_acp_routing_history()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_os_notification_permission(app: AppHandle) -> OsNotificationPermissionInfo {
    platform::check_os_notification_permission(&app).await
}

#[tauri::command]
pub async fn request_os_notification_permission(app: AppHandle) -> OsNotificationPermissionInfo {
    platform::request_os_notification_permission(&app).await
}

#[tauri::command]
pub async fn send_test_os_notification(
    app: AppHandle,
    ctx: State<'_, AppContext>,
    title: Option<String>,
    body: Option<String>,
) -> Result<OsNotificationTestResult, String> {
    let locale = ctx.services.settings.resolve_locale();
    let (default_title, default_body) = default_test_notification_copy(locale);
    let final_title = title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(default_title);
    let final_body = body
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(default_body);

    let permission = platform::check_os_notification_permission(&app).await;
    match desktop::send_native_os_notification(&app, final_title, final_body) {
        Ok(()) => Ok(OsNotificationTestResult {
            sent: true,
            permission_state: permission.state,
            error: None,
        }),
        Err(err) => Ok(OsNotificationTestResult {
            sent: false,
            permission_state: permission.state,
            error: Some(err),
        }),
    }
}
