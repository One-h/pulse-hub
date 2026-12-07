use crate::state::AppContext;
use core_protocol::{fork_artifact_graph, resolve_graph_artifact_widget, ArtifactGraphForkParams};
use serde::Deserialize;
use tauri::State;
use widget_pkg::{
    validate_graph_branch_id, GraphArtifactSnapshot, GraphForkResult, GraphProjection,
    DEFAULT_GRAPH_BRANCH_ID,
};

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
    let (canonical_id, _pkg) =
        resolve_graph_artifact_widget(&ctx.bus, &args.artifact_id).map_err(|e| e.to_string())?;
    let branch_id = match args
        .branch_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => Some(validate_graph_branch_id(raw).map_err(|e| e.to_string())?),
        None => None,
    };
    let mut snapshot = ctx
        .bus
        .store()
        .get_graph_snapshot(&canonical_id, branch_id.as_deref())
        .map_err(|e| e.to_string())?;
    if let Some(up_to) = args.up_to_seq {
        let target_branch = branch_id
            .as_deref()
            .unwrap_or(snapshot.active_branch_id.as_str());
        let projection: GraphProjection = ctx
            .bus
            .store()
            .project_graph_at_step(&canonical_id, target_branch, Some(up_to))
            .map_err(|e| e.to_string())?;
        snapshot.projection = projection;
    } else if snapshot.branches.is_empty() {
        snapshot.active_branch_id = DEFAULT_GRAPH_BRANCH_ID.to_string();
    }
    Ok(snapshot)
}

#[tauri::command]
pub async fn artifact_graph_fork(
    ctx: State<'_, AppContext>,
    args: ArtifactGraphForkArgs,
) -> Result<GraphForkResult, String> {
    fork_artifact_graph(
        &ctx.bus,
        &ctx.acp_pool,
        ArtifactGraphForkParams {
            artifact_id: args.artifact_id,
            from_branch: args.from_branch,
            from_seq: args.from_seq,
            focus_node_id: args.focus_node_id,
            title: args.title,
            engine: args.engine,
            prompt: args.prompt,
            cwd: args.cwd,
        },
    )
    .await
    .map_err(|e| e.to_string())
}
