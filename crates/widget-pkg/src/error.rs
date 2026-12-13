use crate::package::MAX_PACKAGE_BYTES;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum WidgetPkgError {
    #[error("invalid manifest: {0}")]
    InvalidManifest(String),
    #[error("invalid HITL payload: {0}")]
    InvalidHitl(String),
    #[error("network permission violation: {0}")]
    NetworkPermissionDenied(String),
    #[error("command permission violation: {0}")]
    CommandPermissionDenied(String),
    #[error("raw shell commands are forbidden in local_command: {0}")]
    ShellCommandForbidden(String),
    #[error("blocked cloud metadata host: {0}")]
    BlockedCloudMetadata(String),
    #[error("package exceeds maximum allowed size of {MAX_PACKAGE_BYTES} bytes (got {0})")]
    PackageTooLarge(usize),
    #[error("unsafe code detected in {file}: {reason}")]
    UnsafeCode { file: String, reason: String },
    #[error("archive error: {0}")]
    Archive(String),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
}

impl From<hub_contracts::ContractError> for WidgetPkgError {
    fn from(err: hub_contracts::ContractError) -> Self {
        match err {
            hub_contracts::ContractError::InvalidManifest(msg) => Self::InvalidManifest(msg),
            hub_contracts::ContractError::InvalidHitl(msg) => Self::InvalidHitl(msg),
            hub_contracts::ContractError::BlockedCloudMetadata(host) => {
                Self::BlockedCloudMetadata(host)
            }
        }
    }
}
