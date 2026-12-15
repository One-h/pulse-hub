use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use widget_pkg::WidgetPackage;

fn default_topic_inspect_limit() -> usize {
    5
}

#[derive(Debug, Clone, Default, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", default)]
pub struct TopicListArgs {}

#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct TopicInspectArgs {
    pub topic: String,
    #[serde(default = "default_topic_inspect_limit")]
    pub limit: usize,
}

#[derive(Debug, Clone, Default, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", default)]
pub struct WidgetListArgs {
    pub canvas_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WidgetReadArgs {
    pub id: String,
}

#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WidgetWriteArgs {
    pub package: WidgetPackage,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", default)]
pub struct VerifySampleEventArg {
    pub topic: Option<String>,
    pub payload: Option<Value>,
    pub ts: Option<i64>,
    pub source: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WidgetVerifyArgs {
    pub package: WidgetPackage,
    pub sample_event: Option<VerifySampleEventArg>,
    pub sample_state: Option<Map<String, Value>>,
    pub sample_config: Option<Map<String, Value>>,
}

#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WidgetExportArgs {
    pub id: String,
}

#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WidgetDeleteArgs {
    pub id: String,
    #[schemars(required)]
    pub confirmed: Option<bool>,
}
