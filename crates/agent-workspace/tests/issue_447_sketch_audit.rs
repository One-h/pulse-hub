use agent_workspace::audit_sketch_block;
use hub_contracts::blocks::{RichBlock, RichSketchBlock, RichSketchLayout};
use serde_json::json;

#[test]
fn observer_acp_74cfec10_hypothesis_shift_sketch_upgrades_to_stack_and_unescapes_newlines() {
    let raw = json!({
        "type": "sketch",
        "id": "hypothesis-shift-sketch",
        "columns": 2,
        "layout": "free",
        "shapes": [
            {
                "id": "old-hyp-router",
                "kind": "rect",
                "label": "旧假设（已推翻）",
                "text": "路由器配置异常或上游网络故障导致断网",
                "color": "gray",
                "fill": true
            },
            {
                "id": "new-hyp-local",
                "kind": "rect",
                "label": "新方向（本机隔离）",
                "text": "1. 本地 IP 冲突 / 网络栈状态损坏\\n2. Wi-Fi 驱动/芯片静默丢包（WoW 切换吻合恢复时间）\\n3. utun 虚拟网卡路由劫持/环路或资源耗尽",
                "color": "teal",
                "fill": true
            }
        ],
        "style": "clean"
    });

    let block: RichBlock =
        serde_json::from_value(raw).expect("deserialize hypothesis-shift-sketch");
    let RichBlock::Sketch(sketch) = block else {
        panic!("expected sketch block");
    };

    assert_eq!(sketch.layout, RichSketchLayout::Stack);
    assert_eq!(sketch.columns, Some(2));
    let new_hyp_text = sketch.shapes[1]
        .text
        .as_deref()
        .expect("new-hyp-local text");
    assert!(!new_hyp_text.contains("\\n"));
    assert!(new_hyp_text.contains("\n2. Wi-Fi"));
    assert!(new_hyp_text.contains("\n3. utun"));

    let warnings = audit_sketch_block(&sketch);
    assert!(
        warnings.is_empty(),
        "auto-stacked coordinate-less sketch should produce 0 audit warnings, got: {warnings:?}"
    );
}

#[test]
fn free_sketch_same_origin_solid_text_cards_trigger_overlap_audit() {
    let block: RichSketchBlock = serde_json::from_value(json!({
        "type": "sketch",
        "layout": "free",
        "width": 560,
        "height": 320,
        "shapes": [
            {
                "id": "small-card",
                "kind": "rect",
                "x": 16,
                "y": 16,
                "w": 260,
                "h": 70,
                "label": "小卡片",
                "text": "同起点较短正文",
                "color": "gray",
                "fill": true
            },
            {
                "id": "large-card",
                "kind": "rect",
                "x": 16,
                "y": 16,
                "w": 320,
                "h": 180,
                "label": "大卡片",
                "text": "同起点较长正文，包围盒完全覆盖小卡片，但两者都有正文且共享左上角",
                "color": "teal",
                "fill": true
            }
        ]
    }))
    .expect("deserialize free same-origin sketch");

    assert_eq!(block.layout, RichSketchLayout::Free);
    let warnings = audit_sketch_block(&block);
    assert!(
        !warnings.is_empty(),
        "same-origin overlapping solid text cards must not be skipped by container check"
    );
    assert!(
        warnings[0].starts_with("SEVERE SKETCH OVERLAP:"),
        "expected SEVERE SKETCH OVERLAP warning, got: {warnings:?}"
    );
    assert!(
        warnings
            .iter()
            .any(|w| w.contains("small-card") && w.contains("large-card") && w.contains("overlap")),
        "expected pair overlap warning for small-card and large-card, got: {warnings:?}"
    );
}

#[test]
fn implicit_inset_zone_and_explicit_group_containers_remain_valid_without_overlap_warnings() {
    let block: RichSketchBlock = serde_json::from_value(json!({
        "type": "sketch",
        "layout": "free",
        "width": 640,
        "height": 320,
        "shapes": [
            {
                "id": "implicit-zone",
                "kind": "rect",
                "x": 16,
                "y": 16,
                "w": 280,
                "h": 220,
                "label": "隐式分区容器",
                "dashed": true
            },
            {
                "id": "implicit-child",
                "kind": "rect",
                "x": 28,
                "y": 54,
                "w": 256,
                "h": 80,
                "text": "带内缩留白的子卡",
                "fill": true
            },
            {
                "id": "explicit-zone",
                "kind": "rect",
                "x": 320,
                "y": 16,
                "w": 280,
                "h": 220,
                "label": "显式 group 容器",
                "text": "即便有正文只要显式 group 引用也保持嵌套"
            },
            {
                "id": "explicit-child",
                "kind": "rect",
                "x": 336,
                "y": 72,
                "w": 240,
                "h": 80,
                "text": "显式引用子卡",
                "group": "explicit-zone",
                "fill": true
            }
        ]
    }))
    .expect("deserialize nested containers");

    let warnings = audit_sketch_block(&block);
    assert!(
        !warnings.iter().any(|w| w.contains("overlap")),
        "valid implicit and explicit containers must not produce overlap warnings: {warnings:?}"
    );
}
