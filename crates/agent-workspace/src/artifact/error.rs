use serde_json::Value;
use thiserror::Error;

/// Domain-level error returned by artifact delivery, rich patching, and graph services.
#[derive(Debug, Error)]
pub enum ArtifactServiceError {
    #[error("invalid params: {0}")]
    InvalidInput(String),
    #[error("permission denied: {0}")]
    ObserverForbidden(String),
    #[error("{message}")]
    ObserverSingleBoardConflict { message: String, data: Value },
    #[error("bus error: {0}")]
    Bus(#[from] core_bus::BusError),
    #[error("store error: {0}")]
    Store(#[from] hub_store::StoreError),
    #[error("widget error: {0}")]
    Widget(#[from] widget_pkg::WidgetPkgError),
    #[error("app error: {0}")]
    App(#[from] hub_app::AppError),
    #[error("acp error: {0}")]
    Acp(#[from] crate::acp::AcpError),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
}

impl From<hub_contracts::ContractError> for ArtifactServiceError {
    fn from(err: hub_contracts::ContractError) -> Self {
        Self::Widget(err.into())
    }
}
