use hub_contracts::artifact::WidgetArtifactKind;
use hub_contracts::blocks::{RichBlock, RichScalarValue};
use hub_contracts::series::{
    ArtifactSeriesDelta, ArtifactSeriesMetric, ArtifactSeriesMetricTrend, ArtifactSeriesPoint,
    ArtifactSeriesSnapshot, SeriesMetricKind, MAX_SERIES_METRICS_PER_SNAPSHOT,
    MAX_SERIES_METRIC_KEY_LEN, MAX_SERIES_METRIC_LABEL_LEN, MAX_SERIES_METRIC_UNIT_LEN,
    MAX_SERIES_SNAPSHOT_JSON_BYTES, MAX_SERIES_SUMMARY_LEN,
};
use hub_store::redact_sensitive_string;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

const MAX_SERIES_WALK_DEPTH: usize = 8;

fn truncate_chars(raw: &str, max_chars: usize) -> String {
    let trimmed = raw.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    trimmed.chars().take(max_chars).collect()
}

fn collapse_single_line(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut prev_space = false;
    for ch in raw.chars() {
        if ch.is_whitespace() || ch.is_control() {
            if !prev_space && !out.is_empty() {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(ch);
            prev_space = false;
        }
    }
    out.trim().to_string()
}

fn sanitize_single_line(raw: &str, max_chars: usize) -> String {
    let collapsed = collapse_single_line(raw);
    if collapsed.is_empty() {
        return String::new();
    }
    let redacted = redact_sensitive_string(&collapsed, &[]);
    truncate_chars(&redacted, max_chars)
}

fn slugify_metric_part(raw: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in raw.trim().chars() {
        let lower = ch.to_ascii_lowercase();
        if lower.is_alphanumeric() {
            out.push(lower);
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    if out.is_empty() {
        "metric".to_string()
    } else {
        out
    }
}

fn round_clean(val: f64) -> f64 {
    if !val.is_finite() {
        return 0.0;
    }
    let rounded = (val * 100.0).round() / 100.0;
    if rounded == -0.0 {
        0.0
    } else {
        rounded
    }
}

/// Parse a `RichScalarValue` into `(numeric_value, optional_inferred_unit)`.
/// Rejects non-finite numbers and non-numeric strings cleanly.
pub fn parse_scalar_metric(
    value: &RichScalarValue,
    explicit_unit: Option<&str>,
) -> Option<(f64, Option<String>)> {
    let clean_explicit = explicit_unit
        .map(|u| sanitize_single_line(u, MAX_SERIES_METRIC_UNIT_LEN))
        .filter(|u| !u.is_empty());

    match value {
        RichScalarValue::Number(n) => n.is_finite().then(|| (round_clean(*n), clean_explicit)),
        RichScalarValue::String(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return None;
            }
            let bytes = trimmed.as_bytes();
            let mut idx = 0usize;
            if idx < bytes.len() && (bytes[idx] == b'+' || bytes[idx] == b'-') {
                idx += 1;
            }
            let num_start = 0usize;
            let mut saw_digit = false;
            let mut saw_dot = false;
            let mut cleaned = String::with_capacity(trimmed.len());
            if idx == 1 {
                cleaned.push(bytes[0] as char);
            }
            let mut end = idx;
            while end < bytes.len() {
                let b = bytes[end];
                if b.is_ascii_digit() {
                    saw_digit = true;
                    cleaned.push(b as char);
                    end += 1;
                } else if b == b',' && saw_digit {
                    end += 1;
                } else if b == b'.' && !saw_dot {
                    saw_dot = true;
                    cleaned.push('.');
                    end += 1;
                } else {
                    break;
                }
            }
            if !saw_digit || end <= num_start {
                return None;
            }
            let parsed: f64 = cleaned.parse().ok()?;
            if !parsed.is_finite() {
                return None;
            }
            let tail = trimmed[end..].trim();
            // Reject ambiguous trailing numbers (e.g. "6.4 / 16 GB") so we only capture true scalars.
            if tail.chars().any(|c| c.is_ascii_digit()) {
                return None;
            }
            let inferred_unit = clean_explicit.or_else(|| {
                (!tail.is_empty() && tail.chars().count() <= MAX_SERIES_METRIC_UNIT_LEN)
                    .then(|| sanitize_single_line(tail, MAX_SERIES_METRIC_UNIT_LEN))
                    .filter(|u| !u.is_empty())
            });
            Some((round_clean(parsed), inferred_unit))
        }
    }
}

fn push_unique_metric(
    out: &mut Vec<ArtifactSeriesMetric>,
    used_keys: &mut HashSet<String>,
    kind: SeriesMetricKind,
    explicit_id: Option<&str>,
    label: &str,
    value: f64,
    unit: Option<String>,
) {
    if out.len() >= MAX_SERIES_METRICS_PER_SNAPSHOT || !value.is_finite() {
        return;
    }
    let clean_label = sanitize_single_line(label, MAX_SERIES_METRIC_LABEL_LEN);
    if clean_label.is_empty() {
        return;
    }
    let base_key = match explicit_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(id) => format!("{}:{}", kind.as_str(), slugify_metric_part(id)),
        None => format!("{}:{}", kind.as_str(), slugify_metric_part(&clean_label)),
    };
    let base_truncated = truncate_chars(&base_key, MAX_SERIES_METRIC_KEY_LEN);
    let mut final_key = base_truncated.clone();
    let mut suffix = 2usize;
    while used_keys.contains(&final_key) {
        let tag = format!("-{suffix}");
        let prefix_len = MAX_SERIES_METRIC_KEY_LEN.saturating_sub(tag.len());
        final_key = format!("{}{tag}", truncate_chars(&base_truncated, prefix_len));
        suffix += 1;
    }
    used_keys.insert(final_key.clone());

    out.push(ArtifactSeriesMetric {
        key: final_key,
        label: clean_label,
        value: round_clean(value),
        unit,
        kind,
    });
}

fn collect_metrics_from_blocks(
    blocks: &[RichBlock],
    depth: usize,
    out: &mut Vec<ArtifactSeriesMetric>,
    used_keys: &mut HashSet<String>,
) {
    if depth > MAX_SERIES_WALK_DEPTH || out.len() >= MAX_SERIES_METRICS_PER_SNAPSHOT {
        return;
    }
    for block in blocks {
        if out.len() >= MAX_SERIES_METRICS_PER_SNAPSHOT {
            return;
        }
        match block {
            RichBlock::Kpi(kpi) => {
                if let Some(items) = &kpi.items {
                    for item in items {
                        if let Some((val, unit)) =
                            parse_scalar_metric(&item.value, item.unit.as_deref())
                        {
                            push_unique_metric(
                                out,
                                used_keys,
                                SeriesMetricKind::Kpi,
                                item.id.as_deref(),
                                &item.label,
                                val,
                                unit,
                            );
                        }
                    }
                } else if let (Some(label), Some(value)) = (&kpi.label, &kpi.value) {
                    if let Some((val, unit)) = parse_scalar_metric(value, kpi.unit.as_deref()) {
                        push_unique_metric(
                            out,
                            used_keys,
                            SeriesMetricKind::Kpi,
                            kpi.id.as_deref(),
                            label,
                            val,
                            unit,
                        );
                    }
                }
            }
            RichBlock::Progress(p) if p.value.is_finite() => {
                let unit = if p.show_percent == Some(true) || p.max == Some(100.0) {
                    Some("%".to_string())
                } else {
                    None
                };
                push_unique_metric(
                    out,
                    used_keys,
                    SeriesMetricKind::Progress,
                    p.id.as_deref(),
                    &p.label,
                    p.value,
                    unit,
                );
            }
            RichBlock::BarChart(chart) => {
                let chart_prefix = chart
                    .label
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let unit = chart
                    .unit
                    .as_deref()
                    .map(|u| sanitize_single_line(u, MAX_SERIES_METRIC_UNIT_LEN))
                    .filter(|u| !u.is_empty());
                for item in &chart.items {
                    if !item.value.is_finite() {
                        continue;
                    }
                    let combined_label = match chart_prefix {
                        Some(prefix) => format!("{prefix}: {}", item.label.trim()),
                        None => item.label.trim().to_string(),
                    };
                    let item_id = chart
                        .id
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(|cid| format!("{cid}-{}", slugify_metric_part(&item.label)));
                    push_unique_metric(
                        out,
                        used_keys,
                        SeriesMetricKind::BarChart,
                        item_id.as_deref(),
                        &combined_label,
                        item.value,
                        unit.clone(),
                    );
                }
            }
            RichBlock::Row(row) => {
                collect_metrics_from_blocks(&row.children, depth + 1, out, used_keys);
            }
            RichBlock::Grid(grid) => {
                collect_metrics_from_blocks(&grid.children, depth + 1, out, used_keys);
            }
            RichBlock::Tabs(tabs) => {
                for tab in &tabs.tabs {
                    collect_metrics_from_blocks(&tab.blocks, depth + 1, out, used_keys);
                }
            }
            _ => {}
        }
    }
}

fn find_first_summary_block(blocks: &[RichBlock], depth: usize) -> Option<String> {
    if depth > MAX_SERIES_WALK_DEPTH {
        return None;
    }
    for block in blocks {
        match block {
            RichBlock::Callout(callout) => {
                let raw = match (
                    callout.title.trim(),
                    callout.detail.as_deref().map(str::trim).unwrap_or(""),
                ) {
                    (t, d) if !t.is_empty() && !d.is_empty() => format!("{t}: {d}"),
                    (_, d) if !d.is_empty() => d.to_string(),
                    (t, _) if !t.is_empty() => t.to_string(),
                    _ => String::new(),
                };
                let text = sanitize_single_line(&raw, MAX_SERIES_SUMMARY_LEN);
                if !text.is_empty() {
                    return Some(text);
                }
            }
            RichBlock::Markdown(md) => {
                let first_line = md
                    .content
                    .lines()
                    .map(|l| l.trim().trim_start_matches('#').trim())
                    .find(|l| !l.is_empty())
                    .unwrap_or("");
                let text = sanitize_single_line(first_line, MAX_SERIES_SUMMARY_LEN);
                if !text.is_empty() {
                    return Some(text);
                }
            }
            RichBlock::Row(row) => {
                if let Some(found) = find_first_summary_block(&row.children, depth + 1) {
                    return Some(found);
                }
            }
            RichBlock::Grid(grid) => {
                if let Some(found) = find_first_summary_block(&grid.children, depth + 1) {
                    return Some(found);
                }
            }
            RichBlock::Tabs(tabs) => {
                for tab in &tabs.tabs {
                    if let Some(found) = find_first_summary_block(&tab.blocks, depth + 1) {
                        return Some(found);
                    }
                }
            }
            _ => {}
        }
    }
    None
}

fn enforce_metrics_byte_budget(metrics: &mut Vec<ArtifactSeriesMetric>) {
    while !metrics.is_empty() {
        let len = serde_json::to_vec(metrics).map(|b| b.len()).unwrap_or(0);
        if len <= MAX_SERIES_SNAPSHOT_JSON_BYTES {
            break;
        }
        metrics.pop();
    }
}

/// Extract a lightweight, redacted time-series snapshot from a delivered artifact.
/// Returns `None` if neither structured numeric metrics nor a summary are present for non-rich
/// unscheduled deliveries.
#[allow(clippy::too_many_arguments)]
pub fn extract_series_snapshot(
    kind: WidgetArtifactKind,
    series_key: &str,
    artifact_id: &str,
    widget_id: &str,
    schedule_id: Option<&str>,
    version: u32,
    title: &str,
    explicit_summary: Option<&str>,
    state: &Value,
    recorded_at: i64,
) -> Option<ArtifactSeriesSnapshot> {
    let blocks: Vec<RichBlock> = state
        .get("blocks")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| serde_json::from_value::<RichBlock>(item.clone()).ok())
                .collect()
        })
        .unwrap_or_default();

    let mut metrics = Vec::new();
    let mut used_keys = HashSet::new();
    if kind == WidgetArtifactKind::Rich {
        collect_metrics_from_blocks(&blocks, 0, &mut metrics, &mut used_keys);
    }
    enforce_metrics_byte_budget(&mut metrics);

    let summary = explicit_summary
        .map(|s| sanitize_single_line(s, MAX_SERIES_SUMMARY_LEN))
        .filter(|s| !s.is_empty())
        .or_else(|| {
            state
                .get("subtitle")
                .or_else(|| state.get("summary"))
                .and_then(Value::as_str)
                .map(|s| sanitize_single_line(s, MAX_SERIES_SUMMARY_LEN))
                .filter(|s| !s.is_empty())
        })
        .or_else(|| find_first_summary_block(&blocks, 0))
        .unwrap_or_default();

    let is_scheduled_or_rich = kind == WidgetArtifactKind::Rich || schedule_id.is_some();
    if !is_scheduled_or_rich || (metrics.is_empty() && summary.is_empty()) {
        return None;
    }

    Some(ArtifactSeriesSnapshot {
        seq: 0,
        series_key: series_key.to_string(),
        artifact_id: artifact_id.to_string(),
        widget_id: widget_id.to_string(),
        schedule_id: schedule_id.map(ToString::to_string),
        version,
        title: sanitize_single_line(title, 120),
        summary,
        metrics,
        recorded_at,
    })
}

/// Compute per-metric trend series and latest-vs-previous deltas from snapshots ordered ASC by `seq`.
pub fn compute_metric_trends(
    snapshots: &[ArtifactSeriesSnapshot],
) -> Vec<ArtifactSeriesMetricTrend> {
    let mut order: Vec<String> = Vec::new();
    let mut meta: HashMap<String, (String, SeriesMetricKind, Option<String>)> = HashMap::new();
    let mut points_map: HashMap<String, Vec<ArtifactSeriesPoint>> = HashMap::new();

    // Seed display order from the latest snapshot so the most relevant current metrics come first.
    if let Some(latest) = snapshots.last() {
        for metric in &latest.metrics {
            if !meta.contains_key(&metric.key) {
                order.push(metric.key.clone());
                meta.insert(
                    metric.key.clone(),
                    (metric.label.clone(), metric.kind, metric.unit.clone()),
                );
            }
        }
    }

    for snap in snapshots {
        for metric in &snap.metrics {
            if !meta.contains_key(&metric.key) {
                order.push(metric.key.clone());
                meta.insert(
                    metric.key.clone(),
                    (metric.label.clone(), metric.kind, metric.unit.clone()),
                );
            } else if let Some(entry) = meta.get_mut(&metric.key) {
                entry.0 = metric.label.clone();
                entry.1 = metric.kind;
                entry.2 = metric.unit.clone();
            }
            points_map
                .entry(metric.key.clone())
                .or_default()
                .push(ArtifactSeriesPoint {
                    seq: snap.seq,
                    recorded_at: snap.recorded_at,
                    version: snap.version,
                    value: round_clean(metric.value),
                    unit: metric.unit.clone(),
                });
        }
    }

    let mut out = Vec::with_capacity(order.len());
    for key in order {
        let Some(points) = points_map.remove(&key) else {
            continue;
        };
        let Some(last_pt) = points.last() else {
            continue;
        };
        let (label, kind, unit) = meta
            .remove(&key)
            .unwrap_or_else(|| (key.clone(), SeriesMetricKind::Kpi, None));
        let previous_value = if points.len() >= 2 {
            Some(points[points.len() - 2].value)
        } else {
            None
        };
        let delta = previous_value.map(|prev| {
            let abs = round_clean(last_pt.value - prev);
            let percent = (prev.abs() > f64::EPSILON)
                .then(|| round_clean((last_pt.value - prev) / prev.abs() * 100.0));
            ArtifactSeriesDelta { abs, percent }
        });
        out.push(ArtifactSeriesMetricTrend {
            key,
            label,
            kind,
            unit,
            latest_value: last_pt.value,
            previous_value,
            delta,
            points,
        });
    }
    out
}

fn format_timestamp_utc(ts_ms: i64) -> String {
    if ts_ms < 0 {
        return ts_ms.to_string();
    }
    let total_secs = ts_ms / 1000;
    let days = total_secs.div_euclid(86_400);
    let secs_of_day = total_secs.rem_euclid(86_400);
    let hour = secs_of_day / 3600;
    let minute = (secs_of_day % 3600) / 60;
    // Civil-from-days (Howard Hinnant algorithm) in UTC without extra crate dependency.
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if month <= 2 { y + 1 } else { y };
    format!("{year:04}-{month:02}-{day:02} {hour:02}:{minute:02} UTC")
}

fn format_metric_value(value: f64, unit: Option<&str>) -> String {
    let num_str = if (value - value.trunc()).abs() < 1e-9 {
        format!("{:.0}", value)
    } else {
        let s = format!("{:.2}", value);
        s.trim_end_matches('0').trim_end_matches('.').to_string()
    };
    match unit {
        Some("%") => format!("{num_str}%"),
        Some(u) if !u.is_empty() => format!("{num_str} {u}"),
        _ => num_str,
    }
}

/// Format a strictly bounded, redacted `[Previous Baseline]` context block for ACP prompts.
pub fn format_previous_baseline_context(
    snapshot: &ArtifactSeriesSnapshot,
    max_chars: usize,
) -> String {
    let mut lines: Vec<String> = Vec::with_capacity(snapshot.metrics.len() + 4);
    lines.push("[Previous Baseline]".to_string());
    lines.push(format!(
        "Artifact: {} (v{}, {})",
        sanitize_single_line(&snapshot.title, 80),
        snapshot.version,
        format_timestamp_utc(snapshot.recorded_at)
    ));
    if !snapshot.summary.trim().is_empty() {
        lines.push(format!(
            "Summary: {}",
            sanitize_single_line(&snapshot.summary, MAX_SERIES_SUMMARY_LEN)
        ));
    }
    if !snapshot.metrics.is_empty() {
        lines.push("Metrics:".to_string());
        for metric in snapshot.metrics.iter().take(12) {
            lines.push(format!(
                "- {}: {}",
                sanitize_single_line(&metric.label, 48),
                format_metric_value(metric.value, metric.unit.as_deref())
            ));
        }
    }

    let joined = lines.join("\n");
    let redacted = redact_sensitive_string(&joined, &[]);
    if redacted.chars().count() <= max_chars {
        return redacted;
    }
    let marker = "\n...[truncated]";
    let budget = max_chars.saturating_sub(marker.chars().count());
    let prefix: String = redacted.chars().take(budget).collect();
    format!("{prefix}{marker}")
}
