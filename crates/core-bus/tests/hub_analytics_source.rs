use core_bus::*;
use hub_contracts::acp::{
    AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus, AcpTimelineEntry,
    AcpTimelineMessageKind,
};
use hub_contracts::artifact::ArtifactLiveStatus;
use hub_contracts::artifact::WidgetArtifactKind;
use hub_contracts::canvas::CanvasLayoutItem;
use hub_contracts::events::HUB_ANALYTICS_DEFAULT_TOPIC;
use hub_contracts::hitl::{
    HitlAskCard, HitlAskResult, HitlAskStatus, HitlResponseSpec, HitlUrgency,
};
use hub_contracts::notifications::{AcpRouteStatus, AcpRoutingHistoryEntry};
use hub_store::{HubAnalyticsQuery, HubAnalyticsSummary, StateStore};
use serde_json::json;
use std::sync::Arc;
use tokio::time::{timeout, Duration};
use widget_pkg::{
    DataSourceSpec, IntervalSpec, RendererKind, WidgetArtifactMeta, WidgetManifest, WidgetPackage,
    WidgetPermissions, WidgetSize, WindowSpec,
};

const HOUR_MS: i64 = 3_600_000;
const DAY_MS: i64 = 86_400_000;

fn make_session(
    session_id: &str,
    canvas_id: &str,
    engine: &str,
    status: AcpSessionStatus,
    created_at: i64,
    updated_at: i64,
) -> AcpSessionCardRecord {
    AcpSessionCardRecord {
        session_id: session_id.into(),
        canvas_id: canvas_id.into(),
        title: format!("Session {session_id}"),
        engine: engine.into(),
        command: None,
        args: vec![],
        cwd: "/tmp/workspace".into(),
        remote_session_id: None,
        model: None,
        system_prompt: Some("TOP_SECRET_SYSTEM_PROMPT_DO_NOT_LEAK".into()),
        parent_session_id: None,
        archived: false,
        x: 60.0,
        y: 80.0,
        w: 360,
        h: 440,
        visible: true,
        z_index: 1,
        pinned: false,
        status,
        last_error: Some("raw error with Bearer sk-secret-token-1234567890".into()),
        model_id: None,
        available_models: vec![],
        model_switch_supported: true,
        thought_level: None,
        available_thought_levels: vec![],
        thought_level_switch_supported: false,
        permission_mode: AcpPermissionMode::Ask,
        auto_deliver_artifacts: false,
        observer_paused: false,
        prompt_capabilities: None,
        timeline: vec![],
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at: None,
        created_at,
        updated_at,
    }
}

fn make_msg_entry(seq: u64, kind: AcpTimelineMessageKind, ts: i64, text: &str) -> AcpTimelineEntry {
    AcpTimelineEntry {
        id: format!("item-{seq}-{ts}"),
        seq,
        kind,
        text: Some(text.to_string()),
        tool_call_id: None,
        title: None,
        status: None,
        tool_kind: None,
        detail: Some("PRIVATE_TOOL_DETAIL_SHOULD_NEVER_APPEAR".into()),
        raw_input: None,
        raw_output: Some(json!({ "stdout": "SECRET_STDOUT_PAYLOAD_999" })),
        locations: vec!["/Users/alice/.ssh/id_rsa".into()],
        request_id: None,
        options: vec![],
        decision: None,
        error_summary: None,
        prompt_id: None,
        source: None,
        attachments: vec![],
        ts,
    }
}

fn make_tool_entry(
    seq: u64,
    ts: i64,
    title: &str,
    tool_kind: &str,
    status: &str,
    raw_input: Option<serde_json::Value>,
) -> AcpTimelineEntry {
    AcpTimelineEntry {
        id: format!("item-{seq}-{ts}"),
        seq,
        kind: AcpTimelineMessageKind::Tool,
        text: None,
        tool_call_id: Some(format!("tc-{seq}")),
        title: Some(title.to_string()),
        status: Some(status.to_string()),
        tool_kind: Some(tool_kind.to_string()),
        detail: Some("PRIVATE_TOOL_DETAIL_SHOULD_NEVER_APPEAR".into()),
        raw_input,
        raw_output: Some(json!({ "stdout": "SECRET_STDOUT_PAYLOAD_999" })),
        locations: vec!["/Users/alice/.ssh/id_rsa".into()],
        request_id: None,
        options: vec![],
        decision: None,
        error_summary: None,
        prompt_id: None,
        source: None,
        attachments: vec![],
        ts,
    }
}

fn make_artifact_widget(
    artifact_id: &str,
    kind: WidgetArtifactKind,
    source_session_id: Option<&str>,
) -> WidgetPackage {
    let widget_id = format!("com.pulsehub.artifact.{artifact_id}");
    WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: widget_id,
            name: format!("Artifact {artifact_id}"),
            version: "0.1.0".into(),
            author: "agent:test".into(),
            renderer: RendererKind::Schema,
            default_size: WidgetSize { w: 400, h: 300 },
            topics: vec![],
            sources: vec![],
            resolvers: vec![],
            permissions: WidgetPermissions {
                network: vec![],
                commands: vec![],
                resolvers: vec![],
            },
            config_schema: json!({}),
            actions: vec![],
            notification_presets: vec![],
            i18n: None,
            allow_ai_read: true,
            default_pinned: false,
            artifact: Some(WidgetArtifactMeta {
                kind,
                source_session_id: source_session_id.map(str::to_string),
                artifact_id: artifact_id.into(),
                version: 1,
                source_url: None,
                source_path: None,
                source_mtime_ms: None,
                source_hash: None,
                source_managed: None,
                live_proposal: None,
                live_status: ArtifactLiveStatus::Static,
                archived_at: None,
                archived_from_canvas_id: None,
                schedule_id: None,
                series_key: None,
            }),
        },
        logic_js: None,
        view_js: "export function render() { return false; }".into(),
        view_html: None,
    }
}

#[test]
fn empty_database_returns_valid_zero_summary_without_nan_or_panic() {
    let store = StateStore::open_in_memory().expect("mem store");
    let now_ms = 1_760_000_000_000i64;
    let summary = store
        .query_hub_analytics(&HubAnalyticsQuery::default_window(now_ms))
        .expect("empty query");

    assert_eq!(summary.overview.active_sessions, 0);
    assert_eq!(summary.overview.error_sessions, 0);
    assert_eq!(summary.overview.total_turns, 0);
    assert_eq!(summary.overview.user_turns, 0);
    assert_eq!(summary.overview.assistant_turns, 0);
    assert_eq!(summary.overview.tool_calls, 0);
    assert_eq!(summary.overview.tool_failures, 0);
    assert_eq!(summary.overview.tool_error_rate, 0.0);
    assert_eq!(summary.overview.artifacts_total, 0);
    assert_eq!(summary.overview.routes_total, 0);
    assert_eq!(summary.overview.route_success_rate, 0.0);
    assert_eq!(summary.overview.hitl_total, 0);
    assert_eq!(summary.overview.hitl_resolved_rate, 0.0);
    assert_eq!(summary.overview.hitl_median_wait_ms, 0);
    assert_eq!(summary.overview.hitl_wait_samples, 0);

    assert_eq!(summary.window.window_hours, 168);
    assert_eq!(summary.window.preset, "7d");
    assert_eq!(summary.window.granularity, "day");
    assert_eq!(summary.window.canvas_id, None);
    assert_eq!(summary.daily_trend.len(), 7);
    assert!(summary
        .daily_trend
        .iter()
        .all(|b| b.turns == 0 && b.artifacts == 0));
    assert!(summary.by_engine.is_empty());
    assert!(summary.top_rules.is_empty());
    assert!(summary.top_tools.is_empty());
    assert_eq!(summary.generated_at, now_ms);

    let json_text = serde_json::to_string(&summary).expect("serialize summary");
    assert!(!json_text.contains("NaN"));
    assert!(!json_text.contains("Infinity"));
}

#[test]
fn aggregates_across_windows_canvases_engines_routes_hitl_artifacts_and_redacts_secrets() {
    let store = StateStore::open_in_memory().expect("mem store");
    store
        .create_canvas("dev-flow", "Dev Flow")
        .expect("create canvas");

    let now_ms = 1_760_000_000_000i64;

    // Session 1: claude on default canvas (within 24h)
    store
        .upsert_acp_session(&make_session(
            "sess-claude-recent",
            "default",
            "claude",
            AcpSessionStatus::Done,
            now_ms - 5 * HOUR_MS,
            now_ms - HOUR_MS,
        ))
        .expect("seed s1");
    store
        .upsert_acp_timeline_items_batch(
            "sess-claude-recent",
            &[
                make_msg_entry(
                    1,
                    AcpTimelineMessageKind::User,
                    now_ms - 4 * HOUR_MS,
                    "RAW_USER_PROMPT_SECRET_42 with github_pat_1234567890abcdef",
                ),
                make_tool_entry(
                    2,
                    now_ms - 4 * HOUR_MS + 1000,
                    "Bash: curl -H 'Authorization: Bearer sk-live-secret-abcdef1234' https://internal.corp/secret",
                    "execute",
                    "failed",
                    Some(json!({ "command": "SUPER_SECRET_SHELL_CMD", "apiKey": "sk-9876543210abcd" })),
                ),
                make_tool_entry(
                    3,
                    now_ms - 4 * HOUR_MS + 2000,
                    "mcp__pulse-hub__canvas_deliver",
                    "mcp",
                    "completed",
                    Some(json!({ "content": "SECRET_ARTIFACT_CONTENT" })),
                ),
                make_msg_entry(
                    4,
                    AcpTimelineMessageKind::Assistant,
                    now_ms - 3 * HOUR_MS,
                    "RAW_ASSISTANT_REPLY_CONFIDENTIAL",
                ),
            ],
            now_ms - HOUR_MS,
        )
        .expect("seed timeline s1");

    // Session 2: codex on dev-flow canvas (within 7d, outside 24h: 3 days ago), error status
    store
        .upsert_acp_session(&make_session(
            "sess-codex-3d",
            "dev-flow",
            "codex",
            AcpSessionStatus::Error,
            now_ms - 3 * DAY_MS,
            now_ms - 3 * DAY_MS + HOUR_MS,
        ))
        .expect("seed s2");
    store
        .upsert_acp_timeline_items_batch(
            "sess-codex-3d",
            &[
                make_msg_entry(
                    1,
                    AcpTimelineMessageKind::User,
                    now_ms - 3 * DAY_MS + 1000,
                    "CODEX_PRIVATE_PROMPT",
                ),
                make_tool_entry(
                    2,
                    now_ms - 3 * DAY_MS + 2000,
                    "Read /Users/alice/.env",
                    "read",
                    "completed",
                    Some(json!({ "path": "/Users/alice/.env" })),
                ),
                make_tool_entry(
                    3,
                    now_ms - 3 * DAY_MS + 3000,
                    "Bash: cargo test --nocapture",
                    "execute",
                    "completed",
                    None,
                ),
                make_msg_entry(
                    4,
                    AcpTimelineMessageKind::Assistant,
                    now_ms - 3 * DAY_MS + 4000,
                    "CODEX_PRIVATE_ANSWER",
                ),
                make_msg_entry(
                    5,
                    AcpTimelineMessageKind::Error,
                    now_ms - 3 * DAY_MS + 5000,
                    "ERR_SECRET_STACK",
                ),
            ],
            now_ms - 3 * DAY_MS + HOUR_MS,
        )
        .expect("seed timeline s2");

    // Session 3: agy on default canvas (40 days ago -> outside 7d & 30d window!)
    store
        .upsert_acp_session(&make_session(
            "sess-agy-old",
            "default",
            "agy",
            AcpSessionStatus::Done,
            now_ms - 40 * DAY_MS,
            now_ms - 40 * DAY_MS + HOUR_MS,
        ))
        .expect("seed s3");
    store
        .upsert_acp_timeline_items_batch(
            "sess-agy-old",
            &[make_msg_entry(
                1,
                AcpTimelineMessageKind::User,
                now_ms - 40 * DAY_MS + 500,
                "ANCIENT_PROMPT",
            )],
            now_ms - 40 * DAY_MS + HOUR_MS,
        )
        .expect("seed timeline s3");

    // Artifact cards: 2 in default (recent), 1 in dev-flow (3d ago), 1 old (40d ago)
    let art_rich = make_artifact_widget(
        "brief-1",
        WidgetArtifactKind::Rich,
        Some("sess-claude-recent"),
    );
    store
        .upsert_widget(&art_rich, now_ms - 2 * HOUR_MS)
        .expect("art1");
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: "default".into(),
            widget_id: art_rich.manifest.id.clone(),
            x: 60.0,
            y: 80.0,
            w: 400,
            h: 300,
            visible: true,
            z_index: 1,
            pinned: false,
        })
        .expect("layout1");

    let art_graph = make_artifact_widget(
        "graph-1",
        WidgetArtifactKind::Graph,
        Some("sess-claude-recent"),
    );
    store
        .upsert_widget(&art_graph, now_ms - HOUR_MS)
        .expect("art2");
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: "default".into(),
            widget_id: art_graph.manifest.id.clone(),
            x: 500.0,
            y: 80.0,
            w: 400,
            h: 300,
            visible: true,
            z_index: 2,
            pinned: false,
        })
        .expect("layout2");

    let art_pr = make_artifact_widget("pr-1", WidgetArtifactKind::Pr, Some("sess-codex-3d"));
    store
        .upsert_widget(&art_pr, now_ms - 3 * DAY_MS + 5000)
        .expect("art3");
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: "dev-flow".into(),
            widget_id: art_pr.manifest.id.clone(),
            x: 60.0,
            y: 80.0,
            w: 400,
            h: 300,
            visible: true,
            z_index: 1,
            pinned: false,
        })
        .expect("layout3");

    let art_old =
        make_artifact_widget("md-old", WidgetArtifactKind::Markdown, Some("sess-agy-old"));
    store
        .upsert_widget(&art_old, now_ms - 40 * DAY_MS)
        .expect("art4");

    // Auto-routing history (with sensitive prompt preview & secret in rule name)
    for (idx, (rule_id, rule_name, target_sid, status, ts)) in [
        (
            "rule-ci",
            "CI Failure Triage",
            "sess-claude-recent",
            AcpRouteStatus::Delivered,
            now_ms - 3 * HOUR_MS,
        ),
        (
            "rule-ci",
            "CI Failure Triage",
            "sess-claude-recent",
            AcpRouteStatus::Delivered,
            now_ms - 2 * HOUR_MS,
        ),
        (
            "rule-ci",
            "CI Failure Triage",
            "sess-claude-recent",
            AcpRouteStatus::Failed,
            now_ms - HOUR_MS,
        ),
        (
            "rule-pr",
            "PR Auto Review sk-secret-abcdef123456",
            "sess-codex-3d",
            AcpRouteStatus::Delivered,
            now_ms - 3 * DAY_MS + 10_000,
        ),
        (
            "rule-old",
            "Expired Rule",
            "sess-agy-old",
            AcpRouteStatus::Failed,
            now_ms - 40 * DAY_MS,
        ),
    ]
    .into_iter()
    .enumerate()
    {
        store
            .append_acp_routing_history(&AcpRoutingHistoryEntry {
                id: format!("route-{idx}"),
                rule_id: rule_id.into(),
                rule_name: rule_name.into(),
                topic: "ci.build".into(),
                source_widget_id: Some("com.pulsehub.gh-actions".into()),
                target_session_id: target_sid.into(),
                target_session_label: Some("Agent".into()),
                dedup_key: None,
                rendered_prompt_preview: "RAW_ROUTED_PROMPT_TOP_SECRET_999".into(),
                status,
                error_message: Some("RAW_ERROR_WITH_PASSWORD_12345".into()),
                routed_at: ts,
            })
            .expect("seed route");
    }

    // HITL asks: 2 answered (wait 10s, 30s -> median 20s), 1 timeout, 1 out-of-window
    let make_hitl = |id: &str, agent: &str, created_at: i64| HitlAskCard {
        request_id: id.into(),
        source_agent: agent.into(),
        title: "SECRET_HITL_TITLE_DO_NOT_LEAK".into(),
        urgency: HitlUrgency::Normal,
        timeout_sec: 120.0,
        body: json!({ "subtitle": "SECRET_HITL_BODY_PAYLOAD" }),
        response: HitlResponseSpec::default(),
        created_at,
        expires_at: created_at + 120_000,
    };

    let h1 = make_hitl("hitl-1", "claude-code", now_ms - 2 * HOUR_MS);
    store
        .insert_hitl_ask(&h1, &json!({ "secretField": "HITL_SECRET_REQ_1" }))
        .expect("h1");
    store
        .resolve_hitl_ask(
            "hitl-1",
            "answered",
            Some(&HitlAskResult {
                request_id: "hitl-1".into(),
                status: HitlAskStatus::Answered,
                choice: Some("approve".into()),
                values: Default::default(),
                comment: Some("SECRET_USER_COMMENT_42".into()),
                answered_at: "2026-04-01T00:00:00Z".into(),
            }),
            now_ms - 2 * HOUR_MS + 10_000,
        )
        .expect("resolve h1");

    let h2 = make_hitl("hitl-2", "codex", now_ms - 3 * DAY_MS);
    store.insert_hitl_ask(&h2, &json!({})).expect("h2");
    store
        .resolve_hitl_ask("hitl-2", "answered", None, now_ms - 3 * DAY_MS + 30_000)
        .expect("resolve h2");

    let h3 = make_hitl("hitl-3", "claude-code", now_ms - HOUR_MS);
    store.insert_hitl_ask(&h3, &json!({})).expect("h3");
    store
        .resolve_hitl_ask("hitl-3", "timeout", None, now_ms - HOUR_MS + 120_000)
        .expect("resolve h3");

    let h_old = make_hitl("hitl-old", "agy", now_ms - 40 * DAY_MS);
    store.insert_hitl_ask(&h_old, &json!({})).expect("h_old");

    // === 1. Query 7d across ALL canvases ===
    let summary_7d = store
        .query_hub_analytics(&HubAnalyticsQuery::new(168, None, now_ms))
        .expect("7d all");

    assert_eq!(summary_7d.overview.active_sessions, 2);
    assert_eq!(summary_7d.overview.error_sessions, 1);
    assert_eq!(summary_7d.overview.user_turns, 2);
    assert_eq!(summary_7d.overview.assistant_turns, 2);
    assert_eq!(summary_7d.overview.total_turns, 4);
    assert_eq!(summary_7d.overview.tool_calls, 4);
    assert_eq!(summary_7d.overview.tool_failures, 1);
    assert_eq!(summary_7d.overview.tool_error_rate, 25.0);
    assert_eq!(summary_7d.overview.artifacts_total, 3);
    assert_eq!(summary_7d.overview.artifacts_by_kind.rich, 1);
    assert_eq!(summary_7d.overview.artifacts_by_kind.graph, 1);
    assert_eq!(summary_7d.overview.artifacts_by_kind.pr, 1);
    assert_eq!(summary_7d.overview.artifacts_by_kind.markdown, 0);
    assert_eq!(summary_7d.overview.routes_total, 4);
    assert_eq!(summary_7d.overview.routes_delivered, 3);
    assert_eq!(summary_7d.overview.routes_failed, 1);
    assert_eq!(summary_7d.overview.route_success_rate, 75.0);
    assert_eq!(summary_7d.overview.hitl_total, 3);
    assert_eq!(summary_7d.overview.hitl_answered, 2);
    assert_eq!(summary_7d.overview.hitl_timeout, 1);
    assert_eq!(summary_7d.overview.hitl_resolved_rate, 66.7);
    assert_eq!(summary_7d.overview.hitl_median_wait_ms, 20_000);
    assert_eq!(summary_7d.overview.hitl_wait_samples, 2);

    // Trend totals match overview exactly
    assert_eq!(summary_7d.daily_trend.len(), 7);
    assert_eq!(
        summary_7d.daily_trend.iter().map(|b| b.turns).sum::<u64>(),
        summary_7d.overview.total_turns
    );
    assert_eq!(
        summary_7d
            .daily_trend
            .iter()
            .map(|b| b.artifacts)
            .sum::<u64>(),
        summary_7d.overview.artifacts_total
    );

    // Engine breakdown
    assert_eq!(summary_7d.by_engine.len(), 2);
    let claude = summary_7d
        .by_engine
        .iter()
        .find(|e| e.engine == "claude")
        .expect("claude stats");
    assert_eq!(claude.sessions, 1);
    assert_eq!(claude.turns, 2);
    assert_eq!(claude.tool_calls, 2);
    assert_eq!(claude.tool_failures, 1);
    assert_eq!(claude.error_sessions, 0);

    let codex = summary_7d
        .by_engine
        .iter()
        .find(|e| e.engine == "codex")
        .expect("codex stats");
    assert_eq!(codex.sessions, 1);
    assert_eq!(codex.turns, 2);
    assert_eq!(codex.tool_calls, 2);
    assert_eq!(codex.tool_failures, 0);
    assert_eq!(codex.error_sessions, 1);

    // Top rules: failing rule surfaced first
    assert_eq!(summary_7d.top_rules.len(), 2);
    assert_eq!(summary_7d.top_rules[0].rule_id, "rule-ci");
    assert_eq!(summary_7d.top_rules[0].triggers, 3);
    assert_eq!(summary_7d.top_rules[0].failed, 1);
    assert_eq!(summary_7d.top_rules[0].success_rate, 66.7);
    assert_eq!(summary_7d.top_rules[0].last_status, "failed");

    // Top tools: Bash (2 calls, 1 fail), Read (1), canvas_deliver (1)
    let bash_tool = summary_7d
        .top_tools
        .iter()
        .find(|t| t.tool_name == "Bash")
        .expect("Bash tool");
    assert_eq!(bash_tool.calls, 2);
    assert_eq!(bash_tool.failures, 1);
    assert_eq!(bash_tool.error_rate, 50.0);
    assert!(summary_7d
        .top_tools
        .iter()
        .any(|t| t.tool_name == "canvas_deliver"));
    assert!(summary_7d.top_tools.iter().any(|t| t.tool_name == "Read"));

    // === 2. Strict Redaction / Privacy Assertion ===
    let serialized = serde_json::to_string(&summary_7d).expect("serialize 7d");
    for forbidden in [
        "TOP_SECRET_SYSTEM_PROMPT_DO_NOT_LEAK",
        "RAW_USER_PROMPT_SECRET_42",
        "RAW_ASSISTANT_REPLY_CONFIDENTIAL",
        "CODEX_PRIVATE_PROMPT",
        "CODEX_PRIVATE_ANSWER",
        "SUPER_SECRET_SHELL_CMD",
        "SECRET_STDOUT_PAYLOAD_999",
        "PRIVATE_TOOL_DETAIL_SHOULD_NEVER_APPEAR",
        "RAW_ROUTED_PROMPT_TOP_SECRET_999",
        "RAW_ERROR_WITH_PASSWORD_12345",
        "SECRET_HITL_TITLE_DO_NOT_LEAK",
        "SECRET_HITL_BODY_PAYLOAD",
        "SECRET_USER_COMMENT_42",
        "HITL_SECRET_REQ_1",
        "github_pat_1234567890abcdef",
        "sk-live-secret-abcdef1234",
        "sk-secret-abcdef123456",
        "sk-9876543210abcd",
        "/Users/alice/.env",
        "internal.corp",
    ] {
        assert!(
            !serialized.contains(forbidden),
            "hub_analytics output leaked forbidden sensitive text '{forbidden}': {serialized}"
        );
    }

    // === 3. Window filter: 24h excludes 3-day-old codex session ===
    let summary_24h = store
        .query_hub_analytics(&HubAnalyticsQuery::new(24, None, now_ms))
        .expect("24h all");
    assert_eq!(summary_24h.window.granularity, "hour");
    assert_eq!(summary_24h.daily_trend.len(), 24);
    assert_eq!(summary_24h.overview.active_sessions, 1);
    assert_eq!(summary_24h.overview.total_turns, 2);
    assert_eq!(summary_24h.overview.artifacts_total, 2);
    assert_eq!(summary_24h.overview.routes_total, 3);
    assert_eq!(summary_24h.overview.hitl_total, 2);
    assert_eq!(summary_24h.overview.hitl_median_wait_ms, 10_000);

    // === 4. Canvas filter: dev-flow sees ONLY codex session, pr artifact, rule-pr, codex hitl ===
    let summary_dev_flow = store
        .query_hub_analytics(&HubAnalyticsQuery::new(
            168,
            Some("dev-flow".into()),
            now_ms,
        ))
        .expect("7d dev-flow");
    assert_eq!(
        summary_dev_flow.window.canvas_id.as_deref(),
        Some("dev-flow")
    );
    assert_eq!(summary_dev_flow.overview.active_sessions, 1);
    assert_eq!(summary_dev_flow.overview.error_sessions, 1);
    assert_eq!(summary_dev_flow.overview.total_turns, 2);
    assert_eq!(summary_dev_flow.overview.artifacts_total, 1);
    assert_eq!(summary_dev_flow.overview.artifacts_by_kind.pr, 1);
    assert_eq!(summary_dev_flow.overview.routes_total, 1);
    assert_eq!(summary_dev_flow.overview.routes_delivered, 1);
    assert_eq!(summary_dev_flow.overview.hitl_total, 1);
    assert_eq!(summary_dev_flow.overview.hitl_median_wait_ms, 30_000);
    assert_eq!(summary_dev_flow.by_engine.len(), 1);
    assert_eq!(summary_dev_flow.by_engine[0].engine, "codex");
}

#[tokio::test]
async fn hub_analytics_source_schedules_publishes_and_reloads_on_config_change() {
    let store = StateStore::open_in_memory().expect("mem store");
    let now_ms = EventBus::now_ms();
    store
        .upsert_acp_session(&make_session(
            "sess-live-1",
            "default",
            "claude",
            AcpSessionStatus::Done,
            now_ms - 60_000,
            now_ms - 10_000,
        ))
        .expect("seed session");
    store
        .upsert_acp_timeline_items_batch(
            "sess-live-1",
            &[
                make_msg_entry(1, AcpTimelineMessageKind::User, now_ms - 30_000, "hello"),
                make_msg_entry(2, AcpTimelineMessageKind::Assistant, now_ms - 20_000, "hi"),
            ],
            now_ms - 10_000,
        )
        .expect("seed timeline");

    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);

    struct StoreAnalyticsProvider(StateStore);
    impl AnalyticsProvider for StoreAnalyticsProvider {
        fn query_hub_analytics(
            &self,
            query: &HubAnalyticsQuery,
        ) -> Result<HubAnalyticsSummary, BusError> {
            self.0.query_hub_analytics(query).map_err(BusError::from)
        }
    }
    bus.set_analytics_provider(Arc::new(StoreAnalyticsProvider(store.clone())));

    let pkg = WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: "com.pulsehub.agent-ops-test".into(),
            name: "Agent Ops Test".into(),
            version: "0.1.0".into(),
            author: "pulse-hub".into(),
            renderer: RendererKind::Schema,
            default_size: WidgetSize { w: 460, h: 500 },
            topics: vec![HUB_ANALYTICS_DEFAULT_TOPIC.into()],
            sources: vec![DataSourceSpec {
                id: "rollup".into(),
                source_type: "hub_analytics".into(),
                interval_sec: IntervalSpec::Seconds(30),
                topic: HUB_ANALYTICS_DEFAULT_TOPIC.into(),
                window_days: Some(WindowSpec::Template("{{config:windowRange}}".into())),
                canvas_id: Some("{{config:canvasId}}".into()),
                ..DataSourceSpec::default()
            }],
            resolvers: vec![],
            permissions: WidgetPermissions {
                network: vec![],
                commands: vec![],
                resolvers: vec![],
            },
            config_schema: json!({
                "type": "object",
                "properties": {
                    "windowRange": { "type": "string", "enum": ["24h", "7d", "30d"], "default": "7d" },
                    "canvasId": { "type": "string", "default": "" }
                }
            }),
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

    store.upsert_widget(&pkg, now_ms).expect("save widget");
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: hub_contracts::canvas::DEFAULT_CANVAS_ID.into(),
            widget_id: pkg.manifest.id.clone(),
            x: 0.0,
            y: 0.0,
            w: 320,
            h: 180,
            visible: true,
            z_index: 1,
            pinned: false,
        })
        .expect("save visible layout");
    let mut rx = bus.subscribe();

    bus.schedule_widget_sources(&pkg)
        .expect("schedule hub_analytics");
    assert_eq!(bus.active_source_task_count(&pkg.manifest.id), 1);

    let first_evt = timeout(Duration::from_secs(3), async {
        loop {
            if let Ok(evt) = rx.recv().await {
                if evt.topic == HUB_ANALYTICS_DEFAULT_TOPIC {
                    return evt;
                }
            }
        }
    })
    .await
    .expect("receive initial hub.analytics.summary");

    let first_summary: HubAnalyticsSummary =
        serde_json::from_value(first_evt.payload).expect("parse summary");
    assert_eq!(first_summary.window.preset, "7d");
    assert_eq!(first_summary.overview.active_sessions, 1);
    assert_eq!(first_summary.overview.total_turns, 2);

    // Update widget config to 24h & non-existent canvas -> hot reload publishes filtered 0 summary
    bus.update_widget_config(
        &pkg.manifest.id,
        json!({ "windowRange": "24h", "canvasId": "empty-canvas" }),
    )
    .expect("save updated config");

    let second_evt = timeout(Duration::from_secs(3), async {
        loop {
            if let Ok(evt) = rx.recv().await {
                if evt.topic == HUB_ANALYTICS_DEFAULT_TOPIC {
                    return evt;
                }
            }
        }
    })
    .await
    .expect("receive reloaded hub.analytics.summary");

    let second_summary: HubAnalyticsSummary =
        serde_json::from_value(second_evt.payload).expect("parse updated summary");
    assert_eq!(second_summary.window.preset, "24h");
    assert_eq!(second_summary.window.granularity, "hour");
    assert_eq!(
        second_summary.window.canvas_id.as_deref(),
        Some("empty-canvas")
    );
    assert_eq!(second_summary.overview.active_sessions, 0);
    assert_eq!(second_summary.overview.total_turns, 0);

    bus.stop_widget_sources(&pkg.manifest.id);
    assert_eq!(bus.active_source_task_count(&pkg.manifest.id), 0);

    // Verify hidden window suppresses polling until window is restored
    bus.set_window_hidden(true);
    bus.schedule_widget_sources(&pkg)
        .expect("schedule while hidden");
    let suppressed = timeout(Duration::from_millis(200), async {
        loop {
            if let Ok(evt) = rx.recv().await {
                if evt.topic == HUB_ANALYTICS_DEFAULT_TOPIC {
                    return evt;
                }
            }
        }
    })
    .await;
    assert!(
        suppressed.is_err(),
        "hub_analytics must not query or emit while window is hidden"
    );

    bus.set_window_hidden(false);
    let restored_evt = timeout(Duration::from_secs(3), async {
        loop {
            if let Ok(evt) = rx.recv().await {
                if evt.topic == HUB_ANALYTICS_DEFAULT_TOPIC {
                    return evt;
                }
            }
        }
    })
    .await
    .expect("hub_analytics should wake and emit immediately when window becomes visible");
    assert_eq!(restored_evt.topic, HUB_ANALYTICS_DEFAULT_TOPIC);

    bus.stop_widget_sources(&pkg.manifest.id);
    assert_eq!(bus.active_source_task_count(&pkg.manifest.id), 0);
}
