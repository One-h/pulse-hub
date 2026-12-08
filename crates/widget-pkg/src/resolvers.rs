use crate::config::{
    contains_control_chars, is_secret_config_field, parse_template_tokens,
    validate_url_template_against_permissions, TemplateToken,
};
use crate::error::WidgetPkgError;
use crate::manifest::WidgetPermissions;
use crate::sources::{validate_local_command, MAX_LOCAL_COMMAND_TIMEOUT_SEC};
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

/// Validate `invalidateOn` rules against declared resolvers.
pub fn validate_invalidate_on(
    rules: &[ResolverInvalidationRule],
    catalog: &ResolverVarCatalog,
    context: &str,
) -> Result<(), WidgetPkgError> {
    for (idx, rule) in rules.iter().enumerate() {
        let rctx = format!("{context}.invalidateOn[{idx}]");
        if !is_valid_resolver_ident(&rule.resolver_id)
            || !catalog.contains_resolver(&rule.resolver_id)
        {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "{rctx} references undefined resolver '{}'",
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

fn validate_step_url_token(
    tok: &TemplateToken,
    current_resolver_id: &str,
    sctx: &str,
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
    }
}

fn validate_step_payload_token(
    tok: &TemplateToken,
    current_resolver_id: &str,
    sctx: &str,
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
    }
}

fn validate_step_command_arg_token(
    tok: &TemplateToken,
    current_resolver_id: &str,
    sctx: &str,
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
