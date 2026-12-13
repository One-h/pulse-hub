use thiserror::Error;

/// Domain-level application service error mapped at entry adapters (`String` for Tauri, `McpError` for MCP).
#[derive(Debug, Error)]
pub enum AppError {
    #[error(transparent)]
    Bus(#[from] core_bus::BusError),
    #[error(transparent)]
    Store(#[from] core_bus::StoreError),
    #[error(transparent)]
    Widget(#[from] widget_pkg::WidgetPkgError),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("{0}")]
    InvalidInput(String),
}

impl From<widget_pkg::ContractError> for AppError {
    fn from(err: widget_pkg::ContractError) -> Self {
        Self::Widget(err.into())
    }
}
