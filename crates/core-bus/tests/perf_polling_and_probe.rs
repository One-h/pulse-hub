use core_bus::agent_monitor::collect_process_snapshot_with;
use core_bus::{EventBus, MemorySecretResolver, NetworkProxy, SystemMetricsSampler};
use hub_contracts::canvas::{CanvasLayoutItem, DEFAULT_CANVAS_ID};
use hub_contracts::notifications::{
    ConditionMatchMode, NotificationActions, NotificationRule, RouteToAcpSessionAction,
};
use hub_store::StateStore;
use serde_json::json;
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::Duration;
use sysinfo::{Pid, System};
use tokio::time::timeout;
use widget_pkg::{
    DataSourceSpec, IntervalSpec, RendererKind, WidgetManifest, WidgetPackage, WidgetPermissions,
    WidgetSize,
};

fn in_memory_bus() -> (StateStore, EventBus) {
    let store = StateStore::open_in_memory().expect("in-memory sqlite");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    (store, bus)
}

fn make_layout(canvas_id: &str, widget_id: &str, visible: bool) -> CanvasLayoutItem {
    CanvasLayoutItem {
        canvas_id: canvas_id.into(),
        widget_id: widget_id.into(),
        x: 0.0,
        y: 0.0,
        w: 320,
        h: 180,
        visible,
        z_index: 1,
        pinned: false,
    }
}

fn make_sys_widget(id: &str, topic: &str, interval_sec: u64, metrics: &[&str]) -> WidgetPackage {
    WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: id.into(),
            name: id.into(),
            version: "0.1.0".into(),
            author: "test".into(),
            renderer: RendererKind::CanvasWorker,
            default_size: WidgetSize { w: 320, h: 180 },
            topics: vec![topic.into()],
            sources: vec![DataSourceSpec {
                id: "sys".into(),
                source_type: "system_metrics".into(),
                method: "GET".into(),
                interval_sec: IntervalSpec::Seconds(interval_sec),
                topic: topic.into(),
                metrics: metrics.iter().map(|s| (*s).to_string()).collect(),
                priority: Some("high".into()),
                ..DataSourceSpec::default()
            }],
            resolvers: vec![],
            permissions: WidgetPermissions::default(),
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
    }
}

fn make_local_cmd_widget(id: &str, topic: &str, interval_sec: u64) -> WidgetPackage {
    WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: id.into(),
            name: id.into(),
            version: "0.1.0".into(),
            author: "test".into(),
            renderer: RendererKind::Schema,
            default_size: WidgetSize { w: 320, h: 180 },
            topics: vec![topic.into()],
            sources: vec![DataSourceSpec {
                id: "cmd".into(),
                source_type: "local_command".into(),
                method: "GET".into(),
                interval_sec: IntervalSpec::Seconds(interval_sec),
                topic: topic.into(),
                command: Some("git".into()),
                args: vec!["--version".into()],
                priority: Some("high".into()),
                ..DataSourceSpec::default()
            }],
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
    }
}

fn make_rule(id: &str, topic: &str, enabled: bool, acp_target: Option<&str>) -> NotificationRule {
    NotificationRule {
        id: id.into(),
        name: id.into(),
        enabled,
        topic: topic.into(),
        match_mode: ConditionMatchMode::All,
        conditions: vec![],
        for_sec: 0,
        cooldown_sec: 0,
        dedup_key_template: None,
        dedup_ttl_sec: 0,
        actions: NotificationActions {
            route_to_acp_session: acp_target.map(|sid| RouteToAcpSessionAction {
                enabled: true,
                target_session_id: sid.into(),
                prompt_template: "handle".into(),
                ..Default::default()
            }),
            ..NotificationActions::default()
        },
        source_widget_id: None,
        created_at: 0,
        updated_at: 0,
    }
}

#[test]
fn agent_monitor_persistent_system_detects_new_and_exited_processes() {
    let mut sys = System::new();
    let self_pid = std::process::id();

    let snap_before = collect_process_snapshot_with(&mut sys);
    assert!(
        snap_before.live_pids.contains(&self_pid),
        "baseline snapshot should contain current test process"
    );

    #[cfg(unix)]
    let mut child = Command::new("sleep")
        .arg("30")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn sleep child");
    #[cfg(windows)]
    let mut child = Command::new("ping")
        .args(["-n", "30", "127.0.0.1"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn ping child");

    let child_pid = child.id();
    let snap_with_child = collect_process_snapshot_with(&mut sys);
    assert!(
        snap_with_child.live_pids.contains(&child_pid),
        "persistent System must detect newly spawned PID {child_pid}"
    );
    assert!(
        snap_with_child.live_pids.contains(&self_pid),
        "persistent System must retain resident PID {self_pid}"
    );
    assert!(
        sys.process(Pid::from_u32(child_pid)).is_some(),
        "new PID should be tracked in persistent System"
    );
    assert!(
        sys.process(Pid::from_u32(child_pid))
            .and_then(|p| p.exe())
            .is_some(),
        "new PID should have exe populated even with UpdateKind::OnlyIfNotSet"
    );

    let _ = child.kill();
    let _ = child.wait();

    let snap_after_exit = collect_process_snapshot_with(&mut sys);
    assert!(
        !snap_after_exit.live_pids.contains(&child_pid),
        "exited PID {child_pid} must disappear from snapshot"
    );
    assert!(
        sys.process(Pid::from_u32(child_pid)).is_none(),
        "remove_dead_processes=true must evict exited PID {child_pid} from System"
    );

    // EventBus path reuses its internal persistent System across repeated calls.
    let (_store, bus) = in_memory_bus();
    let s1 = bus.collect_agent_monitor_snapshot(&[], Some(60));
    let s2 = bus.collect_agent_monitor_snapshot(&[], Some(60));
    assert!(s2.updated_at >= s1.updated_at);
}

#[tokio::test]
async fn shared_system_metrics_sampler_coalesces_concurrent_reads_within_ttl() {
    let sampler = Arc::new(SystemMetricsSampler::with_ttl(Duration::from_millis(800)));

    let (r1, r2, r3, r4, r5, r6) = tokio::join!(
        sampler.sample(true, true),
        sampler.sample(true, true),
        sampler.sample(true, true),
        sampler.sample(true, false),
        sampler.sample(false, true),
        sampler.sample(true, true),
    );

    assert_eq!(
        sampler.refresh_count(),
        1,
        "concurrent reads within cache window must trigger exactly one underlying refresh"
    );
    assert_eq!(r1.cpu, r2.cpu);
    assert_eq!(r1.cpu, r4.cpu);
    assert_eq!(r1.memory, r3.memory);
    assert_eq!(r1.memory, r5.memory);
    assert_eq!(r1, r6);
    assert!(r1.memory.is_some_and(|m| m.total_mb > 0));
    assert!(r4.memory.is_none());
    assert!(r5.cpu.is_none());

    // Subsequent read inside TTL reuses snapshot without refreshing.
    let r7 = sampler.sample(true, true).await;
    assert_eq!(sampler.refresh_count(), 1);
    assert_eq!(r7, r1);

    // Once TTL expires, the next read refreshes exactly once.
    tokio::time::sleep(Duration::from_millis(850)).await;
    let _r8 = sampler.sample(true, true).await;
    assert_eq!(sampler.refresh_count(), 2);
}

#[tokio::test]
async fn multiple_system_metrics_sources_share_event_bus_sampler() {
    let (store, bus) = in_memory_bus();
    let mut rx = bus.subscribe();

    let w1 = make_sys_widget("com.test.sys-a", "sys.a", 10, &["cpu", "memory"]);
    let w2 = make_sys_widget("com.test.sys-b", "sys.b", 10, &["cpu"]);
    let w3 = make_sys_widget("com.test.sys-c", "sys.c", 10, &["memory"]);

    for pkg in [&w1, &w2, &w3] {
        store.upsert_widget(pkg, 1000).expect("upsert widget");
        store
            .upsert_layout(&make_layout(DEFAULT_CANVAS_ID, &pkg.manifest.id, true))
            .expect("upsert visible layout");
    }

    for pkg in [&w1, &w2, &w3] {
        bus.schedule_widget_sources(pkg).expect("schedule source");
    }

    let mut seen = std::collections::HashSet::new();
    timeout(Duration::from_secs(4), async {
        while seen.len() < 3 {
            let evt = rx.recv().await.expect("bus recv");
            if matches!(evt.topic.as_str(), "sys.a" | "sys.b" | "sys.c") {
                seen.insert(evt.topic);
            }
        }
    })
    .await
    .expect("all three system_metrics widgets should emit");

    assert_eq!(
        bus.system_metrics_refresh_count(),
        1,
        "three concurrent system_metrics widgets must share one underlying refresh inside 1s window"
    );

    for pkg in [&w1, &w2, &w3] {
        bus.stop_widget_sources(&pkg.manifest.id);
    }
}

#[tokio::test]
async fn scheduling_keeps_background_visible_and_rule_subscribed_cards_and_pauses_hidden_unreferenced(
) {
    let (store, bus) = in_memory_bus();
    store
        .create_canvas("ops", "Ops")
        .expect("create ops canvas");
    let mut rx = bus.subscribe();

    // 1. Background canvas card: hidden on `default`, visible on `ops` -> MUST stay scheduled.
    let bg_card = make_sys_widget("com.test.bg-visible", "bg.metrics", 10, &["memory"]);
    store.upsert_widget(&bg_card, 1000).expect("upsert bg");
    store
        .upsert_layout(&make_layout(DEFAULT_CANVAS_ID, &bg_card.manifest.id, false))
        .expect("default hidden");
    store
        .upsert_layout(&make_layout("ops", &bg_card.manifest.id, true))
        .expect("ops visible");

    // 2. Hidden card with enabled notification/ACP routing rule (wildcard match) -> MUST stay scheduled.
    let rule_card = make_sys_widget("com.test.rule-watched", "alerts.prod", 10, &["memory"]);
    store
        .upsert_widget(&rule_card, 1000)
        .expect("upsert rule card");
    store
        .upsert_layout(&make_layout(
            DEFAULT_CANVAS_ID,
            &rule_card.manifest.id,
            false,
        ))
        .expect("rule card hidden");
    let route_rule = make_rule("rule-acp-alerts", "alerts.*", true, Some("acp-session-1"));
    bus.notifications()
        .save_rule(&route_rule)
        .expect("save enabled wildcard rule");

    // 3. Hidden card with NO enabled rule (only a disabled rule) -> MUST NOT schedule.
    let hidden_cmd = make_local_cmd_widget("com.test.hidden-git", "dev.hidden.git", 10);
    store
        .upsert_widget(&hidden_cmd, 1000)
        .expect("upsert hidden cmd");
    store
        .upsert_layout(&make_layout(
            DEFAULT_CANVAS_ID,
            &hidden_cmd.manifest.id,
            false,
        ))
        .expect("hidden cmd layout");
    let disabled_rule = make_rule("rule-disabled-git", "dev.hidden.git", false, None);
    bus.notifications()
        .save_rule(&disabled_rule)
        .expect("save disabled rule");

    assert!(bus
        .should_schedule_widget_sources(&bg_card.manifest.id, &bg_card)
        .expect("check bg"));
    assert!(bus
        .should_schedule_widget_sources(&rule_card.manifest.id, &rule_card)
        .expect("check rule card"));
    assert!(!bus
        .should_schedule_widget_sources(&hidden_cmd.manifest.id, &hidden_cmd)
        .expect("check hidden cmd"));

    bus.schedule_widget_sources(&bg_card).expect("schedule bg");
    bus.schedule_widget_sources(&rule_card)
        .expect("schedule rule card");
    bus.schedule_widget_sources(&hidden_cmd)
        .expect("schedule hidden cmd skips");

    assert_eq!(bus.active_source_task_count(&bg_card.manifest.id), 1);
    assert_eq!(bus.active_source_task_count(&rule_card.manifest.id), 1);
    assert_eq!(bus.active_source_task_count(&hidden_cmd.manifest.id), 0);

    // Wait briefly and confirm bg + rule cards emit while hidden local_command emits nothing.
    let mut seen = std::collections::HashSet::new();
    let deadline = tokio::time::Instant::now() + Duration::from_millis(600);
    while tokio::time::Instant::now() < deadline {
        let rem = deadline.saturating_duration_since(tokio::time::Instant::now());
        match timeout(rem, rx.recv()).await {
            Ok(Ok(evt)) => {
                seen.insert(evt.topic);
            }
            _ => break,
        }
    }
    assert!(seen.contains("bg.metrics"));
    assert!(seen.contains("alerts.prod"));
    assert!(
        !seen.contains("dev.hidden.git"),
        "hidden unreferenced local_command must not spawn or emit"
    );

    // Switching hidden card back to visible=true immediately resumes scheduling and emits.
    store
        .upsert_layout(&make_layout(
            DEFAULT_CANVAS_ID,
            &hidden_cmd.manifest.id,
            true,
        ))
        .expect("unhide cmd");
    bus.sync_widget_sources(&hidden_cmd)
        .expect("sync unhidden cmd");
    assert_eq!(bus.active_source_task_count(&hidden_cmd.manifest.id), 1);

    let cmd_evt = timeout(Duration::from_secs(3), async {
        loop {
            let evt = rx.recv().await.expect("bus recv");
            if evt.topic == "dev.hidden.git" {
                return evt;
            }
        }
    })
    .await
    .expect("unhidden local_command should resume and emit");
    assert_eq!(cmd_evt.payload["exitCode"], 0);

    // Hiding again stops scheduling immediately.
    store
        .upsert_layout(&make_layout(
            DEFAULT_CANVAS_ID,
            &hidden_cmd.manifest.id,
            false,
        ))
        .expect("re-hide cmd");
    bus.sync_widget_sources(&hidden_cmd)
        .expect("sync re-hidden cmd");
    assert_eq!(bus.active_source_task_count(&hidden_cmd.manifest.id), 0);

    // Enabling rule wakes hidden card; disabling rule pauses it again without touching bg_card.
    bus.notifications()
        .set_rule_enabled("rule-disabled-git", true)
        .expect("enable rule");
    bus.sync_widget_sources_for_rule_patterns(&["dev.hidden.git".into()])
        .expect("sync enabled rule");
    assert_eq!(bus.active_source_task_count(&hidden_cmd.manifest.id), 1);
    assert_eq!(bus.active_source_task_count(&bg_card.manifest.id), 1);

    bus.notifications()
        .set_rule_enabled("rule-disabled-git", false)
        .expect("disable rule");
    bus.sync_widget_sources_for_rule_patterns(&["dev.hidden.git".into()])
        .expect("sync disabled rule");
    assert_eq!(bus.active_source_task_count(&hidden_cmd.manifest.id), 0);
    assert_eq!(bus.active_source_task_count(&bg_card.manifest.id), 1);

    bus.stop_widget_sources(&bg_card.manifest.id);
    bus.stop_widget_sources(&rule_card.manifest.id);
}
