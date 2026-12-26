use core_bus::*;
use hub_contracts::events::HUB_NOTIFICATION_ROUTED_TOPIC;
use hub_store::StateStore;
use serde_json::json;
use std::sync::Arc;
use tokio::time::{timeout, Duration};

#[tokio::test]
async fn acp_routing_pause_decouples_from_mute_handles_missing_session_and_emits_routed_bus_event()
{
    use hub_contracts::notifications::{
        AcpRouteDispatchEvent, AcpRouteStatus, ConditionMatchMode, NotificationActions,
        NotificationRule, NotificationSettings, OsNotificationAction, RouteToAcpSessionAction,
    };
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::sync::Mutex as AsyncMutex;

    struct MockDeliverer {
        delivered_prompts: AsyncMutex<Vec<(String, String)>>,
        calls: AtomicUsize,
    }

    #[async_trait::async_trait]
    impl AcpRouteDeliverer for MockDeliverer {
        async fn deliver_routed_prompt(
            &self,
            dispatch: &AcpRouteDispatchEvent,
        ) -> Result<AcpRouteDeliveryOutcome, BusError> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            if dispatch.target_session_id == "missing-session" {
                return Err(BusError::InvalidCanvas(
                    "ACP session not found or archived".into(),
                ));
            }
            self.delivered_prompts.lock().await.push((
                dispatch.target_session_id.clone(),
                dispatch.rendered_prompt.clone(),
            ));
            Ok(AcpRouteDeliveryOutcome {
                target_session_label: Some("Triage Agent".into()),
            })
        }
    }

    let store = StateStore::open_in_memory().expect("mem store");
    let bus = EventBus::new(
        store,
        NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy"),
    );
    let deliverer = Arc::new(MockDeliverer {
        delivered_prompts: AsyncMutex::new(Vec::new()),
        calls: AtomicUsize::new(0),
    });
    bus.set_acp_route_deliverer(deliverer.clone());

    let mut bus_rx = bus.subscribe();
    let mut trigger_rx = bus.notifications().subscribe_triggers();
    let mut routing_rx = bus.notifications().subscribe_routing_updates();

    // Save rule with BOTH OS notification and ACP session routing
    bus.notifications()
        .save_rule(&NotificationRule {
            id: String::new(),
            name: "Dual Rule".into(),
            enabled: true,
            topic: "alerts.critical".into(),
            match_mode: ConditionMatchMode::All,
            conditions: Vec::new(),
            for_sec: 0,
            cooldown_sec: 0,
            dedup_key_template: Some("{{ticket}}".into()),
            dedup_ttl_sec: 60,
            actions: NotificationActions {
                os_notification: Some(OsNotificationAction {
                    enabled: true,
                    title: "Alert {{ticket}}".into(),
                    body: "Service {{service}}".into(),
                }),
                route_to_acp_session: Some(RouteToAcpSessionAction {
                    enabled: true,
                    target_session_id: "sess-live".into(),
                    prompt_template: "Handle {{ticket}} on {{service}}".into(),
                    ..Default::default()
                }),
                ..Default::default()
            },
            source_widget_id: Some("com.example.source".into()),
            created_at: 0,
            updated_at: 0,
        })
        .expect("save dual rule");

    // 1. Global auto-routing pause ON, alerts UNMUTED -> OS alert fires, ACP routing is silently suspended
    bus.notifications()
        .update_settings(&NotificationSettings {
            notifications_muted: false,
            quiet_hours: None,
            auto_routing_paused: true,
            ..NotificationSettings::default()
        })
        .expect("pause auto routing");

    bus.publish(
        "alerts.critical",
        json!({ "ticket": "T-1", "service": "auth" }),
        "push:http",
    );
    let notif = timeout(Duration::from_secs(2), trigger_rx.recv())
        .await
        .expect("os notification should not be blocked by auto_routing_paused")
        .expect("notif");
    assert_eq!(notif.title, "Alert T-1");
    tokio::time::sleep(Duration::from_millis(80)).await;
    assert_eq!(deliverer.calls.load(Ordering::SeqCst), 0);

    // 2. Global auto-routing pause OFF, notificationsMuted ON -> ACP routing fires (decoupled!), OS alert suppressed
    bus.notifications()
        .update_settings(&NotificationSettings {
            notifications_muted: true,
            quiet_hours: None,
            auto_routing_paused: false,
            ..NotificationSettings::default()
        })
        .expect("mute alerts only");

    bus.publish(
        "alerts.critical",
        json!({ "ticket": "T-2", "service": "billing" }),
        "push:http",
    );

    let routed_evt = timeout(Duration::from_secs(2), async {
        loop {
            if let Ok(evt) = bus_rx.recv().await {
                if evt.topic == HUB_NOTIFICATION_ROUTED_TOPIC {
                    return evt;
                }
            }
        }
    })
    .await
    .expect("hub.notification.routed timeout");

    assert_eq!(
        routed_evt
            .payload
            .get("targetSessionId")
            .and_then(|v| v.as_str()),
        Some("sess-live")
    );
    assert_eq!(
        routed_evt
            .payload
            .get("sourceWidgetId")
            .and_then(|v| v.as_str()),
        Some("com.example.source")
    );
    assert_eq!(
        routed_evt
            .payload
            .get("targetSessionLabel")
            .and_then(|v| v.as_str()),
        Some("Triage Agent")
    );

    let delivered = deliverer.delivered_prompts.lock().await;
    assert_eq!(delivered.len(), 1);
    assert_eq!(delivered[0].0, "sess-live");
    assert_eq!(delivered[0].1, "Handle T-2 on billing");
    drop(delivered);

    // Make sure OS alert did not fire while muted
    assert!(trigger_rx.try_recv().is_err());

    // 3. Missing/archived session rule records failure safely without blocking valid rules
    bus.notifications()
        .update_settings(&NotificationSettings {
            notifications_muted: false,
            quiet_hours: None,
            auto_routing_paused: false,
            ..NotificationSettings::default()
        })
        .expect("unmute all");

    bus.notifications()
        .save_rule(&NotificationRule {
            id: String::new(),
            name: "Missing Target".into(),
            enabled: true,
            topic: "alerts.missing".into(),
            match_mode: ConditionMatchMode::All,
            conditions: Vec::new(),
            for_sec: 0,
            cooldown_sec: 0,
            dedup_key_template: None,
            dedup_ttl_sec: 0,
            actions: NotificationActions {
                route_to_acp_session: Some(RouteToAcpSessionAction {
                    enabled: true,
                    target_session_id: "missing-session".into(),
                    prompt_template: "Should fail softly".into(),
                    ..Default::default()
                }),
                ..Default::default()
            },
            source_widget_id: None,
            created_at: 0,
            updated_at: 0,
        })
        .expect("save missing rule");

    bus.publish("alerts.missing", json!({}), "push:http");
    let failed_entry = timeout(Duration::from_secs(2), async {
        loop {
            if let Ok(entry) = routing_rx.recv().await {
                if entry.rule_name == "Missing Target" && entry.status == AcpRouteStatus::Failed {
                    return entry;
                }
            }
        }
    })
    .await
    .expect("failed entry timeout");
    assert!(failed_entry
        .error_message
        .as_deref()
        .unwrap_or_default()
        .contains("archived"));

    // Confirm another rule still fires normally afterwards (non-blocking)
    bus.publish(
        "alerts.critical",
        json!({ "ticket": "T-3", "service": "gateway" }),
        "push:http",
    );
    timeout(Duration::from_secs(2), async {
        loop {
            if let Ok(evt) = bus_rx.recv().await {
                if evt.topic == HUB_NOTIFICATION_ROUTED_TOPIC {
                    return evt;
                }
            }
        }
    })
    .await
    .expect("engine remains unblocked after failed route");
}

#[tokio::test]
async fn notification_settings_persist_os_notify_flags() {
    use hub_contracts::notifications::NotificationSettings;
    let store = StateStore::open_in_memory().expect("sqlite");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);

    // NotificationSettings default + persistence roundtrip
    let initial = bus
        .notifications()
        .get_settings()
        .expect("default settings");
    assert!(initial.os_notify_on_hitl_ask);
    assert!(initial.os_notify_on_acp_permission);
    assert!(initial.os_notify_on_acp_complete);
    assert!(initial.os_notify_only_when_unfocused);

    let updated = NotificationSettings {
        notifications_muted: false,
        quiet_hours: None,
        auto_routing_paused: false,
        os_notify_on_hitl_ask: false,
        os_notify_on_acp_permission: true,
        os_notify_on_acp_complete: false,
        os_notify_only_when_unfocused: false,
        ..NotificationSettings::default()
    };
    let saved = bus
        .notifications()
        .update_settings(&updated)
        .expect("save settings");
    assert_eq!(saved, updated);

    let reloaded = store.load_notification_settings().expect("reload settings");
    assert_eq!(reloaded, updated);
}
