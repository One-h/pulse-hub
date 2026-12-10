use crate::state::AppContext;
use core_protocol::resolve_rich_artifact_widget;
use serde::Deserialize;
use tauri::State;
use widget_pkg::{RichArtifactHistoryMeta, RichArtifactStepSnapshot};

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
    let (canonical_id, pkg) =
        resolve_rich_artifact_widget(&ctx.bus, &args.artifact_id).map_err(|e| e.to_string())?;
    ctx.bus
        .store()
        .get_rich_history_meta(&canonical_id, &pkg.manifest.id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn artifact_rich_step_read(
    ctx: State<'_, AppContext>,
    args: ArtifactRichStepReadArgs,
) -> Result<RichArtifactStepSnapshot, String> {
    let (canonical_id, pkg) =
        resolve_rich_artifact_widget(&ctx.bus, &args.artifact_id).map_err(|e| e.to_string())?;
    ctx.bus
        .store()
        .read_rich_step_snapshot(&canonical_id, &pkg.manifest.id, args.up_to_seq)
        .map_err(|e| e.to_string())
}
