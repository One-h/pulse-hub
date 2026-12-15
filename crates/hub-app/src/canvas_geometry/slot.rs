use super::chrome::compute_acp_card_rendered_box;
use super::{
    snap, snap_after, snap_before, ACP_DRAWER_SESSION_ID, ARTIFACT_SOURCE_BAR_CHROME_HEIGHT,
    DEFAULT_GAP, DEFAULT_ORIGIN_X, DEFAULT_ORIGIN_Y,
};
use crate::error::AppError;
use hub_contracts::canvas::{
    CanvasLayoutItem, RenderedBox, CARD_FRAME_BORDER_PX, CARD_HEADER_HEIGHT, DEFAULT_CANVAS_ID,
};
pub use hub_contracts::ipc::{
    CardParentAnchor, CardPlacementKind, PlaceCardArgs, PlaceCardResult, PlaceCardViewportSize,
};
use hub_store::StateStore;
use widget_pkg::{compute_rendered_box, WidgetPackage};

pub const PINNED_SAFE_TOP: f64 = 72.0;
pub const PINNED_SAFE_BOTTOM: f64 = 72.0;
pub const PINNED_SAFE_LEFT: f64 = 16.0;
pub const PINNED_SAFE_RIGHT: f64 = 16.0;
const PINNED_MIN_WIDGET_WIDTH: f64 = 220.0;
const PINNED_MIN_WIDGET_HEIGHT: f64 = 140.0;
const PINNED_SLOT_GAP: f64 = 16.0;
const PINNED_DEFAULT_VIEWPORT_WIDTH: f64 = 1280.0;
const PINNED_DEFAULT_VIEWPORT_HEIGHT: f64 = 800.0;

fn round_pinned_coord(value: f64) -> f64 {
    let rounded = (value * 100.0).round() / 100.0;
    if rounded == 0.0 {
        0.0
    } else {
        rounded
    }
}

fn clamp_pinned_position(
    x: f64,
    y: f64,
    outer_w: f64,
    outer_h: f64,
    vp_w: f64,
    vp_h: f64,
) -> (f64, f64) {
    let vp_w = if vp_w.is_finite() && vp_w > 0.0 {
        vp_w
    } else {
        PINNED_DEFAULT_VIEWPORT_WIDTH
    };
    let vp_h = if vp_h.is_finite() && vp_h > 0.0 {
        vp_h
    } else {
        PINNED_DEFAULT_VIEWPORT_HEIGHT
    };
    let card_w = if outer_w.is_finite() && outer_w > 0.0 {
        outer_w
    } else {
        PINNED_MIN_WIDGET_WIDTH
    };
    let card_h = if outer_h.is_finite() && outer_h > 0.0 {
        outer_h
    } else {
        PINNED_MIN_WIDGET_HEIGHT
    };

    let min_x = PINNED_SAFE_LEFT;
    let max_x = min_x.max(vp_w - PINNED_SAFE_RIGHT - card_w);
    let min_y = PINNED_SAFE_TOP;
    let max_y = min_y.max(vp_h - PINNED_SAFE_BOTTOM - card_h);

    let safe_x = if x.is_finite() { x } else { min_x };
    let safe_y = if y.is_finite() { y } else { min_y };

    (max_x.min(min_x.max(safe_x)), max_y.min(min_y.max(safe_y)))
}

/// Compute a safe, non-overlapping viewport slot `(x, y)` for a pinned card using
/// existing pinned outer `RenderedBox`es and viewport pixel dimensions.
pub fn compute_next_pinned_viewport_slot(
    existing_pinned_boxes: &[RenderedBox],
    cand_w: f64,
    cand_h: f64,
    viewport_size: Option<PlaceCardViewportSize>,
) -> (f64, f64) {
    let vp_w = viewport_size
        .map(|v| v.width)
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(PINNED_DEFAULT_VIEWPORT_WIDTH);
    let vp_h = viewport_size
        .map(|v| v.height)
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(PINNED_DEFAULT_VIEWPORT_HEIGHT);

    let right_x = PINNED_SAFE_LEFT.max(vp_w - PINNED_SAFE_RIGHT - cand_w);
    let center_x = PINNED_SAFE_LEFT.max(((vp_w - cand_w) / 2.0).round());
    let mut candidate_xs = vec![right_x];
    if !candidate_xs.contains(&PINNED_SAFE_LEFT) {
        candidate_xs.push(PINNED_SAFE_LEFT);
    }
    if !candidate_xs.contains(&center_x) {
        candidate_xs.push(center_x);
    }

    for row in 0..8 {
        let raw_y = PINNED_SAFE_TOP + f64::from(row) * 120.0;
        for &raw_x in &candidate_xs {
            let (cx, cy) = clamp_pinned_position(raw_x, raw_y, cand_w, cand_h, vp_w, vp_h);
            let overlaps = existing_pinned_boxes.iter().any(|existing| {
                !(cx + cand_w + PINNED_SLOT_GAP <= existing.x
                    || existing.x + existing.width + PINNED_SLOT_GAP <= cx
                    || cy + cand_h + PINNED_SLOT_GAP <= existing.y
                    || existing.y + existing.height + PINNED_SLOT_GAP <= cy)
            });
            if !overlaps {
                return (round_pinned_coord(cx), round_pinned_coord(cy));
            }
        }
    }

    let step = ((existing_pinned_boxes.len() % 4) as f64) * 24.0;
    let (fx, fy) = clamp_pinned_position(
        right_x - step,
        PINNED_SAFE_TOP + step,
        cand_w,
        cand_h,
        vp_w,
        vp_h,
    );
    (round_pinned_coord(fx), round_pinned_coord(fy))
}

pub(crate) fn overlaps_with_gap(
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

/// Unified placement request consumed by [`crate::CanvasService::place_card`].
#[derive(Debug, Clone, PartialEq)]
pub struct CardPlacementRequest {
    pub kind: CardPlacementKind,
    pub size: (u32, u32),
    pub parent_anchor: Option<CardParentAnchor>,
    pub pinned: bool,
    pub extra_chrome_height: Option<f64>,
    pub exclude_widget_id: Option<String>,
    pub viewport_size: Option<PlaceCardViewportSize>,
    pub viewport_world_rect: Option<RenderedBox>,
}

impl Default for CardPlacementRequest {
    fn default() -> Self {
        Self {
            kind: CardPlacementKind::Widget,
            size: (320, 180),
            parent_anchor: None,
            pinned: false,
            extra_chrome_height: None,
            exclude_widget_id: None,
            viewport_size: None,
            viewport_world_rect: None,
        }
    }
}

impl From<PlaceCardArgs> for CardPlacementRequest {
    fn from(args: PlaceCardArgs) -> Self {
        Self {
            kind: args.kind,
            size: (args.size.w, args.size.h),
            parent_anchor: args.parent_anchor,
            pinned: args.pinned,
            extra_chrome_height: args.extra_chrome_height,
            exclude_widget_id: args.exclude_widget_id,
            viewport_size: args.viewport_size,
            viewport_world_rect: args.viewport_world_rect,
        }
    }
}

/// Non-overlapping placement outcome returned by [`crate::CanvasService::place_card`].
pub type CardPlacementResult = PlaceCardResult;

/// Single authoritative card-placement routine backing [`crate::CanvasService::place_card`] and
/// [`compute_restore_artifact_layout`].
pub(crate) fn place_card_in_store(
    store: &StateStore,
    canvas_id: &str,
    request: CardPlacementRequest,
) -> Result<CardPlacementResult, AppError> {
    let (w, h) = request.size;
    if w == 0 || h == 0 {
        return Err(AppError::InvalidInput(
            "card placement width and height must be > 0".into(),
        ));
    }

    let cid = canvas_id.trim();
    let cid = if cid.is_empty() {
        DEFAULT_CANVAS_ID
    } else {
        cid
    };

    let effective_h = match request.kind {
        CardPlacementKind::AcpSession => h.max(140),
        CardPlacementKind::Widget | CardPlacementKind::Artifact => h,
    };
    let extra_chrome = request
        .extra_chrome_height
        .unwrap_or(match request.kind {
            CardPlacementKind::Artifact => ARTIFACT_SOURCE_BAR_CHROME_HEIGHT,
            CardPlacementKind::Widget | CardPlacementKind::AcpSession => 0.0,
        })
        .max(0.0);

    let mut occupied: Vec<RenderedBox> = Vec::new();
    let mut pinned_boxes: Vec<RenderedBox> = Vec::new();
    let mut sibling_boxes: Vec<RenderedBox> = Vec::new();
    let mut resolved_parent: Option<(RenderedBox, bool)> = None;
    let mut max_z: i32 = 0;

    for layout in store.list_layouts_for_canvas(cid)? {
        if !layout.visible
            || request.exclude_widget_id.as_deref() == Some(layout.widget_id.as_str())
        {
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
        match request.parent_anchor.as_ref() {
            Some(CardParentAnchor::Widget { widget_id }) if layout.widget_id == *widget_id => {
                resolved_parent = Some((rbox, layout.pinned));
            }
            Some(CardParentAnchor::Session { session_id })
                if !layout.pinned
                    && existing_pkg
                        .as_ref()
                        .and_then(|p| p.manifest.artifact.as_ref())
                        .and_then(|a| a.source_session_id.as_deref())
                        == Some(session_id.as_str()) =>
            {
                sibling_boxes.push(rbox);
            }
            _ => {}
        }
        if layout.pinned {
            pinned_boxes.push(rbox);
        } else {
            occupied.push(rbox);
        }
        max_z = max_z.max(layout.z_index);
    }

    for card in store.list_acp_sessions_with_timeline_limit(Some(cid), 0)? {
        if !card.visible
            || card.archived
            || card.archived_at.is_some()
            || card.session_id == ACP_DRAWER_SESSION_ID
        {
            continue;
        }
        let card_box = compute_acp_card_rendered_box(&card);
        if let Some(CardParentAnchor::Session { session_id }) = request.parent_anchor.as_ref() {
            if card.session_id == *session_id {
                resolved_parent = Some((card_box, card.pinned));
            } else if !card.pinned && card.parent_session_id.as_deref() == Some(session_id.as_str())
            {
                sibling_boxes.push(card_box);
            }
        }
        if card.pinned {
            pinned_boxes.push(card_box);
        } else {
            occupied.push(card_box);
        }
        max_z = max_z.max(card.z_index);
    }

    let cand_w = f64::from(w) + CARD_FRAME_BORDER_PX;
    let cand_h = f64::from(effective_h) + CARD_HEADER_HEIGHT + extra_chrome + CARD_FRAME_BORDER_PX;

    let (x, y) = if request.pinned {
        compute_next_pinned_viewport_slot(&pinned_boxes, cand_w, cand_h, request.viewport_size)
    } else if let Some((parent_box, parent_pinned)) = resolved_parent {
        find_non_overlapping_child_card_slot(
            &occupied,
            ChildSlotParentAnchor {
                rendered_box: parent_box,
                pinned: parent_pinned,
                sibling_boxes: &sibling_boxes,
            },
            w,
            effective_h,
            extra_chrome,
            None,
        )
    } else {
        find_non_overlapping_card_slot(&occupied, w, effective_h, extra_chrome, None)
    };

    let rendered_box = RenderedBox {
        x,
        y,
        width: cand_w,
        height: cand_h,
    };

    Ok(CardPlacementResult {
        canvas_id: cid.to_string(),
        x,
        y,
        w,
        h,
        z_index: max_z + 1,
        pinned: request.pinned,
        rendered_box,
    })
}

/// Compute a clean, non-overlapping canvas placement when restoring an archived deliverable
/// artifact back to its original canvas (or fallback/default canvas if the original was deleted).
pub fn compute_restore_artifact_layout(
    store: &StateStore,
    pkg: &WidgetPackage,
    fallback_canvas_id: Option<&str>,
) -> Result<CanvasLayoutItem, AppError> {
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

    let (kind, extra_chrome_height) = if pkg.manifest.artifact.is_some() {
        (
            CardPlacementKind::Artifact,
            Some(ARTIFACT_SOURCE_BAR_CHROME_HEIGHT),
        )
    } else {
        (CardPlacementKind::Widget, Some(0.0))
    };

    let placed = place_card_in_store(
        store,
        &canvas_id,
        CardPlacementRequest {
            kind,
            size: (w, h),
            parent_anchor: None,
            pinned: false,
            extra_chrome_height,
            exclude_widget_id: Some(widget_id.clone()),
            ..Default::default()
        },
    )?;

    Ok(CanvasLayoutItem {
        canvas_id: placed.canvas_id,
        widget_id: widget_id.clone(),
        x: placed.x,
        y: placed.y,
        w: placed.w,
        h: placed.h,
        visible: true,
        z_index: placed.z_index,
        pinned: false,
    })
}
