use core_bus::{
    build_test_push_payloads, EventBus, MemorySecretResolver, NetworkProxy, TestPushSampleValues,
    TEST_PUSH_SOURCE,
};
use hub_contracts::notifications::{
    ConditionMatchMode, ConditionOperator, NotificationActions, NotificationCondition,
    NotificationRule,
};
use hub_store::StateStore;
use serde_json::json;
use std::sync::Arc;

#[test]
fn build_test_push_payloads_covers_all_four_topics_and_thresholds() {
    let normal = build_test_push_payloads(TestPushSampleValues {
        value: 42,
        latency_ms: 11,
        remaining_sec: 900,
    });
    assert_eq!(normal.len(), 4);
    assert_eq!(
        normal[0],
        ("system.pulse", json!({ "value": 42, "status": "ok" }))
    );
    assert_eq!(
        normal[1],
        (
            "system.metrics",
            json!({ "service": "Pulse Core", "status": "healthy", "latencyMs": 11 })
        )
    );
    assert_eq!(
        normal[2],
        (
            "focus.timer",
            json!({
                "mode": "focus",
                "label": "Deep Work",
                "remainingSec": 900,
                "totalSec": 1500,
                "cycle": 3
            })
        )
    );
    assert_eq!(
        normal[3],
        (
            "alerts.webhook",
            json!({
                "title": "Release Build #42",
                "detail": "macOS + Win green",
                "severity": "ok"
            })
        )
    );

    let break_boundary = build_test_push_payloads(TestPushSampleValues {
        value: 75,
        latency_ms: 18,
        remaining_sec: 600,
    });
    assert_eq!(break_boundary[0].1["status"], "ok");
    assert_eq!(break_boundary[2].1["mode"], "break");
    assert_eq!(break_boundary[2].1["label"], "Short Break");
    assert_eq!(break_boundary[3].1["severity"], "ok");

    let spike = build_test_push_payloads(TestPushSampleValues {
        value: 88,
        latency_ms: 25,
        remaining_sec: 450,
    });
    assert_eq!(
        spike[0],
        ("system.pulse", json!({ "value": 88, "status": "error" }))
    );
    assert_eq!(
        spike[1],
        (
            "system.metrics",
            json!({ "service": "Pulse Core", "status": "degraded", "latencyMs": 25 })
        )
    );
    assert_eq!(spike[2].1["mode"], "break");
    assert_eq!(
        spike[3],
        (
            "alerts.webhook",
            json!({
                "title": "High Load Spike",
                "detail": "CPU 88% spike",
                "severity": "warning"
            })
        )
    );
}

#[test]
fn publish_test_push_emits_to_bus_samples_and_evaluates_notification_rules() {
    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store, proxy);
    let mut rx = bus.subscribe();
    let mut notif_rx = bus.notifications().subscribe_triggers();

    let rule = NotificationRule {
        id: "rule-test-push-spike".into(),
        name: "Spike".into(),
        enabled: true,
        topic: "system.pulse".into(),
        match_mode: ConditionMatchMode::All,
        conditions: vec![NotificationCondition {
            path: "value".into(),
            op: ConditionOperator::Gte,
            value: Some(json!(80)),
        }],
        for_sec: 0,
        cooldown_sec: 0,
        dedup_key_template: None,
        dedup_ttl_sec: 0,
        actions: NotificationActions {
            os_notification: None,
            highlight_widget_id: Some("com.pulsehub.pulse-radar".into()),
            summon_edge: None,
            route_to_acp_session: None,
            webhook_target_ids: Vec::new(),
        },
        source_widget_id: None,
        created_at: 1,
        updated_at: 1,
    };
    bus.notifications().save_rule(&rule).expect("save rule");

    let emitted = bus.publish_test_push_with_sample(TestPushSampleValues {
        value: 85,
        latency_ms: 12,
        remaining_sec: 500,
    });
    assert_eq!(emitted.len(), 4);
    assert_eq!(
        emitted.iter().map(|e| e.topic.as_str()).collect::<Vec<_>>(),
        vec![
            "system.pulse",
            "system.metrics",
            "focus.timer",
            "alerts.webhook"
        ]
    );
    for evt in &emitted {
        assert_eq!(evt.source, TEST_PUSH_SOURCE);
        let received = rx.try_recv().expect("broadcast event");
        assert_eq!(received.topic, evt.topic);
        assert_eq!(received.source, "ui:test_push");
        assert_eq!(bus.inspect_topic(&evt.topic, 1).len(), 1);
    }

    let trigger = notif_rx.try_recv().expect("notification rule fired");
    assert_eq!(trigger.rule_id, "rule-test-push-spike");
    assert_eq!(trigger.topic, "system.pulse");

    let random_emitted = bus.publish_test_push();
    assert_eq!(random_emitted.len(), 4);
    for evt in &random_emitted {
        assert_eq!(evt.source, "ui:test_push");
    }
    let pulse_val = random_emitted[0].payload["value"].as_u64().expect("value");
    assert!((20..95).contains(&pulse_val));
    let latency = random_emitted[1].payload["latencyMs"]
        .as_u64()
        .expect("latencyMs");
    assert!((4..29).contains(&latency));
    let remaining = random_emitted[2].payload["remainingSec"]
        .as_u64()
        .expect("remainingSec");
    assert!((300..1400).contains(&remaining));
}
