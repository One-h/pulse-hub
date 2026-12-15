use core_bus::{EventBus, MemorySecretResolver, NetworkProxy, TEST_PUSH_SOURCE};
use hub_app::SettingsService;
use hub_store::StateStore;
use std::sync::Arc;

#[test]
fn settings_service_send_test_push_emits_four_demo_events_with_ui_source() {
    let store = StateStore::open_in_memory().expect("in-memory store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    let mut rx = bus.subscribe();
    let svc = SettingsService::new(store, bus.clone());

    let result = svc.send_test_push();
    assert_eq!(result.sent_count, 4);
    assert_eq!(result.events.len(), 4);
    assert_eq!(
        result
            .events
            .iter()
            .map(|e| e.topic.as_str())
            .collect::<Vec<_>>(),
        vec![
            "system.pulse",
            "system.metrics",
            "focus.timer",
            "alerts.webhook"
        ]
    );
    for evt in &result.events {
        assert_eq!(evt.source, TEST_PUSH_SOURCE);
        let received = rx.try_recv().expect("bus broadcast event");
        assert_eq!(received.topic, evt.topic);
        assert_eq!(received.source, "ui:test_push");
    }
}
