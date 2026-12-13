use crate::state::AppContext;
use hub_app::Origin;
use hub_contracts::canvas::CanvasZone;
use tauri::State;

#[tauri::command]
pub fn list_canvas_zones(
    ctx: State<'_, AppContext>,
    canvas_id: Option<String>,
) -> Result<Vec<CanvasZone>, String> {
    ctx.canvas_service
        .list_zones(canvas_id.as_deref())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn upsert_canvas_zone(
    ctx: State<'_, AppContext>,
    zone: CanvasZone,
) -> Result<CanvasZone, String> {
    ctx.canvas_service
        .upsert_zone(&zone, Origin::UiCanvasZonesUpsert)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_canvas_zone(ctx: State<'_, AppContext>, id: String) -> Result<bool, String> {
    ctx.canvas_service
        .delete_zone(&id, Origin::UiCanvasZonesDelete)
        .map_err(|e| e.to_string())
}
