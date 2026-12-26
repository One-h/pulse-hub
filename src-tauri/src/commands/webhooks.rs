use crate::state::AppContext;
use hub_app::Origin;
use hub_contracts::webhooks::{WebhookDeliveryEntry, WebhookTarget, WebhookTestSendResult};
use tauri::State;

#[tauri::command]
pub fn list_webhook_targets(ctx: State<'_, AppContext>) -> Result<Vec<WebhookTarget>, String> {
    ctx.services
        .settings
        .list_webhook_targets()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_webhook_target(
    ctx: State<'_, AppContext>,
    target: WebhookTarget,
) -> Result<WebhookTarget, String> {
    ctx.services
        .settings
        .save_webhook_target(&target, Origin::UiWebhookUpsert)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_webhook_target_enabled(
    ctx: State<'_, AppContext>,
    id: String,
    enabled: bool,
) -> Result<Option<WebhookTarget>, String> {
    ctx.services
        .settings
        .set_webhook_target_enabled(&id, enabled, Origin::UiWebhookToggle)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_webhook_target(ctx: State<'_, AppContext>, id: String) -> Result<bool, String> {
    ctx.services
        .settings
        .delete_webhook_target(&id, Origin::UiWebhookDelete)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn test_send_webhook_target(
    ctx: State<'_, AppContext>,
    id: Option<String>,
    target: Option<WebhookTarget>,
) -> Result<WebhookTestSendResult, String> {
    ctx.services
        .settings
        .test_send_webhook_target(id.as_deref(), target, Origin::UiWebhookTest)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_webhook_deliveries(
    ctx: State<'_, AppContext>,
    target_id: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<WebhookDeliveryEntry>, String> {
    ctx.services
        .settings
        .list_webhook_deliveries(target_id.as_deref(), limit)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn clear_webhook_deliveries(ctx: State<'_, AppContext>) -> Result<usize, String> {
    ctx.services
        .settings
        .clear_webhook_deliveries(Origin::UiWebhookClearHistory)
        .map_err(|e| e.to_string())
}
