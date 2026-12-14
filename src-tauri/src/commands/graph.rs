use crate::state::AppContext;
use agent_workspace::ArtifactGraphForkParams;
use hub_contracts::graph::{GraphArtifactSnapshot, GraphForkResult};
use hub_contracts::ipc::{ArtifactGraphForkArgs, ArtifactGraphReadArgs};
use tauri::State;

#[tauri::command]
pub fn artifact_graph_read(
    ctx: State<'_, AppContext>,
    args: ArtifactGraphReadArgs,
) -> Result<GraphArtifactSnapshot, String> {
    ctx.services
        .graph
        .read_snapshot(&args.artifact_id, args.branch_id.as_deref(), args.up_to_seq)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn artifact_graph_fork(
    ctx: State<'_, AppContext>,
    args: ArtifactGraphForkArgs,
) -> Result<GraphForkResult, String> {
    ctx.services
        .graph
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
