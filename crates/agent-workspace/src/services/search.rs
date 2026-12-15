use crate::artifact::content::project_graph_ops;
use core_bus::EventBus;
use hub_app::AppError;
use hub_contracts::search::{WorkspaceSearchHit, WorkspaceSearchQuery};
use hub_store::StateStore;

/// Application service orchestrating workspace-wide content search with secret redaction.
#[derive(Clone)]
pub struct SearchService {
    store: StateStore,
    bus: EventBus,
}

impl SearchService {
    pub fn new(store: StateStore, bus: EventBus) -> Self {
        Self { store, bus }
    }

    pub fn search_workspace_content(
        &self,
        query: &WorkspaceSearchQuery,
    ) -> Result<Vec<WorkspaceSearchHit>, AppError> {
        let secrets = self.bus.collect_all_secret_plaintexts();
        Ok(self.store.search_workspace_content_with_graph_resolver(
            query,
            &secrets,
            |artifact_id, branch_id, ops| project_graph_ops(artifact_id, branch_id, ops, None),
        )?)
    }
}
