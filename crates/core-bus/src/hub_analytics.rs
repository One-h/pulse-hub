use crate::error::BusError;
use hub_store::analytics::{HubAnalyticsQuery, HubAnalyticsSummary};

/// Injected query provider for `hub_analytics` data sources (implemented in `agent-workspace`
/// via `AnalyticsService` so `core-bus` only owns scheduling and never queries analytics directly).
pub trait AnalyticsProvider: Send + Sync {
    fn query_hub_analytics(
        &self,
        query: &HubAnalyticsQuery,
    ) -> Result<HubAnalyticsSummary, BusError>;
}
