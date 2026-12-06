use crate::bus::EventBus;
use crate::error::BusError;
use crate::store::StateStore;
use aes_gcm::aead::{Aead, AeadCore, KeyInit, OsRng};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::{Client, Method};
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, RwLock};
use std::time::Duration;
use widget_pkg::{
    contains_control_chars, is_secret_config_field, parse_template_tokens, resolve_source_url,
    validate_url_against_permissions, TemplateToken, WidgetPermissions,
};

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
        self.store
            .upsert_encrypted_secret(key, nonce.as_slice(), &ciphertext, EventBus::now_ms())
    }

    pub fn delete_secret(&self, key: &str) -> Result<bool, BusError> {
        self.store.delete_encrypted_secret(key)
    }

    pub fn list_secret_keys(&self) -> Result<Vec<String>, BusError> {
        self.store.list_secret_keys()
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
        let tokens = parse_template_tokens(template)?;
        let mut out = String::with_capacity(template.len());

        for tok in tokens {
            match tok {
                TemplateToken::Literal(lit) => out.push_str(&lit),
                TemplateToken::Secret(key) => {
                    let secret = self
                        .secrets
                        .get_secret(&key)?
                        .ok_or_else(|| BusError::SecretNotFound(key.clone()))?;
                    if contains_control_chars(&secret) {
                        return Err(BusError::InvalidConfig(format!(
                            "secret '{key}' contains forbidden control characters"
                        )));
                    }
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
                    if contains_control_chars(&secret) {
                        return Err(BusError::InvalidConfig(format!(
                            "secret '{secret_name}' contains forbidden control characters"
                        )));
                    }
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
                        if contains_control_chars(&secret) {
                            return Err(BusError::InvalidConfig(format!(
                                "secret '{secret_name}' contains forbidden control characters"
                            )));
                        }
                        out.push_str(&secret);
                    } else {
                        let text = match config.get(&cfg_key) {
                            Some(Value::String(s)) => s.clone(),
                            Some(Value::Number(n)) => n.to_string(),
                            Some(Value::Bool(b)) => b.to_string(),
                            _ => return Err(BusError::InvalidConfig(cfg_key)),
                        };
                        if contains_control_chars(&text) {
                            return Err(BusError::InvalidConfig(format!(
                                "config value '{cfg_key}' contains forbidden control characters"
                            )));
                        }
                        out.push_str(&text);
                    }
                }
            }
        }

        Ok(out)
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
        let resolved_url = if config.is_empty() && !url_template.contains("{{config:") {
            validate_url_against_permissions(url_template, permissions)?;
            url_template.to_string()
        } else {
            resolve_source_url(url_template, permissions, config_schema, config)?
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
            let resolved = self.resolve_header_template_with_config(v, config_schema, config)?;
            if let (Ok(name), Ok(val)) = (
                HeaderName::from_bytes(k.as_bytes()),
                HeaderValue::from_str(&resolved),
            ) {
                header_map.insert(name, val);
            }
        }

        let mut req = self
            .client
            .request(http_method, &resolved_url)
            .headers(header_map);
        if let Some(json_body) = body {
            req = req.json(&json_body);
        }

        let resp = req.send().await?;
        let status = resp.status();
        let text = resp.text().await?;
        if !status.is_success() {
            let preview: String = text.chars().take(240).collect();
            return Err(BusError::HttpStatus {
                status: status.as_u16(),
                message: if preview.is_empty() {
                    status
                        .canonical_reason()
                        .unwrap_or("request failed")
                        .to_string()
                } else {
                    preview
                },
            });
        }
        let parsed = if text.trim().is_empty() {
            Value::Null
        } else {
            serde_json::from_str::<Value>(&text).unwrap_or(Value::String(text))
        };
        Ok((status.as_u16(), parsed))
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
