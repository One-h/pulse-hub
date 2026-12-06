use crate::config::{
    contains_control_chars, parse_template_tokens, validate_config_schema_definition,
    validate_url_template_against_permissions,
};
use crate::error::WidgetPkgError;
use crate::sources::{
    is_cloud_metadata_host, is_forbidden_shell, validate_data_source, DataSourceSpec,
};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum RendererKind {
    Schema,
    Svg,
    CanvasWorker,
    HtmlSandbox,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WidgetSize {
    pub w: u32,
    pub h: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ActionSpec {
    pub id: String,
    pub label: String,
    #[serde(rename = "type")]
    pub action_type: String,
    #[serde(default)]
    pub url: String,
    #[serde(default = "default_post")]
    pub method: String,
    #[serde(default = "crate::default_true")]
    pub requires_confirm: bool,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub body: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub topic: Option<String>,
}

fn default_post() -> String {
    "POST".to_string()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WidgetPermissions {
    #[serde(default)]
    pub network: Vec<String>,
    #[serde(default)]
    pub commands: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WidgetManifest {
    pub schema_version: String,
    pub id: String,
    pub name: String,
    pub version: String,
    pub author: String,
    pub renderer: RendererKind,
    pub default_size: WidgetSize,
    #[serde(default)]
    pub topics: Vec<String>,
    #[serde(default)]
    pub sources: Vec<DataSourceSpec>,
    #[serde(default)]
    pub permissions: WidgetPermissions,
    #[serde(default)]
    pub config_schema: Value,
    #[serde(default)]
    pub actions: Vec<ActionSpec>,
}

/// Validate a target Event Bus topic for a `bus_publish` action, rejecting empty, malformed,
/// or reserved internal `hub.*` system topics.
pub fn validate_bus_publish_topic<'a>(
    raw: Option<&'a str>,
    action_id: &str,
) -> Result<&'a str, WidgetPkgError> {
    let topic = raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            WidgetPkgError::InvalidManifest(format!(
                "bus_publish action '{action_id}' must specify a non-empty 'topic'"
            ))
        })?;
    if topic.starts_with("hub.") {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "bus_publish action '{action_id}' cannot target reserved system topic '{topic}'"
        )));
    }
    if topic.len() > 128
        || !topic
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
    {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "bus_publish action '{action_id}' has invalid topic '{topic}'"
        )));
    }
    Ok(topic)
}

impl WidgetManifest {
    pub fn validate(&self) -> Result<(), WidgetPkgError> {
        if self.schema_version != "1.0" {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "unsupported schemaVersion '{}'",
                self.schema_version
            )));
        }
        if self.id.trim().is_empty()
            || !self
                .id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_')
        {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "invalid widget id '{}'",
                self.id
            )));
        }
        if self.name.trim().is_empty() {
            return Err(WidgetPkgError::InvalidManifest(
                "name cannot be empty".into(),
            ));
        }
        if self.default_size.w == 0 || self.default_size.h == 0 {
            return Err(WidgetPkgError::InvalidManifest(
                "defaultSize width and height must be > 0".into(),
            ));
        }

        for entry in &self.permissions.network {
            if entry.contains('*') || entry.contains("{{") || entry.contains("}}") {
                return Err(WidgetPkgError::NetworkPermissionDenied(format!(
                    "wildcard or templated host '{entry}' is forbidden in permissions.network"
                )));
            }
            let host_part = entry.split(':').next().unwrap_or(entry);
            if is_cloud_metadata_host(host_part) {
                return Err(WidgetPkgError::BlockedCloudMetadata(entry.clone()));
            }
        }

        for entry in &self.permissions.commands {
            if entry.contains('*')
                || entry.contains("{{")
                || entry.contains("}}")
                || entry.trim().is_empty()
            {
                return Err(WidgetPkgError::CommandPermissionDenied(format!(
                    "invalid, wildcard, or templated command '{entry}' in permissions.commands"
                )));
            }
            if is_forbidden_shell(entry) {
                return Err(WidgetPkgError::ShellCommandForbidden(entry.clone()));
            }
        }

        validate_config_schema_definition(&self.config_schema)?;

        for src in &self.sources {
            validate_data_source(src, &self.permissions, &self.config_schema)?;
        }

        let mut seen_action_ids = HashSet::new();
        for action in &self.actions {
            if action.id.trim().is_empty() || action.label.trim().is_empty() {
                return Err(WidgetPkgError::InvalidManifest(
                    "action id and label cannot be empty".into(),
                ));
            }
            if !seen_action_ids.insert(action.id.as_str()) {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "duplicate action id '{}'",
                    action.id
                )));
            }
            validate_action(action, &self.permissions)?;
        }

        Ok(())
    }
}

fn validate_action(
    action: &ActionSpec,
    permissions: &WidgetPermissions,
) -> Result<(), WidgetPkgError> {
    match action.action_type.as_str() {
        "http_webhook" => {
            validate_url_template_against_permissions(&action.url, permissions)?;
            for (hdr_key, hdr_val) in &action.headers {
                if contains_control_chars(hdr_key) || contains_control_chars(hdr_val) {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "action '{}' header '{hdr_key}' contains forbidden control characters",
                        action.id
                    )));
                }
                let _ = parse_template_tokens(hdr_val)?;
            }
            let method = action.method.trim().to_ascii_uppercase();
            if !matches!(method.as_str(), "GET" | "POST" | "PUT" | "PATCH" | "DELETE") {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "unsupported HTTP method '{}' in action '{}'",
                    action.method, action.id
                )));
            }
            Ok(())
        }
        "bus_publish" => {
            validate_bus_publish_topic(action.topic.as_deref(), &action.id)?;
            Ok(())
        }
        other => Err(WidgetPkgError::InvalidManifest(format!(
            "unsupported action type '{other}' in action '{}'",
            action.id
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::IntervalSpec;
    use crate::package::WidgetPackage;
    use serde_json::json;

    fn sample_manifest() -> WidgetManifest {
        WidgetManifest {
            schema_version: "1.0".into(),
            id: "com.pulsehub.sample".into(),
            name: "Sample".into(),
            version: "0.1.0".into(),
            author: "agent:test".into(),
            renderer: RendererKind::CanvasWorker,
            default_size: WidgetSize { w: 320, h: 180 },
            topics: vec!["system.pulse".into()],
            sources: vec![DataSourceSpec {
                id: "local-ollama".into(),
                source_type: "http_poll".into(),
                url: "http://127.0.0.1:11434/api/ps".into(),
                method: "GET".into(),
                interval_sec: IntervalSpec::Seconds(10),
                topic: "system.pulse".into(),
                ..DataSourceSpec::default()
            }],
            permissions: WidgetPermissions {
                network: vec!["127.0.0.1:11434".into()],
                commands: vec![],
            },
            config_schema: json!({}),
            actions: vec![],
        }
    }

    #[test]
    fn validates_actions_against_network_whitelist_and_roundtrips_headers_body() {
        let mut m = sample_manifest();
        m.actions.push(ActionSpec {
            id: "restart".into(),
            label: "Restart Service".into(),
            action_type: "http_webhook".into(),
            url: "http://127.0.0.1:11434/api/restart".into(),
            method: "POST".into(),
            requires_confirm: true,
            headers: HashMap::from([("Authorization".into(), "Bearer {{secret:api_tok}}".into())]),
            body: Some(json!({ "force": true })),
            topic: None,
        });
        assert!(m.validate().is_ok());

        let pkg = WidgetPackage {
            manifest: m.clone(),
            logic_js: None,
            view_js: "export function render() { return false; }".into(),
            view_html: None,
        };
        let bytes = pkg.export_zip_bytes().expect("zip export with actions");
        let restored = WidgetPackage::import_zip_bytes(&bytes).expect("zip import with actions");
        assert_eq!(restored.manifest.actions, m.actions);

        let mut undeclared = sample_manifest();
        undeclared.actions.push(ActionSpec {
            id: "evil".into(),
            label: "Evil".into(),
            action_type: "http_webhook".into(),
            url: "https://evil.example.com/hook".into(),
            method: "POST".into(),
            requires_confirm: true,
            headers: HashMap::new(),
            body: None,
            topic: None,
        });
        assert!(matches!(
            undeclared.validate(),
            Err(WidgetPkgError::NetworkPermissionDenied(_))
        ));

        let mut metadata = sample_manifest();
        metadata.permissions.network.push("169.254.169.254".into());
        metadata.actions.push(ActionSpec {
            id: "meta".into(),
            label: "Meta".into(),
            action_type: "http_webhook".into(),
            url: "http://169.254.169.254/latest/meta-data/".into(),
            method: "GET".into(),
            requires_confirm: false,
            headers: HashMap::new(),
            body: None,
            topic: None,
        });
        assert!(matches!(
            metadata.validate(),
            Err(WidgetPkgError::BlockedCloudMetadata(_))
        ));
    }

    #[test]
    fn validates_bus_publish_actions_and_blocks_reserved_hub_topics() {
        let mut m = sample_manifest();
        m.sources.clear();
        m.permissions.network.clear();
        m.actions.push(ActionSpec {
            id: "publish_snippet".into(),
            label: "Publish Snippet".into(),
            action_type: "bus_publish".into(),
            url: String::new(),
            method: "POST".into(),
            requires_confirm: false,
            headers: HashMap::new(),
            body: Some(json!({ "action": "publish_snippet" })),
            topic: Some("notes.updated".into()),
        });
        assert!(m.validate().is_ok());

        let pkg = WidgetPackage {
            manifest: m.clone(),
            logic_js: None,
            view_js: "export function render() { return false; }".into(),
            view_html: None,
        };
        let bytes = pkg.export_zip_bytes().expect("export bus_publish zip");
        let restored = WidgetPackage::import_zip_bytes(&bytes).expect("import bus_publish zip");
        assert_eq!(restored.manifest.actions, m.actions);

        let mut missing_topic = m.clone();
        missing_topic.actions[0].topic = Some("   ".into());
        assert!(matches!(
            missing_topic.validate(),
            Err(WidgetPkgError::InvalidManifest(_))
        ));

        let mut reserved_topic = m;
        reserved_topic.actions[0].topic = Some("hub.widget.updated".into());
        assert!(matches!(
            reserved_topic.validate(),
            Err(WidgetPkgError::InvalidManifest(_))
        ));
    }
}
