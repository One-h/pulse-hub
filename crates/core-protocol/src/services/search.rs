use core_bus::EventBus;
use hub_app::AppError;
use widget_pkg::{WorkspaceSearchHit, WorkspaceSearchQuery};

/// Application service orchestrating workspace-wide content search with secret redaction.
#[derive(Clone)]
pub struct SearchService {
    bus: EventBus,
}

impl SearchService {
    pub fn new(bus: EventBus) -> Self {
        Self { bus }
    }

    pub fn search_workspace_content(
        &self,
        query: &WorkspaceSearchQuery,
    ) -> Result<Vec<WorkspaceSearchHit>, AppError> {
        Ok(self.bus.search_workspace_content(query)?)
    }
}
