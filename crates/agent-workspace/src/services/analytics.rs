use core_bus::{AnalyticsProvider, BusError};
use hub_app::AppError;
use hub_store::StateStore;
use hub_store::{HubAnalyticsQuery, HubAnalyticsSummary};

/// Application service exposing bounded, redacted workspace analytics aggregations.
#[derive(Clone)]
pub struct AnalyticsService {
    store: StateStore,
}

impl AnalyticsService {
    pub fn new(store: StateStore) -> Self {
        Self { store }
    }

    pub fn query(&self, query: &HubAnalyticsQuery) -> Result<HubAnalyticsSummary, AppError> {
        Ok(self.store.query_hub_analytics(query)?)
    }
}

impl AnalyticsProvider for AnalyticsService {
    fn query_hub_analytics(
        &self,
        query: &HubAnalyticsQuery,
    ) -> Result<HubAnalyticsSummary, BusError> {
        Ok(self.store.query_hub_analytics(query)?)
    }
}
