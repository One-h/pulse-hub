use async_trait::async_trait;
use chrono::{FixedOffset, TimeZone};
use core_bus::{
    next_fire_after_fire_ms, next_fire_at_ms, AcpRouteDeliverer, AcpRouteDeliveryOutcome, BusError,
    EventBus, MemorySecretResolver, NetworkProxy, ScheduleEngine, DEFAULT_FIRE_GRACE_MS,
    MIN_SCHEDULE_INTERVAL_MS,
};
use hub_contracts::notifications::{
    AcpRouteDispatchEvent, AcpRouteStatus, NotificationActions, NotificationRule,
    RouteToAcpSessionAction,
};
use hub_contracts::schedules::{MissedPolicy, ScheduleKind, ScheduledTrigger};
use hub_store::StateStore;
use serde_json::json;
use std::sync::{Arc, Mutex};
use tokio::time::{timeout, Duration};

fn fixed_ms(year: i32, month: u32, day: u32, hour: u32, min: u32, sec: u32, offset_h: i32) -> i64 {
    let offset = FixedOffset::east_opt(offset_h * 3600).expect("offset");
    offset
        .with_ymd_and_hms(year, month, day, hour, min, sec)
        .single()
        .expect("valid datetime")
        .timestamp_millis()
}

fn make_trigger(
    id: &str,
    kind: ScheduleKind,
    expr: &str,
    tz: &str,
    missed_policy: MissedPolicy,
) -> ScheduledTrigger {
    ScheduledTrigger {
        id: id.into(),
        name: format!("Trigger {id}"),
        enabled: true,
        topic: format!("schedule.{id}"),
        payload_json: json!({ "repo": "pulse-hub" }),
        schedule_kind: kind,
        schedule_expr: expr.into(),
        timezone: tz.into(),
        missed_policy,
        last_fired_at: None,
        next_fire_at: None,
        created_at: 0,
        updated_at: 0,
    }
}

#[derive(Clone, Default)]
struct RecordingDeliverer {
    dispatches: Arc<Mutex<Vec<AcpRouteDispatchEvent>>>,
}

#[async_trait]
impl AcpRouteDeliverer for RecordingDeliverer {
    async fn deliver_routed_prompt(
        &self,
        dispatch: &AcpRouteDispatchEvent,
    ) -> Result<AcpRouteDeliveryOutcome, BusError> {
        self.dispatches
            .lock()
            .expect("lock dispatches")
            .push(dispatch.clone());
        Ok(AcpRouteDeliveryOutcome {
            target_session_label: Some("Ops Agent".into()),
        })
    }
}

#[test]
fn computes_next_fire_at_for_daily_weekdays_cron_and_wake_once_daily() {
    // 2026-12-25 is Friday
    let fri_morning = fixed_ms(2026, 12, 25, 8, 30, 0, 8);
    let fri_after = fixed_ms(2026, 12, 25, 9, 5, 0, 8);

    // daily_time
    let daily = make_trigger(
        "d1",
        ScheduleKind::DailyTime,
        "09:00",
        "+08:00",
        MissedPolicy::Skip,
    );
    assert_eq!(
        next_fire_at_ms(&daily, fri_morning).unwrap(),
        Some(fixed_ms(2026, 12, 25, 9, 0, 0, 8))
    );
    assert_eq!(
        next_fire_at_ms(&daily, fri_after).unwrap(),
        Some(fixed_ms(2026, 12, 26, 9, 0, 0, 8))
    );

    // weekdays_time skips Saturday & Sunday
    let weekdays = make_trigger(
        "w1",
        ScheduleKind::WeekdaysTime,
        "09:00",
        "+08:00",
        MissedPolicy::Skip,
    );
    assert_eq!(
        next_fire_at_ms(&weekdays, fri_after).unwrap(),
        Some(fixed_ms(2026, 12, 28, 9, 0, 0, 8))
    );

    // 5-field cron: every Friday 17:00
    let cron_fri = make_trigger(
        "c1",
        ScheduleKind::Cron,
        "0 17 * * 5",
        "+08:00",
        MissedPolicy::Skip,
    );
    assert_eq!(
        next_fire_at_ms(&cron_fri, fri_morning).unwrap(),
        Some(fixed_ms(2026, 12, 25, 17, 0, 0, 8))
    );
    let fri_evening = fixed_ms(2026, 12, 25, 17, 1, 0, 8);
    assert_eq!(
        next_fire_at_ms(&cron_fri, fri_evening).unwrap(),
        Some(fixed_ms(2027, 1, 1, 17, 0, 0, 8))
    );

    // Vixie cron union semantics: dom=26 OR dow=5 (Fri 25th matches!)
    let cron_union = make_trigger(
        "c2",
        ScheduleKind::Cron,
        "0 12 26 * 5",
        "UTC",
        MissedPolicy::Skip,
    );
    assert_eq!(
        next_fire_at_ms(&cron_union, fixed_ms(2026, 12, 25, 8, 0, 0, 0)).unwrap(),
        Some(fixed_ms(2026, 12, 25, 12, 0, 0, 0))
    );

    // on_wake_once_daily skips today when already fired today
    let mut wake = make_trigger(
        "wk1",
        ScheduleKind::OnWakeOnceDaily,
        "08:00",
        "+08:00",
        MissedPolicy::FireOnceOnWake,
    );
    assert_eq!(
        next_fire_at_ms(&wake, fixed_ms(2026, 12, 25, 7, 0, 0, 8)).unwrap(),
        Some(fixed_ms(2026, 12, 25, 8, 0, 0, 8))
    );
    wake.last_fired_at = Some(fixed_ms(2026, 12, 25, 7, 30, 0, 8));
    assert_eq!(
        next_fire_at_ms(&wake, fixed_ms(2026, 12, 25, 7, 45, 0, 8)).unwrap(),
        Some(fixed_ms(2026, 12, 26, 8, 0, 0, 8))
    );

    // Anti-storm minimum >= 60s spacing after late fire
    let every_min = make_trigger(
        "m1",
        ScheduleKind::Cron,
        "* * * * *",
        "UTC",
        MissedPolicy::Skip,
    );
    let late_fire = fixed_ms(2026, 12, 25, 9, 0, 25, 0);
    let next_after = next_fire_after_fire_ms(&every_min, late_fire)
        .unwrap()
        .expect("next fire");
    assert!(next_after - late_fire >= MIN_SCHEDULE_INTERVAL_MS);
    assert_eq!(next_after, fixed_ms(2026, 12, 25, 9, 2, 0, 0));
}

#[test]
fn sleep_wake_across_multiple_days_enforces_skip_and_fire_once_on_wake_without_storm() {
    let store = StateStore::open_in_memory().expect("in-memory sqlite");
    let engine = ScheduleEngine::new(store.clone());

    let day1_save = fixed_ms(2026, 12, 21, 8, 0, 0, 8); // Mon 08:00
    let day1_due = fixed_ms(2026, 12, 21, 9, 0, 0, 8);
    let day4_wake = fixed_ms(2026, 12, 24, 10, 30, 0, 8); // Thu 10:30 (missed Mon/Tue/Wed/Thu 09:00 = 4 windows!)

    let skip_t = engine
        .save_trigger(
            &make_trigger(
                "skip-daily",
                ScheduleKind::DailyTime,
                "09:00",
                "+08:00",
                MissedPolicy::Skip,
            ),
            day1_save,
        )
        .unwrap();
    assert_eq!(skip_t.next_fire_at, Some(day1_due));

    let wake_t = engine
        .save_trigger(
            &make_trigger(
                "once-daily",
                ScheduleKind::DailyTime,
                "09:00",
                "+08:00",
                MissedPolicy::FireOnceOnWake,
            ),
            day1_save,
        )
        .unwrap();
    assert_eq!(wake_t.next_fire_at, Some(day1_due));

    let batch = engine.flush_due_at(day4_wake, DEFAULT_FIRE_GRACE_MS);
    assert_eq!(
        batch.fired_events.len(),
        1,
        "skip must emit 0, fire_once_on_wake must emit exactly 1 (never 4)"
    );
    let (fired_trig, fired_evt) = &batch.fired_events[0];
    assert_eq!(fired_trig.id, "once-daily");
    assert_eq!(fired_evt.topic, "schedule.once-daily");
    assert_eq!(fired_evt.payload["scheduledAt"], json!(day1_due));
    assert_eq!(fired_evt.payload["firedAt"], json!(day4_wake));
    assert_eq!(fired_evt.payload["payload"]["repo"], json!("pulse-hub"));

    let expected_next = fixed_ms(2026, 12, 25, 9, 0, 0, 8); // Fri 09:00
    assert_eq!(
        engine
            .get_trigger("skip-daily")
            .unwrap()
            .unwrap()
            .next_fire_at,
        Some(expected_next)
    );
    assert_eq!(
        engine
            .get_trigger("skip-daily")
            .unwrap()
            .unwrap()
            .last_fired_at,
        None
    );
    assert_eq!(
        engine
            .get_trigger("once-daily")
            .unwrap()
            .unwrap()
            .next_fire_at,
        Some(expected_next)
    );
    assert_eq!(
        engine
            .get_trigger("once-daily")
            .unwrap()
            .unwrap()
            .last_fired_at,
        Some(day4_wake)
    );

    // Immediate subsequent flush after wake produces zero extra fires.
    let second = engine.flush_due_at(day4_wake + 1_000, DEFAULT_FIRE_GRACE_MS);
    assert!(second.fired_events.is_empty());

    // Restart hydration preserves persisted next_fire_at and last_fired_at.
    let restarted = ScheduleEngine::new(store);
    let reloaded = restarted.get_trigger("once-daily").unwrap().unwrap();
    assert_eq!(reloaded.last_fired_at, Some(day4_wake));
    assert_eq!(reloaded.next_fire_at, Some(expected_next));
}

#[tokio::test]
async fn schedule_event_hits_notification_rule_routes_to_acp_and_records_history() {
    let store = StateStore::open_in_memory().expect("in-memory sqlite");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    let deliverer = RecordingDeliverer::default();
    bus.set_acp_route_deliverer(Arc::new(deliverer.clone()));

    let trigger = make_trigger(
        "morning-audit",
        ScheduleKind::DailyTime,
        "09:00",
        "UTC",
        MissedPolicy::FireOnceOnWake,
    );
    let now = ScheduleEngine::now_ms();
    let saved = bus
        .schedules()
        .save_trigger(&trigger, now)
        .expect("save trigger");
    assert_eq!(saved.topic, "schedule.morning-audit");

    let rule = NotificationRule {
        id: "rule-morning-audit".into(),
        name: "Morning Audit Route".into(),
        enabled: true,
        topic: "schedule.morning-audit".into(),
        match_mode: Default::default(),
        conditions: vec![],
        for_sec: 0,
        cooldown_sec: 60,
        dedup_key_template: None,
        dedup_ttl_sec: 0,
        actions: NotificationActions {
            os_notification: None,
            highlight_widget_id: None,
            summon_edge: None,
            route_to_acp_session: Some(RouteToAcpSessionAction {
                enabled: true,
                target_session_id: "acp-ops-1".into(),
                prompt_template: "Run audit for {{payload.repo}} (test={{isTest}})".into(),
                ..Default::default()
            }),
            webhook_target_ids: Vec::new(),
        },
        source_widget_id: None,
        created_at: 0,
        updated_at: 0,
    };
    bus.notifications().save_rule(&rule).expect("save rule");

    let mut rx = bus.subscribe();
    let evt = ScheduleEngine::make_fire_bus_event(&saved, now, now, true);
    let (_emitted, _alerts, dispatched) = bus.publish_schedule_fire(evt);
    assert_eq!(dispatched, 1);

    let received = timeout(Duration::from_secs(2), rx.recv())
        .await
        .expect("bus recv timeout")
        .expect("bus recv");
    assert_eq!(received.topic, "schedule.morning-audit");

    let mut delivered_ok = false;
    for _ in 0..40 {
        let hist = bus.notifications().list_acp_routing_history(10).unwrap();
        if hist
            .iter()
            .any(|h| h.topic == "schedule.morning-audit" && h.status == AcpRouteStatus::Delivered)
        {
            assert_eq!(hist[0].target_session_id, "acp-ops-1");
            assert_eq!(hist[0].target_session_label.as_deref(), Some("Ops Agent"));
            assert!(hist[0]
                .rendered_prompt_preview
                .contains("Run audit for pulse-hub (test=true)"));
            delivered_ok = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(
        delivered_ok,
        "expected delivered record in acp_routing_history"
    );

    let calls = deliverer.dispatches.lock().expect("lock").clone();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].target_session_id, "acp-ops-1");
    assert_eq!(
        calls[0].rendered_prompt,
        "Run audit for pulse-hub (test=true)"
    );
}
