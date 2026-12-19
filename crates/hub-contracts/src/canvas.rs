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
/// Height of the source status bar rendered below deliverable artifact card headers.
pub const ARTIFACT_SOURCE_BAR_CHROME_HEIGHT: f64 = 26.0;
/// Minimum semantic zone frame width in logical px.
pub const CANVAS_ZONE_MIN_WIDTH: f64 = 280.0;
/// Minimum semantic zone frame height in logical px.
pub const CANVAS_ZONE_MIN_HEIGHT: f64 = 180.0;
/// Semantic zone header height in logical px.
pub const CANVAS_ZONE_HEADER_HEIGHT: f64 = 38.0;
/// Horizontal padding inside a semantic zone frame in logical px.
pub const CANVAS_ZONE_PADDING_X: f64 = 24.0;
/// Top padding below zone header in logical px.
pub const CANVAS_ZONE_PADDING_TOP: f64 = 16.0;
/// Bottom padding inside a semantic zone frame in logical px.
pub const CANVAS_ZONE_PADDING_BOTTOM: f64 = 24.0;
/// Deterministic ID prefix for auto-managed task cluster zones.
pub const TASK_ZONE_ID_PREFIX: &str = "zone-task-";

/// Returns whether a canvas zone ID belongs to an auto-managed task cluster zone.
pub fn is_task_zone_id(id: &str) -> bool {
    id.trim().starts_with(TASK_ZONE_ID_PREFIX)
}

/// Supported automatic layout strategies for a canvas.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AutoLayoutStrategy {
    #[default]
    Grid,
    Masonry,
    Focus,
    Cluster,
}

impl AutoLayoutStrategy {
    pub fn parse(raw: Option<&str>) -> Self {
        match raw.unwrap_or("grid").trim().to_ascii_lowercase().as_str() {
            "masonry" => Self::Masonry,
            "focus" => Self::Focus,
            "cluster" => Self::Cluster,
            _ => Self::Grid,
        }
    }

    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Grid => "grid",
            Self::Masonry => "masonry",
            Self::Focus => "focus",
            Self::Cluster => "cluster",
        }
    }
}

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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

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
