use core_bus::*;
use serde_json::json;
use std::collections::HashMap;
use std::sync::Arc;
use tokio::time::{timeout, Duration};

#[tokio::test]
async fn acp_routing_pause_decouples_from_mute_handles_missing_session_and_emits_routed_bus_event()
{
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::sync::Mutex as AsyncMutex;
    use widget_pkg::{
        AcpRouteDispatchEvent, AcpRouteStatus, ConditionMatchMode, NotificationActions,
        NotificationRule, NotificationSettings, OsNotificationAction, RouteToAcpSessionAction,
    };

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
async fn hitl_coordinator_resolves_concurrent_asks_timeout_dismiss_cancel_and_http_ws() {
    use futures_util::StreamExt;
    use tokio_tungstenite::{connect_async, tungstenite::Message as WsMsg};
    use widget_pkg::{
        HitlAskRequest, HitlAskStatus, HitlAskSubmission, HitlPresentRequest, HitlPresentStatus,
        HitlUrgency,
    };

    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);

    // Start local HTTP/WS server
    let (listener, addr) = bind_local_listener(0).await.expect("bind");
    let app = build_bus_router(BusServerState {
        bus: bus.clone(),
        bearer_token: "hitl-tok".into(),
    });
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let (mut ws_stream, _) = connect_async(format!("ws://{addr}/api/v1/ws?token=hitl-tok"))
        .await
        .expect("connect ws");

    // 1. Concurrent ui_ask calls from two agents
    let hitl1 = bus.hitl().clone();
    let ask1 = tokio::spawn(async move {
        let req: HitlAskRequest = serde_json::from_value(json!({
            "title": "Confirm replica failover",
            "sourceAgent": "claude-code",
            "urgency": "attention",
            "timeoutSec": 10,
            "body": { "blocks": [{ "type": "markdown", "content": "Promote **db-replica-02**" }] },
            "response": {
                "kind": "choice",
                "options": [
                    { "id": "approve", "label": "Approve", "tone": "primary" },
                    { "id": "reject", "label": "Cancel", "tone": "danger" }
                ],
                "allowComment": true
            }
        }))
        .expect("req1");
        hitl1.ask(req).await.expect("ask1")
    });

    let hitl2 = bus.hitl().clone();
    let ask2 = tokio::spawn(async move {
        let req: HitlAskRequest = serde_json::from_value(json!({
            "title": "Configure canary rollout",
            "sourceAgent": "codex",
            "urgency": "normal",
            "timeoutSec": 10,
            "response": {
                "kind": "form",
                "fields": [
                    { "id": "percent", "label": "Traffic %", "type": "number", "required": true, "min": 1, "max": 100 }
                ]
            }
        }))
        .expect("req2");
        hitl2.ask(req).await.expect("ask2")
    });

    // Wait until both asks appear in snapshot
    for _ in 0..40 {
        if bus.hitl().snapshot().pending_ask_count == 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let snap = bus.hitl().snapshot();
    assert_eq!(snap.pending_ask_count, 2);
    assert!(snap.has_attention);
    // Attention request sorts first
    assert_eq!(snap.pending_asks[0].source_agent, "claude-code");
    let id1 = snap.pending_asks[0].request_id.clone();
    let id2 = snap.pending_asks[1].request_id.clone();
    assert_ne!(id1, id2);

    // Verify WS received hub.hitl.updated
    let ws_msg = timeout(Duration::from_secs(2), ws_stream.next())
        .await
        .expect("ws timeout")
        .expect("ws item")
        .expect("ws ok");
    let WsMsg::Text(ws_txt) = ws_msg else {
        panic!("expected text ws event");
    };
    let ws_val: serde_json::Value = serde_json::from_str(&ws_txt).expect("parse ws");
    assert_eq!(ws_val["topic"], "hub.hitl.updated");

    // Answer #2 first via HTTP endpoint (requires bearer token)
    let client = reqwest::Client::new();
    let unauth = client
        .get(format!("http://{addr}/api/v1/hitl/cards"))
        .send()
        .await
        .expect("unauth get");
    assert_eq!(unauth.status(), reqwest::StatusCode::UNAUTHORIZED);

    let resp2 = client
        .post(format!("http://{addr}/api/v1/hitl/ask/{id2}/respond"))
        .bearer_auth("hitl-tok")
        .json(&json!({
            "status": "answered",
            "values": { "percent": 25 }
        }))
        .send()
        .await
        .expect("post respond 2");
    assert_eq!(resp2.status(), reqwest::StatusCode::OK);

    let res2 = timeout(Duration::from_secs(2), ask2)
        .await
        .expect("ask2 join")
        .expect("ask2 ok");
    assert_eq!(res2.status, HitlAskStatus::Answered);
    assert_eq!(res2.values["percent"], json!(25.0));

    // Ask #1 must STILL be pending
    assert_eq!(bus.hitl().snapshot().pending_ask_count, 1);

    // Answer #1 with choice + comment
    let res1_sub = bus
        .hitl()
        .submit_ask_response(HitlAskSubmission {
            request_id: id1.clone(),
            status: HitlAskStatus::Answered,
            choice: Some("approve".into()),
            values: HashMap::new(),
            comment: Some("Proceed during low traffic".into()),
        })
        .expect("submit 1");
    assert_eq!(res1_sub.choice.as_deref(), Some("approve"));

    let res1 = timeout(Duration::from_secs(2), ask1)
        .await
        .expect("ask1 join")
        .expect("ask1 ok");
    assert_eq!(res1.status, HitlAskStatus::Answered);
    assert_eq!(res1.choice.as_deref(), Some("approve"));
    assert_eq!(res1.comment.as_deref(), Some("Proceed during low traffic"));

    let (db_status, db_res) = store
        .get_hitl_ask_log(&id1)
        .expect("db log")
        .expect("row exists");
    assert_eq!(db_status, "answered");
    assert_eq!(db_res.expect("res").choice.as_deref(), Some("approve"));

    // 2. Timeout cleanly resolves without hanging
    let timeout_req: HitlAskRequest = serde_json::from_value(json!({
        "title": "Fast timeout ask",
        "timeoutSec": 0.08
    }))
    .expect("timeout req");
    let timeout_res = bus.hitl().ask(timeout_req).await.expect("timeout ask");
    assert_eq!(timeout_res.status, HitlAskStatus::Timeout);
    assert_eq!(bus.hitl().snapshot().pending_ask_count, 0);
    let (t_status, _) = store
        .get_hitl_ask_log(&timeout_res.request_id)
        .expect("db timeout")
        .expect("exists");
    assert_eq!(t_status, "timeout");

    // 3. Dropping ask task (client disconnect) removes stale card automatically
    let hitl_drop = bus.hitl().clone();
    let drop_handle = tokio::spawn(async move {
        let req: HitlAskRequest = serde_json::from_value(json!({
            "title": "Will disconnect",
            "timeoutSec": 30
        }))
        .expect("drop req");
        let _ = hitl_drop.ask(req).await;
    });
    for _ in 0..30 {
        if bus.hitl().snapshot().pending_ask_count == 1 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let dropped_id = bus.hitl().snapshot().pending_asks[0].request_id.clone();
    drop_handle.abort();
    let _ = drop_handle.await;
    assert_eq!(bus.hitl().snapshot().pending_ask_count, 0);
    let (c_status, _) = store
        .get_hitl_ask_log(&dropped_id)
        .expect("db cancelled")
        .expect("exists");
    assert_eq!(c_status, "cancelled");

    // 4. ui_present idempotent create/update + dismissal
    let card_v1 = bus
        .hitl()
        .present(HitlPresentRequest {
            card_id: "build-42".into(),
            title: "Building release".into(),
            source_agent: "opencode".into(),
            status: HitlPresentStatus::Running,
            urgency: HitlUrgency::Normal,
            dismissible: false,
            body: json!({ "blocks": [{ "type": "progress", "label": "Compile", "value": 40 }] }),
        })
        .expect("present v1");
    let card_v2 = bus
        .hitl()
        .present(HitlPresentRequest {
            card_id: "build-42".into(),
            title: "Build succeeded".into(),
            source_agent: "opencode".into(),
            status: HitlPresentStatus::Success,
            urgency: HitlUrgency::Normal,
            dismissible: true,
            body: json!({ "blocks": [{ "type": "progress", "label": "Compile", "value": 100 }] }),
        })
        .expect("present v2");
    assert_eq!(card_v2.created_at, card_v1.created_at);
    assert_eq!(bus.hitl().snapshot().ephemeral_cards.len(), 1);
    assert_eq!(
        bus.hitl().snapshot().ephemeral_cards[0].status,
        HitlPresentStatus::Success
    );

    let dismiss_resp = client
        .post(format!(
            "http://{addr}/api/v1/hitl/present/build-42/dismiss"
        ))
        .bearer_auth("hitl-tok")
        .send()
        .await
        .expect("dismiss present");
    assert_eq!(dismiss_resp.status(), reqwest::StatusCode::OK);
    assert!(bus.hitl().snapshot().ephemeral_cards.is_empty());
}

#[tokio::test]
async fn hitl_coordinator_broadcasts_typed_events_and_settings_persist_os_notify_flags() {
    use widget_pkg::{
        HitlAskRequest, HitlPresentRequest, HitlPresentStatus, HitlUrgency, NotificationSettings,
    };
    let store = StateStore::open_in_memory().expect("sqlite");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);

    // 1. Typed HitlEvent broadcast for AskCreated and PresentUpserted
    let mut hitl_rx = bus.hitl().subscribe_events();
    let hitl = bus.hitl().clone();
    let ask_task = tokio::spawn(async move {
        let req: HitlAskRequest = serde_json::from_value(json!({
            "title": "Approve release",
            "sourceAgent": "claude-code",
            "urgency": "attention",
            "timeoutSec": 0.1
        }))
        .expect("ask req");
        hitl.ask(req).await
    });

    let ask_evt = timeout(Duration::from_secs(2), hitl_rx.recv())
        .await
        .expect("ask event timeout")
        .expect("ask event recv");
    match ask_evt {
        core_bus::HitlEvent::AskCreated(card) => {
            assert_eq!(card.title, "Approve release");
            assert_eq!(card.source_agent, "claude-code");
            assert_eq!(card.urgency, HitlUrgency::Attention);
        }
        other => panic!("expected AskCreated, got {other:?}"),
    }
    let _ = ask_task.await;

    let _ = bus
        .hitl()
        .present(HitlPresentRequest {
            card_id: "card-os-1".into(),
            title: "Deploy failed".into(),
            source_agent: "codex".into(),
            status: HitlPresentStatus::Error,
            urgency: HitlUrgency::Normal,
            dismissible: true,
            body: json!({ "subtitle": "Exit code 1", "blocks": [] }),
        })
        .expect("present card");

    let present_evt = timeout(Duration::from_secs(2), hitl_rx.recv())
        .await
        .expect("present event timeout")
        .expect("present event recv");
    match present_evt {
        core_bus::HitlEvent::PresentUpserted(card) => {
            assert_eq!(card.card_id, "card-os-1");
            assert_eq!(card.status, HitlPresentStatus::Error);
        }
        other => panic!("expected PresentUpserted, got {other:?}"),
    }

    // 2. NotificationSettings default + persistence roundtrip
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
    };
    let saved = bus
        .notifications()
        .update_settings(&updated)
        .expect("save settings");
    assert_eq!(saved, updated);

    let reloaded = store.load_notification_settings().expect("reload settings");
    assert_eq!(reloaded, updated);
}
