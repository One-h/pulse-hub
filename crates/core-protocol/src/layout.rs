use crate::acp::ACP_DRAWER_SESSION_ID;
use core_bus::{BusError, StateStore};
pub use widget_pkg::{
    compute_acp_card_chrome, compute_acp_card_rendered_box, compute_card_chrome,
    compute_rendered_box, compute_rendered_layout_entry, CanvasGeometry, CardChromeMetrics,
    RenderedBox, RenderedLayoutEntry, CARD_FRAME_BORDER_PX, CARD_HEADER_HEIGHT,
    DEFAULT_ACTION_BAR_HEIGHT,
};
use widget_pkg::{AcpSessionCardRecord, CanvasLayoutItem, WidgetPackage, DEFAULT_CANVAS_ID};

pub const ARTIFACT_SOURCE_BAR_CHROME_HEIGHT: f64 = 26.0;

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

fn snap_before(raw: f64, max_pos: f64) -> f64 {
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

/// Deterministically compute non-overlapping, grid-snapped canvas positions for all unpinned widgets.
pub fn compute_auto_layout_for_layouts(
    widgets: &[WidgetPackage],
    existing_layouts: &[CanvasLayoutItem],
    strategy: AutoLayoutStrategy,
    columns: Option<usize>,
    gap: Option<f64>,
) -> Vec<CanvasLayoutItem> {
    compute_auto_layout_for_canvas(widgets, existing_layouts, &[], strategy, columns, gap).widgets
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

fn overlaps_with_gap(
    x: f64,
    y: f64,
    cand_w: f64,
    cand_h: f64,
    occupied: &[RenderedBox],
    gap: f64,
) -> Option<RenderedBox> {
    occupied
        .iter()
        .find(|box_item| {
            x < box_item.x + box_item.width + gap
                && x + cand_w + gap > box_item.x
                && y < box_item.y + box_item.height + gap
                && y + cand_h + gap > box_item.y
        })
        .copied()
}

fn boxes_roughly_match(a: &RenderedBox, b: &RenderedBox) -> bool {
    (a.x - b.x).abs() < 0.5
        && (a.y - b.y).abs() < 0.5
        && (a.width - b.width).abs() < 0.5
        && (a.height - b.height).abs() < 0.5
}

fn is_sibling_box(candidate: &RenderedBox, sibling_boxes: &[RenderedBox]) -> bool {
    sibling_boxes
        .iter()
        .any(|sib| boxes_roughly_match(candidate, sib))
}

fn dedup_sorted_coords(coords: &mut Vec<f64>) {
    coords.sort_by(|a, b| a.total_cmp(b));
    coords.dedup_by(|a, b| (*a - *b).abs() < 0.5);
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
    dedup_sorted_coords(&mut cand_ys);

    let cols = [DEFAULT_ORIGIN_X, 460.0, 860.0];
    for y in cand_ys {
        for raw_x in cols {
            let x = snap(raw_x);
            if overlaps_with_gap(x, y, cand_w, cand_h, occupied, gap).is_none() {
                return (x, y);
            }
        }
    }

    let fallback_step = snap_after(cand_h + gap, cand_h + gap);
    (
        DEFAULT_ORIGIN_X,
        snap_after(
            DEFAULT_ORIGIN_Y + (occupied.len() as f64) * fallback_step,
            DEFAULT_ORIGIN_Y,
        ),
    )
}

/// Parent anchor geometry passed into [`find_non_overlapping_child_card_slot`].
#[derive(Debug, Clone, Copy)]
pub struct ChildSlotParentAnchor<'a> {
    pub rendered_box: RenderedBox,
    pub pinned: bool,
    pub sibling_boxes: &'a [RenderedBox],
}

/// Find a grid-snapped, non-overlapping placement `(x, y)` near a same-canvas parent card's
/// outer `RenderedBox`:
/// 1. Prefer the parent's right column (`parent.x + parent.width + gap`), cascading downward
///    aligned with existing siblings from the same parent.
/// 2. If the right slot is occupied by a non-sibling card, try directly below the parent.
/// 3. Otherwise search the nearest collision-free ring slots surrounding the parent.
pub fn find_non_overlapping_child_card_slot(
    occupied: &[RenderedBox],
    parent: ChildSlotParentAnchor<'_>,
    card_w: u32,
    card_h: u32,
    extra_chrome_height: f64,
    gap: Option<f64>,
) -> (f64, f64) {
    let ChildSlotParentAnchor {
        rendered_box: parent_box,
        pinned: parent_pinned,
        sibling_boxes,
    } = parent;
    let gap = gap.unwrap_or(DEFAULT_GAP).max(8.0);
    let cand_w = f64::from(card_w) + CARD_FRAME_BORDER_PX;
    let cand_h = f64::from(card_h)
        + CARD_HEADER_HEIGHT
        + extra_chrome_height.max(0.0)
        + CARD_FRAME_BORDER_PX;

    let min_safe_x = if !parent_pinned && parent_box.x < DEFAULT_ORIGIN_X {
        snap(parent_box.x)
    } else {
        DEFAULT_ORIGIN_X
    };
    let min_safe_y = if !parent_pinned && parent_box.y < DEFAULT_ORIGIN_Y {
        snap(parent_box.y)
    } else {
        DEFAULT_ORIGIN_Y
    };

    let parent_x = if parent_pinned {
        snap(parent_box.x).max(DEFAULT_ORIGIN_X)
    } else {
        snap(parent_box.x)
    };
    let parent_y = if parent_pinned || parent_box.y >= 0.0 {
        snap(parent_box.y).max(DEFAULT_ORIGIN_Y)
    } else {
        snap(parent_box.y)
    };

    let right_x = snap_after(
        parent_box.x + parent_box.width + gap,
        parent_box.x + parent_box.width + gap,
    );
    let below_y = snap_after(
        parent_box.y + parent_box.height + gap,
        parent_box.y + parent_box.height + gap,
    );

    // 1. Prefer right column of parent, stacking siblings cleanly downward
    const MAX_RIGHT_CHAIN: usize = 4;
    let mut right_y = parent_y;
    for _ in 0..MAX_RIGHT_CHAIN {
        match overlaps_with_gap(right_x, right_y, cand_w, cand_h, occupied, gap) {
            None => return (right_x, right_y),
            Some(blocker) if is_sibling_box(&blocker, sibling_boxes) => {
                right_y = snap_after(
                    blocker.y + blocker.height + gap,
                    blocker.y + blocker.height + gap,
                );
            }
            Some(_) => break,
        }
    }

    // 2. Fallback below parent when right column is occupied
    const MAX_BELOW_CHAIN: usize = 3;
    let mut down_y = below_y;
    for _ in 0..MAX_BELOW_CHAIN {
        match overlaps_with_gap(parent_x, down_y, cand_w, cand_h, occupied, gap) {
            None => return (parent_x, down_y),
            Some(blocker) if is_sibling_box(&blocker, sibling_boxes) => {
                down_y = snap_after(
                    blocker.y + blocker.height + gap,
                    blocker.y + blocker.height + gap,
                );
            }
            Some(_) => break,
        }
    }

    // 3. Surrounding ring search ordered by proximity to parent center
    let left_x = snap_before(parent_box.x - gap - cand_w, parent_box.x - gap - cand_w);
    let left_2_x = snap_before(left_x - gap - cand_w, left_x - gap - cand_w);
    let right_2_x = snap_after(right_x + cand_w + gap, right_x + cand_w + gap);
    let right_3_x = snap_after(right_2_x + cand_w + gap, right_2_x + cand_w + gap);

    let above_y = snap_before(parent_box.y - gap - cand_h, parent_box.y - gap - cand_h);
    let above_2_y = snap_before(above_y - gap - cand_h, above_y - gap - cand_h);
    let below_2_y = snap_after(below_y + cand_h + gap, below_y + cand_h + gap);
    let below_3_y = snap_after(below_2_y + cand_h + gap, below_2_y + cand_h + gap);

    let mut cand_xs = vec![left_2_x, left_x, parent_x, right_x, right_2_x, right_3_x];
    let mut cand_ys = vec![above_2_y, above_y, parent_y, below_y, below_2_y, below_3_y];
    for box_item in occupied {
        cand_xs.push(snap_after(
            box_item.x + box_item.width + gap,
            box_item.x + box_item.width + gap,
        ));
        cand_ys.push(snap_after(
            box_item.y + box_item.height + gap,
            box_item.y + box_item.height + gap,
        ));
    }
    dedup_sorted_coords(&mut cand_xs);
    dedup_sorted_coords(&mut cand_ys);

    let parent_cx = parent_box.x + parent_box.width / 2.0;
    let parent_cy = parent_box.y + parent_box.height / 2.0;

    let mut best: Option<(bool, f64, bool, bool, f64, f64)> = None;
    for &x in &cand_xs {
        for &y in &cand_ys {
            if overlaps_with_gap(x, y, cand_w, cand_h, occupied, gap).is_some() {
                continue;
            }
            let out_of_safe = x < min_safe_x || y < min_safe_y;
            let cx = x + cand_w / 2.0;
            let cy = y + cand_h / 2.0;
            let dist_sq = (cx - parent_cx).powi(2) + (cy - parent_cy).powi(2);
            let prefer_left_penalty = x < parent_box.x;
            let prefer_above_penalty = y < parent_box.y;
            let key = (
                out_of_safe,
                dist_sq,
                prefer_left_penalty,
                prefer_above_penalty,
                y,
                x,
            );
            let replace = match best {
                None => true,
                Some(cur) => {
                    if key.0 != cur.0 {
                        !key.0
                    } else if (key.1 - cur.1).abs() > 0.5 {
                        key.1 < cur.1
                    } else {
                        (key.2, key.3, key.4, key.5) < (cur.2, cur.3, cur.4, cur.5)
                    }
                }
            };
            if replace {
                best = Some(key);
            }
        }
    }

    if let Some((_, _, _, _, y, x)) = best {
        return (x, y);
    }

    find_non_overlapping_card_slot(occupied, card_w, card_h, extra_chrome_height, Some(gap))
}

/// Compute a clean, non-overlapping canvas placement when restoring an archived deliverable
/// artifact back to its original canvas (or fallback/default canvas if the original was deleted).
pub fn compute_restore_artifact_layout(
    store: &StateStore,
    pkg: &WidgetPackage,
    fallback_canvas_id: Option<&str>,
) -> Result<CanvasLayoutItem, BusError> {
    let widget_id = &pkg.manifest.id;
    let prev_layouts = store.list_layouts_for_widget(widget_id)?;

    let mut target_canvas_id: Option<String> = None;
    if let Some(orig) = pkg
        .manifest
        .artifact
        .as_ref()
        .and_then(|a| a.archived_from_canvas_id.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if store.get_canvas(orig)?.is_some() {
            target_canvas_id = Some(orig.to_string());
        }
    }
    if target_canvas_id.is_none() {
        for layout in &prev_layouts {
            if store.get_canvas(&layout.canvas_id)?.is_some() {
                target_canvas_id = Some(layout.canvas_id.clone());
                break;
            }
        }
    }
    if target_canvas_id.is_none() {
        if let Some(fb) = fallback_canvas_id.map(str::trim).filter(|s| !s.is_empty()) {
            if store.get_canvas(fb)?.is_some() {
                target_canvas_id = Some(fb.to_string());
            }
        }
    }
    let canvas_id = target_canvas_id.unwrap_or_else(|| DEFAULT_CANVAS_ID.to_string());

    let prev_on_target = prev_layouts.iter().find(|l| l.canvas_id == canvas_id);
    let w = prev_on_target
        .map(|l| l.w)
        .filter(|v| *v > 0)
        .unwrap_or(pkg.manifest.default_size.w);
    let h = prev_on_target
        .map(|l| l.h)
        .filter(|v| *v > 0)
        .unwrap_or(pkg.manifest.default_size.h);

    let mut occupied: Vec<RenderedBox> = Vec::new();
    let mut max_z: i32 = 0;

    for layout in store.list_layouts_for_canvas(&canvas_id)? {
        if !layout.visible || layout.widget_id == *widget_id {
            continue;
        }
        let existing_pkg = store.get_widget(&layout.widget_id)?;
        let mut rbox = compute_rendered_box(&layout, existing_pkg.as_ref());
        if existing_pkg
            .as_ref()
            .and_then(|p| p.manifest.artifact.as_ref())
            .is_some()
        {
            rbox.height += ARTIFACT_SOURCE_BAR_CHROME_HEIGHT;
        }
        occupied.push(rbox);
        max_z = max_z.max(layout.z_index);
    }

    for card in store.list_acp_sessions_with_timeline_limit(Some(&canvas_id), 0)? {
        if !card.visible
            || card.archived
            || card.archived_at.is_some()
            || card.session_id == ACP_DRAWER_SESSION_ID
        {
            continue;
        }
        occupied.push(compute_acp_card_rendered_box(&card));
        max_z = max_z.max(card.z_index);
    }

    let extra_chrome = if pkg.manifest.artifact.is_some() {
        ARTIFACT_SOURCE_BAR_CHROME_HEIGHT
    } else {
        0.0
    };
    let (x, y) = find_non_overlapping_card_slot(&occupied, w, h, extra_chrome, None);

    Ok(CanvasLayoutItem {
        canvas_id,
        widget_id: widget_id.clone(),
        x,
        y,
        w,
        h,
        visible: true,
        z_index: max_z + 1,
        pinned: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use widget_pkg::{
        AcpPermissionMode, AcpSessionStatus, RendererKind, WidgetManifest, WidgetPermissions,
        WidgetSize, DEFAULT_ACP_CARD_HEIGHT, DEFAULT_ACP_CARD_WIDTH,
    };

    fn sample_widget(id: &str, w: u32, h: u32) -> WidgetPackage {
        WidgetPackage {
            manifest: WidgetManifest {
                schema_version: "1.0".into(),
                id: id.into(),
                name: id.into(),
                version: "0.1.0".into(),
                author: "test".into(),
                renderer: RendererKind::Schema,
                default_size: WidgetSize { w, h },
                topics: vec![],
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
            },
            logic_js: None,
            view_js: "export function render() { return false; }".into(),
            view_html: None,
        }
    }

    fn sample_acp(
        session_id: &str,
        x: f64,
        y: f64,
        pinned: bool,
        visible: bool,
        archived: bool,
    ) -> AcpSessionCardRecord {
        AcpSessionCardRecord {
            session_id: session_id.into(),
            canvas_id: DEFAULT_CANVAS_ID.into(),
            title: session_id.into(),
            engine: "codex".into(),
            command: None,
            args: vec![],
            cwd: "/tmp".into(),
            remote_session_id: None,
            model: None,
            system_prompt: None,
            parent_session_id: None,
            archived,
            x,
            y,
            w: DEFAULT_ACP_CARD_WIDTH,
            h: DEFAULT_ACP_CARD_HEIGHT,
            visible,
            z_index: 1,
            pinned,
            status: AcpSessionStatus::Idle,
            last_error: None,
            model_id: None,
            available_models: vec![],
            model_switch_supported: true,
            thought_level: None,
            available_thought_levels: vec![],
            thought_level_switch_supported: false,
            permission_mode: AcpPermissionMode::default(),
            auto_deliver_artifacts: false,
            observer_paused: false,
            prompt_capabilities: None,
            timeline: vec![],
            total_timeline_count: None,
            has_more_history: None,
            oldest_timeline_seq: None,
            archived_at: if archived { Some(100) } else { None },
            created_at: 100,
            updated_at: 100,
        }
    }

    #[test]
    fn unifies_widgets_and_acp_cards_across_all_strategies_and_skips_pinned_hidden_archived() {
        let widgets = vec![
            sample_widget("w.one", 320, 180),
            sample_widget("w.pinned", 320, 180),
            sample_widget("w.hidden", 320, 180),
        ];
        let existing_layouts = vec![
            CanvasLayoutItem {
                canvas_id: DEFAULT_CANVAS_ID.into(),
                widget_id: "w.pinned".into(),
                x: 12.0,
                y: 24.0,
                w: 320,
                h: 180,
                visible: true,
                z_index: 9,
                pinned: true,
            },
            CanvasLayoutItem {
                canvas_id: DEFAULT_CANVAS_ID.into(),
                widget_id: "w.hidden".into(),
                x: 200.0,
                y: 200.0,
                w: 320,
                h: 180,
                visible: false,
                z_index: 1,
                pinned: false,
            },
        ];
        let acp_sessions = vec![
            sample_acp(ACP_DRAWER_SESSION_ID, -500.0, -500.0, false, true, false),
            sample_acp("acp-active-1", -420.0, -1020.0, false, true, false),
            sample_acp("acp-active-2", 1800.0, 900.0, false, true, false),
            sample_acp("acp-pinned", 40.0, 50.0, true, true, false),
            sample_acp("acp-hidden", 300.0, 300.0, false, false, false),
            sample_acp("acp-archived", 400.0, 400.0, false, true, true),
        ];

        let widget_map: std::collections::HashMap<&str, &WidgetPackage> = widgets
            .iter()
            .map(|pkg| (pkg.manifest.id.as_str(), pkg))
            .collect();

        for strategy in [
            AutoLayoutStrategy::Grid,
            AutoLayoutStrategy::Masonry,
            AutoLayoutStrategy::Focus,
        ] {
            let outcome = compute_auto_layout_for_canvas(
                &widgets,
                &existing_layouts,
                &acp_sessions,
                strategy,
                Some(2),
                None,
            );

            assert_eq!(outcome.widgets.len(), 1);
            assert_eq!(outcome.widgets[0].widget_id, "w.one");

            assert_eq!(outcome.acp_sessions.len(), 2);
            let acp_ids: Vec<&str> = outcome
                .acp_sessions
                .iter()
                .map(|s| s.widget_id.as_str())
                .collect();
            assert_eq!(acp_ids, vec!["acp-active-1", "acp-active-2"]);

            let mut boxes: Vec<RenderedBox> = outcome
                .widgets
                .iter()
                .map(|item| {
                    compute_rendered_box(item, widget_map.get(item.widget_id.as_str()).copied())
                })
                .collect();
            let acp_chrome = compute_acp_card_chrome();
            for item in &outcome.acp_sessions {
                assert!(item.x >= DEFAULT_ORIGIN_X && item.y >= DEFAULT_ORIGIN_Y);
                boxes.push(RenderedBox {
                    x: item.x,
                    y: item.y,
                    width: f64::from(item.w) + acp_chrome.border_px,
                    height: f64::from(item.h.max(140)) + acp_chrome.total_height(),
                });
            }

            for i in 0..boxes.len() {
                for j in (i + 1)..boxes.len() {
                    let a = &boxes[i];
                    let b = &boxes[j];
                    let ox = a.x < b.x + b.width && b.x < a.x + a.width;
                    let oy = a.y < b.y + b.height && b.y < a.y + a.height;
                    assert!(
                        !(ox && oy),
                        "overlap detected in {strategy:?}: {a:?} vs {b:?}"
                    );
                }
            }
        }
    }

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

    #[test]
    fn places_child_cards_adjacent_to_parent_and_avoids_rendered_box_collisions() {
        let parent_box = RenderedBox {
            x: 60.0,
            y: 80.0,
            width: f64::from(DEFAULT_ACP_CARD_WIDTH) + CARD_FRAME_BORDER_PX,
            height: f64::from(DEFAULT_ACP_CARD_HEIGHT) + CARD_HEADER_HEIGHT + CARD_FRAME_BORDER_PX,
        };
        assert_eq!(parent_box.width, 362.0);
        assert_eq!(parent_box.height, 472.0);

        // 1. First child aligns to parent right column (60 + 362 + 24 -> snapped 460, y = 80)
        let mut occupied = vec![parent_box];
        let mut siblings = Vec::new();
        let (c1x, c1y) = find_non_overlapping_child_card_slot(
            &occupied,
            ChildSlotParentAnchor {
                rendered_box: parent_box,
                pinned: false,
                sibling_boxes: &siblings,
            },
            DEFAULT_ACP_CARD_WIDTH,
            DEFAULT_ACP_CARD_HEIGHT,
            0.0,
            None,
        );
        assert_eq!((c1x, c1y), (460.0, 80.0));
        let c1_box = RenderedBox {
            x: c1x,
            y: c1y,
            width: 362.0,
            height: 472.0,
        };
        occupied.push(c1_box);
        siblings.push(c1_box);

        // 2. Second & third siblings cascade neatly downward along the right column
        let (c2x, c2y) = find_non_overlapping_child_card_slot(
            &occupied,
            ChildSlotParentAnchor {
                rendered_box: parent_box,
                pinned: false,
                sibling_boxes: &siblings,
            },
            DEFAULT_ACP_CARD_WIDTH,
            DEFAULT_ACP_CARD_HEIGHT,
            0.0,
            None,
        );
        assert_eq!((c2x, c2y), (460.0, 580.0));
        let c2_box = RenderedBox {
            x: c2x,
            y: c2y,
            width: 362.0,
            height: 472.0,
        };
        occupied.push(c2_box);
        siblings.push(c2_box);

        let (c3x, c3y) = find_non_overlapping_child_card_slot(
            &occupied,
            ChildSlotParentAnchor {
                rendered_box: parent_box,
                pinned: false,
                sibling_boxes: &siblings,
            },
            DEFAULT_ACP_CARD_WIDTH,
            DEFAULT_ACP_CARD_HEIGHT,
            0.0,
            None,
        );
        assert_eq!((c3x, c3y), (460.0, 1080.0));

        // 3. When right slot is occupied by an unrelated card (e.g. tall widget with action bar),
        //    child falls back cleanly directly below the parent.
        let right_blocker = RenderedBox {
            x: 460.0,
            y: 80.0,
            width: 322.0,
            height: 252.0,
        };
        let (below_x, below_y) = find_non_overlapping_child_card_slot(
            &[parent_box, right_blocker],
            ChildSlotParentAnchor {
                rendered_box: parent_box,
                pinned: false,
                sibling_boxes: &[],
            },
            DEFAULT_ACP_CARD_WIDTH,
            DEFAULT_ACP_CARD_HEIGHT,
            0.0,
            None,
        );
        assert_eq!((below_x, below_y), (60.0, 580.0));

        // 4. When both right and below are blocked around a mid-canvas parent, picks nearest surrounding ring slot (left/diagonal)
        let mid_parent = RenderedBox {
            x: 460.0,
            y: 80.0,
            width: 362.0,
            height: 472.0,
        };
        let mid_occupied = vec![
            mid_parent,
            RenderedBox {
                x: 860.0,
                y: 80.0,
                width: 362.0,
                height: 472.0,
            },
            RenderedBox {
                x: 460.0,
                y: 580.0,
                width: 362.0,
                height: 472.0,
            },
        ];
        let (ring_x, ring_y) = find_non_overlapping_child_card_slot(
            &mid_occupied,
            ChildSlotParentAnchor {
                rendered_box: mid_parent,
                pinned: false,
                sibling_boxes: &[],
            },
            DEFAULT_ACP_CARD_WIDTH,
            DEFAULT_ACP_CARD_HEIGHT,
            0.0,
            None,
        );
        // Left of mid_parent at (60, 80) is free and closest within safe bounds!
        assert_eq!((ring_x, ring_y), (60.0, 80.0));
        assert!(
            overlaps_with_gap(ring_x, ring_y, 362.0, 472.0, &mid_occupied, DEFAULT_GAP).is_none()
        );

        // 5. Dragged parent at custom coordinates keeps child adjacent to parent rather than snapping to (60, 80)
        let dragged_parent = RenderedBox {
            x: 1120.0,
            y: 520.0,
            width: 362.0,
            height: 472.0,
        };
        let (adj_x, adj_y) = find_non_overlapping_child_card_slot(
            &[parent_box, dragged_parent],
            ChildSlotParentAnchor {
                rendered_box: dragged_parent,
                pinned: false,
                sibling_boxes: &[],
            },
            DEFAULT_ACP_CARD_WIDTH,
            DEFAULT_ACP_CARD_HEIGHT,
            0.0,
            None,
        );
        assert_eq!((adj_x, adj_y), (1520.0, 520.0));
    }
}
