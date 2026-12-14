mod common;

use agent_workspace::*;
use common::test_mcp_server_with_store;
use core_bus::EventBus;
use hub_app::canvas_geometry::{compute_acp_card_rendered_box, find_non_overlapping_card_slot};
use hub_contracts::acp::{
    AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus, DEFAULT_ACP_CARD_HEIGHT,
    DEFAULT_ACP_CARD_WIDTH,
};
use hub_contracts::canvas::{
    RenderedBox, CANVAS_RECOMMENDED_GAP, CARD_FRAME_BORDER_PX, CARD_HEADER_HEIGHT,
    DEFAULT_CANVAS_ID,
};
use serde_json::json;

fn boxes_overlap(a: &RenderedBox, b: &RenderedBox, gap: f64) -> bool {
    let ox = a.x < b.x + b.width + gap && b.x < a.x + a.width + gap;
    let oy = a.y < b.y + b.height + gap && b.y < a.y + a.height + gap;
    ox && oy
}

#[test]
fn consecutive_default_height_acp_slots_stack_without_overlap_or_voids() {
    assert_eq!(DEFAULT_ACP_CARD_WIDTH, 360);
    assert_eq!(DEFAULT_ACP_CARD_HEIGHT, 440);

    let mut occupied = Vec::new();
    let mut coords = Vec::new();

    for idx in 0..9 {
        let (x, y) = find_non_overlapping_card_slot(
            &occupied,
            DEFAULT_ACP_CARD_WIDTH,
            DEFAULT_ACP_CARD_HEIGHT,
            0.0,
            None,
        );
        let placed = RenderedBox {
            x,
            y,
            width: f64::from(DEFAULT_ACP_CARD_WIDTH) + CARD_FRAME_BORDER_PX,
            height: f64::from(DEFAULT_ACP_CARD_HEIGHT) + CARD_HEADER_HEIGHT + CARD_FRAME_BORDER_PX,
        };
        assert_eq!(placed.width, 362.0);
        assert_eq!(placed.height, 472.0);
        for existing in &occupied {
            assert!(
                !boxes_overlap(&placed, existing, CANVAS_RECOMMENDED_GAP),
                "slot {idx} ({placed:?}) overlapped {existing:?}"
            );
        }
        occupied.push(placed);
        coords.push((x, y));
    }

    assert_eq!(
        coords,
        vec![
            (60.0, 80.0),
            (460.0, 80.0),
            (860.0, 80.0),
            (60.0, 580.0),
            (460.0, 580.0),
            (860.0, 580.0),
            (60.0, 1080.0),
            (460.0, 1080.0),
            (860.0, 1080.0),
        ]
    );
}

#[tokio::test]
async fn mcp_acp_spawn_uses_440_default_height_and_preserves_persisted_legacy_card_heights() {
    let (store, mcp, _bus) = test_mcp_server_with_store();
    let tmp_dir =
        std::env::temp_dir().join(format!("pulse-hub-test-issue-156-{}", EventBus::now_ms()));
    std::fs::create_dir_all(&tmp_dir).expect("mkdir");
    let cwd_str = tmp_dir.to_string_lossy().to_string();

    // Seed an existing persisted legacy 280px ACP card in SQLite at (60, 80)
    store
        .upsert_acp_session(&AcpSessionCardRecord {
            session_id: "acp-legacy-280".into(),
            canvas_id: DEFAULT_CANVAS_ID.into(),
            title: "Legacy Card".into(),
            engine: "claude".into(),
            command: None,
            args: vec![],
            cwd: cwd_str.clone(),
            remote_session_id: None,
            model: None,
            system_prompt: None,
            parent_session_id: None,
            archived: false,
            x: 60.0,
            y: 80.0,
            w: 360,
            h: 280,
            visible: true,
            z_index: 1,
            pinned: false,
            status: AcpSessionStatus::Idle,
            last_error: None,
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
            created_at: 1000,
            updated_at: 1000,
        })
        .expect("seed legacy card");

    // Spawn 4 new ACP cards via MCP acp_spawn
    let mut spawned_boxes = vec![RenderedBox {
        x: 60.0,
        y: 80.0,
        width: 362.0,
        height: 312.0,
    }];

    for idx in 1..=4 {
        let resp = mcp
            .handle_rpc(JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(idx)),
                method: "tools/call".into(),
                params: json!({
                    "name": "acp_spawn",
                    "arguments": {
                        "title": format!("New Card {idx}"),
                        "engine": "codex",
                        "cwd": cwd_str
                    }
                }),
            })
            .await;
        assert!(resp.error.is_none(), "spawn {idx} failed: {:?}", resp.error);
        let layout = &resp.result.expect("res")["structuredContent"]["layout"];
        assert_eq!(layout["w"], 360);
        assert_eq!(layout["h"], 440);
        assert_eq!(layout["renderedBox"]["width"], 362.0);
        assert_eq!(layout["renderedBox"]["height"], 472.0);

        let placed = RenderedBox {
            x: layout["renderedBox"]["x"].as_f64().expect("x"),
            y: layout["renderedBox"]["y"].as_f64().expect("y"),
            width: layout["renderedBox"]["width"].as_f64().expect("w"),
            height: layout["renderedBox"]["height"].as_f64().expect("h"),
        };
        for existing in &spawned_boxes {
            assert!(
                !boxes_overlap(&placed, existing, CANVAS_RECOMMENDED_GAP),
                "spawn {idx} ({placed:?}) overlapped {existing:?}"
            );
        }
        spawned_boxes.push(placed);
    }

    // Card 3 slots right below the shorter legacy card in col 0: 80 + 312 + 24 = 416 -> snapped 420
    assert_eq!(spawned_boxes[3].x, 60.0);
    assert_eq!(spawned_boxes[3].y, 420.0);

    // Persisted legacy card still retains its original 280px height
    let stored = store
        .list_acp_sessions(Some(DEFAULT_CANVAS_ID))
        .expect("list sessions");
    let legacy = stored
        .iter()
        .find(|s| s.session_id == "acp-legacy-280")
        .expect("legacy card exists");
    assert_eq!(legacy.h, 280);

    // Auto-layout preserves both 280px and 440px heights with zero overlap
    let auto_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(99)),
            method: "tools/call".into(),
            params: json!({
                "name": "canvas_auto_layout",
                "arguments": {
                    "canvasId": DEFAULT_CANVAS_ID,
                    "strategy": "grid",
                    "columns": 2
                }
            }),
        })
        .await;
    assert!(auto_resp.error.is_none());

    let arranged = store
        .list_acp_sessions(Some(DEFAULT_CANVAS_ID))
        .expect("list arranged");
    let arranged_legacy = arranged
        .iter()
        .find(|s| s.session_id == "acp-legacy-280")
        .expect("legacy after auto layout");
    assert_eq!(arranged_legacy.h, 280);

    let arranged_boxes: Vec<RenderedBox> =
        arranged.iter().map(compute_acp_card_rendered_box).collect();
    for i in 0..arranged_boxes.len() {
        for j in (i + 1)..arranged_boxes.len() {
            assert!(
                !boxes_overlap(&arranged_boxes[i], &arranged_boxes[j], 0.0),
                "overlap after auto-layout: {:?} vs {:?}",
                arranged_boxes[i],
                arranged_boxes[j]
            );
        }
    }

    let _ = std::fs::remove_dir_all(&tmp_dir);
}
