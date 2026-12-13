use crate::error::AppError;
use core_bus::{EncryptedSqliteSecretResolver, EventBus};
use std::sync::Arc;

/// Application service managing encrypted secret keys without ever exposing plaintext readback.
#[derive(Clone)]
pub struct SecretService {
    bus: EventBus,
    secrets: Arc<EncryptedSqliteSecretResolver>,
}

impl SecretService {
    pub fn new(bus: EventBus, secrets: Arc<EncryptedSqliteSecretResolver>) -> Self {
        Self { bus, secrets }
    }

    pub fn set_secret(&self, key: &str, value: &str) -> Result<(), AppError> {
        self.secrets.set_secret(key, value)?;
        let _ = self.bus.refresh_secret_dependent_sources_for_key(Some(key));
        Ok(())
    }

    pub fn delete_secret(&self, key: &str) -> Result<bool, AppError> {
        let deleted = self.secrets.delete_secret(key)?;
        if deleted {
            let _ = self.bus.refresh_secret_dependent_sources_for_key(Some(key));
        }
        Ok(deleted)
    }

    pub fn list_keys(&self) -> Result<Vec<String>, AppError> {
        Ok(self.secrets.list_secret_keys()?)
    }
}
