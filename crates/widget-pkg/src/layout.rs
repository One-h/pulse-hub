use crate::manifest::RendererKind;
use crate::package::WidgetPackage;
pub use hub_contracts::acp::compute_acp_card_rendered_box;
pub use hub_contracts::canvas::{
    compute_acp_card_chrome, default_canvas_id, CanvasGeometry, CanvasInfo, CanvasLayoutItem,
    CanvasViewport, CanvasZone, CanvasZoneColor, CardChromeMetrics, RenderedBox,
    RenderedLayoutEntry, CANVAS_DEFAULT_ORIGIN_X, CANVAS_DEFAULT_ORIGIN_Y, CANVAS_GRID_SNAP,
    CANVAS_RECOMMENDED_GAP, CANVAS_ZONE_MIN_HEIGHT, CANVAS_ZONE_MIN_WIDTH, CARD_FRAME_BORDER_PX,
    CARD_HEADER_HEIGHT, DEFAULT_ACTION_BAR_HEIGHT, DEFAULT_CANVAS_ID, VIEWPORT_MAX_PERSISTED_SCALE,
    VIEWPORT_MIN_PERSISTED_SCALE,
};

/// Derive card chrome height/border overhead from a widget's visible manifest actions.
pub fn compute_card_chrome(widget: Option<&WidgetPackage>) -> CardChromeMetrics {
    let has_actions = widget.is_some_and(|pkg| {
        pkg.manifest.actions.iter().any(|action| {
            !(pkg.manifest.renderer == RendererKind::HtmlSandbox
                && action.effective_kind() == "bus_publish"
                && !action.requires_confirm)
        })
    });
    CardChromeMetrics {
        header_height: CARD_HEADER_HEIGHT,
        action_bar_height: if has_actions {
            DEFAULT_ACTION_BAR_HEIGHT
        } else {
            0.0
        },
        border_px: CARD_FRAME_BORDER_PX,
    }
}

/// Compute the real outer `.widget-frame` bounding box from content `w`/`h` and card chrome.
pub fn compute_rendered_box(
    layout: &CanvasLayoutItem,
    widget: Option<&WidgetPackage>,
) -> RenderedBox {
    let chrome = compute_card_chrome(widget);
    RenderedBox {
        x: layout.x,
        y: layout.y,
        width: f64::from(layout.w) + chrome.border_px,
        height: f64::from(layout.h) + chrome.total_height(),
    }
}

/// Build an additive outer-geometry summary entry for a canvas layout item.
pub fn compute_rendered_layout_entry(
    layout: &CanvasLayoutItem,
    widget: Option<&WidgetPackage>,
) -> RenderedLayoutEntry {
    let chrome = compute_card_chrome(widget);
    let rendered_box = RenderedBox {
        x: layout.x,
        y: layout.y,
        width: f64::from(layout.w) + chrome.border_px,
        height: f64::from(layout.h) + chrome.total_height(),
    };
    RenderedLayoutEntry {
        canvas_id: layout.canvas_id.clone(),
        widget_id: layout.widget_id.clone(),
        visible: layout.visible,
        z_index: layout.z_index,
        pinned: layout.pinned,
        rendered_box,
        chrome,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::manifest::{ActionSpec, WidgetManifest, WidgetPermissions, WidgetSize};
    use serde_json::json;
    use std::collections::HashMap;

    fn plain_manifest() -> WidgetManifest {
        WidgetManifest {
            schema_version: "1.0".into(),
            id: "com.pulsehub.sample".into(),
            name: "Sample".into(),
            version: "0.1.0".into(),
            author: "agent:test".into(),
            renderer: RendererKind::CanvasWorker,
            default_size: WidgetSize { w: 320, h: 180 },
            topics: vec!["system.pulse".into()],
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
        }
    }

    #[test]
    fn canvas_layout_item_pinned_roundtrips_into_rendered_layout_entry() {
        let pinned: CanvasLayoutItem = serde_json::from_value(json!({
            "widgetId": "com.pulsehub.radar",
            "x": 24.0,
            "y": 80.0,
            "w": 300,
            "h": 180,
            "pinned": true
        }))
        .expect("deserialize pinned layout");
        assert!(pinned.pinned);
        let entry = compute_rendered_layout_entry(&pinned, None);
        assert!(entry.pinned);
    }

    #[test]
    fn computes_rendered_box_and_chrome_for_widgets_with_and_without_actions() {
        let manifest_no_actions = plain_manifest();
        let pkg_plain = WidgetPackage {
            manifest: manifest_no_actions.clone(),
            logic_js: None,
            view_js: "export function render() { return false; }".into(),
            view_html: None,
        };

        let mut manifest_with_actions = manifest_no_actions;
        manifest_with_actions.actions = vec![ActionSpec {
            id: "ping".into(),
            label: "Ping".into(),
            action_type: "http_webhook".into(),
            url: "http://127.0.0.1:4820/api/v1/health".into(),
            method: "GET".into(),
            requires_confirm: false,
            headers: HashMap::new(),
            ..ActionSpec::default()
        }];
        let pkg_actions = WidgetPackage {
            manifest: manifest_with_actions,
            logic_js: None,
            view_js: "export function render() { return false; }".into(),
            view_html: None,
        };

        let layout = CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: pkg_plain.manifest.id.clone(),
            x: 60.0,
            y: 80.0,
            w: 320,
            h: 180,
            visible: true,
            z_index: 1,
            pinned: false,
        };

        let entry_plain = compute_rendered_layout_entry(&layout, Some(&pkg_plain));
        assert_eq!(entry_plain.chrome.header_height, 30.0);
        assert_eq!(entry_plain.chrome.action_bar_height, 0.0);
        assert_eq!(entry_plain.chrome.border_px, 2.0);
        assert_eq!(
            entry_plain.rendered_box,
            RenderedBox {
                x: 60.0,
                y: 80.0,
                width: 322.0,
                height: 212.0,
            }
        );

        let entry_actions = compute_rendered_layout_entry(&layout, Some(&pkg_actions));
        assert_eq!(entry_actions.chrome.action_bar_height, 40.0);
        assert_eq!(
            entry_actions.rendered_box,
            RenderedBox {
                x: 60.0,
                y: 80.0,
                width: 322.0,
                height: 252.0,
            }
        );

        let entry_missing = compute_rendered_layout_entry(&layout, None);
        assert_eq!(entry_missing.rendered_box, entry_plain.rendered_box);
    }
}
