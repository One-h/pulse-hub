use widget_pkg::{CanvasLayoutItem, WidgetPackage, DEFAULT_CANVAS_ID};

pub const DEFAULT_ORIGIN_X: f64 = 60.0;
pub const DEFAULT_ORIGIN_Y: f64 = 80.0;
pub const DEFAULT_GAP: f64 = 24.0;
pub const CARD_HEADER_HEIGHT: f64 = 30.0;
pub const GRID_SNAP: f64 = 20.0;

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
        col_widths[c] = col_widths[c].max(f64::from(pkg.manifest.default_size.w));
        row_heights[r] =
            row_heights[r].max(f64::from(pkg.manifest.default_size.h) + CARD_HEADER_HEIGHT);
    }

    for (idx, pkg) in widgets.iter().enumerate() {
        let c = idx % cols;
        let r = idx / cols;
        let x: f64 = DEFAULT_ORIGIN_X + col_widths[..c].iter().sum::<f64>() + (c as f64) * gap;
        let y: f64 = DEFAULT_ORIGIN_Y + row_heights[..r].iter().sum::<f64>() + (r as f64) * gap;

        out.push(CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: pkg.manifest.id.clone(),
            x: snap(x),
            y: snap(y),
            w: pkg.manifest.default_size.w,
            h: pkg.manifest.default_size.h,
            visible: true,
            z_index: (idx + 1) as i32,
        });
    }
    out
}

fn layout_masonry(widgets: &[WidgetPackage], cols: usize, gap: f64) -> Vec<CanvasLayoutItem> {
    let mut out = Vec::with_capacity(widgets.len());
    let max_w = widgets
        .iter()
        .map(|p| f64::from(p.manifest.default_size.w))
        .fold(320.0_f64, f64::max);
    let col_step = snap(max_w + gap);
    let mut col_y = vec![DEFAULT_ORIGIN_Y; cols];

    for (idx, pkg) in widgets.iter().enumerate() {
        let (target_col, &min_y) = col_y
            .iter()
            .enumerate()
            .min_by(|a, b| a.1.total_cmp(b.1))
            .unwrap_or((0, &DEFAULT_ORIGIN_Y));

        let x = snap(DEFAULT_ORIGIN_X + (target_col as f64) * col_step);
        let y = snap(min_y);
        out.push(CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: pkg.manifest.id.clone(),
            x,
            y,
            w: pkg.manifest.default_size.w,
            h: pkg.manifest.default_size.h,
            visible: true,
            z_index: (idx + 1) as i32,
        });
        col_y[target_col] = y + f64::from(pkg.manifest.default_size.h) + CARD_HEADER_HEIGHT + gap;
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
    });

    let side_x = snap(DEFAULT_ORIGIN_X + f64::from(primary_w) + gap);
    let mut cur_y = DEFAULT_ORIGIN_Y;
    for (idx, pkg) in widgets.iter().enumerate().skip(1) {
        let y = snap(cur_y);
        out.push(CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: pkg.manifest.id.clone(),
            x: side_x,
            y,
            w: pkg.manifest.default_size.w,
            h: pkg.manifest.default_size.h,
            visible: true,
            z_index: (idx + 1) as i32,
        });
        cur_y = y + f64::from(pkg.manifest.default_size.h) + CARD_HEADER_HEIGHT + gap;
    }
    out
}
