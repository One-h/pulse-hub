use super::chrome::{
    compute_acp_card_chrome, compute_acp_card_rendered_box, compute_artifact_card_rendered_box,
};
use super::slot::overlaps_with_gap;
use super::{
    snap, snap_after, ACP_DRAWER_SESSION_ID, ARTIFACT_SOURCE_BAR_CHROME_HEIGHT, DEFAULT_GAP,
    DEFAULT_ORIGIN_X, DEFAULT_ORIGIN_Y, GRID_SNAP,
};
use hub_contracts::acp::{is_acp_observer_session_id, AcpSessionCardRecord, AcpSessionStatus};
use hub_contracts::canvas::{
    CanvasLayoutItem, CanvasZoneColor, CardChromeMetrics, RenderedBox, CANVAS_ZONE_HEADER_HEIGHT,
    CANVAS_ZONE_MIN_HEIGHT, CANVAS_ZONE_MIN_WIDTH, CANVAS_ZONE_PADDING_BOTTOM,
    CANVAS_ZONE_PADDING_TOP, CANVAS_ZONE_PADDING_X, DEFAULT_CANVAS_ID, TASK_ZONE_ID_PREFIX,
};
use std::collections::{HashMap, HashSet};
use widget_pkg::{compute_card_chrome, compute_rendered_box, WidgetPackage};

/// Planned auto-managed task zone (`zone-task-<sessionId>`) derived from a clustered task band.
#[derive(Debug, Clone, PartialEq)]
pub struct TaskClusterZonePlan {
    pub id: String,
    pub session_id: String,
    pub title: String,
    pub color: CanvasZoneColor,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Output of [`compute_cluster_layout_for_canvas`], including deterministic task zone geometry.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ClusterLayoutOutcome {
    pub widgets: Vec<CanvasLayoutItem>,
    pub acp_sessions: Vec<CanvasLayoutItem>,
    pub task_zones: Vec<TaskClusterZonePlan>,
}

/// Deterministic zone ID for an auto-managed ACP task cluster zone.
pub fn task_zone_id_for_session(session_id: &str) -> String {
    format!("{TASK_ZONE_ID_PREFIX}{}", session_id.trim())
}

/// Map ACP session status to its task cluster zone color token.
pub fn map_session_status_to_zone_color(status: AcpSessionStatus) -> CanvasZoneColor {
    match status {
        AcpSessionStatus::Running => CanvasZoneColor::Blue,
        AcpSessionStatus::Waiting | AcpSessionStatus::Error => CanvasZoneColor::Orange,
        AcpSessionStatus::Done => CanvasZoneColor::Green,
        AcpSessionStatus::Idle => CanvasZoneColor::Gray,
    }
}

/// Returns whether a widget package represents a sidecar companion observer artifact (`observer-*`).
pub fn is_observer_artifact(pkg: &WidgetPackage) -> bool {
    if let Some(artifact) = pkg.manifest.artifact.as_ref() {
        let aid = artifact.artifact_id.trim();
        if aid.starts_with("observer-") {
            return true;
        }
    }
    pkg.manifest
        .id
        .trim()
        .starts_with("com.pulsehub.artifact.observer-")
}

fn floor_to_grid(v: f64) -> f64 {
    let floored = (v / GRID_SNAP).floor() * GRID_SNAP;
    if floored == 0.0 {
        0.0
    } else {
        floored
    }
}

fn ceil_to_grid(v: f64) -> f64 {
    let ceiled = (v / GRID_SNAP).ceil() * GRID_SNAP;
    if ceiled == 0.0 {
        0.0
    } else {
        ceiled
    }
}

/// Compute grid-snapped zone bounds enclosing the provided outer card boxes,
/// matching `computeZoneBoundsFromBoxes` in the frontend canvas zone engine.
pub fn compute_zone_bounds_from_boxes(boxes: &[RenderedBox]) -> Option<(f64, f64, f64, f64)> {
    let first = boxes.first()?;
    let mut min_x = first.x;
    let mut min_y = first.y;
    let mut max_right = first.x + first.width;
    let mut max_bottom = first.y + first.height;

    for b in boxes.iter().skip(1) {
        min_x = min_x.min(b.x);
        min_y = min_y.min(b.y);
        max_right = max_right.max(b.x + b.width);
        max_bottom = max_bottom.max(b.y + b.height);
    }

    let x = floor_to_grid(min_x - CANVAS_ZONE_PADDING_X);
    let y = floor_to_grid(min_y - CANVAS_ZONE_HEADER_HEIGHT - CANVAS_ZONE_PADDING_TOP);
    let right = ceil_to_grid(max_right + CANVAS_ZONE_PADDING_X);
    let bottom = ceil_to_grid(max_bottom + CANVAS_ZONE_PADDING_BOTTOM);

    Some((
        x,
        y,
        (right - x).max(CANVAS_ZONE_MIN_WIDTH),
        (bottom - y).max(CANVAS_ZONE_MIN_HEIGHT),
    ))
}

#[derive(Debug, Clone)]
struct WidgetClusterCandidate<'a> {
    pkg: &'a WidgetPackage,
    id: String,
    w: u32,
    h: u32,
    chrome: CardChromeMetrics,
    is_artifact: bool,
    is_observer: bool,
    source_session_id: Option<String>,
    version: u32,
    updated_at: i64,
}

impl<'a> WidgetClusterCandidate<'a> {
    fn outer_width(&self) -> f64 {
        f64::from(self.w) + self.chrome.border_px
    }

    fn outer_height(&self) -> f64 {
        let extra = if self.is_artifact {
            ARTIFACT_SOURCE_BAR_CHROME_HEIGHT
        } else {
            0.0
        };
        f64::from(self.h) + self.chrome.total_height() + extra
    }
}

#[derive(Debug, Clone)]
struct SessionCluster<'a> {
    session: &'a AcpSessionCardRecord,
    artifacts: Vec<WidgetClusterCandidate<'a>>,
    priority_tier: u8,
    latest_activity: i64,
}

fn session_priority_tier(status: AcpSessionStatus) -> u8 {
    match status {
        AcpSessionStatus::Running | AcpSessionStatus::Waiting => 0,
        AcpSessionStatus::Error => 1,
        AcpSessionStatus::Done | AcpSessionStatus::Idle => 2,
    }
}

fn build_widget_candidate<'a>(
    pkg: &'a WidgetPackage,
    layout_by_id: &HashMap<&str, &CanvasLayoutItem>,
) -> Option<WidgetClusterCandidate<'a>> {
    if pkg
        .manifest
        .artifact
        .as_ref()
        .is_some_and(|a| a.archived_at.is_some())
    {
        return None;
    }
    let existing = layout_by_id.get(pkg.manifest.id.as_str()).copied();
    if existing.is_some_and(|l| l.pinned || !l.visible) {
        return None;
    }

    let (w, h) = existing
        .filter(|l| l.w > 0 && l.h > 0)
        .map(|l| (l.w, l.h))
        .unwrap_or((pkg.manifest.default_size.w, pkg.manifest.default_size.h));
    let artifact = pkg.manifest.artifact.as_ref();
    let source_session_id = artifact
        .and_then(|a| a.source_session_id.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    Some(WidgetClusterCandidate {
        pkg,
        id: pkg.manifest.id.clone(),
        w,
        h,
        chrome: compute_card_chrome(Some(pkg)),
        is_artifact: artifact.is_some(),
        is_observer: is_observer_artifact(pkg),
        source_session_id,
        version: artifact.map(|a| a.version).unwrap_or(0),
        updated_at: artifact.and_then(|a| a.source_mtime_ms).unwrap_or(0),
    })
}

fn sort_cluster_artifacts(artifacts: &mut [WidgetClusterCandidate<'_>]) {
    artifacts.sort_by(|a, b| {
        b.is_observer
            .cmp(&a.is_observer)
            .then_with(|| {
                if a.is_observer && b.is_observer {
                    let a_aid = a
                        .pkg
                        .manifest
                        .artifact
                        .as_ref()
                        .map(|m| m.artifact_id.as_str())
                        .unwrap_or(a.id.as_str());
                    let b_aid = b
                        .pkg
                        .manifest
                        .artifact
                        .as_ref()
                        .map(|m| m.artifact_id.as_str())
                        .unwrap_or(b.id.as_str());
                    a_aid.cmp(b_aid)
                } else {
                    b.updated_at
                        .cmp(&a.updated_at)
                        .then_with(|| b.version.cmp(&a.version))
                }
            })
            .then_with(|| a.id.cmp(&b.id))
    });
}

fn is_eligible_acp_session(session: &AcpSessionCardRecord) -> bool {
    session.session_id != ACP_DRAWER_SESSION_ID
        && !is_acp_observer_session_id(&session.session_id)
        && session.visible
        && !session.archived
        && session.archived_at.is_none()
        && !session.pinned
}

fn place_widget_grid_section(
    candidates: &[WidgetClusterCandidate<'_>],
    cols: usize,
    origin_x: f64,
    start_y: f64,
    gap: f64,
    z_counter: &mut i32,
    out_widgets: &mut Vec<CanvasLayoutItem>,
) -> f64 {
    if candidates.is_empty() {
        return start_y;
    }

    let cols = cols.max(1);
    let rows = candidates.len().div_ceil(cols);
    let mut col_widths = vec![0.0_f64; cols];
    let mut row_heights = vec![0.0_f64; rows];

    for (idx, cand) in candidates.iter().enumerate() {
        let c = idx % cols;
        let r = idx / cols;
        col_widths[c] = col_widths[c].max(cand.outer_width());
        row_heights[r] = row_heights[r].max(cand.outer_height());
    }

    let mut col_x = vec![origin_x; cols];
    for c in 1..cols {
        let prev_end = col_x[c - 1] + col_widths[c - 1];
        col_x[c] = snap_after(prev_end + gap, prev_end);
    }

    let mut row_y = vec![start_y; rows];
    for r in 1..rows {
        let prev_end = row_y[r - 1] + row_heights[r - 1];
        row_y[r] = snap_after(prev_end + gap, prev_end);
    }

    let mut max_bottom = start_y;
    for (idx, cand) in candidates.iter().enumerate() {
        let c = idx % cols;
        let r = idx / cols;
        *z_counter += 1;
        out_widgets.push(CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: cand.id.clone(),
            x: col_x[c],
            y: row_y[r],
            w: cand.w,
            h: cand.h,
            visible: true,
            z_index: *z_counter,
            pinned: false,
        });
        max_bottom = max_bottom.max(row_y[r] + cand.outer_height());
    }
    max_bottom
}

/// Deterministically cluster visible, unpinned ACP sessions with their linked artifacts
/// (`manifest.artifact.source_session_id`), ordered by activity priority (`running` / `waiting`
/// first, then latest update time desc), placing standalone monitoring widgets and orphan
/// artifacts in separate sections with zero overlaps.
pub fn compute_cluster_layout_for_canvas(
    widgets: &[WidgetPackage],
    existing_layouts: &[CanvasLayoutItem],
    acp_sessions: &[AcpSessionCardRecord],
    columns: Option<usize>,
    gap: Option<f64>,
    sync_zones: bool,
) -> ClusterLayoutOutcome {
    let gap = gap.unwrap_or(DEFAULT_GAP).max(8.0);
    let layout_by_id: HashMap<&str, &CanvasLayoutItem> = existing_layouts
        .iter()
        .map(|l| (l.widget_id.as_str(), l))
        .collect();

    let eligible_sessions: Vec<&AcpSessionCardRecord> = acp_sessions
        .iter()
        .filter(|s| is_eligible_acp_session(s))
        .collect();
    let eligible_session_ids: HashSet<&str> = eligible_sessions
        .iter()
        .map(|s| s.session_id.as_str())
        .collect();

    let mut artifacts_by_session: HashMap<String, Vec<WidgetClusterCandidate<'_>>> = HashMap::new();
    let mut standalone_widgets: Vec<WidgetClusterCandidate<'_>> = Vec::new();
    let mut orphan_artifacts: Vec<WidgetClusterCandidate<'_>> = Vec::new();

    for pkg in widgets {
        let Some(cand) = build_widget_candidate(pkg, &layout_by_id) else {
            continue;
        };
        if let Some(ref sid) = cand.source_session_id {
            if eligible_session_ids.contains(sid.as_str()) {
                artifacts_by_session
                    .entry(sid.clone())
                    .or_default()
                    .push(cand);
            } else {
                orphan_artifacts.push(cand);
            }
        } else if cand.is_artifact {
            orphan_artifacts.push(cand);
        } else {
            standalone_widgets.push(cand);
        }
    }

    let mut clusters: Vec<SessionCluster<'_>> = eligible_sessions
        .into_iter()
        .map(|session| {
            let mut linked = artifacts_by_session
                .remove(&session.session_id)
                .unwrap_or_default();
            sort_cluster_artifacts(&mut linked);
            let latest_artifact_ts = linked.iter().map(|a| a.updated_at).max().unwrap_or(0);
            SessionCluster {
                session,
                artifacts: linked,
                priority_tier: session_priority_tier(session.status),
                latest_activity: session.updated_at.max(latest_artifact_ts),
            }
        })
        .collect();

    clusters.sort_by(|a, b| {
        a.priority_tier
            .cmp(&b.priority_tier)
            .then_with(|| b.latest_activity.cmp(&a.latest_activity))
            .then_with(|| a.session.session_id.cmp(&b.session.session_id))
    });

    standalone_widgets.sort_by(|a, b| a.id.cmp(&b.id));
    sort_cluster_artifacts(&mut orphan_artifacts);

    let mut outcome = ClusterLayoutOutcome::default();
    let mut z_counter: i32 = 0;

    let zone_top_overhead = ceil_to_grid(CANVAS_ZONE_HEADER_HEIGHT + CANVAS_ZONE_PADDING_TOP);
    let zoned_origin_x = snap_after(
        DEFAULT_ORIGIN_X + CANVAS_ZONE_PADDING_X,
        DEFAULT_ORIGIN_X + CANVAS_ZONE_PADDING_X,
    );
    let base_origin_x = if sync_zones {
        zoned_origin_x
    } else {
        DEFAULT_ORIGIN_X
    };
    let cluster_row_cols = columns.unwrap_or(4).max(2);
    let grid_cols = columns.unwrap_or(3).max(1);
    let acp_chrome = compute_acp_card_chrome();

    let mut cursor_y = DEFAULT_ORIGIN_Y;
    let mut min_y = DEFAULT_ORIGIN_Y;
    let mut has_placed_anything = false;

    // Pack consecutive 0-artifact sessions within the same priority tier horizontally,
    // while giving every cluster with >= 1 linked artifact its own dedicated band.
    let mut idx = 0;
    while idx < clusters.len() {
        let cluster = &clusters[idx];
        if cluster.artifacts.is_empty() {
            let tier = cluster.priority_tier;
            let mut run_end = idx + 1;
            while run_end < clusters.len()
                && clusters[run_end].artifacts.is_empty()
                && clusters[run_end].priority_tier == tier
            {
                run_end += 1;
            }
            let solo_slice = &clusters[idx..run_end];
            let row_start_y = snap_after(cursor_y, min_y);
            let rows = solo_slice.len().div_ceil(grid_cols);
            let mut col_widths = vec![0.0_f64; grid_cols];
            let mut row_heights = vec![0.0_f64; rows];
            for (s_idx, c_item) in solo_slice.iter().enumerate() {
                let c = s_idx % grid_cols;
                let r = s_idx / grid_cols;
                let ow = f64::from(c_item.session.w) + acp_chrome.border_px;
                let oh = f64::from(c_item.session.h.max(140)) + acp_chrome.total_height();
                col_widths[c] = col_widths[c].max(ow);
                row_heights[r] = row_heights[r].max(oh);
            }
            let mut col_x = vec![base_origin_x; grid_cols];
            for c in 1..grid_cols {
                let prev_end = col_x[c - 1] + col_widths[c - 1];
                col_x[c] = snap_after(prev_end + gap, prev_end);
            }
            let mut row_y = vec![row_start_y; rows];
            for r in 1..rows {
                let prev_end = row_y[r - 1] + row_heights[r - 1];
                row_y[r] = snap_after(prev_end + gap, prev_end);
            }
            let mut section_bottom = row_start_y;
            for (s_idx, c_item) in solo_slice.iter().enumerate() {
                let c = s_idx % grid_cols;
                let r = s_idx / grid_cols;
                z_counter += 1;
                let s = c_item.session;
                let x = col_x[c];
                let y = row_y[r];
                outcome.acp_sessions.push(CanvasLayoutItem {
                    canvas_id: DEFAULT_CANVAS_ID.into(),
                    widget_id: s.session_id.clone(),
                    x,
                    y,
                    w: s.w,
                    h: s.h,
                    visible: true,
                    z_index: z_counter,
                    pinned: false,
                });
                let oh = f64::from(s.h.max(140)) + acp_chrome.total_height();
                section_bottom = section_bottom.max(y + oh);
            }
            has_placed_anything = true;
            min_y = section_bottom;
            cursor_y = section_bottom + gap;
            idx = run_end;
            continue;
        }

        // Cluster with >= 1 linked artifact.
        let desired_card_y = if sync_zones {
            snap_after(cursor_y + zone_top_overhead, min_y + zone_top_overhead)
        } else {
            snap_after(cursor_y, min_y)
        };

        let s = cluster.session;
        let session_ow = f64::from(s.w) + acp_chrome.border_px;
        let session_oh = f64::from(s.h.max(140)) + acp_chrome.total_height();

        z_counter += 1;
        outcome.acp_sessions.push(CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: s.session_id.clone(),
            x: base_origin_x,
            y: desired_card_y,
            w: s.w,
            h: s.h,
            visible: true,
            z_index: z_counter,
            pinned: false,
        });

        let mut cluster_boxes = vec![RenderedBox {
            x: base_origin_x,
            y: desired_card_y,
            width: session_ow,
            height: session_oh,
        }];

        // Arrange linked artifacts to the right of the session card, wrapping cleanly
        // after `cluster_row_cols - 1` artifacts per row.
        let artifact_cols = (cluster_row_cols - 1).max(1);
        let art_origin_x = snap_after(base_origin_x + session_ow + gap, base_origin_x + session_ow);
        let art_rows = cluster.artifacts.len().div_ceil(artifact_cols);
        let mut art_col_widths = vec![0.0_f64; artifact_cols];
        let mut art_row_heights = vec![0.0_f64; art_rows];

        for (a_idx, art) in cluster.artifacts.iter().enumerate() {
            let c = a_idx % artifact_cols;
            let r = a_idx / artifact_cols;
            art_col_widths[c] = art_col_widths[c].max(art.outer_width());
            art_row_heights[r] = art_row_heights[r].max(art.outer_height());
        }

        let mut art_col_x = vec![art_origin_x; artifact_cols];
        for c in 1..artifact_cols {
            let prev_end = art_col_x[c - 1] + art_col_widths[c - 1];
            art_col_x[c] = snap_after(prev_end + gap, prev_end);
        }

        let mut art_row_y = vec![desired_card_y; art_rows];
        for r in 1..art_rows {
            let prev_end = art_row_y[r - 1] + art_row_heights[r - 1];
            art_row_y[r] = snap_after(prev_end + gap, prev_end);
        }

        let mut cluster_bottom = desired_card_y + session_oh;
        for (a_idx, art) in cluster.artifacts.iter().enumerate() {
            let c = a_idx % artifact_cols;
            let r = a_idx / artifact_cols;
            let x = art_col_x[c];
            let y = art_row_y[r];
            z_counter += 1;
            outcome.widgets.push(CanvasLayoutItem {
                canvas_id: DEFAULT_CANVAS_ID.into(),
                widget_id: art.id.clone(),
                x,
                y,
                w: art.w,
                h: art.h,
                visible: true,
                z_index: z_counter,
                pinned: false,
            });
            let ow = art.outer_width();
            let oh = art.outer_height();
            cluster_boxes.push(RenderedBox {
                x,
                y,
                width: ow,
                height: oh,
            });
            cluster_bottom = cluster_bottom.max(y + oh);
        }

        if sync_zones {
            if let Some((zx, zy, zw, zh)) = compute_zone_bounds_from_boxes(&cluster_boxes) {
                let title = if s.title.trim().is_empty() {
                    s.session_id.clone()
                } else {
                    s.title.trim().to_string()
                };
                outcome.task_zones.push(TaskClusterZonePlan {
                    id: task_zone_id_for_session(&s.session_id),
                    session_id: s.session_id.clone(),
                    title,
                    color: map_session_status_to_zone_color(s.status),
                    x: zx,
                    y: zy,
                    w: zw,
                    h: zh,
                });
                let zone_bottom = zy + zh;
                let zone_band_gap = (gap * 2.0).max(140.0);
                min_y = zone_bottom + zone_band_gap;
                cursor_y = min_y;
            } else {
                min_y = cluster_bottom;
                cursor_y = cluster_bottom + gap;
            }
        } else {
            min_y = cluster_bottom;
            cursor_y = cluster_bottom + gap;
        }

        has_placed_anything = true;
        idx += 1;
    }

    let section_gap = (gap * 1.5).max(36.0);
    if !standalone_widgets.is_empty() {
        let start_y = if has_placed_anything {
            snap_after(min_y + section_gap, min_y + gap)
        } else {
            DEFAULT_ORIGIN_Y
        };
        let bottom = place_widget_grid_section(
            &standalone_widgets,
            grid_cols,
            DEFAULT_ORIGIN_X,
            start_y,
            gap,
            &mut z_counter,
            &mut outcome.widgets,
        );
        has_placed_anything = true;
        min_y = bottom;
        cursor_y = bottom + gap;
    }

    if !orphan_artifacts.is_empty() {
        let start_y = if has_placed_anything {
            snap_after(min_y + section_gap, min_y + gap)
        } else {
            DEFAULT_ORIGIN_Y
        };
        let _ = place_widget_grid_section(
            &orphan_artifacts,
            grid_cols,
            DEFAULT_ORIGIN_X,
            start_y,
            gap,
            &mut z_counter,
            &mut outcome.widgets,
        );
        let _ = cursor_y;
    }

    outcome
}

/// Gather all visible, unpinned, non-archived artifact cards linked to `target_session`
/// and align them neatly to the right of the session card without disturbing other cards
/// or overlapping any existing visible card on the canvas.
pub fn compute_gather_session_artifacts_layout(
    target_session: &AcpSessionCardRecord,
    widgets: &[WidgetPackage],
    existing_layouts: &[CanvasLayoutItem],
    acp_sessions: &[AcpSessionCardRecord],
    gap: Option<f64>,
) -> Vec<CanvasLayoutItem> {
    let gap = gap.unwrap_or(DEFAULT_GAP).max(8.0);
    let layout_by_id: HashMap<&str, &CanvasLayoutItem> = existing_layouts
        .iter()
        .map(|l| (l.widget_id.as_str(), l))
        .collect();

    let mut linked: Vec<WidgetClusterCandidate<'_>> = Vec::new();
    let mut linked_ids: HashSet<&str> = HashSet::new();

    for pkg in widgets {
        let Some(cand) = build_widget_candidate(pkg, &layout_by_id) else {
            continue;
        };
        if cand.source_session_id.as_deref() == Some(target_session.session_id.as_str()) {
            linked_ids.insert(pkg.manifest.id.as_str());
            linked.push(cand);
        }
    }

    if linked.is_empty() {
        return Vec::new();
    }
    sort_cluster_artifacts(&mut linked);

    let session_box = compute_acp_card_rendered_box(target_session);
    let widget_map: HashMap<&str, &WidgetPackage> = widgets
        .iter()
        .map(|pkg| (pkg.manifest.id.as_str(), pkg))
        .collect();

    // Collect occupied boxes of all OTHER visible non-pinned cards so we never overlap other tasks.
    let mut occupied: Vec<RenderedBox> = vec![session_box];
    for layout in existing_layouts {
        if !layout.visible || layout.pinned || linked_ids.contains(layout.widget_id.as_str()) {
            continue;
        }
        let pkg = widget_map.get(layout.widget_id.as_str()).copied();
        if pkg
            .and_then(|p| p.manifest.artifact.as_ref())
            .is_some_and(|a| a.archived_at.is_some())
        {
            continue;
        }
        let b = if pkg.is_some_and(|p| p.manifest.artifact.is_some()) {
            compute_artifact_card_rendered_box(layout, pkg)
        } else {
            compute_rendered_box(layout, pkg)
        };
        occupied.push(b);
    }
    for s in acp_sessions {
        if s.session_id == target_session.session_id || !is_eligible_acp_session(s) {
            continue;
        }
        occupied.push(compute_acp_card_rendered_box(s));
    }

    let base_x = snap_after(
        session_box.x + session_box.width + gap,
        session_box.x + session_box.width,
    );
    let base_y = snap(session_box.y);
    let max_per_row = 3usize;
    let max_z = existing_layouts
        .iter()
        .map(|l| l.z_index)
        .max()
        .unwrap_or(target_session.z_index);

    let mut cur_x = base_x;
    let mut cur_y = base_y;
    let mut row_max_h = 0.0_f64;
    let mut row_count = 0usize;
    let mut placed = Vec::with_capacity(linked.len());

    for (idx, cand) in linked.iter().enumerate() {
        if row_count >= max_per_row {
            let next_raw_y = cur_y + row_max_h + gap;
            cur_y = snap_after(next_raw_y, cur_y + row_max_h);
            cur_x = base_x;
            row_max_h = 0.0;
            row_count = 0;
        }

        let ow = cand.outer_width();
        let oh = cand.outer_height();

        // Try preferred slot first, then scan downward/rightward in grid steps to avoid collisions.
        let mut chosen_x = cur_x;
        let mut chosen_y = cur_y;
        let mut candidate_box = RenderedBox {
            x: chosen_x,
            y: chosen_y,
            width: ow,
            height: oh,
        };

        if overlaps_with_gap(chosen_x, chosen_y, ow, oh, &occupied, gap * 0.5).is_some() {
            'search: for row_step in 0..40 {
                let try_y = snap(base_y + (row_step as f64) * 60.0);
                for col_step in 0..12 {
                    let try_x = snap(base_x + (col_step as f64) * (ow.max(320.0) + gap));
                    if overlaps_with_gap(try_x, try_y, ow, oh, &occupied, gap * 0.5).is_none() {
                        chosen_x = try_x;
                        chosen_y = try_y;
                        candidate_box = RenderedBox {
                            x: try_x,
                            y: try_y,
                            width: ow,
                            height: oh,
                        };
                        break 'search;
                    }
                }
            }
        }

        occupied.push(candidate_box);
        placed.push(CanvasLayoutItem {
            canvas_id: target_session.canvas_id.clone(),
            widget_id: cand.id.clone(),
            x: chosen_x,
            y: chosen_y,
            w: cand.w,
            h: cand.h,
            visible: true,
            z_index: max_z + (idx as i32) + 1,
            pinned: false,
        });

        row_max_h = row_max_h.max(oh);
        cur_x = snap_after(chosen_x + ow + gap, chosen_x + ow);
        row_count += 1;
    }

    placed
}
