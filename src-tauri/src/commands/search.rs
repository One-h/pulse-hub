use crate::state::AppContext;
use tauri::State;
use widget_pkg::{WorkspaceSearchHit, WorkspaceSearchQuery};

#[tauri::command]
pub fn search_workspace_content(
    ctx: State<'_, AppContext>,
    args: WorkspaceSearchQuery,
) -> Result<Vec<WorkspaceSearchHit>, String> {
    ctx.search_service
        .search_workspace_content(&args)
        .map_err(|e| e.to_string())
}
