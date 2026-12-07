use crate::config::{
    contains_control_chars, is_secret_config_field, is_valid_config_key, parse_template_tokens,
    validate_config_schema_definition, validate_url_template_against_permissions, TemplateToken,
};
use crate::error::WidgetPkgError;
use crate::sources::{
    is_cloud_metadata_host, is_forbidden_shell, validate_data_source, DataSourceSpec,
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
    #[serde(default = "crate::default_true")]
    pub requires_confirm: bool,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub body: Option<Value>,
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
    requires_confirm: Option<bool>,
    #[serde(default)]
    headers: HashMap<String, String>,
    #[serde(default)]
    body: Option<Value>,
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
            requires_confirm: true,
            headers: HashMap::new(),
            body: None,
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
            requires_confirm,
            headers: raw.headers,
            body: raw.body,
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
                TemplateToken::Secret(_) | TemplateToken::SecretFromConfig(_) => {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "ai_prompt action '{}' cwd cannot reference secrets",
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

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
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
}

impl WidgetArtifactMeta {
    pub fn validate(&self) -> Result<(), WidgetPkgError> {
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
        Ok(())
    }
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
            validate_action(action, &self.permissions, &self.config_schema)?;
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
            artifact.validate()?;
        }

        Ok(())
    }
}

fn validate_action(
    action: &ActionSpec,
    permissions: &WidgetPermissions,
    config_schema: &Value,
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

    match effective_kind {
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
            permissions: WidgetPermissions {
                network: vec!["127.0.0.1:11434".into()],
                commands: vec![],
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
