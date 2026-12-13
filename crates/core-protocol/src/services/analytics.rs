use core_bus::{EventBus, HubAnalyticsQuery, HubAnalyticsSummary};
use hub_app::AppError;

/// Application service exposing bounded, redacted workspace analytics aggregations.
#[derive(Clone)]
pub struct AnalyticsService {
    bus: EventBus,
}

impl AnalyticsService {
    pub fn new(bus: EventBus) -> Self {
        Self { bus }
    }

    pub fn query(&self, query: &HubAnalyticsQuery) -> Result<HubAnalyticsSummary, AppError> {
        Ok(self.bus.store().query_hub_analytics(query)?)
    }
}
