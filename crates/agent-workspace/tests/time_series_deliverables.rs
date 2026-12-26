mod common;

use agent_workspace::artifact::{
    compute_metric_trends, extract_series_snapshot, format_previous_baseline_context,
    parse_scalar_metric,
};
use agent_workspace::{
    AcpSessionPool, ArtifactService, DeliverRequest, DeliverService, GraphService,
};
use async_trait::async_trait;
use common::create_temp_dir;
use core_bus::{
    AcpRouteDeliverer, AcpRouteDeliveryOutcome, BusError, EventBus, MemorySecretResolver,
    NetworkProxy, ScheduleEngine,
};
use hub_app::{AppPaths, CanvasService, Origin, SettingsService, WidgetService};
use hub_contracts::artifact::WidgetArtifactKind;
use hub_contracts::blocks::RichScalarValue;
use hub_contracts::events::HubTopic;
use hub_contracts::notifications::{
    AcpRouteDispatchEvent, ConditionMatchMode, NotificationActions, NotificationRule,
    RouteToAcpSessionAction,
};
use hub_contracts::schedules::{MissedPolicy, ScheduleKind, ScheduledTrigger};
use hub_contracts::series::{
    ArtifactSeriesMetric, ArtifactSeriesSnapshot, SeriesMetricKind, MAX_ARTIFACT_SERIES_SNAPSHOTS,
    MAX_SERIES_BASELINE_CONTEXT_CHARS, MAX_SERIES_METRICS_PER_SNAPSHOT,
    MAX_SERIES_SNAPSHOT_JSON_BYTES,
};
use hub_store::{StateStore, LATEST_SCHEMA_VERSION};
use rusqlite::Connection;
use serde_json::json;
use std::sync::Arc;
use tokio::sync::Mutex;
use tokio::time::{timeout, Duration};

struct RecordingDeliverer {
    prompts: Mutex<Vec<(String, String)>>,
}

#[async_trait]
impl AcpRouteDeliverer for RecordingDeliverer {
    async fn deliver_routed_prompt(
        &self,
        dispatch: &AcpRouteDispatchEvent,
    ) -> Result<AcpRouteDeliveryOutcome, BusError> {
        self.prompts.lock().await.push((
            dispatch.target_session_id.clone(),
            dispatch.rendered_prompt.clone(),
        ));
        Ok(AcpRouteDeliveryOutcome {
            target_session_label: Some("Brief Assistant".into()),
        })
    }
}

fn setup_stack() -> (
    StateStore,
    EventBus,
    Arc<ArtifactService>,
    Arc<DeliverService>,
    Arc<SettingsService>,
    std::path::PathBuf,
) {
    let root = create_temp_dir("pulse-hub-series");
    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    let paths = AppPaths::from_data_dir(&root);
    let artifact_svc = Arc::new(ArtifactService::new(
        store.clone(),
        bus.clone(),
        paths.clone(),
    ));
    let widget_svc = Arc::new(WidgetService::new(
        store.clone(),
        bus.clone(),
        paths.clone(),
    ));
    let canvas_svc = Arc::new(CanvasService::new(
        store.clone(),
        bus.clone(),
        paths.clone(),
    ));
    let settings_svc = Arc::new(SettingsService::new(store.clone(), bus.clone()));
    let acp_pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        "http://127.0.0.1:0/mcp".into(),
        "tok".into(),
    ));
    let graph_svc = Arc::new(GraphService::new(
        store.clone(),
        bus.clone(),
        acp_pool.clone(),
    ));
    let deliver_svc = Arc::new(
        DeliverService::new(
            store.clone(),
            widget_svc,
            canvas_svc,
            settings_svc.clone(),
            graph_svc,
            acp_pool,
        )
        .with_artifacts_dir(paths.artifacts_dir),
    );
    bus.set_schedule_baseline_provider(artifact_svc.clone());
    (store, bus, artifact_svc, deliver_svc, settings_svc, root)
}

#[test]
fn v5_migration_upgrades_v4_database_and_sets_schema_version() {
    let root = create_temp_dir("pulse-hub-v5-mig");
    let db_path = root.join("upgrade.sqlite");
    {
        // Seed a full v4-equivalent database (with outbound webhooks), then roll back only the v5 table and user_version.
        let _seed = StateStore::open_file(&db_path).expect("seed schema");
        drop(_seed);
        let conn = Connection::open(&db_path).expect("open sqlite");
        conn.execute_batch(
            "
            DROP TABLE IF EXISTS artifact_series_snapshots;
            PRAGMA user_version = 4;
            ",
        )
        .expect("prepare v4 db");
    }

    let _store = StateStore::open_file(&db_path).expect("migrate v4 -> v5");
    let verify = Connection::open(&db_path).expect("reopen sqlite");
    let version: i32 = verify
        .query_row("PRAGMA user_version;", [], |r| r.get(0))
        .expect("read user_version");
    assert_eq!(version, LATEST_SCHEMA_VERSION);
    assert_eq!(version, 5);

    let table_exists: i64 = verify
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='artifact_series_snapshots'",
            [],
            |r| r.get(0),
        )
        .expect("check table");
    assert_eq!(table_exists, 1);

    let index_count: i64 = verify
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND tbl_name='artifact_series_snapshots' AND name NOT LIKE 'sqlite_autoindex%'",
            [],
            |r| r.get(0),
        )
        .expect("check indexes");
    assert_eq!(index_count, 1, "expected only the partial schedule index");

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn scalar_extraction_caps_redaction_and_pruning_past_60_periods() {
    assert_eq!(
        parse_scalar_metric(&RichScalarValue::String("94.5%".into()), None),
        Some((94.5, Some("%".into())))
    );
    assert_eq!(
        parse_scalar_metric(&RichScalarValue::String("1,240 ms".into()), None),
        Some((1240.0, Some("ms".into())))
    );
    assert_eq!(
        parse_scalar_metric(&RichScalarValue::String("6.4 / 16 GB".into()), None),
        None
    );
    assert_eq!(
        parse_scalar_metric(&RichScalarValue::String("healthy".into()), None),
        None
    );

    let rich_state = json!({
        "subtitle": "Daily check leaked token ghp_1234567890abcdef and sk-abcdefgh12345",
        "blocks": [
            {
                "type": "kpi",
                "items": (0..30).map(|i| json!({
                    "id": format!("metric-{i}"),
                    "label": format!("Metric {i}"),
                    "value": i as f64 + 1.5,
                    "unit": "%"
                })).collect::<Vec<_>>()
            },
            { "type": "progress", "id": "ci", "label": "CI Health", "value": 98, "max": 100, "showPercent": true },
            { "type": "bar_chart", "id": "queue", "label": "PRs", "unit": "prs", "items": [{ "label": "Open", "value": 7 }] }
        ]
    });

    let snap = extract_series_snapshot(
        WidgetArtifactKind::Rich,
        "daily-check",
        "daily-check",
        "com.pulsehub.artifact.daily-check",
        Some("sched-daily"),
        1,
        "Daily Check",
        None,
        &rich_state,
        1_700_000_000_000,
    )
    .expect("snapshot");
    assert_eq!(snap.metrics.len(), MAX_SERIES_METRICS_PER_SNAPSHOT);
    assert!(!snap.summary.contains("ghp_1234567890abcdef"));
    assert!(!snap.summary.contains("sk-abcdefgh12345"));
    assert!(snap.summary.contains("[REDACTED]"));
    let metrics_bytes = serde_json::to_vec(&snap.metrics)
        .expect("serialize metrics")
        .len();
    assert!(metrics_bytes <= MAX_SERIES_SNAPSHOT_JSON_BYTES);

    // Pruning beyond 60 periods + single batch query
    let store = StateStore::open_in_memory().expect("store");
    for idx in 1..=65u32 {
        let candidate = ArtifactSeriesSnapshot {
            seq: 0,
            series_key: "prune-series".into(),
            artifact_id: "prune-art".into(),
            widget_id: "com.pulsehub.artifact.prune-art".into(),
            schedule_id: Some("sched-prune".into()),
            version: idx,
            title: "Prune Test".into(),
            summary: format!("Run #{idx}"),
            metrics: vec![ArtifactSeriesMetric {
                key: "kpi:open".into(),
                label: "Open PRs".into(),
                value: idx as f64,
                unit: None,
                kind: SeriesMetricKind::Kpi,
            }],
            recorded_at: 1_700_000_000_000 + (idx as i64) * 60_000,
        };
        let (_saved, total) = store
            .append_artifact_series_snapshot(&candidate, MAX_ARTIFACT_SERIES_SNAPSHOTS)
            .expect("append");
        assert_eq!(total, (idx as usize).min(MAX_ARTIFACT_SERIES_SNAPSHOTS));
    }

    let (rows, total) = store
        .list_artifact_series_snapshots("prune-series", 100)
        .expect("list");
    assert_eq!(total, MAX_ARTIFACT_SERIES_SNAPSHOTS);
    assert_eq!(rows.len(), MAX_ARTIFACT_SERIES_SNAPSHOTS);
    assert_eq!(rows.first().expect("first").version, 6);
    assert_eq!(rows.last().expect("last").version, 65);

    let batch = store
        .batch_artifact_series_meta(&[
            "prune-series".into(),
            "prune-series".into(),
            "missing-series".into(),
        ])
        .expect("batch");
    assert_eq!(batch.len(), 1);
    assert_eq!(batch[0].series_key, "prune-series");
    assert_eq!(batch[0].snapshot_count, MAX_ARTIFACT_SERIES_SNAPSHOTS);
}

#[test]
fn metric_trends_compute_abs_and_percent_deltas_safely() {
    let snapshots = vec![
        ArtifactSeriesSnapshot {
            seq: 1,
            series_key: "s1".into(),
            artifact_id: "a1".into(),
            widget_id: "w1".into(),
            schedule_id: None,
            version: 1,
            title: "Brief".into(),
            summary: "Day 1".into(),
            metrics: vec![
                ArtifactSeriesMetric {
                    key: "kpi:open-prs".into(),
                    label: "Open PRs".into(),
                    value: 10.0,
                    unit: None,
                    kind: SeriesMetricKind::Kpi,
                },
                ArtifactSeriesMetric {
                    key: "kpi:incidents".into(),
                    label: "Incidents".into(),
                    value: 0.0,
                    unit: None,
                    kind: SeriesMetricKind::Kpi,
                },
            ],
            recorded_at: 1000,
        },
        ArtifactSeriesSnapshot {
            seq: 2,
            series_key: "s1".into(),
            artifact_id: "a1".into(),
            widget_id: "w1".into(),
            schedule_id: None,
            version: 2,
            title: "Brief".into(),
            summary: "Day 2".into(),
            metrics: vec![
                ArtifactSeriesMetric {
                    key: "kpi:open-prs".into(),
                    label: "Open PRs".into(),
                    value: 13.0,
                    unit: None,
                    kind: SeriesMetricKind::Kpi,
                },
                ArtifactSeriesMetric {
                    key: "kpi:incidents".into(),
                    label: "Incidents".into(),
                    value: 2.0,
                    unit: None,
                    kind: SeriesMetricKind::Kpi,
                },
            ],
            recorded_at: 2000,
        },
    ];
    let trends = compute_metric_trends(&snapshots);
    assert_eq!(trends.len(), 2);

    let open = trends
        .iter()
        .find(|t| t.key == "kpi:open-prs")
        .expect("open");
    assert_eq!(open.latest_value, 13.0);
    assert_eq!(open.previous_value, Some(10.0));
    let open_delta = open.delta.as_ref().expect("delta");
    assert_eq!(open_delta.abs, 3.0);
    assert_eq!(open_delta.percent, Some(30.0));

    let inc = trends
        .iter()
        .find(|t| t.key == "kpi:incidents")
        .expect("incidents");
    let inc_delta = inc.delta.as_ref().expect("delta");
    assert_eq!(inc_delta.abs, 2.0);
    assert_eq!(
        inc_delta.percent, None,
        "previous 0 must not divide by zero"
    );

    let long_snap = ArtifactSeriesSnapshot {
        seq: 3,
        series_key: "s1".into(),
        artifact_id: "a1".into(),
        widget_id: "w1".into(),
        schedule_id: Some("sched-long".into()),
        version: 3,
        title: "Very Long Brief".into(),
        summary: "A".repeat(600),
        metrics: (0..12)
            .map(|i| ArtifactSeriesMetric {
                key: format!("kpi:m-{i}"),
                label: format!("Long Metric Label Number {i}"),
                value: i as f64 * 10.0,
                unit: Some("ms".into()),
                kind: SeriesMetricKind::Kpi,
            })
            .collect(),
        recorded_at: 1_700_000_000_000,
    };
    let ctx = format_previous_baseline_context(&long_snap, MAX_SERIES_BASELINE_CONTEXT_CHARS);
    assert!(ctx.starts_with("[Previous Baseline]"));
    assert!(ctx.chars().count() <= MAX_SERIES_BASELINE_CONTEXT_CHARS);
}

#[tokio::test]
async fn deliver_links_series_and_injects_bounded_baseline_for_cron_and_test_fire() {
    let (_store, bus, artifact_svc, deliver_svc, settings_svc, root) = setup_stack();
    let deliverer = Arc::new(RecordingDeliverer {
        prompts: Mutex::new(Vec::new()),
    });
    bus.set_acp_route_deliverer(deliverer.clone());
    let mut rx = bus.subscribe();

    // Deliver v1 and v2 on separate artifactIds sharing scheduleId + seriesKey
    let out1 = deliver_svc
        .deliver(
            DeliverRequest {
                artifact_id: "digest-day-1".into(),
                kind: WidgetArtifactKind::Rich,
                title: "Daily Digest".into(),
                content: Some(json!({
                    "blocks": [
                        { "id": "prs", "type": "kpi", "label": "Open PRs", "value": 8 },
                        { "id": "ci", "type": "progress", "label": "CI Pass", "value": 92, "max": 100, "showPercent": true }
                    ]
                })),
                source_session_id: None,
                canvas_id: None,
                summary: Some("Day 1 baseline summary".into()),
                note: None,
                source_url: None,
                source_path: None,
                live_proposal: None,
                schedule_id: Some("sched-digest".into()),
                series_key: Some("series-daily-digest".into()),
                w: None,
                h: None,
                caller_session_id: None,
                caller_is_observer: false,
            },
            Origin::McpCanvasDeliver,
        )
        .expect("deliver day 1");
    assert_eq!(out1.series_snapshot_count, Some(1));
    assert_eq!(out1.series_key.as_deref(), Some("series-daily-digest"));

    let out2 = deliver_svc
        .deliver(
            DeliverRequest {
                artifact_id: "digest-day-2".into(),
                kind: WidgetArtifactKind::Rich,
                title: "Daily Digest".into(),
                content: Some(json!({
                    "blocks": [
                        { "id": "prs", "type": "kpi", "label": "Open PRs", "value": 6 },
                        { "id": "ci", "type": "progress", "label": "CI Pass", "value": 97, "max": 100, "showPercent": true }
                    ]
                })),
                source_session_id: None,
                canvas_id: None,
                summary: Some("Day 2 improved CI; secret=Bearer topsecret999".into()),
                note: None,
                source_url: None,
                source_path: None,
                live_proposal: None,
                schedule_id: Some("sched-digest".into()),
                series_key: Some("series-daily-digest".into()),
                w: None,
                h: None,
                caller_session_id: None,
                caller_is_observer: false,
            },
            Origin::McpCanvasDeliver,
        )
        .expect("deliver day 2");
    assert_eq!(out2.series_snapshot_count, Some(2));

    let mut saw_series_event = false;
    while let Ok(evt) = rx.try_recv() {
        if evt.topic == HubTopic::WidgetUpdated.as_str()
            && evt.payload["seriesSnapshotCount"] == 2
            && evt.payload["seriesKey"] == "series-daily-digest"
        {
            saw_series_event = true;
        }
    }
    assert!(
        saw_series_event,
        "hub.widget.updated must carry series metadata"
    );

    let history = artifact_svc
        .series_history("digest-day-2", None, Some(7))
        .expect("series history");
    assert_eq!(history.total_snapshots, 2);
    assert_eq!(history.snapshots.len(), 2);
    let ci_trend = history
        .metric_trends
        .iter()
        .find(|t| t.label == "CI Pass")
        .expect("CI Pass trend");
    assert_eq!(ci_trend.delta.as_ref().expect("delta").abs, 5.0);

    // Save scheduled trigger + linked rule WITH baseline enabled
    let saved_trigger = settings_svc
        .save_scheduled_trigger(
            &ScheduledTrigger {
                id: "sched-digest".into(),
                name: "Daily Digest".into(),
                enabled: true,
                topic: "schedule.sched-digest".into(),
                payload_json: json!({}),
                schedule_kind: ScheduleKind::DailyTime,
                schedule_expr: "09:00".into(),
                timezone: "UTC".into(),
                missed_policy: MissedPolicy::Skip,
                last_fired_at: None,
                next_fire_at: None,
                created_at: 0,
                updated_at: 0,
            },
            Origin::UiScheduleUpsert,
        )
        .expect("save trigger");

    bus.notifications()
        .save_rule(&NotificationRule {
            id: "rule-sched-digest".into(),
            name: "Route Digest".into(),
            enabled: true,
            topic: "schedule.sched-digest".into(),
            match_mode: ConditionMatchMode::All,
            conditions: vec![],
            for_sec: 0,
            cooldown_sec: 0,
            dedup_key_template: None,
            dedup_ttl_sec: 0,
            actions: NotificationActions {
                route_to_acp_session: Some(RouteToAcpSessionAction {
                    enabled: true,
                    target_session_id: "acp-brief-1".into(),
                    prompt_template: "Generate today's digest.".into(),
                    include_previous_baseline: true,
                    baseline_series_key: None,
                }),
                ..Default::default()
            },
            source_widget_id: None,
            created_at: 0,
            updated_at: 0,
        })
        .expect("save baseline-enabled rule");

    // 1. Normal scheduled fire
    let fire_evt = ScheduleEngine::make_fire_bus_event(&saved_trigger, 1000, 1000, false);
    let (_evt, _alerts, dispatched) = bus.publish_schedule_fire(fire_evt);
    assert_eq!(dispatched, 1);

    // 2. Manual test fire ("立即试跑")
    let test_res = settings_svc
        .test_fire_scheduled_trigger(Some("sched-digest"), None, Origin::UiScheduleTestFire)
        .expect("test fire");
    assert_eq!(test_res.dispatched_acp_count, 1);

    timeout(Duration::from_secs(2), async {
        loop {
            if deliverer.prompts.lock().await.len() >= 2 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("prompts delivered");

    let prompts = deliverer.prompts.lock().await.clone();
    assert_eq!(prompts.len(), 2);
    for (_, text) in &prompts {
        assert!(text.contains("Generate today's digest."));
        assert!(text.contains("[Previous Baseline]"));
        assert!(text.contains("CI Pass: 97%"));
        assert!(text.contains("Open PRs: 6"));
        assert!(!text.contains("topsecret999"));
        assert!(text.contains("[REDACTED]"));
    }

    // 3. Disabling include_previous_baseline stops injection
    bus.notifications()
        .save_rule(&NotificationRule {
            id: "rule-sched-digest".into(),
            name: "Route Digest".into(),
            enabled: true,
            topic: "schedule.sched-digest".into(),
            match_mode: ConditionMatchMode::All,
            conditions: vec![],
            for_sec: 0,
            cooldown_sec: 0,
            dedup_key_template: None,
            dedup_ttl_sec: 0,
            actions: NotificationActions {
                route_to_acp_session: Some(RouteToAcpSessionAction {
                    enabled: true,
                    target_session_id: "acp-brief-1".into(),
                    prompt_template: "Generate plain digest.".into(),
                    include_previous_baseline: false,
                    baseline_series_key: None,
                }),
                ..Default::default()
            },
            source_widget_id: None,
            created_at: 0,
            updated_at: 0,
        })
        .expect("disable baseline rule");

    let _ = settings_svc
        .test_fire_scheduled_trigger(Some("sched-digest"), None, Origin::UiScheduleTestFire)
        .expect("plain test fire");

    timeout(Duration::from_secs(2), async {
        loop {
            if deliverer.prompts.lock().await.len() >= 3 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("plain prompt delivered");

    let prompts_after = deliverer.prompts.lock().await.clone();
    assert_eq!(prompts_after[2].1, "Generate plain digest.");

    let _ = std::fs::remove_dir_all(&root);
}
