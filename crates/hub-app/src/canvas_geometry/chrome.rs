use hub_contracts::acp::{AcpSessionCardRecord, ACP_CARD_MIN_CONTENT_HEIGHT};
use hub_contracts::canvas::{
    CardChromeMetrics, RenderedBox, CARD_FRAME_BORDER_PX, CARD_HEADER_HEIGHT,
};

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
