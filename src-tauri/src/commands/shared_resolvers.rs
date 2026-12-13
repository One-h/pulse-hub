use crate::state::AppContext;
use hub_app::write_widget_to_disk;
use tauri::State;
use widget_pkg::{
    PromoteWidgetResolverResult, SharedResolverSpec, SharedResolverSummary,
    SharedResolverTestResult,
};

#[tauri::command]
pub fn list_shared_resolvers(
    ctx: State<'_, AppContext>,
) -> Result<Vec<SharedResolverSummary>, String> {
    ctx.bus.list_shared_resolvers().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_shared_resolver(
    ctx: State<'_, AppContext>,
    spec: SharedResolverSpec,
) -> Result<SharedResolverSummary, String> {
    ctx.bus
        .save_shared_resolver(spec)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_shared_resolver(ctx: State<'_, AppContext>, id: String) -> Result<bool, String> {
    ctx.bus
        .delete_shared_resolver(&id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn reset_shared_resolver(
    ctx: State<'_, AppContext>,
    id: String,
) -> Result<SharedResolverSummary, String> {
    ctx.bus
        .reset_shared_resolver(&id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn test_shared_resolver(
    ctx: State<'_, AppContext>,
    id: Option<String>,
    spec: Option<SharedResolverSpec>,
) -> Result<SharedResolverTestResult, String> {
    ctx.bus
        .test_shared_resolver(id.as_deref(), spec)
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
    let result = ctx
        .bus
        .promote_widget_resolver_to_shared(
            &widget_id,
            &private_resolver_id,
            &shared_id,
            name.as_deref(),
            description.as_deref(),
            allowed_target_hosts,
        )
        .map_err(|e| e.to_string())?;
    if result.updated_widget.manifest.artifact.is_none() {
        let _ = write_widget_to_disk(&ctx.widgets_dir, &result.updated_widget);
    }
    Ok(result)
}
