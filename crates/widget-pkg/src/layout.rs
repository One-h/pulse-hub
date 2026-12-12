use crate::acp::AcpSessionCardRecord;
use crate::manifest::RendererKind;
use crate::package::WidgetPackage;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// Default canvas workspace identifier.
pub const DEFAULT_CANVAS_ID: &str = "default";

pub fn default_canvas_id() -> String {
    DEFAULT_CANVAS_ID.to_string()
}

/// Default canvas origin X coordinate (clears left canvas margin).
pub const CANVAS_DEFAULT_ORIGIN_X: f64 = 60.0;
/// Default canvas origin Y coordinate (clears top floating HUD dock).
pub const CANVAS_DEFAULT_ORIGIN_Y: f64 = 80.0;
/// Recommended gap between adjacent card outer frames in logical px.
pub const CANVAS_RECOMMENDED_GAP: f64 = 24.0;
/// Canvas layout grid snap increment in logical px.
pub const CANVAS_GRID_SNAP: f64 = 20.0;
/// Outer height of `.widget-drag-bar` (includes 1px bottom border under border-box).
pub const CARD_HEADER_HEIGHT: f64 = 30.0;
/// Estimated single-row height of `.widget-actions-bar` when `manifest.actions` is non-empty.
pub const DEFAULT_ACTION_BAR_HEIGHT: f64 = 40.0;
/// Outer `.widget-frame` border total per axis (`1px` left + `1px` right / `1px` top + `1px` bottom).
pub const CARD_FRAME_BORDER_PX: f64 = 2.0;
/// Minimum semantic zone frame width in logical px.
pub const CANVAS_ZONE_MIN_WIDTH: f64 = 280.0;
/// Minimum semantic zone frame height in logical px.
pub const CANVAS_ZONE_MIN_HEIGHT: f64 = 180.0;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum CanvasZoneColor {
    #[default]
    Blue,
    Teal,
    Green,
    Orange,
    Violet,
    Gray,
}

impl CanvasZoneColor {
    pub const ALL: [Self; 6] = [
        Self::Blue,
        Self::Teal,
        Self::Green,
        Self::Orange,
        Self::Violet,
        Self::Gray,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Blue => "blue",
            Self::Teal => "teal",
            Self::Green => "green",
            Self::Orange => "orange",
            Self::Violet => "violet",
            Self::Gray => "gray",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "blue" => Some(Self::Blue),
            "teal" => Some(Self::Teal),
            "green" => Some(Self::Green),
            "orange" => Some(Self::Orange),
            "violet" => Some(Self::Violet),
            "gray" => Some(Self::Gray),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CanvasZone {
    pub id: String,
    #[serde(default = "default_canvas_id")]
    pub canvas_id: String,
    pub title: String,
    #[serde(default)]
    pub color: CanvasZoneColor,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    #[serde(default)]
    pub z_index: i32,
    #[serde(default)]
    pub collapsed: bool,
    #[serde(default)]
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CanvasInfo {
    pub id: String,
    pub name: String,
    pub sort_order: i32,
}

pub const VIEWPORT_MIN_PERSISTED_SCALE: f64 = 0.05;
pub const VIEWPORT_MAX_PERSISTED_SCALE: f64 = 5.0;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CanvasViewport {
    #[serde(default)]
    pub offset_x: f64,
    #[serde(default)]
    pub offset_y: f64,
    #[serde(default = "default_viewport_scale")]
    pub scale: f64,
}

fn default_viewport_scale() -> f64 {
    1.0
}

impl Default for CanvasViewport {
    fn default() -> Self {
        Self {
            offset_x: 0.0,
            offset_y: 0.0,
            scale: 1.0,
        }
    }
}

impl CanvasViewport {
    /// Normalize persisted or user-supplied viewport coordinates into safe finite bounds.
    pub fn sanitized(self) -> Self {
        let offset_x = if self.offset_x.is_finite() {
            self.offset_x
        } else {
            0.0
        };
        let offset_y = if self.offset_y.is_finite() {
            self.offset_y
        } else {
            0.0
        };
        let scale = if self.scale.is_finite() {
            self.scale
                .clamp(VIEWPORT_MIN_PERSISTED_SCALE, VIEWPORT_MAX_PERSISTED_SCALE)
        } else {
            1.0
        };
        Self {
            offset_x,
            offset_y,
            scale,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CanvasLayoutItem {
    #[serde(default = "default_canvas_id")]
    pub canvas_id: String,
    pub widget_id: String,
    pub x: f64,
    pub y: f64,
    pub w: u32,
    pub h: u32,
    #[serde(default = "crate::default_true")]
    pub visible: bool,
    #[serde(default)]
    pub z_index: i32,
    #[serde(default)]
    pub pinned: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CardChromeMetrics {
    pub header_height: f64,
    pub action_bar_height: f64,
    pub border_px: f64,
}

impl CardChromeMetrics {
    /// Total outer chrome height added around inner `.widget-content` height `h`.
    pub fn total_height(&self) -> f64 {
        self.header_height + self.action_bar_height + self.border_px
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RenderedBox {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CanvasGeometry {
    pub safe_origin_x: f64,
    pub safe_origin_y: f64,
    pub recommended_gap: f64,
    pub grid_snap: f64,
    pub header_height: f64,
    pub default_action_bar_height: f64,
    pub frame_border_px: f64,
}

impl Default for CanvasGeometry {
    fn default() -> Self {
        Self {
            safe_origin_x: CANVAS_DEFAULT_ORIGIN_X,
            safe_origin_y: CANVAS_DEFAULT_ORIGIN_Y,
            recommended_gap: CANVAS_RECOMMENDED_GAP,
            grid_snap: CANVAS_GRID_SNAP,
            header_height: CARD_HEADER_HEIGHT,
            default_action_bar_height: DEFAULT_ACTION_BAR_HEIGHT,
            frame_border_px: CARD_FRAME_BORDER_PX,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RenderedLayoutEntry {
    pub canvas_id: String,
    pub widget_id: String,
    pub visible: bool,
    pub z_index: i32,
    #[serde(default)]
    pub pinned: bool,
    pub rendered_box: RenderedBox,
    pub chrome: CardChromeMetrics,
}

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

/// Derive outer chrome metrics for an ACP multi-session card (header + 2px border, no action bar).
pub fn compute_acp_card_chrome() -> CardChromeMetrics {
    CardChromeMetrics {
        header_height: CARD_HEADER_HEIGHT,
        action_bar_height: 0.0,
        border_px: CARD_FRAME_BORDER_PX,
    }
}

/// Compute the real outer `.acp-session-card` bounding box from content `w`/`h` and card chrome.
pub fn compute_acp_card_rendered_box(record: &AcpSessionCardRecord) -> RenderedBox {
    let chrome = compute_acp_card_chrome();
    RenderedBox {
        x: record.x,
        y: record.y,
        width: f64::from(record.w) + chrome.border_px,
        height: f64::from(record.h.max(140)) + chrome.total_height(),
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
    fn canvas_layout_item_defaults_canvas_id_and_pinned_for_legacy_payloads() {
        let legacy: CanvasLayoutItem = serde_json::from_value(json!({
            "widgetId": "com.pulsehub.radar",
            "x": 10.0,
            "y": 20.0,
            "w": 300,
            "h": 180
        }))
        .expect("deserialize legacy layout");
        assert_eq!(legacy.canvas_id, DEFAULT_CANVAS_ID);
        assert!(legacy.visible);
        assert!(!legacy.pinned);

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

    #[test]
    fn sanitizes_canvas_viewport_defaults_and_bounds() {
        assert_eq!(
            CanvasViewport::default(),
            CanvasViewport {
                offset_x: 0.0,
                offset_y: 0.0,
                scale: 1.0,
            }
        );

        let sanitized = CanvasViewport {
            offset_x: f64::NAN,
            offset_y: -420.5,
            scale: 0.001,
        }
        .sanitized();
        assert_eq!(sanitized.offset_x, 0.0);
        assert_eq!(sanitized.offset_y, -420.5);
        assert_eq!(sanitized.scale, VIEWPORT_MIN_PERSISTED_SCALE);

        let upper = CanvasViewport {
            offset_x: 120.0,
            offset_y: f64::INFINITY,
            scale: 12.0,
        }
        .sanitized();
        assert_eq!(upper.offset_x, 120.0);
        assert_eq!(upper.offset_y, 0.0);
        assert_eq!(upper.scale, VIEWPORT_MAX_PERSISTED_SCALE);
    }
}
