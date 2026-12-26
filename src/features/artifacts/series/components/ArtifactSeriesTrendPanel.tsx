import React, { useEffect, useMemo, useState } from 'react';
import type { ArtifactSeriesMetricTrend, ArtifactSeriesSnapshot } from '@contracts';
import { useI18n } from '@shared/i18n';
import {
  buildSeriesPlotGeometry,
  formatSeriesDateShort,
  formatSeriesDateTime,
  formatSeriesDelta,
  formatSeriesValue,
  resolveDeltaTone,
  type SeriesChartVariant,
  type SeriesTrendWindow,
} from '../model/artifactSeries';
import { useArtifactSeriesHistory } from '../hooks/useArtifactSeries';
import './artifact-series.css';

export interface ArtifactSeriesTrendPanelProps {
  artifactId: string;
  seriesKey?: string | null;
  artifactVersion: number;
  mode: 'card' | 'focus';
}

const MetricTrendCard: React.FC<{
  trend: ArtifactSeriesMetricTrend;
  chartVariant: SeriesChartVariant;
  selectedSeq: number | null;
  locale: string;
  onSelectSeq: (seq: number) => void;
}> = ({ trend, chartVariant, selectedSeq, locale, onSelectSeq }) => {
  const { t } = useI18n();
  const tt = t.artifactCard.trend;
  const points = useMemo(() => trend.points ?? [], [trend.points]);
  const geometry = useMemo(
    () => buildSeriesPlotGeometry(points, 240, 58, 8, 7),
    [points],
  );
  const deltaText = formatSeriesDelta(trend.delta, trend.unit);
  const deltaTone = resolveDeltaTone(trend.delta);
  const firstDate =
    points.length > 0 ? formatSeriesDateShort(points[0].recordedAt, locale) : '';
  const lastDate =
    points.length > 0
      ? formatSeriesDateShort(points[points.length - 1].recordedAt, locale)
      : '';

  return (
    <div
      className="artifact-series-metric-card"
      data-testid="artifact-series-metric-card"
      data-metric-key={trend.key}
    >
      <div className="artifact-series-metric-head">
        <span className="artifact-series-metric-label" title={trend.label}>
          {trend.label}
        </span>
        <span
          className={`artifact-series-delta-badge artifact-series-delta-badge--${deltaTone}`}
          data-testid="artifact-series-delta-badge"
          title={deltaText ? `${tt.deltaVsPrev}: ${deltaText}` : tt.noPrevDelta}
        >
          {deltaText ?? tt.noPrevDelta}
        </span>
      </div>

      <div className="artifact-series-metric-values">
        <span className="artifact-series-metric-latest" data-testid="artifact-series-latest-value">
          {formatSeriesValue(trend.latestValue, trend.unit)}
        </span>
      </div>

      {geometry && (
        <svg
          className="artifact-series-chart-svg"
          viewBox={`0 0 ${geometry.width} ${geometry.height}`}
          role="img"
          aria-label={trend.label}
        >
          {chartVariant === 'bar' ? (
            geometry.points.map((pt, idx) => {
              const step = (geometry.width - geometry.padX * 2) / Math.max(1, geometry.points.length);
              const barW = Math.max(4, step * 0.66);
              const x = geometry.padX + idx * step + (step - barW) / 2;
              const plotH = geometry.height - geometry.padY * 2;
              const barH = Math.max(4, pt.norm * plotH);
              const y = geometry.height - geometry.padY - barH;
              const isSelected = pt.point.seq === selectedSeq;
              const formattedVal = formatSeriesValue(pt.point.value, trend.unit);
              const formattedDate = formatSeriesDateShort(pt.point.recordedAt, locale);
              return (
                <g
                  key={pt.point.seq}
                  className="artifact-series-node-btn"
                  data-testid="artifact-series-node"
                  data-seq={pt.point.seq}
                  role="button"
                  tabIndex={0}
                  aria-label={tt.snapshotNodeAria(trend.label, formattedVal, formattedDate)}
                  onClick={() => onSelectSeq(pt.point.seq)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectSeq(pt.point.seq);
                    }
                  }}
                >
                  <rect
                    x={x.toFixed(2)}
                    y={y.toFixed(2)}
                    width={barW.toFixed(2)}
                    height={barH.toFixed(2)}
                    rx={2}
                    fill="var(--ph-accent)"
                    fillOpacity={isSelected ? 1 : idx === geometry.points.length - 1 ? 0.85 : 0.45}
                  />
                  <title>{`${formattedDate} · ${formattedVal}`}</title>
                </g>
              );
            })
          ) : (
            <>
              <polygon
                points={geometry.areaPoints}
                fill="var(--ph-accent)"
                fillOpacity={0.14}
              />
              <polyline
                fill="none"
                stroke="var(--ph-accent)"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                points={geometry.linePoints}
              />
              {geometry.points.map((pt, idx) => {
                const isSelected = pt.point.seq === selectedSeq;
                const isLast = idx === geometry.points.length - 1;
                const formattedVal = formatSeriesValue(pt.point.value, trend.unit);
                const formattedDate = formatSeriesDateShort(pt.point.recordedAt, locale);
                return (
                  <g
                    key={pt.point.seq}
                    className="artifact-series-node-btn"
                    data-testid="artifact-series-node"
                    data-seq={pt.point.seq}
                    role="button"
                    tabIndex={0}
                    aria-label={tt.snapshotNodeAria(trend.label, formattedVal, formattedDate)}
                    onClick={() => onSelectSeq(pt.point.seq)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelectSeq(pt.point.seq);
                      }
                    }}
                  >
                    <circle
                      className="artifact-series-node-hit"
                      cx={pt.x.toFixed(2)}
                      cy={pt.y.toFixed(2)}
                      r={9}
                    />
                    <circle
                      cx={pt.x.toFixed(2)}
                      cy={pt.y.toFixed(2)}
                      r={isSelected ? 4.2 : isLast ? 3.2 : 2.4}
                      fill={isSelected ? 'var(--ph-accent)' : 'var(--ph-surface)'}
                      stroke="var(--ph-accent)"
                      strokeWidth={isSelected ? 2 : 1.75}
                    />
                    <title>{`${formattedDate} · ${formattedVal}`}</title>
                  </g>
                );
              })}
            </>
          )}
        </svg>
      )}

      <div className="artifact-series-chart-dates">
        <span>{firstDate}</span>
        <span>{lastDate}</span>
      </div>
    </div>
  );
};

export const ArtifactSeriesTrendPanel: React.FC<ArtifactSeriesTrendPanelProps> = ({
  artifactId,
  seriesKey = null,
  artifactVersion,
  mode,
}) => {
  const { resolvedLocale, t } = useI18n();
  const tt = t.artifactCard.trend;
  const [windowSize, setWindowSize] = useState<SeriesTrendWindow>(7);
  const [chartVariant, setChartVariant] = useState<SeriesChartVariant>('area');
  const [selectedSeq, setSelectedSeq] = useState<number | null>(null);

  const { data, loading, error } = useArtifactSeriesHistory(
    artifactId,
    seriesKey,
    windowSize,
    artifactVersion,
    true,
  );

  const snapshots: readonly ArtifactSeriesSnapshot[] = useMemo(
    () => data?.snapshots ?? [],
    [data?.snapshots],
  );

  useEffect(() => {
    if (snapshots.length === 0) {
      setSelectedSeq(null);
      return;
    }
    setSelectedSeq((prev) =>
      prev !== null && snapshots.some((s) => s.seq === prev)
        ? prev
        : snapshots[snapshots.length - 1].seq,
    );
  }, [snapshots]);

  const activeSnapshot = useMemo(
    () =>
      snapshots.find((s) => s.seq === selectedSeq) ??
      (snapshots.length > 0 ? snapshots[snapshots.length - 1] : null),
    [snapshots, selectedSeq],
  );

  const trends = data?.metricTrends ?? [];

  return (
    <div
      className={`artifact-series-panel ${mode === 'focus' ? 'artifact-series-panel--focus' : ''}`}
      data-testid="artifact-series-trend-panel"
      data-series-window={windowSize}
      data-series-variant={chartVariant}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="artifact-series-toolbar">
        <div className="artifact-series-segmented" role="group">
          <button
            type="button"
            className={`artifact-series-seg-btn ${windowSize === 7 ? 'is-active' : ''}`}
            data-testid="artifact-series-range-7"
            aria-pressed={windowSize === 7}
            onClick={() => setWindowSize(7)}
          >
            {tt.range7Label}
          </button>
          <button
            type="button"
            className={`artifact-series-seg-btn ${windowSize === 30 ? 'is-active' : ''}`}
            data-testid="artifact-series-range-30"
            aria-pressed={windowSize === 30}
            onClick={() => setWindowSize(30)}
          >
            {tt.range30Label}
          </button>
        </div>

        <div className="artifact-series-segmented" role="group">
          <button
            type="button"
            className={`artifact-series-seg-btn ${chartVariant === 'area' ? 'is-active' : ''}`}
            data-testid="artifact-series-variant-area"
            aria-pressed={chartVariant === 'area'}
            onClick={() => setChartVariant('area')}
          >
            {tt.chartLineLabel}
          </button>
          <button
            type="button"
            className={`artifact-series-seg-btn ${chartVariant === 'bar' ? 'is-active' : ''}`}
            data-testid="artifact-series-variant-bar"
            aria-pressed={chartVariant === 'bar'}
            onClick={() => setChartVariant('bar')}
          >
            {tt.chartBarLabel}
          </button>
        </div>

        {data && (
          <span className="artifact-series-meta-count" data-testid="artifact-series-total-count">
            {tt.periodsCount(data.totalSnapshots)}
          </span>
        )}
      </div>

      {loading && !data && (
        <div className="artifact-series-empty" data-testid="artifact-series-loading">
          {tt.loadingLabel}
        </div>
      )}

      {error && !data && (
        <div className="artifact-series-error" data-testid="artifact-series-error">
          <strong>{tt.errorSummary}</strong>
          <span>{tt.errorSuggestion}</span>
        </div>
      )}

      {data && trends.length > 0 && (
        <div className="artifact-series-metric-grid">
          {trends.map((trend) => (
            <MetricTrendCard
              key={trend.key}
              trend={trend}
              chartVariant={chartVariant}
              selectedSeq={activeSnapshot?.seq ?? null}
              locale={resolvedLocale}
              onSelectSeq={setSelectedSeq}
            />
          ))}
        </div>
      )}

      {data && trends.length === 0 && (
        <div className="artifact-series-empty" data-testid="artifact-series-no-metrics">
          {tt.emptyMetricsLabel}
        </div>
      )}

      {snapshots.length > 0 && (
        <div
          className="artifact-series-timeline-strip"
          data-testid="artifact-series-timeline-strip"
        >
          {snapshots.map((snap) => {
            const isSelected = snap.seq === activeSnapshot?.seq;
            return (
              <button
                key={snap.seq}
                type="button"
                className={`artifact-series-period-chip ${isSelected ? 'is-selected' : ''}`}
                data-testid="artifact-series-period-chip"
                data-seq={snap.seq}
                aria-pressed={isSelected}
                onClick={() => setSelectedSeq(snap.seq)}
              >
                {formatSeriesDateShort(snap.recordedAt, resolvedLocale)} · v{snap.version}
              </button>
            );
          })}
        </div>
      )}

      {activeSnapshot && (
        <div
          className="artifact-series-snapshot-box"
          data-testid="artifact-series-snapshot-detail"
          data-seq={activeSnapshot.seq}
        >
          <div className="artifact-series-snapshot-head">
            <div className="artifact-series-snapshot-title-row">
              <span className="artifact-version-pill">
                {tt.snapshotVersionLabel(activeSnapshot.version)}
              </span>
              <span className="artifact-series-snapshot-title" title={activeSnapshot.title}>
                {activeSnapshot.title}
              </span>
            </div>
            <span>{formatSeriesDateTime(activeSnapshot.recordedAt, resolvedLocale)}</span>
          </div>
          <p className="artifact-series-snapshot-summary" data-testid="artifact-series-snapshot-summary">
            {activeSnapshot.summary || tt.snapshotNoSummary}
          </p>
          {(activeSnapshot.metrics ?? []).length > 0 && (
            <div className="artifact-series-snapshot-metrics">
              {(activeSnapshot.metrics ?? []).map((m) => (
                <span key={m.key} className="artifact-series-snapshot-metric-pill">
                  <span>{m.label}</span>
                  <strong>{formatSeriesValue(m.value, m.unit)}</strong>
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
