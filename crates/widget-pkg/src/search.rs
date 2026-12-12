use crate::manifest::WidgetArtifactKind;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

pub const DEFAULT_WORKSPACE_SEARCH_LIMIT: usize = 20;
pub const MAX_WORKSPACE_SEARCH_LIMIT: usize = 50;
pub const MIN_WORKSPACE_SEARCH_QUERY_CHARS: usize = 2;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum WorkspaceSearchHitKind {
    Artifact,
    Session,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSearchMatchRange {
    /// Inclusive UTF-16 code unit offset within `snippet` (matches JS `String.prototype.slice`).
    pub start: usize,
    /// Exclusive UTF-16 code unit offset within `snippet` (matches JS `String.prototype.slice`).
    pub end: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSearchQuery {
    pub query: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub canvas_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<usize>,
}

impl WorkspaceSearchQuery {
    pub fn normalized_limit(&self) -> usize {
        self.limit
            .unwrap_or(DEFAULT_WORKSPACE_SEARCH_LIMIT)
            .min(MAX_WORKSPACE_SEARCH_LIMIT)
    }

    pub fn trimmed_query(&self) -> &str {
        self.query.trim()
    }

    pub fn has_minimum_length(&self) -> bool {
        self.trimmed_query().chars().count() >= MIN_WORKSPACE_SEARCH_QUERY_CHARS
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSearchHit {
    pub kind: WorkspaceSearchHitKind,
    pub target_id: String,
    pub canvas_id: String,
    pub canvas_name: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artifact_kind: Option<WidgetArtifactKind>,
    pub snippet: String,
    #[serde(default)]
    pub match_ranges: Vec<WorkspaceSearchMatchRange>,
    pub updated_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message_seq: Option<u64>,
}
