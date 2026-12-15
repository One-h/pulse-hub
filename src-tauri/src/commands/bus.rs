use crate::state::AppContext;
use hub_contracts::bus::BusTestPushResult;
use tauri::State;

#[tauri::command]
pub fn bus_send_test_push(ctx: State<'_, AppContext>) -> BusTestPushResult {
    ctx.services.settings.send_test_push()
}
