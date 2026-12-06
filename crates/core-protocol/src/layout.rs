pub use widget_pkg::{
    compute_acp_card_chrome, compute_acp_card_rendered_box, compute_card_chrome,
    compute_rendered_box, compute_rendered_layout_entry, CanvasGeometry, CardChromeMetrics,
    RenderedBox, RenderedLayoutEntry, CARD_FRAME_BORDER_PX, CARD_HEADER_HEIGHT,
    DEFAULT_ACTION_BAR_HEIGHT,
};
use widget_pkg::{CanvasLayoutItem, WidgetPackage, DEFAULT_CANVAS_ID};

pub const DEFAULT_ORIGIN_X: f64 = widget_pkg::CANVAS_DEFAULT_ORIGIN_X;
pub const DEFAULT_ORIGIN_Y: f64 = widget_pkg::CANVAS_DEFAULT_ORIGIN_Y;
pub const DEFAULT_GAP: f64 = widget_pkg::CANVAS_RECOMMENDED_GAP;
pub const GRID_SNAP: f64 = widget_pkg::CANVAS_GRID_SNAP;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AutoLayoutStrategy {
    Grid,
    Masonry,
    Focus,
}

impl AutoLayoutStrategy {
    pub fn parse(raw: Option<&str>) -> Self {
        match raw.unwrap_or("grid").to_ascii_lowercase().as_str() {
            "masonry" => Self::Masonry,
            "focus" => Self::Focus,
            _ => Self::Grid,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Grid => "grid",
            Self::Masonry => "masonry",
            Self::Focus => "focus",
        }
    }
}

fn snap(v: f64) -> f64 {
    (v / GRID_SNAP).round() * GRID_SNAP
}

fn snap_after(raw: f64, min_pos: f64) -> f64 {
    let snapped = snap(raw);
    if snapped < min_pos {
        (min_pos / GRID_SNAP).ceil() * GRID_SNAP
    } else {
        snapped
    }
}

/// Deterministically compute non-overlapping, grid-snapped canvas positions for all unpinned widgets.
pub fn compute_auto_layout_for_layouts(
    widgets: &[WidgetPackage],
    existing_layouts: &[CanvasLayoutItem],
    strategy: AutoLayoutStrategy,
    columns: Option<usize>,
    gap: Option<f64>,
) -> Vec<CanvasLayoutItem> {
    let filtered: Vec<WidgetPackage> = widgets
        .iter()
        .filter(|pkg| {
            !existing_layouts
                .iter()
                .any(|l| l.widget_id == pkg.manifest.id && l.pinned)
        })
        .cloned()
        .collect();
    compute_auto_layout(&filtered, strategy, columns, gap)
}

/// Deterministically compute non-overlapping, grid-snapped canvas positions for all widgets.
pub fn compute_auto_layout(
    widgets: &[WidgetPackage],
    strategy: AutoLayoutStrategy,
    columns: Option<usize>,
    gap: Option<f64>,
) -> Vec<CanvasLayoutItem> {
    if widgets.is_empty() {
        return Vec::new();
    }

    let gap = gap.unwrap_or(DEFAULT_GAP).max(8.0);
    let cols = columns.unwrap_or_else(|| {
        if widgets.len() <= 2 {
            widgets.len().max(1)
        } else {
            3
        }
    });
    let cols = cols.max(1);

    match strategy {
        AutoLayoutStrategy::Grid => layout_grid(widgets, cols, gap),
        AutoLayoutStrategy::Masonry => layout_masonry(widgets, cols, gap),
        AutoLayoutStrategy::Focus => layout_focus(widgets, gap),
    }
}

fn layout_grid(widgets: &[WidgetPackage], cols: usize, gap: f64) -> Vec<CanvasLayoutItem> {
    let mut out = Vec::with_capacity(widgets.len());
    let mut col_widths = vec![0.0_f64; cols];
    let rows = widgets.len().div_ceil(cols);
    let mut row_heights = vec![0.0_f64; rows];

    for (idx, pkg) in widgets.iter().enumerate() {
        let c = idx % cols;
        let r = idx / cols;
        let chrome = compute_card_chrome(Some(pkg));
        col_widths[c] =
            col_widths[c].max(f64::from(pkg.manifest.default_size.w) + chrome.border_px);
        row_heights[r] =
            row_heights[r].max(f64::from(pkg.manifest.default_size.h) + chrome.total_height());
    }

    let mut col_x = vec![DEFAULT_ORIGIN_X; cols];
    for c in 1..cols {
        let prev_end = col_x[c - 1] + col_widths[c - 1];
        col_x[c] = snap_after(prev_end + gap, prev_end);
    }

    let mut row_y = vec![DEFAULT_ORIGIN_Y; rows];
    for r in 1..rows {
        let prev_end = row_y[r - 1] + row_heights[r - 1];
        row_y[r] = snap_after(prev_end + gap, prev_end);
    }

    for (idx, pkg) in widgets.iter().enumerate() {
        let c = idx % cols;
        let r = idx / cols;
        out.push(CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: pkg.manifest.id.clone(),
            x: col_x[c],
            y: row_y[r],
            w: pkg.manifest.default_size.w,
            h: pkg.manifest.default_size.h,
            visible: true,
            z_index: (idx + 1) as i32,
            pinned: false,
        });
    }
    out
}

fn layout_masonry(widgets: &[WidgetPackage], cols: usize, gap: f64) -> Vec<CanvasLayoutItem> {
    let mut out = Vec::with_capacity(widgets.len());
    let max_w = widgets
        .iter()
        .map(|p| f64::from(p.manifest.default_size.w) + CARD_FRAME_BORDER_PX)
        .fold(320.0_f64 + CARD_FRAME_BORDER_PX, f64::max);
    let col_step = snap_after(max_w + gap, max_w);
    // Track (next_raw_y, min_non_overlapping_y) per column so grid snapping never overlaps.
    let mut col_state = vec![(DEFAULT_ORIGIN_Y, DEFAULT_ORIGIN_Y); cols];

    for (idx, pkg) in widgets.iter().enumerate() {
        let (target_col, &(next_raw_y, min_y)) = col_state
            .iter()
            .enumerate()
            .min_by(|a, b| a.1 .0.total_cmp(&b.1 .0))
            .unwrap_or((0, &(DEFAULT_ORIGIN_Y, DEFAULT_ORIGIN_Y)));

        let x = snap(DEFAULT_ORIGIN_X + (target_col as f64) * col_step);
        let y = snap_after(next_raw_y, min_y);
        out.push(CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: pkg.manifest.id.clone(),
            x,
            y,
            w: pkg.manifest.default_size.w,
            h: pkg.manifest.default_size.h,
            visible: true,
            z_index: (idx + 1) as i32,
            pinned: false,
        });
        let chrome = compute_card_chrome(Some(pkg));
        let outer_bottom = y + f64::from(pkg.manifest.default_size.h) + chrome.total_height();
        col_state[target_col] = (outer_bottom + gap, outer_bottom);
    }
    out
}

fn layout_focus(widgets: &[WidgetPackage], gap: f64) -> Vec<CanvasLayoutItem> {
    let mut out = Vec::with_capacity(widgets.len());
    let primary = &widgets[0];
    let primary_w = primary.manifest.default_size.w.max(460);
    let primary_h = primary.manifest.default_size.h.max(280);

    out.push(CanvasLayoutItem {
        canvas_id: DEFAULT_CANVAS_ID.into(),
        widget_id: primary.manifest.id.clone(),
        x: DEFAULT_ORIGIN_X,
        y: DEFAULT_ORIGIN_Y,
        w: primary_w,
        h: primary_h,
        visible: true,
        z_index: 1,
        pinned: false,
    });

    let primary_right = DEFAULT_ORIGIN_X + f64::from(primary_w) + CARD_FRAME_BORDER_PX;
    let side_x = snap_after(primary_right + gap, primary_right);
    let mut cur_y = DEFAULT_ORIGIN_Y;
    let mut min_y = DEFAULT_ORIGIN_Y;
    for (idx, pkg) in widgets.iter().enumerate().skip(1) {
        let y = snap_after(cur_y, min_y);
        out.push(CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: pkg.manifest.id.clone(),
            x: side_x,
            y,
            w: pkg.manifest.default_size.w,
            h: pkg.manifest.default_size.h,
            visible: true,
            z_index: (idx + 1) as i32,
            pinned: false,
        });
        let chrome = compute_card_chrome(Some(pkg));
        let outer_bottom = y + f64::from(pkg.manifest.default_size.h) + chrome.total_height();
        min_y = outer_bottom;
        cur_y = outer_bottom + gap;
    }
    out
}

/// Find a grid-snapped, non-overlapping placement `(x, y)` for a new card using
/// existing outer bounding boxes (`RenderedBox`) and `CanvasGeometry` spacing rules.
pub fn find_non_overlapping_card_slot(
    occupied: &[RenderedBox],
    card_w: u32,
    card_h: u32,
    extra_chrome_height: f64,
    gap: Option<f64>,
) -> (f64, f64) {
    let gap = gap.unwrap_or(DEFAULT_GAP).max(8.0);
    let cand_w = f64::from(card_w) + CARD_FRAME_BORDER_PX;
    let cand_h = f64::from(card_h)
        + CARD_HEADER_HEIGHT
        + extra_chrome_height.max(0.0)
        + CARD_FRAME_BORDER_PX;

    let mut cand_ys = vec![DEFAULT_ORIGIN_Y];
    for box_item in occupied {
        let bottom = box_item.y + box_item.height;
        let next_y = snap_after(bottom + gap, bottom + gap);
        if next_y >= DEFAULT_ORIGIN_Y {
            cand_ys.push(next_y);
        }
    }
    cand_ys.sort_by(|a, b| a.total_cmp(b));
    cand_ys.dedup_by(|a, b| (*a - *b).abs() < 0.5);

    let cols = [DEFAULT_ORIGIN_X, 460.0, 860.0];
    for y in cand_ys {
        for raw_x in cols {
            let x = snap(raw_x);
            let overlaps = occupied.iter().any(|box_item| {
                x < box_item.x + box_item.width + gap
                    && x + cand_w + gap > box_item.x
                    && y < box_item.y + box_item.height + gap
                    && y + cand_h + gap > box_item.y
            });
            if !overlaps {
                return (x, y);
            }
        }
    }

    (
        DEFAULT_ORIGIN_X,
        snap_after(
            DEFAULT_ORIGIN_Y + (occupied.len() as f64) * 340.0,
            DEFAULT_ORIGIN_Y,
        ),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use widget_pkg::{DEFAULT_ACP_CARD_HEIGHT, DEFAULT_ACP_CARD_WIDTH};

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
}
