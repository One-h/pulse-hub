use super::{AcpSessionError, AcpSessionService};
use core_bus::EventBus;

impl AcpSessionService {
    pub fn list_recent_cwds(&self) -> Result<Vec<String>, AcpSessionError> {
        Ok(self.store.load_acp_recent_cwds()?)
    }

    pub fn record_recent_cwd(&self, cwd: &str) -> Result<Vec<String>, AcpSessionError> {
        Ok(self.store.record_acp_recent_cwd(cwd, EventBus::now_ms())?)
    }

    pub fn remove_recent_cwd(&self, cwd: &str) -> Result<Vec<String>, AcpSessionError> {
        Ok(self.store.remove_acp_recent_cwd(cwd, EventBus::now_ms())?)
    }
}
