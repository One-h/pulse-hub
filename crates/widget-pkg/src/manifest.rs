use crate::config::{
    contains_control_chars, is_secret_config_field, is_valid_config_key, parse_template_tokens,
    validate_config_schema_definition, validate_url_template_against_permissions, TemplateToken,
};
use crate::error::WidgetPkgError;
use crate::notifications::{
    normalize_notification_conditions, validate_dedup_key_template, ConditionMatchMode,
    NotificationCondition, DEFAULT_ACP_PROMPT_TEMPLATE,
};
use crate::resolvers::{
    is_valid_resolver_ident, validate_http_body_and_content_type, validate_http_method,
    validate_invalidate_on, validate_resolvers, HttpContentType, ResolverInvalidationRule,
    ResolverSpec, ResolverVarCatalog,
};
use crate::sources::{
    is_cloud_metadata_host, is_forbidden_shell, validate_data_source,
    validate_downstream_payload_token, DataSourceSpec,
};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum RendererKind {
    Schema,
    Svg,
    CanvasWorker,
    HtmlSandbox,
}

impl RendererKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Schema => "schema",
            Self::Svg => "svg",
            Self::CanvasWorker => "canvas-worker",
            Self::HtmlSandbox => "html-sandbox",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WidgetSize {
    pub w: u32,
    pub h: u32,
}

#[derive(Debug, Clone, Serialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ActionSpec {
    pub id: String,
    pub label: String,
    #[serde(rename = "type", default, skip_serializing_if = "String::is_empty")]
    pub action_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(default)]
    pub url: String,
    #[serde(default = "default_post")]
    pub method: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content_type: Option<HttpContentType>,
    #[serde(default = "crate::default_true")]
    pub requires_confirm: bool,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub body: Option<Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub invalidate_on: Vec<ResolverInvalidationRule>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub topic: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_template: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result_topic: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result_target: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ActionSpecWire {
    id: String,
    label: String,
    #[serde(rename = "type", default)]
    action_type: String,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    url: String,
    #[serde(default = "default_post")]
    method: String,
    #[serde(default)]
    content_type: Option<HttpContentType>,
    #[serde(default)]
    requires_confirm: Option<bool>,
    #[serde(default)]
    headers: HashMap<String, String>,
    #[serde(default)]
    body: Option<Value>,
    #[serde(default)]
    invalidate_on: Vec<ResolverInvalidationRule>,
    #[serde(default)]
    topic: Option<String>,
    #[serde(default)]
    prompt_template: Option<String>,
    #[serde(default)]
    cwd: Option<String>,
    #[serde(default)]
    result_topic: Option<String>,
    #[serde(default)]
    result_target: Option<String>,
}

impl Default for ActionSpec {
    fn default() -> Self {
        Self {
            id: String::new(),
            label: String::new(),
            action_type: String::new(),
            kind: None,
            url: String::new(),
            method: default_post(),
            content_type: None,
            requires_confirm: true,
            headers: HashMap::new(),
            body: None,
            invalidate_on: Vec::new(),
            topic: None,
            prompt_template: None,
            cwd: None,
            result_topic: None,
            result_target: None,
        }
    }
}

impl ActionSpec {
    /// Return the canonical action kind (`kind` preferred when set, falling back to legacy `type`).
    pub fn effective_kind(&self) -> &str {
        if let Some(kind) = self
            .kind
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return kind;
        }
        self.action_type.trim()
    }
}

impl<'de> Deserialize<'de> for ActionSpec {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        let raw = ActionSpecWire::deserialize(deserializer)?;
        let effective_kind = raw
            .kind
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| raw.action_type.trim());
        let requires_confirm = raw
            .requires_confirm
            .unwrap_or(effective_kind != "ai_prompt");
        Ok(Self {
            id: raw.id,
            label: raw.label,
            action_type: raw.action_type,
            kind: raw.kind,
            url: raw.url,
            method: raw.method,
            content_type: raw.content_type,
            requires_confirm,
            headers: raw.headers,
            body: raw.body,
            invalidate_on: raw.invalidate_on,
            topic: raw.topic,
            prompt_template: raw.prompt_template,
            cwd: raw.cwd,
            result_topic: raw.result_topic,
            result_target: raw.result_target,
        })
    }
}

fn default_post() -> String {
    "POST".to_string()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AiResultTarget {
    StateRoot,
    StatePath(Vec<String>),
    PreviewOnly,
    Clipboard,
    TopicOnly,
}

const CWD_CONFIG_KEYS: &[&str] = &[
    "cwd",
    "workingDir",
    "workDir",
    "repoPath",
    "projectPath",
    "workspacePath",
];

const DANGEROUS_STATE_SEGMENTS: &[&str] = &["__proto__", "constructor", "prototype"];

/// Validate `resultTarget` for `ai_prompt` actions (`state`, `state.<path>`, `preview`, `panel`, `clipboard`, `topic`).
pub fn validate_ai_result_target(
    raw: &str,
    action_id: &str,
) -> Result<AiResultTarget, WidgetPkgError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || contains_control_chars(trimmed) {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "ai_prompt action '{action_id}' has empty or invalid 'resultTarget'"
        )));
    }
    match trimmed {
        "state" => Ok(AiResultTarget::StateRoot),
        "preview" | "panel" => Ok(AiResultTarget::PreviewOnly),
        "clipboard" => Ok(AiResultTarget::Clipboard),
        "topic" => Ok(AiResultTarget::TopicOnly),
        _ if trimmed.starts_with("state.") => {
            let sub = &trimmed["state.".len()..];
            let segments: Vec<String> = sub.split('.').map(ToString::to_string).collect();
            if segments.is_empty() || segments.len() > 8 {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "ai_prompt action '{action_id}' resultTarget '{trimmed}' path depth must be 1..=8"
                )));
            }
            for seg in &segments {
                if seg.is_empty()
                    || seg.len() > 64
                    || DANGEROUS_STATE_SEGMENTS.contains(&seg.as_str())
                    || !seg
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
                {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "ai_prompt action '{action_id}' has invalid resultTarget segment '{seg}'"
                    )));
                }
            }
            Ok(AiResultTarget::StatePath(segments))
        }
        other => Err(WidgetPkgError::InvalidManifest(format!(
            "ai_prompt action '{action_id}' has unsupported resultTarget '{other}' (expected state, state.<field>, preview, panel, clipboard, or topic)"
        ))),
    }
}

fn ensure_template_forbids_secrets(
    template: &str,
    config_schema: &Value,
    action_id: &str,
    field_name: &str,
) -> Result<(), WidgetPkgError> {
    let tokens = parse_template_tokens(template)?;
    for tok in tokens {
        match tok {
            TemplateToken::Secret(_) | TemplateToken::SecretFromConfig(_) => {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "ai_prompt action '{action_id}' {field_name} cannot reference {{{{secret:...}}}} placeholders"
                )));
            }
            TemplateToken::Config(key) => {
                if is_secret_config_field(config_schema, &key) {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "ai_prompt action '{action_id}' {field_name} cannot reference secret config field '{key}'"
                    )));
                }
            }
            TemplateToken::Resolver { .. }
            | TemplateToken::SharedResolver { .. }
            | TemplateToken::Step { .. } => {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "ai_prompt action '{action_id}' {field_name} cannot reference resolver or step placeholders"
                )));
            }
            TemplateToken::Literal(_) => {}
        }
    }

    // Also guard dot-syntax `{{config.<key>}}` against secret config fields.
    let mut cursor = 0;
    while let Some(rel) = template[cursor..].find("{{config.") {
        let start = cursor + rel + "{{config.".len();
        if let Some(end) = template[start..].find("}}") {
            let key = template[start..start + end].trim();
            if !key.is_empty() && is_secret_config_field(config_schema, key) {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "ai_prompt action '{action_id}' {field_name} cannot reference secret config field '{key}'"
                )));
            }
            cursor = start + end + 2;
        } else {
            break;
        }
    }
    Ok(())
}

pub fn expand_tilde_path(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed == "~" {
        if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
            return home;
        }
    } else if let Some(rest) = trimmed
        .strip_prefix("~/")
        .or_else(|| trimmed.strip_prefix("~\\"))
    {
        if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
            return Path::new(&home).join(rest).to_string_lossy().to_string();
        }
    }
    trimmed.to_string()
}

fn format_scalar_or_json(val: &Value) -> String {
    match val {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        other => serde_json::to_string_pretty(other).unwrap_or_default(),
    }
}

fn lookup_dot_path<'a>(root: &'a Value, path: &str) -> Option<&'a Value> {
    let mut cur = root;
    for seg in path.split('.') {
        if seg.is_empty() || DANGEROUS_STATE_SEGMENTS.contains(&seg) {
            return None;
        }
        match cur {
            Value::Object(map) => {
                cur = map.get(seg)?;
            }
            Value::Array(arr) => {
                let idx = seg.parse::<usize>().ok()?;
                cur = arr.get(idx)?;
            }
            _ => return None,
        }
    }
    Some(cur)
}

/// Redact secret config fields and truncate inline raster `data:image/*` blobs before passing
/// widget state/config into an ACP prompt.
pub fn sanitize_json_for_prompt(value: &Value, config_schema: Option<&Value>) -> Value {
    match value {
        Value::String(s) => {
            if s.starts_with("data:image/") && s.len() > 256 {
                Value::String("[inline data:image redacted]".to_string())
            } else {
                Value::String(s.clone())
            }
        }
        Value::Array(arr) => Value::Array(
            arr.iter()
                .map(|item| sanitize_json_for_prompt(item, None))
                .collect(),
        ),
        Value::Object(map) => {
            let mut out = Map::new();
            for (k, v) in map {
                if DANGEROUS_STATE_SEGMENTS.contains(&k.as_str()) {
                    continue;
                }
                if config_schema.is_some_and(|schema| is_secret_config_field(schema, k)) {
                    continue;
                }
                out.insert(k.clone(), sanitize_json_for_prompt(v, None));
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

fn resolve_non_secret_config_string(
    config_schema: &Value,
    effective_config: &Map<String, Value>,
    key: &str,
) -> Result<String, WidgetPkgError> {
    if !is_valid_config_key(key) {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "invalid config key '{key}'"
        )));
    }
    if is_secret_config_field(config_schema, key) {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "ai_prompt cannot read secret config field '{key}'"
        )));
    }
    let Some(val) = effective_config.get(key) else {
        return Ok(String::new());
    };
    let rendered = format_scalar_or_json(val);
    if contains_control_chars(&rendered) {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "config field '{key}' contains forbidden control characters"
        )));
    }
    Ok(rendered)
}

fn resolve_cwd_candidate(raw: &str, base_global: &str) -> String {
    let expanded = expand_tilde_path(raw);
    if expanded.is_empty() || expanded == "." {
        return base_global.to_string();
    }
    let path = Path::new(&expanded);
    if path.is_relative() {
        Path::new(base_global)
            .join(path)
            .to_string_lossy()
            .to_string()
    } else {
        expanded
    }
}

/// Resolve the effective working directory (`cwd`) for an `ai_prompt` action:
/// 1. Explicit `action.cwd` (with optional `{{config:...}}` placeholders)
/// 2. Card-configured working directory (`cwd`, `workingDir`, `workDir`, `repoPath`, `projectPath`, `workspacePath`, or `format: "directory"|"cwd"`)
/// 3. Global default working directory (`DesktopSettings.defaultCwd`) or runtime fallback directory.
pub fn resolve_action_cwd(
    action: &ActionSpec,
    config_schema: &Value,
    effective_config: &Map<String, Value>,
    global_default_cwd: Option<&str>,
    fallback_cwd: &str,
) -> Result<String, WidgetPkgError> {
    let base_global = global_default_cwd
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| {
            if contains_control_chars(s) {
                Err(WidgetPkgError::InvalidManifest(
                    "global default working directory contains forbidden control characters".into(),
                ))
            } else {
                Ok(expand_tilde_path(s))
            }
        })
        .transpose()?
        .unwrap_or_else(|| expand_tilde_path(fallback_cwd));

    if let Some(raw_cwd) = action.cwd.as_deref() {
        ensure_template_forbids_secrets(raw_cwd, config_schema, &action.id, "cwd")?;
        let tokens = parse_template_tokens(raw_cwd)?;
        let mut buf = String::new();
        for tok in tokens {
            match tok {
                TemplateToken::Literal(lit) => buf.push_str(&lit),
                TemplateToken::Config(key) => {
                    buf.push_str(&resolve_non_secret_config_string(
                        config_schema,
                        effective_config,
                        &key,
                    )?);
                }
                TemplateToken::Secret(_)
                | TemplateToken::SecretFromConfig(_)
                | TemplateToken::Resolver { .. }
                | TemplateToken::SharedResolver { .. }
                | TemplateToken::Step { .. } => {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "ai_prompt action '{}' cwd cannot reference secrets or resolver variables",
                        action.id
                    )));
                }
            }
        }
        if contains_control_chars(&buf) {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "ai_prompt action '{}' resolved cwd contains control characters",
                action.id
            )));
        }
        let trimmed = buf.trim();
        if !trimmed.is_empty() {
            return Ok(resolve_cwd_candidate(trimmed, &base_global));
        }
    }

    for key in CWD_CONFIG_KEYS {
        if is_secret_config_field(config_schema, key) {
            continue;
        }
        if let Some(Value::String(raw_val)) = effective_config.get(*key) {
            let trimmed = raw_val.trim();
            if !trimmed.is_empty() && !contains_control_chars(trimmed) {
                return Ok(resolve_cwd_candidate(trimmed, &base_global));
            }
        }
    }

    if let Some(props) = config_schema.get("properties").and_then(Value::as_object) {
        for (key, spec) in props {
            let fmt = spec.get("format").and_then(Value::as_str);
            if matches!(fmt, Some("directory" | "cwd"))
                && !is_secret_config_field(config_schema, key)
            {
                if let Some(Value::String(raw_val)) = effective_config.get(key) {
                    let trimmed = raw_val.trim();
                    if !trimmed.is_empty() && !contains_control_chars(trimmed) {
                        return Ok(resolve_cwd_candidate(trimmed, &base_global));
                    }
                }
            }
        }
    }

    Ok(base_global)
}

/// Build a concise, secret-redacted card context summary (`{{toContext}}` / `{{context}}`)
/// from the widget manifest, current state, non-secret config, resolved `cwd`, and optional payload.
pub fn build_widget_context_summary(
    manifest: &WidgetManifest,
    state: &Value,
    config_schema: &Value,
    effective_config: &Map<String, Value>,
    cwd: &str,
    payload: Option<&Value>,
) -> String {
    let clean_state = sanitize_json_for_prompt(state, None);
    let clean_config = sanitize_json_for_prompt(
        &Value::Object(effective_config.clone()),
        Some(config_schema),
    );

    let mut lines = vec![
        format!(
            "Widget: {} ({}, renderer: {})",
            manifest.name,
            manifest.id,
            manifest.renderer.as_str()
        ),
        format!("Working Directory (cwd): {cwd}"),
    ];

    if let Some(explicit_ctx) = clean_state
        .get("toContext")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        lines.push(String::new());
        lines.push("Card Context:".to_string());
        lines.push(explicit_ctx.to_string());
    }

    if !clean_config.as_object().is_none_or(Map::is_empty) {
        if let Ok(cfg_json) = serde_json::to_string(&clean_config) {
            lines.push(format!("Config: {cfg_json}"));
        }
    }

    if let Some(obj) = clean_state.as_object() {
        if let Some(title) = obj.get("title").and_then(Value::as_str) {
            let subtitle = obj.get("subtitle").and_then(Value::as_str).unwrap_or("");
            let badge = obj.get("badge").and_then(Value::as_str).unwrap_or("");
            lines.push(format!(
                "Title: {title}{}{}",
                if subtitle.is_empty() {
                    String::new()
                } else {
                    format!(" — {subtitle}")
                },
                if badge.is_empty() {
                    String::new()
                } else {
                    format!(" [{badge}]")
                }
            ));
        }
        if let Some(metrics) = obj.get("metrics").and_then(Value::as_array) {
            for m in metrics.iter().take(12) {
                if let (Some(k), Some(v)) = (
                    m.get("label").and_then(Value::as_str),
                    m.get("value").and_then(Value::as_str),
                ) {
                    lines.push(format!("- {k}: {v}"));
                }
            }
        }
        if let Some(items) = obj.get("items").and_then(Value::as_array) {
            if !items.is_empty() {
                lines.push("Items:".to_string());
                for item in items.iter().take(20) {
                    if let Some(t) = item.get("title").and_then(Value::as_str) {
                        let detail = item.get("detail").and_then(Value::as_str).unwrap_or("");
                        lines.push(if detail.is_empty() {
                            format!("  * {t}")
                        } else {
                            format!("  * {t} ({detail})")
                        });
                    }
                }
            }
        }
        if let Some(notes) = obj.get("notes").and_then(Value::as_array) {
            let active_id = obj.get("activeNoteId").and_then(Value::as_str);
            lines.push("Notes:".to_string());
            for note in notes.iter().take(10) {
                let nid = note.get("id").and_then(Value::as_str).unwrap_or("");
                let tag = note.get("tag").and_then(Value::as_str).unwrap_or("note");
                let title = note.get("title").and_then(Value::as_str).unwrap_or("");
                let content = note.get("content").and_then(Value::as_str).unwrap_or("");
                let marker = if active_id == Some(nid) {
                    " [ACTIVE]"
                } else {
                    ""
                };
                lines.push(format!("- [{tag}] {title}{marker}:\n{content}"));
            }
        }
    }

    if let Some(p) = payload {
        let clean_payload = sanitize_json_for_prompt(p, None);
        if let Ok(p_json) = serde_json::to_string(&clean_payload) {
            if p_json != "null" && p_json != "{}" {
                lines.push(format!("Action Payload: {p_json}"));
            }
        }
    }

    if let Ok(state_json) = serde_json::to_string_pretty(&clean_state) {
        let bounded = if state_json.len() > 6000 {
            let cut = state_json
                .char_indices()
                .take_while(|(i, _)| *i < 6000)
                .last()
                .map(|(i, c)| i + c.len_utf8())
                .unwrap_or(0);
            format!("{}\n...[truncated]", &state_json[..cut])
        } else {
            state_json
        };
        lines.push(format!("State JSON:\n{bounded}"));
    }

    lines.join("\n")
}

/// Render an `ai_prompt` action's `promptTemplate` in a single pass with card context,
/// state fields, non-secret config values, and resolved `cwd`.
pub fn render_ai_prompt_template(
    template: &str,
    manifest: &WidgetManifest,
    state: &Value,
    config_schema: &Value,
    effective_config: &Map<String, Value>,
    cwd: &str,
    payload: Option<&Value>,
) -> Result<String, WidgetPkgError> {
    if template.trim().is_empty() {
        return Err(WidgetPkgError::InvalidManifest(
            "ai_prompt promptTemplate cannot be empty".into(),
        ));
    }
    if template.contains('\0') {
        return Err(WidgetPkgError::InvalidManifest(
            "ai_prompt promptTemplate contains null byte".into(),
        ));
    }
    ensure_template_forbids_secrets(template, config_schema, "runtime", "promptTemplate")?;

    let clean_state = sanitize_json_for_prompt(state, None);
    let clean_payload = payload.map(|p| sanitize_json_for_prompt(p, None));
    let mut cached_context: Option<String> = None;

    let mut out = String::with_capacity(template.len());
    let mut cursor = 0;

    while let Some(rel_start) = template[cursor..].find("{{") {
        let start = cursor + rel_start;
        out.push_str(&template[cursor..start]);

        let rest = &template[start + 2..];
        let Some(rel_end) = rest.find("}}") else {
            out.push_str(&template[start..]);
            cursor = template.len();
            break;
        };

        let raw_expr = &rest[..rel_end];
        let expr = raw_expr.trim();
        let next_cursor = start + 2 + rel_end + 2;

        if expr.starts_with("secret:") {
            return Err(WidgetPkgError::InvalidManifest(
                "ai_prompt promptTemplate cannot reference {{secret:...}} placeholders".into(),
            ));
        } else if expr == "cwd" {
            out.push_str(cwd);
        } else if expr == "widget.id" {
            out.push_str(&manifest.id);
        } else if expr == "widget.name" {
            out.push_str(&manifest.name);
        } else if expr == "widget.renderer" {
            out.push_str(manifest.renderer.as_str());
        } else if expr == "toContext" || expr == "context" {
            let ctx_str = cached_context.get_or_insert_with(|| {
                build_widget_context_summary(
                    manifest,
                    state,
                    config_schema,
                    effective_config,
                    cwd,
                    payload,
                )
            });
            out.push_str(ctx_str);
        } else if expr == "state" {
            out.push_str(
                &serde_json::to_string_pretty(&clean_state).unwrap_or_else(|_| "{}".into()),
            );
        } else if let Some(path) = expr.strip_prefix("state.") {
            if let Some(found) = lookup_dot_path(&clean_state, path) {
                out.push_str(&format_scalar_or_json(found));
            }
        } else if let Some(key) = expr
            .strip_prefix("config:")
            .or_else(|| expr.strip_prefix("config."))
        {
            out.push_str(&resolve_non_secret_config_string(
                config_schema,
                effective_config,
                key.trim(),
            )?);
        } else if expr == "payload" {
            if let Some(p) = &clean_payload {
                out.push_str(&serde_json::to_string_pretty(p).unwrap_or_else(|_| "{}".into()));
            }
        } else if let Some(path) = expr.strip_prefix("payload.") {
            if let Some(p) = &clean_payload {
                if let Some(found) = lookup_dot_path(p, path) {
                    out.push_str(&format_scalar_or_json(found));
                }
            }
        } else {
            // Preserve unknown `{{...}}` literally (e.g. JSON or code examples inside instructions)
            out.push_str(&template[start..next_cursor]);
        }

        cursor = next_cursor;
    }

    if cursor < template.len() {
        out.push_str(&template[cursor..]);
    }

    Ok(out)
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WidgetPermissions {
    #[serde(default)]
    pub network: Vec<String>,
    #[serde(default)]
    pub commands: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub resolvers: Vec<String>,
}

impl WidgetPermissions {
    /// Returns true when every network host, command, and shared resolver requested by `self` is
    /// already present in `granted`. Used to block silent privilege escalation on artifact updates.
    pub fn is_subset_of(&self, granted: &WidgetPermissions) -> bool {
        let granted_net: HashSet<&str> = granted.network.iter().map(String::as_str).collect();
        let granted_cmd: HashSet<&str> = granted.commands.iter().map(String::as_str).collect();
        let granted_res: HashSet<&str> = granted.resolvers.iter().map(String::as_str).collect();
        self.network
            .iter()
            .all(|host| granted_net.contains(host.as_str()))
            && self
                .commands
                .iter()
                .all(|cmd| granted_cmd.contains(cmd.as_str()))
            && self
                .resolvers
                .iter()
                .all(|res| granted_res.contains(res.as_str()))
    }
}

pub(crate) fn validate_permissions(permissions: &WidgetPermissions) -> Result<(), WidgetPkgError> {
    for entry in &permissions.network {
        if entry.trim().is_empty()
            || entry.contains('*')
            || entry.contains("{{")
            || entry.contains("}}")
            || contains_control_chars(entry)
            || entry.chars().any(char::is_whitespace)
        {
            return Err(WidgetPkgError::NetworkPermissionDenied(format!(
                "wildcard, invalid, or templated host '{entry}' is forbidden in permissions.network"
            )));
        }
        let host_part = entry.split(':').next().unwrap_or(entry);
        if is_cloud_metadata_host(host_part) {
            return Err(WidgetPkgError::BlockedCloudMetadata(entry.clone()));
        }
    }

    for entry in &permissions.commands {
        if entry.contains('*')
            || entry.contains("{{")
            || entry.contains("}}")
            || entry.trim().is_empty()
            || contains_control_chars(entry)
            || entry
                .chars()
                .any(|c| c.is_whitespace() || ";|&$`><".contains(c))
        {
            return Err(WidgetPkgError::CommandPermissionDenied(format!(
                "invalid, wildcard, or templated command '{entry}' in permissions.commands"
            )));
        }
        if is_forbidden_shell(entry) {
            return Err(WidgetPkgError::ShellCommandForbidden(entry.clone()));
        }
    }

    for entry in &permissions.resolvers {
        if !is_valid_resolver_ident(entry) {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "invalid shared resolver id '{entry}' in permissions.resolvers"
            )));
        }
    }

    Ok(())
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct WidgetConfigFieldI18n {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placeholder: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct WidgetNotificationPresetI18n {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct WidgetLocaleBundle {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub actions: HashMap<String, String>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub config_schema: HashMap<String, WidgetConfigFieldI18n>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub notification_presets: HashMap<String, WidgetNotificationPresetI18n>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum WidgetArtifactKind {
    Markdown,
    Html,
    Pr,
    Rich,
    Graph,
}

impl WidgetArtifactKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Markdown => "markdown",
            Self::Html => "html",
            Self::Pr => "pr",
            Self::Rich => "rich",
            Self::Graph => "graph",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "markdown" => Some(Self::Markdown),
            "html" => Some(Self::Html),
            "pr" => Some(Self::Pr),
            "rich" => Some(Self::Rich),
            "graph" => Some(Self::Graph),
            _ => None,
        }
    }
}

fn default_artifact_version() -> u32 {
    1
}

/// Validate an optional external artifact `sourceUrl`, strictly permitting only `http://` and `https://`.
pub fn validate_artifact_source_url(raw: &str) -> Result<String, WidgetPkgError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || contains_control_chars(trimmed) {
        return Err(WidgetPkgError::InvalidManifest(
            "artifact.sourceUrl cannot be empty or contain control characters".into(),
        ));
    }
    let parsed = url::Url::parse(trimmed).map_err(|e| {
        WidgetPkgError::InvalidManifest(format!("invalid artifact.sourceUrl '{trimmed}': {e}"))
    })?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "artifact.sourceUrl only allows http:// or https:// (got '{}')",
            parsed.scheme()
        )));
    }
    let host = parsed.host_str().unwrap_or_default().trim();
    if host.is_empty() {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "artifact.sourceUrl '{trimmed}' is missing a valid host"
        )));
    }
    if is_cloud_metadata_host(host) {
        return Err(WidgetPkgError::BlockedCloudMetadata(host.to_string()));
    }
    Ok(trimmed.to_string())
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ArtifactLiveStatus {
    #[default]
    Static,
    PendingApproval,
    Active,
}

impl ArtifactLiveStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Static => "static",
            Self::PendingApproval => "pending_approval",
            Self::Active => "active",
        }
    }

    pub fn is_static(&self) -> bool {
        matches!(self, Self::Static)
    }
}

fn validate_live_proposal_topic(raw: &str, context: &str) -> Result<(), WidgetPkgError> {
    let topic = raw.trim();
    if topic.is_empty() || topic != raw || contains_control_chars(topic) {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "{context} contains empty or malformed topic '{raw}'"
        )));
    }
    if topic.starts_with("hub.") {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "{context} cannot target reserved system topic '{topic}'"
        )));
    }
    if topic.len() > 128
        || !topic
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
    {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "{context} has invalid topic '{topic}'"
        )));
    }
    Ok(())
}

/// Maximum number of auto-feedback rules allowed on a single live artifact card.
pub const MAX_ACP_FEEDBACK_RULES_PER_ARTIFACT: usize = 4;

/// Default anti-spam cooldown in seconds for artifact monitor `acpFeedback` rules.
pub const DEFAULT_ACP_FEEDBACK_COOLDOWN_SEC: u64 = 60;

/// Deterministic ID prefix for `NotificationRule` records managed by an artifact's `acpFeedback`.
pub const ARTIFACT_FEEDBACK_RULE_ID_PREFIX: &str = "artifact-fb:";

pub fn artifact_feedback_rule_id(widget_id: &str, index: usize) -> String {
    format!("{ARTIFACT_FEEDBACK_RULE_ID_PREFIX}{widget_id}:{index}")
}

pub fn is_artifact_feedback_rule_id(rule_id: &str) -> bool {
    rule_id.starts_with(ARTIFACT_FEEDBACK_RULE_ID_PREFIX)
}

pub fn is_artifact_feedback_rule_for_widget(rule_id: &str, widget_id: &str) -> bool {
    let Some(rest) = rule_id.strip_prefix(ARTIFACT_FEEDBACK_RULE_ID_PREFIX) else {
        return false;
    };
    let Some(suffix) = rest.strip_prefix(widget_id) else {
        return false;
    };
    suffix.starts_with(':')
}

fn default_acp_feedback_cooldown_sec() -> u64 {
    DEFAULT_ACP_FEEDBACK_COOLDOWN_SEC
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactAcpFeedbackProposal {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub topic: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_session_id: Option<String>,
    #[serde(default)]
    pub match_mode: ConditionMatchMode,
    #[serde(default)]
    pub conditions: Vec<NotificationCondition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_template: Option<String>,
    #[serde(default = "default_acp_feedback_cooldown_sec")]
    pub cooldown_sec: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dedup_key_template: Option<String>,
    #[serde(default)]
    pub dedup_ttl_sec: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
}

impl Default for ArtifactAcpFeedbackProposal {
    fn default() -> Self {
        Self {
            topic: None,
            target_session_id: None,
            match_mode: ConditionMatchMode::All,
            conditions: Vec::new(),
            prompt_template: None,
            cooldown_sec: DEFAULT_ACP_FEEDBACK_COOLDOWN_SEC,
            dedup_key_template: None,
            dedup_ttl_sec: 0,
            summary: None,
        }
    }
}

/// Fully resolved & normalized feedback rule derived from an `ArtifactAcpFeedbackProposal`.
#[derive(Debug, Clone, PartialEq)]
pub struct ResolvedArtifactAcpFeedback {
    pub topic: String,
    pub target_session_id: String,
    pub match_mode: ConditionMatchMode,
    pub conditions: Vec<NotificationCondition>,
    pub prompt_template: String,
    pub cooldown_sec: u64,
    pub dedup_key_template: Option<String>,
    pub dedup_ttl_sec: u64,
    pub summary: Option<String>,
}

fn deserialize_acp_feedback_list<'de, D>(
    deserializer: D,
) -> Result<Vec<ArtifactAcpFeedbackProposal>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum OneOrMany {
        Null(()),
        One(ArtifactAcpFeedbackProposal),
        Many(Vec<ArtifactAcpFeedbackProposal>),
    }

    match Option::<OneOrMany>::deserialize(deserializer)? {
        None | Some(OneOrMany::Null(())) => Ok(Vec::new()),
        Some(OneOrMany::One(item)) => Ok(vec![item]),
        Some(OneOrMany::Many(items)) => Ok(items),
    }
}

fn validate_acp_feedback_topic(raw: &str, context: &str) -> Result<String, WidgetPkgError> {
    let topic = raw.trim();
    if topic.is_empty() || contains_control_chars(topic) || topic.chars().any(char::is_whitespace) {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "{context} contains empty or malformed topic '{raw}'"
        )));
    }
    if topic.starts_with("hub.") {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "{context} cannot target reserved system topic '{topic}'"
        )));
    }
    if topic.len() > 128
        || !topic
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '*'))
    {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "{context} has invalid topic '{topic}'"
        )));
    }
    Ok(topic.to_string())
}

fn is_single_feedback_within_approved(
    proposed: &ResolvedArtifactAcpFeedback,
    approved: &ResolvedArtifactAcpFeedback,
) -> bool {
    if proposed.target_session_id != approved.target_session_id {
        return false;
    }
    if proposed.topic != approved.topic {
        return false;
    }
    if proposed.prompt_template != approved.prompt_template {
        return false;
    }
    if proposed.cooldown_sec < approved.cooldown_sec {
        return false;
    }
    if approved.dedup_key_template.is_some()
        && (proposed.dedup_key_template != approved.dedup_key_template
            || proposed.dedup_ttl_sec < approved.dedup_ttl_sec)
    {
        return false;
    }

    if !approved.conditions.is_empty() {
        if proposed.conditions.is_empty() {
            return false;
        }
        if approved.match_mode == ConditionMatchMode::All
            && proposed.match_mode == ConditionMatchMode::Any
            && proposed.conditions.len() > 1
        {
            return false;
        }
        match proposed.match_mode {
            ConditionMatchMode::All => {
                // Under AND, every previously required condition must still be present (adding more ANDs is stricter).
                if approved.match_mode == ConditionMatchMode::All {
                    if !approved
                        .conditions
                        .iter()
                        .all(|old_c| proposed.conditions.contains(old_c))
                    {
                        return false;
                    }
                } else {
                    // Switching OR -> AND is stricter only if at least one previous OR branch is required.
                    if !approved
                        .conditions
                        .iter()
                        .any(|old_c| proposed.conditions.contains(old_c))
                    {
                        return false;
                    }
                }
            }
            ConditionMatchMode::Any => {
                // Under OR, every proposed branch must have been allowed by the approved rule.
                if !proposed
                    .conditions
                    .iter()
                    .all(|new_c| approved.conditions.contains(new_c))
                {
                    return false;
                }
            }
        }
    }

    true
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactLiveProposal {
    #[serde(default)]
    pub topics: Vec<String>,
    #[serde(default)]
    pub sources: Vec<DataSourceSpec>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub resolvers: Vec<ResolverSpec>,
    #[serde(default)]
    pub permissions: WidgetPermissions,
    #[serde(default)]
    pub actions: Vec<ActionSpec>,
    #[serde(
        default,
        skip_serializing_if = "Vec::is_empty",
        deserialize_with = "deserialize_acp_feedback_list"
    )]
    pub acp_feedback: Vec<ArtifactAcpFeedbackProposal>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub logic_js: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
}

impl ArtifactLiveProposal {
    /// Validate proposed live data sources, permissions, controlled actions, and optional logicJs
    /// against the exact same static security rules as standard Widget Packages.
    pub fn validate(&self, config_schema: &Value) -> Result<(), WidgetPkgError> {
        if self.sources.is_empty() && self.topics.is_empty() && self.actions.is_empty() {
            return Err(WidgetPkgError::InvalidManifest(
                "artifact.liveProposal must declare at least one source, topic, or action".into(),
            ));
        }

        validate_permissions(&self.permissions)?;

        let resolver_catalog =
            validate_resolvers(&self.resolvers, &self.permissions, config_schema)?;

        for topic in &self.topics {
            validate_live_proposal_topic(topic, "artifact.liveProposal.topics")?;
        }

        let mut seen_source_ids = HashSet::new();
        for src in &self.sources {
            let sid = src.id.trim();
            if sid.is_empty() || sid.len() > 64 || contains_control_chars(sid) {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "artifact.liveProposal source id '{}' is invalid",
                    src.id
                )));
            }
            if !seen_source_ids.insert(sid) {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "duplicate source id '{sid}' in artifact.liveProposal"
                )));
            }
            validate_live_proposal_topic(
                &src.topic,
                &format!("artifact.liveProposal source '{sid}'"),
            )?;

            match src.source_type.as_str() {
                "local_command" | "http_poll" => {
                    validate_data_source(src, &self.permissions, config_schema, &resolver_catalog)?;
                }
                "push" => {
                    if !src.url.trim().is_empty()
                        || src.command.as_deref().is_some_and(|c| !c.trim().is_empty())
                        || !src.args.is_empty()
                    {
                        return Err(WidgetPkgError::InvalidManifest(format!(
                            "push source '{sid}' in artifact.liveProposal must not declare 'url', 'command', or 'args'"
                        )));
                    }
                }
                other => {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "unsupported source type '{other}' in artifact.liveProposal (expected local_command, http_poll, or push)"
                    )));
                }
            }
        }

        let mut seen_action_ids = HashSet::new();
        for action in &self.actions {
            if action.id.trim().is_empty() || action.label.trim().is_empty() {
                return Err(WidgetPkgError::InvalidManifest(
                    "artifact.liveProposal action id and label cannot be empty".into(),
                ));
            }
            if !seen_action_ids.insert(action.id.as_str()) {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "duplicate action id '{}' in artifact.liveProposal",
                    action.id
                )));
            }
            validate_action(action, &self.permissions, config_schema, &resolver_catalog)?;
        }

        if let Some(code) = &self.logic_js {
            if !code.trim().is_empty() {
                if code.len() > crate::package::MAX_PACKAGE_BYTES / 2 {
                    return Err(WidgetPkgError::PackageTooLarge(code.len()));
                }
                crate::package::scan_sandbox_code("liveProposal.logicJs", code)?;
            }
        }

        if let Some(summary) = &self.summary {
            if summary.trim().len() > 400 || contains_control_chars(summary) {
                return Err(WidgetPkgError::InvalidManifest(
                    "artifact.liveProposal.summary exceeds 400 chars or contains control characters"
                        .into(),
                ));
            }
        }

        self.validate_acp_feedback(None)?;

        Ok(())
    }

    /// Return the default monitoring topic for `acpFeedback` entries: first declared source topic,
    /// falling back to the first declared topic when sources are push-via-topics only.
    pub fn primary_feedback_topic(&self) -> Option<String> {
        self.sources
            .iter()
            .map(|s| s.topic.trim())
            .find(|t| !t.is_empty())
            .or_else(|| self.topics.iter().map(|t| t.trim()).find(|t| !t.is_empty()))
            .map(ToString::to_string)
    }

    /// Validate `acpFeedback` items (optionally requiring resolvable `targetSessionId` when
    /// `default_source_session_id` context is known).
    pub fn validate_acp_feedback(
        &self,
        default_source_session_id: Option<&str>,
    ) -> Result<(), WidgetPkgError> {
        if self.acp_feedback.len() > MAX_ACP_FEEDBACK_RULES_PER_ARTIFACT {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "artifact.liveProposal.acpFeedback cannot exceed {MAX_ACP_FEEDBACK_RULES_PER_ARTIFACT} rules (got {})",
                self.acp_feedback.len()
            )));
        }

        let default_topic = self.primary_feedback_topic();
        for (idx, fb) in self.acp_feedback.iter().enumerate() {
            let ctx = format!("artifact.liveProposal.acpFeedback[{idx}]");
            match fb.topic.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                Some(explicit) => {
                    validate_acp_feedback_topic(explicit, &ctx)?;
                }
                None => {
                    let Some(ref fallback) = default_topic else {
                        return Err(WidgetPkgError::InvalidManifest(format!(
                            "{ctx} omits 'topic' and liveProposal declares no source or topic"
                        )));
                    };
                    validate_acp_feedback_topic(fallback, &ctx)?;
                }
            }

            if let Some(raw_sid) = fb.target_session_id.as_deref() {
                let trimmed = raw_sid.trim();
                if trimmed.is_empty() || trimmed.len() > 128 || contains_control_chars(trimmed) {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "{ctx}.targetSessionId cannot be empty or contain control characters"
                    )));
                }
            } else if let Some(default_sid) = default_source_session_id {
                let trimmed = default_sid.trim();
                if trimmed.is_empty() || trimmed.len() > 128 || contains_control_chars(trimmed) {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "{ctx} requires a valid targetSessionId or artifact.sourceSessionId"
                    )));
                }
            }

            let _ = normalize_notification_conditions(fb.conditions.clone())?;

            if let Some(tpl) = fb.prompt_template.as_deref() {
                if tpl.contains('\0') {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "{ctx}.promptTemplate contains forbidden null byte"
                    )));
                }
                if tpl.chars().count() > 4000 {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "{ctx}.promptTemplate exceeds 4000 characters"
                    )));
                }
                if tpl.contains("{{secret:") {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "{ctx}.promptTemplate cannot reference secret placeholders"
                    )));
                }
            }

            if let Some(dedup) = fb.dedup_key_template.as_deref() {
                let _ = validate_dedup_key_template(dedup)?;
            }

            if let Some(summary) = fb.summary.as_deref() {
                if summary.trim().chars().count() > 400 || contains_control_chars(summary) {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "{ctx}.summary exceeds 400 chars or contains control characters"
                    )));
                }
            }
        }

        Ok(())
    }

    /// Resolve and normalize all `acpFeedback` entries against the proposal's primary topic and
    /// the artifact's `sourceSessionId`.
    pub fn resolved_acp_feedback(
        &self,
        default_source_session_id: Option<&str>,
    ) -> Result<Vec<ResolvedArtifactAcpFeedback>, WidgetPkgError> {
        self.validate_acp_feedback(default_source_session_id)?;
        let default_topic = self.primary_feedback_topic();
        let default_sid = default_source_session_id
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let mut out = Vec::with_capacity(self.acp_feedback.len());
        for (idx, fb) in self.acp_feedback.iter().enumerate() {
            let ctx = format!("artifact.liveProposal.acpFeedback[{idx}]");
            let topic = fb
                .topic
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .or_else(|| default_topic.clone())
                .ok_or_else(|| {
                    WidgetPkgError::InvalidManifest(format!("{ctx} cannot resolve a target topic"))
                })?;
            let topic = validate_acp_feedback_topic(&topic, &ctx)?;

            let target_session_id = fb
                .target_session_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or(default_sid)
                .ok_or_else(|| {
                    WidgetPkgError::InvalidManifest(format!(
                        "{ctx} requires targetSessionId or artifact.sourceSessionId"
                    ))
                })?
                .to_string();

            let conditions = normalize_notification_conditions(fb.conditions.clone())?;
            let prompt_template = fb
                .prompt_template
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(DEFAULT_ACP_PROMPT_TEMPLATE)
                .to_string();
            let dedup_key_template = fb
                .dedup_key_template
                .as_deref()
                .map(validate_dedup_key_template)
                .transpose()?
                .flatten();
            let summary = fb
                .summary
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string);

            out.push(ResolvedArtifactAcpFeedback {
                topic,
                target_session_id,
                match_mode: fb.match_mode,
                conditions,
                prompt_template,
                cooldown_sec: fb.cooldown_sec,
                dedup_key_template,
                dedup_ttl_sec: fb.dedup_ttl_sec,
                summary,
            });
        }
        Ok(out)
    }

    /// Returns true when every proposed `acpFeedback` entry is already covered by (and no looser
    /// than) `approved`. Adding rules, changing target session/topic/prompt, relaxing conditions,
    /// or shortening cooldown returns `false` so the artifact drops back to `pending_approval`.
    pub fn is_acp_feedback_within_approved(
        &self,
        approved: Option<&ArtifactLiveProposal>,
        prev_source_session: Option<&str>,
        next_source_session: Option<&str>,
    ) -> bool {
        if self.acp_feedback.is_empty() {
            return true;
        }
        let Some(prev) = approved else {
            return false;
        };
        if prev.acp_feedback.is_empty() || self.acp_feedback.len() > prev.acp_feedback.len() {
            return false;
        }
        let Ok(proposed_list) = self.resolved_acp_feedback(next_source_session) else {
            return false;
        };
        let Ok(approved_list) = prev.resolved_acp_feedback(prev_source_session) else {
            return false;
        };

        proposed_list.iter().all(|prop| {
            approved_list
                .iter()
                .any(|appr| is_single_feedback_within_approved(prop, appr))
        })
    }

    /// Return the deduplicated list of Event Bus topics subscribed by this live proposal.
    pub fn resolved_topics(&self) -> Vec<String> {
        let mut out = Vec::new();
        let mut seen = HashSet::new();
        for topic in &self.topics {
            let trimmed = topic.trim();
            if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
                out.push(trimmed.to_string());
            }
        }
        for src in &self.sources {
            let trimmed = src.topic.trim();
            if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
                out.push(trimmed.to_string());
            }
        }
        out
    }

    /// Return only pull/command sources that must be scheduled by the Rust EventBus
    /// (`push` sources are represented solely as subscribed topics).
    pub fn non_push_sources(&self) -> Vec<DataSourceSpec> {
        self.sources
            .iter()
            .filter(|src| src.source_type != "push")
            .cloned()
            .collect()
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum CascadeArtifactsPolicy {
    #[default]
    Keep,
    Archive,
    Delete,
}

impl CascadeArtifactsPolicy {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Keep => "keep",
            Self::Archive => "archive",
            Self::Delete => "delete",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "keep" => Some(Self::Keep),
            "archive" => Some(Self::Archive),
            "delete" => Some(Self::Delete),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AffectedArtifactsSummary {
    pub action: CascadeArtifactsPolicy,
    pub count: usize,
    #[serde(default)]
    pub widget_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WidgetArtifactMeta {
    pub kind: WidgetArtifactKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_session_id: Option<String>,
    pub artifact_id: String,
    #[serde(default = "default_artifact_version")]
    pub version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_mtime_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_managed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub live_proposal: Option<ArtifactLiveProposal>,
    #[serde(default, skip_serializing_if = "ArtifactLiveStatus::is_static")]
    pub live_status: ArtifactLiveStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived_from_canvas_id: Option<String>,
}

impl WidgetArtifactMeta {
    pub fn validate(&self) -> Result<(), WidgetPkgError> {
        self.validate_with_config_schema(&serde_json::json!({}))
    }

    pub fn validate_with_config_schema(&self, config_schema: &Value) -> Result<(), WidgetPkgError> {
        let aid = self.artifact_id.trim();
        if aid.is_empty()
            || aid.len() > 128
            || contains_control_chars(aid)
            || aid != self.artifact_id
        {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "invalid artifact.artifactId '{}'",
                self.artifact_id
            )));
        }
        if self.version == 0 {
            return Err(WidgetPkgError::InvalidManifest(
                "artifact.version must be >= 1".into(),
            ));
        }
        if let Some(sid) = &self.source_session_id {
            let trimmed = sid.trim();
            if trimmed.is_empty() || trimmed.len() > 128 || contains_control_chars(trimmed) {
                return Err(WidgetPkgError::InvalidManifest(
                    "artifact.sourceSessionId cannot be empty or contain control characters".into(),
                ));
            }
        }
        if let Some(url_str) = &self.source_url {
            validate_artifact_source_url(url_str)?;
        }
        if let Some(path_str) = &self.source_path {
            let trimmed = path_str.trim();
            if trimmed.is_empty() || trimmed.len() > 1024 || contains_control_chars(trimmed) {
                return Err(WidgetPkgError::InvalidManifest(
                    "artifact.sourcePath cannot be empty or contain control characters".into(),
                ));
            }
        }
        if let Some(hash_str) = &self.source_hash {
            let trimmed = hash_str.trim();
            if trimmed.is_empty() || trimmed.len() > 128 || contains_control_chars(trimmed) {
                return Err(WidgetPkgError::InvalidManifest(
                    "artifact.sourceHash cannot be empty or contain control characters".into(),
                ));
            }
        }
        if self.live_status == ArtifactLiveStatus::PendingApproval && self.live_proposal.is_none() {
            return Err(WidgetPkgError::InvalidManifest(
                "artifact with liveStatus 'pending_approval' must include a liveProposal".into(),
            ));
        }
        if let Some(proposal) = &self.live_proposal {
            proposal.validate(config_schema)?;
            if !proposal.acp_feedback.is_empty() {
                let _ = proposal.resolved_acp_feedback(self.source_session_id.as_deref())?;
            }
        }
        if let Some(cid) = &self.archived_from_canvas_id {
            let trimmed = cid.trim();
            if trimmed.is_empty() || trimmed.len() > 128 || contains_control_chars(trimmed) {
                return Err(WidgetPkgError::InvalidManifest(
                    "artifact.archivedFromCanvasId cannot be empty or contain control characters"
                        .into(),
                ));
            }
        }
        Ok(())
    }
}

fn artifact_meta_context_snippet(
    meta: &WidgetArtifactMeta,
    title: &str,
    summary: Option<&str>,
) -> Result<String, WidgetPkgError> {
    let meta_json = serde_json::to_string(&serde_json::json!({
        "artifactId": meta.artifact_id,
        "kind": meta.kind.as_str(),
        "version": meta.version,
        "title": title,
        "sourceSessionId": meta.source_session_id,
        "sourceUrl": meta.source_url,
        "sourcePath": meta.source_path,
        "sourceMtimeMs": meta.source_mtime_ms,
        "sourceHash": meta.source_hash,
        "sourceManaged": meta.source_managed,
        "summary": summary,
        "liveStatus": meta.live_status.as_str(),
    }))?;

    Ok(format!(
        r#"const ARTIFACT_META = {meta_json};

export function toContext(state) {{
  const safeState = state && typeof state === 'object' ? state : {{}};
  const base = {{
    artifactId: ARTIFACT_META.artifactId,
    kind: ARTIFACT_META.kind,
    version: ARTIFACT_META.version,
    liveStatus: ARTIFACT_META.liveStatus,
    title: typeof safeState.title === 'string' && safeState.title.trim() ? safeState.title : ARTIFACT_META.title,
    sourceSessionId: ARTIFACT_META.sourceSessionId ?? null,
    sourceUrl: ARTIFACT_META.sourceUrl ?? null,
    sourcePath: ARTIFACT_META.sourcePath ?? null,
    summary: ARTIFACT_META.summary ?? (typeof safeState.subtitle === 'string' ? safeState.subtitle : null),
  }};
  if (ARTIFACT_META.kind === 'markdown') {{
    const blocks = Array.isArray(safeState.blocks) ? safeState.blocks : [];
    const mdBlock = blocks.find((b) => b && b.type === 'markdown' && typeof b.content === 'string');
    return {{ ...base, markdown: mdBlock ? mdBlock.content : '' }};
  }}
  if (ARTIFACT_META.kind === 'pr') {{
    return {{ ...base, pr: safeState.pr ?? null, badge: safeState.badge ?? null }};
  }}
  if (ARTIFACT_META.kind === 'html') {{
    return {{ ...base, state: safeState }};
  }}
  if (ARTIFACT_META.kind === 'graph') {{
    const g = safeState.graph && typeof safeState.graph === 'object' ? safeState.graph : null;
    const proj = g && g.projection && typeof g.projection === 'object' ? g.projection : null;
    return {{
      ...base,
      activeBranchId: g ? g.activeBranchId ?? 'main' : 'main',
      branches: g && Array.isArray(g.branches) ? g.branches.map((b) => ({{ branchId: b.branchId, title: b.title, forkedFromBranch: b.forkedFromBranch ?? null, forkedFromSeq: b.forkedFromSeq ?? null }})) : [],
      stepSeq: proj ? proj.stepSeq ?? 0 : 0,
      totalSteps: proj ? proj.totalSteps ?? 0 : 0,
      groups: proj && Array.isArray(proj.groups) ? proj.groups.map((grp) => ({{ id: grp.id, title: grp.title }})) : [],
      nodes: proj && Array.isArray(proj.nodes) ? proj.nodes.map((n) => ({{ id: n.id, title: n.title, status: n.status, groupId: n.groupId ?? null, summary: n.summary ?? null, evidence: n.evidence ?? null, fileRef: n.fileRef ?? null }})) : [],
      edges: proj && Array.isArray(proj.edges) ? proj.edges.map((e) => ({{ from: e.from, to: e.to, kind: e.kind, label: e.label ?? null }})) : [],
      milestones: proj && Array.isArray(proj.milestones) ? proj.milestones.map((m) => ({{ seq: m.seq, title: m.title }})) : [],
    }};
  }}
  return {{
    ...base,
    badge: safeState.badge ?? null,
    blocks: Array.isArray(safeState.blocks) ? safeState.blocks : [],
  }};
}}"#
    ))
}

/// Build the default inert `logic.js` for a static or pending-approval artifact card.
pub fn build_artifact_static_logic_js(
    meta: &WidgetArtifactMeta,
    title: &str,
    summary: Option<&str>,
) -> Result<String, WidgetPkgError> {
    let ctx_snippet = artifact_meta_context_snippet(meta, title, summary)?;
    Ok(format!(
        r#"export function onEvent(_event, state) {{
  return state;
}}

{ctx_snippet}
"#
    ))
}

/// Build the sandboxed `logic.js` for an activated live artifact card.
/// Uses `proposal.logic_js` when supplied (after static scanning), otherwise falls back
/// to a safe general-purpose mapper that updates SchemaCard/PR/Markdown/HTML state on events.
pub fn build_artifact_live_logic_js(
    meta: &WidgetArtifactMeta,
    title: &str,
    summary: Option<&str>,
    proposal: &ArtifactLiveProposal,
) -> Result<String, WidgetPkgError> {
    if let Some(custom) = proposal
        .logic_js
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        crate::package::scan_sandbox_code("liveProposal.logicJs", custom)?;
        if custom.contains("toContext") {
            return Ok(custom.to_string());
        }
        let ctx_snippet = artifact_meta_context_snippet(meta, title, summary)?;
        return Ok(format!("{custom}\n\n{ctx_snippet}\n"));
    }

    let ctx_snippet = artifact_meta_context_snippet(meta, title, summary)?;
    Ok(format!(
        r#"function mapLiveTone(raw) {{
  const key = String(raw || '').trim().toLowerCase();
  if (['merged', 'approved', 'pass', 'passed', 'passing', 'success', 'ok', 'healthy', 'done'].includes(key)) return 'success';
  if (['fail', 'failed', 'failing', 'failure', 'error', 'closed', 'rejected', 'changes_requested', 'down'].includes(key)) return 'danger';
  if (['running', 'pending', 'queued', 'in_progress', 'review', 'warning', 'degraded'].includes(key)) return 'warning';
  if (['draft', 'wip', 'idle'].includes(key)) return 'muted';
  return 'accent';
}}

export function onEvent(event, state) {{
  const safeState = state && typeof state === 'object' ? {{ ...state }} : {{}};
  const payload = event && event.payload !== undefined ? event.payload : null;
  const ts = event && typeof event.ts === 'number' ? event.ts : Date.now();
  safeState.lastUpdatedAt = ts;
  safeState.livePulseTs = ts;

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {{
    safeState.liveData = payload;
    return safeState;
  }}

  if (ARTIFACT_META.kind === 'html') {{
    return {{ ...safeState, ...payload, liveData: payload, lastUpdatedAt: ts, livePulseTs: ts }};
  }}

  if (typeof payload.title === 'string' && payload.title.trim()) {{
    safeState.title = payload.title.trim();
  }}
  if (typeof payload.subtitle === 'string' && payload.subtitle.trim()) {{
    safeState.subtitle = payload.subtitle.trim();
  }}
  if (typeof payload.badge === 'string' && payload.badge.trim()) {{
    safeState.badge = payload.badge.trim();
  }}
  if (typeof payload.badgeTone === 'string' && payload.badgeTone.trim()) {{
    safeState.badgeTone = payload.badgeTone.trim();
  }}
  if (typeof payload.footer === 'string' && payload.footer.trim()) {{
    safeState.footer = payload.footer.trim();
  }}
  if (Array.isArray(payload.blocks) && payload.blocks.length > 0) {{
    safeState.blocks = payload.blocks;
  }}

  if (ARTIFACT_META.kind === 'markdown' && typeof payload.markdown === 'string' && payload.markdown.trim()) {{
    safeState.blocks = [{{ type: 'markdown', content: payload.markdown }}];
  }}

  if (ARTIFACT_META.kind === 'pr') {{
    const prevPr = safeState.pr && typeof safeState.pr === 'object' ? {{ ...safeState.pr }} : {{}};
    const nextStateRaw = typeof payload.state === 'string' ? payload.state : (typeof payload.status === 'string' ? payload.status : null);
    if (nextStateRaw) {{
      prevPr.status = nextStateRaw;
      if (!payload.badge) {{
        safeState.badge = nextStateRaw.toUpperCase();
        safeState.badgeTone = mapLiveTone(nextStateRaw);
      }}
    }}
    if (typeof payload.ci === 'string' && payload.ci.trim()) {{
      prevPr.ci = payload.ci.trim();
    }}
    if (typeof payload.reviewDecision === 'string' && payload.reviewDecision.trim()) {{
      prevPr.reviewDecision = payload.reviewDecision.trim();
    }}
    safeState.pr = prevPr;
  }}

  if (payload.status === 'error' && typeof payload.error === 'string' && payload.error.trim()) {{
    safeState.badge = 'ERROR';
    safeState.badgeTone = 'danger';
    safeState.footer = payload.error.trim();
  }} else if (!payload.badge && typeof payload.status === 'string' && payload.status.trim()) {{
    safeState.badge = payload.status.trim().toUpperCase();
    safeState.badgeTone = mapLiveTone(payload.status);
  }}

  safeState.liveData = payload;
  return safeState;
}}

{ctx_snippet}
"#
    ))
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
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub resolvers: Vec<ResolverSpec>,
    #[serde(default)]
    pub permissions: WidgetPermissions,
    #[serde(default)]
    pub config_schema: Value,
    #[serde(default)]
    pub actions: Vec<ActionSpec>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub notification_presets: Vec<crate::notifications::NotificationPreset>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub i18n: Option<HashMap<String, WidgetLocaleBundle>>,
    #[serde(default = "crate::default_true")]
    pub allow_ai_read: bool,
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub default_pinned: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artifact: Option<WidgetArtifactMeta>,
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

        validate_permissions(&self.permissions)?;

        validate_config_schema_definition(&self.config_schema)?;

        let resolver_catalog =
            validate_resolvers(&self.resolvers, &self.permissions, &self.config_schema)?;

        for src in &self.sources {
            validate_data_source(
                src,
                &self.permissions,
                &self.config_schema,
                &resolver_catalog,
            )?;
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
            validate_action(
                action,
                &self.permissions,
                &self.config_schema,
                &resolver_catalog,
            )?;
        }

        let mut seen_preset_ids = HashSet::new();
        for preset in &self.notification_presets {
            preset.validate()?;
            if !seen_preset_ids.insert(preset.id.as_str()) {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "duplicate notificationPreset id '{}'",
                    preset.id
                )));
            }
        }

        if let Some(i18n_map) = &self.i18n {
            for (locale_key, bundle) in i18n_map {
                if locale_key.trim().is_empty() || contains_control_chars(locale_key) {
                    return Err(WidgetPkgError::InvalidManifest(
                        "i18n locale key cannot be empty or contain control characters".into(),
                    ));
                }
                if let Some(name) = &bundle.name {
                    if name.trim().is_empty() || contains_control_chars(name) {
                        return Err(WidgetPkgError::InvalidManifest(format!(
                            "i18n.{locale_key}.name cannot be empty or contain control characters"
                        )));
                    }
                }
                if let Some(desc) = &bundle.description {
                    if contains_control_chars(desc) {
                        return Err(WidgetPkgError::InvalidManifest(format!(
                            "i18n.{locale_key}.description contains control characters"
                        )));
                    }
                }
                for (action_id, label) in &bundle.actions {
                    if action_id.trim().is_empty()
                        || label.trim().is_empty()
                        || contains_control_chars(label)
                    {
                        return Err(WidgetPkgError::InvalidManifest(format!(
                            "i18n.{locale_key}.actions.{action_id} cannot be empty or contain control characters"
                        )));
                    }
                }
                for (field_key, field_i18n) in &bundle.config_schema {
                    if field_key.trim().is_empty() {
                        return Err(WidgetPkgError::InvalidManifest(format!(
                            "i18n.{locale_key}.configSchema contains an empty field key"
                        )));
                    }
                    for val in [
                        &field_i18n.label,
                        &field_i18n.description,
                        &field_i18n.placeholder,
                    ]
                    .into_iter()
                    .flatten()
                    {
                        if contains_control_chars(val) {
                            return Err(WidgetPkgError::InvalidManifest(format!(
                                "i18n.{locale_key}.configSchema.{field_key} contains control characters"
                            )));
                        }
                    }
                }
            }
        }

        if let Some(artifact) = &self.artifact {
            artifact.validate_with_config_schema(&self.config_schema)?;
            if artifact.live_status == ArtifactLiveStatus::PendingApproval
                && (!self.permissions.network.is_empty()
                    || !self.permissions.commands.is_empty()
                    || !self.permissions.resolvers.is_empty()
                    || !self.sources.is_empty()
                    || !self.resolvers.is_empty()
                    || !self.actions.is_empty())
            {
                return Err(WidgetPkgError::InvalidManifest(
                    "pending_approval artifact cannot declare active permissions, sources, resolvers, or actions prior to user approval"
                        .into(),
                ));
            }
        }

        Ok(())
    }
}

fn validate_action(
    action: &ActionSpec,
    permissions: &WidgetPermissions,
    config_schema: &Value,
    resolver_catalog: &ResolverVarCatalog,
) -> Result<(), WidgetPkgError> {
    let has_type = !action.action_type.trim().is_empty();
    let trimmed_kind = action
        .kind
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if has_type && trimmed_kind.is_some_and(|k| k != action.action_type.trim()) {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "action '{}' has conflicting 'type' ('{}') and 'kind' ('{}')",
            action.id,
            action.action_type,
            trimmed_kind.unwrap_or_default()
        )));
    }

    let effective_kind = action.effective_kind();
    if effective_kind.is_empty() {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "action '{}' must specify 'type' or 'kind'",
            action.id
        )));
    }

    if effective_kind != "http_webhook"
        && (action.content_type.is_some() || !action.invalidate_on.is_empty())
    {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "action '{}' of kind '{}' cannot declare 'contentType' or 'invalidateOn'",
            action.id, effective_kind
        )));
    }

    match effective_kind {
        "http_webhook" => {
            let actx = format!("action '{}'", action.id);
            validate_url_template_against_permissions(&action.url, permissions)?;
            for tok in parse_template_tokens(&action.url)? {
                match tok {
                    TemplateToken::Config(key) => {
                        if is_secret_config_field(config_schema, &key) {
                            return Err(WidgetPkgError::NetworkPermissionDenied(format!(
                                "{actx} URL cannot reference secret field '{key}'; inject secrets in headers or body instead"
                            )));
                        }
                    }
                    TemplateToken::Resolver {
                        resolver_id,
                        var_name,
                    } => {
                        let Some(sensitive) =
                            resolver_catalog.get_var_sensitivity(&resolver_id, &var_name)
                        else {
                            return Err(WidgetPkgError::InvalidManifest(format!(
                                "{actx} URL references undefined resolver variable '{resolver_id}.{var_name}'"
                            )));
                        };
                        if sensitive {
                            return Err(WidgetPkgError::NetworkPermissionDenied(format!(
                                "{actx} URL cannot reference sensitive resolver variable '{resolver_id}.{var_name}'; inject sensitive values in headers or body only"
                            )));
                        }
                    }
                    TemplateToken::SharedResolver { shared_id, .. } => {
                        if !permissions.resolvers.iter().any(|r| r == &shared_id) {
                            return Err(WidgetPkgError::NetworkPermissionDenied(format!(
                                "{actx} URL references shared resolver '{shared_id}' which is not declared in permissions.resolvers"
                            )));
                        }
                    }
                    TemplateToken::Step { step_id, var_name } => {
                        return Err(WidgetPkgError::InvalidManifest(format!(
                            "{actx} URL cannot reference step variable '{step_id}.{var_name}'; use {{{{resolver:<id>.<var>}}}} instead"
                        )));
                    }
                    TemplateToken::Literal(_)
                    | TemplateToken::Secret(_)
                    | TemplateToken::SecretFromConfig(_) => {}
                }
            }
            for (hdr_key, hdr_val) in &action.headers {
                if contains_control_chars(hdr_key) || contains_control_chars(hdr_val) {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "{actx} header '{hdr_key}' contains forbidden control characters"
                    )));
                }
                for tok in parse_template_tokens(hdr_val)? {
                    validate_downstream_payload_token(&tok, &actx, permissions, resolver_catalog)?;
                }
            }
            validate_http_method(&action.method, &actx)?;
            validate_http_body_and_content_type(
                action.content_type,
                action.body.as_ref(),
                &actx,
                |tok| validate_downstream_payload_token(tok, &actx, permissions, resolver_catalog),
            )?;
            validate_invalidate_on(
                &action.invalidate_on,
                resolver_catalog,
                &permissions.resolvers,
                &actx,
            )?;
            Ok(())
        }
        "bus_publish" => {
            validate_bus_publish_topic(action.topic.as_deref(), &action.id)?;
            Ok(())
        }
        "ai_prompt" => {
            let tpl = action
                .prompt_template
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(|| {
                    WidgetPkgError::InvalidManifest(format!(
                        "ai_prompt action '{}' must specify a non-empty 'promptTemplate'",
                        action.id
                    ))
                })?;
            if tpl.contains('\0') {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "ai_prompt action '{}' promptTemplate contains forbidden null byte",
                    action.id
                )));
            }
            ensure_template_forbids_secrets(tpl, config_schema, &action.id, "promptTemplate")?;

            if let Some(raw_cwd) = action.cwd.as_deref() {
                if raw_cwd.trim().is_empty() || contains_control_chars(raw_cwd) {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "ai_prompt action '{}' has empty or invalid 'cwd'",
                        action.id
                    )));
                }
                ensure_template_forbids_secrets(raw_cwd, config_schema, &action.id, "cwd")?;
            }

            if let Some(raw_topic) = action.result_topic.as_deref() {
                validate_bus_publish_topic(Some(raw_topic), &action.id)?;
            }

            if let Some(raw_target) = action.result_target.as_deref() {
                let target = validate_ai_result_target(raw_target, &action.id)?;
                if target == AiResultTarget::TopicOnly
                    && action
                        .result_topic
                        .as_deref()
                        .map(str::trim)
                        .is_none_or(str::is_empty)
                {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "ai_prompt action '{}' with resultTarget 'topic' must specify 'resultTopic'",
                        action.id
                    )));
                }
            }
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
            resolvers: vec![],
            permissions: WidgetPermissions {
                network: vec!["127.0.0.1:11434".into()],
                commands: vec![],
                resolvers: vec![],
            },
            config_schema: json!({}),
            actions: vec![],
            notification_presets: vec![],
            i18n: None,
            allow_ai_read: true,
            default_pinned: false,
            artifact: None,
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
            ..ActionSpec::default()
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
            ..ActionSpec::default()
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
            ..ActionSpec::default()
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
            body: Some(json!({ "action": "publish_snippet" })),
            topic: Some("notes.updated".into()),
            ..ActionSpec::default()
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

    #[test]
    fn validates_notification_rules_presets_and_settings() {
        use crate::desktop::EdgeDirection;
        use crate::notifications::{
            ConditionMatchMode, ConditionOperator, NotificationActions, NotificationCondition,
            NotificationPreset, NotificationRule, NotificationSettings, OsNotificationAction,
            QuietHoursConfig,
        };

        let mut m = sample_manifest();
        m.notification_presets.push(NotificationPreset {
            id: "cpu-hot".into(),
            name: "CPU High".into(),
            description: Some("CPU sustained above 90%".into()),
            topic: "system.pulse".into(),
            match_mode: ConditionMatchMode::All,
            conditions: vec![NotificationCondition {
                path: "cpuPercent".into(),
                op: ConditionOperator::Gt,
                value: Some(json!(90)),
            }],
            for_sec: 60,
            cooldown_sec: 300,
            dedup_key_template: Some(" {{host}} ".into()),
            dedup_ttl_sec: 120,
            actions: NotificationActions {
                os_notification: Some(OsNotificationAction {
                    enabled: true,
                    title: "CPU High".into(),
                    body: "{{cpuPercent}}%".into(),
                }),
                highlight_widget_id: Some("com.pulsehub.sample".into()),
                summon_edge: Some(EdgeDirection::Right),
                route_to_acp_session: None,
            },
        });
        assert!(m.validate().is_ok());

        // Duplicate preset IDs must fail validation
        let dup_preset = m.notification_presets[0].clone();
        m.notification_presets.push(dup_preset);
        assert!(matches!(
            m.validate(),
            Err(WidgetPkgError::InvalidManifest(_))
        ));

        // Numeric condition without finite number fails normalization
        let bad_rule = NotificationRule {
            id: "r1".into(),
            name: "Bad".into(),
            enabled: true,
            topic: "system.pulse".into(),
            match_mode: ConditionMatchMode::All,
            conditions: vec![NotificationCondition {
                path: "cpuPercent".into(),
                op: ConditionOperator::Gt,
                value: Some(json!("not-a-number")),
            }],
            for_sec: 0,
            cooldown_sec: 300,
            dedup_key_template: None,
            dedup_ttl_sec: 0,
            actions: NotificationActions::default(),
            source_widget_id: None,
            created_at: 0,
            updated_at: 0,
        };
        assert!(matches!(
            bad_rule.normalized(),
            Err(WidgetPkgError::InvalidManifest(_))
        ));

        // Quiet hours normalization & validation
        let valid_settings = NotificationSettings {
            notifications_muted: true,
            quiet_hours: Some(QuietHoursConfig {
                enabled: true,
                start_hhmm: "23:5".into(),
                end_hhmm: "7:30".into(),
            }),
            auto_routing_paused: true,
            ..NotificationSettings::default()
        }
        .normalized()
        .expect("valid settings");
        assert!(valid_settings.auto_routing_paused);
        let qh = valid_settings.quiet_hours.expect("qh");
        assert_eq!(qh.start_hhmm, "23:05");
        assert_eq!(qh.end_hhmm, "07:30");

        let bad_settings = NotificationSettings {
            notifications_muted: false,
            quiet_hours: Some(QuietHoursConfig {
                enabled: true,
                start_hhmm: "25:00".into(),
                end_hhmm: "08:00".into(),
            }),
            auto_routing_paused: false,
            ..NotificationSettings::default()
        };
        assert!(bad_settings.normalized().is_err());

        // Enabled ACP routing requires targetSessionId and fills fallback prompt template when blank
        let invalid_acp_rule = NotificationRule {
            id: "r-acp-invalid".into(),
            name: "Route ACP Invalid".into(),
            enabled: true,
            topic: "repo.alert".into(),
            match_mode: ConditionMatchMode::All,
            conditions: Vec::new(),
            for_sec: 0,
            cooldown_sec: 0,
            dedup_key_template: None,
            dedup_ttl_sec: 0,
            actions: NotificationActions {
                route_to_acp_session: Some(crate::RouteToAcpSessionAction {
                    enabled: true,
                    target_session_id: "   ".into(),
                    prompt_template: "Check {{topic}}".into(),
                }),
                ..Default::default()
            },
            source_widget_id: None,
            created_at: 0,
            updated_at: 0,
        };
        assert!(matches!(
            invalid_acp_rule.normalized(),
            Err(WidgetPkgError::InvalidManifest(_))
        ));

        let normalized_acp_rule = NotificationRule {
            id: "r-acp-ok".into(),
            name: "Route ACP".into(),
            enabled: true,
            topic: "repo.alert".into(),
            match_mode: ConditionMatchMode::All,
            conditions: Vec::new(),
            for_sec: 0,
            cooldown_sec: 0,
            dedup_key_template: Some("  {{item.id}}  ".into()),
            dedup_ttl_sec: 180,
            actions: NotificationActions {
                route_to_acp_session: Some(crate::RouteToAcpSessionAction {
                    enabled: true,
                    target_session_id: "  sess-1  ".into(),
                    prompt_template: "  ".into(),
                }),
                ..Default::default()
            },
            source_widget_id: None,
            created_at: 0,
            updated_at: 0,
        }
        .normalized()
        .expect("valid ACP routing rule");
        assert_eq!(
            normalized_acp_rule.dedup_key_template.as_deref(),
            Some("{{item.id}}")
        );
        let route_action = normalized_acp_rule
            .actions
            .route_to_acp_session
            .expect("route_to_acp_session");
        assert_eq!(route_action.target_session_id, "sess-1");
        assert_eq!(
            route_action.prompt_template,
            crate::DEFAULT_ACP_PROMPT_TEMPLATE
        );
    }

    #[test]
    fn validates_optional_widget_manifest_i18n_and_keeps_legacy_compatible() {
        let legacy = sample_manifest();
        assert!(legacy.validate().is_ok());
        let serialized_legacy = serde_json::to_value(&legacy).expect("serialize legacy");
        assert!(serialized_legacy.get("i18n").is_none());

        let with_i18n: WidgetManifest = serde_json::from_value(json!({
            "schemaVersion": "1.0",
            "id": "com.pulsehub.sample-i18n",
            "name": "Sample",
            "version": "0.1.0",
            "author": "agent:test",
            "renderer": "schema",
            "defaultSize": { "w": 320, "h": 180 },
            "i18n": {
                "zh-CN": {
                    "name": "示例组件",
                    "actions": { "refresh": "刷新" },
                    "configSchema": {
                        "repo": { "label": "仓库", "description": "填写 owner/repo" }
                    }
                },
                "en-US": {
                    "name": "Sample Widget"
                }
            }
        }))
        .expect("deserialize manifest with i18n");
        assert!(with_i18n.validate().is_ok());
        assert_eq!(
            with_i18n
                .i18n
                .as_ref()
                .and_then(|m| m.get("zh-CN"))
                .and_then(|b| b.name.as_deref()),
            Some("示例组件")
        );

        let mut invalid = with_i18n.clone();
        if let Some(map) = invalid.i18n.as_mut() {
            if let Some(zh) = map.get_mut("zh-CN") {
                zh.name = Some("   ".into());
            }
        }
        assert!(invalid.validate().is_err());
    }

    #[test]
    fn validates_ai_prompt_actions_cwd_inheritance_and_template_rendering() {
        let mut m = sample_manifest();
        m.sources.clear();
        m.permissions.network.clear();
        m.config_schema = json!({
            "type": "object",
            "properties": {
                "repoPath": { "type": "string", "default": "." },
                "apiSecret": { "type": "string", "format": "secret" }
            }
        });

        let parsed: ActionSpec = serde_json::from_value(json!({
            "id": "summarize",
            "label": "总结改动 / 起草 Commit",
            "kind": "ai_prompt",
            "promptTemplate": "Dir={{cwd}}\nCard={{widget.name}}\n{{toContext}}\nRepo={{config:repoPath}}\nTitle={{state.title}}",
            "cwd": "{{config:repoPath}}",
            "resultTopic": "dev.git.summary",
            "resultTarget": "state.aiSummary"
        }))
        .expect("deserialize kind=ai_prompt");
        assert_eq!(parsed.effective_kind(), "ai_prompt");
        assert!(!parsed.requires_confirm, "ai_prompt defaults to one-click");
        m.actions.push(parsed.clone());
        assert!(m.validate().is_ok());

        // Roundtrips cleanly through WidgetPackage ZIP
        let pkg = WidgetPackage {
            manifest: m.clone(),
            logic_js: None,
            view_js: "export function render() { return false; }".into(),
            view_html: None,
        };
        let bytes = pkg.export_zip_bytes().expect("export ai_prompt zip");
        let restored = WidgetPackage::import_zip_bytes(&bytes).expect("import ai_prompt zip");
        assert_eq!(restored.manifest.actions, m.actions);

        // Rejects empty promptTemplate, secret references, reserved hub.* resultTopic, and invalid resultTarget
        let mut bad_tpl = m.clone();
        bad_tpl.actions[0].prompt_template = Some("   ".into());
        assert!(bad_tpl.validate().is_err());

        let mut leak_secret = m.clone();
        leak_secret.actions[0].prompt_template = Some("token={{secret:gh}}".into());
        assert!(leak_secret.validate().is_err());

        let mut leak_secret_cfg = m.clone();
        leak_secret_cfg.actions[0].prompt_template = Some("token={{config:apiSecret}}".into());
        assert!(leak_secret_cfg.validate().is_err());

        let mut bad_topic = m.clone();
        bad_topic.actions[0].result_topic = Some("hub.internal".into());
        assert!(bad_topic.validate().is_err());

        let mut bad_target = m.clone();
        bad_target.actions[0].result_target = Some("state.__proto__".into());
        assert!(bad_target.validate().is_err());

        // Resolves cwd inheritance: explicit/config -> card config -> global default -> fallback
        let cfg_repo = crate::config::resolve_effective_config(
            &m.config_schema,
            Some(&json!({ "repoPath": "/Users/dev/my-app", "apiSecret": "secret_name" })),
        );
        let resolved_repo = resolve_action_cwd(
            &parsed,
            &m.config_schema,
            &cfg_repo,
            Some("/Users/dev/global"),
            "/tmp",
        )
        .expect("resolve explicit repoPath");
        assert_eq!(resolved_repo, "/Users/dev/my-app");

        // Relative `.` inherits global default working dir
        let cfg_dot = crate::config::resolve_effective_config(&m.config_schema, None);
        let resolved_dot = resolve_action_cwd(
            &parsed,
            &m.config_schema,
            &cfg_dot,
            Some("/Users/dev/global"),
            "/tmp",
        )
        .expect("resolve dot to global");
        assert_eq!(resolved_dot, "/Users/dev/global");

        // Omitted action.cwd inherits card config repoPath, then global default
        let mut no_cwd_action = parsed.clone();
        no_cwd_action.cwd = None;
        let inherited_card_cwd = resolve_action_cwd(
            &no_cwd_action,
            &m.config_schema,
            &cfg_repo,
            Some("/Users/dev/global"),
            "/tmp",
        )
        .expect("inherit card config cwd");
        assert_eq!(inherited_card_cwd, "/Users/dev/my-app");

        // Renders template with context, state, and non-secret config while redacting inline image blobs
        let rendered = render_ai_prompt_template(
            parsed.prompt_template.as_deref().unwrap(),
            &m,
            &json!({
                "title": "pulse-hub",
                "subtitle": "main",
                "banner": format!("data:image/png;base64,{}", "A".repeat(400)),
                "items": [{ "title": "src/App.tsx", "detail": "modified" }]
            }),
            &m.config_schema,
            &cfg_repo,
            &resolved_repo,
            None,
        )
        .expect("render prompt");
        assert!(rendered.contains("Dir=/Users/dev/my-app"));
        assert!(rendered.contains("Card=Sample"));
        assert!(rendered.contains("Repo=/Users/dev/my-app"));
        assert!(rendered.contains("Title=pulse-hub"));
        assert!(rendered.contains("src/App.tsx"));
        assert!(!rendered.contains(&"A".repeat(400)));
        assert!(!rendered.contains("secret_name"));
    }
}
