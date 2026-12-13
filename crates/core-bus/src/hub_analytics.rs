use crate::error::BusError;

pub use hub_store::analytics::{
    HubAnalyticsArtifactsByKind, HubAnalyticsEngineStats, HubAnalyticsOverview, HubAnalyticsQuery,
    HubAnalyticsRuleStats, HubAnalyticsSummary, HubAnalyticsToolStats, HubAnalyticsTrendBucket,
    HubAnalyticsWindowMeta, MAX_TOP_RULES, MAX_TOP_TOOLS,
};

/// Injected query provider for `hub_analytics` data sources (implemented in `core-protocol`
/// via `AnalyticsService` so `core-bus` only owns scheduling and never queries analytics directly).
pub trait AnalyticsProvider: Send + Sync {
    fn query_hub_analytics(
        &self,
        query: &HubAnalyticsQuery,
    ) -> Result<HubAnalyticsSummary, BusError>;
}
