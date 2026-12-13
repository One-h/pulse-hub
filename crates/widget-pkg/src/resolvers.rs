use crate::config::{
    contains_control_chars, is_secret_config_field, parse_template_tokens,
    validate_url_template_against_permissions, TemplateToken,
};
use crate::error::WidgetPkgError;
use crate::manifest::{validate_permissions, WidgetPermissions};
use crate::package::WidgetPackage;
use crate::sources::{validate_local_command, MAX_LOCAL_COMMAND_TIMEOUT_SEC};
use hub_contracts::validation::is_cloud_metadata_host;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

/// Maximum number of resolvers declared on a single widget.
pub const MAX_RESOLVERS_PER_WIDGET: usize = 16;
/// Maximum number of serial steps allowed inside a single resolver.
pub const MAX_RESOLVER_STEPS: usize = 5;
/// Maximum number of extracted variables allowed per resolver step.
pub const MAX_RESOLVER_EXTRACT_ITEMS: usize = 16;
/// Default in-memory cache TTL (seconds) when neither `cacheTtlSec` nor `ttlFrom` specifies one.
pub const DEFAULT_RESOLVER_CACHE_TTL_SEC: u64 = 300;
/// Default consecutive failure threshold before a resolver opens its circuit breaker.
pub const DEFAULT_RESOLVER_FAILURE_THRESHOLD: u32 = 2;

const DANGEROUS_PATH_SEGMENTS: &[&str] = &["__proto__", "constructor", "prototype"];

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum HttpContentType {
    #[default]
    Json,
    Form,
    Raw,
}

impl HttpContentType {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Json => "json",
            Self::Form => "form",
            Self::Raw => "raw",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ResolverStepKind {
    Http,
    LocalCommand,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ResolverExtractSource {
    Json,
    Header,
    Cookie,
    Stdout,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ResolverExtractSpec {
    pub name: String,
    pub from: ResolverExtractSource,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cookie_name: Option<String>,
    #[serde(default = "crate::default_true")]
    pub sensitive: bool,
}

fn default_get() -> String {
    "GET".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ResolverStepSpec {
    pub id: String,
    #[serde(rename = "type")]
    pub step_type: ResolverStepKind,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub url: String,
    #[serde(default = "default_get")]
    pub method: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content_type: Option<HttpContentType>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub headers: HashMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub args: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeout_sec: Option<u64>,
    #[serde(default)]
    pub extract: Vec<ResolverExtractSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ttl_from: Option<String>,
}

impl Default for ResolverStepSpec {
    fn default() -> Self {
        Self {
            id: String::new(),
            step_type: ResolverStepKind::Http,
            url: String::new(),
            method: default_get(),
            content_type: None,
            headers: HashMap::new(),
            body: None,
            command: None,
            args: Vec::new(),
            timeout_sec: None,
            extract: Vec::new(),
            ttl_from: None,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ResolverSpec {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default)]
    pub steps: Vec<ResolverStepSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_ttl_sec: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ttl_from: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh_skew_sec: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure_threshold: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JsonPathEqualsCondition {
    pub path: String,
    pub value: Value,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ResolverInvalidationRule {
    pub resolver_id: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub statuses: Vec<u16>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub json_equals: Vec<JsonPathEqualsCondition>,
}

/// Workspace-level named shared resolver definition persisted in SQLite (`shared_resolvers`)
/// and decoupled from any individual card's lifecycle.
#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SharedResolverSpec {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default)]
    pub steps: Vec<ResolverStepSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_ttl_sec: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ttl_from: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh_skew_sec: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure_threshold: Option<u32>,
    #[serde(default)]
    pub allowed_target_hosts: Vec<String>,
    #[serde(default)]
    pub permissions: WidgetPermissions,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

/// Non-sensitive runtime cache and circuit-breaker snapshot for a workspace shared resolver.
#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SharedResolverRuntimeStatus {
    pub cached: bool,
    pub consecutive_failures: u32,
    pub circuit_open: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cached_expires_in_sec: Option<u64>,
}

/// Workspace shared resolver record enriched with live runtime status and referencing cards.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SharedResolverSummary {
    pub spec: SharedResolverSpec,
    pub status: SharedResolverRuntimeStatus,
    #[serde(default)]
    pub has_sensitive_vars: bool,
    #[serde(default)]
    pub exported_var_names: Vec<String>,
    #[serde(default)]
    pub referenced_widget_ids: Vec<String>,
    #[serde(default)]
    pub referenced_widget_count: usize,
}

/// Single extracted variable preview returned by `test_shared_resolver`.
/// Variables with `sensitive == true` NEVER carry plaintext characters.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SharedResolverTestVarPreview {
    pub name: String,
    pub sensitive: bool,
    pub preview: String,
}

/// Redacted test execution result for a workspace shared resolver.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SharedResolverTestResult {
    pub ok: bool,
    pub resolver_id: String,
    pub elapsed_ms: u64,
    #[serde(default)]
    pub vars: Vec<SharedResolverTestVarPreview>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub status: SharedResolverRuntimeStatus,
}

/// Result returned when promoting a card's private resolver to a workspace shared resolver.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PromoteWidgetResolverResult {
    pub shared_resolver: SharedResolverSummary,
    pub updated_widget: WidgetPackage,
}

/// Parse an `invalidateOn` rule's `resolverId`, recognizing optional `"shared:<id>"` prefix.
pub fn parse_invalidation_target(raw: &str) -> (&str, bool) {
    if let Some(rest) = raw.strip_prefix("shared:") {
        (rest, true)
    } else {
        (raw, false)
    }
}

/// Validate a shared resolver's `allowedTargetHosts` list (exact hosts only, no wildcards,
/// no control/whitespace chars, no scheme/path, and cloud metadata IP strictly blocked).
pub fn validate_allowed_target_hosts(
    hosts: &[String],
    context: &str,
) -> Result<(), WidgetPkgError> {
    for entry in hosts {
        if entry.trim().is_empty()
            || entry != entry.trim()
            || entry.contains('*')
            || entry.contains("{{")
            || entry.contains("}}")
            || entry.contains("://")
            || entry.contains('/')
            || contains_control_chars(entry)
            || entry.chars().any(char::is_whitespace)
        {
            return Err(WidgetPkgError::NetworkPermissionDenied(format!(
                "{context} contains invalid or wildcard allowedTargetHosts entry '{entry}'"
            )));
        }
        let host_part = entry.split(':').next().unwrap_or(entry);
        if is_cloud_metadata_host(host_part) {
            return Err(WidgetPkgError::BlockedCloudMetadata(entry.clone()));
        }
    }
    Ok(())
}

impl SharedResolverSpec {
    /// Returns true if any step extracts a variable with `sensitive == true`.
    pub fn has_sensitive_vars(&self) -> bool {
        self.steps
            .iter()
            .any(|step| step.extract.iter().any(|ex| ex.sensitive))
    }

    /// Return deterministic sorted unique names of all variables exported by this shared resolver.
    pub fn exported_var_names(&self) -> Vec<String> {
        let mut names = Vec::new();
        for step in &self.steps {
            for ex in &step.extract {
                if !names.contains(&ex.name) {
                    names.push(ex.name.clone());
                }
            }
        }
        names
    }

    /// Collect all `{{secret:...}}` key names referenced across all steps of this shared resolver.
    pub fn collect_secret_names(&self) -> Vec<String> {
        let mut names = Vec::new();
        for step in &self.steps {
            for hdr_val in step.headers.values() {
                if let Ok(tokens) = parse_template_tokens(hdr_val) {
                    for tok in tokens {
                        if let TemplateToken::Secret(name) = tok {
                            if !names.contains(&name) {
                                names.push(name);
                            }
                        }
                    }
                }
            }
            if let Some(body) = &step.body {
                collect_value_secret_names(body, &mut names);
            }
        }
        names.sort();
        names.dedup();
        names
    }

    /// Convert to a `ResolverSpec` for reusing step execution helpers.
    pub fn to_resolver_spec(&self) -> ResolverSpec {
        ResolverSpec {
            id: self.id.clone(),
            label: Some(self.name.clone()),
            steps: self.steps.clone(),
            cache_ttl_sec: self.cache_ttl_sec,
            ttl_from: self.ttl_from.clone(),
            refresh_skew_sec: self.refresh_skew_sec,
            failure_threshold: self.failure_threshold,
        }
    }

    /// Strictly validate a workspace-level shared resolver definition, enforcing:
    /// - valid `id`, non-empty `name`, bounded `description`
    /// - self-contained permissions (no nested `permissions.resolvers`)
    /// - valid `allowedTargetHosts` (no wildcards, cloud metadata IP blocked)
    /// - mandatory non-empty `allowedTargetHosts` whenever any extracted variable is `sensitive: true`
    /// - step/extract bounds and zero card-local `{{config:...}}` / `{{resolver:...}}` / `{{shared:...}}` references.
    pub fn validate(&self) -> Result<(), WidgetPkgError> {
        if !is_valid_resolver_ident(&self.id) {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "invalid shared resolver id '{}'",
                self.id
            )));
        }
        let clean_name = self.name.trim();
        if clean_name.is_empty()
            || clean_name.chars().count() > 120
            || contains_control_chars(clean_name)
        {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "shared resolver '{}' must have a valid non-empty name (<= 120 chars)",
                self.id
            )));
        }
        if let Some(desc) = &self.description {
            if desc.chars().count() > 400 || contains_control_chars(desc) {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "shared resolver '{}' description exceeds 400 chars or contains control characters",
                    self.id
                )));
            }
        }
        if !self.permissions.resolvers.is_empty() {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "shared resolver '{}' cannot declare nested permissions.resolvers",
                self.id
            )));
        }
        validate_permissions(&self.permissions)?;
        let ctx = format!("shared resolver '{}'", self.id);
        validate_allowed_target_hosts(&self.allowed_target_hosts, &ctx)?;

        let as_resolver = self.to_resolver_spec();
        let empty_schema = Value::Object(serde_json::Map::new());
        let _catalog = validate_resolvers(&[as_resolver], &self.permissions, &empty_schema)?;

        // Shared resolvers are workspace-scoped and cannot depend on card-local config or other resolvers.
        for step in &self.steps {
            let sctx = format!("shared resolver '{}'.step '{}'", self.id, step.id);
            let check_shared_step_tok = |tok: &TemplateToken| -> Result<(), WidgetPkgError> {
                match tok {
                    TemplateToken::Literal(_)
                    | TemplateToken::Secret(_)
                    | TemplateToken::Step { .. } => Ok(()),
                    TemplateToken::Config(k) | TemplateToken::SecretFromConfig(k) => {
                        Err(WidgetPkgError::InvalidManifest(format!(
                            "{sctx} cannot reference card-local config key '{k}'; use workspace {{{{secret:...}}}} instead"
                        )))
                    }
                    TemplateToken::Resolver { resolver_id, .. } => {
                        Err(WidgetPkgError::InvalidManifest(format!(
                            "{sctx} cannot reference card-private resolver '{resolver_id}'"
                        )))
                    }
                    TemplateToken::SharedResolver { shared_id, .. } => {
                        Err(WidgetPkgError::InvalidManifest(format!(
                            "{sctx} cannot reference nested shared resolver '{shared_id}'"
                        )))
                    }
                }
            };

            if !step.url.is_empty() {
                for tok in parse_template_tokens(&step.url)? {
                    check_shared_step_tok(&tok)?;
                }
            }
            for hdr_val in step.headers.values() {
                for tok in parse_template_tokens(hdr_val)? {
                    check_shared_step_tok(&tok)?;
                }
            }
            if let Some(body) = &step.body {
                visit_value_template_tokens(body, &sctx, &mut |tok| check_shared_step_tok(tok))?;
            }
            for arg in &step.args {
                for tok in parse_template_tokens(arg)? {
                    check_shared_step_tok(&tok)?;
                }
            }
        }

        if self.has_sensitive_vars() && self.allowed_target_hosts.is_empty() {
            return Err(WidgetPkgError::NetworkPermissionDenied(format!(
                "shared resolver '{}' exports sensitive variables and must explicitly declare allowedTargetHosts",
                self.id
            )));
        }

        Ok(())
    }
}

/// Static catalog of exported variables per declared resolver:
/// `resolver_id -> (var_name -> sensitive)`.
#[derive(Debug, Clone, Default)]
pub struct ResolverVarCatalog {
    vars: HashMap<String, HashMap<String, bool>>,
}

impl ResolverVarCatalog {
    pub fn contains_resolver(&self, resolver_id: &str) -> bool {
        self.vars.contains_key(resolver_id)
    }

    pub fn get_var_sensitivity(&self, resolver_id: &str, var_name: &str) -> Option<bool> {
        self.vars
            .get(resolver_id)
            .and_then(|m| m.get(var_name))
            .copied()
    }
}

/// Validate an identifier used for `resolver.id`, `step.id`, or `extract.name`.
pub fn is_valid_resolver_ident(ident: &str) -> bool {
    !ident.is_empty()
        && ident.len() <= 64
        && ident
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// Validate a JSON path expression (dot/bracket notation, optional leading `$.`).
pub fn validate_json_path(path: &str, context: &str) -> Result<(), WidgetPkgError> {
    let trimmed = path.trim();
    if trimmed.is_empty() || contains_control_chars(trimmed) || trimmed.len() > 256 {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "{context} has empty or invalid JSON path '{path}'"
        )));
    }
    let normalized = trimmed.strip_prefix("$.").unwrap_or(trimmed);
    if normalized.is_empty() {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "{context} has empty JSON path '{path}'"
        )));
    }
    let segments = parse_json_path_segments(normalized).ok_or_else(|| {
        WidgetPkgError::InvalidManifest(format!("{context} has malformed JSON path '{path}'"))
    })?;
    if segments.is_empty() || segments.len() > 16 {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "{context} JSON path '{path}' depth must be between 1 and 16"
        )));
    }
    for seg in &segments {
        if let PathSegment::Field(name) = seg {
            if DANGEROUS_PATH_SEGMENTS.contains(&name.as_str()) {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "{context} JSON path '{path}' contains forbidden segment '{name}'"
                )));
            }
        }
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum PathSegment {
    Field(String),
    Index(usize),
}

fn parse_json_path_segments(raw: &str) -> Option<Vec<PathSegment>> {
    let stripped = raw.trim().strip_prefix("$.").unwrap_or(raw.trim());
    if stripped.is_empty() {
        return None;
    }
    let mut segments = Vec::new();
    for dot_part in stripped.split('.') {
        if dot_part.is_empty() {
            return None;
        }
        let mut cursor = 0;
        let bytes = dot_part.as_bytes();
        while cursor < bytes.len() {
            if bytes[cursor] == b'[' {
                let close = dot_part[cursor + 1..].find(']')?;
                let idx_str = &dot_part[cursor + 1..cursor + 1 + close];
                let idx = idx_str.parse::<usize>().ok()?;
                segments.push(PathSegment::Index(idx));
                cursor = cursor + 1 + close + 1;
            } else {
                let next_bracket = dot_part[cursor..]
                    .find('[')
                    .map(|rel| cursor + rel)
                    .unwrap_or(bytes.len());
                let field = &dot_part[cursor..next_bracket];
                if field.is_empty() || field.contains(']') {
                    return None;
                }
                if DANGEROUS_PATH_SEGMENTS.contains(&field) {
                    return None;
                }
                segments.push(PathSegment::Field(field.to_string()));
                cursor = next_bracket;
            }
        }
    }
    Some(segments)
}

/// Look up a JSON value by dot/bracket path (e.g. `data.token`, `$.items[0].id`, `items.0.id`).
pub fn lookup_json_path<'a>(root: &'a Value, path: &str) -> Option<&'a Value> {
    let segments = parse_json_path_segments(path)?;
    let mut cur = root;
    for seg in segments {
        match (cur, seg) {
            (Value::Object(map), PathSegment::Field(key)) => {
                cur = map.get(&key)?;
            }
            (Value::Array(arr), PathSegment::Index(idx)) => {
                cur = arr.get(idx)?;
            }
            (Value::Array(arr), PathSegment::Field(key)) => {
                let idx = key.parse::<usize>().ok()?;
                cur = arr.get(idx)?;
            }
            _ => return None,
        }
    }
    Some(cur)
}

pub fn validate_http_method(method: &str, context: &str) -> Result<(), WidgetPkgError> {
    let normalized = method.trim().to_ascii_uppercase();
    if !matches!(
        normalized.as_str(),
        "GET" | "POST" | "PUT" | "PATCH" | "DELETE"
    ) {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "unsupported HTTP method '{method}' in {context}"
        )));
    }
    Ok(())
}

/// Recursively visit all string leaves in a JSON `Value`, rejecting null bytes and invoking `visit`
/// for every parsed `TemplateToken`.
pub fn visit_value_template_tokens<F>(
    value: &Value,
    context: &str,
    visit: &mut F,
) -> Result<(), WidgetPkgError>
where
    F: FnMut(&TemplateToken) -> Result<(), WidgetPkgError>,
{
    match value {
        Value::String(s) => {
            if s.contains('\0') {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "{context} contains forbidden null byte"
                )));
            }
            for tok in parse_template_tokens(s)? {
                visit(&tok)?;
            }
            Ok(())
        }
        Value::Array(arr) => {
            for item in arr {
                visit_value_template_tokens(item, context, visit)?;
            }
            Ok(())
        }
        Value::Object(map) => {
            for (k, v) in map {
                if k.contains('\0') {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "{context} object key contains forbidden null byte"
                    )));
                }
                visit_value_template_tokens(v, context, visit)?;
            }
            Ok(())
        }
        Value::Null | Value::Bool(_) | Value::Number(_) => Ok(()),
    }
}

/// Validate `contentType` + `body` structural compatibility and recursively inspect all template tokens.
pub fn validate_http_body_and_content_type<F>(
    content_type: Option<HttpContentType>,
    body: Option<&Value>,
    context: &str,
    mut visit_token: F,
) -> Result<(), WidgetPkgError>
where
    F: FnMut(&TemplateToken) -> Result<(), WidgetPkgError>,
{
    let Some(body_val) = body else {
        return Ok(());
    };
    let effective_ct = content_type.unwrap_or_default();
    match effective_ct {
        HttpContentType::Json => {}
        HttpContentType::Form => match body_val {
            Value::String(_) => {}
            Value::Object(map) => {
                for (k, v) in map {
                    if contains_control_chars(k) {
                        return Err(WidgetPkgError::InvalidManifest(format!(
                            "{context} form body key '{k}' contains control characters"
                        )));
                    }
                    if matches!(v, Value::Object(_) | Value::Array(_)) {
                        return Err(WidgetPkgError::InvalidManifest(format!(
                            "{context} form body field '{k}' must be a scalar string, number, boolean, or null"
                        )));
                    }
                }
            }
            _ => {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "{context} with contentType 'form' requires a JSON object or string body"
                )));
            }
        },
        HttpContentType::Raw => match body_val {
            Value::String(_) | Value::Number(_) | Value::Bool(_) => {}
            _ => {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "{context} with contentType 'raw' requires a string or scalar body"
                )));
            }
        },
    }

    visit_value_template_tokens(body_val, context, &mut visit_token)
}

/// Validate `invalidateOn` rules against declared private resolvers and permitted shared resolvers.
pub fn validate_invalidate_on(
    rules: &[ResolverInvalidationRule],
    catalog: &ResolverVarCatalog,
    allowed_shared_resolvers: &[String],
    context: &str,
) -> Result<(), WidgetPkgError> {
    for (idx, rule) in rules.iter().enumerate() {
        let rctx = format!("{context}.invalidateOn[{idx}]");
        let (target_id, explicit_shared) = parse_invalidation_target(&rule.resolver_id);
        let valid_ref = if explicit_shared {
            is_valid_resolver_ident(target_id)
                && allowed_shared_resolvers.iter().any(|id| id == target_id)
        } else {
            is_valid_resolver_ident(target_id)
                && (catalog.contains_resolver(target_id)
                    || allowed_shared_resolvers.iter().any(|id| id == target_id))
        };
        if !valid_ref {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "{rctx} references undefined or undeclared resolver '{}'",
                rule.resolver_id
            )));
        }
        if rule.statuses.is_empty() && rule.json_equals.is_empty() {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "{rctx} must declare at least one status or jsonEquals condition"
            )));
        }
        for &code in &rule.statuses {
            if !(100..=599).contains(&code) {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "{rctx} has invalid HTTP status code {code}"
                )));
            }
        }
        for cond in &rule.json_equals {
            validate_json_path(&cond.path, &rctx)?;
        }
    }
    Ok(())
}

/// Returns true if any string leaf inside `value` references `{{secret:...}}`.
pub fn value_contains_secret_template(value: &Value) -> bool {
    match value {
        Value::String(s) => s.contains("{{secret:"),
        Value::Array(arr) => arr.iter().any(value_contains_secret_template),
        Value::Object(map) => map.values().any(value_contains_secret_template),
        _ => false,
    }
}

/// Collect all `{{secret:...}}` key names inside a JSON `Value`.
pub fn collect_value_secret_names(value: &Value, out: &mut Vec<String>) {
    match value {
        Value::String(s) => {
            if let Ok(tokens) = parse_template_tokens(s) {
                for tok in tokens {
                    if let TemplateToken::Secret(name) = tok {
                        out.push(name);
                    }
                }
            }
        }
        Value::Array(arr) => {
            for item in arr {
                collect_value_secret_names(item, out);
            }
        }
        Value::Object(map) => {
            for v in map.values() {
                collect_value_secret_names(v, out);
            }
        }
        _ => {}
    }
}

/// Collect all `{{config:...}}` and `{{secret:{{config:...}}}}` keys inside a JSON `Value`.
pub fn collect_value_config_keys(
    value: &Value,
    out: &mut Vec<String>,
) -> Result<(), WidgetPkgError> {
    visit_value_template_tokens(value, "body", &mut |tok| {
        if let TemplateToken::Config(k) | TemplateToken::SecretFromConfig(k) = tok {
            if !out.contains(k) {
                out.push(k.clone());
            }
        }
        Ok(())
    })
}

/// Collect all distinct `resolverId`s referenced via `{{resolver:<id>.<var>}}` in a template string.
pub fn collect_template_resolver_ids(
    template: &str,
    out: &mut Vec<String>,
) -> Result<(), WidgetPkgError> {
    for tok in parse_template_tokens(template)? {
        if let TemplateToken::Resolver { resolver_id, .. } = tok {
            if !out.contains(&resolver_id) {
                out.push(resolver_id);
            }
        }
    }
    Ok(())
}

/// Collect all distinct `resolverId`s referenced inside a JSON `Value`.
pub fn collect_value_resolver_ids(
    value: &Value,
    out: &mut Vec<String>,
) -> Result<(), WidgetPkgError> {
    visit_value_template_tokens(value, "body", &mut |tok| {
        if let TemplateToken::Resolver { resolver_id, .. } = tok {
            if !out.contains(resolver_id) {
                out.push(resolver_id.clone());
            }
        }
        Ok(())
    })
}

/// Collect all distinct `sharedId`s referenced via `{{shared:<id>.<var>}}` in a template string.
pub fn collect_template_shared_resolver_ids(
    template: &str,
    out: &mut Vec<String>,
) -> Result<(), WidgetPkgError> {
    for tok in parse_template_tokens(template)? {
        if let TemplateToken::SharedResolver { shared_id, .. } = tok {
            if !out.contains(&shared_id) {
                out.push(shared_id);
            }
        }
    }
    Ok(())
}

/// Collect all distinct `sharedId`s referenced inside a JSON `Value`.
pub fn collect_value_shared_resolver_ids(
    value: &Value,
    out: &mut Vec<String>,
) -> Result<(), WidgetPkgError> {
    visit_value_template_tokens(value, "body", &mut |tok| {
        if let TemplateToken::SharedResolver { shared_id, .. } = tok {
            if !out.contains(shared_id) {
                out.push(shared_id.clone());
            }
        }
        Ok(())
    })
}

/// Rewrite all `{{resolver:<from_id>.<var>}}` tokens in a template string to `{{shared:<to_id>.<var>}}`.
pub fn rewrite_template_resolver_to_shared(template: &str, from_id: &str, to_id: &str) -> String {
    let prefix = format!("{{{{resolver:{from_id}.");
    let replacement = format!("{{{{shared:{to_id}.");
    template.replace(&prefix, &replacement)
}

/// Recursively rewrite all `{{resolver:<from_id>.<var>}}` tokens inside a JSON `Value`.
pub fn rewrite_value_resolver_to_shared(value: &Value, from_id: &str, to_id: &str) -> Value {
    match value {
        Value::String(s) => Value::String(rewrite_template_resolver_to_shared(s, from_id, to_id)),
        Value::Array(arr) => Value::Array(
            arr.iter()
                .map(|item| rewrite_value_resolver_to_shared(item, from_id, to_id))
                .collect(),
        ),
        Value::Object(map) => {
            let mut out = serde_json::Map::with_capacity(map.len());
            for (k, v) in map {
                out.insert(
                    k.clone(),
                    rewrite_value_resolver_to_shared(v, from_id, to_id),
                );
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

/// Validate all declared card-level `resolvers` against permissions, config schema, step bounds,
/// sensitivity boundaries, variable definitions, and cyclic dependency checks.
pub fn validate_resolvers(
    resolvers: &[ResolverSpec],
    permissions: &WidgetPermissions,
    config_schema: &Value,
) -> Result<ResolverVarCatalog, WidgetPkgError> {
    if resolvers.len() > MAX_RESOLVERS_PER_WIDGET {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "manifest cannot declare more than {MAX_RESOLVERS_PER_WIDGET} resolvers (got {})",
            resolvers.len()
        )));
    }

    let mut catalog = ResolverVarCatalog::default();
    let mut seen_resolver_ids = HashSet::new();

    // Pass 1: validate resolver/step/extract structure and build the exported variable catalog.
    for resolver in resolvers {
        if !is_valid_resolver_ident(&resolver.id) {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "invalid resolver id '{}'",
                resolver.id
            )));
        }
        if !seen_resolver_ids.insert(resolver.id.as_str()) {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "duplicate resolver id '{}'",
                resolver.id
            )));
        }
        if let Some(label) = &resolver.label {
            if label.trim().is_empty() || label.len() > 120 || contains_control_chars(label) {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "resolver '{}' has invalid label",
                    resolver.id
                )));
            }
        }
        if resolver.steps.is_empty() {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "resolver '{}' must declare at least 1 step",
                resolver.id
            )));
        }
        if resolver.steps.len() > MAX_RESOLVER_STEPS {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "resolver '{}' exceeds maximum of {MAX_RESOLVER_STEPS} steps (got {})",
                resolver.id,
                resolver.steps.len()
            )));
        }
        if let Some(threshold) = resolver.failure_threshold {
            if threshold == 0 {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "resolver '{}' failureThreshold must be >= 1",
                    resolver.id
                )));
            }
        }
        if let Some(ttl_path) = &resolver.ttl_from {
            validate_json_path(ttl_path, &format!("resolver '{}'.ttlFrom", resolver.id))?;
        }

        let mut seen_step_ids = HashSet::new();
        let mut exported: HashMap<String, bool> = HashMap::new();

        for step in &resolver.steps {
            let sctx = format!("resolver '{}'.step '{}'", resolver.id, step.id);
            if !is_valid_resolver_ident(&step.id) {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "invalid step id '{}' in resolver '{}'",
                    step.id, resolver.id
                )));
            }
            if !seen_step_ids.insert(step.id.as_str()) {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "duplicate step id '{}' in resolver '{}'",
                    step.id, resolver.id
                )));
            }
            if step.extract.len() > MAX_RESOLVER_EXTRACT_ITEMS {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "{sctx} exceeds maximum of {MAX_RESOLVER_EXTRACT_ITEMS} extract items"
                )));
            }
            if let Some(ttl_path) = &step.ttl_from {
                validate_json_path(ttl_path, &format!("{sctx}.ttlFrom"))?;
            }

            let mut seen_extract_names = HashSet::new();
            for ex in &step.extract {
                if !is_valid_resolver_ident(&ex.name) {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "{sctx} has invalid extract name '{}'",
                        ex.name
                    )));
                }
                if !seen_extract_names.insert(ex.name.as_str()) {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "{sctx} has duplicate extract name '{}'",
                        ex.name
                    )));
                }
                validate_extract_spec(ex, step.step_type, &sctx)?;

                // Sensitivity is sticky true if any step marks the exported var sensitive.
                exported
                    .entry(ex.name.clone())
                    .and_modify(|sens| *sens = *sens || ex.sensitive)
                    .or_insert(ex.sensitive);
            }
        }

        catalog.vars.insert(resolver.id.clone(), exported);
    }

    // Pass 2: validate step permissions, URLs, commands, headers, bodies, step order, and build dep graph.
    let mut dep_graph: HashMap<&str, HashSet<String>> = HashMap::new();

    for resolver in resolvers {
        let mut prior_step_vars: HashMap<&str, HashMap<&str, bool>> = HashMap::new();
        let mut deps: HashSet<String> = HashSet::new();

        for step in &resolver.steps {
            let sctx = format!("resolver '{}'.step '{}'", resolver.id, step.id);

            match step.step_type {
                ResolverStepKind::Http => {
                    if step
                        .command
                        .as_deref()
                        .is_some_and(|c| !c.trim().is_empty())
                        || !step.args.is_empty()
                    {
                        return Err(WidgetPkgError::InvalidManifest(format!(
                            "{sctx} of type 'http' must not declare 'command' or 'args'"
                        )));
                    }
                    validate_http_method(&step.method, &sctx)?;
                    validate_url_template_against_permissions(&step.url, permissions)?;

                    for tok in parse_template_tokens(&step.url)? {
                        validate_step_url_token(
                            &tok,
                            &resolver.id,
                            &sctx,
                            permissions,
                            config_schema,
                            &prior_step_vars,
                            &catalog,
                            &mut deps,
                        )?;
                    }

                    for (hdr_key, hdr_val) in &step.headers {
                        if contains_control_chars(hdr_key) || contains_control_chars(hdr_val) {
                            return Err(WidgetPkgError::InvalidManifest(format!(
                                "{sctx} header '{hdr_key}' contains forbidden control characters"
                            )));
                        }
                        for tok in parse_template_tokens(hdr_val)? {
                            validate_step_payload_token(
                                &tok,
                                &resolver.id,
                                &sctx,
                                permissions,
                                &prior_step_vars,
                                &catalog,
                                &mut deps,
                            )?;
                        }
                    }

                    validate_http_body_and_content_type(
                        step.content_type,
                        step.body.as_ref(),
                        &sctx,
                        |tok| {
                            validate_step_payload_token(
                                tok,
                                &resolver.id,
                                &sctx,
                                permissions,
                                &prior_step_vars,
                                &catalog,
                                &mut deps,
                            )
                        },
                    )?;
                }
                ResolverStepKind::LocalCommand => {
                    if !step.url.trim().is_empty()
                        || !step.headers.is_empty()
                        || step.body.is_some()
                        || step.content_type.is_some()
                    {
                        return Err(WidgetPkgError::InvalidManifest(format!(
                            "{sctx} of type 'local_command' must not declare HTTP fields"
                        )));
                    }
                    if let Some(timeout_sec) = step.timeout_sec {
                        if timeout_sec == 0 || timeout_sec > MAX_LOCAL_COMMAND_TIMEOUT_SEC {
                            return Err(WidgetPkgError::InvalidManifest(format!(
                                "{sctx} timeoutSec must be between 1 and {MAX_LOCAL_COMMAND_TIMEOUT_SEC}"
                            )));
                        }
                    }
                    let cmd = step
                        .command
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| {
                            WidgetPkgError::InvalidManifest(format!(
                                "{sctx} of type 'local_command' must specify 'command'"
                            ))
                        })?;
                    validate_local_command(cmd, permissions)?;

                    for arg in &step.args {
                        if contains_control_chars(arg) {
                            return Err(WidgetPkgError::CommandPermissionDenied(format!(
                                "{sctx} arg contains control characters"
                            )));
                        }
                        for tok in parse_template_tokens(arg)? {
                            validate_step_command_arg_token(
                                &tok,
                                &resolver.id,
                                &sctx,
                                permissions,
                                config_schema,
                                &prior_step_vars,
                                &catalog,
                                &mut deps,
                            )?;
                        }
                    }
                }
            }

            let mut step_map = HashMap::new();
            for ex in &step.extract {
                step_map.insert(ex.name.as_str(), ex.sensitive);
            }
            prior_step_vars.insert(step.id.as_str(), step_map);
        }

        dep_graph.insert(resolver.id.as_str(), deps);
    }

    // Pass 3: cycle detection across resolver dependencies via 3-color DFS.
    let mut color: HashMap<&str, u8> = HashMap::new();
    for resolver in resolvers {
        if color.get(resolver.id.as_str()).copied().unwrap_or(0) == 0 {
            let mut stack = Vec::new();
            detect_resolver_cycle(resolver.id.as_str(), &dep_graph, &mut color, &mut stack)?;
        }
    }

    Ok(catalog)
}

fn validate_extract_spec(
    ex: &ResolverExtractSpec,
    step_type: ResolverStepKind,
    sctx: &str,
) -> Result<(), WidgetPkgError> {
    match (step_type, ex.from) {
        (ResolverStepKind::Http, ResolverExtractSource::Stdout) => {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "{sctx} extract '{}' cannot use from='stdout' on an http step",
                ex.name
            )));
        }
        (
            ResolverStepKind::LocalCommand,
            ResolverExtractSource::Header | ResolverExtractSource::Cookie,
        ) => {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "{sctx} extract '{}' cannot use from='{:?}' on a local_command step",
                ex.name, ex.from
            )));
        }
        _ => {}
    }

    match ex.from {
        ResolverExtractSource::Json => {
            let path = ex
                .path
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    WidgetPkgError::InvalidManifest(format!(
                        "{sctx} extract '{}' with from='json' requires 'path'",
                        ex.name
                    ))
                })?;
            validate_json_path(path, &format!("{sctx}.extract '{}'", ex.name))?;
        }
        ResolverExtractSource::Header => {
            let header = ex
                .path
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    WidgetPkgError::InvalidManifest(format!(
                        "{sctx} extract '{}' with from='header' requires header name in 'path'",
                        ex.name
                    ))
                })?;
            if contains_control_chars(header) || header.chars().any(char::is_whitespace) {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "{sctx} extract '{}' has invalid header name '{header}'",
                    ex.name
                )));
            }
        }
        ResolverExtractSource::Cookie => {
            if let Some(cookie_name) = &ex.cookie_name {
                let trimmed = cookie_name.trim();
                if trimmed.is_empty()
                    || contains_control_chars(trimmed)
                    || trimmed.chars().any(|c| c.is_whitespace() || c == ';')
                {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "{sctx} extract '{}' has invalid cookieName '{cookie_name}'",
                        ex.name
                    )));
                }
            }
        }
        ResolverExtractSource::Stdout => {
            if let Some(path) = ex.path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                validate_json_path(path, &format!("{sctx}.extract '{}'", ex.name))?;
            }
        }
    }

    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn validate_step_url_token(
    tok: &TemplateToken,
    current_resolver_id: &str,
    sctx: &str,
    permissions: &WidgetPermissions,
    config_schema: &Value,
    prior_step_vars: &HashMap<&str, HashMap<&str, bool>>,
    catalog: &ResolverVarCatalog,
    deps: &mut HashSet<String>,
) -> Result<(), WidgetPkgError> {
    match tok {
        TemplateToken::Literal(_) => Ok(()),
        TemplateToken::Config(key) => {
            if is_secret_config_field(config_schema, key) {
                return Err(WidgetPkgError::NetworkPermissionDenied(format!(
                    "{sctx} URL cannot reference secret config field '{key}'"
                )));
            }
            Ok(())
        }
        TemplateToken::Secret(_) | TemplateToken::SecretFromConfig(_) => {
            Err(WidgetPkgError::NetworkPermissionDenied(format!(
                "{sctx} URL cannot reference {{{{secret:...}}}}"
            )))
        }
        TemplateToken::Step { step_id, var_name } => {
            let Some(vars) = prior_step_vars.get(step_id.as_str()) else {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "{sctx} URL references undefined or non-preceding step '{step_id}'"
                )));
            };
            let Some(&sensitive) = vars.get(var_name.as_str()) else {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "{sctx} URL references undefined variable '{step_id}.{var_name}'"
                )));
            };
            if sensitive {
                return Err(WidgetPkgError::NetworkPermissionDenied(format!(
                    "{sctx} URL cannot reference sensitive step variable '{step_id}.{var_name}'; inject sensitive values in headers or body only"
                )));
            }
            Ok(())
        }
        TemplateToken::Resolver {
            resolver_id,
            var_name,
        } => {
            if resolver_id == current_resolver_id {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "cyclic resolver dependency: resolver '{current_resolver_id}' cannot reference itself"
                )));
            }
            let Some(sensitive) = catalog.get_var_sensitivity(resolver_id, var_name) else {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "{sctx} URL references undefined resolver variable '{resolver_id}.{var_name}'"
                )));
            };
            if sensitive {
                return Err(WidgetPkgError::NetworkPermissionDenied(format!(
                    "{sctx} URL cannot reference sensitive resolver variable '{resolver_id}.{var_name}'; inject sensitive values in headers or body only"
                )));
            }
            deps.insert(resolver_id.clone());
            Ok(())
        }
        TemplateToken::SharedResolver { shared_id, .. } => {
            if !permissions.resolvers.iter().any(|r| r == shared_id) {
                return Err(WidgetPkgError::NetworkPermissionDenied(format!(
                    "{sctx} URL references shared resolver '{shared_id}' which is not declared in permissions.resolvers"
                )));
            }
            Ok(())
        }
    }
}

fn validate_step_payload_token(
    tok: &TemplateToken,
    current_resolver_id: &str,
    sctx: &str,
    permissions: &WidgetPermissions,
    prior_step_vars: &HashMap<&str, HashMap<&str, bool>>,
    catalog: &ResolverVarCatalog,
    deps: &mut HashSet<String>,
) -> Result<(), WidgetPkgError> {
    match tok {
        TemplateToken::Literal(_)
        | TemplateToken::Config(_)
        | TemplateToken::Secret(_)
        | TemplateToken::SecretFromConfig(_) => Ok(()),
        TemplateToken::Step { step_id, var_name } => {
            let Some(vars) = prior_step_vars.get(step_id.as_str()) else {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "{sctx} references undefined or non-preceding step '{step_id}'"
                )));
            };
            if !vars.contains_key(var_name.as_str()) {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "{sctx} references undefined step variable '{step_id}.{var_name}'"
                )));
            }
            Ok(())
        }
        TemplateToken::Resolver {
            resolver_id,
            var_name,
        } => {
            if resolver_id == current_resolver_id {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "cyclic resolver dependency: resolver '{current_resolver_id}' cannot reference itself"
                )));
            }
            if catalog.get_var_sensitivity(resolver_id, var_name).is_none() {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "{sctx} references undefined resolver variable '{resolver_id}.{var_name}'"
                )));
            }
            deps.insert(resolver_id.clone());
            Ok(())
        }
        TemplateToken::SharedResolver { shared_id, .. } => {
            if !permissions.resolvers.iter().any(|r| r == shared_id) {
                return Err(WidgetPkgError::NetworkPermissionDenied(format!(
                    "{sctx} references shared resolver '{shared_id}' which is not declared in permissions.resolvers"
                )));
            }
            Ok(())
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn validate_step_command_arg_token(
    tok: &TemplateToken,
    current_resolver_id: &str,
    sctx: &str,
    permissions: &WidgetPermissions,
    config_schema: &Value,
    prior_step_vars: &HashMap<&str, HashMap<&str, bool>>,
    catalog: &ResolverVarCatalog,
    deps: &mut HashSet<String>,
) -> Result<(), WidgetPkgError> {
    match tok {
        TemplateToken::Literal(_) => Ok(()),
        TemplateToken::Config(key) => {
            if is_secret_config_field(config_schema, key) {
                return Err(WidgetPkgError::CommandPermissionDenied(format!(
                    "{sctx} args cannot reference secret config field '{key}'"
                )));
            }
            Ok(())
        }
        TemplateToken::Secret(_) | TemplateToken::SecretFromConfig(_) => {
            Err(WidgetPkgError::CommandPermissionDenied(format!(
                "{sctx} args cannot reference {{{{secret:...}}}}"
            )))
        }
        TemplateToken::Step { step_id, var_name } => {
            let Some(vars) = prior_step_vars.get(step_id.as_str()) else {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "{sctx} args references undefined or non-preceding step '{step_id}'"
                )));
            };
            let Some(&sensitive) = vars.get(var_name.as_str()) else {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "{sctx} args references undefined variable '{step_id}.{var_name}'"
                )));
            };
            if sensitive {
                return Err(WidgetPkgError::CommandPermissionDenied(format!(
                    "{sctx} args cannot reference sensitive step variable '{step_id}.{var_name}'"
                )));
            }
            Ok(())
        }
        TemplateToken::Resolver {
            resolver_id,
            var_name,
        } => {
            if resolver_id == current_resolver_id {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "cyclic resolver dependency: resolver '{current_resolver_id}' cannot reference itself"
                )));
            }
            let Some(sensitive) = catalog.get_var_sensitivity(resolver_id, var_name) else {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "{sctx} args references undefined resolver variable '{resolver_id}.{var_name}'"
                )));
            };
            if sensitive {
                return Err(WidgetPkgError::CommandPermissionDenied(format!(
                    "{sctx} args cannot reference sensitive resolver variable '{resolver_id}.{var_name}'"
                )));
            }
            deps.insert(resolver_id.clone());
            Ok(())
        }
        TemplateToken::SharedResolver { shared_id, .. } => {
            if !permissions.resolvers.iter().any(|r| r == shared_id) {
                return Err(WidgetPkgError::CommandPermissionDenied(format!(
                    "{sctx} args references shared resolver '{shared_id}' which is not declared in permissions.resolvers"
                )));
            }
            Ok(())
        }
    }
}

fn detect_resolver_cycle<'a>(
    node: &'a str,
    graph: &HashMap<&'a str, HashSet<String>>,
    color: &mut HashMap<&'a str, u8>,
    stack: &mut Vec<&'a str>,
) -> Result<(), WidgetPkgError> {
    color.insert(node, 1);
    stack.push(node);

    if let Some(neighbors) = graph.get(node) {
        let mut sorted: Vec<&str> = neighbors.iter().map(String::as_str).collect();
        sorted.sort_unstable();
        for next in sorted {
            let next_color = color.get(next).copied().unwrap_or(0);
            if next_color == 1 {
                let mut cycle: Vec<&str> =
                    stack.iter().copied().skip_while(|&n| n != next).collect();
                cycle.push(next);
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "cyclic resolver dependency detected: {}",
                    cycle.join(" -> ")
                )));
            }
            if next_color == 0 {
                if let Some((&canonical_next, _)) = graph.get_key_value(next) {
                    detect_resolver_cycle(canonical_next, graph, color, stack)?;
                }
            }
        }
    }

    stack.pop();
    color.insert(node, 2);
    Ok(())
}
