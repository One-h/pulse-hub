mod common;

use agent_workspace::{
    build_auto_deliver_artifacts_guidance_for_locale, build_existing_artifacts_summary_for_session,
    build_mcp_observer_instructions, build_observer_incremental_prompt,
    build_observer_system_prompt, resolve_rich_artifact_widget,
};
use common::{call_mcp_tool, in_memory_bus, structured_content, test_mcp_server_from_bus};
use hub_contracts::desktop::ResolvedLocale;
use serde_json::json;

#[tokio::test]
async fn flow_assigns_stable_block_ids_exposes_summary_and_supports_append_items_upsert_remove() {
    let (store, bus) = in_memory_bus();
    let mcp = test_mcp_server_from_bus(
        &store,
        &bus,
        std::env::temp_dir().join("pulse-hub-test-flow-whiteboard-417"),
        "tok",
    );

    // Deliver rich artifact using `type: "diagram"` alias and missing block `id`
    let r1 = call_mcp_tool(
        &mcp,
        1,
        "canvas_deliver",
        json!({
            "artifactId": "diag-evolve-417",
            "kind": "rich",
            "title": "排查拓扑演进",
            "sourceSessionId": "acp-main-417",
            "content": {
                "blocks": [
                    {
                        "type": "diagram",
                        "direction": "right",
                        "groups": [{ "id": "core", "label": "Core", "color": "blue" }],
                        "nodes": [
                            { "id": "n1", "label": "Inspect", "sub": "src/app", "shape": "ellipse", "state": "doing", "group": "core" },
                            { "id": "n2", "label": "Gate", "shape": "diamond", "state": "todo", "group": "core" }
                        ],
                        "edges": [
                            { "from": "n1", "to": "n2", "label": "ok" }
                        ]
                    }
                ]
            }
        }),
    )
    .await;
    let body1 = structured_content(&r1);
    assert_eq!(body1["flowBlockIds"], json!(["flow-main"]));
    assert_eq!(
        body1["flowBlocks"],
        json!([{ "blockId": "flow-main", "nodeIds": ["n1", "n2"] }])
    );

    let (_resolved_id, pkg1) =
        resolve_rich_artifact_widget(&store, "diag-evolve-417").expect("resolve rich widget");
    let saved1 = store
        .get_widget_state(&pkg1.manifest.id)
        .expect("read")
        .expect("exists")
        .state;
    assert_eq!(saved1["blocks"][0]["type"], json!("flow"));
    assert_eq!(saved1["blocks"][0]["id"], json!("flow-main"));
    assert_eq!(saved1["blocks"][0]["direction"], json!("LR"));

    // Incremental `append_items` on flow: update n1 state->done, add n3, remove n2 (cleans n1->n2 edge), upsert group & add edge n1->n3
    let r2 = call_mcp_tool(
        &mcp,
        2,
        "canvas_rich_patch",
        json!({
            "artifactId": "diag-evolve-417",
            "note": "Step 2: verify flow upsert/remove",
            "ops": [
                {
                    "op": "append_items",
                    "blockId": "flow-main",
                    "items": [
                        { "id": "n1", "state": "done", "color": "green" },
                        { "id": "n2", "remove": true },
                        { "id": "n3", "label": "Deploy", "state": "doing", "group": "core" },
                        { "kind": "group", "id": "core", "color": "teal" },
                        { "from": "n1", "to": "n3", "label": "ship" }
                    ]
                }
            ]
        }),
    )
    .await;
    let body2 = structured_content(&r2);
    assert_eq!(body2["flowBlockIds"], json!(["flow-main"]));
    assert_eq!(
        body2["flowBlocks"],
        json!([{ "blockId": "flow-main", "nodeIds": ["n1", "n3"] }])
    );

    let saved2 = store
        .get_widget_state(&pkg1.manifest.id)
        .expect("read2")
        .expect("exists2")
        .state;
    let flow_block = &saved2["blocks"][0];
    let nodes = flow_block["nodes"].as_array().expect("nodes");
    assert_eq!(nodes.len(), 2);
    assert_eq!(nodes[0]["id"], json!("n1"));
    assert_eq!(nodes[0]["state"], json!("done"));
    assert_eq!(nodes[0]["color"], json!("green"));
    assert_eq!(nodes[1]["id"], json!("n3"));
    assert_eq!(flow_block["groups"][0]["color"], json!("teal"));

    let edges = flow_block["edges"].as_array().expect("edges");
    assert_eq!(edges.len(), 1);
    assert_eq!(edges[0]["from"], json!("n1"));
    assert_eq!(edges[0]["to"], json!("n3"));

    // Observer summary surfaces `[flow blockId="..." nodeIds="..."]`
    let summary = build_existing_artifacts_summary_for_session(&store, "acp-main-417", &[]);
    assert!(
        summary.contains("[flow blockId=\"flow-main\" nodeIds=\"n1,n3\"]"),
        "expected flow tag in summary:\n{summary}"
    );

    // Rich history records added/updated flow node IDs (`n1`, `n3`) for step replay
    let history = store
        .get_rich_history_meta("diag-evolve-417", &pkg1.manifest.id)
        .expect("history");
    assert_eq!(history.steps.len(), 2);
    let step2_shapes = &history.steps[1].added_shape_ids;
    assert!(step2_shapes.contains(&"n1".to_string()));
    assert!(step2_shapes.contains(&"n3".to_string()));
}

#[tokio::test]
async fn severe_sketch_overlap_pins_warning_in_deliver_and_rich_patch() {
    let (store, bus) = in_memory_bus();
    let mcp = test_mcp_server_from_bus(
        &store,
        &bus,
        std::env::temp_dir().join("pulse-hub-test-severe-overlap-417"),
        "tok",
    );

    let r = call_mcp_tool(
        &mcp,
        10,
        "canvas_deliver",
        json!({
            "artifactId": "dirty-sketch-417",
            "kind": "rich",
            "title": "Dirty 4-box stack",
            "sourceSessionId": "acp-32a462b9",
            "content": {
                "blocks": [
                    {
                        "id": "sk-dirty",
                        "type": "sketch",
                        "layout": "free",
                        "width": 640,
                        "height": 420,
                        "shapes": [
                            { "id": "check", "kind": "rect", "x": 270, "y": 110, "w": 220, "h": 88, "label": "check" },
                            { "id": "codeHit", "kind": "rect", "x": 270, "y": 122, "w": 220, "h": 88, "label": "codeHit" },
                            { "id": "cliQuery", "kind": "rect", "x": 270, "y": 136, "w": 220, "h": 88, "label": "cliQuery" },
                            { "id": "v2Gap", "kind": "rect", "x": 270, "y": 148, "w": 220, "h": 88, "label": "v2Gap" }
                        ]
                    }
                ]
            }
        }),
    )
    .await;
    let body = structured_content(&r);
    let warnings = body["layoutWarnings"]
        .as_array()
        .expect("layoutWarnings array");
    assert!(
        warnings[0]
            .as_str()
            .unwrap_or_default()
            .starts_with("SEVERE SKETCH OVERLAP:"),
        "expected SEVERE SKETCH OVERLAP pinned first: {warnings:?}"
    );
    let reply_hint = body["replyHint"].as_str().unwrap_or_default();
    assert!(
        reply_hint.starts_with("[WARNING] Severe sketch overlap detected"),
        "expected warning prefix in replyHint: {reply_hint}"
    );
}

#[test]
fn bilingual_main_and_observer_prompts_enforce_flow_and_forbid_manual_sketch_coords() {
    for locale in [ResolvedLocale::ZhCn, ResolvedLocale::EnUs] {
        let main = build_auto_deliver_artifacts_guidance_for_locale("acp-417", locale);
        assert!(
            main.contains("type: \"flow\""),
            "main missing flow guidance:\n{main}"
        );
        assert!(
            main.contains("append_items"),
            "main missing append_items:\n{main}"
        );
        assert!(
            main.contains("sketch(layout: \"free\")"),
            "main missing free coord warning:\n{main}"
        );

        let obs_mcp = build_mcp_observer_instructions("github-dev-flow", locale);
        assert!(obs_mcp.contains("type: \"flow\""));

        let obs_sys = build_observer_system_prompt("acp-main", "github-dev-flow", locale);
        assert!(obs_sys.contains("type: \"flow\""));
        assert!(obs_sys.contains("layout: \"stack\""));

        let obs_delta = build_observer_incremental_prompt(
            "acp-main",
            "github-dev-flow",
            "observer-acp-main",
            1,
            2,
            "(empty)",
            "seq=1 tool_call",
            1,
            5,
            false,
            locale,
        );
        assert!(obs_delta.contains("type: \"flow\""));
        assert!(obs_delta.contains("append_items"));
    }
}
