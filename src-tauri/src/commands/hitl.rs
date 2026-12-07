use crate::state::AppContext;
use tauri::State;
use widget_pkg::{HitlAskResult, HitlAskSubmission, HitlClearResult, HitlInboxSnapshot};

#[tauri::command]
pub fn list_hitl_cards(ctx: State<'_, AppContext>) -> HitlInboxSnapshot {
    ctx.bus.hitl().snapshot()
}

#[tauri::command]
pub fn submit_hitl_response(
    ctx: State<'_, AppContext>,
    submission: HitlAskSubmission,
) -> Result<HitlAskResult, String> {
    ctx.bus
        .hitl()
        .submit_ask_response(submission)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn dismiss_hitl_present_card(
    ctx: State<'_, AppContext>,
    card_id: String,
) -> Result<bool, String> {
    ctx.bus
        .hitl()
        .dismiss_present(&card_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn clear_completed_present_cards(
    ctx: State<'_, AppContext>,
) -> Result<HitlClearResult, String> {
    ctx.bus
        .hitl()
        .clear_completed_present_cards()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn clear_all_present_cards(ctx: State<'_, AppContext>) -> Result<HitlClearResult, String> {
    ctx.bus
        .hitl()
        .clear_all_present_cards()
        .map_err(|e| e.to_string())
}
