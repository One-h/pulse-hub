use crate::state::AppContext;
use agent_workspace::ArtifactGraphForkParams;
use hub_contracts::graph::{GraphArtifactSnapshot, GraphForkResult};
use serde::Deserialize;
use tauri::State;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactGraphReadArgs {
    pub artifact_id: String,
    #[serde(default)]
    pub branch_id: Option<String>,
    #[serde(default)]
    pub up_to_seq: Option<u64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactGraphForkArgs {
    pub artifact_id: String,
    pub from_branch: String,
    pub from_seq: u64,
    #[serde(default)]
    pub focus_node_id: Option<String>,
    pub title: String,
    #[serde(default)]
    pub engine: Option<String>,
    #[serde(default)]
    pub prompt: String,
    #[serde(default)]
    pub cwd: Option<String>,
}

#[tauri::command]
pub fn artifact_graph_read(
    ctx: State<'_, AppContext>,
    args: ArtifactGraphReadArgs,
) -> Result<GraphArtifactSnapshot, String> {
    ctx.graph_service
        .read_snapshot(&args.artifact_id, args.branch_id.as_deref(), args.up_to_seq)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn artifact_graph_fork(
    ctx: State<'_, AppContext>,
    args: ArtifactGraphForkArgs,
) -> Result<GraphForkResult, String> {
    ctx.graph_service
        .fork(ArtifactGraphForkParams {
            artifact_id: args.artifact_id,
            from_branch: args.from_branch,
            from_seq: args.from_seq,
            focus_node_id: args.focus_node_id,
            title: args.title,
            engine: args.engine,
            prompt: args.prompt,
            cwd: args.cwd,
        })
        .await
        .map_err(|e| e.to_string())
}
