use agent_workspace::{build_hitl_router, HitlCoordinator, HitlEvent, HitlRouterState};
use core_bus::*;
use hub_store::StateStore;
use serde_json::json;
use std::collections::HashMap;
use std::sync::Arc;
use tokio::time::{timeout, Duration};

#[tokio::test]
async fn hitl_coordinator_resolves_concurrent_asks_timeout_dismiss_cancel_and_http_ws() {
    use futures_util::StreamExt;
    use hub_contracts::hitl::{
        HitlAskRequest, HitlAskStatus, HitlAskSubmission, HitlPresentRequest, HitlPresentStatus,
        HitlUrgency,
    };
    use tokio_tungstenite::{connect_async, tungstenite::Message as WsMsg};

    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    let hitl = Arc::new(HitlCoordinator::new(store.clone(), bus.event_sender()));

    // Start local HTTP/WS server
    let (listener, addr) = bind_local_listener(0).await.expect("bind");
    let hitl_ws = hitl.clone();
    let app = build_bus_router_with_ws_sync(
        BusServerState {
            bus: bus.clone(),
            bearer_token: "hitl-tok".into(),
        },
        Some(Arc::new(move || hitl_ws.initial_ws_sync_events())),
    )
    .merge(build_hitl_router(HitlRouterState {
        hitl: hitl.clone(),
        bearer_token: "hitl-tok".into(),
    }));
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let (mut ws_stream, _) = connect_async(format!("ws://{addr}/api/v1/ws?token=hitl-tok"))
        .await
        .expect("connect ws");

    // 1. Concurrent ui_ask calls from two agents
    let hitl1 = hitl.clone();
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

    let hitl2 = hitl.clone();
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
        if hitl.snapshot().pending_ask_count == 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let snap = hitl.snapshot();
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
    assert_eq!(hitl.snapshot().pending_ask_count, 1);

    // Answer #1 with choice + comment
    let res1_sub = hitl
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
    let timeout_res = hitl.ask(timeout_req).await.expect("timeout ask");
    assert_eq!(timeout_res.status, HitlAskStatus::Timeout);
    assert_eq!(hitl.snapshot().pending_ask_count, 0);
    let (t_status, _) = store
        .get_hitl_ask_log(&timeout_res.request_id)
        .expect("db timeout")
        .expect("exists");
    assert_eq!(t_status, "timeout");

    // 3. Dropping ask task (client disconnect) removes stale card automatically
    let hitl_drop = hitl.clone();
    let drop_handle = tokio::spawn(async move {
        let req: HitlAskRequest = serde_json::from_value(json!({
            "title": "Will disconnect",
            "timeoutSec": 30
        }))
        .expect("drop req");
        let _ = hitl_drop.ask(req).await;
    });
    for _ in 0..30 {
        if hitl.snapshot().pending_ask_count == 1 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let dropped_id = hitl.snapshot().pending_asks[0].request_id.clone();
    drop_handle.abort();
    let _ = drop_handle.await;
    assert_eq!(hitl.snapshot().pending_ask_count, 0);
    let (c_status, _) = store
        .get_hitl_ask_log(&dropped_id)
        .expect("db cancelled")
        .expect("exists");
    assert_eq!(c_status, "cancelled");

    // 4. ui_present idempotent create/update + dismissal
    let card_v1 = hitl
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
    let card_v2 = hitl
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
    assert_eq!(hitl.snapshot().ephemeral_cards.len(), 1);
    assert_eq!(
        hitl.snapshot().ephemeral_cards[0].status,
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
    assert!(hitl.snapshot().ephemeral_cards.is_empty());
}

#[tokio::test]
async fn hitl_coordinator_broadcasts_typed_events() {
    use hub_contracts::hitl::{HitlAskRequest, HitlPresentRequest, HitlPresentStatus, HitlUrgency};
    let store = StateStore::open_in_memory().expect("sqlite");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    let hitl_coord = Arc::new(HitlCoordinator::new(store, bus.event_sender()));

    // 1. Typed HitlEvent broadcast for AskCreated and PresentUpserted
    let mut hitl_rx = hitl_coord.subscribe_events();
    let hitl = hitl_coord.clone();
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
        HitlEvent::AskCreated(card) => {
            assert_eq!(card.title, "Approve release");
            assert_eq!(card.source_agent, "claude-code");
            assert_eq!(card.urgency, HitlUrgency::Attention);
        }
        other => panic!("expected AskCreated, got {other:?}"),
    }
    let _ = ask_task.await;

    let _ = hitl_coord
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
        HitlEvent::PresentUpserted(card) => {
            assert_eq!(card.card_id, "card-os-1");
            assert_eq!(card.status, HitlPresentStatus::Error);
        }
        other => panic!("expected PresentUpserted, got {other:?}"),
    }
}
