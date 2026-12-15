use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BusEvent {
    pub topic: String,
    pub payload: Value,
    pub ts: i64,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BusTestPushResult {
    pub sent_count: usize,
    pub events: Vec<BusEvent>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WidgetStateRecord {
    pub widget_id: String,
    pub state: Value,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WidgetConfigRecord {
    pub widget_id: String,
    pub config: Value,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SandboxContextRequest {
    pub request_id: String,
    pub widget_id: String,
    pub logic_js: String,
    #[serde(default)]
    pub state: Value,
    #[serde(default)]
    pub config: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SandboxContextResult {
    pub ok: bool,
    #[serde(default)]
    pub has_to_context: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default)]
    pub duration_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WidgetVerifyResult {
    pub passed: bool,
    pub valid: bool,
    pub id: String,
    pub frame_duration_ms: f64,
    pub within_frame_budget: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runtime_error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
    #[serde(default)]
    pub static_passed: bool,
    #[serde(default)]
    pub sandbox_executed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub logic_duration_ms: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub needs_next_frame: Option<bool>,
}

impl WidgetVerifyResult {
    /// Construct a failed verification result with exact static or runtime error details.
    pub fn failure(
        id: impl Into<String>,
        static_passed: bool,
        sandbox_executed: bool,
        frame_duration_ms: f64,
        error: impl Into<String>,
    ) -> Self {
        Self {
            passed: false,
            valid: false,
            id: id.into(),
            frame_duration_ms,
            within_frame_budget: frame_duration_ms <= 8.0,
            runtime_error: Some(error.into()),
            warning: None,
            static_passed,
            sandbox_executed,
            logic_duration_ms: None,
            needs_next_frame: None,
        }
    }
}
