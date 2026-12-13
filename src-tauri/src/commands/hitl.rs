use crate::state::AppContext;
use hub_contracts::hitl::{HitlAskResult, HitlAskSubmission, HitlClearResult, HitlInboxSnapshot};
use tauri::State;

#[tauri::command]
pub fn list_hitl_cards(ctx: State<'_, AppContext>) -> HitlInboxSnapshot {
    ctx.hitl.snapshot()
}

#[tauri::command]
pub fn submit_hitl_response(
    ctx: State<'_, AppContext>,
    submission: HitlAskSubmission,
) -> Result<HitlAskResult, String> {
    ctx.hitl
        .submit_ask_response(submission)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn dismiss_hitl_present_card(
    ctx: State<'_, AppContext>,
    card_id: String,
) -> Result<bool, String> {
    ctx.hitl
        .dismiss_present(&card_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn clear_completed_present_cards(
    ctx: State<'_, AppContext>,
) -> Result<HitlClearResult, String> {
    ctx.hitl
        .clear_completed_present_cards()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn clear_all_present_cards(ctx: State<'_, AppContext>) -> Result<HitlClearResult, String> {
    ctx.hitl
        .clear_all_present_cards()
        .map_err(|e| e.to_string())
}
