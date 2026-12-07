use crate::acp::ACP_DRAWER_SESSION_ID;
pub use widget_pkg::{
    compute_acp_card_chrome, compute_acp_card_rendered_box, compute_card_chrome,
    compute_rendered_box, compute_rendered_layout_entry, CanvasGeometry, CardChromeMetrics,
    RenderedBox, RenderedLayoutEntry, CARD_FRAME_BORDER_PX, CARD_HEADER_HEIGHT,
    DEFAULT_ACTION_BAR_HEIGHT,
};
use widget_pkg::{AcpSessionCardRecord, CanvasLayoutItem, WidgetPackage, DEFAULT_CANVAS_ID};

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
                permissions: WidgetPermissions::default(),
                config_schema: json!({}),
                actions: vec![],
                notification_presets: vec![],
                i18n: None,
                allow_ai_read: true,
                default_pinned: false,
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
            permission_mode: AcpPermissionMode::default(),
            timeline: vec![],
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
}
