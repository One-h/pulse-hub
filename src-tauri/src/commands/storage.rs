use crate::state::AppContext;
use hub_contracts::desktop::{StorageCompactOptionsDto, StorageCompactResultDto, StorageStatsDto};
use tauri::State;

#[tauri::command]
pub fn get_storage_stats(ctx: State<'_, AppContext>) -> Result<StorageStatsDto, String> {
    ctx.services
        .acp_session
        .get_storage_stats()
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn compact_tool_history(
    ctx: State<'_, AppContext>,
    options: Option<StorageCompactOptionsDto>,
) -> Result<StorageCompactResultDto, String> {
    let service = ctx.services.acp_session.clone();
    let opts = options.unwrap_or_default();
    tokio::task::spawn_blocking(move || service.compact_tool_history_with_options(opts))
        .await
        .map_err(|err| format!("Failed to run storage compaction task: {err}"))?
        .map_err(|err| err.to_string())
}
