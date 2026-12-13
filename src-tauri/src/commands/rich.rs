use crate::state::AppContext;
use hub_contracts::rich::{RichArtifactHistoryMeta, RichArtifactStepSnapshot};
use serde::Deserialize;
use tauri::State;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactRichHistoryMetaArgs {
    pub artifact_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactRichStepReadArgs {
    pub artifact_id: String,
    #[serde(default)]
    pub up_to_seq: Option<u64>,
}

#[tauri::command]
pub fn artifact_rich_history_meta(
    ctx: State<'_, AppContext>,
    args: ArtifactRichHistoryMetaArgs,
) -> Result<RichArtifactHistoryMeta, String> {
    ctx.rich_service
        .history_meta(&args.artifact_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn artifact_rich_step_read(
    ctx: State<'_, AppContext>,
    args: ArtifactRichStepReadArgs,
) -> Result<RichArtifactStepSnapshot, String> {
    ctx.rich_service
        .read_step(&args.artifact_id, args.up_to_seq)
        .map_err(|e| e.to_string())
}
