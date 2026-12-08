use crate::resolvers::{collect_value_config_keys, is_valid_resolver_ident};
use crate::{DataSourceSpec, WidgetPermissions, WidgetPkgError};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashSet;
use url::Url;

/// Refresh interval in seconds for a declarative data source:
/// either a fixed positive integer or a `{{config:<key>}}` template placeholder.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(untagged)]
pub enum IntervalSpec {
    Seconds(u64),
    Template(String),
}

/// Time window specification for a declarative `hub_analytics` data source:
/// either a positive integer or a `{{config:<key>}}` template placeholder (which may resolve
/// to an integer or duration presets such as `"24h"`, `"7d"`, or `"30d"`).
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(untagged)]
pub enum WindowSpec {
    Number(u64),
    Template(String),
}

impl Default for IntervalSpec {
    fn default() -> Self {
        Self::Seconds(0)
    }
}

impl From<u64> for IntervalSpec {
    fn from(value: u64) -> Self {
        Self::Seconds(value)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TemplateVarScope {
    Resolver,
    SharedResolver,
    Step,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TemplateToken {
    Literal(String),
    Config(String),
    Secret(String),
    SecretFromConfig(String),
    Resolver {
        resolver_id: String,
        var_name: String,
    },
    SharedResolver {
        shared_id: String,
        var_name: String,
    },
    Step {
        step_id: String,
        var_name: String,
    },
}

const APPEARANCE_OVERRIDE_KEYS: &[&str] = &[
    "overrideBg",
    "overrideAccent",
    "overrideBorder",
    "overrideText",
    "overrideTrack",
];

pub fn is_valid_config_key(key: &str) -> bool {
    !key.is_empty()
        && key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '.')
}

pub fn is_valid_secret_key(key: &str) -> bool {
    !key.is_empty()
        && !key
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || c == '{' || c == '}')
}

pub fn contains_control_chars(value: &str) -> bool {
    value.chars().any(|c| matches!(c, '\r' | '\n' | '\0'))
}

pub fn is_secret_config_field(schema: &Value, key: &str) -> bool {
    schema
        .get("properties")
        .and_then(Value::as_object)
        .and_then(|props| props.get(key))
        .and_then(Value::as_object)
        .and_then(|spec| spec.get("format"))
        .and_then(Value::as_str)
        == Some("secret")
}

pub fn is_color_config_field(schema: &Value, key: &str) -> bool {
    let format = schema
        .get("properties")
        .and_then(Value::as_object)
        .and_then(|props| props.get(key))
        .and_then(Value::as_object)
        .and_then(|spec| spec.get("format"))
        .and_then(Value::as_str);
    format == Some("color") || APPEARANCE_OVERRIDE_KEYS.contains(&key)
}

/// Validates a CSS color string using the same safety boundary as the frontend renderer:
/// blocks `url(...)`, `expression(...)`, and CSS rule-breakout characters while allowing hex/rgb/hsl/var/named colors.
pub fn is_safe_css_color(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.contains("url(")
        || lower.contains("expression(")
        || trimmed.contains([';', '{', '}', '<', '>'])
        || contains_control_chars(trimmed)
    {
        return false;
    }

    if let Some(hex) = trimmed.strip_prefix('#') {
        return matches!(hex.len(), 3 | 4 | 6 | 8) && hex.chars().all(|c| c.is_ascii_hexdigit());
    }

    if (lower.starts_with("rgb(")
        || lower.starts_with("rgba(")
        || lower.starts_with("hsl(")
        || lower.starts_with("hsla("))
        && trimmed.ends_with(')')
    {
        return trimmed.chars().all(|c| {
            c.is_ascii_alphanumeric() || matches!(c, '(' | ')' | ',' | '.' | '%' | ' ' | '/' | '-')
        });
    }

    if lower.starts_with("var(--ph-") && trimmed.ends_with(')') {
        return trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '(' | ')' | '-' | '_'));
    }

    trimmed.chars().all(|c| c.is_ascii_alphabetic())
}

/// Parse a template string in a single pass into literal, `{{config:...}}`, `{{secret:...}}`,
/// and `{{secret:{{config:...}}}}` tokens.
pub fn parse_template_tokens(input: &str) -> Result<Vec<TemplateToken>, WidgetPkgError> {
    let mut tokens = Vec::new();
    let mut cursor = 0;

    while let Some(rel_start) = input[cursor..].find("{{") {
        let start = cursor + rel_start;
        if start > cursor {
            tokens.push(TemplateToken::Literal(input[cursor..start].to_string()));
        }

        let rest = &input[start..];
        if let Some(after_nested) = rest.strip_prefix("{{secret:{{config:") {
            let Some(end) = after_nested.find("}}}}") else {
                return Err(WidgetPkgError::InvalidManifest(
                    "unclosed nested {{secret:{{config:...}}}} template".into(),
                ));
            };
            let key = &after_nested[..end];
            if !is_valid_config_key(key) {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "invalid config key '{key}' inside nested secret template"
                )));
            }
            tokens.push(TemplateToken::SecretFromConfig(key.to_string()));
            cursor = start + "{{secret:{{config:".len() + end + 4;
        } else if let Some(after_secret) = rest.strip_prefix("{{secret:") {
            let Some(end) = after_secret.find("}}") else {
                return Err(WidgetPkgError::InvalidManifest(
                    "unclosed {{secret:...}} template".into(),
                ));
            };
            let key = &after_secret[..end];
            if key.contains("{{") || !is_valid_secret_key(key) {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "invalid secret key '{key}' in template"
                )));
            }
            tokens.push(TemplateToken::Secret(key.to_string()));
            cursor = start + "{{secret:".len() + end + 2;
        } else if let Some(after_config) = rest.strip_prefix("{{config:") {
            let Some(end) = after_config.find("}}") else {
                return Err(WidgetPkgError::InvalidManifest(
                    "unclosed {{config:...}} template".into(),
                ));
            };
            let key = &after_config[..end];
            if key.contains("{{") || !is_valid_config_key(key) {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "invalid config key '{key}' in template"
                )));
            }
            tokens.push(TemplateToken::Config(key.to_string()));
            cursor = start + "{{config:".len() + end + 2;
        } else if let Some(after_resolver) = rest.strip_prefix("{{resolver:") {
            let Some(end) = after_resolver.find("}}") else {
                return Err(WidgetPkgError::InvalidManifest(
                    "unclosed {{resolver:...}} template".into(),
                ));
            };
            let expr = &after_resolver[..end];
            if expr.contains("{{") {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "invalid resolver template '{expr}'"
                )));
            }
            let Some((resolver_id, var_name)) = expr.split_once('.') else {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "resolver template '{{{{resolver:{expr}}}}}' must use '<resolverId>.<varName>'"
                )));
            };
            if !is_valid_resolver_ident(resolver_id) || !is_valid_resolver_ident(var_name) {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "invalid resolver reference '{expr}' in template"
                )));
            }
            tokens.push(TemplateToken::Resolver {
                resolver_id: resolver_id.to_string(),
                var_name: var_name.to_string(),
            });
            cursor = start + "{{resolver:".len() + end + 2;
        } else if let Some(after_shared) = rest.strip_prefix("{{shared:") {
            let Some(end) = after_shared.find("}}") else {
                return Err(WidgetPkgError::InvalidManifest(
                    "unclosed {{shared:...}} template".into(),
                ));
            };
            let expr = &after_shared[..end];
            if expr.contains("{{") {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "invalid shared resolver template '{expr}'"
                )));
            }
            let Some((shared_id, var_name)) = expr.split_once('.') else {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "shared resolver template '{{{{shared:{expr}}}}}' must use '<sharedId>.<varName>'"
                )));
            };
            if !is_valid_resolver_ident(shared_id) || !is_valid_resolver_ident(var_name) {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "invalid shared resolver reference '{expr}' in template"
                )));
            }
            tokens.push(TemplateToken::SharedResolver {
                shared_id: shared_id.to_string(),
                var_name: var_name.to_string(),
            });
            cursor = start + "{{shared:".len() + end + 2;
        } else if let Some(after_step) = rest.strip_prefix("{{step.") {
            let Some(end) = after_step.find("}}") else {
                return Err(WidgetPkgError::InvalidManifest(
                    "unclosed {{step....}} template".into(),
                ));
            };
            let expr = &after_step[..end];
            if expr.contains("{{") {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "invalid step template '{expr}'"
                )));
            }
            let Some((step_id, var_name)) = expr.split_once('.') else {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "step template '{{{{step.{expr}}}}}' must use '<stepId>.<varName>'"
                )));
            };
            if !is_valid_resolver_ident(step_id) || !is_valid_resolver_ident(var_name) {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "invalid step reference '{expr}' in template"
                )));
            }
            tokens.push(TemplateToken::Step {
                step_id: step_id.to_string(),
                var_name: var_name.to_string(),
            });
            cursor = start + "{{step.".len() + end + 2;
        } else {
            tokens.push(TemplateToken::Literal("{{".to_string()));
            cursor = start + 2;
        }
    }

    if cursor < input.len() {
        tokens.push(TemplateToken::Literal(input[cursor..].to_string()));
    }

    Ok(tokens)
}

pub fn validate_single_config_template(input: &str) -> Result<String, WidgetPkgError> {
    let trimmed = input.trim();
    let tokens = parse_template_tokens(trimmed)?;
    if tokens.len() == 1 {
        if let TemplateToken::Config(key) = &tokens[0] {
            return Ok(key.clone());
        }
    }
    Err(WidgetPkgError::InvalidManifest(format!(
        "expected a single {{{{config:<key>}}}} placeholder, got '{input}'"
    )))
}

/// Validate a declarative `intervalSec` (`Seconds` >= 1 or non-secret `{{config:<key>}}` template).
pub fn validate_source_interval_spec(
    schema: &Value,
    source_id: &str,
    interval: &IntervalSpec,
) -> Result<(), WidgetPkgError> {
    match interval {
        IntervalSpec::Seconds(sec) => {
            if *sec == 0 {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "source '{source_id}' intervalSec must be >= 1"
                )));
            }
            Ok(())
        }
        IntervalSpec::Template(raw) => {
            let key = validate_single_config_template(raw)?;
            if is_secret_config_field(schema, &key) {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "source '{source_id}' intervalSec cannot reference secret field '{key}'"
                )));
            }
            Ok(())
        }
    }
}

/// Statically validate that a URL (optionally containing `{{config:...}}` in path or query)
/// preserves a fixed scheme and authority declared in `permissions.network`, and never injects secrets into URLs.
pub fn validate_url_template_against_permissions(
    raw_url: &str,
    permissions: &WidgetPermissions,
) -> Result<(), WidgetPkgError> {
    if contains_control_chars(raw_url) {
        return Err(WidgetPkgError::InvalidManifest(
            "URL contains forbidden control characters".into(),
        ));
    }

    let Some(scheme_sep) = raw_url.find("://") else {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "invalid URL '{raw_url}'"
        )));
    };
    let scheme_part = &raw_url[..scheme_sep];
    if scheme_part.contains("{{") || scheme_part.contains("}}") {
        return Err(WidgetPkgError::NetworkPermissionDenied(
            "templates are forbidden in URL scheme".into(),
        ));
    }

    let after_scheme = &raw_url[scheme_sep + 3..];
    let authority_end = after_scheme
        .find(['/', '?', '#'])
        .unwrap_or(after_scheme.len());
    let authority_part = &after_scheme[..authority_end];
    if authority_part.contains("{{")
        || authority_part.contains("}}")
        || authority_part.contains('\\')
    {
        return Err(WidgetPkgError::NetworkPermissionDenied(
            "templates are forbidden in URL host, port, or authority; only path and query may be templated".into(),
        ));
    }

    let tokens = parse_template_tokens(raw_url)?;
    for tok in tokens {
        if matches!(
            tok,
            TemplateToken::Secret(_) | TemplateToken::SecretFromConfig(_)
        ) {
            return Err(WidgetPkgError::NetworkPermissionDenied(
                "{{secret:...}} templates are forbidden in URLs; inject secrets via HTTP headers only".into(),
            ));
        }
    }

    crate::validate_url_against_permissions(raw_url, permissions)
}

pub fn validate_config_schema_definition(schema: &Value) -> Result<(), WidgetPkgError> {
    match schema {
        Value::Null => Ok(()),
        Value::Object(map) => {
            if let Some(props) = map.get("properties") {
                if !props.is_object() {
                    return Err(WidgetPkgError::InvalidManifest(
                        "configSchema.properties must be an object".into(),
                    ));
                }
            }
            if let Some(req) = map.get("required") {
                let Some(arr) = req.as_array() else {
                    return Err(WidgetPkgError::InvalidManifest(
                        "configSchema.required must be an array of strings".into(),
                    ));
                };
                for item in arr {
                    if item.as_str().map(str::trim).is_none_or(str::is_empty) {
                        return Err(WidgetPkgError::InvalidManifest(
                            "configSchema.required entries must be non-empty strings".into(),
                        ));
                    }
                }
            }
            Ok(())
        }
        _ => Err(WidgetPkgError::InvalidManifest(
            "configSchema must be an object or null".into(),
        )),
    }
}

/// Merge `configSchema.properties[*].default` with persisted user config values.
pub fn resolve_effective_config(schema: &Value, saved: Option<&Value>) -> Map<String, Value> {
    let mut resolved = Map::new();

    if let Some(props) = schema.get("properties").and_then(Value::as_object) {
        for (key, raw_field) in props {
            if let Some(def) = raw_field.as_object().and_then(|f| f.get("default")) {
                if !def.is_null() {
                    resolved.insert(key.clone(), def.clone());
                }
            }
        }
    }

    if let Some(Value::Object(saved_map)) = saved {
        for (key, val) in saved_map {
            if !val.is_null() {
                resolved.insert(key.clone(), val.clone());
            }
        }
    }

    resolved
}

fn is_value_present_for_field(
    val: Option<&Value>,
    field_spec: Option<&Map<String, Value>>,
) -> bool {
    let Some(v) = val else {
        return false;
    };
    if v.is_null() {
        return false;
    }

    let declared_type = field_spec
        .and_then(|s| s.get("type"))
        .and_then(Value::as_str);

    match v {
        Value::String(s) => !s.trim().is_empty(),
        Value::Number(n) => n.as_f64().is_some_and(f64::is_finite),
        Value::Bool(_) => {
            declared_type != Some("string")
                && declared_type != Some("number")
                && declared_type != Some("integer")
        }
        Value::Array(arr) => !arr.is_empty(),
        Value::Object(obj) => !obj.is_empty(),
        Value::Null => false,
    }
}

/// Return all keys in `configSchema.required` that are missing or empty in `effective`.
pub fn missing_required_config_keys(schema: &Value, effective: &Map<String, Value>) -> Vec<String> {
    let Some(req) = schema.get("required").and_then(Value::as_array) else {
        return Vec::new();
    };
    let props = schema.get("properties").and_then(Value::as_object);
    let mut missing = Vec::new();
    let mut seen = HashSet::new();

    for item in req {
        let Some(key) = item.as_str() else {
            continue;
        };
        if !seen.insert(key.to_string()) {
            continue;
        }
        let field_spec = props.and_then(|p| p.get(key)).and_then(Value::as_object);
        if !is_value_present_for_field(effective.get(key), field_spec) {
            missing.push(key.to_string());
        }
    }

    missing
}

/// Validate a user-submitted config payload against `configSchema` (`required`, `enum`,
/// `minimum`/`maximum`, integer constraints, safe CSS `color`, and `secret` key names).
pub fn validate_config_values(
    schema: &Value,
    config: &Value,
) -> Result<Map<String, Value>, WidgetPkgError> {
    let Value::Object(input_map) = config else {
        return Err(WidgetPkgError::InvalidManifest(
            "widget config must be a JSON object".into(),
        ));
    };

    let effective = resolve_effective_config(schema, Some(config));
    let missing = missing_required_config_keys(schema, &effective);
    if !missing.is_empty() {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "missing required config field(s): {}",
            missing.join(", ")
        )));
    }

    let props = schema.get("properties").and_then(Value::as_object);
    let required_set: HashSet<&str> = schema
        .get("required")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();

    let mut normalized = input_map.clone();
    if let Some(props_map) = props {
        for (key, raw_spec) in props_map {
            let Some(spec) = raw_spec.as_object() else {
                continue;
            };
            let Some(val) = effective.get(key) else {
                continue;
            };

            if let Some(enum_vals) = spec.get("enum").and_then(Value::as_array) {
                if !enum_vals.iter().any(|candidate| candidate == val) {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "config field '{key}' must match one of the declared enum options"
                    )));
                }
            }

            let field_type = spec.get("type").and_then(Value::as_str);
            if matches!(field_type, Some("number" | "integer")) {
                let Some(num) = val.as_f64().filter(|n| n.is_finite()) else {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "config field '{key}' must be a finite number"
                    )));
                };
                if field_type == Some("integer") && num.fract() != 0.0 {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "config field '{key}' must be an integer"
                    )));
                }
                if let Some(min) = spec.get("minimum").and_then(Value::as_f64) {
                    if num < min {
                        return Err(WidgetPkgError::InvalidManifest(format!(
                            "config field '{key}' must be >= {min}"
                        )));
                    }
                }
                if let Some(max) = spec.get("maximum").and_then(Value::as_f64) {
                    if num > max {
                        return Err(WidgetPkgError::InvalidManifest(format!(
                            "config field '{key}' must be <= {max}"
                        )));
                    }
                }
            }

            if is_secret_config_field(schema, key) {
                let Some(secret_name) = val.as_str() else {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "secret config field '{key}' must be a secret key name string"
                    )));
                };
                let trimmed = secret_name.trim();
                if trimmed.is_empty() {
                    if required_set.contains(key.as_str()) {
                        return Err(WidgetPkgError::InvalidManifest(format!(
                            "secret config field '{key}' cannot be empty"
                        )));
                    }
                } else if !is_valid_secret_key(trimmed) {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "secret config field '{key}' contains invalid secret key name"
                    )));
                }
                if input_map.contains_key(key) {
                    normalized.insert(key.clone(), Value::String(trimmed.to_string()));
                }
            } else if is_color_config_field(schema, key) {
                if let Some(color) = val.as_str() {
                    let trimmed = color.trim();
                    if !trimmed.is_empty() && !is_safe_css_color(trimmed) {
                        return Err(WidgetPkgError::InvalidManifest(format!(
                            "color config field '{key}' contains unsafe or invalid CSS color"
                        )));
                    }
                    if input_map.contains_key(key) {
                        normalized.insert(key.clone(), Value::String(trimmed.to_string()));
                    }
                }
            }
        }
    }

    Ok(normalized)
}

fn format_scalar_config_value(key: &str, val: &Value) -> Result<String, WidgetPkgError> {
    let text = match val {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Null => {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "missing config value for '{key}'"
            )));
        }
        Value::Array(_) | Value::Object(_) => {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "config value for '{key}' must be a scalar string, number, or boolean"
            )));
        }
    };
    if contains_control_chars(&text) {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "config value for '{key}' contains forbidden control characters"
        )));
    }
    Ok(text)
}

/// Resolve a `DataSourceSpec.interval_sec` (`Seconds` or `{{config:<key>}}`) into seconds >= 1.
pub fn resolve_source_interval_sec(
    interval: &IntervalSpec,
    schema: &Value,
    effective: &Map<String, Value>,
) -> Result<u64, WidgetPkgError> {
    match interval {
        IntervalSpec::Seconds(sec) => {
            if *sec == 0 {
                return Err(WidgetPkgError::InvalidManifest(
                    "intervalSec must be >= 1".into(),
                ));
            }
            Ok(*sec)
        }
        IntervalSpec::Template(raw) => {
            let key = validate_single_config_template(raw)?;
            if is_secret_config_field(schema, &key) {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "secret config field '{key}' cannot be used in intervalSec"
                )));
            }
            let val = effective.get(&key).ok_or_else(|| {
                WidgetPkgError::InvalidManifest(format!(
                    "missing config value for intervalSec key '{key}'"
                ))
            })?;
            let secs = match val {
                Value::Number(n) => n.as_u64().or_else(|| {
                    n.as_f64()
                        .filter(|f| f.is_finite() && *f >= 1.0 && f.fract() == 0.0)
                        .map(|f| f as u64)
                }),
                Value::String(s) => s.trim().parse::<u64>().ok(),
                _ => None,
            }
            .ok_or_else(|| {
                WidgetPkgError::InvalidManifest(format!(
                    "config value for '{key}' must be an integer >= 1"
                ))
            })?;
            if secs == 0 {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "intervalSec key '{key}' must resolve to >= 1"
                )));
            }
            Ok(secs)
        }
    }
}

/// Resolve a templated HTTP source/action/step URL in a single pass using config and optional
/// non-sensitive resolver/shared/step variables, verifying scheme/authority preservation and network allowlist.
///
/// The `lookup_var` callback receives `(scope_kind, scope_id, var_name)` and returns `Option<(value, sensitive)>`.
/// Any variable marked `sensitive == true` is strictly rejected from URL interpolation at runtime.
pub fn resolve_source_url_with_vars<F>(
    template: &str,
    permissions: &WidgetPermissions,
    schema: &Value,
    effective: &Map<String, Value>,
    lookup_var: F,
) -> Result<String, WidgetPkgError>
where
    F: Fn(TemplateVarScope, &str, &str) -> Option<(String, bool)>,
{
    validate_url_template_against_permissions(template, permissions)?;
    let expected = Url::parse(template)
        .map_err(|e| WidgetPkgError::InvalidManifest(format!("invalid URL '{template}': {e}")))?;

    let tokens = parse_template_tokens(template)?;
    let mut out = String::with_capacity(template.len());
    for tok in tokens {
        match tok {
            TemplateToken::Literal(lit) => out.push_str(&lit),
            TemplateToken::Config(key) => {
                if is_secret_config_field(schema, &key) {
                    return Err(WidgetPkgError::NetworkPermissionDenied(format!(
                        "secret config field '{key}' cannot be interpolated into URL; use HTTP headers instead"
                    )));
                }
                let val = effective.get(&key).ok_or_else(|| {
                    WidgetPkgError::InvalidManifest(format!(
                        "missing config value for URL placeholder '{key}'"
                    ))
                })?;
                let rendered = format_scalar_config_value(&key, val)?;
                out.push_str(&rendered);
            }
            TemplateToken::Secret(_) | TemplateToken::SecretFromConfig(_) => {
                return Err(WidgetPkgError::NetworkPermissionDenied(
                    "{{secret:...}} templates are forbidden in URLs".into(),
                ));
            }
            TemplateToken::Resolver {
                resolver_id,
                var_name,
            } => {
                let Some((val, sensitive)) =
                    lookup_var(TemplateVarScope::Resolver, &resolver_id, &var_name)
                else {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "unresolved resolver variable '{resolver_id}.{var_name}' in URL"
                    )));
                };
                if sensitive {
                    return Err(WidgetPkgError::NetworkPermissionDenied(format!(
                        "sensitive resolver variable '{resolver_id}.{var_name}' cannot be interpolated into URL; inject in headers or body only"
                    )));
                }
                if contains_control_chars(&val) {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "resolver variable '{resolver_id}.{var_name}' contains forbidden control characters"
                    )));
                }
                out.push_str(&val);
            }
            TemplateToken::SharedResolver {
                shared_id,
                var_name,
            } => {
                let Some((val, sensitive)) =
                    lookup_var(TemplateVarScope::SharedResolver, &shared_id, &var_name)
                else {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "unresolved shared resolver variable '{shared_id}.{var_name}' in URL"
                    )));
                };
                if sensitive {
                    return Err(WidgetPkgError::NetworkPermissionDenied(format!(
                        "sensitive shared resolver variable '{shared_id}.{var_name}' cannot be interpolated into URL; inject in headers or body only"
                    )));
                }
                if contains_control_chars(&val) {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "shared resolver variable '{shared_id}.{var_name}' contains forbidden control characters"
                    )));
                }
                out.push_str(&val);
            }
            TemplateToken::Step { step_id, var_name } => {
                let Some((val, sensitive)) =
                    lookup_var(TemplateVarScope::Step, &step_id, &var_name)
                else {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "unresolved step variable '{step_id}.{var_name}' in URL"
                    )));
                };
                if sensitive {
                    return Err(WidgetPkgError::NetworkPermissionDenied(format!(
                        "sensitive step variable '{step_id}.{var_name}' cannot be interpolated into URL; inject in headers or body only"
                    )));
                }
                if contains_control_chars(&val) {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "step variable '{step_id}.{var_name}' contains forbidden control characters"
                    )));
                }
                out.push_str(&val);
            }
        }
    }

    let resolved = Url::parse(&out)
        .map_err(|e| WidgetPkgError::InvalidManifest(format!("invalid resolved URL: {e}")))?;

    if resolved.scheme() != expected.scheme()
        || resolved.host_str() != expected.host_str()
        || resolved.port() != expected.port()
        || resolved.username() != expected.username()
        || resolved.password() != expected.password()
    {
        return Err(WidgetPkgError::NetworkPermissionDenied(
            "template substitution attempted to alter URL scheme, authority, host, or port".into(),
        ));
    }

    crate::validate_url_against_permissions(&out, permissions)?;
    Ok(out)
}

/// Resolve a templated HTTP source/action URL in a single pass and verify that the
/// resulting scheme, authority, host, port, and userinfo match the declared template
/// and `permissions.network` whitelist.
pub fn resolve_source_url(
    template: &str,
    permissions: &WidgetPermissions,
    schema: &Value,
    effective: &Map<String, Value>,
) -> Result<String, WidgetPkgError> {
    resolve_source_url_with_vars(template, permissions, schema, effective, |_, _, _| None)
}

/// Resolve `local_command.args` using single-pass substitution with optional non-sensitive
/// resolver/shared/step variables. Rejects secrets, sensitive vars, control chars, and empty standalone args.
pub fn resolve_command_args_with_vars<F>(
    args: &[String],
    schema: &Value,
    effective: &Map<String, Value>,
    lookup_var: F,
) -> Result<Vec<String>, WidgetPkgError>
where
    F: Fn(TemplateVarScope, &str, &str) -> Option<(String, bool)>,
{
    let mut resolved = Vec::with_capacity(args.len());
    for arg in args {
        let tokens = parse_template_tokens(arg)?;
        let is_single_var_arg = tokens.len() == 1
            && matches!(
                &tokens[0],
                TemplateToken::Config(_)
                    | TemplateToken::Resolver { .. }
                    | TemplateToken::SharedResolver { .. }
                    | TemplateToken::Step { .. }
            );
        let mut out = String::with_capacity(arg.len());
        for tok in tokens {
            match tok {
                TemplateToken::Literal(lit) => out.push_str(&lit),
                TemplateToken::Config(key) => {
                    if is_secret_config_field(schema, &key) {
                        return Err(WidgetPkgError::CommandPermissionDenied(format!(
                            "secret config field '{key}' cannot be passed in local_command.args"
                        )));
                    }
                    let val = effective.get(&key).ok_or_else(|| {
                        WidgetPkgError::InvalidManifest(format!(
                            "missing config value for command arg key '{key}'"
                        ))
                    })?;
                    let text = format_scalar_config_value(&key, val)?;
                    out.push_str(&text);
                }
                TemplateToken::Secret(_) | TemplateToken::SecretFromConfig(_) => {
                    return Err(WidgetPkgError::CommandPermissionDenied(
                        "{{secret:...}} templates are forbidden in local_command.args".into(),
                    ));
                }
                TemplateToken::Resolver {
                    resolver_id,
                    var_name,
                } => {
                    let Some((val, sensitive)) =
                        lookup_var(TemplateVarScope::Resolver, &resolver_id, &var_name)
                    else {
                        return Err(WidgetPkgError::CommandPermissionDenied(format!(
                            "unresolved resolver variable '{resolver_id}.{var_name}' in local_command.args"
                        )));
                    };
                    if sensitive {
                        return Err(WidgetPkgError::CommandPermissionDenied(format!(
                            "sensitive resolver variable '{resolver_id}.{var_name}' cannot be passed in local_command.args"
                        )));
                    }
                    if contains_control_chars(&val) {
                        return Err(WidgetPkgError::CommandPermissionDenied(format!(
                            "resolver variable '{resolver_id}.{var_name}' contains control characters"
                        )));
                    }
                    out.push_str(&val);
                }
                TemplateToken::SharedResolver {
                    shared_id,
                    var_name,
                } => {
                    let Some((val, sensitive)) =
                        lookup_var(TemplateVarScope::SharedResolver, &shared_id, &var_name)
                    else {
                        return Err(WidgetPkgError::CommandPermissionDenied(format!(
                            "unresolved shared resolver variable '{shared_id}.{var_name}' in local_command.args"
                        )));
                    };
                    if sensitive {
                        return Err(WidgetPkgError::CommandPermissionDenied(format!(
                            "sensitive shared resolver variable '{shared_id}.{var_name}' cannot be passed in local_command.args"
                        )));
                    }
                    if contains_control_chars(&val) {
                        return Err(WidgetPkgError::CommandPermissionDenied(format!(
                            "shared resolver variable '{shared_id}.{var_name}' contains control characters"
                        )));
                    }
                    out.push_str(&val);
                }
                TemplateToken::Step { step_id, var_name } => {
                    let Some((val, sensitive)) =
                        lookup_var(TemplateVarScope::Step, &step_id, &var_name)
                    else {
                        return Err(WidgetPkgError::CommandPermissionDenied(format!(
                            "unresolved step variable '{step_id}.{var_name}' in local_command.args"
                        )));
                    };
                    if sensitive {
                        return Err(WidgetPkgError::CommandPermissionDenied(format!(
                            "sensitive step variable '{step_id}.{var_name}' cannot be passed in local_command.args"
                        )));
                    }
                    if contains_control_chars(&val) {
                        return Err(WidgetPkgError::CommandPermissionDenied(format!(
                            "step variable '{step_id}.{var_name}' contains control characters"
                        )));
                    }
                    out.push_str(&val);
                }
            }
        }
        if is_single_var_arg && out.trim().is_empty() {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "command arg template '{arg}' resolved to empty string"
            )));
        }
        resolved.push(out);
    }
    Ok(resolved)
}

/// Resolve `local_command.args` using single-pass `{{config:<key>}}` substitution.
/// Rejects `format: "secret"`, `{{secret:...}}`, control characters, and empty standalone args.
pub fn resolve_command_args(
    args: &[String],
    schema: &Value,
    effective: &Map<String, Value>,
) -> Result<Vec<String>, WidgetPkgError> {
    resolve_command_args_with_vars(args, schema, effective, |_, _, _| None)
}

/// Parse a `hub_analytics` window scalar value into bounded hours (`1..=2160`).
/// Supports integers, numeric strings, and explicit unit shorthands like `"24h"`, `"7d"`, `"30d"`.
pub fn parse_hub_analytics_window_value(
    val: &Value,
    default_unit_days: bool,
) -> Result<u64, WidgetPkgError> {
    use crate::sources::{
        MAX_HUB_ANALYTICS_WINDOW_DAYS, MAX_HUB_ANALYTICS_WINDOW_HOURS,
        MIN_HUB_ANALYTICS_WINDOW_HOURS,
    };

    let hours = match val {
        Value::Number(n) => {
            let raw = n
                .as_u64()
                .or_else(|| {
                    n.as_f64()
                        .filter(|f| f.is_finite() && *f >= 0.0 && f.fract() == 0.0)
                        .map(|f| f as u64)
                })
                .ok_or_else(|| {
                    WidgetPkgError::InvalidManifest(
                        "hub_analytics window value must be a positive integer".into(),
                    )
                })?;
            if default_unit_days {
                if raw == 0 || raw > MAX_HUB_ANALYTICS_WINDOW_DAYS {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "hub_analytics windowDays must be between 1 and {MAX_HUB_ANALYTICS_WINDOW_DAYS}"
                    )));
                }
                raw.saturating_mul(24)
            } else {
                raw
            }
        }
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() || contains_control_chars(trimmed) {
                return Err(WidgetPkgError::InvalidManifest(
                    "hub_analytics window value cannot be empty".into(),
                ));
            }
            let lower = trimmed.to_ascii_lowercase();
            if let Some(num_part) = lower.strip_suffix('h') {
                num_part.trim().parse::<u64>().map_err(|_| {
                    WidgetPkgError::InvalidManifest(format!(
                        "invalid hub_analytics hour window '{trimmed}'"
                    ))
                })?
            } else if let Some(num_part) = lower.strip_suffix('d') {
                let days = num_part.trim().parse::<u64>().map_err(|_| {
                    WidgetPkgError::InvalidManifest(format!(
                        "invalid hub_analytics day window '{trimmed}'"
                    ))
                })?;
                if days == 0 || days > MAX_HUB_ANALYTICS_WINDOW_DAYS {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "hub_analytics windowDays must be between 1 and {MAX_HUB_ANALYTICS_WINDOW_DAYS}"
                    )));
                }
                days.saturating_mul(24)
            } else {
                let raw = lower.parse::<u64>().map_err(|_| {
                    WidgetPkgError::InvalidManifest(format!(
                        "invalid hub_analytics window '{trimmed}' (expected positive integer or '<N>h'/'<N>d')"
                    ))
                })?;
                if default_unit_days {
                    if raw == 0 || raw > MAX_HUB_ANALYTICS_WINDOW_DAYS {
                        return Err(WidgetPkgError::InvalidManifest(format!(
                            "hub_analytics windowDays must be between 1 and {MAX_HUB_ANALYTICS_WINDOW_DAYS}"
                        )));
                    }
                    raw.saturating_mul(24)
                } else {
                    raw
                }
            }
        }
        _ => {
            return Err(WidgetPkgError::InvalidManifest(
                "hub_analytics window value must be a positive integer or duration string".into(),
            ));
        }
    };

    if !(MIN_HUB_ANALYTICS_WINDOW_HOURS..=MAX_HUB_ANALYTICS_WINDOW_HOURS).contains(&hours) {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "hub_analytics windowHours must be between {MIN_HUB_ANALYTICS_WINDOW_HOURS} and {MAX_HUB_ANALYTICS_WINDOW_HOURS}"
        )));
    }
    Ok(hours)
}

/// Resolve the effective `windowHours` for a `hub_analytics` data source, defaulting to 7 days (168h).
pub fn resolve_hub_analytics_window_hours(
    src: &DataSourceSpec,
    schema: &Value,
    effective: &Map<String, Value>,
) -> Result<u64, WidgetPkgError> {
    use crate::sources::{
        DEFAULT_HUB_ANALYTICS_WINDOW_HOURS, MAX_HUB_ANALYTICS_WINDOW_DAYS,
        MAX_HUB_ANALYTICS_WINDOW_HOURS, MIN_HUB_ANALYTICS_WINDOW_HOURS,
    };

    if src.window_hours.is_some() && src.window_days.is_some() {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "hub_analytics source '{}' cannot specify both 'windowHours' and 'windowDays'",
            src.id
        )));
    }

    let (spec, default_unit_days) = match (&src.window_hours, &src.window_days) {
        (Some(spec), None) => (spec, false),
        (None, Some(spec)) => (spec, true),
        (None, None) => return Ok(DEFAULT_HUB_ANALYTICS_WINDOW_HOURS),
        (Some(_), Some(_)) => unreachable!(),
    };

    match spec {
        WindowSpec::Number(raw) => {
            let hours = if default_unit_days {
                if *raw == 0 || *raw > MAX_HUB_ANALYTICS_WINDOW_DAYS {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "hub_analytics source '{}' windowDays must be between 1 and {MAX_HUB_ANALYTICS_WINDOW_DAYS}",
                        src.id
                    )));
                }
                raw.saturating_mul(24)
            } else {
                *raw
            };
            if !(MIN_HUB_ANALYTICS_WINDOW_HOURS..=MAX_HUB_ANALYTICS_WINDOW_HOURS).contains(&hours) {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "hub_analytics source '{}' windowHours must be between {MIN_HUB_ANALYTICS_WINDOW_HOURS} and {MAX_HUB_ANALYTICS_WINDOW_HOURS}",
                    src.id
                )));
            }
            Ok(hours)
        }
        WindowSpec::Template(raw) => {
            let key = validate_single_config_template(raw)?;
            if is_secret_config_field(schema, &key) {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "secret config field '{key}' cannot be used in hub_analytics window"
                )));
            }
            let Some(val) = effective.get(&key) else {
                return Ok(DEFAULT_HUB_ANALYTICS_WINDOW_HOURS);
            };
            parse_hub_analytics_window_value(val, default_unit_days)
        }
    }
}

/// Resolve the optional `canvasId` filter for a `hub_analytics` data source (`None` = all canvases).
pub fn resolve_hub_analytics_canvas_id(
    src: &DataSourceSpec,
    schema: &Value,
    effective: &Map<String, Value>,
) -> Result<Option<String>, WidgetPkgError> {
    let Some(raw) = src.canvas_id.as_deref() else {
        return Ok(None);
    };
    if contains_control_chars(raw) {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "hub_analytics source '{}' canvasId contains forbidden control characters",
            src.id
        )));
    }
    let tokens = parse_template_tokens(raw)?;
    let mut out = String::with_capacity(raw.len());
    for tok in tokens {
        match tok {
            TemplateToken::Literal(lit) => out.push_str(&lit),
            TemplateToken::Config(key) => {
                if is_secret_config_field(schema, &key) {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "secret config field '{key}' cannot be used in hub_analytics canvasId"
                    )));
                }
                if let Some(val) = effective.get(&key) {
                    out.push_str(&format_scalar_config_value(&key, val)?);
                }
            }
            TemplateToken::Secret(_) | TemplateToken::SecretFromConfig(_) => {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "hub_analytics source '{}' canvasId cannot reference {{{{secret:...}}}}",
                    src.id
                )));
            }
            TemplateToken::Resolver { .. }
            | TemplateToken::SharedResolver { .. }
            | TemplateToken::Step { .. } => {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "hub_analytics source '{}' canvasId cannot reference resolver or step placeholders",
                    src.id
                )));
            }
        }
    }
    let trimmed = out.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("all") || trimmed == "*" {
        Ok(None)
    } else {
        Ok(Some(trimmed.to_string()))
    }
}

/// Collect all config keys referenced by a `DataSourceSpec` (`url`, `headers`, `args`, `body`,
/// `intervalSec`, `windowHours`, `windowDays`, `canvasId`) while validating template syntax.
pub fn collect_source_config_keys(src: &DataSourceSpec) -> Result<Vec<String>, WidgetPkgError> {
    let mut keys = Vec::new();
    let mut push_unique = |k: String| {
        if !keys.contains(&k) {
            keys.push(k);
        }
    };

    if let IntervalSpec::Template(raw) = &src.interval_sec {
        push_unique(validate_single_config_template(raw)?);
    }

    if let Some(WindowSpec::Template(raw)) = &src.window_hours {
        push_unique(validate_single_config_template(raw)?);
    }

    if let Some(WindowSpec::Template(raw)) = &src.window_days {
        push_unique(validate_single_config_template(raw)?);
    }

    if let Some(raw_canvas) = &src.canvas_id {
        for tok in parse_template_tokens(raw_canvas)? {
            if let TemplateToken::Config(k) = tok {
                push_unique(k);
            }
        }
    }

    for tok in parse_template_tokens(&src.url)? {
        if let TemplateToken::Config(k) = tok {
            push_unique(k);
        }
    }

    for val in src.headers.values() {
        for tok in parse_template_tokens(val)? {
            match tok {
                TemplateToken::Config(k) | TemplateToken::SecretFromConfig(k) => push_unique(k),
                _ => {}
            }
        }
    }

    for arg in &src.args {
        for tok in parse_template_tokens(arg)? {
            if let TemplateToken::Config(k) = tok {
                push_unique(k);
            }
        }
    }

    if let Some(body) = &src.body {
        collect_value_config_keys(body, &mut keys)?;
    }

    Ok(keys)
}
