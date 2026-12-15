use crate::error::ContractError;
use crate::validation::contains_control_chars;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const MAX_RICH_HISTORY_STEPS: usize = 120;
pub const MAX_RICH_NOTE_LEN: usize = 600;

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RichStepMeta {
    pub seq: u64,
    pub ts: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default)]
    pub added_block_ids: Vec<String>,
    #[serde(default)]
    pub added_shape_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RichArtifactHistoryMeta {
    pub artifact_id: String,
    pub widget_id: String,
    pub total_steps: usize,
    pub min_seq: u64,
    pub latest_seq: u64,
    #[serde(default)]
    pub steps: Vec<RichStepMeta>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RichArtifactStepSnapshot {
    pub artifact_id: String,
    pub widget_id: String,
    pub seq: u64,
    pub ts: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default)]
    pub added_block_ids: Vec<String>,
    #[serde(default)]
    pub added_shape_ids: Vec<String>,
    pub state: Value,
}

pub fn validate_rich_step_note(raw: Option<&str>) -> Result<Option<String>, ContractError> {
    let Some(trimmed) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if trimmed.len() > MAX_RICH_NOTE_LEN || contains_control_chars(trimmed) {
        return Err(ContractError::InvalidManifest(format!(
            "rich step note exceeds {MAX_RICH_NOTE_LEN} chars or contains control characters"
        )));
    }
    Ok(Some(trimmed.to_string()))
}
