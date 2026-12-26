use crate::error::AppError;
use crate::origin::Origin;
use core_bus::{EventBus, ScheduleEngine};
use hub_contracts::bus::{BusEvent, BusTestPushResult};
use hub_contracts::canvas::DEFAULT_CANVAS_ID;
use hub_contracts::desktop::{DesktopSettings, EdgeDirection, ResolvedLocale};
use hub_contracts::events::{
    HubEvent, HubNotificationRulesUpdatedPayload, HubScheduledTriggersUpdatedPayload,
    HubWebhookTargetsUpdatedPayload,
};
use hub_contracts::notifications::{
    AcpRoutingHistoryEntry, NotificationHistoryEntry, NotificationRule, NotificationSettings,
    NotificationTriggerEvent, TopicSummary, MAX_ACP_ROUTING_HISTORY, MAX_NOTIFICATION_HISTORY,
};
use hub_contracts::schedules::{ScheduleTestFireResult, ScheduledTrigger};
use hub_contracts::webhooks::{
    WebhookDeliveryEntry, WebhookTarget, WebhookTestSendResult, MAX_WEBHOOK_DELIVERY_HISTORY,
};
use hub_store::StateStore;
use serde_json::{Map, Value};
use std::sync::Arc;

/// Outcome returned by [`SettingsService::upsert_notification_rule_with_event`].
#[derive(Debug, Clone)]
pub struct NotificationRuleUpsertOutcome {
    pub rule: NotificationRule,
    pub created: bool,
    pub settings: NotificationSettings,
}

/// Application service governing desktop settings, notification settings, rules, and routing history.
#[derive(Clone)]
pub struct SettingsService {
    store: StateStore,
    bus: EventBus,
    locale_detector: Arc<dyn Fn() -> ResolvedLocale + Send + Sync>,
}

impl SettingsService {
    pub fn new(store: StateStore, bus: EventBus) -> Self {
        Self {
            store,
            bus,
            locale_detector: Arc::new(|| ResolvedLocale::EnUs),
        }
    }

    pub fn with_locale_detector<F>(mut self, detector: F) -> Self
    where
        F: Fn() -> ResolvedLocale + Send + Sync + 'static,
    {
        self.locale_detector = Arc::new(detector);
        self
    }

    pub fn bus(&self) -> &EventBus {
        &self.bus
    }

    pub fn load_desktop_settings(&self) -> Result<DesktopSettings, AppError> {
        Ok(self
            .store
            .load_desktop_settings_with(|| (self.locale_detector)())?)
    }

    /// Load desktop settings and sanitize any dangling canvas references back to `DEFAULT_CANVAS_ID`.
    pub fn load_or_default_desktop_settings(&self) -> DesktopSettings {
        let mut settings = self.load_desktop_settings().unwrap_or_default();
        if self
            .store
            .get_canvas(&settings.active_canvas_id)
            .ok()
            .flatten()
            .is_none()
        {
            settings.active_canvas_id = DEFAULT_CANVAS_ID.to_string();
        }
        for dir in EdgeDirection::ALL {
            let slot = settings.edge_summon.slot_mut(dir);
            if self
                .store
                .get_canvas(&slot.canvas_id)
                .ok()
                .flatten()
                .is_none()
            {
                slot.canvas_id = DEFAULT_CANVAS_ID.to_string();
            }
        }
        if let Some(ref qc_canvas_id) = settings.quick_capture_canvas_id {
            if self.store.get_canvas(qc_canvas_id).ok().flatten().is_none() {
                settings.quick_capture_canvas_id = None;
            }
        }
        settings
    }

    pub fn save_desktop_settings(
        &self,
        settings: &DesktopSettings,
    ) -> Result<DesktopSettings, AppError> {
        Ok(self
            .store
            .save_desktop_settings_with(settings, EventBus::now_ms(), || {
                (self.locale_detector)()
            })?)
    }

    pub fn resolve_locale(&self) -> ResolvedLocale {
        self.load_desktop_settings()
            .unwrap_or_default()
            .locale
            .resolve_with(|| (self.locale_detector)())
    }

    pub fn resolve_locale_strict(&self) -> Result<ResolvedLocale, AppError> {
        Ok(self
            .load_desktop_settings()?
            .locale
            .resolve_with(|| (self.locale_detector)()))
    }

    pub fn active_canvas_id(&self) -> String {
        self.load_desktop_settings()
            .ok()
            .map(|s| s.active_canvas_id)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_CANVAS_ID.to_string())
    }

    pub fn list_bus_topics(&self) -> Vec<TopicSummary> {
        self.bus.list_topics()
    }

    pub fn send_test_push(&self) -> BusTestPushResult {
        let events = self.bus.publish_test_push();
        BusTestPushResult {
            sent_count: events.len(),
            events,
        }
    }

    pub fn latest_matching_topic_sample(&self, topic_pattern: &str) -> Option<BusEvent> {
        self.bus.latest_matching_topic_sample(topic_pattern)
    }

    pub fn list_notification_rules(&self) -> Result<Vec<NotificationRule>, AppError> {
        Ok(self.bus.notifications().list_rules()?)
    }

    pub fn get_notification_rule(&self, id: &str) -> Result<Option<NotificationRule>, AppError> {
        Ok(self.bus.notifications().get_rule(id)?)
    }

    fn sync_sources_for_rule_topics(&self, patterns: Vec<String>) {
        if let Err(err) = self.bus.sync_widget_sources_for_rule_patterns(&patterns) {
            tracing::warn!(
                error = %err,
                "failed to sync widget sources after notification rule change"
            );
        }
    }

    pub fn save_notification_rule(
        &self,
        rule: &NotificationRule,
    ) -> Result<NotificationRule, AppError> {
        let engine = self.bus.notifications();
        let prev_topic = if !rule.id.is_empty() {
            engine.get_rule(&rule.id)?.map(|r| r.topic)
        } else {
            None
        };
        let saved = engine.save_rule(rule)?;
        let mut patterns = vec![saved.topic.clone()];
        if let Some(old_topic) = prev_topic {
            if old_topic != saved.topic {
                patterns.push(old_topic);
            }
        }
        self.sync_sources_for_rule_topics(patterns);
        Ok(saved)
    }

    pub fn upsert_notification_rule_with_event(
        &self,
        rule: &NotificationRule,
        origin: Origin,
    ) -> Result<NotificationRuleUpsertOutcome, AppError> {
        let engine = self.bus.notifications();
        let prev_rule = if !rule.id.is_empty() {
            engine.get_rule(&rule.id)?
        } else {
            None
        };
        let existed_before = prev_rule.is_some();
        let saved = engine.save_rule(rule)?;
        let mut patterns = vec![saved.topic.clone()];
        if let Some(old_rule) = prev_rule {
            if old_rule.topic != saved.topic {
                patterns.push(old_rule.topic);
            }
        }
        self.sync_sources_for_rule_topics(patterns);
        let settings = engine.get_settings()?;

        self.bus.publish_hub(
            HubEvent::NotificationRulesUpdated(HubNotificationRulesUpdatedPayload {
                action: "upsert".to_string(),
                created: Some(!existed_before),
                rule_id: Some(saved.id.clone()),
                topic: Some(saved.topic.clone()),
                enabled: Some(saved.enabled),
                updated_at: Some(saved.updated_at),
                ..Default::default()
            }),
            origin.as_str(),
        );

        Ok(NotificationRuleUpsertOutcome {
            rule: saved,
            created: !existed_before,
            settings,
        })
    }

    pub fn set_notification_rule_enabled(&self, id: &str, enabled: bool) -> Result<bool, AppError> {
        let engine = self.bus.notifications();
        let topic = engine.get_rule(id)?.map(|r| r.topic);
        let updated = engine.set_rule_enabled(id, enabled)?;
        if updated {
            if let Some(topic) = topic {
                self.sync_sources_for_rule_topics(vec![topic]);
            }
        }
        Ok(updated)
    }

    pub fn delete_notification_rule(&self, id: &str) -> Result<bool, AppError> {
        let engine = self.bus.notifications();
        let topic = engine.get_rule(id)?.map(|r| r.topic);
        let deleted = engine.delete_rule(id)?;
        if deleted {
            if let Some(topic) = topic {
                self.sync_sources_for_rule_topics(vec![topic]);
            }
        }
        Ok(deleted)
    }

    pub fn delete_notification_rule_with_event(
        &self,
        id: &str,
        origin: Origin,
    ) -> Result<bool, AppError> {
        let engine = self.bus.notifications();
        let topic = engine.get_rule(id)?.map(|r| r.topic);
        let deleted = engine.delete_rule(id)?;
        if deleted {
            if let Some(topic) = topic {
                self.sync_sources_for_rule_topics(vec![topic]);
            }
            self.bus.publish_hub(
                HubEvent::NotificationRulesUpdated(HubNotificationRulesUpdatedPayload {
                    action: "delete".to_string(),
                    rule_id: Some(id.to_string()),
                    ..Default::default()
                }),
                origin.as_str(),
            );
        }
        Ok(deleted)
    }

    pub fn test_fire_notification_rule(
        &self,
        id: Option<&str>,
        rule: Option<NotificationRule>,
    ) -> Result<NotificationTriggerEvent, AppError> {
        let target = if let Some(rule_val) = rule {
            rule_val
        } else if let Some(rule_id) = id {
            self.bus.notifications().get_rule(rule_id)?.ok_or_else(|| {
                AppError::InvalidInput(format!("notification rule '{rule_id}' not found"))
            })?
        } else {
            return Err(AppError::InvalidInput("id or rule is required".into()));
        };
        let sample = self.bus.latest_matching_topic_sample(&target.topic);
        Ok(self.bus.notifications().test_fire_rule(&target, sample)?)
    }

    pub fn get_notification_settings(&self) -> Result<NotificationSettings, AppError> {
        Ok(self.bus.notifications().get_settings()?)
    }

    pub fn update_notification_settings(
        &self,
        settings: &NotificationSettings,
    ) -> Result<NotificationSettings, AppError> {
        Ok(self.bus.notifications().update_settings(settings)?)
    }

    pub fn list_notification_history(
        &self,
        limit: Option<usize>,
    ) -> Result<Vec<NotificationHistoryEntry>, AppError> {
        Ok(self
            .bus
            .notifications()
            .list_history(limit.unwrap_or(MAX_NOTIFICATION_HISTORY))?)
    }

    pub fn mark_notification_history_read(&self, id: Option<&str>) -> Result<usize, AppError> {
        Ok(self.bus.notifications().mark_history_read(id)?)
    }

    pub fn clear_notification_history(&self) -> Result<usize, AppError> {
        Ok(self.bus.notifications().clear_history()?)
    }

    pub fn list_acp_routing_history(
        &self,
        limit: Option<usize>,
    ) -> Result<Vec<AcpRoutingHistoryEntry>, AppError> {
        Ok(self
            .bus
            .notifications()
            .list_acp_routing_history(limit.unwrap_or(MAX_ACP_ROUTING_HISTORY))?)
    }

    pub fn clear_acp_routing_history(&self) -> Result<usize, AppError> {
        Ok(self.bus.notifications().clear_acp_routing_history()?)
    }

    pub fn upsert_notification_rule_from_json(
        &self,
        args: Value,
        origin: Origin,
    ) -> Result<NotificationRuleUpsertOutcome, AppError> {
        let normalized = validate_rule_upsert_payload(args)?;
        self.upsert_notification_rule_with_event(&normalized, origin)
    }

    pub fn list_scheduled_triggers(&self) -> Result<Vec<ScheduledTrigger>, AppError> {
        Ok(self.bus.schedules().list_triggers()?)
    }

    pub fn get_scheduled_trigger(&self, id: &str) -> Result<Option<ScheduledTrigger>, AppError> {
        Ok(self.bus.schedules().get_trigger(id)?)
    }

    pub fn save_scheduled_trigger(
        &self,
        trigger: &ScheduledTrigger,
        origin: Origin,
    ) -> Result<ScheduledTrigger, AppError> {
        let now_ms = ScheduleEngine::now_ms();
        let saved = self.bus.schedules().save_trigger(trigger, now_ms)?;
        self.bus.publish_hub(
            HubEvent::ScheduledTriggersUpdated(HubScheduledTriggersUpdatedPayload {
                action: "upsert".to_string(),
                trigger_id: Some(saved.id.clone()),
                enabled: Some(saved.enabled),
                updated_at: Some(saved.updated_at),
            }),
            origin.as_str(),
        );
        Ok(saved)
    }

    pub fn set_scheduled_trigger_enabled(
        &self,
        id: &str,
        enabled: bool,
        origin: Origin,
    ) -> Result<Option<ScheduledTrigger>, AppError> {
        let now_ms = ScheduleEngine::now_ms();
        let updated = self
            .bus
            .schedules()
            .set_trigger_enabled(id, enabled, now_ms)?;
        if let Some(ref trig) = updated {
            self.bus.publish_hub(
                HubEvent::ScheduledTriggersUpdated(HubScheduledTriggersUpdatedPayload {
                    action: "toggle".to_string(),
                    trigger_id: Some(trig.id.clone()),
                    enabled: Some(trig.enabled),
                    updated_at: Some(trig.updated_at),
                }),
                origin.as_str(),
            );
        }
        Ok(updated)
    }

    pub fn delete_scheduled_trigger(&self, id: &str, origin: Origin) -> Result<bool, AppError> {
        let deleted = self.bus.schedules().delete_trigger(id)?;
        if deleted {
            self.bus.publish_hub(
                HubEvent::ScheduledTriggersUpdated(HubScheduledTriggersUpdatedPayload {
                    action: "delete".to_string(),
                    trigger_id: Some(id.to_string()),
                    ..Default::default()
                }),
                origin.as_str(),
            );
        }
        Ok(deleted)
    }

    pub fn test_fire_scheduled_trigger(
        &self,
        id: Option<&str>,
        trigger: Option<ScheduledTrigger>,
        origin: Origin,
    ) -> Result<ScheduleTestFireResult, AppError> {
        let target = if let Some(draft) = trigger {
            let mut normalized = draft.normalized()?;
            if normalized.id.is_empty() {
                normalized.id = "draft".to_string();
            }
            if normalized.topic.trim().is_empty() {
                normalized.topic = format!(
                    "{}{}",
                    hub_contracts::schedules::SCHEDULE_TOPIC_PREFIX,
                    normalized.id
                );
            }
            normalized
        } else if let Some(trigger_id) = id.map(str::trim).filter(|s| !s.is_empty()) {
            self.bus
                .schedules()
                .get_trigger(trigger_id)?
                .ok_or_else(|| {
                    AppError::InvalidInput(format!("scheduled trigger '{trigger_id}' not found"))
                })?
        } else {
            return Err(AppError::InvalidInput("id or trigger is required".into()));
        };

        let now_ms = ScheduleEngine::now_ms();
        let event = ScheduleEngine::make_fire_bus_event(&target, now_ms, now_ms, true);
        let (emitted, matched_rule_count, dispatched_acp_count) =
            self.bus.publish_schedule_fire(event);

        if id.is_some_and(|s| !s.trim().is_empty()) && target.id != "draft" {
            let _ = self
                .bus
                .schedules()
                .record_test_fire_timestamp(&target.id, now_ms)?;
        }
        self.bus.publish_hub(
            HubEvent::ScheduledTriggersUpdated(HubScheduledTriggersUpdatedPayload {
                action: "test_fire".to_string(),
                trigger_id: Some(target.id.clone()),
                enabled: Some(target.enabled),
                updated_at: Some(now_ms),
            }),
            origin.as_str(),
        );

        Ok(ScheduleTestFireResult {
            trigger_id: target.id,
            topic: emitted.topic,
            fired_at: now_ms,
            matched_rule_count,
            dispatched_acp_count,
        })
    }

    pub fn list_webhook_targets(&self) -> Result<Vec<WebhookTarget>, AppError> {
        Ok(self.store.list_webhook_targets()?)
    }

    pub fn save_webhook_target(
        &self,
        target: &WebhookTarget,
        origin: Origin,
    ) -> Result<WebhookTarget, AppError> {
        let saved = self
            .store
            .upsert_webhook_target(target, EventBus::now_ms())?;
        self.bus.publish_hub(
            HubEvent::WebhookTargetsUpdated(HubWebhookTargetsUpdatedPayload {
                action: "upsert".to_string(),
                target_id: Some(saved.id.clone()),
                enabled: Some(saved.enabled),
                updated_at: Some(saved.updated_at),
            }),
            origin.as_str(),
        );
        Ok(saved)
    }

    pub fn set_webhook_target_enabled(
        &self,
        id: &str,
        enabled: bool,
        origin: Origin,
    ) -> Result<Option<WebhookTarget>, AppError> {
        let clean_id = id.trim();
        let now_ms = EventBus::now_ms();
        let updated = self
            .store
            .set_webhook_target_enabled(clean_id, enabled, now_ms)?;
        if !updated {
            return Ok(None);
        }
        let target = self.store.get_webhook_target(clean_id)?;
        self.bus.publish_hub(
            HubEvent::WebhookTargetsUpdated(HubWebhookTargetsUpdatedPayload {
                action: "toggle".to_string(),
                target_id: Some(clean_id.to_string()),
                enabled: Some(enabled),
                updated_at: Some(now_ms),
            }),
            origin.as_str(),
        );
        Ok(target)
    }

    pub fn delete_webhook_target(&self, id: &str, origin: Origin) -> Result<bool, AppError> {
        let clean_id = id.trim();
        let deleted = self.store.delete_webhook_target(clean_id)?;
        if deleted {
            self.bus.publish_hub(
                HubEvent::WebhookTargetsUpdated(HubWebhookTargetsUpdatedPayload {
                    action: "delete".to_string(),
                    target_id: Some(clean_id.to_string()),
                    ..Default::default()
                }),
                origin.as_str(),
            );
        }
        Ok(deleted)
    }

    pub async fn test_send_webhook_target(
        &self,
        id: Option<&str>,
        target: Option<WebhookTarget>,
        origin: Origin,
    ) -> Result<WebhookTestSendResult, AppError> {
        let resolved = if let Some(draft) = target {
            draft.normalized()?
        } else if let Some(target_id) = id.map(str::trim).filter(|s| !s.is_empty()) {
            self.store.get_webhook_target(target_id)?.ok_or_else(|| {
                AppError::InvalidInput(format!("webhook target '{target_id}' not found"))
            })?
        } else {
            return Err(AppError::InvalidInput("id or target is required".into()));
        };
        let result = self.bus.webhooks().send_test(&resolved).await;
        self.bus.publish_hub(
            HubEvent::WebhookTargetsUpdated(HubWebhookTargetsUpdatedPayload {
                action: "test".to_string(),
                target_id: (!result.target_id.is_empty()).then(|| result.target_id.clone()),
                enabled: None,
                updated_at: Some(result.delivered_at),
            }),
            origin.as_str(),
        );
        Ok(result)
    }

    pub fn list_webhook_deliveries(
        &self,
        target_id: Option<&str>,
        limit: Option<usize>,
    ) -> Result<Vec<WebhookDeliveryEntry>, AppError> {
        Ok(self
            .store
            .list_webhook_deliveries(target_id, limit.unwrap_or(MAX_WEBHOOK_DELIVERY_HISTORY))?)
    }

    pub fn clear_webhook_deliveries(&self, origin: Origin) -> Result<usize, AppError> {
        let cleared = self.store.clear_webhook_deliveries()?;
        self.bus.publish_hub(
            HubEvent::WebhookTargetsUpdated(HubWebhookTargetsUpdatedPayload {
                action: "clear_history".to_string(),
                target_id: None,
                enabled: None,
                updated_at: Some(EventBus::now_ms()),
            }),
            origin.as_str(),
        );
        Ok(cleared)
    }
}

pub const ALLOWED_RULE_FIELDS: &[&str] = &[
    "id",
    "name",
    "enabled",
    "topic",
    "matchMode",
    "conditions",
    "forSec",
    "cooldownSec",
    "dedupKeyTemplate",
    "dedupTtlSec",
    "actions",
    "sourceWidgetId",
    "createdAt",
    "updatedAt",
];
pub const ALLOWED_CONDITION_FIELDS: &[&str] = &["path", "op", "value"];
pub const ALLOWED_CONDITION_OPS: &[&str] =
    &["eq", "neq", "gt", "gte", "lt", "lte", "contains", "exists"];
pub const ALLOWED_ACTION_FIELDS: &[&str] = &[
    "osNotification",
    "highlightWidgetId",
    "summonEdge",
    "routeToAcpSession",
    "webhookTargetIds",
];
pub const ALLOWED_OS_NOTIFICATION_FIELDS: &[&str] = &["enabled", "title", "body"];
pub const ALLOWED_ROUTE_ACP_FIELDS: &[&str] = &[
    "enabled",
    "targetSessionId",
    "promptTemplate",
    "includePreviousBaseline",
    "baselineSeriesKey",
];
pub const ALLOWED_SUMMON_EDGES: &[&str] = &["left", "right", "top", "bottom"];
pub const ALLOWED_RULE_LIST_FIELDS: &[&str] = &["topic", "targetSessionId"];
pub const ALLOWED_RULE_DELETE_FIELDS: &[&str] = &["id", "confirmed"];

pub fn reject_unknown_rule_keys(
    obj: &Map<String, Value>,
    allowed: &[&str],
    context: &str,
) -> Result<(), AppError> {
    for key in obj.keys() {
        if !allowed.contains(&key.as_str()) {
            let hint = match (context, key.as_str()) {
                ("rule_upsert", "dedupKey") => " (use 'dedupKeyTemplate')",
                ("rule_upsert", "targetSessionId") => {
                    " (place inside 'actions.routeToAcpSession.targetSessionId')"
                }
                (
                    "rule_upsert",
                    "autoRoutingPaused" | "notificationsMuted" | "quietHours" | "settings",
                ) => " (global mute/pause settings cannot be modified by agents)",
                (_, "operator") if context.starts_with("conditions[") => " (use 'op')",
                _ => "",
            };
            return Err(AppError::InvalidInput(format!(
                "unknown field '{key}' in {context}{hint}"
            )));
        }
    }
    Ok(())
}

pub fn validate_rule_upsert_payload(args: Value) -> Result<NotificationRule, AppError> {
    let mut root = match args {
        Value::Object(map) => map,
        _ => {
            return Err(AppError::InvalidInput(
                "rule_upsert arguments must be a JSON object".into(),
            ));
        }
    };

    reject_unknown_rule_keys(&root, ALLOWED_RULE_FIELDS, "rule_upsert")?;

    let has_name = root
        .get("name")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty());
    if !has_name {
        return Err(AppError::InvalidInput("missing 'name'".into()));
    }

    let has_topic = root
        .get("topic")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty());
    if !has_topic {
        return Err(AppError::InvalidInput("missing 'topic'".into()));
    }

    if let Some(match_mode) = root.get("matchMode").filter(|v| !v.is_null()) {
        let mode_str = match_mode
            .as_str()
            .ok_or_else(|| AppError::InvalidInput("'matchMode' must be a string".into()))?;
        if !matches!(mode_str, "all" | "any") {
            return Err(AppError::InvalidInput(format!(
                "invalid matchMode '{mode_str}'; expected 'all' or 'any'"
            )));
        }
    }

    if let Some(conditions_val) = root.get("conditions").filter(|v| !v.is_null()) {
        let conditions = conditions_val
            .as_array()
            .ok_or_else(|| AppError::InvalidInput("'conditions' must be an array".into()))?;
        for (idx, item) in conditions.iter().enumerate() {
            let cond_obj = item.as_object().ok_or_else(|| {
                AppError::InvalidInput(format!("conditions[{idx}] must be a JSON object"))
            })?;
            let ctx = format!("conditions[{idx}]");
            reject_unknown_rule_keys(cond_obj, ALLOWED_CONDITION_FIELDS, &ctx)?;

            let op_val = cond_obj.get("op").ok_or_else(|| {
                AppError::InvalidInput(format!("missing 'op' at conditions[{idx}]"))
            })?;
            let op_str = op_val.as_str().ok_or_else(|| {
                AppError::InvalidInput(format!("'op' at conditions[{idx}] must be a string"))
            })?;
            if !ALLOWED_CONDITION_OPS.contains(&op_str) {
                return Err(AppError::InvalidInput(format!(
                    "invalid condition operator '{op_str}' at conditions[{idx}].op; expected one of: {}",
                    ALLOWED_CONDITION_OPS.join(", ")
                )));
            }
        }
    }

    if let Some(actions_val) = root.get_mut("actions").filter(|v| !v.is_null()) {
        let actions_obj = actions_val
            .as_object_mut()
            .ok_or_else(|| AppError::InvalidInput("'actions' must be a JSON object".into()))?;
        reject_unknown_rule_keys(actions_obj, ALLOWED_ACTION_FIELDS, "actions")?;

        if let Some(edge_val) = actions_obj.get("summonEdge").filter(|v| !v.is_null()) {
            let edge_str = edge_val.as_str().ok_or_else(|| {
                AppError::InvalidInput("'actions.summonEdge' must be a string".into())
            })?;
            if !ALLOWED_SUMMON_EDGES.contains(&edge_str) {
                return Err(AppError::InvalidInput(format!(
                    "invalid actions.summonEdge '{edge_str}'; expected one of: {}",
                    ALLOWED_SUMMON_EDGES.join(", ")
                )));
            }
        }

        if let Some(os_val) = actions_obj
            .get_mut("osNotification")
            .filter(|v| !v.is_null())
        {
            let os_obj = os_val.as_object_mut().ok_or_else(|| {
                AppError::InvalidInput("'actions.osNotification' must be a JSON object".into())
            })?;
            reject_unknown_rule_keys(
                os_obj,
                ALLOWED_OS_NOTIFICATION_FIELDS,
                "actions.osNotification",
            )?;
            if !os_obj.contains_key("title") || os_obj.get("title") == Some(&Value::Null) {
                os_obj.insert("title".into(), Value::String(String::new()));
            }
            if !os_obj.contains_key("body") || os_obj.get("body") == Some(&Value::Null) {
                os_obj.insert("body".into(), Value::String(String::new()));
            }
        }

        if let Some(acp_val) = actions_obj
            .get("routeToAcpSession")
            .filter(|v| !v.is_null())
        {
            let acp_obj = acp_val.as_object().ok_or_else(|| {
                AppError::InvalidInput("'actions.routeToAcpSession' must be a JSON object".into())
            })?;
            reject_unknown_rule_keys(
                acp_obj,
                ALLOWED_ROUTE_ACP_FIELDS,
                "actions.routeToAcpSession",
            )?;
        }
    }

    let parsed: NotificationRule = serde_json::from_value(Value::Object(root))
        .map_err(|e| AppError::InvalidInput(format!("invalid rule payload: {e}")))?;
    parsed
        .normalized()
        .map_err(|e| AppError::InvalidInput(e.to_string()))
}
