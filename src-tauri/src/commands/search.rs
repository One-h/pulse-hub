use crate::state::AppContext;
use hub_contracts::search::{WorkspaceSearchHit, WorkspaceSearchQuery};
use tauri::State;

#[tauri::command]
pub fn search_workspace_content(
    ctx: State<'_, AppContext>,
    args: WorkspaceSearchQuery,
) -> Result<Vec<WorkspaceSearchHit>, String> {
    ctx.services
        .search
        .search_workspace_content(&args)
        .map_err(|e| e.to_string())
}
