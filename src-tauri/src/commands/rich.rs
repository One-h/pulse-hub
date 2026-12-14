use crate::state::AppContext;
use hub_contracts::ipc::{ArtifactRichHistoryMetaArgs, ArtifactRichStepReadArgs};
use hub_contracts::rich::{RichArtifactHistoryMeta, RichArtifactStepSnapshot};
use tauri::State;

#[tauri::command]
pub fn artifact_rich_history_meta(
    ctx: State<'_, AppContext>,
    args: ArtifactRichHistoryMetaArgs,
) -> Result<RichArtifactHistoryMeta, String> {
    ctx.services
        .rich
        .history_meta(&args.artifact_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn artifact_rich_step_read(
    ctx: State<'_, AppContext>,
    args: ArtifactRichStepReadArgs,
) -> Result<RichArtifactStepSnapshot, String> {
    ctx.services
        .rich
        .read_step(&args.artifact_id, args.up_to_seq)
        .map_err(|e| e.to_string())
}
