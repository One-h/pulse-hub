use super::deserialize_null_default;
use hub_contracts::artifact::CascadeArtifactsPolicy;
use schemars::schema::{InstanceType, Schema, SchemaObject};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;

fn default_acp_read_limit() -> usize {
    30
}

#[derive(Debug, Clone, Deserialize)]
#[serde(transparent)]
pub struct AcpEngineArg(pub String);

impl JsonSchema for AcpEngineArg {
    fn schema_name() -> String {
        "AcpEngineArg".to_string()
    }

    fn json_schema(_gen: &mut schemars::r#gen::SchemaGenerator) -> Schema {
        Schema::Object(SchemaObject {
            instance_type: Some(InstanceType::String.into()),
            enum_values: Some(vec![
                Value::String("claude".into()),
                Value::String("codex".into()),
                Value::String("agy".into()),
                Value::String("opencode".into()),
                Value::String("dsh".into()),
            ]),
            ..Default::default()
        })
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(transparent)]
pub struct AcpPermissionModeArg(pub String);

impl JsonSchema for AcpPermissionModeArg {
    fn schema_name() -> String {
        "AcpPermissionModeArg".to_string()
    }

    fn json_schema(_gen: &mut schemars::r#gen::SchemaGenerator) -> Schema {
        Schema::Object(SchemaObject {
            instance_type: Some(InstanceType::String.into()),
            enum_values: Some(vec![
                Value::String("ask".into()),
                Value::String("auto_allow".into()),
                Value::String("plan".into()),
            ]),
            ..Default::default()
        })
    }
}

#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AcpSpawnArgs {
    pub canvas_id: Option<String>,
    pub title: String,
    pub engine: Option<AcpEngineArg>,
    /// Existing local working directory
    pub cwd: String,
    pub initial_prompt: Option<String>,
    pub system_prompt: Option<String>,
    pub permission_mode: Option<AcpPermissionModeArg>,
    pub auto_deliver_artifacts: Option<bool>,
    pub model: Option<String>,
    /// Optional reasoning/thought depth (e.g. "low", "medium", "high", "xhigh"); applied on initial handshake when advertised by the ACP engine, otherwise uses the engine default
    pub thought_level: Option<String>,
    pub parent_session_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(untagged)]
pub enum AcpSendSourceArg {
    SessionId(String),
    Detailed {
        #[serde(rename = "sessionId")]
        session_id: Option<String>,
        label: Option<String>,
        kind: Option<String>,
    },
}

#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AcpSendArgs {
    pub session_id: String,
    pub prompt: String,
    /// Optional dispatch source (sessionId string or { sessionId?, label?, kind? })
    pub source: Option<AcpSendSourceArg>,
}

#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AcpCancelArgs {
    pub session_id: String,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AcpArchiveCascadePolicy {
    #[default]
    Keep,
    Archive,
}

impl From<AcpArchiveCascadePolicy> for CascadeArtifactsPolicy {
    fn from(value: AcpArchiveCascadePolicy) -> Self {
        match value {
            AcpArchiveCascadePolicy::Keep => Self::Keep,
            AcpArchiveCascadePolicy::Archive => Self::Archive,
        }
    }
}

#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AcpArchiveArgs {
    pub session_id: String,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub force: bool,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub cascade_artifacts: AcpArchiveCascadePolicy,
}

#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AcpDeleteArgs {
    pub session_id: String,
    #[schemars(required)]
    pub confirmed: Option<bool>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub force: bool,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub cascade_artifacts: CascadeArtifactsPolicy,
}

#[derive(Debug, Clone, Default, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", default)]
pub struct AcpListArgs {
    pub canvas_id: Option<String>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub include_archived: bool,
    pub exclude_session_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AcpReadArgs {
    pub session_id: String,
    #[serde(default = "default_acp_read_limit")]
    #[schemars(range(min = 1, max = 200))]
    pub limit: usize,
    pub before_seq: Option<u64>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub include_tool_calls: bool,
}
