use crate::error::ContractError;
use crate::validation::{contains_control_chars, is_cloud_metadata_host};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum WidgetArtifactKind {
    Markdown,
    Html,
    Pr,
    Rich,
    Graph,
}

impl WidgetArtifactKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Markdown => "markdown",
            Self::Html => "html",
            Self::Pr => "pr",
            Self::Rich => "rich",
            Self::Graph => "graph",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "markdown" => Some(Self::Markdown),
            "html" => Some(Self::Html),
            "pr" => Some(Self::Pr),
            "rich" => Some(Self::Rich),
            "graph" => Some(Self::Graph),
            _ => None,
        }
    }
}

/// Validate an optional external artifact `sourceUrl`, strictly permitting only `http://` and `https://`.
pub fn validate_artifact_source_url(raw: &str) -> Result<String, ContractError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || contains_control_chars(trimmed) {
        return Err(ContractError::InvalidManifest(
            "artifact.sourceUrl cannot be empty or contain control characters".into(),
        ));
    }
    let parsed = url::Url::parse(trimmed).map_err(|e| {
        ContractError::InvalidManifest(format!("invalid artifact.sourceUrl '{trimmed}': {e}"))
    })?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(ContractError::InvalidManifest(format!(
            "artifact.sourceUrl only allows http:// or https:// (got '{}')",
            parsed.scheme()
        )));
    }
    let host = parsed.host_str().unwrap_or_default().trim();
    if host.is_empty() {
        return Err(ContractError::InvalidManifest(format!(
            "artifact.sourceUrl '{trimmed}' is missing a valid host"
        )));
    }
    if is_cloud_metadata_host(host) {
        return Err(ContractError::BlockedCloudMetadata(host.to_string()));
    }
    Ok(trimmed.to_string())
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ArtifactLiveStatus {
    #[default]
    Static,
    PendingApproval,
    Active,
}

impl ArtifactLiveStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Static => "static",
            Self::PendingApproval => "pending_approval",
            Self::Active => "active",
        }
    }

    pub fn is_static(&self) -> bool {
        matches!(self, Self::Static)
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum CascadeArtifactsPolicy {
    #[default]
    Keep,
    Archive,
    Delete,
}

impl CascadeArtifactsPolicy {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Keep => "keep",
            Self::Archive => "archive",
            Self::Delete => "delete",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "keep" => Some(Self::Keep),
            "archive" => Some(Self::Archive),
            "delete" => Some(Self::Delete),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AffectedArtifactsSummary {
    pub action: CascadeArtifactsPolicy,
    pub count: usize,
    #[serde(default)]
    pub widget_ids: Vec<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ArtifactReloadStatus {
    Updated,
    Unchanged,
    Missing,
    Invalid,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactFileExportResult {
    pub saved: bool,
    pub cancelled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    pub filename: String,
    pub size_bytes: usize,
}
