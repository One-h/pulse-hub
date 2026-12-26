use axum::routing::get;
use axum::{Json, Router};
use core_bus::*;
use hub_store::StateStore;
use serde_json::json;
use std::sync::Arc;
use tokio::time::{timeout, Duration};
use widget_pkg::{
    DataSourceSpec, IntervalSpec, RendererKind, WidgetManifest, WidgetPackage, WidgetPermissions,
    WidgetSize,
};

#[test]
fn notification_engine_matches_all_operators_nested_paths_and_templates() {
    use core_bus::notifications::interpolate_template;
    use hub_contracts::bus::BusEvent;
    use hub_contracts::desktop::EdgeDirection;
    use hub_contracts::notifications::{
        ConditionMatchMode, ConditionOperator, NotificationActions, NotificationCondition,
        NotificationRule, OsNotificationAction,
    };

    let store = StateStore::open_in_memory().expect("store");
    let engine = NotificationRuleEngine::new(store);

    let rule = engine
        .save_rule(&NotificationRule {
            id: String::new(),
            name: "Agent Waiting & Build Alert".into(),
            enabled: true,
            topic: "alerts.*".into(),
            match_mode: ConditionMatchMode::All,
            conditions: vec![
                NotificationCondition {
                    path: "summary.totalWaiting".into(),
                    op: ConditionOperator::Gt,
                    value: Some(json!(0)),
                },
                NotificationCondition {
                    path: "engines[1].status".into(),
                    op: ConditionOperator::Eq,
                    value: Some(json!("waiting")),
                },
                NotificationCondition {
                    path: "engines[1].status".into(),
                    op: ConditionOperator::Neq,
                    value: Some(json!("idle")),
                },
                NotificationCondition {
                    path: "summary.waitingRatio".into(),
                    op: ConditionOperator::Gte,
                    value: Some(json!(0.5)),
                },
                NotificationCondition {
                    path: "summary.queueDepth".into(),
                    op: ConditionOperator::Lt,
                    value: Some(json!(10)),
                },
                NotificationCondition {
                    path: "summary.retries".into(),
                    op: ConditionOperator::Lte,
                    value: Some(json!(3)),
                },
                NotificationCondition {
                    path: "message".into(),
                    op: ConditionOperator::Contains,
                    value: Some(json!("approval")),
                },
                NotificationCondition {
                    path: "tags".into(),
                    op: ConditionOperator::Contains,
                    value: Some(json!("urgent")),
                },
                NotificationCondition {
                    path: "$.meta.owner".into(),
                    op: ConditionOperator::Exists,
                    value: Some(json!(true)),
                },
                NotificationCondition {
                    path: "$.meta.mutedReason".into(),
                    op: ConditionOperator::Exists,
                    value: Some(json!(false)),
                },
            ],
            for_sec: 0,
            cooldown_sec: 0,
            dedup_key_template: None,
            dedup_ttl_sec: 0,
            actions: NotificationActions {
                os_notification: Some(OsNotificationAction {
                    enabled: true,
                    title: "{{engines[1].name}} 等待确认 ({{topic}})".into(),
                    body: "等待任务 {{summary.totalWaiting}} 个: {{message}}".into(),
                }),
                highlight_widget_id: Some("com.pulsehub.webhook-alerts".into()),
                summon_edge: Some(EdgeDirection::Right),
                route_to_acp_session: None,
                webhook_target_ids: Vec::new(),
            },
            source_widget_id: None,
            created_at: 0,
            updated_at: 0,
        })
        .expect("save rule");

    // Internal hub.* topics and non-matching topics must not match
    let hub_evt = BusEvent {
        topic: "hub.widget.updated".into(),
        payload: json!({}),
        ts: 1000,
        source: "ui".into(),
    };
    assert!(engine.evaluate_event_at(&hub_evt, 1000, 600).is_empty());

    let matching_evt = BusEvent {
        topic: "alerts.agent".into(),
        payload: json!({
            "summary": { "totalWaiting": 2, "waitingRatio": 0.5, "queueDepth": 4, "retries": 3 },
            "engines": [
                { "name": "Claude", "status": "running" },
                { "name": "Codex", "status": "waiting" }
            ],
            "message": "Requires approval for shell command",
            "tags": ["ci", "urgent"],
            "meta": { "owner": "hongan" },
            "apiToken": "super-secret-token"
        }),
        ts: 2000,
        source: "push:http".into(),
    };

    let triggers = engine.evaluate_event_at(&matching_evt, 2000, 600);
    assert_eq!(triggers.len(), 1);
    assert_eq!(triggers[0].rule_id, rule.id);
    assert_eq!(triggers[0].title, "Codex 等待确认 (alerts.agent)");
    assert_eq!(
        triggers[0].body,
        "等待任务 2 个: Requires approval for shell command"
    );
    assert_eq!(
        triggers[0].highlight_widget_id.as_deref(),
        Some("com.pulsehub.webhook-alerts")
    );
    assert_eq!(triggers[0].summon_edge, Some(EdgeDirection::Right));
    // Secret keys must be redacted in payload preview
    assert!(!triggers[0]
        .payload_preview
        .as_deref()
        .unwrap_or_default()
        .contains("super-secret-token"));
    assert!(triggers[0]
        .payload_preview
        .as_deref()
        .unwrap_or_default()
        .contains("[REDACTED]"));

    // Any-match mode fires when only one condition matches
    let any_rule = engine
        .save_rule(&NotificationRule {
            id: String::new(),
            name: "Any Match".into(),
            enabled: true,
            topic: "alerts.agent".into(),
            match_mode: ConditionMatchMode::Any,
            conditions: vec![
                NotificationCondition {
                    path: "summary.totalWaiting".into(),
                    op: ConditionOperator::Gt,
                    value: Some(json!(100)),
                },
                NotificationCondition {
                    path: "engines[0].status".into(),
                    op: ConditionOperator::Eq,
                    value: Some(json!("running")),
                },
            ],
            for_sec: 0,
            cooldown_sec: 0,
            dedup_key_template: None,
            dedup_ttl_sec: 0,
            actions: NotificationActions::default(),
            source_widget_id: None,
            created_at: 0,
            updated_at: 0,
        })
        .expect("save any rule");
    let any_triggers = engine.evaluate_event_at(&matching_evt, 3000, 600);
    assert!(any_triggers.iter().any(|t| t.rule_id == any_rule.id));
    assert_eq!(
        interpolate_template("Source={{$source}}", &matching_evt),
        "Source=push:http"
    );
}

#[test]
fn notification_engine_enforces_for_sec_cooldown_mute_quiet_hours_and_sqlite_persistence() {
    use hub_contracts::bus::BusEvent;
    use hub_contracts::notifications::{
        ConditionMatchMode, ConditionOperator, NotificationActions, NotificationCondition,
        NotificationRule, NotificationSettings, OsNotificationAction, QuietHoursConfig,
        MAX_NOTIFICATION_HISTORY,
    };

    let dir = std::env::temp_dir().join(format!(
        "pulse-hub-notifications-persist-{}",
        std::process::id()
    ));
    let _ = std::fs::create_dir_all(&dir);
    let db_path = dir.join("notifications.sqlite");
    let _ = std::fs::remove_file(&db_path);

    let rule_id: String;
    {
        let store = StateStore::open_file(&db_path).expect("open sqlite");
        let engine = NotificationRuleEngine::new(store);
        let rule = engine
            .save_rule(&NotificationRule {
                id: String::new(),
                name: "Sustained CPU".into(),
                enabled: true,
                topic: "system.pulse".into(),
                match_mode: ConditionMatchMode::All,
                conditions: vec![NotificationCondition {
                    path: "cpuPercent".into(),
                    op: ConditionOperator::Gt,
                    value: Some(json!(90)),
                }],
                for_sec: 60,
                cooldown_sec: 300,
                dedup_key_template: None,
                dedup_ttl_sec: 0,
                actions: NotificationActions {
                    os_notification: Some(OsNotificationAction {
                        enabled: true,
                        title: "CPU High".into(),
                        body: "{{cpuPercent}}%".into(),
                    }),
                    highlight_widget_id: None,
                    summon_edge: None,
                    route_to_acp_session: None,
                    webhook_target_ids: Vec::new(),
                },
                source_widget_id: Some("com.pulsehub.pulse-radar".into()),
                created_at: 0,
                updated_at: 0,
            })
            .expect("save rule");
        rule_id = rule.id.clone();

        let high = |ts: i64, cpu: f64| BusEvent {
            topic: "system.pulse".into(),
            payload: json!({ "cpuPercent": cpu }),
            ts,
            source: "system:test".into(),
        };

        // t = 10s -> starts pending window (must NOT fire yet)
        assert!(engine
            .evaluate_event_at(&high(10_000, 95.0), 10_000, 600)
            .is_empty());
        // t = 40s -> 30s < 60s (must NOT fire)
        assert!(engine
            .evaluate_event_at(&high(40_000, 94.0), 40_000, 600)
            .is_empty());
        // t = 50s -> dips below 90 -> resets sustained timer!
        assert!(engine
            .evaluate_event_at(&high(50_000, 42.0), 50_000, 600)
            .is_empty());
        // t = 75s -> rises above 90 -> starts new window at 75s (NOT fired even though 75-10 >= 60)
        assert!(engine
            .evaluate_event_at(&high(75_000, 92.0), 75_000, 600)
            .is_empty());
        // t = 134_999 -> 59.999s < 60s
        assert!(engine
            .evaluate_event_at(&high(134_999, 93.0), 134_999, 600)
            .is_empty());
        // t = 135_000 -> sustained 60s! FIRES!
        let fired = engine.evaluate_event_at(&high(135_000, 96.5), 135_000, 600);
        assert_eq!(fired.len(), 1);
        assert_eq!(fired[0].body, "96.5%");

        // t = 200_000 -> within 300s cooldown -> suppressed
        assert!(engine
            .evaluate_event_at(&high(200_000, 99.0), 200_000, 600)
            .is_empty());

        // Global mute suppresses firing even after cooldown elapsed (t = 500_000)
        engine
            .update_settings(&NotificationSettings {
                notifications_muted: true,
                quiet_hours: None,
                auto_routing_paused: false,
                ..NotificationSettings::default()
            })
            .expect("mute");
        assert!(engine
            .evaluate_event_at(&high(500_000, 98.0), 500_000, 600)
            .is_empty());

        // Quiet hours (23:00 - 08:00 overnight) suppresses at 23:30 (1410) & 02:00 (120), allows at 09:00 (540)
        engine
            .update_settings(&NotificationSettings {
                notifications_muted: false,
                quiet_hours: Some(QuietHoursConfig {
                    enabled: true,
                    start_hhmm: "23:00".into(),
                    end_hhmm: "08:00".into(),
                }),
                auto_routing_paused: false,
                ..NotificationSettings::default()
            })
            .expect("quiet hours");
        assert!(engine
            .evaluate_event_at(&high(510_000, 98.0), 510_000, 23 * 60 + 30)
            .is_empty());
        assert!(engine
            .evaluate_event_at(&high(520_000, 98.0), 520_000, 2 * 60)
            .is_empty());
        let after_quiet = engine.evaluate_event_at(&high(530_000, 98.5), 530_000, 9 * 60);
        assert_eq!(after_quiet.len(), 1);
    }

    // Reopen DB from disk -> rules, settings, cooldown last_fired_at, and history persist!
    let reopened_store = StateStore::open_file(&db_path).expect("reopen sqlite");
    let reopened_engine = NotificationRuleEngine::new(reopened_store);
    let rules = reopened_engine.list_rules().expect("rules");
    assert_eq!(rules.len(), 1);
    assert_eq!(rules[0].id, rule_id);
    let settings = reopened_engine.get_settings().expect("settings");
    assert!(settings.quiet_hours.as_ref().is_some_and(|q| q.enabled));

    let history = reopened_engine.list_history(50).expect("history");
    assert_eq!(history.len(), 2);
    assert!(!history[0].read);
    assert_eq!(
        reopened_engine
            .mark_history_read(Some(&history[0].id))
            .expect("mark one"),
        1
    );
    assert_eq!(
        reopened_engine.mark_history_read(None).expect("mark all"),
        1
    );

    // Ring retention caps history at MAX_NOTIFICATION_HISTORY (100)
    for i in 0..(MAX_NOTIFICATION_HISTORY + 15) {
        let mut r = rules[0].clone();
        r.name = format!("Test {i}");
        let _ = reopened_engine.test_fire_rule(&r, None).expect("test fire");
    }
    let capped = reopened_engine
        .list_history(MAX_NOTIFICATION_HISTORY + 20)
        .expect("list capped");
    assert_eq!(capped.len(), MAX_NOTIFICATION_HISTORY);
    assert_eq!(
        reopened_engine.clear_history().expect("clear history"),
        MAX_NOTIFICATION_HISTORY
    );
    assert!(reopened_engine.list_history(10).expect("empty").is_empty());

    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn push_and_pull_sources_trigger_notification_engine_even_when_window_hidden() {
    use hub_contracts::desktop::EdgeDirection;
    use hub_contracts::notifications::{
        ConditionMatchMode, ConditionOperator, NotificationActions, NotificationCondition,
        NotificationRule, OsNotificationAction,
    };

    let (mock_listener, mock_addr) = bind_local_listener(0).await.expect("bind mock");
    let mock_app = Router::new().route(
        "/health",
        get(|| async { Json(json!({ "status": "degraded", "errors": 3 })) }),
    );
    tokio::spawn(async move {
        let _ = axum::serve(mock_listener, mock_app).await;
    });

    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store, proxy);
    bus.set_window_hidden(true);

    let mut trigger_rx = bus.notifications().subscribe_triggers();

    // 1. Push rule
    bus.notifications()
        .save_rule(&NotificationRule {
            id: String::new(),
            name: "CI Failure".into(),
            enabled: true,
            topic: "ci.build".into(),
            match_mode: ConditionMatchMode::All,
            conditions: vec![NotificationCondition {
                path: "status".into(),
                op: ConditionOperator::Eq,
                value: Some(json!("failed")),
            }],
            for_sec: 0,
            cooldown_sec: 300,
            dedup_key_template: None,
            dedup_ttl_sec: 0,
            actions: NotificationActions {
                os_notification: Some(OsNotificationAction {
                    enabled: true,
                    title: "Build Failed".into(),
                    body: "Branch {{branch}} failed".into(),
                }),
                highlight_widget_id: Some("com.pulsehub.webhook-alerts".into()),
                summon_edge: Some(EdgeDirection::Left),
                route_to_acp_session: None,
                webhook_target_ids: Vec::new(),
            },
            source_widget_id: None,
            created_at: 0,
            updated_at: 0,
        })
        .expect("save push rule");

    // 2. Pull (http_poll) rule
    bus.notifications()
        .save_rule(&NotificationRule {
            id: String::new(),
            name: "Service Degraded".into(),
            enabled: true,
            topic: "svc.health".into(),
            match_mode: ConditionMatchMode::All,
            conditions: vec![NotificationCondition {
                path: "status".into(),
                op: ConditionOperator::Eq,
                value: Some(json!("degraded")),
            }],
            for_sec: 0,
            cooldown_sec: 300,
            dedup_key_template: None,
            dedup_ttl_sec: 0,
            actions: NotificationActions {
                os_notification: Some(OsNotificationAction {
                    enabled: true,
                    title: "Service Degraded".into(),
                    body: "Errors: {{errors}}".into(),
                }),
                highlight_widget_id: None,
                summon_edge: None,
                route_to_acp_session: None,
                webhook_target_ids: Vec::new(),
            },
            source_widget_id: None,
            created_at: 0,
            updated_at: 0,
        })
        .expect("save pull rule");

    // Trigger HTTP Push while hidden
    let (bus_listener, bus_addr) = bind_local_listener(0).await.expect("bind bus");
    let app = build_bus_router(BusServerState {
        bus: bus.clone(),
        bearer_token: "ntf-tok".into(),
    });
    tokio::spawn(async move {
        let _ = axum::serve(bus_listener, app).await;
    });
    reqwest::Client::new()
        .post(format!("http://{bus_addr}/api/v1/push/ci.build"))
        .bearer_auth("ntf-tok")
        .json(&json!({ "status": "failed", "branch": "main" }))
        .send()
        .await
        .expect("push");

    let push_trigger = timeout(Duration::from_secs(2), trigger_rx.recv())
        .await
        .expect("push trigger timeout")
        .expect("push trigger recv");
    assert_eq!(push_trigger.title, "Build Failed");
    assert_eq!(push_trigger.body, "Branch main failed");
    assert_eq!(push_trigger.summon_edge, Some(EdgeDirection::Left));

    // Trigger Pull (http_poll) while hidden
    let pkg = WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: "com.pulsehub.pull-notif-test".into(),
            name: "Pull Notif".into(),
            version: "0.1.0".into(),
            author: "test".into(),
            renderer: RendererKind::Schema,
            default_size: WidgetSize { w: 240, h: 140 },
            topics: vec!["svc.health".into()],
            sources: vec![DataSourceSpec {
                id: "svc".into(),
                source_type: "http_poll".into(),
                url: format!("http://{mock_addr}/health"),
                method: "GET".into(),
                interval_sec: IntervalSpec::Seconds(1),
                topic: "svc.health".into(),
                priority: Some("high".into()),
                ..DataSourceSpec::default()
            }],
            resolvers: vec![],
            permissions: WidgetPermissions {
                network: vec![mock_addr.to_string()],
                commands: vec![],
                resolvers: vec![],
            },
            config_schema: json!({}),
            actions: vec![],
            notification_presets: vec![],
            i18n: None,
            allow_ai_read: true,
            default_pinned: false,
            artifact: None,
        },
        logic_js: None,
        view_js: "export function render() { return false; }".into(),
        view_html: None,
    };
    bus.schedule_widget_sources(&pkg).expect("schedule pull");

    let pull_trigger = timeout(Duration::from_secs(3), trigger_rx.recv())
        .await
        .expect("pull trigger timeout")
        .expect("pull trigger recv");
    assert_eq!(pull_trigger.title, "Service Degraded");
    assert_eq!(pull_trigger.body, "Errors: 3");
    bus.stop_widget_sources(&pkg.manifest.id);

    // Async wall-clock sustained forSec rule fires automatically when deadline expires without clearing
    bus.notifications()
        .save_rule(&NotificationRule {
            id: String::new(),
            name: "Async Sustained".into(),
            enabled: true,
            topic: "async.test".into(),
            match_mode: ConditionMatchMode::All,
            conditions: vec![NotificationCondition {
                path: "waiting".into(),
                op: ConditionOperator::Gt,
                value: Some(json!(0)),
            }],
            for_sec: 1,
            cooldown_sec: 300,
            dedup_key_template: None,
            dedup_ttl_sec: 0,
            actions: NotificationActions {
                os_notification: Some(OsNotificationAction {
                    enabled: true,
                    title: "Async Waiting".into(),
                    body: "Waiting={{waiting}}".into(),
                }),
                highlight_widget_id: None,
                summon_edge: None,
                route_to_acp_session: None,
                webhook_target_ids: Vec::new(),
            },
            source_widget_id: None,
            created_at: 0,
            updated_at: 0,
        })
        .expect("save async rule");
    bus.publish("async.test", json!({ "waiting": 2 }), "push:test");
    let async_trigger = timeout(Duration::from_secs(3), trigger_rx.recv())
        .await
        .expect("async forSec timer timeout")
        .expect("async forSec trigger");
    assert_eq!(async_trigger.title, "Async Waiting");
    assert_eq!(async_trigger.body, "Waiting=2");

    // 3. system_metrics + local_command + WebSocket notification.fired delivery
    use futures_util::StreamExt;
    use tokio_tungstenite::{connect_async, tungstenite::Message as WsMsg};

    bus.notifications()
        .save_rule(&NotificationRule {
            id: String::new(),
            name: "Sys Metrics Rule".into(),
            enabled: true,
            topic: "sys.notif".into(),
            match_mode: ConditionMatchMode::All,
            conditions: vec![NotificationCondition {
                path: "cpuPercent".into(),
                op: ConditionOperator::Gte,
                value: Some(json!(0)),
            }],
            for_sec: 0,
            cooldown_sec: 300,
            dedup_key_template: None,
            dedup_ttl_sec: 0,
            actions: NotificationActions {
                os_notification: Some(OsNotificationAction {
                    enabled: true,
                    title: "Sys OK".into(),
                    body: "CPU {{cpuPercent}}%".into(),
                }),
                highlight_widget_id: None,
                summon_edge: None,
                route_to_acp_session: None,
                webhook_target_ids: Vec::new(),
            },
            source_widget_id: None,
            created_at: 0,
            updated_at: 0,
        })
        .expect("save sys rule");
    bus.notifications()
        .save_rule(&NotificationRule {
            id: String::new(),
            name: "Local Cmd Rule".into(),
            enabled: true,
            topic: "cmd.notif".into(),
            match_mode: ConditionMatchMode::All,
            conditions: vec![NotificationCondition {
                path: "stdout".into(),
                op: ConditionOperator::Contains,
                value: Some(json!("git")),
            }],
            for_sec: 0,
            cooldown_sec: 300,
            dedup_key_template: None,
            dedup_ttl_sec: 0,
            actions: NotificationActions {
                os_notification: Some(OsNotificationAction {
                    enabled: true,
                    title: "Cmd Output".into(),
                    body: "{{stdout}}".into(),
                }),
                highlight_widget_id: None,
                summon_edge: None,
                route_to_acp_session: None,
                webhook_target_ids: Vec::new(),
            },
            source_widget_id: None,
            created_at: 0,
            updated_at: 0,
        })
        .expect("save cmd rule");

    let (mut ws_stream, _) = connect_async(format!("ws://{bus_addr}/api/v1/ws?token=ntf-tok"))
        .await
        .expect("connect ws");

    let sys_cmd_pkg = WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: "com.pulsehub.sys-cmd-notif".into(),
            name: "Sys & Cmd Notif".into(),
            version: "0.1.0".into(),
            author: "test".into(),
            renderer: RendererKind::Schema,
            default_size: WidgetSize { w: 240, h: 140 },
            topics: vec!["sys.notif".into(), "cmd.notif".into()],
            sources: vec![
                DataSourceSpec {
                    id: "sys".into(),
                    source_type: "system_metrics".into(),
                    url: String::new(),
                    method: "GET".into(),
                    interval_sec: IntervalSpec::Seconds(1),
                    topic: "sys.notif".into(),
                    metrics: vec!["cpu".into()],
                    priority: Some("high".into()),
                    ..DataSourceSpec::default()
                },
                DataSourceSpec {
                    id: "cmd".into(),
                    source_type: "local_command".into(),
                    url: String::new(),
                    method: "GET".into(),
                    interval_sec: IntervalSpec::Seconds(1),
                    topic: "cmd.notif".into(),
                    command: Some("git".into()),
                    args: vec!["--version".into()],
                    priority: Some("high".into()),
                    ..DataSourceSpec::default()
                },
            ],
            resolvers: vec![],
            permissions: WidgetPermissions {
                network: vec![],
                commands: vec!["git".into()],
                resolvers: vec![],
            },
            config_schema: json!({}),
            actions: vec![],
            notification_presets: vec![],
            i18n: None,
            allow_ai_read: true,
            default_pinned: false,
            artifact: None,
        },
        logic_js: None,
        view_js: "export function render() { return false; }".into(),
        view_html: None,
    };
    bus.schedule_widget_sources(&sys_cmd_pkg)
        .expect("schedule sys+cmd");

    let mut seen_ws_rules = std::collections::HashSet::new();
    let ws_deadline = tokio::time::Instant::now() + Duration::from_secs(4);
    while seen_ws_rules.len() < 2 {
        let rem = ws_deadline.saturating_duration_since(tokio::time::Instant::now());
        let frame = timeout(rem, ws_stream.next())
            .await
            .expect("ws notification timeout")
            .expect("ws stream item")
            .expect("ws msg ok");
        if let WsMsg::Text(txt) = frame {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&txt) {
                if v.get("type").and_then(serde_json::Value::as_str) == Some("notification.fired") {
                    if let Some(name) = v
                        .pointer("/notification/ruleName")
                        .and_then(serde_json::Value::as_str)
                    {
                        seen_ws_rules.insert(name.to_string());
                    }
                }
            }
        }
    }
    assert!(seen_ws_rules.contains("Sys Metrics Rule"));
    assert!(seen_ws_rules.contains("Local Cmd Rule"));
    bus.stop_widget_sources(&sys_cmd_pkg.manifest.id);
}

#[test]
fn notification_dedup_persists_across_sqlite_reopen_and_coordinates_with_for_sec_and_cooldown() {
    use hub_contracts::bus::BusEvent;
    use hub_contracts::notifications::{
        ConditionMatchMode, ConditionOperator, NotificationActions, NotificationCondition,
        NotificationRule, RouteToAcpSessionAction,
    };

    let dir = std::env::temp_dir().join(format!("pulse-hub-dedup-persist-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("temp dir");
    let db_path = dir.join("dedup.sqlite");

    let rule_id: String;
    {
        let store = StateStore::open_file(&db_path).expect("open db");
        let engine = NotificationRuleEngine::new(store.clone());

        let rule = engine
            .save_rule(&NotificationRule {
                id: String::new(),
                name: "Incident Router".into(),
                enabled: true,
                topic: "ext.alert".into(),
                match_mode: ConditionMatchMode::All,
                conditions: vec![NotificationCondition {
                    path: "severity".into(),
                    op: ConditionOperator::Eq,
                    value: Some(json!("high")),
                }],
                for_sec: 10,
                cooldown_sec: 20,
                dedup_key_template: Some("{{item.id}}".into()),
                dedup_ttl_sec: 120,
                actions: NotificationActions {
                    route_to_acp_session: Some(RouteToAcpSessionAction {
                        enabled: true,
                        target_session_id: "sess-ops".into(),
                        prompt_template: "Inspect item {{item.id}} ({{severity}}): {{payload}}"
                            .into(),
                        ..Default::default()
                    }),
                    ..Default::default()
                },
                source_widget_id: Some("com.example.monitor".into()),
                created_at: 0,
                updated_at: 0,
            })
            .expect("save rule");
        rule_id = rule.id.clone();

        let evt = |id: &str, severity: &str, ts: i64| BusEvent {
            topic: "ext.alert".into(),
            payload: json!({
                "item": { "id": id },
                "severity": severity,
                "apiToken": "hidden-secret"
            }),
            ts,
            source: "push:http".into(),
        };

        // t = 1_000 -> arms 10s forSec window (does not dispatch yet)
        let (_, d0) = engine.evaluate_event_full(&evt("INC-42", "high", 1_000));
        assert!(d0.is_empty());

        // t = 11_000 -> 10s elapsed -> dispatches and persists dedup key for 120s
        let (t1, d1) = engine.evaluate_event_full(&evt("INC-42", "high", 11_000));
        assert!(t1.is_empty());
        assert_eq!(d1.len(), 1);
        assert_eq!(d1[0].dedup_key.as_deref(), Some("INC-42"));
        assert!(d1[0]
            .rendered_prompt
            .contains("Inspect item INC-42 (high):"));
        assert!(d1[0].rendered_prompt.contains("[REDACTED]"));

        // t = 15_000 -> different dedup key within 20s cooldown -> blocked by cooldown (no dedup_skipped log)
        let (_, d2) = engine.evaluate_event_full(&evt("INC-99", "high", 15_000));
        assert!(d2.is_empty());
    }

    // Reopen database cleanly (simulating app restart)
    {
        let store = StateStore::open_file(&db_path).expect("reopen db");
        let engine = NotificationRuleEngine::new(store.clone());

        let evt = |id: &str, severity: &str, ts: i64| BusEvent {
            topic: "ext.alert".into(),
            payload: json!({ "item": { "id": id }, "severity": severity }),
            ts,
            source: "push:http".into(),
        };

        // t = 50_000 (39s after t=11s; cooldown 20s passed, TTL 120s still active for INC-42) -> arms 10s forSec then dedup skips
        let (_, arm_dup) = engine.evaluate_event_full(&evt("INC-42", "high", 50_000));
        assert!(arm_dup.is_empty());
        let (_, d_dup) = engine.evaluate_event_full(&evt("INC-42", "high", 60_000));
        assert!(d_dup.is_empty());
        let hist = engine.list_acp_routing_history(10).expect("history");
        assert_eq!(
            hist[0].status,
            hub_contracts::notifications::AcpRouteStatus::DedupSkipped
        );
        assert_eq!(hist[0].rule_id, rule_id);
        assert_eq!(hist[0].dedup_key.as_deref(), Some("INC-42"));

        // Condition clears at 60_500 -> resets forSec window, then INC-99 (never consumed earlier) waits 10s forSec & fires at 71_000
        let (_, _clear) = engine.evaluate_event_full(&evt("INC-99", "low", 60_500));
        let (_, arm_other) = engine.evaluate_event_full(&evt("INC-99", "high", 61_000));
        assert!(arm_other.is_empty());
        let (_, d_other) = engine.evaluate_event_full(&evt("INC-99", "high", 71_000));
        assert_eq!(d_other.len(), 1);
        assert_eq!(d_other[0].dedup_key.as_deref(), Some("INC-99"));

        // Clear condition then re-arm past INC-42 TTL (11_000 + 120_000 = 131_000) -> INC-42 re-triggers!
        let (_, _clear2) = engine.evaluate_event_full(&evt("INC-42", "low", 131_500));
        let (_, arm_expired) = engine.evaluate_event_full(&evt("INC-42", "high", 132_000));
        assert!(arm_expired.is_empty());
        let (_, d_retrigger) = engine.evaluate_event_full(&evt("INC-42", "high", 142_000));
        assert_eq!(d_retrigger.len(), 1);
        assert_eq!(d_retrigger[0].dedup_key.as_deref(), Some("INC-42"));
    }

    let _ = std::fs::remove_dir_all(&dir);
}
