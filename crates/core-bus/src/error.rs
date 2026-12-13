use thiserror::Error;
use widget_pkg::WidgetPkgError;

#[derive(Debug, Error)]
pub enum BusError {
    #[error("widget package error: {0}")]
    WidgetPkg(#[from] WidgetPkgError),
    #[error("storage error: {0}")]
    Storage(#[from] rusqlite::Error),
    #[error("serialization error: {0}")]
    Serde(#[from] serde_json::Error),
    #[error("http client error: {0}")]
    Http(#[from] reqwest::Error),
    #[error("secret '{0}' not found")]
    SecretNotFound(String),
    #[error("missing or invalid config value for '{0}'")]
    InvalidConfig(String),
    #[error("secret crypto error: {0}")]
    Crypto(String),
    #[error("widget '{0}' not found")]
    WidgetNotFound(String),
    #[error("action '{1}' not found on widget '{0}'")]
    ActionNotFound(String, String),
    #[error("confirmation required before executing action '{0}'")]
    ActionConfirmationRequired(String),
    #[error("unsupported action type '{0}'")]
    UnsupportedActionType(String),
    #[error("unsupported HTTP method '{0}'")]
    UnsupportedHttpMethod(String),
    #[error("webhook returned HTTP {status}: {message}")]
    HttpStatus { status: u16, message: String },
    #[error("resolver '{resolver_id}' failed: {message}")]
    ResolverFailed {
        resolver_id: String,
        message: String,
    },
    #[error("resolver '{resolver_id}' paused after {failures} consecutive failures: {last_error}")]
    ResolverCircuitOpen {
        resolver_id: String,
        failures: u32,
        last_error: String,
    },
    #[error("shared resolver '{0}' not found")]
    SharedResolverNotFound(String),
    #[error("shared resolver '{0}' already exists")]
    SharedResolverAlreadyExists(String),
    #[error("shared resolver permission denied: {0}")]
    SharedResolverPermissionDenied(String),
    #[error("invalid canvas operation: {0}")]
    InvalidCanvas(String),
    #[error("invalid artifact source: {0}")]
    InvalidArtifactSource(String),
    #[error("invalid graph operation: {0}")]
    InvalidGraph(String),
    #[error("invalid rich history operation: {0}")]
    InvalidRichHistory(String),
    #[error("notification rule '{0}' not found")]
    NotificationRuleNotFound(String),
    #[error("HITL request '{0}' not found or already resolved")]
    HitlNotFound(String),
    #[error("HITL operation conflict: {0}")]
    HitlConflict(String),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("no Tokio runtime handle available to schedule background sources")]
    NoTokioRuntime,
    #[error("lock poisoned")]
    LockPoisoned,
    #[error("unsupported database schema version {found} (supported up to {supported}); please upgrade pulse-hub")]
    UnsupportedSchemaVersion { found: i32, supported: i32 },
}

impl From<hub_store::StoreError> for BusError {
    fn from(err: hub_store::StoreError) -> Self {
        match err {
            hub_store::StoreError::Storage(e) => Self::Storage(e),
            hub_store::StoreError::Serde(e) => Self::Serde(e),
            hub_store::StoreError::WidgetPkg(e) => Self::WidgetPkg(e),
            hub_store::StoreError::InvalidCanvas(s) => Self::InvalidCanvas(s),
            hub_store::StoreError::InvalidGraph(s) => Self::InvalidGraph(s),
            hub_store::StoreError::InvalidRichHistory(s) => Self::InvalidRichHistory(s),
            hub_store::StoreError::UnsupportedSchemaVersion { found, supported } => {
                Self::UnsupportedSchemaVersion { found, supported }
            }
            hub_store::StoreError::LockPoisoned => Self::LockPoisoned,
        }
    }
}

impl From<hub_contracts::ContractError> for BusError {
    fn from(err: hub_contracts::ContractError) -> Self {
        Self::WidgetPkg(err.into())
    }
}

#[cfg(test)]
mod tests {
    use super::BusError;

    #[test]
    fn maps_unsupported_schema_version_from_store_error() {
        let bus_err: BusError = hub_store::StoreError::UnsupportedSchemaVersion {
            found: 999,
            supported: 1,
        }
        .into();
        assert!(matches!(
            bus_err,
            BusError::UnsupportedSchemaVersion {
                found: 999,
                supported: 1
            }
        ));
    }
}
