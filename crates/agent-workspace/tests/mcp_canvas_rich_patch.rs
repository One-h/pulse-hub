mod common;

use agent_workspace::{
    build_auto_deliver_artifacts_guidance_for_locale, build_canvas_rich_patch_reply_hint,
    build_default_acp_context_prompt_for_locale, JsonRpcRequest,
};
use common::{call_mcp_tool, in_memory_bus, structured_content, test_mcp_server_from_bus};
use hub_contracts::desktop::{DesktopSettings, LocalePreference, ResolvedLocale};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::path::PathBuf;

const EXPECTED_RICH_BLOCKS: [&str; 18] = [
    "kpi",
    "progress",
    "sparkline",
    "bar_chart",
    "status_grid",
    "table",
    "checklist",
    "timeline",
    "log",
    "media_compare",
    "image",
    "markdown",
    "callout",
    "flow",
    "sketch",
    "row",
    "grid",
    "tabs",
];

fn has_cjk(text: &str) -> bool {
    text.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c))
}

/// Recursively validate strict JSON Schema compatibility (AGY / Gemini / OpenAI function validators):
/// every `"type": "array"` node MUST define `"items"`.
fn assert_strict_array_items(node: &Value, path: &str) {
    if let Some(obj) = node.as_object() {
        if obj.get("type").and_then(Value::as_str) == Some("array") {
            assert!(
                obj.get("items").is_some(),
                "strict JSON Schema violation at {path}: array schema missing 'items'"
            );
        }
        for (k, v) in obj {
            assert_strict_array_items(v, &format!("{path}.{k}"));
        }
    } else if let Some(arr) = node.as_array() {
        for (idx, item) in arr.iter().enumerate() {
            assert_strict_array_items(item, &format!("{path}[{idx}]"));
        }
    }
}

#[tokio::test]
async fn tools_list_exposes_canvas_rich_patch_with_strict_schema_and_locale_neutral_description() {
    let (store, bus) = in_memory_bus();
    let mcp = test_mcp_server_from_bus(
        &store,
        &bus,
        std::env::temp_dir().join("pulse-hub-test-rich-patch-schema"),
        "tok",
    );

    let resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(1)),
            method: "tools/list".into(),
            params: json!({}),
        })
        .await;
    assert!(resp.error.is_none(), "tools/list failed: {:?}", resp.error);

    let tools = resp
        .result
        .expect("tools/list result")
        .get("tools")
        .and_then(Value::as_array)
        .cloned()
        .expect("tools array");

    let tool = tools
        .iter()
        .find(|t| t.get("name").and_then(Value::as_str) == Some("canvas_rich_patch"))
        .expect("canvas_rich_patch must be registered in tools/list");

    // 1. Description stays language-neutral and documents locale alignment
    let desc = tool
        .get("description")
        .and_then(Value::as_str)
        .expect("canvas_rich_patch description");
    for required in [
        "[Pulse Hub Context]",
        "canvas_context.appLocale",
        "explicitly requested by the user",
        "verbatim",
        "update_block",
        "replace_block",
        "append_block",
        "append_items",
        "upsert_tab",
    ] {
        assert!(
            desc.contains(required),
            "canvas_rich_patch description missing '{required}': {desc}"
        );
    }
    for hardcoded in ["zh-CN", "en-US", "Chinese", "English", "简体中文"] {
        assert!(
            !desc.contains(hardcoded),
            "canvas_rich_patch description must not hardcode '{hardcoded}': {desc}"
        );
    }

    // 2. Strict JSON Schema validator checks
    let input_schema = tool
        .get("inputSchema")
        .expect("canvas_rich_patch inputSchema");
    assert_strict_array_items(input_schema, "canvas_rich_patch.inputSchema");

    let required_fields: Vec<&str> = input_schema
        .pointer("/required")
        .and_then(Value::as_array)
        .expect("required array")
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert_eq!(required_fields, vec!["artifactId"]);

    let op_variants = input_schema
        .pointer("/properties/ops/items/oneOf")
        .and_then(Value::as_array)
        .expect("ops[].oneOf");
    let op_enum: Vec<&str> = op_variants
        .iter()
        .filter_map(|v| v.pointer("/properties/op/enum/0").and_then(Value::as_str))
        .collect();
    assert_eq!(
        op_enum,
        vec![
            "update_block",
            "replace_block",
            "append_block",
            "append_items",
            "upsert_tab"
        ]
    );

    let find_op = |name: &str| {
        op_variants
            .iter()
            .find(|v| v.pointer("/properties/op/enum/0").and_then(Value::as_str) == Some(name))
            .unwrap_or_else(|| panic!("missing RichPatchOp variant '{name}'"))
    };

    assert_eq!(
        find_op("update_block").pointer("/properties/patch/additionalProperties"),
        Some(&json!(true)),
        "update_block.patch must set additionalProperties: true"
    );
    assert_eq!(
        find_op("replace_block").pointer("/properties/block/$ref"),
        Some(&json!("#/definitions/RichBlock")),
        "replace_block.block must reference #/definitions/RichBlock"
    );
    assert_eq!(
        find_op("append_block").pointer("/properties/block/$ref"),
        Some(&json!("#/definitions/RichBlock")),
        "append_block.block must reference #/definitions/RichBlock"
    );
    assert_eq!(
        find_op("upsert_tab").pointer("/properties/tab/$ref"),
        Some(&json!("#/definitions/RichTabItem")),
        "upsert_tab.tab must reference #/definitions/RichTabItem"
    );
    assert_eq!(
        input_schema.pointer("/definitions/RichTabItem/properties/blocks/items/$ref"),
        Some(&json!("#/definitions/RichBlock")),
        "RichTabItem.blocks.items must reference #/definitions/RichBlock"
    );

    let append_item_branches = find_op("append_items")
        .pointer("/properties/items/items/anyOf")
        .and_then(Value::as_array)
        .expect("append_items items.anyOf");
    let append_obj_branch = append_item_branches
        .iter()
        .find(|b| b.get("type").and_then(Value::as_str) == Some("object"))
        .expect("object branch in append_items items.anyOf");
    assert_eq!(
        append_obj_branch.get("additionalProperties"),
        Some(&json!(true)),
        "append_items object branch must set additionalProperties: true"
    );

    // Verify RichBlock definition covers all 18 canonical Rich Blocks
    let expected_blocks: BTreeSet<String> = EXPECTED_RICH_BLOCKS
        .iter()
        .map(|s| (*s).to_string())
        .collect();
    let actual: BTreeSet<String> = input_schema
        .pointer("/definitions/RichBlock/oneOf")
        .and_then(Value::as_array)
        .expect("definitions.RichBlock.oneOf")
        .iter()
        .filter_map(|v| v.pointer("/properties/type/enum/0").and_then(Value::as_str))
        .map(ToString::to_string)
        .collect();
    assert_eq!(actual, expected_blocks, "RichBlock variant enum mismatch");
}

#[tokio::test]
async fn canvas_rich_patch_supports_all_five_ops_recursive_targeting_and_top_level_metadata() {
    let (store, bus) = in_memory_bus();
    let mcp = test_mcp_server_from_bus(
        &store,
        &bus,
        std::env::temp_dir().join("pulse-hub-test-rich-patch-ops"),
        "tok",
    );

    store
        .save_desktop_settings(
            &DesktopSettings {
                locale: LocalePreference::ZhCn,
                ..DesktopSettings::default()
            },
            1000,
        )
        .expect("save zh-CN locale");

    // 1. Seed rich brief card with nested row, grid, tabs, timeline, checklist, table, and log
    let deliver_resp = call_mcp_tool(
        &mcp,
        1,
        "canvas_deliver",
        json!({
            "artifactId": "rollout-brief-259",
            "kind": "rich",
            "title": "灰度发布追踪",
            "summary": "正在监控首批 10% 流量",
            "content": {
                "badge": "排查中",
                "badgeTone": "warning",
                "footer": "initial snapshot",
                "blocks": [
                    {
                        "type": "row",
                        "id": "kpi-row",
                        "children": [
                            { "type": "kpi", "id": "kpi-p95", "label": "P95 延迟", "value": "420ms", "tone": "danger" },
                            { "type": "progress", "id": "prog-rollout", "label": "灰度进度", "value": 10, "max": 100 }
                        ]
                    },
                    {
                        "type": "grid",
                        "id": "diag-grid",
                        "columns": 2,
                        "children": [
                            {
                                "type": "status_grid",
                                "id": "grid-services",
                                "items": [
                                    { "label": "Gateway", "status": "ok", "detail": "12ms" }
                                ]
                            },
                            {
                                "type": "bar_chart",
                                "id": "chart-latency",
                                "unit": "ms",
                                "items": [
                                    { "label": "Baseline", "value": 38 }
                                ]
                            }
                        ]
                    },
                    {
                        "type": "timeline",
                        "id": "tl-steps",
                        "items": [
                            { "title": "启动 10% 灰度", "status": "done", "time": "10:00" }
                        ]
                    },
                    {
                        "type": "checklist",
                        "id": "chk-qa",
                        "items": [
                            { "id": "c1", "label": "确认监控面板指标", "checked": true }
                        ]
                    },
                    {
                        "type": "table",
                        "id": "tbl-metrics",
                        "columns": [
                            { "key": "service", "label": "服务" },
                            { "key": "p95", "label": "P95" }
                        ],
                        "rows": [
                            { "service": "checkout", "p95": "420ms" }
                        ]
                    },
                    {
                        "type": "log",
                        "id": "log-stream",
                        "entries": [
                            { "time": "10:01", "level": "warn", "message": "pool saturation detected" }
                        ]
                    },
                    {
                        "type": "tabs",
                        "id": "main-tabs",
                        "defaultTab": "overview",
                        "tabs": [
                            {
                                "id": "overview",
                                "label": "概览",
                                "blocks": [
                                    { "type": "markdown", "id": "md-summary", "content": "初步排查中…" },
                                    {
                                        "type": "row",
                                        "children": [
                                            { "type": "kpi", "id": "tab-kpi", "label": "连接池等待", "value": 48, "tone": "danger" }
                                        ]
                                    }
                                ]
                            }
                        ]
                    }
                ]
            }
        }),
    )
    .await;
    assert!(
        deliver_resp.error.is_none(),
        "initial canvas_deliver failed: {:?}",
        deliver_resp.error
    );

    let mut rx = bus.subscribe();

    // 2. Patch with metadata refresh + all 5 op types including recursive row/grid/tabs targeting
    let patch_resp = call_mcp_tool(
        &mcp,
        2,
        "canvas_rich_patch",
        json!({
            "artifactId": "rollout-brief-259",
            "subtitle": "连接池扩容至 64 后延迟已恢复正常",
            "badge": "根因已定位",
            "badgeTone": "success",
            "footer": "Updated after DB pool fix",
            "ops": [
                {
                    "op": "update_block",
                    "blockId": "kpi-p95",
                    "patch": { "value": "48ms", "delta": "-88%", "tone": "success" }
                },
                {
                    "op": "update_block",
                    "blockId": "prog-rollout",
                    "patch": { "value": 60, "detail": "60% 流量稳定" }
                },
                {
                    "op": "update_block",
                    "blockId": "tab-kpi",
                    "patch": { "value": 0, "tone": "success" }
                },
                {
                    "op": "replace_block",
                    "blockId": "md-summary",
                    "block": {
                        "type": "markdown",
                        "content": "**根因**：连接池上限 32 在高峰打满，扩容至 64 后恢复。"
                    }
                },
                {
                    "op": "append_items",
                    "blockId": "tl-steps",
                    "items": [
                        { "title": "定位 DB 连接池打满", "status": "done", "time": "10:08" },
                        { "title": "推进 60% 灰度验证", "status": "active", "time": "10:15" }
                    ]
                },
                {
                    "op": "append_items",
                    "blockId": "chk-qa",
                    "items": [
                        { "id": "c2", "label": "回放压测 P95 < 60ms", "checked": true }
                    ]
                },
                {
                    "op": "append_items",
                    "blockId": "grid-services",
                    "items": [
                        { "label": "DB Pool", "status": "ok", "detail": "24/64" }
                    ]
                },
                {
                    "op": "append_items",
                    "blockId": "chart-latency",
                    "items": [
                        { "label": "After Fix", "value": 48, "compareValue": 420 }
                    ]
                },
                {
                    "op": "append_items",
                    "blockId": "tbl-metrics",
                    "items": [
                        { "service": "checkout (fixed)", "p95": "48ms" },
                        ["payments", "29ms"]
                    ]
                },
                {
                    "op": "append_items",
                    "blockId": "log-stream",
                    "items": [
                        "10:12 pool limit raised 32 -> 64",
                        { "time": "10:15", "level": "info", "message": "p95 stabilized at 48ms" }
                    ]
                },
                {
                    "op": "append_block",
                    "tabId": "overview",
                    "block": {
                        "type": "kpi",
                        "id": "tab-err-rate",
                        "label": "错误率",
                        "value": "0.01%",
                        "tone": "success"
                    }
                },
                {
                    "op": "upsert_tab",
                    "blockId": "main-tabs",
                    "tab": {
                        "id": "evidence",
                        "label": "证据链",
                        "badge": "1",
                        "blocks": [
                            { "type": "markdown", "content": "pg_stat_activity waiting=48" }
                        ]
                    }
                },
                {
                    "op": "append_block",
                    "block": {
                        "type": "markdown",
                        "id": "md-footer-note",
                        "content": "下一步：观察 15 分钟后推全量。"
                    }
                }
            ]
        }),
    )
    .await;

    assert!(
        patch_resp.error.is_none(),
        "canvas_rich_patch failed: {:?}",
        patch_resp.error
    );
    let out = structured_content(&patch_resp);
    assert_eq!(out["ok"], json!(true));
    assert_eq!(
        out["widgetId"],
        json!("com.pulsehub.artifact.rollout-brief-259")
    );
    assert_eq!(out["artifactId"], json!("rollout-brief-259"));
    assert_eq!(out["version"], json!(2));
    assert_eq!(out["appliedOps"], json!(13));
    assert_eq!(out["blockCount"], json!(8));
    let zh_hint = out["replyHint"].as_str().expect("zh replyHint");
    assert!(zh_hint.contains("灰度发布追踪"));
    assert!(zh_hint.contains("极简导读"));
    assert!(has_cjk(zh_hint));

    // Verify hub.widget.updated broadcast carries updated state & patched flag
    let mut saw_patched_event = false;
    while let Ok(evt) = rx.try_recv() {
        if evt.topic == "hub.widget.updated" {
            assert_eq!(evt.source, "mcp:canvas_rich_patch");
            assert_eq!(
                evt.payload["widgetId"],
                json!("com.pulsehub.artifact.rollout-brief-259")
            );
            assert_eq!(evt.payload["artifactId"], json!("rollout-brief-259"));
            assert_eq!(evt.payload["kind"], json!("rich"));
            assert_eq!(evt.payload["version"], json!(2));
            assert_eq!(evt.payload["updated"], json!(true));
            assert_eq!(evt.payload["patched"], json!(true));
            assert_eq!(evt.payload["appliedOps"], json!(13));
            assert_eq!(evt.payload["blockCount"], json!(8));
            assert_eq!(evt.payload["state"]["badge"], json!("根因已定位"));
            assert_eq!(
                evt.payload["state"]["blocks"][0]["children"][0]["value"],
                json!("48ms")
            );
            saw_patched_event = true;
        }
    }
    assert!(saw_patched_event, "expected hub.widget.updated broadcast");

    // Verify persisted state in SQLite
    let state_rec = store
        .get_widget_state("com.pulsehub.artifact.rollout-brief-259")
        .expect("read widget_state")
        .expect("widget_state exists");
    let st = &state_rec.state;
    assert_eq!(st["subtitle"], json!("连接池扩容至 64 后延迟已恢复正常"));
    assert_eq!(st["badge"], json!("根因已定位"));
    assert_eq!(st["badgeTone"], json!("success"));
    assert_eq!(st["footer"], json!("Updated after DB pool fix"));
    // Nested row children updated via update_block (preserving label/type/id)
    assert_eq!(st["blocks"][0]["children"][0]["label"], json!("P95 延迟"));
    assert_eq!(st["blocks"][0]["children"][0]["value"], json!("48ms"));
    assert_eq!(st["blocks"][0]["children"][0]["delta"], json!("-88%"));
    assert_eq!(st["blocks"][0]["children"][1]["value"], json!(60));
    // Nested grid status_grid & bar_chart appended
    assert_eq!(
        st["blocks"][1]["children"][0]["items"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        st["blocks"][1]["children"][1]["items"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    // Timeline, checklist, table rows, log entries appended
    assert_eq!(st["blocks"][2]["items"].as_array().unwrap().len(), 3);
    assert_eq!(st["blocks"][3]["items"].as_array().unwrap().len(), 2);
    assert_eq!(st["blocks"][4]["rows"].as_array().unwrap().len(), 3);
    assert_eq!(st["blocks"][4]["rows"][2], json!(["payments", "29ms"]));
    assert_eq!(st["blocks"][5]["entries"].as_array().unwrap().len(), 3);
    assert_eq!(
        st["blocks"][5]["entries"][1],
        json!("10:12 pool limit raised 32 -> 64")
    );
    // Tabs: md-summary replaced (id preserved), nested tab-kpi updated, tab-err-rate appended, evidence tab created
    let overview_blocks = st["blocks"][6]["tabs"][0]["blocks"].as_array().unwrap();
    assert_eq!(overview_blocks.len(), 3);
    assert_eq!(overview_blocks[0]["id"], json!("md-summary"));
    assert!(overview_blocks[0]["content"]
        .as_str()
        .unwrap()
        .contains("连接池上限 32"));
    assert_eq!(overview_blocks[1]["children"][0]["value"], json!(0));
    assert_eq!(overview_blocks[2]["id"], json!("tab-err-rate"));
    let tabs_arr = st["blocks"][6]["tabs"].as_array().unwrap();
    assert_eq!(tabs_arr.len(), 2);
    assert_eq!(tabs_arr[1]["id"], json!("evidence"));
    assert_eq!(tabs_arr[1]["badge"], json!("1"));
    // Top-level appended block
    assert_eq!(st["blocks"][7]["id"], json!("md-footer-note"));

    // 3. Switch locale to en-US, upsert existing tab in place + metadata-only update
    store
        .save_desktop_settings(
            &DesktopSettings {
                locale: LocalePreference::EnUs,
                ..DesktopSettings::default()
            },
            2000,
        )
        .expect("save en-US locale");

    let upsert_existing_resp = call_mcp_tool(
        &mcp,
        3,
        "canvas_rich_patch",
        json!({
            "artifactId": "rollout-brief-259",
            "ops": [
                {
                    "op": "upsert_tab",
                    "blockId": "main-tabs",
                    "tab": {
                        "id": "evidence",
                        "label": "Evidence",
                        "badge": "2",
                        "blocks": [
                            { "type": "markdown", "content": "Verified with p95 drop 420ms -> 48ms" }
                        ]
                    }
                }
            ]
        }),
    )
    .await;
    assert!(
        upsert_existing_resp.error.is_none(),
        "upsert existing tab failed: {:?}",
        upsert_existing_resp.error
    );
    let out3 = structured_content(&upsert_existing_resp);
    assert_eq!(out3["version"], json!(3));
    assert_eq!(out3["appliedOps"], json!(1));
    let en_hint = out3["replyHint"].as_str().expect("en replyHint");
    assert!(en_hint.contains("Rich brief card updated on canvas"));
    assert!(!has_cjk(&build_canvas_rich_patch_reply_hint(
        "Rollout Tracker",
        ResolvedLocale::EnUs
    )));

    let st3 = store
        .get_widget_state("com.pulsehub.artifact.rollout-brief-259")
        .expect("read st3")
        .expect("st3")
        .state;
    let tabs_after = st3["blocks"][6]["tabs"].as_array().unwrap();
    assert_eq!(
        tabs_after.len(),
        2,
        "upsert_tab must update existing tab without duplicating"
    );
    assert_eq!(tabs_after[1]["label"], json!("Evidence"));
    assert_eq!(tabs_after[1]["badge"], json!("2"));

    // 4. Metadata-only patch (no ops) succeeds cleanly
    let meta_only_resp = call_mcp_tool(
        &mcp,
        4,
        "canvas_rich_patch",
        json!({
            "artifactId": "rollout-brief-259",
            "badge": "已全量发布",
            "badgeTone": "success"
        }),
    )
    .await;
    assert!(
        meta_only_resp.error.is_none(),
        "meta-only failed: {:?}",
        meta_only_resp.error
    );
    let out4 = structured_content(&meta_only_resp);
    assert_eq!(out4["version"], json!(4));
    assert_eq!(out4["appliedOps"], json!(0));
}

#[tokio::test]
async fn canvas_rich_patch_rejects_non_rich_kinds_invalid_ops_and_stays_atomic() {
    let (store, bus) = in_memory_bus();
    let mcp = test_mcp_server_from_bus(
        &store,
        &bus,
        std::env::temp_dir().join("pulse-hub-test-rich-patch-errors"),
        "tok",
    );

    // Seed markdown, graph, pr, and rich cards
    for (id, kind, content) in [
        ("md-doc", "markdown", json!("# Markdown Doc")),
        ("graph-doc", "graph", json!({})),
        (
            "pr-doc",
            "pr",
            json!({ "url": "https://github.com/One-h/pulse-hub/pull/259", "number": 259 }),
        ),
    ] {
        let r = call_mcp_tool(
            &mcp,
            10,
            "canvas_deliver",
            json!({
                "artifactId": id,
                "kind": kind,
                "title": format!("Card {id}"),
                "content": content,
            }),
        )
        .await;
        assert!(r.error.is_none(), "seed {kind} failed: {:?}", r.error);

        let err_resp = call_mcp_tool(
            &mcp,
            11,
            "canvas_rich_patch",
            json!({
                "artifactId": id,
                "badge": "UPDATED"
            }),
        )
        .await;
        let err = err_resp
            .error
            .expect("canvas_rich_patch must reject non-rich artifact kinds");
        assert!(
            err.message.contains("expected 'rich'"),
            "unexpected error for kind '{kind}': {}",
            err.message
        );
    }

    // Missing artifactId target
    let missing_resp = call_mcp_tool(
        &mcp,
        12,
        "canvas_rich_patch",
        json!({
            "artifactId": "does-not-exist",
            "badge": "NEW"
        }),
    )
    .await;
    assert!(missing_resp
        .error
        .expect("missing artifact must fail")
        .message
        .contains("not found"));

    // Seed rich card for error & atomicity checks
    let seed = call_mcp_tool(
        &mcp,
        20,
        "canvas_deliver",
        json!({
            "artifactId": "atomic-rich-259",
            "kind": "rich",
            "title": "Atomicity Check",
            "content": {
                "badge": "INITIAL",
                "blocks": [
                    { "type": "kpi", "id": "k1", "label": "Errors", "value": 5 }
                ]
            }
        }),
    )
    .await;
    assert!(seed.error.is_none());

    // Empty ops + no metadata rejected
    let empty_resp = call_mcp_tool(
        &mcp,
        21,
        "canvas_rich_patch",
        json!({
            "artifactId": "atomic-rich-259",
            "ops": []
        }),
    )
    .await;
    assert!(empty_resp.error.is_some());

    // append_items on unsupported block type (kpi) rejected
    let bad_append = call_mcp_tool(
        &mcp,
        22,
        "canvas_rich_patch",
        json!({
            "artifactId": "atomic-rich-259",
            "ops": [
                { "op": "append_items", "blockId": "k1", "items": [{ "title": "x" }] }
            ]
        }),
    )
    .await;
    assert!(bad_append
        .error
        .expect("append_items on kpi must fail")
        .message
        .contains("does not support append_items"));

    // upsert_tab on non-tabs block rejected
    let bad_tab = call_mcp_tool(
        &mcp,
        23,
        "canvas_rich_patch",
        json!({
            "artifactId": "atomic-rich-259",
            "ops": [
                {
                    "op": "upsert_tab",
                    "blockId": "k1",
                    "tab": { "id": "t1", "label": "Tab 1", "blocks": [] }
                }
            ]
        }),
    )
    .await;
    assert!(bad_tab
        .error
        .expect("upsert_tab on kpi must fail")
        .message
        .contains("expected 'tabs'"));

    // Atomicity: op[0] valid update_block + op[1] missing blockId -> zero persisted mutation & zero broadcast
    let mut rx = bus.subscribe();
    let atomic_fail = call_mcp_tool(
        &mcp,
        24,
        "canvas_rich_patch",
        json!({
            "artifactId": "atomic-rich-259",
            "badge": "SHOULD_NOT_PERSIST",
            "ops": [
                { "op": "update_block", "blockId": "k1", "patch": { "value": 999 } },
                { "op": "update_block", "blockId": "nonexistent-id", "patch": { "value": 1 } }
            ]
        }),
    )
    .await;
    assert!(atomic_fail.error.is_some());
    assert!(
        rx.try_recv().is_err(),
        "failed patch must not broadcast hub.widget.updated"
    );

    let persisted = store
        .get_widget_state("com.pulsehub.artifact.atomic-rich-259")
        .expect("read state")
        .expect("state exists")
        .state;
    assert_eq!(persisted["badge"], json!("INITIAL"));
    assert_eq!(persisted["blocks"][0]["value"], json!(5));

    let pkg = store
        .get_widget("com.pulsehub.artifact.atomic-rich-259")
        .expect("read pkg")
        .expect("pkg exists");
    assert_eq!(pkg.manifest.artifact.expect("artifact meta").version, 1);
}

#[test]
fn context_prompt_and_routing_guidance_include_canvas_rich_patch_within_budget() {
    for locale in [ResolvedLocale::ZhCn, ResolvedLocale::EnUs] {
        let ctx = build_default_acp_context_prompt_for_locale(
            "github-dev-flow",
            Some("default"),
            "acp-259",
            locale,
        );
        assert!(ctx.lines().count() <= 3, "context exceeded 3 lines:\n{ctx}");
        assert!(ctx.contains("canvas_rich_patch"));

        let guidance = build_auto_deliver_artifacts_guidance_for_locale("acp-259", locale);
        assert!(guidance.contains("canvas_rich_patch"));
        assert!(guidance.contains("kind: \"rich\""));
        assert!(guidance.contains("kind: \"pr\""));
        assert!(guidance.contains("kind: \"graph\""));
        assert!(guidance.contains("canvas_graph_patch"));
        assert!(
            guidance.chars().count() <= 1100,
            "{} guidance exceeded 1100-char budget ({}):\n{guidance}",
            locale.as_str(),
            guidance.chars().count()
        );
    }

    let frontend_cfg = std::fs::read_to_string(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../src/features/agent/model/agentConfig.ts"),
    )
    .expect("read src/features/agent/model/agentConfig.ts");
    assert!(frontend_cfg.contains("canvas_rich_patch"));
}
