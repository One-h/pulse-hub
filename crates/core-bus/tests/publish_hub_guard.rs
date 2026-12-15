use core_bus::{
    bind_local_listener, build_bus_router, BusServerState, EventBus, MemorySecretResolver,
    NetworkProxy,
};
use hub_contracts::events::{HubEvent, HubWidgetDeletedPayload, HubWidgetUpdatedPayload};
use hub_store::StateStore;
use serde_json::json;
use std::sync::Arc;

#[tokio::test]
async fn publish_hub_emits_typed_wire_events_and_custom_topics_still_use_publish() {
    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store, proxy);
    let mut rx = bus.subscribe();

    let hub_evt = bus.publish_hub(
        HubEvent::WidgetUpdated(HubWidgetUpdatedPayload {
            widget_id: Some("com.pulsehub.radar".into()),
            allow_ai_read: Some(true),
            ..Default::default()
        }),
        "ui:test",
    );
    assert_eq!(hub_evt.topic, "hub.widget.updated");
    assert_eq!(
        hub_evt.payload,
        json!({ "widgetId": "com.pulsehub.radar", "allowAiRead": true })
    );

    let custom_evt = bus.publish("system.pulse", json!({ "value": 77 }), "push:test");
    assert_eq!(custom_evt.topic, "system.pulse");
    assert_eq!(custom_evt.payload, json!({ "value": 77 }));

    let received_1 = rx.try_recv().expect("recv hub");
    let received_2 = rx.try_recv().expect("recv custom");
    assert_eq!(received_1.topic, "hub.widget.updated");
    assert_eq!(received_2.topic, "system.pulse");

    let del_evt = bus.publish_hub(
        HubEvent::WidgetDeleted(HubWidgetDeletedPayload {
            widget_id: Some("w-del".into()),
            ..Default::default()
        }),
        "ui:delete",
    );
    assert_eq!(del_evt.topic, "hub.widget.deleted");
}

#[cfg(debug_assertions)]
#[test]
#[should_panic(expected = "must be published via EventBus::publish_hub")]
fn publish_rejects_hub_prefix_in_debug_builds() {
    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store, proxy);
    let _ = bus.publish("hub.widget.updated", json!({}), "bad:caller");
}

#[tokio::test]
async fn http_push_rejects_reserved_hub_topics_while_allowing_custom_topics() {
    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store, proxy);
    let (listener, addr) = bind_local_listener(0).await.expect("bind");
    let router = build_bus_router(BusServerState {
        bus,
        bearer_token: "test-token".into(),
    });
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });

    let client = reqwest::Client::new();
    let bad_resp = client
        .post(format!("http://{addr}/api/v1/push/hub.widget.updated"))
        .bearer_auth("test-token")
        .json(&json!({ "widgetId": "x" }))
        .send()
        .await
        .expect("send bad");
    assert_eq!(bad_resp.status(), reqwest::StatusCode::FORBIDDEN);

    let ok_resp = client
        .post(format!("http://{addr}/api/v1/push/alerts.webhook"))
        .bearer_auth("test-token")
        .json(&json!({ "title": "ok" }))
        .send()
        .await
        .expect("send ok");
    assert_eq!(ok_resp.status(), reqwest::StatusCode::OK);

    server.abort();
}
