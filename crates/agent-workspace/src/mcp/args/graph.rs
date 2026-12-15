use super::deserialize_null_default;
use hub_contracts::graph::GraphOp;
use schemars::JsonSchema;
use serde::Deserialize;

#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CanvasGraphPatchArgs {
    pub artifact_id: String,
    /// Target branch (default 'main')
    pub branch_id: Option<String>,
    pub session_id: Option<String>,
    pub actor: Option<String>,
    /// Timeline step caption
    pub note: Option<String>,
    /// Graph ops: upsert_group(id,title,tone?), add_node(id,title,status?,groupId?,summary?,evidence?,fileRef?,url?,tags?,blocks?), update_node(id,...), add_edge(from,to,kind,label?), mark_milestone(title,summary?)
    pub ops: Vec<GraphOp>,
}

#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CanvasGraphReadArgs {
    pub artifact_id: String,
    pub branch_id: Option<String>,
    #[schemars(range(min = 0))]
    pub up_to_seq: Option<u64>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub include_history: bool,
}
