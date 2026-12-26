use crate::state::AppContext;
use hub_contracts::ipc::{
    ArtifactRichHistoryMetaArgs, ArtifactRichStepReadArgs, ArtifactSeriesCountsArgs,
    ArtifactSeriesReadArgs,
};
use hub_contracts::rich::{RichArtifactHistoryMeta, RichArtifactStepSnapshot};
use hub_contracts::series::{ArtifactSeriesHistoryResponse, ArtifactSeriesMetaSummary};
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

#[tauri::command]
pub fn artifact_series_counts(
    ctx: State<'_, AppContext>,
    args: ArtifactSeriesCountsArgs,
) -> Result<Vec<ArtifactSeriesMetaSummary>, String> {
    ctx.services
        .artifact
        .series_counts(&args.series_keys)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn artifact_series_history_read(
    ctx: State<'_, AppContext>,
    args: ArtifactSeriesReadArgs,
) -> Result<ArtifactSeriesHistoryResponse, String> {
    ctx.services
        .artifact
        .series_history(&args.artifact_id, args.series_key.as_deref(), args.limit)
        .map_err(|e| e.to_string())
}
