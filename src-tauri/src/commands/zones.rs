use crate::state::AppContext;
use core_bus::EventBus;
use serde_json::json;
use tauri::State;
use widget_pkg::{CanvasZone, DEFAULT_CANVAS_ID};

#[tauri::command]
pub fn list_canvas_zones(
    ctx: State<'_, AppContext>,
    canvas_id: Option<String>,
) -> Result<Vec<CanvasZone>, String> {
    let cid = canvas_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_CANVAS_ID);
    ctx.bus
        .store()
        .list_canvas_zones(cid)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn upsert_canvas_zone(
    ctx: State<'_, AppContext>,
    zone: CanvasZone,
) -> Result<CanvasZone, String> {
    let saved = ctx
        .bus
        .store()
        .upsert_canvas_zone(&zone, EventBus::now_ms())
        .map_err(|e| e.to_string())?;
    ctx.bus.publish(
        "hub.zones.updated",
        json!({ "canvasId": saved.canvas_id, "zone": saved }),
        "ui:canvas_zones.upsert",
    );
    Ok(saved)
}

#[tauri::command]
pub fn delete_canvas_zone(ctx: State<'_, AppContext>, id: String) -> Result<bool, String> {
    let existing = ctx
        .bus
        .store()
        .get_canvas_zone(&id)
        .map_err(|e| e.to_string())?;
    let deleted = ctx
        .bus
        .store()
        .delete_canvas_zone(&id)
        .map_err(|e| e.to_string())?;
    if deleted {
        ctx.bus.publish(
            "hub.zones.updated",
            json!({
                "canvasId": existing.map(|z| z.canvas_id).unwrap_or_else(|| DEFAULT_CANVAS_ID.to_string()),
                "deletedId": id,
            }),
            "ui:canvas_zones.delete",
        );
    }
    Ok(deleted)
}
