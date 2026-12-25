use crate::state::AppContext;
use hub_app::Origin;
use hub_contracts::schedules::{ScheduleTestFireResult, ScheduledTrigger};
use tauri::State;

#[tauri::command]
pub fn list_scheduled_triggers(
    ctx: State<'_, AppContext>,
) -> Result<Vec<ScheduledTrigger>, String> {
    ctx.services
        .settings
        .list_scheduled_triggers()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_scheduled_trigger(
    ctx: State<'_, AppContext>,
    trigger: ScheduledTrigger,
) -> Result<ScheduledTrigger, String> {
    ctx.services
        .settings
        .save_scheduled_trigger(&trigger, Origin::UiScheduleUpsert)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_scheduled_trigger_enabled(
    ctx: State<'_, AppContext>,
    id: String,
    enabled: bool,
) -> Result<Option<ScheduledTrigger>, String> {
    ctx.services
        .settings
        .set_scheduled_trigger_enabled(&id, enabled, Origin::UiScheduleToggle)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_scheduled_trigger(ctx: State<'_, AppContext>, id: String) -> Result<bool, String> {
    ctx.services
        .settings
        .delete_scheduled_trigger(&id, Origin::UiScheduleDelete)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn test_fire_scheduled_trigger(
    ctx: State<'_, AppContext>,
    id: Option<String>,
    trigger: Option<ScheduledTrigger>,
) -> Result<ScheduleTestFireResult, String> {
    ctx.services
        .settings
        .test_fire_scheduled_trigger(id.as_deref(), trigger, Origin::UiScheduleTestFire)
        .map_err(|e| e.to_string())
}
