//! Single authoritative entry point for Pulse Hub canvas geometry calculations
//! (card chrome, outer rendered boxes, non-overlapping slot search, child-card anchoring,
//! archived artifact layout restoration, and canvas auto-layout).
//!
//! Package-dependent helpers (`compute_card_chrome`, `compute_rendered_box`,
//! `compute_rendered_layout_entry`) live in `widget_pkg::layout` and are re-exported here
//! so callers across `hub-app` and `agent-workspace` only import from `hub_app::canvas_geometry`.

mod auto_layout;
mod chrome;
mod cluster_layout;
mod slot;
#[cfg(test)]
mod tests;

pub use auto_layout::{
    compute_auto_layout, compute_auto_layout_for_canvas, compute_auto_layout_for_layouts,
    AutoLayoutOutcome, AutoLayoutStrategy,
};
pub use chrome::{
    compute_acp_card_chrome, compute_acp_card_rendered_box,
    compute_acp_card_rendered_box_from_size, compute_artifact_card_rendered_box,
};
pub use cluster_layout::{
    compute_cluster_layout_for_canvas, compute_gather_session_artifacts_layout,
    compute_zone_bounds_from_boxes, is_observer_artifact, map_session_status_to_zone_color,
    task_zone_id_for_session, ClusterLayoutOutcome, TaskClusterZonePlan,
};
pub(crate) use slot::place_card_in_store;
pub use slot::{
    compute_next_pinned_viewport_slot, compute_restore_artifact_layout,
    find_non_overlapping_card_slot, find_non_overlapping_child_card_slot, CardParentAnchor,
    CardPlacementKind, CardPlacementRequest, CardPlacementResult, ChildSlotParentAnchor,
    PlaceCardViewportSize,
};
pub use widget_pkg::{compute_card_chrome, compute_rendered_box, compute_rendered_layout_entry};

pub use hub_contracts::acp::ACP_DRAWER_SESSION_ID;
pub use hub_contracts::canvas::ARTIFACT_SOURCE_BAR_CHROME_HEIGHT;

pub const DEFAULT_ORIGIN_X: f64 = hub_contracts::canvas::CANVAS_DEFAULT_ORIGIN_X;
pub const DEFAULT_ORIGIN_Y: f64 = hub_contracts::canvas::CANVAS_DEFAULT_ORIGIN_Y;
pub const DEFAULT_GAP: f64 = hub_contracts::canvas::CANVAS_RECOMMENDED_GAP;
pub const GRID_SNAP: f64 = hub_contracts::canvas::CANVAS_GRID_SNAP;

pub(crate) fn snap(v: f64) -> f64 {
    let snapped = (v / GRID_SNAP).round() * GRID_SNAP;
    if snapped == 0.0 {
        0.0
    } else {
        snapped
    }
}

pub(crate) fn snap_after(raw: f64, min_pos: f64) -> f64 {
    let snapped = snap(raw);
    if snapped < min_pos {
        let ceiled = (min_pos / GRID_SNAP).ceil() * GRID_SNAP;
        if ceiled == 0.0 {
            0.0
        } else {
            ceiled
        }
    } else {
        snapped
    }
}

pub(crate) fn snap_before(raw: f64, max_pos: f64) -> f64 {
    let snapped = snap(raw);
    if snapped > max_pos {
        let floored = (max_pos / GRID_SNAP).floor() * GRID_SNAP;
        if floored == 0.0 {
            0.0
        } else {
            floored
        }
    } else {
        snapped
    }
}
