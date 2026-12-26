import type {
  ArtifactSeriesDelta,
  ArtifactSeriesMetric,
  ArtifactSeriesMetricTrend,
  ArtifactSeriesPoint,
  ArtifactSeriesSnapshot,
} from '@contracts';

export type SeriesTrendWindow = 7 | 30;
export type SeriesChartVariant = 'area' | 'bar';

export function resolveArtifactSeriesKey(artifact: {
  artifactId: string;
  seriesKey?: string | null;
}): string {
  const explicit = artifact.seriesKey?.trim();
  return explicit ? explicit : artifact.artifactId.trim();
}

export function formatSeriesNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  if (Math.abs(value - Math.trunc(value)) < 1e-6) {
    return String(Math.trunc(value));
  }
  return value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

export function formatSeriesValue(value: number, unit?: string | null): string {
  const formatted = formatSeriesNumber(value);
  const cleanUnit = unit?.trim() ?? '';
  if (!cleanUnit) return formatted;
  return cleanUnit === '%' ? `${formatted}%` : `${formatted} ${cleanUnit}`;
}

export function formatSeriesDelta(
  delta: ArtifactSeriesDelta | null | undefined,
  unit?: string | null,
): string | null {
  if (!delta || !Number.isFinite(delta.abs)) return null;
  const sign = delta.abs > 0 ? '+' : '';
  const absPart = `${sign}${formatSeriesValue(delta.abs, unit)}`;
  if (typeof delta.percent === 'number' && Number.isFinite(delta.percent)) {
    const pctSign = delta.percent > 0 ? '+' : '';
    const pctFormatted = formatSeriesNumber(delta.percent);
    return `${absPart} (${pctSign}${pctFormatted}%)`;
  }
  return absPart;
}

export function resolveDeltaTone(delta: ArtifactSeriesDelta | null | undefined): 'up' | 'down' | 'flat' {
  if (!delta || !Number.isFinite(delta.abs) || Math.abs(delta.abs) < 1e-6) {
    return 'flat';
  }
  return delta.abs > 0 ? 'up' : 'down';
}

export function formatSeriesDateShort(tsMs: number, locale?: string): string {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return '--';
  try {
    return new Intl.DateTimeFormat(locale || undefined, {
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(tsMs));
  } catch {
    const d = new Date(tsMs);
    return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
  }
}

export function formatSeriesDateTime(tsMs: number, locale?: string): string {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return '--';
  try {
    return new Intl.DateTimeFormat(locale || undefined, {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(tsMs));
  } catch {
    return formatSeriesDateShort(tsMs, locale);
  }
}

export interface SeriesPlotGeometry {
  width: number;
  height: number;
  padX: number;
  padY: number;
  points: Array<{
    x: number;
    y: number;
    norm: number;
    point: ArtifactSeriesPoint;
  }>;
  areaPoints: string;
  linePoints: string;
}

export function buildSeriesPlotGeometry(
  points: readonly ArtifactSeriesPoint[],
  width = 240,
  height = 56,
  padX = 8,
  padY = 7,
): SeriesPlotGeometry | null {
  if (points.length === 0) return null;
  const values = points.map((p) => p.value).filter((v) => Number.isFinite(v));
  if (values.length === 0) return null;
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const span = maxVal - minVal;
  const plotW = Math.max(12, width - padX * 2);
  const plotH = Math.max(12, height - padY * 2);

  const computed = points.map((point, idx) => {
    const x =
      points.length === 1
        ? padX + plotW / 2
        : padX + (idx / (points.length - 1)) * plotW;
    const norm = span === 0 ? 0.5 : (point.value - minVal) / span;
    const y = padY + plotH - Math.max(0, Math.min(1, norm)) * plotH;
    return { x, y, norm, point };
  });

  const linePoints = computed.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ');
  const firstX = computed[0].x.toFixed(2);
  const lastX = computed[computed.length - 1].x.toFixed(2);
  const baseY = (height - padY).toFixed(2);
  const areaPoints = `${firstX},${baseY} ${linePoints} ${lastX},${baseY}`;

  return {
    width,
    height,
    padX,
    padY,
    points: computed,
    areaPoints,
    linePoints,
  };
}

/**
 * Pure frontend trend computation used by preview mode tests and fallback displays.
 * Real desktop backend computes trends inside `agent-workspace::artifact::series`.
 */
export function buildMetricTrendsFromSnapshots(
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
      if (!meta.has(m.key)) {
        order.push(m.key);
      }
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

  const round2 = (n: number): number => {
    const r = Math.round(n * 100) / 100;
    return Object.is(r, -0) ? 0 : r;
  };

  const out: ArtifactSeriesMetricTrend[] = [];
  for (const key of order) {
    const pts = buckets.get(key);
    const m = meta.get(key);
    if (!pts || pts.length === 0 || !m) continue;
    const latestPt = pts[pts.length - 1];
    const prevPt = pts.length >= 2 ? pts[pts.length - 2] : null;
    const delta: ArtifactSeriesDelta | null = prevPt
      ? {
          abs: round2(latestPt.value - prevPt.value),
          percent:
            Math.abs(prevPt.value) > Number.EPSILON
              ? round2(((latestPt.value - prevPt.value) / Math.abs(prevPt.value)) * 100)
              : null,
        }
      : null;
    out.push({
      key,
      label: m.label,
      kind: m.kind,
      unit: m.unit ?? null,
      latestValue: latestPt.value,
      previousValue: prevPt ? prevPt.value : null,
      delta,
      points: pts,
    });
  }
  return out;
}
