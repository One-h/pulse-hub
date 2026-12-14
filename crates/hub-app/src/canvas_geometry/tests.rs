use super::slot::overlaps_with_gap;
use super::*;
use hub_contracts::acp::{
    AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus, DEFAULT_ACP_CARD_HEIGHT,
    DEFAULT_ACP_CARD_WIDTH,
};
use hub_contracts::canvas::{
    CanvasLayoutItem, RenderedBox, CARD_FRAME_BORDER_PX, CARD_HEADER_HEIGHT, DEFAULT_CANVAS_ID,
};
use serde_json::json;
use widget_pkg::{RendererKind, WidgetManifest, WidgetPackage, WidgetPermissions, WidgetSize};

fn sample_widget(id: &str, w: u32, h: u32) -> WidgetPackage {
    WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: id.into(),
            name: id.into(),
            version: "0.1.0".into(),
            author: "test".into(),
            renderer: RendererKind::Schema,
            default_size: WidgetSize { w, h },
            topics: vec![],
            sources: vec![],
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

fn sample_acp(
    session_id: &str,
    x: f64,
    y: f64,
    pinned: bool,
    visible: bool,
    archived: bool,
) -> AcpSessionCardRecord {
    AcpSessionCardRecord {
        session_id: session_id.into(),
        canvas_id: DEFAULT_CANVAS_ID.into(),
        title: session_id.into(),
        engine: "codex".into(),
        command: None,
        args: vec![],
        cwd: "/tmp".into(),
        remote_session_id: None,
        model: None,
        system_prompt: None,
        parent_session_id: None,
        archived,
        x,
        y,
        w: DEFAULT_ACP_CARD_WIDTH,
        h: DEFAULT_ACP_CARD_HEIGHT,
        visible,
        z_index: 1,
        pinned,
        status: AcpSessionStatus::Idle,
        last_error: None,
        model_id: None,
        available_models: vec![],
        model_switch_supported: true,
        thought_level: None,
        available_thought_levels: vec![],
        thought_level_switch_supported: false,
        permission_mode: AcpPermissionMode::default(),
        auto_deliver_artifacts: false,
        observer_paused: false,
        prompt_capabilities: None,
        timeline: vec![],
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at: if archived { Some(100) } else { None },
        created_at: 100,
        updated_at: 100,
    }
}

#[test]
fn computes_acp_card_chrome_and_enforces_minimum_rendered_box_height() {
    let chrome = compute_acp_card_chrome();
    assert_eq!(chrome.header_height, CARD_HEADER_HEIGHT);
    assert_eq!(chrome.action_bar_height, 0.0);
    assert_eq!(chrome.border_px, CARD_FRAME_BORDER_PX);

    let mut short_card = sample_acp("acp-short", 60.0, 80.0, false, true, false);
    short_card.h = 80;
    let short_box = compute_acp_card_rendered_box(&short_card);
    assert_eq!(
        short_box,
        RenderedBox {
            x: 60.0,
            y: 80.0,
            width: f64::from(DEFAULT_ACP_CARD_WIDTH) + CARD_FRAME_BORDER_PX,
            height: 140.0 + CARD_HEADER_HEIGHT + CARD_FRAME_BORDER_PX,
        }
    );

    let default_card = sample_acp("acp-default", 460.0, 80.0, false, true, false);
    let default_box = compute_acp_card_rendered_box(&default_card);
    assert_eq!(
        default_box,
        RenderedBox {
            x: 460.0,
            y: 80.0,
            width: 362.0,
            height: 472.0,
        }
    );
}

#[test]
fn unifies_widgets_and_acp_cards_across_all_strategies_and_skips_pinned_hidden_archived() {
    let widgets = vec![
        sample_widget("w.one", 320, 180),
        sample_widget("w.pinned", 320, 180),
        sample_widget("w.hidden", 320, 180),
    ];
    let existing_layouts = vec![
        CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: "w.pinned".into(),
            x: 12.0,
            y: 24.0,
            w: 320,
            h: 180,
            visible: true,
            z_index: 9,
            pinned: true,
        },
        CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: "w.hidden".into(),
            x: 200.0,
            y: 200.0,
            w: 320,
            h: 180,
            visible: false,
            z_index: 1,
            pinned: false,
        },
    ];
    let acp_sessions = vec![
        sample_acp(ACP_DRAWER_SESSION_ID, -500.0, -500.0, false, true, false),
        sample_acp("acp-active-1", -420.0, -1020.0, false, true, false),
        sample_acp("acp-active-2", 1800.0, 900.0, false, true, false),
        sample_acp("acp-pinned", 40.0, 50.0, true, true, false),
        sample_acp("acp-hidden", 300.0, 300.0, false, false, false),
        sample_acp("acp-archived", 400.0, 400.0, false, true, true),
    ];

    let widget_map: std::collections::HashMap<&str, &WidgetPackage> = widgets
        .iter()
        .map(|pkg| (pkg.manifest.id.as_str(), pkg))
        .collect();

    for strategy in [
        AutoLayoutStrategy::Grid,
        AutoLayoutStrategy::Masonry,
        AutoLayoutStrategy::Focus,
    ] {
        let outcome = compute_auto_layout_for_canvas(
            &widgets,
            &existing_layouts,
            &acp_sessions,
            strategy,
            Some(2),
            None,
        );

        assert_eq!(outcome.widgets.len(), 1);
        assert_eq!(outcome.widgets[0].widget_id, "w.one");

        assert_eq!(outcome.acp_sessions.len(), 2);
        let acp_ids: Vec<&str> = outcome
            .acp_sessions
            .iter()
            .map(|s| s.widget_id.as_str())
            .collect();
        assert_eq!(acp_ids, vec!["acp-active-1", "acp-active-2"]);

        let mut boxes: Vec<RenderedBox> = outcome
            .widgets
            .iter()
            .map(|item| {
                compute_rendered_box(item, widget_map.get(item.widget_id.as_str()).copied())
            })
            .collect();
        let acp_chrome = compute_acp_card_chrome();
        for item in &outcome.acp_sessions {
            assert!(item.x >= DEFAULT_ORIGIN_X && item.y >= DEFAULT_ORIGIN_Y);
            boxes.push(RenderedBox {
                x: item.x,
                y: item.y,
                width: f64::from(item.w) + acp_chrome.border_px,
                height: f64::from(item.h.max(140)) + acp_chrome.total_height(),
            });
        }

        for i in 0..boxes.len() {
            for j in (i + 1)..boxes.len() {
                let a = &boxes[i];
                let b = &boxes[j];
                let ox = a.x < b.x + b.width && b.x < a.x + a.width;
                let oy = a.y < b.y + b.height && b.y < a.y + a.height;
                assert!(
                    !(ox && oy),
                    "overlap detected in {strategy:?}: {a:?} vs {b:?}"
                );
            }
        }
    }
}

#[test]
fn finds_non_overlapping_slot_respecting_outer_chrome_and_tall_cards() {
    assert_eq!(
        find_non_overlapping_card_slot(
            &[],
            DEFAULT_ACP_CARD_WIDTH,
            DEFAULT_ACP_CARD_HEIGHT,
            0.0,
            None
        ),
        (60.0, 80.0)
    );

    // Tall widget at col 0 with actionBarHeight (height = 400 + 30 + 40 + 2 = 472)
    // plus two normal cards at col 1 and col 2
    let occupied = vec![
        RenderedBox {
            x: 60.0,
            y: 80.0,
            width: 322.0,
            height: 472.0,
        },
        RenderedBox {
            x: 460.0,
            y: 80.0,
            width: 362.0,
            height: 312.0,
        },
        RenderedBox {
            x: 860.0,
            y: 80.0,
            width: 362.0,
            height: 312.0,
        },
    ];

    // Col 0 at y=420 still overlaps tall card (80..552), so it chooses col 1 at y=420
    let (nx, ny) = find_non_overlapping_card_slot(
        &occupied,
        DEFAULT_ACP_CARD_WIDTH,
        DEFAULT_ACP_CARD_HEIGHT,
        0.0,
        None,
    );
    assert_eq!((nx, ny), (460.0, 420.0));

    let placed = RenderedBox {
        x: nx,
        y: ny,
        width: f64::from(DEFAULT_ACP_CARD_WIDTH) + CARD_FRAME_BORDER_PX,
        height: f64::from(DEFAULT_ACP_CARD_HEIGHT) + CARD_HEADER_HEIGHT + CARD_FRAME_BORDER_PX,
    };
    for existing in &occupied {
        let ox = placed.x < existing.x + existing.width + DEFAULT_GAP
            && placed.x + placed.width + DEFAULT_GAP > existing.x;
        let oy = placed.y < existing.y + existing.height + DEFAULT_GAP
            && placed.y + placed.height + DEFAULT_GAP > existing.y;
        assert!(!(ox && oy), "placed slot overlapped {existing:?}");
    }
}

#[test]
fn places_child_cards_adjacent_to_parent_and_avoids_rendered_box_collisions() {
    let parent_box = RenderedBox {
        x: 60.0,
        y: 80.0,
        width: f64::from(DEFAULT_ACP_CARD_WIDTH) + CARD_FRAME_BORDER_PX,
        height: f64::from(DEFAULT_ACP_CARD_HEIGHT) + CARD_HEADER_HEIGHT + CARD_FRAME_BORDER_PX,
    };
    assert_eq!(parent_box.width, 362.0);
    assert_eq!(parent_box.height, 472.0);

    // 1. First child aligns to parent right column (60 + 362 + 24 -> snapped 460, y = 80)
    let mut occupied = vec![parent_box];
    let mut siblings = Vec::new();
    let (c1x, c1y) = find_non_overlapping_child_card_slot(
        &occupied,
        ChildSlotParentAnchor {
            rendered_box: parent_box,
            pinned: false,
            sibling_boxes: &siblings,
        },
        DEFAULT_ACP_CARD_WIDTH,
        DEFAULT_ACP_CARD_HEIGHT,
        0.0,
        None,
    );
    assert_eq!((c1x, c1y), (460.0, 80.0));
    let c1_box = RenderedBox {
        x: c1x,
        y: c1y,
        width: 362.0,
        height: 472.0,
    };
    occupied.push(c1_box);
    siblings.push(c1_box);

    // 2. Second & third siblings cascade neatly downward along the right column
    let (c2x, c2y) = find_non_overlapping_child_card_slot(
        &occupied,
        ChildSlotParentAnchor {
            rendered_box: parent_box,
            pinned: false,
            sibling_boxes: &siblings,
        },
        DEFAULT_ACP_CARD_WIDTH,
        DEFAULT_ACP_CARD_HEIGHT,
        0.0,
        None,
    );
    assert_eq!((c2x, c2y), (460.0, 580.0));
    let c2_box = RenderedBox {
        x: c2x,
        y: c2y,
        width: 362.0,
        height: 472.0,
    };
    occupied.push(c2_box);
    siblings.push(c2_box);

    let (c3x, c3y) = find_non_overlapping_child_card_slot(
        &occupied,
        ChildSlotParentAnchor {
            rendered_box: parent_box,
            pinned: false,
            sibling_boxes: &siblings,
        },
        DEFAULT_ACP_CARD_WIDTH,
        DEFAULT_ACP_CARD_HEIGHT,
        0.0,
        None,
    );
    assert_eq!((c3x, c3y), (460.0, 1080.0));

    // 3. When right slot is occupied by an unrelated card (e.g. tall widget with action bar),
    //    child falls back cleanly directly below the parent.
    let right_blocker = RenderedBox {
        x: 460.0,
        y: 80.0,
        width: 322.0,
        height: 252.0,
    };
    let (below_x, below_y) = find_non_overlapping_child_card_slot(
        &[parent_box, right_blocker],
        ChildSlotParentAnchor {
            rendered_box: parent_box,
            pinned: false,
            sibling_boxes: &[],
        },
        DEFAULT_ACP_CARD_WIDTH,
        DEFAULT_ACP_CARD_HEIGHT,
        0.0,
        None,
    );
    assert_eq!((below_x, below_y), (60.0, 580.0));

    // 4. When both right and below are blocked around a mid-canvas parent, picks nearest surrounding ring slot (left/diagonal)
    let mid_parent = RenderedBox {
        x: 460.0,
        y: 80.0,
        width: 362.0,
        height: 472.0,
    };
    let mid_occupied = vec![
        mid_parent,
        RenderedBox {
            x: 860.0,
            y: 80.0,
            width: 362.0,
            height: 472.0,
        },
        RenderedBox {
            x: 460.0,
            y: 580.0,
            width: 362.0,
            height: 472.0,
        },
    ];
    let (ring_x, ring_y) = find_non_overlapping_child_card_slot(
        &mid_occupied,
        ChildSlotParentAnchor {
            rendered_box: mid_parent,
            pinned: false,
            sibling_boxes: &[],
        },
        DEFAULT_ACP_CARD_WIDTH,
        DEFAULT_ACP_CARD_HEIGHT,
        0.0,
        None,
    );
    // Left of mid_parent at (60, 80) is free and closest within safe bounds!
    assert_eq!((ring_x, ring_y), (60.0, 80.0));
    assert!(overlaps_with_gap(ring_x, ring_y, 362.0, 472.0, &mid_occupied, DEFAULT_GAP).is_none());

    // 5. Dragged parent at custom coordinates keeps child adjacent to parent rather than snapping to (60, 80)
    let dragged_parent = RenderedBox {
        x: 1120.0,
        y: 520.0,
        width: 362.0,
        height: 472.0,
    };
    let (adj_x, adj_y) = find_non_overlapping_child_card_slot(
        &[parent_box, dragged_parent],
        ChildSlotParentAnchor {
            rendered_box: dragged_parent,
            pinned: false,
            sibling_boxes: &[],
        },
        DEFAULT_ACP_CARD_WIDTH,
        DEFAULT_ACP_CARD_HEIGHT,
        0.0,
        None,
    );
    assert_eq!((adj_x, adj_y), (1520.0, 520.0));
}
