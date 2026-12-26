import {
  MAX_ARTIFACT_SERIES_SNAPSHOTS,
  MAX_SERIES_BASELINE_CONTEXT_CHARS,
  type ArtifactSeriesDelta,
  type ArtifactSeriesHistoryResponse,
  type ArtifactSeriesMetaSummary,
  type ArtifactSeriesMetric,
  type ArtifactSeriesMetricTrend,
  type ArtifactSeriesPoint,
  type ArtifactSeriesSnapshot,
} from '@contracts';

const PREVIEW_SERIES_KEY = 'pulse-hub:preview:artifact-series';

function readPreviewSeriesMap(): Record<string, ArtifactSeriesSnapshot[]> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(PREVIEW_SERIES_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    return parsed as Record<string, ArtifactSeriesSnapshot[]>;
  } catch {
    return {};
  }
}

function writePreviewSeriesMap(map: Record<string, ArtifactSeriesSnapshot[]>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREVIEW_SERIES_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

function round2(n: number): number {
  const r = Math.round(n * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
}

function computePreviewTrends(
  snapshots: readonly ArtifactSeriesSnapshot[],
): ArtifactSeriesMetricTrend[] {
  const order: string[] = [];
  const meta = new Map<string, ArtifactSeriesMetric>();
  const buckets = new Map<string, ArtifactSeriesPoint[]>();
  const latest = snapshots[snapshots.length - 1];
  if (latest) {
    for (const m of latest.metrics ?? []) {
      if (!meta.has(m.key)) {
        order.push(m.key);
        meta.set(m.key, m);
      }
    }
  }
  for (const snap of snapshots) {
    for (const m of snap.metrics ?? []) {
      if (!meta.has(m.key)) order.push(m.key);
      meta.set(m.key, m);
      const list = buckets.get(m.key) ?? [];
      list.push({
        seq: snap.seq,
        recordedAt: snap.recordedAt,
        version: snap.version,
        value: m.value,
        unit: m.unit ?? null,
      });
      buckets.set(m.key, list);
    }
  }
  const out: ArtifactSeriesMetricTrend[] = [];
  for (const key of order) {
    const pts = buckets.get(key);
    const m = meta.get(key);
    if (!pts || pts.length === 0 || !m) continue;
    const lastPt = pts[pts.length - 1];
    const prevPt = pts.length >= 2 ? pts[pts.length - 2] : null;
    const delta: ArtifactSeriesDelta | null = prevPt
      ? {
          abs: round2(lastPt.value - prevPt.value),
          percent:
            Math.abs(prevPt.value) > Number.EPSILON
              ? round2(((lastPt.value - prevPt.value) / Math.abs(prevPt.value)) * 100)
              : null,
        }
      : null;
    out.push({
      key,
      label: m.label,
      kind: m.kind,
      unit: m.unit ?? null,
      latestValue: lastPt.value,
      previousValue: prevPt ? prevPt.value : null,
      delta,
      points: pts,
    });
  }
  return out;
}

export function previewAppendArtifactSeriesSnapshot(
  snapshot: Omit<ArtifactSeriesSnapshot, 'seq'>,
): { saved: ArtifactSeriesSnapshot; total: number } {
  const map = readPreviewSeriesMap();
  const list = Array.isArray(map[snapshot.seriesKey]) ? map[snapshot.seriesKey].slice() : [];
  const nextSeq = (list.length > 0 ? list[list.length - 1].seq : 0) + 1;
  const saved: ArtifactSeriesSnapshot = { ...snapshot, seq: nextSeq };
  list.push(saved);
  const pruned =
    list.length > MAX_ARTIFACT_SERIES_SNAPSHOTS
      ? list.slice(list.length - MAX_ARTIFACT_SERIES_SNAPSHOTS)
      : list;
  map[snapshot.seriesKey] = pruned;
  writePreviewSeriesMap(map);
  return { saved, total: pruned.length };
}

export function previewArtifactSeriesCounts(
  seriesKeys: readonly string[],
): ArtifactSeriesMetaSummary[] {
  const map = readPreviewSeriesMap();
  const out: ArtifactSeriesMetaSummary[] = [];
  const seen = new Set<string>();
  for (const rawKey of seriesKeys) {
    const key = rawKey.trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const list = map[key];
    if (!Array.isArray(list) || list.length === 0) continue;
    const latestRecordedAt = list[list.length - 1].recordedAt;
    out.push({
      seriesKey: key,
      snapshotCount: list.length,
      latestRecordedAt,
    });
  }
  return out;
}

export function previewArtifactSeriesHistoryRead(args: {
  artifactId: string;
  seriesKey?: string | null;
  limit?: number | null;
}): ArtifactSeriesHistoryResponse {
  const map = readPreviewSeriesMap();
  const resolvedKey = args.seriesKey?.trim() || args.artifactId.trim();
  const all = Array.isArray(map[resolvedKey])
    ? map[resolvedKey].slice().sort((a, b) => a.seq - b.seq)
    : [];
  const limit = Math.min(MAX_ARTIFACT_SERIES_SNAPSHOTS, Math.max(1, args.limit ?? 30));
  const sliced = all.length > limit ? all.slice(all.length - limit) : all;
  const last = sliced[sliced.length - 1];
  return {
    seriesKey: resolvedKey,
    artifactId: args.artifactId.trim(),
    widgetId: last?.widgetId ?? `com.pulsehub.artifact.${args.artifactId.trim()}`,
    scheduleId: last?.scheduleId ?? null,
    totalSnapshots: all.length,
    snapshots: sliced,
    metricTrends: computePreviewTrends(sliced),
  };
}

export function previewLoadBaselineContextForSchedule(
  scheduleId: string,
  seriesKey?: string | null,
  maxChars = MAX_SERIES_BASELINE_CONTEXT_CHARS,
): string | null {
  const map = readPreviewSeriesMap();
  let candidate: ArtifactSeriesSnapshot | null = null;
  const cleanKey = seriesKey?.trim();
  if (cleanKey && Array.isArray(map[cleanKey]) && map[cleanKey].length > 0) {
    candidate = map[cleanKey][map[cleanKey].length - 1];
  } else if (scheduleId.trim()) {
    for (const list of Object.values(map)) {
      for (const snap of list) {
        if (snap.scheduleId === scheduleId.trim()) {
          if (
            !candidate ||
            snap.recordedAt > candidate.recordedAt ||
            (snap.recordedAt === candidate.recordedAt && snap.seq > candidate.seq)
          ) {
            candidate = snap;
          }
        }
      }
    }
  }
  if (!candidate) return null;
  const lines = [
    '[Previous Baseline]',
    `Artifact: ${candidate.title} (v${candidate.version}, ${new Date(candidate.recordedAt).toISOString().slice(0, 16).replace('T', ' ')} UTC)`,
  ];
  if (candidate.summary?.trim()) {
    lines.push(`Summary: ${candidate.summary.trim()}`);
  }
  if (candidate.metrics?.length) {
    lines.push('Metrics:');
    for (const m of candidate.metrics.slice(0, 12)) {
      const unitStr = m.unit === '%' ? '%' : m.unit ? ` ${m.unit}` : '';
      lines.push(`- ${m.label}: ${m.value}${unitStr}`);
    }
  }
  const text = lines.join('\n');
  if (text.length <= maxChars) return text;
  const marker = '\n...[truncated]';
  return `${text.slice(0, Math.max(0, maxChars - marker.length))}${marker}`;
}
