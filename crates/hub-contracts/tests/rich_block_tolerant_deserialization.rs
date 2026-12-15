use hub_contracts::blocks::{
    RichBlock, RichBlockKind, RichCalloutBlock, RichFlowDirection, RichFlowNodeShape,
    RichFlowNodeState, RichKpiBlock, RichScalarValue, RichSketchColor, RichSketchLayout,
    RichTimelineItemStatus, RichTone,
};
use serde_json::{json, Value};

#[test]
fn deserializes_all_418_tolerant_kpi_table_checklist_and_tone_aliases() {
    let payload = json!([
        {
            "type": "kpi",
            "id": "kpi-summary",
            "title": "Top KPI Grid",
            "columns": 99,
            "tone": "ok",
            "deltaTone": "critical",
            "hint": "Line1\\nLine2",
            "items": [
                { "label": "REQ-000036", "value": "未开发", "tone": "warning", "hint": "A\\nB" },
                { "title": "REQ-000037", "value": "V1已上main", "tone": "info", "deltaTone": "dirty-tree" },
                { "label": "Count", "value": 42, "tone": "offline" }
            ]
        },
        {
            "type": "table",
            "id": "status-table",
            "columns": ["需求", { "title": "当前阶段" }, { "key": "ver" }, "待处理任务"],
            "rows": [
                ["REQ-000036", "line1\\nline2", { "text": "ok\\nReady", "tone": "passed", "badge": true }, 7]
            ]
        },
        {
            "type": "checklist",
            "id": "check-list",
            "items": [
                "Plain string\\nWith newline",
                { "checked": true, "text": "REQ-000036 已确认处于 draft_plan: pending" },
                { "done": true, "title": "REQ-000037 已对齐 V1 已上 main", "tone": "healthy", "meta": "m1\\nm2" },
                { "done": "no", "text": "待补充增量回归" }
            ]
        }
    ]);

    let blocks: Vec<RichBlock> = serde_json::from_value(payload).expect("deserialize blocks");
    assert_eq!(blocks.len(), 3);

    let RichBlock::Kpi(kpi) = &blocks[0] else {
        panic!("expected kpi block");
    };
    assert_eq!(kpi.label.as_deref(), Some("Top KPI Grid"));
    assert_eq!(kpi.columns, Some(4));
    assert_eq!(kpi.tone, Some(RichTone::Success));
    assert_eq!(kpi.delta_tone, Some(RichTone::Danger));
    assert_eq!(kpi.hint.as_deref(), Some("Line1\nLine2"));
    let items = kpi.items.as_ref().expect("kpi items");
    assert_eq!(items.len(), 3);
    assert_eq!(items[0].tone, Some(RichTone::Warning));
    assert_eq!(items[0].hint.as_deref(), Some("A\nB"));
    assert_eq!(items[1].label, "REQ-000037");
    assert_eq!(items[1].tone, Some(RichTone::Accent));
    assert_eq!(items[1].delta_tone, Some(RichTone::Warning));
    assert_eq!(items[2].value, RichScalarValue::Number(42.0));
    assert_eq!(items[2].tone, Some(RichTone::Muted));

    let RichBlock::Table(table) = &blocks[1] else {
        panic!("expected table block");
    };
    assert_eq!(table.columns.len(), 4);
    assert_eq!(table.columns[0].key, "需求");
    assert_eq!(table.columns[0].label, "需求");
    assert_eq!(table.columns[1].key, "当前阶段");
    assert_eq!(table.columns[1].label, "当前阶段");
    assert_eq!(table.columns[2].key, "ver");
    assert_eq!(table.columns[2].label, "ver");
    let serialized_table = serde_json::to_value(table).expect("serialize table");
    assert_eq!(serialized_table["rows"][0][1], json!("line1\nline2"));
    assert_eq!(serialized_table["rows"][0][2]["text"], json!("ok\nReady"));
    assert_eq!(serialized_table["rows"][0][2]["tone"], json!("success"));

    let RichBlock::Checklist(checklist) = &blocks[2] else {
        panic!("expected checklist block");
    };
    assert_eq!(checklist.items.len(), 4);
    assert_eq!(checklist.items[0].label, "Plain string\nWith newline");
    assert!(!checklist.items[0].checked);
    assert_eq!(
        checklist.items[1].label,
        "REQ-000036 已确认处于 draft_plan: pending"
    );
    assert!(checklist.items[1].checked);
    assert_eq!(checklist.items[2].label, "REQ-000037 已对齐 V1 已上 main");
    assert!(checklist.items[2].checked);
    assert_eq!(checklist.items[2].tone, Some(RichTone::Success));
    assert_eq!(checklist.items[2].meta.as_deref(), Some("m1\nm2"));
    assert_eq!(checklist.items[3].label, "待补充增量回归");
    assert!(!checklist.items[3].checked);
}

#[test]
fn deserializes_callout_timeline_flow_diagram_sketch_and_container_aliases() {
    let callouts: Vec<RichCalloutBlock> = serde_json::from_value(json!([
        { "type": "callout", "title": "C1", "text": "T\\n1", "tone": "error" },
        { "type": "callout", "title": "C2", "content": "C\\n2" },
        { "type": "callout", "title": "C3", "body": "B\\n3" },
        { "type": "callout", "title": "C4", "detail": "explicit", "text": "ignored" }
    ]))
    .expect("deserialize callouts");
    assert_eq!(callouts[0].detail.as_deref(), Some("T\n1"));
    assert_eq!(callouts[0].tone, Some(RichTone::Danger));
    assert_eq!(callouts[1].detail.as_deref(), Some("C\n2"));
    assert_eq!(callouts[2].detail.as_deref(), Some("B\n3"));
    assert_eq!(callouts[3].detail.as_deref(), Some("explicit"));

    let diagram_as_flow: RichBlock = serde_json::from_value(json!({
        "type": "diagram",
        "id": "diag-1",
        "direction": "down",
        "style": "sketch",
        "groups": [{ "id": "g1", "label": "Core", "color": "sky" }],
        "nodes": [
            { "id": "n1", "label": "A", "sub": "SubA", "shape": "circle", "state": "running", "color": "amber" },
            { "id": "n2", "label": "B", "shape": "rhombus", "state": "error", "group": "g1" }
        ],
        "edges": [{ "from": "n1", "to": "n2", "color": "cyan", "tone": "warn" }]
    }))
    .expect("deserialize diagram->flow");
    assert_eq!(diagram_as_flow.block_type(), "flow");
    let RichBlock::Flow(flow) = diagram_as_flow else {
        panic!("expected flow variant");
    };
    assert_eq!(flow.direction, RichFlowDirection::Tb);
    assert_eq!(flow.nodes[0].sublabel.as_deref(), Some("SubA"));
    assert_eq!(flow.nodes[0].shape, Some(RichFlowNodeShape::Ellipse));
    assert_eq!(flow.nodes[0].state, Some(RichFlowNodeState::Doing));
    assert_eq!(flow.nodes[0].color, Some(RichSketchColor::Orange));
    assert_eq!(flow.nodes[1].shape, Some(RichFlowNodeShape::Diamond));
    assert_eq!(flow.nodes[1].state, Some(RichFlowNodeState::Failed));
    assert_eq!(
        flow.groups.as_ref().unwrap()[0].color,
        Some(RichSketchColor::Blue)
    );
    assert_eq!(flow.edges[0].color, Some(RichSketchColor::Teal));
    assert_eq!(flow.edges[0].tone, Some(RichTone::Warning));

    let sketch_block: RichBlock = serde_json::from_value(json!({
        "type": "sketch",
        "layout": "stack",
        "columns": 7,
        "shapes": [
            {
                "id": "s1",
                "kind": "rect",
                "x": 10,
                "y": 20,
                "width": 200,
                "height": 80,
                "content": "LineA\nLineB",
                "color": "#3b82f6",
                "points": [[0, 0], { "x": 10, "y": 20 }]
            }
        ]
    }))
    .expect("deserialize sketch");
    let RichBlock::Sketch(sketch) = sketch_block else {
        panic!("expected sketch");
    };
    assert_eq!(sketch.layout, RichSketchLayout::Stack);
    assert_eq!(sketch.columns, Some(2));
    assert_eq!(sketch.shapes[0].w, Some(200.0));
    assert_eq!(sketch.shapes[0].h, Some(80.0));
    assert_eq!(sketch.shapes[0].text.as_deref(), Some("LineA\nLineB"));
    assert_eq!(sketch.shapes[0].color, RichSketchColor::Blue);
    assert_eq!(
        sketch.shapes[0].points.as_deref(),
        Some(&[[0.0, 0.0], [10.0, 20.0]][..])
    );

    let timeline_and_containers: Vec<RichBlock> = serde_json::from_value(json!([
        {
            "type": "timeline",
            "items": [
                { "title": "Step 1", "status": "completed", "detail": "d1\\nd2", "tone": "ok" },
                { "title": "Step 2", "status": "in_progress" }
            ]
        },
        {
            "type": "row",
            "blocks": [
                { "type": "markdown", "content": "Child" }
            ]
        },
        {
            "type": "grid",
            "columns": 2,
            "blocks": [
                { "type": "diagram", "nodes": [{ "id": "x", "label": "X" }], "edges": [] }
            ]
        }
    ]))
    .expect("deserialize timeline and containers");
    let RichBlock::Timeline(tl) = &timeline_and_containers[0] else {
        panic!("expected timeline");
    };
    assert_eq!(tl.items[0].status, Some(RichTimelineItemStatus::Done));
    assert_eq!(tl.items[0].detail.as_deref(), Some("d1\nd2"));
    assert_eq!(tl.items[0].tone, Some(RichTone::Success));
    assert_eq!(tl.items[1].status, Some(RichTimelineItemStatus::Active));

    let RichBlock::Row(row) = &timeline_and_containers[1] else {
        panic!("expected row");
    };
    assert_eq!(row.children.len(), 1);
    assert_eq!(row.children[0].block_type(), "markdown");

    let RichBlock::Grid(grid) = &timeline_and_containers[2] else {
        panic!("expected grid");
    };
    assert_eq!(grid.children.len(), 1);
    assert_eq!(grid.children[0].block_type(), "flow");
}

#[test]
fn all_18_variants_and_unknown_variant_round_trip_verbatim() {
    assert_eq!(RichBlockKind::ALL.len(), 18);

    let unknown_raw = json!({
        "type": "custom_plugin_widget_v9",
        "id": "u-1",
        "faded": true,
        "customPayload": {
            "nestedArray": [1, "two", { "three": 3 }],
            "flag": false
        },
        "extraTag": "keep-me"
    });
    let parsed_unknown: RichBlock =
        serde_json::from_value(unknown_raw.clone()).expect("unknown type must deserialize");
    assert!(parsed_unknown.is_unknown());
    assert_eq!(parsed_unknown.block_type(), "custom_plugin_widget_v9");
    assert_eq!(parsed_unknown.id(), Some("u-1"));
    assert_eq!(parsed_unknown.faded(), Some(true));

    let round_tripped: Value =
        serde_json::to_value(&parsed_unknown).expect("unknown must serialize verbatim");
    assert_eq!(round_tripped, unknown_raw);

    // Ensure serialization outputs canonical "kpi" tag and fields
    let single_kpi: RichBlock = serde_json::from_value(json!({
        "type": "kpi",
        "title": "Latency",
        "value": 12.5,
        "tone": "info"
    }))
    .expect("kpi");
    let v = serde_json::to_value(&single_kpi).expect("serialize kpi");
    assert_eq!(v["type"], json!("kpi"));
    assert_eq!(v["label"], json!("Latency"));
    assert_eq!(v["tone"], json!("accent"));
    let _: RichKpiBlock = serde_json::from_value(v).expect("re-deserialize kpi");
}
