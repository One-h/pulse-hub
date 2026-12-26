mod common;

use common::{in_memory_store, sample_html_widget, sample_widget};
use core_bus::EncryptedSqliteSecretResolver;
use hub_contracts::acp::{
    AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus, AcpTimelineEntry,
    AcpTimelineMessageKind,
};
use hub_contracts::artifact::{ArtifactLiveStatus, WidgetArtifactKind};
use hub_contracts::blocks::RichBlock;
use hub_contracts::canvas::CanvasLayoutItem;
use hub_contracts::graph::{GraphNodeStatus, GraphOp, DEFAULT_GRAPH_BRANCH_ID};
use hub_contracts::search::{
    WorkspaceSearchHitKind, WorkspaceSearchMatchRange, WorkspaceSearchQuery,
};
use serde_json::json;
use std::time::Instant;
use widget_pkg::{RendererKind, WidgetArtifactMeta, WidgetPackage};

fn make_artifact(
    widget_id: &str,
    artifact_id: &str,
    title: &str,
    kind: WidgetArtifactKind,
    archived_at: Option<i64>,
) -> WidgetPackage {
    let mut pkg = if kind == WidgetArtifactKind::Html {
        sample_html_widget(widget_id, title, "<div>placeholder</div>")
    } else {
        sample_widget(widget_id, title)
    };
    pkg.manifest.renderer = match kind {
        WidgetArtifactKind::Html => RendererKind::HtmlSandbox,
        _ => RendererKind::Schema,
    };
    pkg.manifest.artifact = Some(WidgetArtifactMeta {
        artifact_id: artifact_id.to_string(),
        kind,
        version: 1,
        source_session_id: Some("acp-main-1".into()),
        source_url: None,
        source_path: None,
        source_mtime_ms: None,
        source_hash: None,
        source_managed: None,
        live_status: ArtifactLiveStatus::Static,
        live_proposal: None,
        archived_at,
        archived_from_canvas_id: archived_at.map(|_| "focus".to_string()),
        schedule_id: None,
        series_key: None,
    });
    pkg
}

fn make_layout(canvas_id: &str, widget_id: &str) -> CanvasLayoutItem {
    CanvasLayoutItem {
        canvas_id: canvas_id.to_string(),
        widget_id: widget_id.to_string(),
        x: 80.0,
        y: 120.0,
        w: 420,
        h: 280,
        visible: true,
        z_index: 1,
        pinned: false,
    }
}

fn make_session(
    session_id: &str,
    canvas_id: &str,
    title: &str,
    updated_at: i64,
    archived: bool,
) -> AcpSessionCardRecord {
    AcpSessionCardRecord {
        session_id: session_id.to_string(),
        canvas_id: canvas_id.to_string(),
        title: title.to_string(),
        engine: "claude".into(),
        command: None,
        args: Vec::new(),
        cwd: "/tmp/pulse-hub".into(),
        remote_session_id: None,
        model: None,
        system_prompt: None,
        parent_session_id: None,
        archived,
        x: 80.0,
        y: 120.0,
        w: 420,
        h: 320,
        visible: !archived && session_id != "acp-drawer",
        z_index: 1,
        pinned: false,
        status: AcpSessionStatus::Done,
        last_error: None,
        model_id: None,
        available_models: Vec::new(),
        model_switch_supported: true,
        thought_level: None,
        available_thought_levels: Vec::new(),
        thought_level_switch_supported: false,
        permission_mode: AcpPermissionMode::Ask,
        auto_deliver_artifacts: false,
        observer_paused: false,
        prompt_capabilities: None,
        timeline: Vec::new(),
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at: archived.then_some(1_500),
        created_at: 1_000,
        updated_at,
    }
}

fn make_msg(seq: u64, kind: AcpTimelineMessageKind, text: &str, ts: i64) -> AcpTimelineEntry {
    AcpTimelineEntry {
        id: format!("msg-{seq}"),
        seq,
        kind,
        text: Some(text.to_string()),
        tool_call_id: None,
        title: (kind == AcpTimelineMessageKind::Tool).then(|| "bash".to_string()),
        status: (kind == AcpTimelineMessageKind::Tool).then(|| "completed".to_string()),
        tool_kind: None,
        detail: (kind == AcpTimelineMessageKind::Tool).then(|| text.to_string()),
        raw_input: None,
        raw_output: (kind == AcpTimelineMessageKind::Tool).then(|| json!({ "stdout": text })),
        locations: Vec::new(),
        request_id: None,
        options: Vec::new(),
        decision: None,
        error_summary: None,
        prompt_id: None,
        source: None,
        attachments: Vec::new(),
        ts,
    }
}

fn slice_utf16(snippet: &str, range: WorkspaceSearchMatchRange) -> String {
    let units: Vec<u16> = snippet.encode_utf16().collect();
    assert!(
        range.start < range.end && range.end <= units.len(),
        "range {:?} out of bounds for utf16 len {} (snippet: {:?})",
        range,
        units.len(),
        snippet
    );
    String::from_utf16(&units[range.start..range.end]).expect("valid utf16 slice")
}

#[test]
fn searches_markdown_rich_graph_html_and_skips_archived_artifacts() {
    let store = in_memory_store();
    store
        .create_canvas("focus", "专注雷达")
        .expect("create focus");

    // 1. Markdown artifact
    let md_id = "com.pulsehub.artifact.md-audit";
    let md_pkg = make_artifact(
        md_id,
        "md-audit",
        "发布审计报告",
        WidgetArtifactKind::Markdown,
        None,
    );
    store.upsert_widget(&md_pkg, 1000).expect("upsert md");
    store
        .upsert_layout(&make_layout("focus", md_id))
        .expect("layout md");
    store
        .save_widget_state(
            md_id,
            &json!({
                "title": "发布审计报告",
                "blocks": [{
                    "type": "markdown",
                    "content": "本次灰度发现指标延迟率为 0.0274，需检查 claim_token 校验链路。"
                }]
            }),
            2000,
        )
        .expect("state md");

    // 2. Rich artifact (callout + table + checklist + kpi + sketch + timeline + nested tabs)
    let rich_id = "com.pulsehub.artifact.rich-board";
    let rich_pkg = make_artifact(
        rich_id,
        "rich-board",
        "观测白板",
        WidgetArtifactKind::Rich,
        None,
    );
    store.upsert_widget(&rich_pkg, 1100).expect("upsert rich");
    store
        .upsert_layout(&make_layout("default", rich_id))
        .expect("layout rich");
    store
        .save_widget_state(
            rich_id,
            &json!({
                "title": "观测白板",
                "blocks": [
                    { "type": "kpi", "label": "Error Budget", "value": "99.94%", "hint": "canary_budget_ok" },
                    { "type": "callout", "title": "Auth Gate", "text": "Verify is_admin permission check before rollout" },
                    {
                        "type": "table",
                        "columns": [{ "key": "svc", "label": "Service" }, { "key": "note", "label": "Note" }],
                        "rows": [{ "svc": "gateway", "note": { "text": "table_cell_needle_99" } }]
                    },
                    { "type": "checklist", "items": [{ "label": "checklist_item_alpha", "checked": true }] },
                    { "type": "timeline", "items": [{ "title": "timeline_phase_omega", "detail": "done" }] },
                    {
                        "type": "sketch",
                        "title": "Architecture Sketch",
                        "shapes": [{ "id": "s1", "kind": "rect", "label": "sketch_node_redis", "text": "TTL 300s" }]
                    },
                    {
                        "type": "tabs",
                        "tabs": [{
                            "id": "t1",
                            "label": "Nested",
                            "blocks": [{ "type": "markdown", "content": "nested_tab_secret_marker" }]
                        }]
                    }
                ]
            }),
            2100,
        )
        .expect("state rich");

    // 3. Living Graph artifact (ops stored in artifact_graph_ops)
    let graph_id = "com.pulsehub.artifact.graph-debug";
    let graph_pkg = make_artifact(
        graph_id,
        "graph-debug",
        "排查图谱",
        WidgetArtifactKind::Graph,
        None,
    );
    store.upsert_widget(&graph_pkg, 1200).expect("upsert graph");
    store
        .upsert_layout(&make_layout("focus", graph_id))
        .expect("layout graph");
    store
        .ensure_graph_branch("graph-debug", DEFAULT_GRAPH_BRANCH_ID, "main", None, 1200)
        .expect("ensure branch");
    store
        .append_graph_ops(
            "graph-debug",
            DEFAULT_GRAPH_BRANCH_ID,
            Some("acp-main-1"),
            Some("Claude"),
            None,
            &[GraphOp::AddNode {
                id: "n-root".into(),
                title: "Graph Root Cause".into(),
                summary: Some("Found no archived rollout fallback in router".into()),
                status: GraphNodeStatus::Verified,
                group_id: None,
                evidence: Some("graph_evidence_trace_77".into()),
                file_ref: Some("crates/core-bus/src/router.rs".into()),
                url: None,
                session_id: None,
                tags: vec![],
                blocks: vec![serde_json::from_value::<RichBlock>(json!({
                    "type": "callout",
                    "title": "Node Embedded Block",
                    "text": "graph_node_block_signal"
                }))
                .expect("callout block")],
            }],
            2200,
        )
        .expect("append graph ops");
    store
        .save_widget_state(
            graph_id,
            &json!({
                "title": "排查图谱",
                "graph": {
                    "artifactId": "graph-debug",
                    "activeBranchId": "main",
                    "projection": {
                        "artifactId": "graph-debug",
                        "branchId": "main",
                        "stepSeq": 1,
                        "totalSteps": 1,
                        "groups": [],
                        "nodes": [{
                            "id": "n-root",
                            "title": "Graph Root Cause",
                            "summary": "Found no archived rollout fallback in router",
                            "status": "verified",
                            "evidence": "graph_evidence_trace_77",
                            "fileRef": "crates/core-bus/src/router.rs",
                            "tags": [],
                            "blocks": [{
                                "type": "callout",
                                "title": "Node Embedded Block",
                                "detail": "graph_node_block_signal"
                            }],
                            "createdSeq": 1,
                            "updatedSeq": 1,
                            "history": []
                        }],
                        "edges": [],
                        "milestones": []
                    }
                }
            }),
            2200,
        )
        .expect("save graph widget state");

    // 4. HTML artifact (must strip <script>, <style>, and tags)
    let html_id = "com.pulsehub.artifact.html-proto";
    let mut html_pkg = make_artifact(
        html_id,
        "html-proto",
        "交互原型",
        WidgetArtifactKind::Html,
        None,
    );
    html_pkg.view_html = Some(
        "<!doctype html><html><head><style>.hidden_css_token { color: red; }</style></head>\
         <body><script>const hidden_js_token = 'only_in_script';</script>\
         <main><h1>Release Overview</h1><p>Visible HTML metric: html_visible_beacon</p></main>\
         </body></html>"
            .into(),
    );
    store.upsert_widget(&html_pkg, 1300).expect("upsert html");
    store
        .upsert_layout(&make_layout("default", html_id))
        .expect("layout html");

    // 5. Archived artifact (must NEVER be returned)
    let arch_id = "com.pulsehub.artifact.archived-md";
    let arch_pkg = make_artifact(
        arch_id,
        "archived-md",
        "已归档文档",
        WidgetArtifactKind::Markdown,
        Some(999),
    );
    store
        .upsert_widget(&arch_pkg, 1400)
        .expect("upsert archived");
    store
        .save_widget_state(
            arch_id,
            &json!({ "blocks": [{ "type": "markdown", "content": "0.0274 archived_should_skip" }] }),
            2400,
        )
        .expect("state archived");

    // Query < 2 chars returns empty
    let short_hits = store
        .search_workspace_content(
            &WorkspaceSearchQuery {
                query: " 0 ".into(),
                canvas_id: None,
                limit: None,
            },
            &[],
        )
        .expect("short query");
    assert!(short_hits.is_empty());

    // Markdown hit (also verifies archived card is skipped)
    let md_hits = store
        .search_workspace_content(
            &WorkspaceSearchQuery {
                query: "0.0274".into(),
                canvas_id: None,
                limit: None,
            },
            &[],
        )
        .expect("md search");
    assert_eq!(md_hits.len(), 1);
    assert_eq!(md_hits[0].kind, WorkspaceSearchHitKind::Artifact);
    assert_eq!(md_hits[0].target_id, md_id);
    assert_eq!(md_hits[0].canvas_id, "focus");
    assert_eq!(md_hits[0].canvas_name, "专注雷达");
    assert_eq!(md_hits[0].artifact_kind, Some(WidgetArtifactKind::Markdown));
    assert_eq!(
        slice_utf16(&md_hits[0].snippet, md_hits[0].match_ranges[0]),
        "0.0274"
    );

    // Rich blocks hits (callout, table, checklist, kpi, sketch, timeline, nested tabs)
    for needle in [
        "is_admin",
        "table_cell_needle_99",
        "checklist_item_alpha",
        "canary_budget_ok",
        "sketch_node_redis",
        "timeline_phase_omega",
        "nested_tab_secret_marker",
    ] {
        let hits = store
            .search_workspace_content(
                &WorkspaceSearchQuery {
                    query: needle.into(),
                    canvas_id: None,
                    limit: None,
                },
                &[],
            )
            .expect("rich search");
        assert_eq!(hits.len(), 1, "expected 1 hit for rich needle {needle}");
        assert_eq!(hits[0].target_id, rich_id);
        assert_eq!(hits[0].artifact_kind, Some(WidgetArtifactKind::Rich));
    }

    // Graph hits (summary, evidence, fileRef, node.blocks)
    for needle in [
        "no archived rollout",
        "graph_evidence_trace_77",
        "router.rs",
        "graph_node_block_signal",
    ] {
        let hits = store
            .search_workspace_content(
                &WorkspaceSearchQuery {
                    query: needle.into(),
                    canvas_id: None,
                    limit: None,
                },
                &[],
            )
            .expect("graph search");
        assert_eq!(hits.len(), 1, "expected 1 hit for graph needle {needle}");
        assert_eq!(hits[0].target_id, graph_id);
        assert_eq!(hits[0].artifact_kind, Some(WidgetArtifactKind::Graph));
    }

    // HTML strips script/style and matches visible text
    let js_hits = store
        .search_workspace_content(
            &WorkspaceSearchQuery {
                query: "hidden_js_token".into(),
                canvas_id: None,
                limit: None,
            },
            &[],
        )
        .expect("html script search");
    assert!(js_hits.is_empty(), "<script> content must be stripped");

    let css_hits = store
        .search_workspace_content(
            &WorkspaceSearchQuery {
                query: "hidden_css_token".into(),
                canvas_id: None,
                limit: None,
            },
            &[],
        )
        .expect("html style search");
    assert!(css_hits.is_empty(), "<style> content must be stripped");

    let html_hits = store
        .search_workspace_content(
            &WorkspaceSearchQuery {
                query: "html_visible_beacon".into(),
                canvas_id: None,
                limit: None,
            },
            &[],
        )
        .expect("html visible search");
    assert_eq!(html_hits.len(), 1);
    assert_eq!(html_hits[0].target_id, html_id);
    assert_eq!(html_hits[0].artifact_kind, Some(WidgetArtifactKind::Html));

    // Canvas filter works
    let scoped = store
        .search_workspace_content(
            &WorkspaceSearchQuery {
                query: "html_visible_beacon".into(),
                canvas_id: Some("focus".into()),
                limit: None,
            },
            &[],
        )
        .expect("scoped search");
    assert!(scoped.is_empty());
}

#[test]
fn searches_acp_user_and_assistant_skips_tool_thought_observer_and_dedups_per_session() {
    let store = in_memory_store();
    store.create_canvas("ops", "发布监控").expect("create ops");

    let main_sess = make_session("acp-main-ops", "ops", "发布排障会话", 50_000, false);
    store.upsert_acp_session(&main_sess).expect("upsert main");
    let mut entries = vec![
        make_msg(
            1,
            AcpTimelineMessageKind::Thought,
            "internal thought noise dedup_token_x",
            1001,
        ),
        make_msg(
            2,
            AcpTimelineMessageKind::Tool,
            "raw tool output dedup_token_x",
            1002,
        ),
    ];
    for seq in 3..=25 {
        let kind = if seq % 2 == 0 {
            AcpTimelineMessageKind::Assistant
        } else {
            AcpTimelineMessageKind::User
        };
        entries.push(make_msg(
            seq,
            kind,
            &format!("Turn {seq} confirmed dedup_token_x in rollout"),
            1000 + seq as i64,
        ));
    }
    store
        .upsert_acp_timeline_items_batch("acp-main-ops", &entries, 50_000)
        .expect("append main timeline");

    // Drawer session (visible = false in DB, must still be searchable)
    let drawer_sess = make_session("acp-drawer", "default", "侧边助手", 40_000, false);
    store
        .upsert_acp_session(&drawer_sess)
        .expect("upsert drawer");
    store
        .upsert_acp_timeline_items_batch(
            "acp-drawer",
            &[make_msg(
                1,
                AcpTimelineMessageKind::Assistant,
                "Drawer noted drawer_unique_signal",
                40_000,
            )],
            40_000,
        )
        .expect("append drawer");

    // Observer sub-session (must be skipped)
    let obs_sess = make_session(
        "acp-observer-acp-main-ops",
        "ops",
        "Observer",
        60_000,
        false,
    );
    store
        .upsert_acp_session(&obs_sess)
        .expect("upsert observer");
    store
        .upsert_acp_timeline_items_batch(
            "acp-observer-acp-main-ops",
            &[make_msg(
                1,
                AcpTimelineMessageKind::User,
                "observer_noise_dedup_token_x",
                60_000,
            )],
            60_000,
        )
        .expect("append observer");

    // Archived session (must be skipped)
    let arch_sess = make_session("acp-archived-1", "ops", "归档会话", 70_000, true);
    store
        .upsert_acp_session(&arch_sess)
        .expect("upsert archived");
    store
        .upsert_acp_timeline_items_batch(
            "acp-archived-1",
            &[make_msg(
                1,
                AcpTimelineMessageKind::Assistant,
                "archived_dedup_token_x",
                70_000,
            )],
            70_000,
        )
        .expect("append archived");

    // Dedup check: 23 matching user/assistant messages in acp-main-ops -> at most 2 hits!
    let hits = store
        .search_workspace_content(
            &WorkspaceSearchQuery {
                query: "dedup_token_x".into(),
                canvas_id: None,
                limit: Some(20),
            },
            &[],
        )
        .expect("search dedup_token_x");
    assert_eq!(hits.len(), 2);
    for hit in &hits {
        assert_eq!(hit.kind, WorkspaceSearchHitKind::Session);
        assert_eq!(hit.target_id, "acp-main-ops");
        assert_eq!(hit.canvas_id, "ops");
        assert_eq!(hit.canvas_name, "发布监控");
        assert!(hit.message_seq.is_some());
        assert!(!hit.snippet.contains("thought noise"));
        assert!(!hit.snippet.contains("raw tool output"));
    }

    // Tool-only and thought-only keywords must NOT match
    assert!(store
        .search_workspace_content(
            &WorkspaceSearchQuery {
                query: "raw tool output".into(),
                canvas_id: None,
                limit: None,
            },
            &[]
        )
        .expect("tool search")
        .is_empty());
    assert!(store
        .search_workspace_content(
            &WorkspaceSearchQuery {
                query: "internal thought noise".into(),
                canvas_id: None,
                limit: None,
            },
            &[]
        )
        .expect("thought search")
        .is_empty());

    // Drawer session IS searchable
    let drawer_hits = store
        .search_workspace_content(
            &WorkspaceSearchQuery {
                query: "drawer_unique_signal".into(),
                canvas_id: None,
                limit: None,
            },
            &[],
        )
        .expect("drawer search");
    assert_eq!(drawer_hits.len(), 1);
    assert_eq!(drawer_hits[0].target_id, "acp-drawer");
}

#[test]
fn handles_cjk_emoji_utf8_boundaries_case_insensitivity_and_secret_redaction() {
    let store = in_memory_store();
    let secret_plaintext = "vault-top-secret-token-xyz-999";

    let resolver = EncryptedSqliteSecretResolver::new(store.clone(), [7u8; 32]);
    resolver
        .set_secret("prod_api_key", secret_plaintext)
        .expect("store encrypted secret");

    let md_id = "com.pulsehub.artifact.cjk-utf8";
    let pkg = make_artifact(
        md_id,
        "cjk-utf8",
        "跨画布 🚀 检索测试",
        WidgetArtifactKind::Markdown,
        None,
    );
    store.upsert_widget(&pkg, 1000).expect("upsert");
    store
        .upsert_layout(&make_layout("default", md_id))
        .expect("layout");
    store
        .save_widget_state(
            md_id,
            &json!({
                "title": "跨画布 🚀 检索测试",
                "blocks": [{
                    "type": "markdown",
                    "content": format!(
                        "前缀文本一二三四五六七八九十甲乙丙丁戊己庚辛壬癸🚀跨画布 Rollout 完成！\
                         请勿泄漏 Bearer ghp_1234567890abcdef 和 {}，指标 Cafe_Token 正常。",
                        secret_plaintext
                    )
                }]
            }),
            2000,
        )
        .expect("state");

    // Multi-word mixed CJK + Emoji + case-insensitive English query
    let hits = store
        .search_workspace_content(
            &WorkspaceSearchQuery {
                query: "🚀跨画布 rollout".into(),
                canvas_id: None,
                limit: None,
            },
            &[secret_plaintext.to_string()],
        )
        .expect("cjk emoji search");
    assert_eq!(hits.len(), 1);
    let hit = &hits[0];
    assert!(hit.snippet.contains('…'));
    let matched_slices: Vec<String> = hit
        .match_ranges
        .iter()
        .map(|r| slice_utf16(&hit.snippet, *r))
        .collect();
    assert!(
        matched_slices.iter().any(|s| s == "🚀跨画布"),
        "expected emoji+cjk slice in {:?}",
        matched_slices
    );
    assert!(
        matched_slices
            .iter()
            .any(|s| s.eq_ignore_ascii_case("Rollout")),
        "expected Rollout slice in {:?}",
        matched_slices
    );

    // Secret redaction: searching surrounding non-secret token must redact both pattern and plaintext
    let redact_hits = store
        .search_workspace_content(
            &WorkspaceSearchQuery {
                query: "Cafe_Token".into(),
                canvas_id: None,
                limit: None,
            },
            &[secret_plaintext.to_string()],
        )
        .expect("redaction search");
    assert_eq!(redact_hits.len(), 1);
    assert!(!redact_hits[0].snippet.contains(secret_plaintext));
    assert!(!redact_hits[0].snippet.contains("ghp_1234567890abcdef"));
    assert!(redact_hits[0].snippet.contains("[REDACTED]"));

    // Searching directly for the secret plaintext must NOT return a match
    let secret_query_hits = store
        .search_workspace_content(
            &WorkspaceSearchQuery {
                query: secret_plaintext.into(),
                canvas_id: None,
                limit: None,
            },
            &[secret_plaintext.to_string()],
        )
        .expect("secret query search");
    assert!(secret_query_hits.is_empty());
}

#[test]
fn searches_30_artifacts_and_10000_messages_within_latency_budget() {
    let store = in_memory_store();

    for i in 0..35 {
        let id = format!("com.pulsehub.artifact.perf-{i}");
        let aid = format!("perf-{i}");
        let pkg = make_artifact(
            &id,
            &aid,
            &format!("Perf Doc {i}"),
            WidgetArtifactKind::Markdown,
            None,
        );
        store
            .upsert_widget(&pkg, 1000 + i)
            .expect("upsert perf widget");
        store
            .upsert_layout(&make_layout("default", &id))
            .expect("layout perf");
        let body = if i == 17 {
            "Detailed latency report with needle perf_target_00274 confirmed".to_string()
        } else {
            format!("Standard operational summary paragraph number {i} without match")
        };
        store
            .save_widget_state(
                &id,
                &json!({ "blocks": [{ "type": "markdown", "content": body }] }),
                2000 + i,
            )
            .expect("state perf");
    }

    for s_idx in 0..5 {
        let sid = format!("acp-perf-{s_idx}");
        let sess = make_session(
            &sid,
            "default",
            &format!("Perf Session {s_idx}"),
            10_000 + s_idx,
            false,
        );
        store.upsert_acp_session(&sess).expect("upsert perf sess");
        let mut entries = Vec::with_capacity(2_000);
        for m_idx in 1..=2_000 {
            let kind = if m_idx % 2 == 0 {
                AcpTimelineMessageKind::Assistant
            } else {
                AcpTimelineMessageKind::User
            };
            let text = if s_idx == 2 && m_idx == 420 {
                "Found perf_target_00274 in historical regression log".to_string()
            } else {
                format!("Routine conversation message {m_idx} in session {s_idx}")
            };
            entries.push(make_msg(m_idx, kind, &text, 10_000 + m_idx as i64));
        }
        store
            .upsert_acp_timeline_items_batch(&sid, &entries, 10_000 + s_idx)
            .expect("append perf timeline");
    }

    let started = Instant::now();
    let hits = store
        .search_workspace_content(
            &WorkspaceSearchQuery {
                query: "perf_target_00274".into(),
                canvas_id: None,
                limit: Some(20),
            },
            &[],
        )
        .expect("perf search");
    let elapsed_ms = started.elapsed().as_millis();

    assert_eq!(hits.len(), 2);
    assert!(
        elapsed_ms < 250,
        "workspace search on 35 cards + 10,000 messages took {elapsed_ms}ms"
    );
}
