use crate::bus::EventBus;
use crate::error::BusError;
use crate::privacy::redact_sensitive_string;
use aes_gcm::aead::{Aead, AeadCore, KeyInit, OsRng};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use hub_contracts::validation::contains_control_chars;
use hub_store::StateStore;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, CONTENT_TYPE};
use reqwest::{Client, Method};
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, RwLock};
use std::time::Duration;
use widget_pkg::{
    is_secret_config_field, parse_template_tokens, resolve_source_url_with_vars,
    validate_url_against_allowed_hosts, validate_url_against_permissions, HttpContentType,
    TemplateToken, TemplateVarScope, WidgetPermissions,
};

/// Single in-memory value extracted by a card-level or workspace-shared resolver step.
#[derive(Clone)]
pub struct ResolvedVar {
    pub value: String,
    pub sensitive: bool,
    /// When set on a sensitive variable from a workspace shared resolver, every outgoing HTTP
    /// request injecting this variable must target a host in this exact allowlist.
    pub allowed_target_hosts: Option<Vec<String>>,
}

impl std::fmt::Debug for ResolvedVar {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ResolvedVar")
            .field(
                "value",
                if self.sensitive {
                    &"[REDACTED]"
                } else {
                    &self.value
                },
            )
            .field("sensitive", &self.sensitive)
            .field("allowed_target_hosts", &self.allowed_target_hosts)
            .finish()
    }
}

/// Ephemeral in-memory variable scope for a single HTTP request or resolver step.
#[derive(Debug, Default, Clone)]
pub struct ResolvedVarScope {
    pub resolvers: HashMap<String, HashMap<String, ResolvedVar>>,
    pub shared_resolvers: HashMap<String, HashMap<String, ResolvedVar>>,
    pub steps: HashMap<String, HashMap<String, ResolvedVar>>,
}

impl ResolvedVarScope {
    pub fn lookup(
        &self,
        scope: TemplateVarScope,
        scope_id: &str,
        var_name: &str,
    ) -> Option<&ResolvedVar> {
        match scope {
            TemplateVarScope::Step => self.steps.get(scope_id).and_then(|m| m.get(var_name)),
            TemplateVarScope::Resolver => {
                self.resolvers.get(scope_id).and_then(|m| m.get(var_name))
            }
            TemplateVarScope::SharedResolver => self
                .shared_resolvers
                .get(scope_id)
                .and_then(|m| m.get(var_name)),
        }
    }

    /// Collect all `sensitive: true` values currently held in this scope for redaction assertions.
    pub fn collect_sensitive_values(&self) -> Vec<String> {
        let mut out = Vec::new();
        for vars in self
            .resolvers
            .values()
            .chain(self.shared_resolvers.values())
            .chain(self.steps.values())
        {
            for var in vars.values() {
                if var.sensitive && var.value.len() >= 4 && !out.contains(&var.value) {
                    out.push(var.value.clone());
                }
            }
        }
        out
    }
}

/// Raw HTTP response returned by `NetworkProxy::send_raw_request`, preserving status and headers
/// so callers can evaluate `invalidateOn` or extract headers/cookies before error mapping.
pub struct ProxyHttpResponse {
    pub status: u16,
    pub headers: HeaderMap,
    pub body_text: String,
    pub body_json: Value,
}

/// Recursively scrub exact occurrences of sensitive plaintext values (len >= 4) from a JSON Value.
/// Unlike key-name heuristics, this never mutates unrelated fields while guaranteeing zero leakage
/// of `sensitive: true` resolver values onto the Event Bus.
pub fn redact_value_sensitive_strings(val: &Value, sensitive_values: &[String]) -> Value {
    if sensitive_values.is_empty() {
        return val.clone();
    }
    match val {
        Value::String(s) => {
            let mut scrubbed = s.clone();
            let mut changed = false;
            for secret in sensitive_values {
                if secret.len() >= 4 && scrubbed.contains(secret.as_str()) {
                    scrubbed = scrubbed.replace(secret.as_str(), "[REDACTED]");
                    changed = true;
                }
            }
            if changed {
                Value::String(scrubbed)
            } else {
                Value::String(s.clone())
            }
        }
        Value::Array(arr) => Value::Array(
            arr.iter()
                .map(|item| redact_value_sensitive_strings(item, sensitive_values))
                .collect(),
        ),
        Value::Object(map) => {
            let mut out = Map::with_capacity(map.len());
            for (k, v) in map {
                out.insert(
                    k.clone(),
                    redact_value_sensitive_strings(v, sensitive_values),
                );
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

/// Abstraction for resolving `{{secret:<name>}}` templates from OS keychain or test store.
/// Resolved values are NEVER logged or sent to the frontend WebView.
pub trait SecretResolver: Send + Sync {
    fn get_secret(&self, key: &str) -> Result<Option<String>, BusError>;
}

#[derive(Default)]
pub struct MemorySecretResolver {
    secrets: RwLock<HashMap<String, String>>,
}

impl MemorySecretResolver {
    pub fn set(&self, key: impl Into<String>, val: impl Into<String>) {
        if let Ok(mut guard) = self.secrets.write() {
            guard.insert(key.into(), val.into());
        }
    }
}

impl SecretResolver for MemorySecretResolver {
    fn get_secret(&self, key: &str) -> Result<Option<String>, BusError> {
        let guard = self.secrets.read().map_err(|_| BusError::LockPoisoned)?;
        Ok(guard.get(key).cloned())
    }
}

/// Cross-platform AES-256-GCM encrypted secret resolver backed by local SQLite.
/// Master key is kept in a separate restricted local key file so no OS keychain prompts occur.
#[derive(Clone)]
pub struct EncryptedSqliteSecretResolver {
    store: StateStore,
    master_key: [u8; 32],
}

impl EncryptedSqliteSecretResolver {
    pub fn new(store: StateStore, master_key: [u8; 32]) -> Self {
        Self { store, master_key }
    }

    pub fn load_or_create_master_key(path: impl AsRef<Path>) -> Result<[u8; 32], BusError> {
        let path = path.as_ref();
        if path.exists() {
            let bytes = std::fs::read(path)?;
            if bytes.len() != 32 {
                return Err(BusError::Crypto("invalid master key length".into()));
            }
            let mut key = [0u8; 32];
            key.copy_from_slice(&bytes);
            return Ok(key);
        }

        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let generated = Aes256Gcm::generate_key(&mut OsRng);
        let mut key = [0u8; 32];
        key.copy_from_slice(generated.as_slice());
        std::fs::write(path, key)?;

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
        }

        Ok(key)
    }

    pub fn set_secret(&self, key: &str, plaintext: &str) -> Result<(), BusError> {
        let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&self.master_key));
        let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
        let ciphertext = cipher
            .encrypt(&nonce, plaintext.as_bytes())
            .map_err(|e| BusError::Crypto(e.to_string()))?;
        Ok(self.store.upsert_encrypted_secret(
            key,
            nonce.as_slice(),
            &ciphertext,
            EventBus::now_ms(),
        )?)
    }

    pub fn delete_secret(&self, key: &str) -> Result<bool, BusError> {
        Ok(self.store.delete_encrypted_secret(key)?)
    }

    pub fn list_secret_keys(&self) -> Result<Vec<String>, BusError> {
        Ok(self.store.list_secret_keys()?)
    }
}

impl SecretResolver for EncryptedSqliteSecretResolver {
    fn get_secret(&self, key: &str) -> Result<Option<String>, BusError> {
        let Some((nonce_bytes, ciphertext)) = self.store.get_encrypted_secret(key)? else {
            return Ok(None);
        };
        if nonce_bytes.len() != 12 {
            return Err(BusError::Crypto("invalid AES-GCM nonce length".into()));
        }
        let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&self.master_key));
        let nonce = Nonce::from_slice(&nonce_bytes);
        let plaintext = cipher
            .decrypt(nonce, ciphertext.as_ref())
            .map_err(|_| BusError::Crypto("failed to decrypt secret".into()))?;
        let text = String::from_utf8(plaintext)
            .map_err(|e| BusError::Crypto(format!("invalid UTF-8 secret: {e}")))?;
        Ok(Some(text))
    }
}

#[derive(Clone)]
pub struct NetworkProxy {
    client: Client,
    secrets: Arc<dyn SecretResolver>,
}

impl NetworkProxy {
    pub fn new(secrets: Arc<dyn SecretResolver>) -> Result<Self, BusError> {
        let client = Client::builder().timeout(Duration::from_secs(10)).build()?;
        Ok(Self { client, secrets })
    }

    pub fn secrets(&self) -> &Arc<dyn SecretResolver> {
        &self.secrets
    }

    pub fn resolve_header_template(&self, template: &str) -> Result<String, BusError> {
        self.resolve_header_template_with_config(template, &Value::Null, &Map::new())
    }

    pub fn resolve_header_template_with_config(
        &self,
        template: &str,
        config_schema: &Value,
        config: &Map<String, Value>,
    ) -> Result<String, BusError> {
        let empty = ResolvedVarScope::default();
        self.resolve_template_string(template, config_schema, config, &empty, false)
    }

    pub fn resolve_template_string(
        &self,
        template: &str,
        config_schema: &Value,
        config: &Map<String, Value>,
        scope: &ResolvedVarScope,
        allow_newlines: bool,
    ) -> Result<String, BusError> {
        self.resolve_template_string_for_target(
            template,
            config_schema,
            config,
            scope,
            allow_newlines,
            None,
        )
    }

    pub fn resolve_template_string_for_target(
        &self,
        template: &str,
        config_schema: &Value,
        config: &Map<String, Value>,
        scope: &ResolvedVarScope,
        allow_newlines: bool,
        target_url: Option<&str>,
    ) -> Result<String, BusError> {
        let tokens = parse_template_tokens(template)?;
        let mut out = String::with_capacity(template.len());
        let check_chars = |val: &str, label: &str| -> Result<(), BusError> {
            let invalid = if allow_newlines {
                val.contains('\0')
            } else {
                contains_control_chars(val)
            };
            if invalid {
                return Err(BusError::InvalidConfig(format!(
                    "{label} contains forbidden control characters"
                )));
            }
            Ok(())
        };
        let enforce_target_host = |scope_label: &str, var: &ResolvedVar| -> Result<(), BusError> {
            if var.sensitive {
                if let Some(allowed_hosts) = &var.allowed_target_hosts {
                    let Some(url_str) = target_url else {
                        return Err(BusError::SharedResolverPermissionDenied(format!(
                                "sensitive shared resolver variable '{scope_label}' requires an explicit target URL"
                            )));
                    };
                    validate_url_against_allowed_hosts(
                        url_str,
                        allowed_hosts,
                        &format!("shared resolver '{scope_label}' allowedTargetHosts"),
                    )?;
                }
            }
            Ok(())
        };

        for tok in tokens {
            match tok {
                TemplateToken::Literal(lit) => out.push_str(&lit),
                TemplateToken::Secret(key) => {
                    let secret = self
                        .secrets
                        .get_secret(&key)?
                        .ok_or_else(|| BusError::SecretNotFound(key.clone()))?;
                    check_chars(&secret, &format!("secret '{key}'"))?;
                    out.push_str(&secret);
                }
                TemplateToken::SecretFromConfig(cfg_key) => {
                    let secret_name = config
                        .get(&cfg_key)
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| BusError::InvalidConfig(cfg_key.clone()))?;
                    let secret = self
                        .secrets
                        .get_secret(secret_name)?
                        .ok_or_else(|| BusError::SecretNotFound(secret_name.to_string()))?;
                    check_chars(&secret, &format!("secret '{secret_name}'"))?;
                    out.push_str(&secret);
                }
                TemplateToken::Config(cfg_key) => {
                    if is_secret_config_field(config_schema, &cfg_key) {
                        let secret_name = config
                            .get(&cfg_key)
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .ok_or_else(|| BusError::InvalidConfig(cfg_key.clone()))?;
                        let secret = self
                            .secrets
                            .get_secret(secret_name)?
                            .ok_or_else(|| BusError::SecretNotFound(secret_name.to_string()))?;
                        check_chars(&secret, &format!("secret '{secret_name}'"))?;
                        out.push_str(&secret);
                    } else {
                        let text = match config.get(&cfg_key) {
                            Some(Value::String(s)) => s.clone(),
                            Some(Value::Number(n)) => n.to_string(),
                            Some(Value::Bool(b)) => b.to_string(),
                            _ => return Err(BusError::InvalidConfig(cfg_key)),
                        };
                        check_chars(&text, &format!("config value '{cfg_key}'"))?;
                        out.push_str(&text);
                    }
                }
                TemplateToken::Resolver {
                    resolver_id,
                    var_name,
                } => {
                    let resolved = scope
                        .lookup(TemplateVarScope::Resolver, &resolver_id, &var_name)
                        .ok_or_else(|| BusError::ResolverFailed {
                            resolver_id: resolver_id.clone(),
                            message: format!(
                                "missing resolved variable '{resolver_id}.{var_name}'"
                            ),
                        })?;
                    enforce_target_host(&format!("{resolver_id}.{var_name}"), resolved)?;
                    check_chars(
                        &resolved.value,
                        &format!("resolver variable '{resolver_id}.{var_name}'"),
                    )?;
                    out.push_str(&resolved.value);
                }
                TemplateToken::SharedResolver {
                    shared_id,
                    var_name,
                } => {
                    let resolved = scope
                        .lookup(TemplateVarScope::SharedResolver, &shared_id, &var_name)
                        .ok_or_else(|| BusError::ResolverFailed {
                            resolver_id: format!("shared:{shared_id}"),
                            message: format!(
                                "missing shared resolver variable '{shared_id}.{var_name}'"
                            ),
                        })?;
                    enforce_target_host(&format!("{shared_id}.{var_name}"), resolved)?;
                    check_chars(
                        &resolved.value,
                        &format!("shared resolver variable '{shared_id}.{var_name}'"),
                    )?;
                    out.push_str(&resolved.value);
                }
                TemplateToken::Step { step_id, var_name } => {
                    let resolved = scope
                        .lookup(TemplateVarScope::Step, &step_id, &var_name)
                        .ok_or_else(|| {
                            BusError::InvalidConfig(format!(
                                "missing step variable '{step_id}.{var_name}'"
                            ))
                        })?;
                    enforce_target_host(&format!("{step_id}.{var_name}"), resolved)?;
                    check_chars(
                        &resolved.value,
                        &format!("step variable '{step_id}.{var_name}'"),
                    )?;
                    out.push_str(&resolved.value);
                }
            }
        }

        Ok(out)
    }

    pub fn resolve_body_value(
        &self,
        body: &Value,
        config_schema: &Value,
        config: &Map<String, Value>,
        scope: &ResolvedVarScope,
    ) -> Result<Value, BusError> {
        self.resolve_body_value_for_target(body, config_schema, config, scope, None)
    }

    pub fn resolve_body_value_for_target(
        &self,
        body: &Value,
        config_schema: &Value,
        config: &Map<String, Value>,
        scope: &ResolvedVarScope,
        target_url: Option<&str>,
    ) -> Result<Value, BusError> {
        match body {
            Value::String(s) => {
                let resolved = self.resolve_template_string_for_target(
                    s,
                    config_schema,
                    config,
                    scope,
                    true,
                    target_url,
                )?;
                Ok(Value::String(resolved))
            }
            Value::Array(arr) => {
                let mut out = Vec::with_capacity(arr.len());
                for item in arr {
                    out.push(self.resolve_body_value_for_target(
                        item,
                        config_schema,
                        config,
                        scope,
                        target_url,
                    )?);
                }
                Ok(Value::Array(out))
            }
            Value::Object(map) => {
                let mut out = Map::with_capacity(map.len());
                for (k, v) in map {
                    out.insert(
                        k.clone(),
                        self.resolve_body_value_for_target(
                            v,
                            config_schema,
                            config,
                            scope,
                            target_url,
                        )?,
                    );
                }
                Ok(Value::Object(out))
            }
            other => Ok(other.clone()),
        }
    }

    /// Execute an allowlisted HTTP request with full template resolution (`config`, `secret`,
    /// `resolver`, `step`) and `contentType` (`json` | `form` | `raw`) encoding.
    /// Returns raw status, response headers, and body without failing on non-2xx status codes.
    #[allow(clippy::too_many_arguments)]
    pub async fn send_raw_request(
        &self,
        url_template: &str,
        method: &str,
        headers: &HashMap<String, String>,
        body: Option<&Value>,
        content_type: HttpContentType,
        permissions: &WidgetPermissions,
        config_schema: &Value,
        config: &Map<String, Value>,
        scope: &ResolvedVarScope,
    ) -> Result<ProxyHttpResponse, BusError> {
        let has_templates = url_template.contains("{{");
        let resolved_url = if !has_templates {
            validate_url_against_permissions(url_template, permissions)?;
            url_template.to_string()
        } else {
            resolve_source_url_with_vars(
                url_template,
                permissions,
                config_schema,
                config,
                |scope_kind, scope_id, var_name| {
                    scope
                        .lookup(scope_kind, scope_id, var_name)
                        .map(|v| (v.value.clone(), v.sensitive))
                },
            )?
        };

        let normalized_method = method.trim().to_ascii_uppercase();
        let http_method = match normalized_method.as_str() {
            "GET" => Method::GET,
            "POST" => Method::POST,
            "PUT" => Method::PUT,
            "PATCH" => Method::PATCH,
            "DELETE" => Method::DELETE,
            _ => return Err(BusError::UnsupportedHttpMethod(method.to_string())),
        };

        let mut header_map = HeaderMap::new();
        for (k, v) in headers {
            let resolved = self.resolve_template_string_for_target(
                v,
                config_schema,
                config,
                scope,
                false,
                Some(&resolved_url),
            )?;
            if let (Ok(name), Ok(val)) = (
                HeaderName::from_bytes(k.as_bytes()),
                HeaderValue::from_str(&resolved),
            ) {
                header_map.insert(name, val);
            }
        }

        let has_explicit_ct = header_map.contains_key(CONTENT_TYPE);
        let mut req = self
            .client
            .request(http_method, &resolved_url)
            .headers(header_map);

        if let Some(raw_body) = body {
            let resolved_body = self.resolve_body_value_for_target(
                raw_body,
                config_schema,
                config,
                scope,
                Some(&resolved_url),
            )?;
            match content_type {
                HttpContentType::Json => {
                    req = req.json(&resolved_body);
                }
                HttpContentType::Form => {
                    let encoded = encode_form_body(&resolved_body)?;
                    if !has_explicit_ct {
                        req = req.header(CONTENT_TYPE, "application/x-www-form-urlencoded");
                    }
                    req = req.body(encoded);
                }
                HttpContentType::Raw => {
                    let raw_text = match &resolved_body {
                        Value::String(s) => s.clone(),
                        Value::Number(n) => n.to_string(),
                        Value::Bool(b) => b.to_string(),
                        Value::Null => String::new(),
                        other => serde_json::to_string(other)?,
                    };
                    if !has_explicit_ct {
                        req = req.header(CONTENT_TYPE, "text/plain; charset=utf-8");
                    }
                    req = req.body(raw_text);
                }
            }
        }

        let resp = req.send().await?;
        let status = resp.status().as_u16();
        let resp_headers = resp.headers().clone();
        let body_text = resp.text().await?;
        let body_json = if body_text.trim().is_empty() {
            Value::Null
        } else {
            serde_json::from_str::<Value>(&body_text)
                .unwrap_or_else(|_| Value::String(body_text.clone()))
        };

        Ok(ProxyHttpResponse {
            status,
            headers: resp_headers,
            body_text,
            body_json,
        })
    }

    pub async fn fetch_json_with_status(
        &self,
        url: &str,
        method: &str,
        headers: &HashMap<String, String>,
        body: Option<Value>,
        permissions: &WidgetPermissions,
    ) -> Result<(u16, Value), BusError> {
        self.fetch_json_with_status_and_config(
            url,
            method,
            headers,
            body,
            permissions,
            &Value::Null,
            &Map::new(),
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn fetch_json_with_status_and_config(
        &self,
        url_template: &str,
        method: &str,
        headers: &HashMap<String, String>,
        body: Option<Value>,
        permissions: &WidgetPermissions,
        config_schema: &Value,
        config: &Map<String, Value>,
    ) -> Result<(u16, Value), BusError> {
        let empty = ResolvedVarScope::default();
        let resp = self
            .send_raw_request(
                url_template,
                method,
                headers,
                body.as_ref(),
                HttpContentType::Json,
                permissions,
                config_schema,
                config,
                &empty,
            )
            .await?;

        if !(200..300).contains(&resp.status) {
            let preview: String = resp.body_text.chars().take(240).collect();
            let redacted_preview = redact_sensitive_string(&preview, &[]);
            return Err(BusError::HttpStatus {
                status: resp.status,
                message: if redacted_preview.is_empty() {
                    reqwest::StatusCode::from_u16(resp.status)
                        .ok()
                        .and_then(|s| s.canonical_reason())
                        .unwrap_or("request failed")
                        .to_string()
                } else {
                    redacted_preview
                },
            });
        }
        Ok((resp.status, resp.body_json))
    }

    pub async fn fetch_json(
        &self,
        url: &str,
        method: &str,
        headers: &HashMap<String, String>,
        body: Option<Value>,
        permissions: &WidgetPermissions,
    ) -> Result<Value, BusError> {
        let (_, payload) = self
            .fetch_json_with_status(url, method, headers, body, permissions)
            .await?;
        Ok(payload)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn fetch_json_with_config(
        &self,
        url_template: &str,
        method: &str,
        headers: &HashMap<String, String>,
        body: Option<Value>,
        permissions: &WidgetPermissions,
        config_schema: &Value,
        config: &Map<String, Value>,
    ) -> Result<Value, BusError> {
        let (_, payload) = self
            .fetch_json_with_status_and_config(
                url_template,
                method,
                headers,
                body,
                permissions,
                config_schema,
                config,
            )
            .await?;
        Ok(payload)
    }
}

fn encode_form_body(body: &Value) -> Result<String, BusError> {
    match body {
        Value::String(s) => Ok(s.clone()),
        Value::Object(map) => {
            let mut ser = url::form_urlencoded::Serializer::new(String::new());
            for (k, v) in map {
                match v {
                    Value::String(s) => {
                        ser.append_pair(k, s);
                    }
                    Value::Number(n) => {
                        ser.append_pair(k, &n.to_string());
                    }
                    Value::Bool(b) => {
                        ser.append_pair(k, if *b { "true" } else { "false" });
                    }
                    Value::Null => {}
                    _ => {
                        return Err(BusError::InvalidConfig(format!(
                            "form field '{k}' must be a scalar string, number, boolean, or null"
                        )));
                    }
                }
            }
            Ok(ser.finish())
        }
        _ => Err(BusError::InvalidConfig(
            "form contentType requires a JSON object or string body".into(),
        )),
    }
}
