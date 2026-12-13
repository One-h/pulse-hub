use thiserror::Error;

/// Domain-level application service error mapped at entry adapters (`String` for Tauri, `McpError` for MCP).
#[derive(Debug, Error)]
pub enum AppError {
    #[error(transparent)]
    Bus(#[from] core_bus::BusError),
    #[error(transparent)]
    Store(#[from] hub_store::StoreError),
    #[error(transparent)]
    Widget(#[from] widget_pkg::WidgetPkgError),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("{0}")]
    InvalidInput(String),
}

impl From<hub_contracts::ContractError> for AppError {
    fn from(err: hub_contracts::ContractError) -> Self {
        Self::Widget(err.into())
    }
}
