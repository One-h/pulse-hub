use hub_contracts::artifact::WidgetArtifactKind;
use hub_contracts::blocks::{RichBlock, RichTone};
use hub_contracts::graph::GraphOp;
use schemars::schema::{InstanceType, ObjectValidation, Schema, SchemaObject, SubschemaValidation};
use schemars::JsonSchema;
use serde::{de, Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};
use widget_pkg::ArtifactLiveProposal;

fn deserialize_artifact_kind<'de, D>(deserializer: D) -> Result<WidgetArtifactKind, D::Error>
where
    D: Deserializer<'de>,
{
    let raw = String::deserialize(deserializer)?;
    WidgetArtifactKind::parse(&raw).ok_or_else(|| {
        de::Error::custom(format!(
            "unsupported artifact kind '{raw}' (expected markdown, html, pr, rich, or graph)"
        ))
    })
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RichSurfaceArg {
    Card,
    Whiteboard,
}

impl RichSurfaceArg {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Card => "card",
            Self::Whiteboard => "whiteboard",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RichInkStyleArg {
    Clean,
    Hand,
}

impl RichInkStyleArg {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Clean => "clean",
            Self::Hand => "hand",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RichToneArg {
    Success,
    Warning,
    Danger,
    Accent,
    Muted,
}

impl<'de> Deserialize<'de> for RichToneArg {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = String::deserialize(deserializer)?;
        let tone = RichTone::parse_alias(&raw)
            .ok_or_else(|| de::Error::custom(format!("unsupported badgeTone '{raw}'")))?;
        Ok(match tone {
            RichTone::Success => Self::Success,
            RichTone::Warning => Self::Warning,
            RichTone::Danger => Self::Danger,
            RichTone::Accent => Self::Accent,
            RichTone::Muted => Self::Muted,
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(untagged)]
pub enum PrNumberArg {
    Number(u64),
    Text(String),
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PrChecklistItemObject {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checked: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub meta: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tone: Option<RichToneArg>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(untagged)]
pub enum PrChecklistItemArg {
    Label(String),
    Object(PrChecklistItemObject),
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CanvasDeliverObjectContent {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blocks: Option<Vec<RichBlock>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub surface: Option<RichSurfaceArg>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ink_style: Option<RichInkStyleArg>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtitle: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub badge: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub badge_tone: Option<RichToneArg>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub footer: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metrics: Option<Vec<Map<String, Value>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub items: Option<Vec<Map<String, Value>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub number: Option<PrNumberArg>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ci: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub files_changed: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub additions: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deletions: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checklist: Option<Vec<PrChecklistItemArg>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub groups: Option<Vec<Map<String, Value>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nodes: Option<Vec<Map<String, Value>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edges: Option<Vec<Map<String, Value>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub milestones: Option<Vec<Map<String, Value>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ops: Option<Vec<GraphOp>>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub enum CanvasDeliverContentArg {
    Text(String),
    Structured(Box<CanvasDeliverObjectContent>),
    Invalid(Value),
}

impl JsonSchema for CanvasDeliverContentArg {
    fn schema_name() -> String {
        "CanvasDeliverContentArg".to_string()
    }

    fn json_schema(gen: &mut schemars::r#gen::SchemaGenerator) -> Schema {
        Schema::Object(SchemaObject {
            subschemas: Some(Box::new(SubschemaValidation {
                one_of: Some(vec![
                    gen.subschema_for::<String>(),
                    gen.subschema_for::<CanvasDeliverObjectContent>(),
                ]),
                ..Default::default()
            })),
            ..Default::default()
        })
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(transparent)]
pub struct LiveProposalArg(pub ArtifactLiveProposal);

impl JsonSchema for LiveProposalArg {
    fn schema_name() -> String {
        "LiveProposalArg".to_string()
    }

    fn json_schema(_gen: &mut schemars::r#gen::SchemaGenerator) -> Schema {
        Schema::Object(SchemaObject {
            instance_type: Some(InstanceType::Object.into()),
            object: Some(Box::new(ObjectValidation {
                additional_properties: Some(Box::new(Schema::Bool(true))),
                ..Default::default()
            })),
            ..Default::default()
        })
    }
}

#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CanvasDeliverArgs {
    /// Stable ID for updates
    pub artifact_id: String,
    #[serde(deserialize_with = "deserialize_artifact_kind")]
    pub kind: WidgetArtifactKind,
    pub title: String,
    /// rich={blocks,surface?,inkStyle?,subtitle?,badge?,badgeTone?,footer?,metrics?,items?}; pr={url,number?,status?,branch?,base?,ci?,summary?,filesChanged?,additions?,deletions?,checklist?}; graph={groups?,nodes?,edges?,milestones?,ops?}; markdown/html=string
    pub content: Option<CanvasDeliverContentArg>,
    pub source_session_id: Option<String>,
    pub canvas_id: Option<String>,
    pub summary: Option<String>,
    #[serde(default)]
    #[schemars(skip)]
    pub note: Option<String>,
    pub source_url: Option<String>,
    /// Local file path (md/html can omit content)
    pub source_path: Option<String>,
    /// Live proposal ({resolvers?,sources?,topics?,permissions?,actions?,acpFeedback?})
    pub live_proposal: Option<LiveProposalArg>,
    /// Optional scheduled trigger ID linking periodic deliveries into a baseline history
    #[serde(default)]
    pub schedule_id: Option<String>,
    /// Optional logical time-series key (defaults to artifactId)
    #[serde(default)]
    pub series_key: Option<String>,
    #[schemars(range(min = 240, max = 1600))]
    pub w: Option<u32>,
    #[schemars(range(min = 160, max = 1200))]
    pub h: Option<u32>,
}
