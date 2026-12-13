use crate::desktop;
use crate::os_notifications::default_test_notification_copy;
use crate::platform;
use crate::state::AppContext;
use tauri::{AppHandle, Emitter, State};
use widget_pkg::{
    detect_system_locale, AcpRoutingHistoryEntry, NotificationHistoryEntry, NotificationRule,
    NotificationSettings, NotificationTriggerEvent, OsNotificationPermissionInfo,
    OsNotificationTestResult, TopicSummary, MAX_ACP_ROUTING_HISTORY, MAX_NOTIFICATION_HISTORY,
};

#[tauri::command]
pub fn list_bus_topics(ctx: State<'_, AppContext>) -> Vec<TopicSummary> {
    ctx.bus.list_topics()
}

#[tauri::command]
pub fn list_notification_rules(
    ctx: State<'_, AppContext>,
) -> Result<Vec<NotificationRule>, String> {
    ctx.bus
        .notifications()
        .list_rules()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_notification_rule(
    ctx: State<'_, AppContext>,
    rule: NotificationRule,
) -> Result<NotificationRule, String> {
    ctx.bus
        .notifications()
        .save_rule(&rule)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_notification_rule_enabled(
    ctx: State<'_, AppContext>,
    id: String,
    enabled: bool,
) -> Result<bool, String> {
    ctx.bus
        .notifications()
        .set_rule_enabled(&id, enabled)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_notification_rule(ctx: State<'_, AppContext>, id: String) -> Result<bool, String> {
    ctx.bus
        .notifications()
        .delete_rule(&id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn test_fire_notification_rule(
    ctx: State<'_, AppContext>,
    id: Option<String>,
    rule: Option<NotificationRule>,
) -> Result<NotificationTriggerEvent, String> {
    let target = if let Some(rule_val) = rule {
        rule_val
    } else if let Some(rule_id) = id.as_deref() {
        ctx.bus
            .notifications()
            .get_rule(rule_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("notification rule '{rule_id}' not found"))?
    } else {
        return Err("id or rule is required".into());
    };
    let sample = ctx.bus.latest_matching_topic_sample(&target.topic);
    ctx.bus
        .notifications()
        .test_fire_rule(&target, sample)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_notification_settings(
    ctx: State<'_, AppContext>,
) -> Result<NotificationSettings, String> {
    ctx.bus
        .notifications()
        .get_settings()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn update_notification_settings(
    app: AppHandle,
    ctx: State<'_, AppContext>,
    settings: NotificationSettings,
) -> Result<NotificationSettings, String> {
    let saved = ctx
        .bus
        .notifications()
        .update_settings(&settings)
        .map_err(|e| e.to_string())?;
    let _ = app.emit("notification-settings-changed", &saved);
    Ok(saved)
}

#[tauri::command]
pub fn list_notification_history(
    ctx: State<'_, AppContext>,
    limit: Option<usize>,
) -> Result<Vec<NotificationHistoryEntry>, String> {
    ctx.bus
        .notifications()
        .list_history(limit.unwrap_or(MAX_NOTIFICATION_HISTORY))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn mark_notification_history_read(
    ctx: State<'_, AppContext>,
    id: Option<String>,
) -> Result<usize, String> {
    ctx.bus
        .notifications()
        .mark_history_read(id.as_deref())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn clear_notification_history(ctx: State<'_, AppContext>) -> Result<usize, String> {
    ctx.bus
        .notifications()
        .clear_history()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_acp_routing_history(
    ctx: State<'_, AppContext>,
    limit: Option<usize>,
) -> Result<Vec<AcpRoutingHistoryEntry>, String> {
    ctx.bus
        .notifications()
        .list_acp_routing_history(limit.unwrap_or(MAX_ACP_ROUTING_HISTORY))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn clear_acp_routing_history(ctx: State<'_, AppContext>) -> Result<usize, String> {
    ctx.bus
        .notifications()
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
    let locale = desktop::load_or_default_settings(&ctx)
        .locale
        .resolve_with(detect_system_locale);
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
