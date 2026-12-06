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
    #[error("secret crypto error: {0}")]
    Crypto(String),
    #[error("widget '{0}' not found")]
    WidgetNotFound(String),
    #[error("invalid canvas operation: {0}")]
    InvalidCanvas(String),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("lock poisoned")]
    LockPoisoned,
}
