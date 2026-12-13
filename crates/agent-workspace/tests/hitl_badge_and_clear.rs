use agent_workspace::{build_hitl_router, HitlCoordinator, HitlRouterState};
use core_bus::*;
use hub_contracts::hitl::{
    HitlAskRequest, HitlAskStatus, HitlAskSubmission, HitlPresentCard, HitlPresentRequest,
    HitlPresentStatus, HitlUrgency,
};
use hub_store::StateStore;
use serde_json::json;
use std::collections::HashMap;
use std::sync::Arc;
use tokio::time::{timeout, Duration};

#[tokio::test]
async fn hitl_has_attention_ignores_finished_present_cards_and_recovers_orphans_on_restart() {
    let store = StateStore::open_in_memory().expect("mem store");

    // Seed SQLite with stale pre-restart cards:
    // 1. A running + dismissible=false + urgency=attention orphan card
    // 2. A completed success + dismissible=false legacy card with urgency=attention
    let stale_running = HitlPresentCard {
        card_id: "orphan-running-1".into(),
        title: "Interrupted deploy".into(),
        source_agent: "codex".into(),
        status: HitlPresentStatus::Running,
        urgency: HitlUrgency::Attention,
        dismissible: false,
        body: json!({ "blocks": [] }),
        created_at: 1000,
        updated_at: 1000,
    };
    let legacy_done = HitlPresentCard {
        card_id: "legacy-done-1".into(),
        title: "Old finished build".into(),
        source_agent: "claude-code".into(),
        status: HitlPresentStatus::Success,
        urgency: HitlUrgency::Attention,
        dismissible: false,
        body: json!({ "blocks": [] }),
        created_at: 2000,
        updated_at: 2000,
    };
    store
        .upsert_hitl_present_card(&stale_running)
        .expect("seed stale running");
    store
        .upsert_hitl_present_card(&legacy_done)
        .expect("seed legacy done");

    // Simulate app restart by instantiating HitlCoordinator against the same SQLite store.
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    let hitl = Arc::new(HitlCoordinator::new(store.clone(), bus.event_sender()));
    let snap = hitl.snapshot();

    assert_eq!(snap.pending_ask_count, 0);
    assert_eq!(snap.ephemeral_cards.len(), 2);
    assert!(
        !snap.has_attention,
        "recovered non-running cards must not keep has_attention pulsing"
    );

    let recovered_orphan = snap
        .ephemeral_cards
        .iter()
        .find(|c| c.card_id == "orphan-running-1")
        .expect("orphan card present");
    assert_eq!(recovered_orphan.status, HitlPresentStatus::Warning);
    assert!(recovered_orphan.dismissible);

    let recovered_done = snap
        .ephemeral_cards
        .iter()
        .find(|c| c.card_id == "legacy-done-1")
        .expect("legacy done card present");
    assert_eq!(recovered_done.status, HitlPresentStatus::Success);
    assert!(recovered_done.dismissible);

    // Persisted SQLite rows should also reflect the unlocked/downgraded state.
    let persisted = store
        .list_active_hitl_present_cards()
        .expect("list persisted");
    assert!(persisted.iter().all(|c| c.dismissible));
    assert!(persisted
        .iter()
        .all(|c| c.status != HitlPresentStatus::Running));

    // Both recovered cards can be dismissed individually without HitlConflict.
    assert!(hitl
        .dismiss_present("orphan-running-1")
        .expect("dismiss orphan"));
    assert!(hitl
        .dismiss_present("legacy-done-1")
        .expect("dismiss legacy done"));
    assert!(hitl.snapshot().ephemeral_cards.is_empty());

    // Live attention semantics: running + attention triggers has_attention; transitioning to success clears it.
    let running = hitl
        .present(HitlPresentRequest {
            card_id: "live-job-1".into(),
            title: "Running migration".into(),
            source_agent: "agy".into(),
            status: HitlPresentStatus::Running,
            urgency: HitlUrgency::Attention,
            dismissible: false,
            body: json!({ "blocks": [] }),
        })
        .expect("present running");
    assert!(!running.dismissible);
    assert!(hitl.snapshot().has_attention);

    // Non-running present card created with dismissible=false automatically unlocks dismissible=true.
    let finished = hitl
        .present(HitlPresentRequest {
            card_id: "live-job-1".into(),
            title: "Migration finished".into(),
            source_agent: "agy".into(),
            status: HitlPresentStatus::Success,
            urgency: HitlUrgency::Attention,
            dismissible: false,
            body: json!({ "blocks": [] }),
        })
        .expect("present finished");
    assert!(finished.dismissible);
    assert!(
        !hitl.snapshot().has_attention,
        "completed attention card must not keep has_attention true"
    );
}

#[tokio::test]
async fn hitl_batch_clear_completed_and_clear_all_sync_sqlite_broadcast_and_http_routes() {
    let store = StateStore::open_in_memory().expect("mem store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    let hitl = Arc::new(HitlCoordinator::new(store.clone(), bus.event_sender()));
    let mut bus_rx = bus.subscribe();

    let (listener, addr) = bind_local_listener(0).await.expect("bind");
    let hitl_ws = hitl.clone();
    let app = build_bus_router_with_ws_sync(
        BusServerState {
            bus: bus.clone(),
            bearer_token: "clear-tok".into(),
        },
        Some(Arc::new(move || hitl_ws.initial_ws_sync_events())),
    )
    .merge(build_hitl_router(HitlRouterState {
        hitl: hitl.clone(),
        bearer_token: "clear-tok".into(),
    }));
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    // Spawn 1 active blocking ui_ask so we can confirm batch clear never silently rejects it.
    let hitl_for_ask = hitl.clone();
    let ask_task = tokio::spawn(async move {
        let req: HitlAskRequest = serde_json::from_value(json!({
            "title": "Approve release cut",
            "sourceAgent": "claude-code",
            "urgency": "attention",
            "timeoutSec": 15
        }))
        .expect("ask req");
        hitl_for_ask.ask(req).await.expect("ask resolved")
    });

    for _ in 0..40 {
        if hitl.snapshot().pending_ask_count == 1 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let ask_id = hitl.snapshot().pending_asks[0].request_id.clone();

    // Seed 1 running (dismissible=false) + 3 completed (success/warning/error) present cards.
    for (id, status, dismissible) in [
        ("job-running", HitlPresentStatus::Running, false),
        ("job-ok", HitlPresentStatus::Success, true),
        ("job-warn", HitlPresentStatus::Warning, false),
        ("job-err", HitlPresentStatus::Error, true),
    ] {
        hitl.present(HitlPresentRequest {
            card_id: id.into(),
            title: format!("Card {id}"),
            source_agent: "codex".into(),
            status,
            urgency: HitlUrgency::Normal,
            dismissible,
            body: json!({ "blocks": [] }),
        })
        .expect("present card");
    }
    assert_eq!(hitl.snapshot().ephemeral_cards.len(), 4);

    // Drain earlier bus events before asserting batch-clear broadcasts.
    while bus_rx.try_recv().is_ok() {}

    // 1. Unauthorized HTTP request is rejected.
    let client = reqwest::Client::new();
    let unauth = client
        .post(format!("http://{addr}/api/v1/hitl/present/clear-completed"))
        .send()
        .await
        .expect("unauth clear-completed");
    assert_eq!(unauth.status(), reqwest::StatusCode::UNAUTHORIZED);

    // 2. HTTP clear-completed removes the 3 finished cards and keeps running + pending ask.
    let clear_done_resp = client
        .post(format!("http://{addr}/api/v1/hitl/present/clear-completed"))
        .bearer_auth("clear-tok")
        .send()
        .await
        .expect("post clear-completed");
    assert_eq!(clear_done_resp.status(), reqwest::StatusCode::OK);
    let clear_done_json: serde_json::Value = clear_done_resp.json().await.expect("json");
    assert_eq!(clear_done_json["ok"], true);
    assert_eq!(clear_done_json["clearedCount"], 3);
    assert_eq!(clear_done_json["snapshot"]["pendingAskCount"], 1);
    assert_eq!(
        clear_done_json["snapshot"]["ephemeralCards"]
            .as_array()
            .expect("arr")
            .len(),
        1
    );
    assert_eq!(
        clear_done_json["snapshot"]["ephemeralCards"][0]["cardId"],
        "job-running"
    );

    let evt_completed = timeout(Duration::from_secs(2), async {
        loop {
            if let Ok(evt) = bus_rx.recv().await {
                if evt.topic == "hub.hitl.updated" && evt.source == "hitl:clear_completed" {
                    return evt;
                }
            }
        }
    })
    .await
    .expect("broadcast clear_completed");
    assert_eq!(evt_completed.payload["pendingAskCount"], 1);

    // SQLite now has only job-running active.
    let db_after_completed = store
        .list_active_hitl_present_cards()
        .expect("list active after clear_completed");
    assert_eq!(db_after_completed.len(), 1);
    assert_eq!(db_after_completed[0].card_id, "job-running");

    // 3. HTTP clear-all removes even the running dismissible=false card while keeping pending ask intact.
    let clear_all_resp = client
        .post(format!("http://{addr}/api/v1/hitl/present/clear-all"))
        .bearer_auth("clear-tok")
        .send()
        .await
        .expect("post clear-all");
    assert_eq!(clear_all_resp.status(), reqwest::StatusCode::OK);
    let clear_all_json: serde_json::Value = clear_all_resp.json().await.expect("json");
    assert_eq!(clear_all_json["ok"], true);
    assert_eq!(clear_all_json["clearedCount"], 1);
    assert_eq!(clear_all_json["snapshot"]["pendingAskCount"], 1);
    assert!(clear_all_json["snapshot"]["ephemeralCards"]
        .as_array()
        .expect("arr")
        .is_empty());

    let evt_all = timeout(Duration::from_secs(2), async {
        loop {
            if let Ok(evt) = bus_rx.recv().await {
                if evt.topic == "hub.hitl.updated" && evt.source == "hitl:clear_all" {
                    return evt;
                }
            }
        }
    })
    .await
    .expect("broadcast clear_all");
    assert_eq!(
        evt_all.payload["ephemeralCards"]
            .as_array()
            .expect("arr")
            .len(),
        0
    );

    assert!(store
        .list_active_hitl_present_cards()
        .expect("list active after clear_all")
        .is_empty());

    // Confirm the preserved pending ui_ask is still live and answerable.
    hitl.submit_ask_response(HitlAskSubmission {
        request_id: ask_id,
        status: HitlAskStatus::Answered,
        choice: Some("confirm".into()),
        values: HashMap::new(),
        comment: None,
    })
    .expect("answer preserved ask");
    let ask_res = timeout(Duration::from_secs(2), ask_task)
        .await
        .expect("ask join")
        .expect("ask ok");
    assert_eq!(ask_res.status, HitlAskStatus::Answered);
    assert_eq!(hitl.snapshot().total_count, 0);
}
