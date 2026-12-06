use crate::error::BusError;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::{Client, Method};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Arc, RwLock};
use std::time::Duration;
use widget_pkg::{validate_url_against_permissions, WidgetPermissions};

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

    pub fn resolve_header_template(&self, template: &str) -> Result<String, BusError> {
        let mut out = template.to_string();
        while let Some(start) = out.find("{{secret:") {
            let after = &out[start + 9..];
            let Some(end) = after.find("}}") else {
                break;
            };
            let key = &after[..end];
            let secret = self
                .secrets
                .get_secret(key)?
                .ok_or_else(|| BusError::SecretNotFound(key.to_string()))?;
            out.replace_range(start..start + 9 + end + 2, &secret);
        }
        Ok(out)
    }

    pub async fn fetch_json(
        &self,
        url: &str,
        method: &str,
        headers: &HashMap<String, String>,
        body: Option<Value>,
        permissions: &WidgetPermissions,
    ) -> Result<Value, BusError> {
        validate_url_against_permissions(url, permissions)?;

        let http_method = Method::from_bytes(method.as_bytes()).unwrap_or(Method::GET);
        let mut header_map = HeaderMap::new();
        for (k, v) in headers {
            let resolved = self.resolve_header_template(v)?;
            if let (Ok(name), Ok(val)) = (
                HeaderName::from_bytes(k.as_bytes()),
                HeaderValue::from_str(&resolved),
            ) {
                header_map.insert(name, val);
            }
        }

        let mut req = self.client.request(http_method, url).headers(header_map);
        if let Some(json_body) = body {
            req = req.json(&json_body);
        }

        let resp = req.send().await?.error_for_status()?;
        let text = resp.text().await?;
        let parsed = serde_json::from_str::<Value>(&text).unwrap_or(Value::String(text));
        Ok(parsed)
    }
}
