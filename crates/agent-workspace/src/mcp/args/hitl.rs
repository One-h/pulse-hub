use hub_contracts::hitl::{
    HitlAskRequest, HitlPresentRequest, HitlPresentStatus, HitlResponseSpec, HitlUrgency,
    DEFAULT_HITL_TIMEOUT_SEC, DEFAULT_SOURCE_AGENT,
};
use schemars::schema::{InstanceType, ObjectValidation, Schema, SchemaObject};
use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::{json, Map, Value};

fn default_source_agent() -> String {
    DEFAULT_SOURCE_AGENT.to_string()
}

fn default_timeout_sec() -> f64 {
    DEFAULT_HITL_TIMEOUT_SEC
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize)]
#[serde(transparent)]
pub struct HitlBodyArg(pub Value);

impl JsonSchema for HitlBodyArg {
    fn schema_name() -> String {
        "HitlBodyArg".to_string()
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

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct HitlFallbackBodyFields {
    pub blocks: Option<Value>,
    pub subtitle: Option<Value>,
    pub badge: Option<Value>,
    pub badge_tone: Option<Value>,
    pub footer: Option<Value>,
    pub metrics: Option<Value>,
    pub items: Option<Value>,
}

impl HitlFallbackBodyFields {
    pub fn into_body_or_default(self, explicit_body: Option<HitlBodyArg>) -> Value {
        if let Some(HitlBodyArg(body)) = explicit_body {
            return body;
        }
        let mut map = Map::new();
        for (k, v) in [
            ("blocks", self.blocks),
            ("subtitle", self.subtitle),
            ("badge", self.badge),
            ("badgeTone", self.badge_tone),
            ("footer", self.footer),
            ("metrics", self.metrics),
            ("items", self.items),
        ] {
            if let Some(val) = v {
                map.insert(k.to_string(), val);
            }
        }
        if map.is_empty() {
            json!({ "blocks": [] })
        } else {
            Value::Object(map)
        }
    }
}

#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct UiAskArgs {
    pub title: String,
    /// Originating agent (claude-code, codex, agy, opencode, dsh)
    #[serde(default = "default_source_agent")]
    pub source_agent: String,
    #[serde(default)]
    pub urgency: HitlUrgency,
    #[serde(default = "default_timeout_sec")]
    #[schemars(range(min = 0.05, max = 86400.0))]
    pub timeout_sec: f64,
    /// SchemaCard payload ({ blocks, subtitle?, badge?, footer? })
    #[serde(default)]
    pub body: Option<HitlBodyArg>,
    #[serde(default)]
    pub response: HitlResponseSpec,
    #[serde(flatten)]
    #[schemars(skip)]
    pub fallback: HitlFallbackBodyFields,
}

impl From<UiAskArgs> for HitlAskRequest {
    fn from(args: UiAskArgs) -> Self {
        let body = args.fallback.into_body_or_default(args.body);
        Self {
            title: args.title,
            source_agent: args.source_agent,
            urgency: args.urgency,
            timeout_sec: args.timeout_sec,
            body,
            response: args.response,
        }
    }
}

#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct UiPresentArgs {
    #[serde(default)]
    pub card_id: String,
    pub title: String,
    /// Originating agent (claude-code, codex, agy, opencode, dsh)
    #[serde(default = "default_source_agent")]
    pub source_agent: String,
    #[serde(default)]
    pub status: HitlPresentStatus,
    #[serde(default)]
    pub urgency: HitlUrgency,
    #[serde(default = "default_true")]
    pub dismissible: bool,
    /// SchemaCard payload ({ blocks, subtitle?, badge?, footer? })
    #[serde(default)]
    pub body: Option<HitlBodyArg>,
    #[serde(flatten)]
    #[schemars(skip)]
    pub fallback: HitlFallbackBodyFields,
}

impl From<UiPresentArgs> for HitlPresentRequest {
    fn from(args: UiPresentArgs) -> Self {
        let body = args.fallback.into_body_or_default(args.body);
        Self {
            card_id: args.card_id,
            title: args.title,
            source_agent: args.source_agent,
            status: args.status,
            urgency: args.urgency,
            dismissible: args.dismissible,
            body,
        }
    }
}
