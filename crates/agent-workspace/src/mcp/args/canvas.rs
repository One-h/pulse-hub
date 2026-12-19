use super::deserialize_null_default;
use hub_app::AutoLayoutStrategy;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", default)]
pub struct CanvasListArgs {}

#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CanvasCreateArgs {
    pub id: Option<String>,
    pub name: String,
}

#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CanvasLayoutItemArg {
    pub canvas_id: Option<String>,
    pub widget_id: String,
    pub x: f64,
    pub y: f64,
    pub w: u32,
    pub h: u32,
    pub visible: Option<bool>,
    pub z_index: Option<i32>,
    pub pinned: Option<bool>,
}

#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CanvasLayoutArgs {
    pub canvas_id: Option<String>,
    pub items: Vec<CanvasLayoutItemArg>,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AutoLayoutStrategyArg {
    #[default]
    Grid,
    Masonry,
    Focus,
    Cluster,
}

impl From<AutoLayoutStrategyArg> for AutoLayoutStrategy {
    fn from(value: AutoLayoutStrategyArg) -> Self {
        match value {
            AutoLayoutStrategyArg::Grid => Self::Grid,
            AutoLayoutStrategyArg::Masonry => Self::Masonry,
            AutoLayoutStrategyArg::Focus => Self::Focus,
            AutoLayoutStrategyArg::Cluster => Self::Cluster,
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", default)]
pub struct CanvasAutoLayoutArgs {
    pub canvas_id: Option<String>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub strategy: AutoLayoutStrategyArg,
    pub columns: Option<usize>,
    pub gap: Option<f64>,
    pub sync_zones: Option<bool>,
}

#[derive(Debug, Clone, Default, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", default)]
pub struct CanvasContextArgs {
    pub canvas_id: Option<String>,
    pub widget_id: Option<String>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub include_recent_events: bool,
    #[schemars(range(min = 1, max = 20))]
    pub event_limit: Option<usize>,
}
