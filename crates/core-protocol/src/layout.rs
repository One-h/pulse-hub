pub use widget_pkg::{
    compute_card_chrome, compute_rendered_box, compute_rendered_layout_entry, CanvasGeometry,
    CardChromeMetrics, RenderedBox, RenderedLayoutEntry, CARD_FRAME_BORDER_PX, CARD_HEADER_HEIGHT,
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
