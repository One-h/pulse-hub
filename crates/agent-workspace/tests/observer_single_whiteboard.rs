mod common;

use agent_workspace::{
    build_existing_artifacts_summary_for_session, build_mcp_observer_instructions,
    build_observer_incremental_prompt, build_observer_system_prompt,
    canonical_observer_board_artifact_id, canonical_observer_graph_artifact_id,
    resolve_rich_artifact_widget, AcpSessionPool, JsonRpcRequest, McpRequestContext, McpServer,
};
use common::{create_temp_dir, in_memory_bus, make_node_session_spec, structured_content};
use hub_contracts::artifact::WidgetArtifactKind;
use hub_contracts::desktop::ResolvedLocale;
use serde_json::{json, Value};
use std::sync::Arc;

async fn call_with_ctx(
    mcp: &McpServer,
    id: u64,
    tool: &str,
    arguments: Value,
    ctx: McpRequestContext,
) -> agent_workspace::JsonRpcResponse {
    mcp.handle_request(
        JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(id)),
            method: "tools/call".into(),
            params: json!({
                "name": tool,
                "arguments": arguments,
            }),
        },
        ctx,
    )
    .await
}

#[test]
fn canonical_observer_board_and_graph_ids_normalize_session_ids() {
    assert_eq!(
        canonical_observer_board_artifact_id("acp-ee4981f2"),
        "observer-acp-ee4981f2"
    );
    assert_eq!(
        canonical_observer_graph_artifact_id("acp-ee4981f2"),
        "observer-graph-acp-ee4981f2"
    );

    let weird = canonical_observer_board_artifact_id("  ACP:Session/Weird Name!!  ");
    assert!(weird.starts_with("observer-acp-session-weird-name"));
    assert!(weird.len() <= 72);
    assert!(weird
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '-' | '_' | '.')));

    let long_sid = "acp-".to_string() + &"x".repeat(100);
    let long_board = canonical_observer_board_artifact_id(&long_sid);
    let long_graph = canonical_observer_graph_artifact_id(&long_sid);
    assert!(long_board.len() <= 72);
    assert!(long_graph.len() <= 72);
    assert_ne!(long_board, long_graph);
}

#[tokio::test]
async fn observer_locks_single_whiteboard_across_turns_blocks_duplicates_and_allows_recreate_after_archive_or_delete(
) {
    let (store, bus) = in_memory_bus();
    let dir = create_temp_dir("pulse-hub-issue-350-single-wb");
    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        String::new(),
        "tok".into(),
    ));
    let mcp = McpServer::new(store.clone(), bus.clone(), dir.clone(), "tok".into())
        .with_acp_pool(pool.clone());
    pool.register_session(make_node_session_spec(
        "acp-main-350",
        "claude",
        "Main Session",
        dir.to_str().expect("dir"),
        "",
    ))
    .await;

    let mut bus_rx = bus.subscribe();
    let obs_ctx =
        McpRequestContext::with_observer_target(Some("acp-observer-acp-main-350"), "acp-main-350");

    // Turn 1: observer passes an arbitrary ad-hoc artifactId -> must converge to `observer-acp-main-350`
    let r1 = call_with_ctx(
        &mcp,
        1,
        "canvas_deliver",
        json!({
            "artifactId": "any-ad-hoc-slug",
            "kind": "rich",
            "title": "Round 1: 根因定位",
            "summary": "排查请求超时问题",
            "content": {
                "surface": "whiteboard",
                "blocks": [
                    {
                        "id": "round1-callout",
                        "type": "callout",
                        "tone": "accent",
                        "title": "Round 1 假设",
                        "detail": "疑似连接池未复用"
                    },
                    {
                        "type": "sketch",
                        "layout": "stack",
                        "shapes": [
                            { "id": "r1-probe", "kind": "rect", "text": "探针 A：复用率 12%", "color": "orange", "fill": true },
                            { "id": "r1-root", "kind": "ellipse", "text": "定位：每次新建 Client", "color": "blue", "fill": true },
                            { "id": "r1-arr", "kind": "arrow", "from": "r1-probe", "to": "r1-root" }
                        ]
                    }
                ]
            }
        }),
        obs_ctx.clone(),
    )
    .await;
    assert!(r1.error.is_none(), "turn 1 deliver failed: {:?}", r1.error);
    let c1 = structured_content(&r1);
    assert_eq!(c1["artifactId"], json!("observer-acp-main-350"));
    assert_eq!(
        c1["widgetId"],
        json!("com.pulsehub.artifact.observer-acp-main-350")
    );
    assert_eq!(c1["stepSeq"], json!(1));
    assert_eq!(c1["sketchBlockIds"], json!(["sketch-main"]));

    // Turn 2 & Turn 3: attempting to create a 2nd/3rd rich card with ad-hoc IDs MUST be blocked
    // with actionable self-healing guidance pointing to `observer-acp-main-350`.
    for (req_id, bad_slug) in [(2, "round-2-new-card"), (3, "round-3-followup-brief")] {
        let blocked = call_with_ctx(
            &mcp,
            req_id,
            "canvas_deliver",
            json!({
                "artifactId": bad_slug,
                "kind": "rich",
                "title": "Duplicate Card Attempt",
                "content": {
                    "blocks": [
                        { "type": "callout", "title": "Should not create 2nd card", "tone": "warning" }
                    ]
                }
            }),
            obs_ctx.clone(),
        )
        .await;
        let err = blocked
            .error
            .as_ref()
            .expect("duplicate observer rich deliver must be rejected");
        assert!(
            err.message.contains("observer-acp-main-350"),
            "rejection message must point to canonical artifactId: {}",
            err.message
        );
        assert!(
            err.message.contains("sketch-main") && err.message.contains("r1-root"),
            "rejection message must include existing sketch blockId & shapeIds: {}",
            err.message
        );
        assert!(
            err.message.contains("round1-callout"),
            "rejection message must list fadeable top-level blockIds: {}",
            err.message
        );
        assert!(
            err.message.contains("canvas_rich_patch"),
            "rejection message must guide caller to canvas_rich_patch: {}",
            err.message
        );
        let data = err.data.as_ref().expect("structured conflict data");
        assert_eq!(data["code"], json!("OBSERVER_SINGLE_BOARD_EXISTS"));
        assert_eq!(data["artifactId"], json!("observer-acp-main-350"));
    }

    // Strict invariant: exactly 1 observer rich widget exists for acp-main-350
    let rich_widgets: Vec<_> = store
        .list_widgets()
        .expect("list widgets")
        .into_iter()
        .filter(|w| {
            w.manifest.artifact.as_ref().is_some_and(|a| {
                a.archived_at.is_none()
                    && a.source_session_id.as_deref() == Some("acp-main-350")
                    && a.kind == WidgetArtifactKind::Rich
            })
        })
        .collect();
    assert_eq!(rich_widgets.len(), 1);
    assert_eq!(
        rich_widgets[0]
            .manifest
            .artifact
            .as_ref()
            .map(|a| a.artifact_id.as_str()),
        Some("observer-acp-main-350")
    );

    // Turn 2 self-heals via canvas_rich_patch: updates title, fades Round 1 blocks, appends Round 2 section
    let patch2 = call_with_ctx(
        &mcp,
        4,
        "canvas_rich_patch",
        json!({
            "artifactId": "observer-acp-main-350",
            "title": "Round 2: 连接池修复与并发验证",
            "subtitle": "跨轮演进 · 上方旧段已灰化",
            "note": "Turn 2: 灰化 Round 1 并追加连接池修复阶段",
            "ops": [
                {
                    "op": "update_block",
                    "blockId": "round1-callout",
                    "patch": { "faded": true }
                },
                {
                    "op": "update_block",
                    "blockId": "sketch-main",
                    "patch": { "faded": true }
                },
                {
                    "op": "append_block",
                    "block": {
                        "id": "round2-callout",
                        "type": "callout",
                        "tone": "success",
                        "title": "Round 2 修复方案",
                        "detail": "复用共享 HTTP Client 连接池"
                    }
                },
                {
                    "op": "append_block",
                    "block": {
                        "id": "sketch-round2",
                        "type": "sketch",
                        "layout": "stack",
                        "shapes": [
                            { "id": "r2-pool", "kind": "rect", "text": "共享连接池 (max_idle=16)", "color": "teal", "fill": true },
                            { "id": "r2-ok", "kind": "ellipse", "text": "P95 延迟 18ms", "color": "green", "fill": true },
                            { "id": "r2-arr", "kind": "arrow", "from": "r2-pool", "to": "r2-ok", "color": "green" }
                        ]
                    }
                }
            ]
        }),
        obs_ctx.clone(),
    )
    .await;
    assert!(patch2.error.is_none(), "patch2 failed: {:?}", patch2.error);
    let p2 = structured_content(&patch2);
    assert_eq!(p2["stepSeq"], json!(2));
    assert_eq!(p2["title"], json!("Round 2: 连接池修复与并发验证"));

    // Turn 3: fade Round 2, update title again, append final checklist + extend sketch-round2
    let patch3 = call_with_ctx(
        &mcp,
        5,
        "canvas_rich_patch",
        json!({
            "artifactId": "observer-acp-main-350",
            "title": "Round 3: 压测闭环与交付验收",
            "note": "Turn 3: 终态验收",
            "ops": [
                {
                    "op": "update_block",
                    "blockId": "round2-callout",
                    "patch": { "faded": true }
                },
                {
                    "op": "append_items",
                    "blockId": "sketch-round2",
                    "items": [
                        { "id": "r3-done", "kind": "ellipse", "text": "全量回归 100% 通过", "color": "green", "fill": true },
                        { "id": "r3-arr", "kind": "arrow", "from": "r2-ok", "to": "r3-done", "color": "green" }
                    ]
                },
                {
                    "op": "append_block",
                    "block": {
                        "id": "round3-checklist",
                        "type": "checklist",
                        "label": "最终验收项",
                        "items": [
                            { "id": "c1", "label": "连接池复用验证", "checked": true, "tone": "success" },
                            { "id": "c2", "label": "单白板连续回放", "checked": true, "tone": "success" }
                        ]
                    }
                }
            ]
        }),
        obs_ctx.clone(),
    )
    .await;
    assert!(patch3.error.is_none(), "patch3 failed: {:?}", patch3.error);
    let p3 = structured_content(&patch3);
    assert_eq!(p3["stepSeq"], json!(3));
    assert_eq!(p3["title"], json!("Round 3: 压测闭环与交付验收"));

    let (_, patched_pkg) =
        resolve_rich_artifact_widget(&store, "observer-acp-main-350").expect("resolve board");
    assert_eq!(patched_pkg.manifest.name, "Round 3: 压测闭环与交付验收");
    let state3 = store
        .get_widget_state(&patched_pkg.manifest.id)
        .expect("state")
        .expect("present")
        .state;
    assert_eq!(state3["title"], json!("Round 3: 压测闭环与交付验收"));
    assert_eq!(state3["blocks"][0]["faded"], json!(true));
    assert_eq!(state3["blocks"][1]["faded"], json!(true));
    assert_eq!(state3["blocks"][2]["faded"], json!(true));
    assert_ne!(state3["blocks"][3]["faded"], json!(true));
    assert_eq!(state3["blocks"][4]["id"], json!("round3-checklist"));

    // Verify hub.widget.updated broadcast carries updated title on patch
    let mut saw_round3_title_event = false;
    while let Ok(evt) = bus_rx.try_recv() {
        if evt.topic == "hub.widget.updated"
            && evt.payload.get("artifactId") == Some(&json!("observer-acp-main-350"))
            && evt.payload.get("title") == Some(&json!("Round 3: 压测闭环与交付验收"))
        {
            saw_round3_title_event = true;
        }
    }
    assert!(
        saw_round3_title_event,
        "expected hub.widget.updated to broadcast updated title"
    );

    // Verify continuous cross-turn rich_history
    let meta = store
        .get_rich_history_meta("observer-acp-main-350", &patched_pkg.manifest.id)
        .expect("history meta");
    assert_eq!(meta.total_steps, 3);
    assert_eq!(meta.latest_seq, 3);
    let snap1 = store
        .read_rich_step_snapshot("observer-acp-main-350", &patched_pkg.manifest.id, Some(1))
        .expect("snap1");
    assert_eq!(snap1.state["title"], json!("Round 1: 根因定位"));
    assert_eq!(snap1.state["blocks"].as_array().map(Vec::len), Some(2));

    // Verify observer graph also locks to a single `observer-graph-<main_session_id>`
    let g1 = call_with_ctx(
        &mcp,
        6,
        "canvas_deliver",
        json!({
            "artifactId": "ad-hoc-graph-1",
            "kind": "graph",
            "title": "排查分支图",
            "content": { "nodes": [{ "id": "n1", "title": "Root", "status": "active" }] }
        }),
        obs_ctx.clone(),
    )
    .await;
    assert!(g1.error.is_none(), "graph deliver failed: {:?}", g1.error);
    assert_eq!(
        structured_content(&g1)["artifactId"],
        json!("observer-graph-acp-main-350")
    );
    let g2_blocked = call_with_ctx(
        &mcp,
        7,
        "canvas_deliver",
        json!({
            "artifactId": "ad-hoc-graph-2",
            "kind": "graph",
            "title": "Duplicate Graph",
            "content": { "nodes": [{ "id": "n2", "title": "Dup", "status": "active" }] }
        }),
        obs_ctx.clone(),
    )
    .await;
    let g2_err = g2_blocked
        .error
        .as_ref()
        .expect("2nd observer graph must be blocked");
    assert!(g2_err.message.contains("observer-graph-acp-main-350"));
    assert!(g2_err.message.contains("canvas_graph_patch"));

    // Archiving old observer board lets next turn recreate `observer-acp-main-350` cleanly
    let mut archived_pkg = patched_pkg.clone();
    if let Some(ref mut art) = archived_pkg.manifest.artifact {
        art.archived_at = Some(123_456);
    }
    store
        .upsert_widget(&archived_pkg, 123_456)
        .expect("archive");

    let recreated_after_archive = call_with_ctx(
        &mcp,
        8,
        "canvas_deliver",
        json!({
            "artifactId": "fresh-after-archive",
            "kind": "rich",
            "title": "归档后重建白板",
            "content": {
                "blocks": [
                    { "id": "post-arch", "type": "callout", "title": "新轮次起点", "tone": "accent" }
                ]
            }
        }),
        obs_ctx.clone(),
    )
    .await;
    assert!(
        recreated_after_archive.error.is_none(),
        "recreate after archive failed: {:?}",
        recreated_after_archive.error
    );
    assert_eq!(
        structured_content(&recreated_after_archive)["artifactId"],
        json!("observer-acp-main-350")
    );
    let after_arch_pkg = store
        .get_widget("com.pulsehub.artifact.observer-acp-main-350")
        .expect("get widget")
        .expect("exists");
    assert_eq!(
        after_arch_pkg
            .manifest
            .artifact
            .as_ref()
            .and_then(|a| a.archived_at),
        None
    );

    // Deleting old observer board also lets next turn recreate `observer-acp-main-350` cleanly
    assert!(store
        .delete_widget("com.pulsehub.artifact.observer-acp-main-350")
        .expect("delete"));
    let recreated_after_delete = call_with_ctx(
        &mcp,
        9,
        "canvas_deliver",
        json!({
            "artifactId": "fresh-after-delete",
            "kind": "rich",
            "title": "删除后重建白板",
            "content": {
                "blocks": [
                    { "id": "post-del", "type": "callout", "title": "全新起点", "tone": "success" }
                ]
            }
        }),
        obs_ctx,
    )
    .await;
    assert!(
        recreated_after_delete.error.is_none(),
        "recreate after delete failed: {:?}",
        recreated_after_delete.error
    );
    assert_eq!(
        structured_content(&recreated_after_delete)["artifactId"],
        json!("observer-acp-main-350")
    );

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn main_session_exempt_from_observer_single_board_and_summary_surfaces_canonical_board() {
    let (store, bus) = in_memory_bus();
    let dir = create_temp_dir("pulse-hub-issue-350-main-exempt");
    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        String::new(),
        "tok".into(),
    ));
    let mcp =
        McpServer::new(store.clone(), bus, dir.clone(), "tok".into()).with_acp_pool(pool.clone());
    pool.register_session(make_node_session_spec(
        "acp-main-exempt",
        "claude",
        "Main Session",
        dir.to_str().expect("dir"),
        "",
    ))
    .await;

    let main_ctx = McpRequestContext::with_session_id("acp-main-exempt");
    let obs_ctx = McpRequestContext::with_observer_target(
        Some("acp-observer-acp-main-exempt"),
        "acp-main-exempt",
    );

    // Main session delivers multiple independent formal deliverables including multiple `rich` cards
    for (idx, (aid, kind, title, content)) in [
        (
            "formal-report-1",
            "rich",
            "正式报告 A",
            json!({ "blocks": [{ "id": "f1", "type": "kpi", "label": "SLA", "value": "99.9%" }] }),
        ),
        (
            "formal-report-2",
            "rich",
            "正式报告 B",
            json!({ "blocks": [{ "id": "f2", "type": "callout", "title": "正式结论", "tone": "success" }] }),
        ),
        (
            "formal-doc-md",
            "markdown",
            "架构文档",
            json!("# Architecture\n\nDetails"),
        ),
        (
            "formal-proto-html",
            "html",
            "交互原型",
            json!("<!doctype html><html><body><h1>Demo</h1></body></html>"),
        ),
        (
            "formal-pr-350",
            "pr",
            "PR #350",
            json!({ "url": "https://github.com/One-h/pulse-hub/pull/350", "status": "open" }),
        ),
    ]
    .into_iter()
    .enumerate()
    {
        let resp = call_with_ctx(
            &mcp,
            (idx + 1) as u64,
            "canvas_deliver",
            json!({
                "artifactId": aid,
                "kind": kind,
                "title": title,
                "content": content,
            }),
            main_ctx.clone(),
        )
        .await;
        assert!(
            resp.error.is_none(),
            "main session deliver '{aid}' should not be restricted: {:?}",
            resp.error
        );
        assert_eq!(structured_content(&resp)["artifactId"], json!(aid));
    }

    // Observer delivers its own single whiteboard without colliding with main session's `formal-report-*`
    let obs_resp = call_with_ctx(
        &mcp,
        20,
        "canvas_deliver",
        json!({
            "artifactId": "sidecar-ad-hoc",
            "kind": "rich",
            "title": "伴随白板主视图",
            "content": {
                "surface": "whiteboard",
                "blocks": [
                    { "id": "old-done", "type": "callout", "faded": true, "title": "已沉淀", "tone": "muted" },
                    { "id": "active-step", "type": "callout", "title": "当前轮", "tone": "accent" },
                    {
                        "type": "sketch",
                        "layout": "stack",
                        "shapes": [
                            { "id": "s1", "kind": "rect", "text": "Step 1", "color": "blue", "fill": true }
                        ]
                    }
                ]
            }
        }),
        obs_ctx,
    )
    .await;
    assert!(
        obs_resp.error.is_none(),
        "observer deliver failed: {:?}",
        obs_resp.error
    );
    assert_eq!(
        structured_content(&obs_resp)["artifactId"],
        json!("observer-acp-main-exempt")
    );

    // Summary must pin [CANONICAL OBSERVER BOARD] at the top, expose fadeableBlockIds & sketch tags,
    // and clearly separate [MAIN SESSION ARTIFACT] items below.
    let summary = build_existing_artifacts_summary_for_session(&store, "acp-main-exempt", &[]);
    let lines: Vec<&str> = summary.lines().collect();
    assert!(
        lines.first().is_some_and(|l| l
            .starts_with("- [CANONICAL OBSERVER BOARD] artifactId=\"observer-acp-main-exempt\"")),
        "canonical observer board must be pinned first in summary:\n{summary}"
    );
    assert!(
        summary.contains("fadeableBlockIds=[active-step(callout),sketch-main(sketch)]"),
        "summary must list fadeable top-level blockIds:\n{summary}"
    );
    assert!(
        summary.contains("fadedBlockIds=[old-done]"),
        "summary must list already-faded blockIds:\n{summary}"
    );
    assert!(
        summary.contains("[sketch blockId=\"sketch-main\" shapes=\"s1\"]"),
        "summary must include sketch blockId and tail shapeIds:\n{summary}"
    );
    assert!(
        summary.contains("[MAIN SESSION ARTIFACT] artifactId=\"formal-report-1\"")
            && summary.contains("[MAIN SESSION ARTIFACT] artifactId=\"formal-doc-md\""),
        "summary must distinguish main-session independent artifacts:\n{summary}"
    );

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn bilingual_observer_prompts_and_schema_budget_enforce_single_whiteboard_cross_turn_fade() {
    for locale in [ResolvedLocale::ZhCn, ResolvedLocale::EnUs] {
        let obs_mcp = build_mcp_observer_instructions("acp-350", locale);
        let obs_sys = build_observer_system_prompt("acp-350", "default", locale);
        let board_title = match locale {
            ResolvedLocale::ZhCn => "排查",
            ResolvedLocale::EnUs => "Triage",
        };
        let obs_inc = build_observer_incremental_prompt(
            "acp-350",
            "default",
            "running",
            1,
            4,
            &format!("- [CANONICAL OBSERVER BOARD] artifactId=\"observer-acp-350\" kind=rich title=\"{board_title}\" v1 fadeableBlockIds=[r1-c(callout),sketch-main(sketch)] [sketch blockId=\"sketch-main\" shapes=\"s1\"]"),
            "[seq=2 User] Follow-up question",
            1,
            4,
            false,
            locale,
        );

        for text in [&obs_mcp, &obs_sys, &obs_inc] {
            assert!(
                text.contains("observer-acp-350"),
                "prompt missing canonical observer board ID for {:?}:\n{text}",
                locale
            );
            assert!(
                text.contains("faded: true"),
                "prompt missing faded: true instruction for {:?}:\n{text}",
                locale
            );
            assert!(
                text.contains("append_block"),
                "prompt missing append_block instruction for {:?}:\n{text}",
                locale
            );
            assert!(
                text.contains("append_items"),
                "prompt missing append_items instruction for {:?}:\n{text}",
                locale
            );
            assert!(
                text.contains("title"),
                "prompt missing title update instruction for {:?}:\n{text}",
                locale
            );
        }

        if matches!(locale, ResolvedLocale::EnUs) {
            for text in [&obs_mcp, &obs_sys, &obs_inc] {
                assert!(
                    !text.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)),
                    "en-US observer prompt must not contain CJK characters:\n{text}"
                );
            }
        }
    }

    let tools = McpServer::tool_definitions();
    for tool_name in ["canvas_deliver", "canvas_rich_patch"] {
        let tool = tools
            .as_array()
            .expect("tools array")
            .iter()
            .find(|t| t.get("name").and_then(Value::as_str) == Some(tool_name))
            .expect("tool exists");
        let bytes = serde_json::to_string(tool).expect("serialize").len();
        assert!(
            bytes <= 3_000,
            "{tool_name} schema exceeded 3000 B: {bytes} B"
        );
    }
}
