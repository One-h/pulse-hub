use hub_contracts::webhooks::{
    WebhookDeliveryEntry, WebhookDeliveryStatus, WebhookPreset, WebhookTarget,
    MAX_WEBHOOK_DELIVERY_HISTORY,
};
use hub_store::{StateStore, LATEST_SCHEMA_VERSION};
use std::collections::BTreeMap;

#[test]
fn webhook_targets_crud_preserves_created_at_and_last_delivery_metadata() {
    let store = StateStore::open_in_memory().expect("open store");
    const {
        assert!(LATEST_SCHEMA_VERSION >= 4);
    }

    let mut headers = BTreeMap::new();
    headers.insert("Authorization".into(), "Bearer {{secret:whk_tok}}".into());

    let draft = WebhookTarget {
        id: String::new(),
        name: "Ops Feishu".into(),
        enabled: true,
        preset: WebhookPreset::Feishu,
        url: "https://open.feishu.cn/open-apis/bot/v2/hook/{{secret:feishu_key}}".into(),
        headers,
        last_delivery_status: None,
        last_delivery_http_status: None,
        last_delivery_error: None,
        last_delivery_at: None,
        created_at: 0,
        updated_at: 0,
    };
    let saved = store.upsert_webhook_target(&draft, 1_000).expect("insert");
    assert!(saved.id.starts_with("whk-"));
    assert_eq!(saved.created_at, 1_000);
    assert_eq!(saved.updated_at, 1_000);

    assert!(store
        .update_webhook_target_delivery_status(
            &saved.id,
            WebhookDeliveryStatus::Delivered,
            Some(200),
            None,
            2_500,
        )
        .expect("update delivery status"));

    // Updating name/preset must preserve created_at and last_delivery_* fields.
    let mut edited = saved.clone();
    edited.name = "Ops Feishu Renamed".into();
    edited.preset = WebhookPreset::Slack;
    edited.last_delivery_status = None;
    edited.last_delivery_http_status = None;
    let updated = store.upsert_webhook_target(&edited, 3_000).expect("update");
    assert_eq!(updated.created_at, 1_000);
    assert_eq!(updated.updated_at, 3_000);
    assert_eq!(updated.name, "Ops Feishu Renamed");
    assert_eq!(updated.preset, WebhookPreset::Slack);
    assert_eq!(
        updated.last_delivery_status,
        Some(WebhookDeliveryStatus::Delivered)
    );
    assert_eq!(updated.last_delivery_http_status, Some(200));
    assert_eq!(updated.last_delivery_at, Some(2_500));

    // Toggle enabled
    assert!(store
        .set_webhook_target_enabled(&saved.id, false, 4_000)
        .expect("disable"));
    let reloaded = store
        .get_webhook_target(&saved.id)
        .expect("get")
        .expect("exists");
    assert!(!reloaded.enabled);
    assert_eq!(reloaded.updated_at, 4_000);

    // Delete
    assert!(store.delete_webhook_target(&saved.id).expect("delete"));
    assert!(store.list_webhook_targets().expect("list").is_empty());
}

#[test]
fn webhook_deliveries_ring_table_caps_at_max_and_filters_by_target() {
    let store = StateStore::open_in_memory().expect("open store");
    for idx in 0..(MAX_WEBHOOK_DELIVERY_HISTORY + 15) {
        let entry = WebhookDeliveryEntry {
            id: format!("whd-{idx:04}"),
            target_id: if idx % 2 == 0 {
                "whk-a".into()
            } else {
                "whk-b".into()
            },
            target_name: "Target".into(),
            preset: WebhookPreset::GenericJson,
            rule_id: Some("rule-1".into()),
            rule_name: Some("Rule 1".into()),
            topic: "away.task.finished".into(),
            event_type: "long_task_finished".into(),
            title: format!("Task {idx}"),
            summary: "Done".into(),
            duration_sec: Some(90),
            status: WebhookDeliveryStatus::Delivered,
            http_status: Some(200),
            attempts: 1,
            error_message: None,
            is_test: false,
            delivered_at: 10_000 + idx as i64,
        };
        store.append_webhook_delivery(&entry).expect("append");
    }

    let all = store
        .list_webhook_deliveries(None, MAX_WEBHOOK_DELIVERY_HISTORY + 50)
        .expect("list all");
    assert_eq!(all.len(), MAX_WEBHOOK_DELIVERY_HISTORY);
    assert_eq!(
        all[0].id,
        format!("whd-{:04}", MAX_WEBHOOK_DELIVERY_HISTORY + 14)
    );

    let only_a = store
        .list_webhook_deliveries(Some("whk-a"), 50)
        .expect("list whk-a");
    assert!(only_a.iter().all(|e| e.target_id == "whk-a"));

    let cleared = store.clear_webhook_deliveries().expect("clear");
    assert_eq!(cleared, MAX_WEBHOOK_DELIVERY_HISTORY);
    assert!(store
        .list_webhook_deliveries(None, 10)
        .expect("empty")
        .is_empty());
}
