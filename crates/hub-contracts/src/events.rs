use crate::analytics::HubAnalyticsSummary;
use crate::artifact::AffectedArtifactsSummary;
use crate::bus::BusEvent;
use crate::canvas::{CanvasInfo, CanvasLayoutItem, CanvasZone};
use crate::graph::GraphArtifactSnapshot;
use crate::hitl::HitlInboxSnapshot;
use crate::ipc::AcpAutoResumeNotice;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Reserved prefix for internal Pulse Hub system Event Bus topics.
pub const HUB_TOPIC_PREFIX: &str = "hub.";

/// Wildcard subscription pattern matching all `hub.*` system events.
pub const HUB_TOPIC_WILDCARD: &str = "hub.*";

/// Prefix for notification-domain system events excluded from recursive rule evaluation.
pub const HUB_NOTIFICATION_TOPIC_PREFIX: &str = "hub.notification.";

/// Default Event Bus topic for declarative `hub_analytics` read-only aggregation sources.
pub const HUB_ANALYTICS_DEFAULT_TOPIC: &str = "hub.analytics.summary";

/// System Event Bus topic emitted when a notification rule routes an event to an ACP session.
pub const HUB_NOTIFICATION_ROUTED_TOPIC: &str = "hub.notification.routed";

/// System Event Bus topic emitted when notification rules are created, updated, toggled, or deleted.
pub const HUB_NOTIFICATION_RULES_UPDATED_TOPIC: &str = "hub.notification.rules.updated";

/// System Event Bus topic emitted when scheduled triggers are created, updated, toggled, fired, or deleted.
pub const HUB_SCHEDULED_TRIGGERS_UPDATED_TOPIC: &str = "hub.scheduled_triggers.updated";

/// System Event Bus topic emitted when outbound webhook targets or delivery states change.
pub const HUB_WEBHOOK_TARGETS_UPDATED_TOPIC: &str = "hub.webhook_targets.updated";

/// System Event Bus topic emitted when workspace shared resolvers are created, deleted, reset, tested, or promoted.
pub const HUB_SHARED_RESOLVERS_UPDATED_TOPIC: &str = "hub.shared_resolvers.updated";

/// Synthetic local sandbox topic used when re-evaluating a widget without declared topics on AI action backfill.
pub const HUB_SYNTHETIC_AI_ACTION_TOPIC: &str = "hub.ai_action";

/// Synthetic local sandbox topic used when re-evaluating a widget without declared topics on config update.
pub const HUB_SYNTHETIC_CONFIG_UPDATED_TOPIC: &str = "hub.config.updated";

/// Synthetic local sandbox topic used when re-evaluating a widget without declared topics on locale change.
pub const HUB_SYNTHETIC_LOCALE_CHANGED_TOPIC: &str = "hub.locale.changed";

/// Returns `true` if `topic` belongs to the reserved `hub.*` system namespace.
pub fn is_hub_topic(topic: &str) -> bool {
    topic.trim().starts_with(HUB_TOPIC_PREFIX)
}

/// Returns `true` if `topic` belongs to the `hub.notification.*` namespace.
pub fn is_hub_notification_topic(topic: &str) -> bool {
    topic.trim().starts_with(HUB_NOTIFICATION_TOPIC_PREFIX)
}

/// Exhaustive enumeration of all `hub.*` system Event Bus topics.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq, Hash)]
pub enum HubTopic {
    #[serde(rename = "hub.acp.auto_resumed")]
    AcpAutoResumed,
    #[serde(rename = "hub.acp.dispatched")]
    AcpDispatched,
    #[serde(rename = "hub.acp.updated")]
    AcpUpdated,
    #[serde(rename = "hub.analytics.summary")]
    AnalyticsSummary,
    #[serde(rename = "hub.canvas.updated")]
    CanvasUpdated,
    #[serde(rename = "hub.graph.patched")]
    GraphPatched,
    #[serde(rename = "hub.hitl.updated")]
    HitlUpdated,
    #[serde(rename = "hub.internal")]
    Internal,
    #[serde(rename = "hub.layout.updated")]
    LayoutUpdated,
    #[serde(rename = "hub.notification.routed")]
    NotificationRouted,
    #[serde(rename = "hub.notification.rules.updated")]
    NotificationRulesUpdated,
    #[serde(rename = "hub.scheduled_triggers.updated")]
    ScheduledTriggersUpdated,
    #[serde(rename = "hub.shared_resolvers.updated")]
    SharedResolversUpdated,
    #[serde(rename = "hub.webhook_targets.updated")]
    WebhookTargetsUpdated,
    #[serde(rename = "hub.widget.deleted")]
    WidgetDeleted,
    #[serde(rename = "hub.widget.updated")]
    WidgetUpdated,
    #[serde(rename = "hub.zones.updated")]
    ZonesUpdated,
}

impl HubTopic {
    pub const ALL: &'static [HubTopic] = &[
        Self::AcpAutoResumed,
        Self::AcpDispatched,
        Self::AcpUpdated,
        Self::AnalyticsSummary,
        Self::CanvasUpdated,
        Self::GraphPatched,
        Self::HitlUpdated,
        Self::Internal,
        Self::LayoutUpdated,
        Self::NotificationRouted,
        Self::NotificationRulesUpdated,
        Self::ScheduledTriggersUpdated,
        Self::SharedResolversUpdated,
        Self::WebhookTargetsUpdated,
        Self::WidgetDeleted,
        Self::WidgetUpdated,
        Self::ZonesUpdated,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::AcpAutoResumed => "hub.acp.auto_resumed",
            Self::AcpDispatched => "hub.acp.dispatched",
            Self::AcpUpdated => "hub.acp.updated",
            Self::AnalyticsSummary => HUB_ANALYTICS_DEFAULT_TOPIC,
            Self::CanvasUpdated => "hub.canvas.updated",
            Self::GraphPatched => "hub.graph.patched",
            Self::HitlUpdated => "hub.hitl.updated",
            Self::Internal => "hub.internal",
            Self::LayoutUpdated => "hub.layout.updated",
            Self::NotificationRouted => HUB_NOTIFICATION_ROUTED_TOPIC,
            Self::NotificationRulesUpdated => HUB_NOTIFICATION_RULES_UPDATED_TOPIC,
            Self::ScheduledTriggersUpdated => HUB_SCHEDULED_TRIGGERS_UPDATED_TOPIC,
            Self::SharedResolversUpdated => HUB_SHARED_RESOLVERS_UPDATED_TOPIC,
            Self::WebhookTargetsUpdated => HUB_WEBHOOK_TARGETS_UPDATED_TOPIC,
            Self::WidgetDeleted => "hub.widget.deleted",
            Self::WidgetUpdated => "hub.widget.updated",
            Self::ZonesUpdated => "hub.zones.updated",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HubAcpDispatchedPayload {
    pub action: String,
    #[serde(default)]
    pub source_session_id: Option<String>,
    pub target_session_id: String,
    pub canvas_id: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HubAcpUpdatedPayload {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub canvas_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_ids: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub items: Option<Vec<CanvasLayoutItem>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub affected_artifacts: Option<AffectedArtifactsSummary>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HubCanvasUpdatedPayload {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub canvas: Option<CanvasInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub canvas_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deleted: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HubGraphPatchedPayload {
    pub action: String,
    pub widget_id: String,
    pub artifact_id: String,
    pub branch_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_seq: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_seq: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_steps: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changed_node_ids: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changed_edge_ids: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changed_group_ids: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub forked_from_branch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub forked_from_seq: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub snapshot: GraphArtifactSnapshot,
    pub state: Value,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HubInternalPayload {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HubLayoutUpdatedPayload {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub canvas_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub widget_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub removed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub strategy: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub items: Option<Vec<CanvasLayoutItem>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub acp_items: Option<Vec<CanvasLayoutItem>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HubNotificationRoutedPayload {
    pub history_id: String,
    pub rule_id: String,
    pub rule_name: String,
    pub topic: String,
    #[serde(default)]
    pub source_widget_id: Option<String>,
    pub target_session_id: String,
    #[serde(default)]
    pub target_session_label: Option<String>,
    pub is_test: bool,
    pub routed_at: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HubNotificationRulesUpdatedPayload {
    pub action: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rule_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub topic: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub widget_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rule_ids: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub count: Option<usize>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HubScheduledTriggersUpdatedPayload {
    pub action: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trigger_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<i64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HubSharedResolversUpdatedPayload {
    pub action: String,
    pub resolver_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ok: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_widget_id: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HubWebhookTargetsUpdatedPayload {
    pub action: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<i64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HubWidgetDeletedPayload {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub widget_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_session_id: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HubWidgetUpdatedPayload {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub widget_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub widget_ids: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub count: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artifact_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub canvas_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step_seq: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub activated: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paused: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub promoted: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub patched: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub live_status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_live_proposal: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission_reset: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub feedback_enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub feedback_rule_count: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow_ai_read: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub promoted_shared_resolver_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_mtime_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_managed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reloaded_from_source: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub applied_ops: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub block_count: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub series_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schedule_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub series_snapshot_count: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<Value>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HubZonesUpdatedPayload {
    pub canvas_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zone: Option<CanvasZone>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deleted_id: Option<String>,
}

/// Strongly typed `hub.*` system Event Bus event union.
/// All internal system events emitted on the Event Bus MUST be constructed via this enum.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(tag = "topic", content = "payload")]
#[allow(clippy::large_enum_variant)]
pub enum HubEvent {
    #[serde(rename = "hub.acp.auto_resumed")]
    AcpAutoResumed(AcpAutoResumeNotice),
    #[serde(rename = "hub.acp.dispatched")]
    AcpDispatched(HubAcpDispatchedPayload),
    #[serde(rename = "hub.acp.updated")]
    AcpUpdated(HubAcpUpdatedPayload),
    #[serde(rename = "hub.analytics.summary")]
    AnalyticsSummary(HubAnalyticsSummary),
    #[serde(rename = "hub.canvas.updated")]
    CanvasUpdated(HubCanvasUpdatedPayload),
    #[serde(rename = "hub.graph.patched")]
    GraphPatched(HubGraphPatchedPayload),
    #[serde(rename = "hub.hitl.updated")]
    HitlUpdated(HitlInboxSnapshot),
    #[serde(rename = "hub.internal")]
    Internal(HubInternalPayload),
    #[serde(rename = "hub.layout.updated")]
    LayoutUpdated(HubLayoutUpdatedPayload),
    #[serde(rename = "hub.notification.routed")]
    NotificationRouted(HubNotificationRoutedPayload),
    #[serde(rename = "hub.notification.rules.updated")]
    NotificationRulesUpdated(HubNotificationRulesUpdatedPayload),
    #[serde(rename = "hub.scheduled_triggers.updated")]
    ScheduledTriggersUpdated(HubScheduledTriggersUpdatedPayload),
    #[serde(rename = "hub.shared_resolvers.updated")]
    SharedResolversUpdated(HubSharedResolversUpdatedPayload),
    #[serde(rename = "hub.webhook_targets.updated")]
    WebhookTargetsUpdated(HubWebhookTargetsUpdatedPayload),
    #[serde(rename = "hub.widget.deleted")]
    WidgetDeleted(HubWidgetDeletedPayload),
    #[serde(rename = "hub.widget.updated")]
    WidgetUpdated(HubWidgetUpdatedPayload),
    #[serde(rename = "hub.zones.updated")]
    ZonesUpdated(HubZonesUpdatedPayload),
}

impl HubEvent {
    pub const fn hub_topic(&self) -> HubTopic {
        match self {
            Self::AcpAutoResumed(_) => HubTopic::AcpAutoResumed,
            Self::AcpDispatched(_) => HubTopic::AcpDispatched,
            Self::AcpUpdated(_) => HubTopic::AcpUpdated,
            Self::AnalyticsSummary(_) => HubTopic::AnalyticsSummary,
            Self::CanvasUpdated(_) => HubTopic::CanvasUpdated,
            Self::GraphPatched(_) => HubTopic::GraphPatched,
            Self::HitlUpdated(_) => HubTopic::HitlUpdated,
            Self::Internal(_) => HubTopic::Internal,
            Self::LayoutUpdated(_) => HubTopic::LayoutUpdated,
            Self::NotificationRouted(_) => HubTopic::NotificationRouted,
            Self::NotificationRulesUpdated(_) => HubTopic::NotificationRulesUpdated,
            Self::ScheduledTriggersUpdated(_) => HubTopic::ScheduledTriggersUpdated,
            Self::SharedResolversUpdated(_) => HubTopic::SharedResolversUpdated,
            Self::WebhookTargetsUpdated(_) => HubTopic::WebhookTargetsUpdated,
            Self::WidgetDeleted(_) => HubTopic::WidgetDeleted,
            Self::WidgetUpdated(_) => HubTopic::WidgetUpdated,
            Self::ZonesUpdated(_) => HubTopic::ZonesUpdated,
        }
    }

    pub const fn topic(&self) -> &'static str {
        self.hub_topic().as_str()
    }

    /// Serialize `self` into `(topic, payload)` preserving exact JSON wire compatibility.
    pub fn into_topic_and_payload(self) -> (&'static str, Value) {
        let topic = self.topic();
        let payload = match self {
            Self::AcpAutoResumed(p) => serde_json::to_value(p),
            Self::AcpDispatched(p) => serde_json::to_value(p),
            Self::AcpUpdated(p) => serde_json::to_value(p),
            Self::AnalyticsSummary(p) => serde_json::to_value(p),
            Self::CanvasUpdated(p) => serde_json::to_value(p),
            Self::GraphPatched(p) => serde_json::to_value(p),
            Self::HitlUpdated(p) => serde_json::to_value(p),
            Self::Internal(p) => serde_json::to_value(p),
            Self::LayoutUpdated(p) => serde_json::to_value(p),
            Self::NotificationRouted(p) => serde_json::to_value(p),
            Self::NotificationRulesUpdated(p) => serde_json::to_value(p),
            Self::ScheduledTriggersUpdated(p) => serde_json::to_value(p),
            Self::SharedResolversUpdated(p) => serde_json::to_value(p),
            Self::WebhookTargetsUpdated(p) => serde_json::to_value(p),
            Self::WidgetDeleted(p) => serde_json::to_value(p),
            Self::WidgetUpdated(p) => serde_json::to_value(p),
            Self::ZonesUpdated(p) => serde_json::to_value(p),
        }
        .unwrap_or_else(|_| Value::Object(Default::default()));
        (topic, payload)
    }

    /// Convert into a `BusEvent` wire record.
    pub fn into_bus_event(self, ts: i64, source: impl Into<String>) -> BusEvent {
        let (topic, payload) = self.into_topic_and_payload();
        BusEvent {
            topic: topic.to_string(),
            payload,
            ts,
            source: source.into(),
        }
    }
}
