use crate::state::AppContext;
use hub_app::PromoteWidgetResolverInput;
use tauri::State;
use widget_pkg::{
    PromoteWidgetResolverResult, SharedResolverSpec, SharedResolverSummary,
    SharedResolverTestResult,
};

#[tauri::command]
pub fn list_shared_resolvers(
    ctx: State<'_, AppContext>,
) -> Result<Vec<SharedResolverSummary>, String> {
    ctx.services
        .shared_resolver
        .list()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_shared_resolver(
    ctx: State<'_, AppContext>,
    spec: SharedResolverSpec,
) -> Result<SharedResolverSummary, String> {
    ctx.services
        .shared_resolver
        .save(spec)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_shared_resolver(ctx: State<'_, AppContext>, id: String) -> Result<bool, String> {
    ctx.services
        .shared_resolver
        .delete(&id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn reset_shared_resolver(
    ctx: State<'_, AppContext>,
    id: String,
) -> Result<SharedResolverSummary, String> {
    ctx.services
        .shared_resolver
        .reset(&id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn test_shared_resolver(
    ctx: State<'_, AppContext>,
    id: Option<String>,
    spec: Option<SharedResolverSpec>,
) -> Result<SharedResolverTestResult, String> {
    ctx.services
        .shared_resolver
        .test(id.as_deref(), spec)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn promote_widget_resolver_to_shared(
    ctx: State<'_, AppContext>,
    widget_id: String,
    private_resolver_id: String,
    shared_id: String,
    name: Option<String>,
    description: Option<String>,
    allowed_target_hosts: Option<Vec<String>>,
) -> Result<PromoteWidgetResolverResult, String> {
    ctx.services
        .shared_resolver
        .promote_widget_resolver(PromoteWidgetResolverInput {
            widget_id,
            private_resolver_id,
            shared_id,
            name,
            description,
            allowed_target_hosts,
        })
        .map_err(|e| e.to_string())
}
