use super::deliver::{RichInkStyleArg, RichSurfaceArg};
use super::deserialize_null_default;
use hub_contracts::blocks::{RichBlock, RichTabItem};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(untagged)]
pub enum RichAppendItemArg {
    Object(Map<String, Value>),
    Text(String),
    Array(Vec<Value>),
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum RichPatchOpArg {
    #[serde(rename_all = "camelCase")]
    UpdateBlock {
        block_id: String,
        patch: Map<String, Value>,
    },
    #[serde(rename_all = "camelCase")]
    ReplaceBlock { block_id: String, block: RichBlock },
    #[serde(rename_all = "camelCase")]
    AppendBlock {
        block: RichBlock,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tab_id: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    AppendItems {
        block_id: String,
        items: Vec<RichAppendItemArg>,
    },
    #[serde(rename_all = "camelCase")]
    UpsertTab { block_id: String, tab: RichTabItem },
}

#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CanvasRichPatchArgs {
    pub artifact_id: String,
    pub title: Option<String>,
    pub subtitle: Option<String>,
    pub badge: Option<String>,
    pub badge_tone: Option<String>,
    pub footer: Option<String>,
    pub note: Option<String>,
    pub surface: Option<RichSurfaceArg>,
    pub ink_style: Option<RichInkStyleArg>,
    /// Ops: update_block(blockId,patch), replace_block(blockId,block), append_block(block,tabId?), append_items(blockId,items; sketch shapes upsert/remove by id), upsert_tab(blockId,tab)
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub ops: Vec<RichPatchOpArg>,
}
