use super::ARTIFACT_SOURCE_BAR_CHROME_HEIGHT;
use hub_contracts::acp::{AcpSessionCardRecord, ACP_CARD_MIN_CONTENT_HEIGHT};
use hub_contracts::canvas::{
    CanvasLayoutItem, CardChromeMetrics, RenderedBox, CARD_FRAME_BORDER_PX, CARD_HEADER_HEIGHT,
};
use widget_pkg::{compute_rendered_box, WidgetPackage};

/// Derive outer chrome metrics for an ACP multi-session card (header + 2px border, no action bar).
pub fn compute_acp_card_chrome() -> CardChromeMetrics {
    CardChromeMetrics {
        header_height: CARD_HEADER_HEIGHT,
        action_bar_height: 0.0,
        border_px: CARD_FRAME_BORDER_PX,
    }
}

/// Compute the real outer `.acp-session-card` bounding box from coordinates, content `w`/`h`,
/// and ACP card chrome (enforcing the minimum `ACP_CARD_MIN_CONTENT_HEIGHT` content height).
pub fn compute_acp_card_rendered_box_from_size(x: f64, y: f64, w: u32, h: u32) -> RenderedBox {
    let chrome = compute_acp_card_chrome();
    RenderedBox {
        x,
        y,
        width: f64::from(w) + chrome.border_px,
        height: f64::from(h.max(ACP_CARD_MIN_CONTENT_HEIGHT)) + chrome.total_height(),
    }
}

/// Compute the real outer `.acp-session-card` bounding box from content `w`/`h` and card chrome.
pub fn compute_acp_card_rendered_box(record: &AcpSessionCardRecord) -> RenderedBox {
    compute_acp_card_rendered_box_from_size(record.x, record.y, record.w, record.h)
}

/// Compute outer `.widget-frame` bounding box for a deliverable artifact card, accounting for
/// the extra `ARTIFACT_SOURCE_BAR_CHROME_HEIGHT` chrome bar when `widget` has artifact metadata
/// (or when `widget` is omitted for a known artifact card).
pub fn compute_artifact_card_rendered_box(
    layout: &CanvasLayoutItem,
    widget: Option<&WidgetPackage>,
) -> RenderedBox {
    let mut base = compute_rendered_box(layout, widget);
    let has_artifact_chrome = widget.is_none_or(|pkg| pkg.manifest.artifact.is_some());
    if has_artifact_chrome {
        base.height += ARTIFACT_SOURCE_BAR_CHROME_HEIGHT;
    }
    base
}
