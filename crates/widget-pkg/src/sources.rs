use crate::config::{
    contains_control_chars, is_secret_config_field, parse_template_tokens,
    validate_source_interval_spec, validate_url_template_against_permissions, IntervalSpec,
    TemplateToken,
};
use crate::error::WidgetPkgError;
use crate::manifest::WidgetPermissions;
use crate::resolvers::{
    validate_http_body_and_content_type, validate_http_method, validate_invalidate_on,
    HttpContentType, ResolverInvalidationRule, ResolverVarCatalog,
};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::net::IpAddr;
use url::Url;

/// Cloud metadata IP explicitly blocked by security guardrails.
pub const CLOUD_METADATA_HOST: &str = "169.254.169.254";

/// Supported local AI agent engines for declarative `agent_monitor` sources.
pub const SUPPORTED_AGENT_MONITOR_ENGINES: &[&str] = &["claude", "codex", "agy", "opencode", "dsh"];
/// Default stale TTL (seconds) for pushed agent task updates (`agent.tasks.push`).
pub const DEFAULT_AGENT_STALE_TTL_SEC: u64 = 300;
/// Minimum allowed polling interval (milliseconds) for `agent_monitor` sources.
pub const MIN_AGENT_MONITOR_INTERVAL_MS: u64 = 500;
/// Default execution timeout (seconds) for `local_command` sources (accommodates network CLIs like `gh`).
pub const DEFAULT_LOCAL_COMMAND_TIMEOUT_SEC: u64 = 15;
/// Maximum allowed execution timeout (seconds) for `local_command` sources.
pub const MAX_LOCAL_COMMAND_TIMEOUT_SEC: u64 = 60;

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DataSourceSpec {
    pub id: String,
    #[serde(rename = "type")]
    pub source_type: String,
    #[serde(default)]
    pub url: String,
    #[serde(default = "default_get")]
    pub method: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content_type: Option<HttpContentType>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body: Option<Value>,
    #[serde(default)]
    pub interval_sec: IntervalSpec,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interval_ms: Option<u64>,
    pub topic: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub invalidate_on: Vec<ResolverInvalidationRule>,
    #[serde(default)]
    pub metrics: Vec<String>,
    #[serde(default)]
    pub engines: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stale_ttl_sec: Option<u64>,
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeout_sec: Option<u64>,
    #[serde(default)]
    pub priority: Option<String>,
}

impl Default for DataSourceSpec {
    fn default() -> Self {
        Self {
            id: String::new(),
            source_type: String::new(),
            url: String::new(),
            method: default_get(),
            content_type: None,
            body: None,
            interval_sec: IntervalSpec::Seconds(0),
            interval_ms: None,
            topic: String::new(),
            headers: HashMap::new(),
            invalidate_on: Vec::new(),
            metrics: Vec::new(),
            engines: Vec::new(),
            stale_ttl_sec: None,
            command: None,
            args: Vec::new(),
            timeout_sec: None,
            priority: None,
        }
    }
}

fn default_get() -> String {
    "GET".to_string()
}

/// Extract normalized `host` or `host:port` authority string from a URL.
pub fn extract_host_authority(raw_url: &str) -> Result<String, WidgetPkgError> {
    let parsed = Url::parse(raw_url)
        .map_err(|e| WidgetPkgError::InvalidManifest(format!("invalid URL '{raw_url}': {e}")))?;

    let scheme = parsed.scheme();
    if scheme != "http" && scheme != "https" {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "unsupported URL scheme '{scheme}' in '{raw_url}'"
        )));
    }

    let host = parsed
        .host_str()
        .ok_or_else(|| WidgetPkgError::InvalidManifest(format!("missing host in '{raw_url}'")))?;

    if is_cloud_metadata_host(host) {
        return Err(WidgetPkgError::BlockedCloudMetadata(host.to_string()));
    }

    Ok(match parsed.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_string(),
    })
}

/// Returns true if the host is the cloud instance metadata IP (169.254.169.254).
pub fn is_cloud_metadata_host(host: &str) -> bool {
    let trimmed = host.trim().trim_matches(|c| c == '[' || c == ']');
    if trimmed == CLOUD_METADATA_HOST {
        return true;
    }
    if let Ok(ip) = trimmed.parse::<IpAddr>() {
        return ip.to_string() == CLOUD_METADATA_HOST;
    }
    false
}

/// Validate a URL against a manifest's `permissions.network` whitelist.
/// Internal/LAN hosts (`localhost`, `127.0.0.1`, RFC1918, `::1`) are allowed when explicitly declared.
pub fn validate_url_against_permissions(
    raw_url: &str,
    permissions: &WidgetPermissions,
) -> Result<(), WidgetPkgError> {
    let authority = extract_host_authority(raw_url)?;
    let parsed = Url::parse(raw_url)
        .map_err(|e| WidgetPkgError::InvalidManifest(format!("invalid URL '{raw_url}': {e}")))?;
    let host_only = parsed.host_str().unwrap_or_default();

    let allowed = permissions
        .network
        .iter()
        .any(|entry| entry == &authority || entry == host_only);

    if !allowed {
        return Err(WidgetPkgError::NetworkPermissionDenied(format!(
            "host '{authority}' is not declared in permissions.network"
        )));
    }
    Ok(())
}

/// Returns true if `cmd` is a raw shell interpreter (forbidden to prevent `sh -c` injection).
pub fn is_forbidden_shell(cmd: &str) -> bool {
    let base = std::path::Path::new(cmd)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(cmd)
        .to_ascii_lowercase();
    matches!(
        base.as_str(),
        "sh" | "bash"
            | "zsh"
            | "fish"
            | "dash"
            | "cmd"
            | "cmd.exe"
            | "powershell"
            | "powershell.exe"
            | "pwsh"
            | "pwsh.exe"
    )
}

/// Validate a static `local_command` against forbidden shells, shell metacharacters, and whitelist.
pub fn validate_local_command(
    cmd: &str,
    permissions: &WidgetPermissions,
) -> Result<(), WidgetPkgError> {
    if cmd.contains("{{") || cmd.contains("}}") {
        return Err(WidgetPkgError::CommandPermissionDenied(format!(
            "command '{cmd}' cannot contain template placeholders"
        )));
    }
    if cmd
        .chars()
        .any(|c| c.is_whitespace() || ";|&$`><".contains(c))
    {
        return Err(WidgetPkgError::CommandPermissionDenied(format!(
            "command '{cmd}' contains forbidden whitespace or shell metacharacters"
        )));
    }
    if is_forbidden_shell(cmd) {
        return Err(WidgetPkgError::ShellCommandForbidden(cmd.to_string()));
    }
    if !permissions.commands.iter().any(|allowed| allowed == cmd) {
        return Err(WidgetPkgError::CommandPermissionDenied(format!(
            "command '{cmd}' is not declared in permissions.commands"
        )));
    }
    Ok(())
}

/// Validate a single declarative data source against manifest permissions, config schema, and resolvers.
pub(crate) fn validate_data_source(
    src: &DataSourceSpec,
    permissions: &WidgetPermissions,
    config_schema: &Value,
    resolver_catalog: &ResolverVarCatalog,
) -> Result<(), WidgetPkgError> {
    if src.topic.trim().is_empty() {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "source '{}' topic cannot be empty",
            src.id
        )));
    }
    if src.source_type != "http_poll"
        && (src.body.is_some() || src.content_type.is_some() || !src.invalidate_on.is_empty())
    {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "source '{}' of type '{}' cannot declare 'body', 'contentType', or 'invalidateOn'",
            src.id, src.source_type
        )));
    }
    match src.source_type.as_str() {
        "http_poll" => validate_http_poll_source(src, permissions, config_schema, resolver_catalog),
        "system_metrics" => validate_system_metrics_source(src, config_schema),
        "local_command" => validate_local_command_source(src, permissions, config_schema),
        "agent_monitor" => validate_agent_monitor_source(src, config_schema),
        other => Err(WidgetPkgError::InvalidManifest(format!(
            "unsupported source type '{other}'"
        ))),
    }
}

fn validate_http_poll_source(
    src: &DataSourceSpec,
    permissions: &WidgetPermissions,
    config_schema: &Value,
    resolver_catalog: &ResolverVarCatalog,
) -> Result<(), WidgetPkgError> {
    let sctx = format!("source '{}'", src.id);
    validate_source_interval_spec(config_schema, &src.id, &src.interval_sec)?;
    validate_http_method(&src.method, &sctx)?;
    validate_url_template_against_permissions(&src.url, permissions)?;
    for tok in parse_template_tokens(&src.url)? {
        match tok {
            TemplateToken::Config(key) => {
                if is_secret_config_field(config_schema, &key) {
                    return Err(WidgetPkgError::NetworkPermissionDenied(format!(
                        "{sctx} URL cannot reference secret field '{key}'; inject secrets in headers or body instead"
                    )));
                }
            }
            TemplateToken::Resolver {
                resolver_id,
                var_name,
            } => {
                let Some(sensitive) = resolver_catalog.get_var_sensitivity(&resolver_id, &var_name)
                else {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "{sctx} URL references undefined resolver variable '{resolver_id}.{var_name}'"
                    )));
                };
                if sensitive {
                    return Err(WidgetPkgError::NetworkPermissionDenied(format!(
                        "{sctx} URL cannot reference sensitive resolver variable '{resolver_id}.{var_name}'; inject sensitive values in headers or body only"
                    )));
                }
            }
            TemplateToken::Step { step_id, var_name } => {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "{sctx} URL cannot reference step variable '{step_id}.{var_name}'; use {{{{resolver:<id>.<var>}}}} instead"
                )));
            }
            TemplateToken::Literal(_)
            | TemplateToken::Secret(_)
            | TemplateToken::SecretFromConfig(_) => {}
        }
    }
    for (hdr_key, hdr_val) in &src.headers {
        if contains_control_chars(hdr_key) || contains_control_chars(hdr_val) {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "{sctx} header '{hdr_key}' contains forbidden control characters"
            )));
        }
        for tok in parse_template_tokens(hdr_val)? {
            validate_downstream_payload_token(&tok, &sctx, resolver_catalog)?;
        }
    }
    validate_http_body_and_content_type(src.content_type, src.body.as_ref(), &sctx, |tok| {
        validate_downstream_payload_token(tok, &sctx, resolver_catalog)
    })?;
    validate_invalidate_on(&src.invalidate_on, resolver_catalog, &sctx)?;
    Ok(())
}

pub(crate) fn validate_downstream_payload_token(
    tok: &TemplateToken,
    context: &str,
    resolver_catalog: &ResolverVarCatalog,
) -> Result<(), WidgetPkgError> {
    match tok {
        TemplateToken::Resolver {
            resolver_id,
            var_name,
        } => {
            if resolver_catalog
                .get_var_sensitivity(resolver_id, var_name)
                .is_none()
            {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "{context} references undefined resolver variable '{resolver_id}.{var_name}'"
                )));
            }
            Ok(())
        }
        TemplateToken::Step { step_id, var_name } => Err(WidgetPkgError::InvalidManifest(format!(
            "{context} cannot reference step variable '{step_id}.{var_name}'; use {{{{resolver:<id>.<var>}}}} instead"
        ))),
        TemplateToken::Literal(_)
        | TemplateToken::Config(_)
        | TemplateToken::Secret(_)
        | TemplateToken::SecretFromConfig(_) => Ok(()),
    }
}

fn validate_system_metrics_source(
    src: &DataSourceSpec,
    config_schema: &Value,
) -> Result<(), WidgetPkgError> {
    validate_source_interval_spec(config_schema, &src.id, &src.interval_sec)?;
    const ALLOWED_METRICS: &[&str] = &["cpu", "memory"];
    if src.metrics.is_empty() {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "system_metrics source '{}' must specify at least one metric (cpu, memory)",
            src.id
        )));
    }
    for metric in &src.metrics {
        if !ALLOWED_METRICS.contains(&metric.as_str()) {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "unsupported system metric '{}' in source '{}'",
                metric, src.id
            )));
        }
    }
    Ok(())
}

fn validate_local_command_source(
    src: &DataSourceSpec,
    permissions: &WidgetPermissions,
    config_schema: &Value,
) -> Result<(), WidgetPkgError> {
    validate_source_interval_spec(config_schema, &src.id, &src.interval_sec)?;
    if let Some(timeout_sec) = src.timeout_sec {
        if timeout_sec == 0 || timeout_sec > MAX_LOCAL_COMMAND_TIMEOUT_SEC {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "local_command source '{}' timeoutSec must be between 1 and {MAX_LOCAL_COMMAND_TIMEOUT_SEC}",
                src.id
            )));
        }
    }
    let cmd = src
        .command
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            WidgetPkgError::InvalidManifest(format!(
                "local_command source '{}' must specify 'command'",
                src.id
            ))
        })?;
    validate_local_command(cmd, permissions)?;
    for arg in &src.args {
        if contains_control_chars(arg) {
            return Err(WidgetPkgError::CommandPermissionDenied(format!(
                "local_command source '{}' arg contains control characters",
                src.id
            )));
        }
        for tok in parse_template_tokens(arg)? {
            match tok {
                TemplateToken::Config(key) => {
                    if is_secret_config_field(config_schema, &key) {
                        return Err(WidgetPkgError::CommandPermissionDenied(format!(
                            "local_command source '{}' args cannot reference secret field '{key}'",
                            src.id
                        )));
                    }
                }
                TemplateToken::Secret(_) | TemplateToken::SecretFromConfig(_) => {
                    return Err(WidgetPkgError::CommandPermissionDenied(format!(
                        "local_command source '{}' args cannot reference {{{{secret:...}}}}",
                        src.id
                    )));
                }
                TemplateToken::Resolver { .. } | TemplateToken::Step { .. } => {
                    return Err(WidgetPkgError::CommandPermissionDenied(format!(
                        "local_command source '{}' args cannot reference resolver or step placeholders",
                        src.id
                    )));
                }
                TemplateToken::Literal(_) => {}
            }
        }
    }
    Ok(())
}

fn validate_agent_monitor_source(
    src: &DataSourceSpec,
    config_schema: &Value,
) -> Result<(), WidgetPkgError> {
    if let Some(ms) = src.interval_ms {
        if ms < MIN_AGENT_MONITOR_INTERVAL_MS {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "agent_monitor source '{}' intervalMs must be >= {MIN_AGENT_MONITOR_INTERVAL_MS}",
                src.id
            )));
        }
        if matches!(src.interval_sec, IntervalSpec::Template(_)) {
            validate_source_interval_spec(config_schema, &src.id, &src.interval_sec)?;
        }
    } else if matches!(src.interval_sec, IntervalSpec::Seconds(0)) {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "agent_monitor source '{}' must specify intervalSec >= 1 or intervalMs >= {MIN_AGENT_MONITOR_INTERVAL_MS}",
            src.id
        )));
    } else {
        validate_source_interval_spec(config_schema, &src.id, &src.interval_sec)?;
    }
    if let Some(ttl) = src.stale_ttl_sec {
        if ttl == 0 {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "agent_monitor source '{}' staleTtlSec must be >= 1",
                src.id
            )));
        }
    }
    let mut seen_engines = HashSet::new();
    for engine in &src.engines {
        if !SUPPORTED_AGENT_MONITOR_ENGINES.contains(&engine.as_str()) {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "unsupported agent_monitor engine '{}' in source '{}'",
                engine, src.id
            )));
        }
        if !seen_engines.insert(engine.as_str()) {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "duplicate agent_monitor engine '{}' in source '{}'",
                engine, src.id
            )));
        }
    }
    if src.command.as_deref().is_some_and(|c| !c.trim().is_empty()) || !src.url.trim().is_empty() {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "agent_monitor source '{}' is read-only and must not specify 'url' or 'command'",
            src.id
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{resolve_effective_config, resolve_source_url, validate_config_values};
    use crate::manifest::{RendererKind, WidgetManifest, WidgetSize};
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
    fn allows_declared_localhost_and_lan_hosts() {
        let mut m = sample_manifest();
        m.sources.push(DataSourceSpec {
            id: "lan-ha".into(),
            source_type: "http_poll".into(),
            url: "http://192.168.1.50:8123/api/states".into(),
            method: "GET".into(),
            interval_sec: IntervalSpec::Seconds(15),
            topic: "home.states".into(),
            ..DataSourceSpec::default()
        });
        m.permissions.network.push("192.168.1.50:8123".into());
        assert!(m.validate().is_ok());
    }

    #[test]
    fn blocks_cloud_metadata_host() {
        let mut m = sample_manifest();
        m.sources[0].url = "http://169.254.169.254/latest/meta-data/".into();
        m.permissions.network = vec!["169.254.169.254".into()];
        let err = m.validate().unwrap_err();
        assert!(matches!(err, WidgetPkgError::BlockedCloudMetadata(_)));
    }

    #[test]
    fn rejects_wildcard_network_permissions() {
        let mut m = sample_manifest();
        m.permissions.network = vec!["*.example.com".into()];
        let err = m.validate().unwrap_err();
        assert!(matches!(err, WidgetPkgError::NetworkPermissionDenied(_)));
    }

    #[test]
    fn rejects_undeclared_source_host() {
        let mut m = sample_manifest();
        m.permissions.network = vec!["api.github.com".into()];
        let err = m.validate().unwrap_err();
        assert!(matches!(err, WidgetPkgError::NetworkPermissionDenied(_)));
    }

    #[test]
    fn validates_local_command_whitelist_and_blocks_raw_shells() {
        let mut m = sample_manifest();
        m.sources.push(DataSourceSpec {
            id: "git-ver".into(),
            source_type: "local_command".into(),
            method: "GET".into(),
            interval_sec: IntervalSpec::Seconds(10),
            topic: "dev.git".into(),
            command: Some("git".into()),
            args: vec!["--version".into()],
            ..DataSourceSpec::default()
        });
        assert!(matches!(
            m.validate(),
            Err(WidgetPkgError::CommandPermissionDenied(_))
        ));

        m.permissions.commands.push("git".into());
        assert!(m.validate().is_ok());

        m.sources.last_mut().expect("src").command = Some("sh".into());
        m.permissions.commands.push("sh".into());
        assert!(matches!(
            m.validate(),
            Err(WidgetPkgError::ShellCommandForbidden(_))
        ));

        // timeoutSec bounds validation for local_command
        m.permissions.commands.retain(|c| c != "sh");
        m.sources.last_mut().expect("src").command = Some("git".into());
        m.sources.last_mut().expect("src").timeout_sec = Some(15);
        assert!(m.validate().is_ok());

        m.sources.last_mut().expect("src").timeout_sec = Some(0);
        assert!(matches!(
            m.validate(),
            Err(WidgetPkgError::InvalidManifest(_))
        ));

        m.sources.last_mut().expect("src").timeout_sec = Some(MAX_LOCAL_COMMAND_TIMEOUT_SEC + 1);
        assert!(matches!(
            m.validate(),
            Err(WidgetPkgError::InvalidManifest(_))
        ));
    }

    #[test]
    fn validates_config_templates_in_sources_and_blocks_url_authority_or_secret_abuse() {
        let mut m = sample_manifest();
        m.permissions = WidgetPermissions {
            network: vec!["api.github.com".into()],
            commands: vec!["git".into()],
        };
        m.config_schema = json!({
            "type": "object",
            "required": ["repo", "apiToken"],
            "properties": {
                "repo": { "type": "string" },
                "apiToken": { "type": "string", "format": "secret" },
                "pollSec": { "type": "integer", "default": 30, "minimum": 5, "maximum": 300 },
                "mode": { "type": "string", "enum": ["fast", "full"], "default": "fast" },
                "overrideBg": { "type": "string", "format": "color" }
            }
        });
        m.sources = vec![
            DataSourceSpec {
                id: "gh".into(),
                source_type: "http_poll".into(),
                url: "https://api.github.com/repos/{{config:repo}}?mode={{config:mode}}".into(),
                method: "GET".into(),
                interval_sec: IntervalSpec::Template("{{config:pollSec}}".into()),
                topic: "dev.github".into(),
                headers: HashMap::from([
                    ("Authorization".into(), "Bearer {{config:apiToken}}".into()),
                    ("X-Mode".into(), "{{config:mode}}".into()),
                ]),
                ..DataSourceSpec::default()
            },
            DataSourceSpec {
                id: "git-local".into(),
                source_type: "local_command".into(),
                url: String::new(),
                method: "GET".into(),
                interval_sec: IntervalSpec::Seconds(15),
                topic: "dev.git".into(),
                command: Some("git".into()),
                args: vec!["-C".into(), "{{config:repo}}".into(), "status".into()],
                ..DataSourceSpec::default()
            },
        ];
        assert!(m.validate().is_ok());

        for bad_url in [
            "https://{{config:host}}/repos/a/b",
            "https://api.github.com:{{config:port}}/repos/a/b",
            "https://{{config:user}}@api.github.com/repos/a/b",
            "https://api.github.com{{config:suffix}}",
            "https://api.github.com/repos/{{config:apiToken}}",
            "https://api.github.com/repos?tok={{secret:raw_tok}}",
        ] {
            let mut bad = m.clone();
            bad.sources[0].url = bad_url.into();
            assert!(
                bad.validate().is_err(),
                "expected URL '{bad_url}' to be rejected"
            );
        }

        let mut secret_in_arg = m.clone();
        secret_in_arg.sources[1].args = vec!["{{config:apiToken}}".into()];
        assert!(matches!(
            secret_in_arg.validate(),
            Err(WidgetPkgError::CommandPermissionDenied(_))
        ));

        let mut secret_in_interval = m.clone();
        secret_in_interval.sources[0].interval_sec =
            IntervalSpec::Template("{{config:apiToken}}".into());
        assert!(secret_in_interval.validate().is_err());

        let mut templated_cmd = m.clone();
        templated_cmd.sources[1].command = Some("{{config:cmd}}".into());
        templated_cmd
            .permissions
            .commands
            .push("{{config:cmd}}".into());
        assert!(matches!(
            templated_cmd.validate(),
            Err(WidgetPkgError::CommandPermissionDenied(_))
        ));

        let effective = resolve_effective_config(
            &m.config_schema,
            Some(&json!({ "repo": "One-h/pulse-hub", "apiToken": "gh_pat" })),
        );
        let resolved_url = resolve_source_url(
            &m.sources[0].url,
            &m.permissions,
            &m.config_schema,
            &effective,
        )
        .expect("valid templated URL");
        assert_eq!(
            resolved_url,
            "https://api.github.com/repos/One-h/pulse-hub?mode=fast"
        );

        let crlf_effective = resolve_effective_config(
            &m.config_schema,
            Some(&json!({ "repo": "a/b\r\nHost: evil.com", "apiToken": "gh_pat" })),
        );
        assert!(resolve_source_url(
            &m.sources[0].url,
            &m.permissions,
            &m.config_schema,
            &crlf_effective,
        )
        .is_err());

        assert!(validate_config_values(&m.config_schema, &json!({ "repo": "a/b" })).is_err());
        assert!(validate_config_values(
            &m.config_schema,
            &json!({ "repo": "a/b", "apiToken": "gh_pat", "pollSec": 1 })
        )
        .is_err());
        assert!(validate_config_values(
            &m.config_schema,
            &json!({ "repo": "a/b", "apiToken": "gh_pat", "mode": "invalid" })
        )
        .is_err());
        assert!(validate_config_values(
            &m.config_schema,
            &json!({
                "repo": "a/b",
                "apiToken": "gh_pat",
                "overrideBg": "url(https://evil.com/x.png)"
            })
        )
        .is_err());
        assert!(validate_config_values(
            &m.config_schema,
            &json!({
                "repo": "a/b",
                "apiToken": "gh_pat",
                "pollSec": 60,
                "mode": "full",
                "overrideBg": "#0f172a"
            })
        )
        .is_ok());
    }

    #[test]
    fn validates_agent_monitor_source_rules_and_rejects_unsafe_fields() {
        let mut m = sample_manifest();
        m.permissions.network.clear();
        m.sources = vec![DataSourceSpec {
            id: "agent-radar".into(),
            source_type: "agent_monitor".into(),
            interval_ms: Some(3000),
            topic: "agent.tasks.status".into(),
            engines: vec![
                "claude".into(),
                "codex".into(),
                "agy".into(),
                "opencode".into(),
            ],
            stale_ttl_sec: Some(300),
            priority: Some("high".into()),
            ..DataSourceSpec::default()
        }];
        assert!(m.validate().is_ok());

        let mut fallback_interval = m.clone();
        fallback_interval.sources[0].interval_ms = None;
        fallback_interval.sources[0].interval_sec = IntervalSpec::Seconds(5);
        fallback_interval.sources[0].engines.clear();
        assert!(fallback_interval.validate().is_ok());

        let mut unknown_engine = m.clone();
        unknown_engine.sources[0].engines.push("bash".into());
        assert!(matches!(
            unknown_engine.validate(),
            Err(WidgetPkgError::InvalidManifest(_))
        ));

        let mut dup_engine = m.clone();
        dup_engine.sources[0].engines.push("claude".into());
        assert!(matches!(
            dup_engine.validate(),
            Err(WidgetPkgError::InvalidManifest(_))
        ));

        let mut fast_poll = m.clone();
        fast_poll.sources[0].interval_ms = Some(100);
        assert!(matches!(
            fast_poll.validate(),
            Err(WidgetPkgError::InvalidManifest(_))
        ));

        let mut zero_interval = m.clone();
        zero_interval.sources[0].interval_ms = None;
        zero_interval.sources[0].interval_sec = IntervalSpec::Seconds(0);
        assert!(matches!(
            zero_interval.validate(),
            Err(WidgetPkgError::InvalidManifest(_))
        ));

        let mut zero_ttl = m.clone();
        zero_ttl.sources[0].stale_ttl_sec = Some(0);
        assert!(matches!(
            zero_ttl.validate(),
            Err(WidgetPkgError::InvalidManifest(_))
        ));

        let mut with_cmd = m.clone();
        with_cmd.sources[0].command = Some("ps".into());
        assert!(matches!(
            with_cmd.validate(),
            Err(WidgetPkgError::InvalidManifest(_))
        ));

        let mut with_url = m;
        with_url.sources[0].url = "http://127.0.0.1:4820".into();
        assert!(matches!(
            with_url.validate(),
            Err(WidgetPkgError::InvalidManifest(_))
        ));
    }
}
