use thiserror::Error;

#[derive(Debug, Error)]
pub enum ContractError {
    #[error("invalid manifest: {0}")]
    InvalidManifest(String),
    #[error("invalid HITL payload: {0}")]
    InvalidHitl(String),
    #[error("blocked cloud metadata host: {0}")]
    BlockedCloudMetadata(String),
}
