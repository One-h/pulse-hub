use super::EventBus;
use crate::agent_monitor::{sanitize_label, AgentTaskState, ACP_SESSION_STATUS_TOPIC};
use crate::notifications::{AcpRouteDeliverer, ScheduleBaselineProvider};
use hub_contracts::acp::AcpSessionStatus;
use hub_contracts::events::{HubEvent, HubNotificationRoutedPayload};
use hub_contracts::notifications::{AcpRouteDispatchEvent, AcpRouteStatus};
use serde_json::json;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tokio::runtime::Handle;
use tokio::sync::broadcast;
use tracing::warn;

impl EventBus {
    /// Attach the generic ACP session delivery sink used by rule `routeToAcpSession` actions.
    pub fn set_acp_route_deliverer(&self, deliverer: Arc<dyn AcpRouteDeliverer>) {
        if let Ok(mut guard) = self.route_delivery.acp_route_deliverer.write() {
            *guard = Some(deliverer);
        }
        self.ensure_acp_route_worker_started();
    }

    /// Attach the read-only previous-baseline provider used by scheduled `routeToAcpSession` actions.
    pub fn set_schedule_baseline_provider(&self, provider: Arc<dyn ScheduleBaselineProvider>) {
        self.notifications.set_baseline_provider(provider);
    }

    pub(super) fn ensure_acp_route_worker_started(&self) {
        let has_deliverer = self
            .route_delivery
            .acp_route_deliverer
            .read()
            .ok()
            .is_some_and(|g| g.is_some());
        if !has_deliverer {
            return;
        }
        let handle = self
            .scheduler
            .runtime_handle
            .read()
            .ok()
            .and_then(|g| g.clone())
            .or_else(|| Handle::try_current().ok());
        let Some(rt_handle) = handle else {
            return;
        };
        if self
            .route_delivery
            .acp_route_worker_started
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return;
        }

        // Subscribe before spawning so dispatches triggered immediately after attach are preserved.
        let mut rx = self.notifications.subscribe_route_dispatches();
        let bus = self.clone();
        let worker_handle = rt_handle.clone();
        rt_handle.spawn(async move {
            loop {
                match rx.recv().await {
                    Ok(dispatch) => {
                        let bus_clone = bus.clone();
                        worker_handle.spawn(async move {
                            bus_clone.execute_acp_route_dispatch(dispatch).await;
                        });
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        });
    }

    async fn execute_acp_route_dispatch(&self, dispatch: AcpRouteDispatchEvent) {
        let deliverer = self
            .route_delivery
            .acp_route_deliverer
            .read()
            .ok()
            .and_then(|g| g.clone());
        let Some(deliverer) = deliverer else {
            self.notifications.record_acp_routing_outcome(
                &dispatch.history_id,
                AcpRouteStatus::Failed,
                Some("ACP session deliverer is unavailable"),
                None,
            );
            return;
        };

        match deliverer.deliver_routed_prompt(&dispatch).await {
            Ok(outcome) => {
                self.notifications.record_acp_routing_outcome(
                    &dispatch.history_id,
                    AcpRouteStatus::Delivered,
                    None,
                    outcome.target_session_label.as_deref(),
                );
                self.publish_hub(
                    HubEvent::NotificationRouted(HubNotificationRoutedPayload {
                        history_id: dispatch.history_id,
                        rule_id: dispatch.rule_id.clone(),
                        rule_name: dispatch.rule_name,
                        topic: dispatch.topic,
                        source_widget_id: dispatch.source_widget_id,
                        target_session_id: dispatch.target_session_id,
                        target_session_label: outcome.target_session_label,
                        is_test: dispatch.is_test,
                        routed_at: dispatch.routed_at,
                    }),
                    format!("rule:{}", dispatch.rule_id),
                );
            }
            Err(err) => {
                let msg = err.to_string();
                warn!(
                    rule_id = %dispatch.rule_id,
                    target_session_id = %dispatch.target_session_id,
                    error = %msg,
                    "failed to deliver routed rule event to ACP session"
                );
                self.notifications.record_acp_routing_outcome(
                    &dispatch.history_id,
                    AcpRouteStatus::Failed,
                    Some(&msg),
                    None,
                );
            }
        }
    }

    pub fn update_in_app_acp_session(
        &self,
        engine_hint: &str,
        session_id: &str,
        status: AgentTaskState,
        label: Option<&str>,
    ) {
        if let Ok(mut guard) = self.scheduler.agent_registry.write() {
            guard.update_in_app_acp(engine_hint, session_id, status, label, Self::now_ms());
        }
        self.scheduler.agent_notify.notify_waiters();
    }

    pub fn remove_in_app_acp_session(&self, engine_hint: &str, session_id: &str) {
        if let Ok(mut guard) = self.scheduler.agent_registry.write() {
            guard.remove_in_app_acp(engine_hint, session_id);
        }
        self.scheduler.agent_notify.notify_waiters();
    }

    pub fn clear_in_app_acp_sessions(&self) {
        if let Ok(mut guard) = self.scheduler.agent_registry.write() {
            guard.clear_in_app_acp();
        }
        self.scheduler.agent_notify.notify_waiters();
    }

    #[allow(clippy::too_many_arguments)]
    pub fn publish_acp_session_status(
        &self,
        session_id: &str,
        engine: &str,
        cwd: &str,
        cwd_name: &str,
        title: &str,
        fallback_title: &str,
        status: AcpSessionStatus,
        error_message: Option<&str>,
    ) {
        let task_state = match status {
            AcpSessionStatus::Idle => AgentTaskState::Idle,
            AcpSessionStatus::Running => AgentTaskState::Running,
            AcpSessionStatus::Waiting => AgentTaskState::Waiting,
            AcpSessionStatus::Done | AcpSessionStatus::Error => AgentTaskState::Done,
        };
        let label = sanitize_label(Some(title), fallback_title);
        self.update_in_app_acp_session(engine, session_id, task_state, Some(&label));

        let now_ms = Self::now_ms();
        let mut payload = json!({
            "sessionId": session_id,
            "engine": engine,
            "cwd": cwd,
            "cwdName": cwd_name,
            "title": label,
            "status": status.as_str(),
            "label": label,
            "updatedAt": now_ms,
        });
        if let Some(err) = error_message.filter(|s| !s.trim().is_empty()) {
            let safe_err = sanitize_label(Some(err), "ACP session error");
            payload["error"] = json!(safe_err);
        }
        self.publish(
            ACP_SESSION_STATUS_TOPIC,
            payload,
            format!("acp:{session_id}"),
        );
    }
}
