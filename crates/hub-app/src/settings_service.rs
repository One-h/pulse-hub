use crate::error::AppError;
use crate::origin::Origin;
use core_bus::{EventBus, HUB_NOTIFICATION_RULES_UPDATED_TOPIC};
use hub_contracts::bus::BusEvent;
use hub_contracts::canvas::DEFAULT_CANVAS_ID;
use hub_contracts::desktop::{DesktopSettings, EdgeDirection, ResolvedLocale};
use hub_contracts::notifications::{
    AcpRoutingHistoryEntry, NotificationHistoryEntry, NotificationRule, NotificationSettings,
    NotificationTriggerEvent, TopicSummary, MAX_ACP_ROUTING_HISTORY, MAX_NOTIFICATION_HISTORY,
};
use hub_store::StateStore;
use serde_json::json;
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

    pub fn latest_matching_topic_sample(&self, topic_pattern: &str) -> Option<BusEvent> {
        self.bus.latest_matching_topic_sample(topic_pattern)
    }

    pub fn list_notification_rules(&self) -> Result<Vec<NotificationRule>, AppError> {
        Ok(self.bus.notifications().list_rules()?)
    }

    pub fn get_notification_rule(&self, id: &str) -> Result<Option<NotificationRule>, AppError> {
        Ok(self.bus.notifications().get_rule(id)?)
    }

    pub fn save_notification_rule(
        &self,
        rule: &NotificationRule,
    ) -> Result<NotificationRule, AppError> {
        Ok(self.bus.notifications().save_rule(rule)?)
    }

    pub fn upsert_notification_rule_with_event(
        &self,
        rule: &NotificationRule,
        origin: Origin,
    ) -> Result<NotificationRuleUpsertOutcome, AppError> {
        let engine = self.bus.notifications();
        let existed_before = !rule.id.is_empty() && engine.get_rule(&rule.id)?.is_some();
        let saved = engine.save_rule(rule)?;
        let settings = engine.get_settings()?;

        self.bus.publish(
            HUB_NOTIFICATION_RULES_UPDATED_TOPIC,
            json!({
                "action": "upsert",
                "created": !existed_before,
                "ruleId": saved.id,
                "topic": saved.topic,
                "enabled": saved.enabled,
                "updatedAt": saved.updated_at,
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
        Ok(self.bus.notifications().set_rule_enabled(id, enabled)?)
    }

    pub fn delete_notification_rule(&self, id: &str) -> Result<bool, AppError> {
        Ok(self.bus.notifications().delete_rule(id)?)
    }

    pub fn delete_notification_rule_with_event(
        &self,
        id: &str,
        origin: Origin,
    ) -> Result<bool, AppError> {
        let deleted = self.bus.notifications().delete_rule(id)?;
        if deleted {
            self.bus.publish(
                HUB_NOTIFICATION_RULES_UPDATED_TOPIC,
                json!({
                    "action": "delete",
                    "ruleId": id,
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
}
