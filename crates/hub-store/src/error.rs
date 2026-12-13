use thiserror::Error;
use widget_pkg::WidgetPkgError;

#[derive(Debug, Error)]
pub enum StoreError {
    #[error("storage error: {0}")]
    Storage(#[from] rusqlite::Error),
    #[error("serialization error: {0}")]
    Serde(#[from] serde_json::Error),
    #[error("widget package error: {0}")]
    WidgetPkg(#[from] WidgetPkgError),
    #[error("invalid canvas operation: {0}")]
    InvalidCanvas(String),
    #[error("invalid graph operation: {0}")]
    InvalidGraph(String),
    #[error("invalid rich history operation: {0}")]
    InvalidRichHistory(String),
    #[error(
        "unsupported database schema version {found} (supported up to {supported}); please upgrade pulse-hub"
    )]
    UnsupportedSchemaVersion { found: i32, supported: i32 },
    #[error("lock poisoned")]
    LockPoisoned,
}

impl From<hub_contracts::ContractError> for StoreError {
    fn from(err: hub_contracts::ContractError) -> Self {
        Self::WidgetPkg(err.into())
    }
}
