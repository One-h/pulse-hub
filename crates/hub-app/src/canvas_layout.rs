use hub_contracts::acp::AcpSessionCardRecord;
use hub_contracts::canvas::{
    compute_acp_card_chrome, CanvasLayoutItem, CardChromeMetrics, CANVAS_DEFAULT_ORIGIN_X,
    CANVAS_DEFAULT_ORIGIN_Y, CANVAS_GRID_SNAP, CANVAS_RECOMMENDED_GAP, CARD_FRAME_BORDER_PX,
    DEFAULT_CANVAS_ID,
};
use widget_pkg::{compute_card_chrome, WidgetPackage};

pub const ACP_DRAWER_SESSION_ID: &str = "acp-drawer";

const DEFAULT_ORIGIN_X: f64 = CANVAS_DEFAULT_ORIGIN_X;
const DEFAULT_ORIGIN_Y: f64 = CANVAS_DEFAULT_ORIGIN_Y;
const DEFAULT_GAP: f64 = CANVAS_RECOMMENDED_GAP;
const GRID_SNAP: f64 = CANVAS_GRID_SNAP;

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
    let snapped = (v / GRID_SNAP).round() * GRID_SNAP;
    if snapped == 0.0 {
        0.0
    } else {
        snapped
    }
}

fn snap_after(raw: f64, min_pos: f64) -> f64 {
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

#[derive(Debug, Clone, Default, PartialEq)]
pub struct AutoLayoutOutcome {
    pub widgets: Vec<CanvasLayoutItem>,
    pub acp_sessions: Vec<CanvasLayoutItem>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AutoLayoutCandidateKind {
    Widget,
    AcpSession,
}

#[derive(Debug, Clone)]
struct AutoLayoutCandidate {
    kind: AutoLayoutCandidateKind,
    id: String,
    w: u32,
    h: u32,
    box_h: u32,
    chrome: CardChromeMetrics,
}

fn collect_widget_candidates(
    widgets: &[WidgetPackage],
    existing_layouts: &[CanvasLayoutItem],
) -> Vec<AutoLayoutCandidate> {
    let mut candidates = Vec::new();
    for pkg in widgets {
        if pkg
            .manifest
            .artifact
            .as_ref()
            .is_some_and(|a| a.archived_at.is_some())
        {
            continue;
        }
        let skipped = existing_layouts
            .iter()
            .any(|l| l.widget_id == pkg.manifest.id && (l.pinned || !l.visible));
        if skipped {
            continue;
        }
        candidates.push(AutoLayoutCandidate {
            kind: AutoLayoutCandidateKind::Widget,
            id: pkg.manifest.id.clone(),
            w: pkg.manifest.default_size.w,
            h: pkg.manifest.default_size.h,
            box_h: pkg.manifest.default_size.h,
            chrome: compute_card_chrome(Some(pkg)),
        });
    }
    candidates
}

/// Deterministically compute non-overlapping, grid-snapped canvas positions for all unpinned widgets.
pub fn compute_auto_layout_for_layouts(
    widgets: &[WidgetPackage],
    existing_layouts: &[CanvasLayoutItem],
    strategy: AutoLayoutStrategy,
    columns: Option<usize>,
    gap: Option<f64>,
) -> Vec<CanvasLayoutItem> {
    let candidates = collect_widget_candidates(widgets, existing_layouts);
    layout_candidates(&candidates, strategy, columns, gap).widgets
}

/// Deterministically compute non-overlapping, grid-snapped canvas positions across
/// all visible, unpinned widgets and active unpinned ACP session cards on a canvas.
pub fn compute_auto_layout_for_canvas(
    widgets: &[WidgetPackage],
    existing_layouts: &[CanvasLayoutItem],
    acp_sessions: &[AcpSessionCardRecord],
    strategy: AutoLayoutStrategy,
    columns: Option<usize>,
    gap: Option<f64>,
) -> AutoLayoutOutcome {
    let mut candidates = collect_widget_candidates(widgets, existing_layouts);

    for session in acp_sessions {
        if session.session_id == ACP_DRAWER_SESSION_ID
            || !session.visible
            || session.archived
            || session.archived_at.is_some()
            || session.pinned
        {
            continue;
        }
        candidates.push(AutoLayoutCandidate {
            kind: AutoLayoutCandidateKind::AcpSession,
            id: session.session_id.clone(),
            w: session.w,
            h: session.h,
            box_h: session.h.max(140),
            chrome: compute_acp_card_chrome(),
        });
    }

    layout_candidates(&candidates, strategy, columns, gap)
}

/// Deterministically compute non-overlapping, grid-snapped canvas positions for all widgets.
pub fn compute_auto_layout(
    widgets: &[WidgetPackage],
    strategy: AutoLayoutStrategy,
    columns: Option<usize>,
    gap: Option<f64>,
) -> Vec<CanvasLayoutItem> {
    let candidates: Vec<AutoLayoutCandidate> = widgets
        .iter()
        .map(|pkg| AutoLayoutCandidate {
            kind: AutoLayoutCandidateKind::Widget,
            id: pkg.manifest.id.clone(),
            w: pkg.manifest.default_size.w,
            h: pkg.manifest.default_size.h,
            box_h: pkg.manifest.default_size.h,
            chrome: compute_card_chrome(Some(pkg)),
        })
        .collect();
    layout_candidates(&candidates, strategy, columns, gap).widgets
}

fn layout_candidates(
    candidates: &[AutoLayoutCandidate],
    strategy: AutoLayoutStrategy,
    columns: Option<usize>,
    gap: Option<f64>,
) -> AutoLayoutOutcome {
    if candidates.is_empty() {
        return AutoLayoutOutcome::default();
    }

    let gap = gap.unwrap_or(DEFAULT_GAP).max(8.0);
    let cols = columns.unwrap_or_else(|| {
        if candidates.len() <= 2 {
            candidates.len().max(1)
        } else {
            3
        }
    });
    let cols = cols.max(1);

    let placed = match strategy {
        AutoLayoutStrategy::Grid => layout_grid(candidates, cols, gap),
        AutoLayoutStrategy::Masonry => layout_masonry(candidates, cols, gap),
        AutoLayoutStrategy::Focus => layout_focus(candidates, gap),
    };

    let mut outcome = AutoLayoutOutcome::default();
    for (candidate, item) in candidates.iter().zip(placed) {
        match candidate.kind {
            AutoLayoutCandidateKind::Widget => outcome.widgets.push(item),
            AutoLayoutCandidateKind::AcpSession => outcome.acp_sessions.push(item),
        }
    }
    outcome
}

fn layout_grid(candidates: &[AutoLayoutCandidate], cols: usize, gap: f64) -> Vec<CanvasLayoutItem> {
    let mut out = Vec::with_capacity(candidates.len());
    let mut col_widths = vec![0.0_f64; cols];
    let rows = candidates.len().div_ceil(cols);
    let mut row_heights = vec![0.0_f64; rows];

    for (idx, cand) in candidates.iter().enumerate() {
        let c = idx % cols;
        let r = idx / cols;
        col_widths[c] = col_widths[c].max(f64::from(cand.w) + cand.chrome.border_px);
        row_heights[r] = row_heights[r].max(f64::from(cand.box_h) + cand.chrome.total_height());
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

    for (idx, cand) in candidates.iter().enumerate() {
        let c = idx % cols;
        let r = idx / cols;
        out.push(CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: cand.id.clone(),
            x: col_x[c],
            y: row_y[r],
            w: cand.w,
            h: cand.h,
            visible: true,
            z_index: (idx + 1) as i32,
            pinned: false,
        });
    }
    out
}

fn layout_masonry(
    candidates: &[AutoLayoutCandidate],
    cols: usize,
    gap: f64,
) -> Vec<CanvasLayoutItem> {
    let mut out = Vec::with_capacity(candidates.len());
    let max_w = candidates
        .iter()
        .map(|cand| f64::from(cand.w) + cand.chrome.border_px)
        .fold(320.0_f64 + CARD_FRAME_BORDER_PX, f64::max);
    let col_step = snap_after(max_w + gap, max_w);
    // Track (next_raw_y, min_non_overlapping_y) per column so grid snapping never overlaps.
    let mut col_state = vec![(DEFAULT_ORIGIN_Y, DEFAULT_ORIGIN_Y); cols];

    for (idx, cand) in candidates.iter().enumerate() {
        let (target_col, &(next_raw_y, min_y)) = col_state
            .iter()
            .enumerate()
            .min_by(|a, b| a.1 .0.total_cmp(&b.1 .0))
            .unwrap_or((0, &(DEFAULT_ORIGIN_Y, DEFAULT_ORIGIN_Y)));

        let x = snap(DEFAULT_ORIGIN_X + (target_col as f64) * col_step);
        let y = snap_after(next_raw_y, min_y);
        out.push(CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: cand.id.clone(),
            x,
            y,
            w: cand.w,
            h: cand.h,
            visible: true,
            z_index: (idx + 1) as i32,
            pinned: false,
        });
        let outer_bottom = y + f64::from(cand.box_h) + cand.chrome.total_height();
        col_state[target_col] = (outer_bottom + gap, outer_bottom);
    }
    out
}

fn layout_focus(candidates: &[AutoLayoutCandidate], gap: f64) -> Vec<CanvasLayoutItem> {
    let mut out = Vec::with_capacity(candidates.len());
    let primary = &candidates[0];
    let primary_w = primary.w.max(460);
    let primary_h = primary.h.max(280);

    out.push(CanvasLayoutItem {
        canvas_id: DEFAULT_CANVAS_ID.into(),
        widget_id: primary.id.clone(),
        x: DEFAULT_ORIGIN_X,
        y: DEFAULT_ORIGIN_Y,
        w: primary_w,
        h: primary_h,
        visible: true,
        z_index: 1,
        pinned: false,
    });

    let primary_right = DEFAULT_ORIGIN_X + f64::from(primary_w) + primary.chrome.border_px;
    let side_x = snap_after(primary_right + gap, primary_right);
    let mut cur_y = DEFAULT_ORIGIN_Y;
    let mut min_y = DEFAULT_ORIGIN_Y;
    for (idx, cand) in candidates.iter().enumerate().skip(1) {
        let y = snap_after(cur_y, min_y);
        out.push(CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: cand.id.clone(),
            x: side_x,
            y,
            w: cand.w,
            h: cand.h,
            visible: true,
            z_index: (idx + 1) as i32,
            pinned: false,
        });
        let outer_bottom = y + f64::from(cand.box_h) + cand.chrome.total_height();
        min_y = outer_bottom;
        cur_y = outer_bottom + gap;
    }
    out
}
