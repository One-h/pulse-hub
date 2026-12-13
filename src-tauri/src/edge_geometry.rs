use hub_contracts::desktop::{
    DesktopSettings, EdgeDirection, EDGE_SIZE_PERCENT_MAX, EDGE_SIZE_PERCENT_MIN,
};

const MIN_LOGICAL_DRAWER_WIDTH: f64 = 260.0;
const MIN_LOGICAL_DRAWER_HEIGHT: f64 = 180.0;
pub const AUTO_HIDE_GRACE_MS: u128 = 250;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RectPx {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MonitorGeometryInput {
    pub bounds: RectPx,
    pub work_area: RectPx,
    pub scale_factor: f64,
    pub is_primary: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EdgeWindowPlacement {
    pub x: i32,
    pub y: i32,
    pub inner_width: u32,
    pub inner_height: u32,
    pub outer_width: u32,
    pub outer_height: u32,
    pub is_logical: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowGeometrySnapshot {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub is_logical: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum WindowPresentationMode {
    #[default]
    Standard,
    EdgeDrawer(EdgeDirection),
}

impl WindowPresentationMode {
    pub fn active_edge(self) -> Option<EdgeDirection> {
        match self {
            Self::Standard => None,
            Self::EdgeDrawer(edge) => Some(edge),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EdgeSummonAction {
    Summon(EdgeDirection),
    Hide,
}

pub fn sanitize_scale_factor(scale_factor: f64) -> f64 {
    if scale_factor.is_finite() && scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    }
}

/// Convert a physical-pixel rectangle reported by the OS/Tauri into logical points.
pub fn physical_to_logical_rect(rect: RectPx, scale_factor: f64) -> RectPx {
    let scale = sanitize_scale_factor(scale_factor);
    RectPx {
        x: (rect.x as f64 / scale).round() as i32,
        y: (rect.y as f64 / scale).round() as i32,
        width: (rect.width as f64 / scale).round().max(1.0) as u32,
        height: (rect.height as f64 / scale).round().max(1.0) as u32,
    }
}

/// Convert a logical-point rectangle into physical pixels at the target monitor's DPI scale.
#[cfg(test)]
pub fn logical_to_physical_rect(rect: RectPx, scale_factor: f64) -> RectPx {
    let scale = sanitize_scale_factor(scale_factor);
    RectPx {
        x: (rect.x as f64 * scale).round() as i32,
        y: (rect.y as f64 * scale).round() as i32,
        width: (rect.width as f64 * scale).round().max(1.0) as u32,
        height: (rect.height as f64 * scale).round().max(1.0) as u32,
    }
}

/// Align cursor coordinates with the coordinate space used by `MonitorGeometryInput`.
/// On macOS, `tao::EventLoop::cursor_position` scales logical mouse coords by the primary
/// monitor's `scale_factor`; dividing by `primary_scale_factor` brings it back into the
/// shared global macOS logical desktop coordinate space across mixed-DPI screens.
pub fn normalize_cursor_for_monitors(
    cursor_physical_x: f64,
    cursor_physical_y: f64,
    primary_scale_factor: f64,
    use_logical_coords: bool,
) -> (f64, f64) {
    if !use_logical_coords {
        return (cursor_physical_x, cursor_physical_y);
    }
    let scale = sanitize_scale_factor(primary_scale_factor);
    (cursor_physical_x / scale, cursor_physical_y / scale)
}

fn squared_distance_to_rect(px: f64, py: f64, rect: RectPx) -> f64 {
    let left = rect.x as f64;
    let top = rect.y as f64;
    let right = left + rect.width as f64;
    let bottom = top + rect.height as f64;
    let dx = if px < left {
        left - px
    } else if px > right {
        px - right
    } else {
        0.0
    };
    let dy = if py < top {
        top - py
    } else if py > bottom {
        py - bottom
    } else {
        0.0
    };
    dx * dx + dy * dy
}

fn rect_contains_point(rect: RectPx, px: f64, py: f64) -> bool {
    let left = rect.x as f64;
    let top = rect.y as f64;
    let right = left + rect.width as f64;
    let bottom = top + rect.height as f64;
    px >= left && px < right && py >= top && py < bottom
}

/// Select the monitor containing `cursor`, falling back to nearest monitor, `current_idx`, primary, or 0.
pub fn select_monitor_index(
    monitors: &[MonitorGeometryInput],
    cursor: Option<(f64, f64)>,
    current_idx: Option<usize>,
) -> Option<usize> {
    if monitors.is_empty() {
        return None;
    }

    if let Some((cx, cy)) = cursor {
        if let Some((idx, _)) = monitors
            .iter()
            .enumerate()
            .find(|(_, m)| rect_contains_point(m.bounds, cx, cy))
        {
            return Some(idx);
        }

        // Handle right/bottom boundary pixels or rounding by choosing the closest monitor bounds
        if let Some((idx, _)) = monitors.iter().enumerate().min_by(|(_, a), (_, b)| {
            squared_distance_to_rect(cx, cy, a.bounds)
                .total_cmp(&squared_distance_to_rect(cx, cy, b.bounds))
        }) {
            return Some(idx);
        }
    }

    if let Some(idx) = current_idx.filter(|&i| i < monitors.len()) {
        return Some(idx);
    }

    monitors.iter().position(|m| m.is_primary).or(Some(0))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EdgeResizePlacement {
    pub placement: EdgeWindowPlacement,
    pub size_percent: u8,
}

fn axis_bounds_for_edge(
    work_area: RectPx,
    scale_factor: f64,
    direction: EdgeDirection,
    is_logical: bool,
) -> (u32, u32, u32) {
    let safe_axis = match direction {
        EdgeDirection::Left | EdgeDirection::Right => work_area.width.max(1),
        EdgeDirection::Top | EdgeDirection::Bottom => work_area.height.max(1),
    };
    let coord_scale = if is_logical {
        1.0
    } else {
        sanitize_scale_factor(scale_factor)
    };
    let min_logical = match direction {
        EdgeDirection::Left | EdgeDirection::Right => MIN_LOGICAL_DRAWER_WIDTH,
        EdgeDirection::Top | EdgeDirection::Bottom => MIN_LOGICAL_DRAWER_HEIGHT,
    };
    let min_logical_outer = ((min_logical * coord_scale).round() as u32).min(safe_axis);
    let min_pct_outer =
        ((f64::from(safe_axis) * (f64::from(EDGE_SIZE_PERCENT_MIN) / 100.0)).round() as u32)
            .clamp(min_logical_outer, safe_axis);
    let max_pct_outer =
        ((f64::from(safe_axis) * (f64::from(EDGE_SIZE_PERCENT_MAX) / 100.0)).round() as u32)
            .clamp(min_pct_outer, safe_axis);
    (safe_axis, min_pct_outer, max_pct_outer)
}

fn build_anchored_placement(
    work_area: RectPx,
    direction: EdgeDirection,
    clamped_outer_extent: u32,
    frame_insets: (u32, u32),
    is_logical: bool,
) -> EdgeWindowPlacement {
    let safe_w = work_area.width.max(1);
    let safe_h = work_area.height.max(1);

    let (x, y, outer_width, outer_height) = match direction {
        EdgeDirection::Left => {
            let w = clamped_outer_extent.clamp(1, safe_w);
            (work_area.x, work_area.y, w, safe_h)
        }
        EdgeDirection::Right => {
            let w = clamped_outer_extent.clamp(1, safe_w);
            let x = work_area.x + (safe_w - w) as i32;
            (x, work_area.y, w, safe_h)
        }
        EdgeDirection::Top => {
            let h = clamped_outer_extent.clamp(1, safe_h);
            (work_area.x, work_area.y, safe_w, h)
        }
        EdgeDirection::Bottom => {
            let h = clamped_outer_extent.clamp(1, safe_h);
            let y = work_area.y + (safe_h - h) as i32;
            (work_area.x, y, safe_w, h)
        }
    };

    let inner_width = outer_width.saturating_sub(frame_insets.0).max(1);
    let inner_height = outer_height.saturating_sub(frame_insets.1).max(1);

    EdgeWindowPlacement {
        x,
        y,
        inner_width,
        inner_height,
        outer_width,
        outer_height,
        is_logical,
    }
}

/// Compute exact edge-docked window placement within `work_area`, accounting for DPI scale
/// and optional non-client window frame insets `(outer_w - inner_w, outer_h - inner_h)`.
pub fn compute_edge_drawer_placement(
    work_area: RectPx,
    scale_factor: f64,
    direction: EdgeDirection,
    size_percent: u8,
    frame_insets: (u32, u32),
    is_logical: bool,
) -> EdgeWindowPlacement {
    let (safe_axis, min_outer, max_outer) =
        axis_bounds_for_edge(work_area, scale_factor, direction, is_logical);
    let pct = f64::from(size_percent.clamp(EDGE_SIZE_PERCENT_MIN, EDGE_SIZE_PERCENT_MAX)) / 100.0;
    let outer_extent = ((f64::from(safe_axis) * pct).round() as u32).clamp(min_outer, max_outer);
    build_anchored_placement(work_area, direction, outer_extent, frame_insets, is_logical)
}

/// Recompute anchored edge-drawer placement along the single inward axis from a requested
/// logical CSS inner extent (`width` for `Left`/`Right`, `height` for `Top`/`Bottom`),
/// clamping within `EDGE_SIZE_PERCENT_MIN..=EDGE_SIZE_PERCENT_MAX` and minimum drawer bounds.
pub fn compute_edge_drawer_resize_from_px(
    work_area: RectPx,
    scale_factor: f64,
    direction: EdgeDirection,
    target_inner_logical_px: f64,
    frame_insets: (u32, u32),
    is_logical: bool,
) -> EdgeResizePlacement {
    let (safe_axis, min_outer, max_outer) =
        axis_bounds_for_edge(work_area, scale_factor, direction, is_logical);
    let coord_scale = if is_logical {
        1.0
    } else {
        sanitize_scale_factor(scale_factor)
    };
    let frame_inset = match direction {
        EdgeDirection::Left | EdgeDirection::Right => frame_insets.0,
        EdgeDirection::Top | EdgeDirection::Bottom => frame_insets.1,
    };

    let outer_extent = if target_inner_logical_px.is_finite() && target_inner_logical_px > 0.0 {
        let requested_inner = (target_inner_logical_px * coord_scale)
            .round()
            .clamp(1.0, f64::from(safe_axis)) as u32;
        requested_inner
            .saturating_add(frame_inset)
            .clamp(min_outer, max_outer)
    } else {
        min_outer
    };

    let placement =
        build_anchored_placement(work_area, direction, outer_extent, frame_insets, is_logical);
    let raw_pct = ((f64::from(outer_extent) / f64::from(safe_axis)) * 100.0).round() as i32;
    let size_percent = raw_pct.clamp(
        i32::from(EDGE_SIZE_PERCENT_MIN),
        i32::from(EDGE_SIZE_PERCENT_MAX),
    ) as u8;

    EdgeResizePlacement {
        placement,
        size_percent,
    }
}

/// Recompute anchored edge-drawer placement from a percentage clamped to
/// `EDGE_SIZE_PERCENT_MIN..=EDGE_SIZE_PERCENT_MAX`.
pub fn compute_edge_drawer_resize_from_percent(
    work_area: RectPx,
    scale_factor: f64,
    direction: EdgeDirection,
    size_percent: u8,
    frame_insets: (u32, u32),
    is_logical: bool,
) -> EdgeResizePlacement {
    let clamped_pct = size_percent.clamp(EDGE_SIZE_PERCENT_MIN, EDGE_SIZE_PERCENT_MAX);
    let placement = compute_edge_drawer_placement(
        work_area,
        scale_factor,
        direction,
        clamped_pct,
        frame_insets,
        is_logical,
    );
    EdgeResizePlacement {
        placement,
        size_percent: clamped_pct,
    }
}

/// Pure single-window reuse state transition for directional global summon.
pub fn decide_edge_summon_action(
    window_hidden: bool,
    visible: bool,
    minimized: bool,
    mode: WindowPresentationMode,
    target_edge: EdgeDirection,
) -> EdgeSummonAction {
    if !window_hidden
        && visible
        && !minimized
        && mode == WindowPresentationMode::EdgeDrawer(target_edge)
    {
        return EdgeSummonAction::Hide;
    }
    EdgeSummonAction::Summon(target_edge)
}

/// Pure auto-hide-on-blur policy: only hides an unpinned edge drawer after summon grace period.
pub fn should_auto_hide_on_blur(
    mode: WindowPresentationMode,
    settings: &DesktopSettings,
    window_hidden: bool,
    elapsed_ms_since_summon: u128,
) -> bool {
    if window_hidden || settings.always_on_top || elapsed_ms_since_summon < AUTO_HIDE_GRACE_MS {
        return false;
    }
    match mode {
        WindowPresentationMode::Standard => false,
        WindowPresentationMode::EdgeDrawer(edge) => {
            settings.edge_summon.slot(edge).auto_hide_on_blur
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_all_four_edges_within_work_area_with_menu_bar_and_taskbar_offsets() {
        // 1920x1080 display with 40px top bar, 48px bottom taskbar, 60px left dock
        let work_area = RectPx {
            x: 60,
            y: 40,
            width: 1860,
            height: 992,
        };

        let left =
            compute_edge_drawer_placement(work_area, 1.0, EdgeDirection::Left, 30, (0, 0), false);
        assert_eq!(left.x, 60);
        assert_eq!(left.y, 40);
        assert_eq!(left.outer_width, 558);
        assert_eq!(left.outer_height, 992);

        let right =
            compute_edge_drawer_placement(work_area, 1.0, EdgeDirection::Right, 30, (0, 0), false);
        assert_eq!(right.x, 60 + 1860 - 558);
        assert_eq!(right.y, 40);
        assert_eq!(
            right.x + right.outer_width as i32,
            work_area.x + work_area.width as i32
        );
        assert_eq!(right.outer_height, 992);

        let top =
            compute_edge_drawer_placement(work_area, 1.0, EdgeDirection::Top, 35, (0, 0), false);
        assert_eq!(top.x, 60);
        assert_eq!(top.y, 40);
        assert_eq!(top.outer_width, 1860);
        assert_eq!(top.outer_height, 347);

        let bottom =
            compute_edge_drawer_placement(work_area, 1.0, EdgeDirection::Bottom, 35, (0, 0), false);
        assert_eq!(bottom.x, 60);
        assert_eq!(bottom.y, 40 + 992 - 347);
        assert_eq!(
            bottom.y + bottom.outer_height as i32,
            work_area.y + work_area.height as i32
        );
        assert_eq!(bottom.outer_width, 1860);
    }

    #[test]
    fn handles_hidpi_scale_factor_and_frame_insets_without_overflowing_work_area() {
        // Retina 2x macOS physical work area (origin at x=0, y=50 menu bar; 2880x1750 physical)
        let physical_work_area = RectPx {
            x: 0,
            y: 50,
            width: 2880,
            height: 1750,
        };
        let logical_work_area = physical_to_logical_rect(physical_work_area, 2.0);
        assert_eq!(
            logical_work_area,
            RectPx {
                x: 0,
                y: 25,
                width: 1440,
                height: 875,
            }
        );

        // Decorated window on macOS with 28pt titlebar height -> inner_height = outer_height - 28
        let mac_left = compute_edge_drawer_placement(
            logical_work_area,
            2.0,
            EdgeDirection::Left,
            30,
            (0, 28),
            true,
        );
        assert_eq!(mac_left.x, 0);
        assert_eq!(mac_left.y, 25);
        assert_eq!(mac_left.outer_width, 432);
        assert_eq!(mac_left.outer_height, 875);
        assert_eq!(mac_left.inner_height, 847);
        assert!(mac_left.is_logical);

        // Windows 150% DPI monitor (2560x1440 physical, 60px taskbar -> work height 1380)
        // Minimum logical drawer width (260) scales to 390px physical at 1.5x DPI
        let win_small_pct = compute_edge_drawer_placement(
            RectPx {
                x: -2560,
                y: 0,
                width: 2560,
                height: 1380,
            },
            1.5,
            EdgeDirection::Right,
            10, // clamps to 20% -> 512px (>= 390px)
            (16, 40),
            false,
        );
        assert_eq!(win_small_pct.outer_width, 512);
        assert_eq!(win_small_pct.inner_width, 496);
        assert_eq!(win_small_pct.outer_height, 1380);
        assert_eq!(win_small_pct.inner_height, 1340);
        assert_eq!(win_small_pct.x, -2560 + 2560 - 512);

        // Narrow 1200px @ 1.5x monitor at 20% = 240px < min 390px -> enforces scaled min width
        let win_min_width = compute_edge_drawer_placement(
            RectPx {
                x: 0,
                y: 0,
                width: 1200,
                height: 900,
            },
            1.5,
            EdgeDirection::Left,
            20,
            (0, 0),
            false,
        );
        assert_eq!(win_min_width.outer_width, 390);
    }

    #[test]
    fn converts_logical_to_physical_and_selects_monitor_in_mixed_dpi_multi_display_setup() {
        let logical = RectPx {
            x: 1440,
            y: 25,
            width: 576,
            height: 1055,
        };
        let phys = logical_to_physical_rect(logical, 1.25);
        assert_eq!(
            phys,
            RectPx {
                x: 1800,
                y: 31,
                width: 720,
                height: 1319,
            }
        );

        // Mixed-DPI macOS setup in global logical coordinates:
        // Primary Retina (scale 2.0): [0..1440, 0..900]
        // External monitor to the right (scale 1.0): [1440..3360, 0..1080]
        let monitors = vec![
            MonitorGeometryInput {
                bounds: RectPx {
                    x: 0,
                    y: 0,
                    width: 1440,
                    height: 900,
                },
                work_area: RectPx {
                    x: 0,
                    y: 25,
                    width: 1440,
                    height: 875,
                },
                scale_factor: 2.0,
                is_primary: true,
            },
            MonitorGeometryInput {
                bounds: RectPx {
                    x: 1440,
                    y: 0,
                    width: 1920,
                    height: 1080,
                },
                work_area: RectPx {
                    x: 1440,
                    y: 25,
                    width: 1920,
                    height: 1005,
                },
                scale_factor: 1.0,
                is_primary: false,
            },
        ];

        // Cursor on external monitor at logical (2000, 400) -> tao reports (4000, 800) physical
        let normalized_cursor = normalize_cursor_for_monitors(4000.0, 800.0, 2.0, true);
        assert_eq!(normalized_cursor, (2000.0, 400.0));
        assert_eq!(
            select_monitor_index(&monitors, Some(normalized_cursor), Some(0)),
            Some(1)
        );

        // Cursor on primary Retina monitor
        let primary_cursor = normalize_cursor_for_monitors(500.0, 400.0, 2.0, true);
        assert_eq!(
            select_monitor_index(&monitors, Some(primary_cursor), Some(1)),
            Some(0)
        );

        // Unavailable cursor falls back to current window monitor, then primary
        assert_eq!(select_monitor_index(&monitors, None, Some(1)), Some(1));
        assert_eq!(select_monitor_index(&monitors, None, None), Some(0));
    }

    #[test]
    fn edge_summon_toggle_and_auto_hide_on_blur_respect_state_and_pinning() {
        // Hidden standard window -> Summon Left
        assert_eq!(
            decide_edge_summon_action(
                true,
                false,
                false,
                WindowPresentationMode::Standard,
                EdgeDirection::Left
            ),
            EdgeSummonAction::Summon(EdgeDirection::Left)
        );
        // Visible on Left -> pressing Left again hides
        assert_eq!(
            decide_edge_summon_action(
                false,
                true,
                false,
                WindowPresentationMode::EdgeDrawer(EdgeDirection::Left),
                EdgeDirection::Left
            ),
            EdgeSummonAction::Hide
        );
        // Visible on Left -> pressing Right switches to Right
        assert_eq!(
            decide_edge_summon_action(
                false,
                true,
                false,
                WindowPresentationMode::EdgeDrawer(EdgeDirection::Left),
                EdgeDirection::Right
            ),
            EdgeSummonAction::Summon(EdgeDirection::Right)
        );

        let mut settings = DesktopSettings::default();
        settings.edge_summon.left.auto_hide_on_blur = true;
        settings.edge_summon.right.auto_hide_on_blur = false;

        // Standard window never auto-hides on blur
        assert!(!should_auto_hide_on_blur(
            WindowPresentationMode::Standard,
            &settings,
            false,
            1000
        ));
        // Edge drawer within grace period (<250ms) does not flicker-hide
        assert!(!should_auto_hide_on_blur(
            WindowPresentationMode::EdgeDrawer(EdgeDirection::Left),
            &settings,
            false,
            100
        ));
        // Unpinned Left drawer hides after grace period
        assert!(should_auto_hide_on_blur(
            WindowPresentationMode::EdgeDrawer(EdgeDirection::Left),
            &settings,
            false,
            300
        ));
        // Right drawer with auto_hide_on_blur disabled stays visible
        assert!(!should_auto_hide_on_blur(
            WindowPresentationMode::EdgeDrawer(EdgeDirection::Right),
            &settings,
            false,
            300
        ));
        // Pinned (alwaysOnTop) suppresses auto-hide on blur
        settings.always_on_top = true;
        assert!(!should_auto_hide_on_blur(
            WindowPresentationMode::EdgeDrawer(EdgeDirection::Left),
            &settings,
            false,
            300
        ));
    }

    #[test]
    fn single_axis_inward_resize_keeps_anchored_edges_flush_and_clamps_percent_bounds() {
        let work_area = RectPx {
            x: 60,
            y: 40,
            width: 1860,
            height: 992,
        };
        let work_right = work_area.x + work_area.width as i32;
        let work_bottom = work_area.y + work_area.height as i32;

        // Left drawer: expands rightward only; left/top/bottom stay pinned
        let left_mid = compute_edge_drawer_resize_from_px(
            work_area,
            1.0,
            EdgeDirection::Left,
            744.0,
            (0, 0),
            false,
        );
        assert_eq!(left_mid.placement.x, work_area.x);
        assert_eq!(left_mid.placement.y, work_area.y);
        assert_eq!(left_mid.placement.outer_width, 744);
        assert_eq!(left_mid.placement.outer_height, work_area.height);
        assert_eq!(left_mid.size_percent, 40);

        // Right drawer: expands leftward only; right/top/bottom stay flush
        let right_mid = compute_edge_drawer_resize_from_px(
            work_area,
            1.0,
            EdgeDirection::Right,
            800.0,
            (0, 0),
            false,
        );
        assert_eq!(
            right_mid.placement.x + right_mid.placement.outer_width as i32,
            work_right
        );
        assert_eq!(right_mid.placement.y, work_area.y);
        assert_eq!(right_mid.placement.outer_width, 800);
        assert_eq!(right_mid.placement.outer_height, work_area.height);
        assert_eq!(right_mid.size_percent, 43);

        // Top drawer: expands downward only; top/left/right stay flush
        let top_mid = compute_edge_drawer_resize_from_px(
            work_area,
            1.0,
            EdgeDirection::Top,
            450.0,
            (0, 0),
            false,
        );
        assert_eq!(top_mid.placement.x, work_area.x);
        assert_eq!(top_mid.placement.y, work_area.y);
        assert_eq!(top_mid.placement.outer_width, work_area.width);
        assert_eq!(top_mid.placement.outer_height, 450);
        assert_eq!(top_mid.size_percent, 45);

        // Bottom drawer: expands upward only; bottom/left/right stay flush
        let bottom_mid = compute_edge_drawer_resize_from_px(
            work_area,
            1.0,
            EdgeDirection::Bottom,
            496.0,
            (0, 0),
            false,
        );
        assert_eq!(bottom_mid.placement.x, work_area.x);
        assert_eq!(
            bottom_mid.placement.y + bottom_mid.placement.outer_height as i32,
            work_bottom
        );
        assert_eq!(bottom_mid.placement.outer_width, work_area.width);
        assert_eq!(bottom_mid.placement.outer_height, 496);
        assert_eq!(bottom_mid.size_percent, 50);

        // Clamping below EDGE_SIZE_PERCENT_MIN (20%) & negative/NaN guard
        let left_too_small = compute_edge_drawer_resize_from_px(
            work_area,
            1.0,
            EdgeDirection::Left,
            40.0,
            (0, 0),
            false,
        );
        assert_eq!(left_too_small.size_percent, EDGE_SIZE_PERCENT_MIN);
        assert_eq!(left_too_small.placement.outer_width, 372);
        assert_eq!(left_too_small.placement.x, work_area.x);

        let right_negative = compute_edge_drawer_resize_from_px(
            work_area,
            1.0,
            EdgeDirection::Right,
            -120.0,
            (0, 0),
            false,
        );
        assert_eq!(right_negative.size_percent, EDGE_SIZE_PERCENT_MIN);
        assert_eq!(
            right_negative.placement.x + right_negative.placement.outer_width as i32,
            work_right
        );

        let bottom_nan = compute_edge_drawer_resize_from_px(
            work_area,
            1.0,
            EdgeDirection::Bottom,
            f64::NAN,
            (0, 0),
            false,
        );
        assert_eq!(bottom_nan.size_percent, EDGE_SIZE_PERCENT_MIN);
        assert_eq!(
            bottom_nan.placement.y + bottom_nan.placement.outer_height as i32,
            work_bottom
        );

        // Clamping above EDGE_SIZE_PERCENT_MAX (60%)
        let right_too_wide = compute_edge_drawer_resize_from_px(
            work_area,
            1.0,
            EdgeDirection::Right,
            1700.0,
            (0, 0),
            false,
        );
        assert_eq!(right_too_wide.size_percent, EDGE_SIZE_PERCENT_MAX);
        assert_eq!(right_too_wide.placement.outer_width, 1116);
        assert_eq!(
            right_too_wide.placement.x + right_too_wide.placement.outer_width as i32,
            work_right
        );

        let top_too_tall = compute_edge_drawer_resize_from_px(
            work_area,
            1.0,
            EdgeDirection::Top,
            950.0,
            (0, 0),
            false,
        );
        assert_eq!(top_too_tall.size_percent, EDGE_SIZE_PERCENT_MAX);
        assert_eq!(top_too_tall.placement.outer_height, 595);

        // Windows 150% HiDPI with frame insets (16, 40):
        // CSS inner width 600 -> 900px physical inner + 16px frame = 916px outer on 2560px monitor
        let win_dpi_work = RectPx {
            x: 0,
            y: 0,
            width: 2560,
            height: 1380,
        };
        let win_resize = compute_edge_drawer_resize_from_px(
            win_dpi_work,
            1.5,
            EdgeDirection::Right,
            600.0,
            (16, 40),
            false,
        );
        assert_eq!(win_resize.placement.outer_width, 916);
        assert_eq!(win_resize.placement.inner_width, 900);
        assert_eq!(win_resize.placement.x, 2560 - 916);
        assert_eq!(win_resize.size_percent, 36);

        // Percent-based resize helper clamps cleanly across bounds
        let pct_clamped = compute_edge_drawer_resize_from_percent(
            work_area,
            1.0,
            EdgeDirection::Bottom,
            85,
            (0, 0),
            false,
        );
        assert_eq!(pct_clamped.size_percent, EDGE_SIZE_PERCENT_MAX);
        assert_eq!(
            pct_clamped.placement.y + pct_clamped.placement.outer_height as i32,
            work_bottom
        );
    }
}
