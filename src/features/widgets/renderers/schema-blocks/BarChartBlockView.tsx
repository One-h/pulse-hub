import React, { useMemo } from 'react';
import type { RichBarChartBlock, RichTone } from '@contracts';
import { useI18n } from '@shared/i18n';
import { computeBarChartMetrics, formatBarChartNumber } from '../schemaBlocks';
import '../schema-rich-blocks-viz.css';

function toneToCssColor(tone: RichTone): string {
  switch (tone) {
    case 'success':
      return 'var(--ph-success)';
    case 'warning':
      return 'var(--ph-warning)';
    case 'danger':
      return 'var(--ph-danger)';
    case 'muted':
      return 'var(--ph-text-muted)';
    case 'accent':
    default:
      return 'var(--ph-card-accent, var(--ph-accent))';
  }
}

function clampPct(value: number, max: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0 || value <= 0) {
    return 0;
  }
  return Math.min(100, Math.max(0, (value / max) * 100));
}

export const BarChartBlockView: React.FC<{ block: RichBarChartBlock }> = ({ block }) => {
  const { t } = useI18n();
  const normalized = useMemo(() => computeBarChartMetrics(block), [block]);

  const compareLegendLabel = useMemo(() => {
    const custom = normalized.items.find((item) => item.compareLabel)?.compareLabel;
    return custom ?? t.cards.barChartBaselineLabel;
  }, [normalized.items, t.cards.barChartBaselineLabel]);

  if (normalized.items.length === 0) {
    return (
      <div className="schema-bar-chart-block" data-testid="schema-bar-chart">
        {normalized.label && <div className="schema-block-caption">{normalized.label}</div>}
        <div className="schema-empty">{t.cards.barChartEmpty}</div>
      </div>
    );
  }

  return (
    <div
      className="schema-bar-chart-block"
      data-testid="schema-bar-chart"
      data-orientation={normalized.orientation}
      data-has-comparison={normalized.hasComparison ? 'true' : 'false'}
    >
      {(normalized.label || normalized.hasComparison) && (
        <div className="schema-bar-chart-header">
          {normalized.label ? (
            <span className="schema-block-caption" title={normalized.label}>
              {normalized.label}
            </span>
          ) : (
            <span />
          )}
          {normalized.hasComparison && (
            <div className="schema-bar-legend" aria-hidden="true">
              <span className="schema-bar-legend-item">
                <span className="schema-bar-legend-swatch is-compare" />
                <span>{compareLegendLabel}</span>
              </span>
              <span className="schema-bar-legend-item">
                <span className="schema-bar-legend-swatch is-primary" />
                <span>{t.cards.barChartCurrentLabel}</span>
              </span>
            </div>
          )}
        </div>
      )}

      {normalized.orientation === 'vertical' ? (
        <div className="schema-bar-vertical-scroll">
          <div
            className="schema-bar-vertical-grid"
            style={{
              gridTemplateColumns: `repeat(${normalized.items.length}, minmax(44px, 1fr))`,
            }}
            role="list"
            aria-label={normalized.label ?? 'Bar chart'}
          >
            {normalized.items.map((item, idx) => {
              const primaryPct = clampPct(item.value, normalized.max);
              const comparePct =
                item.compareValue !== undefined ? clampPct(item.compareValue, normalized.max) : null;
              const valueDisplay =
                item.valueLabel ?? formatBarChartNumber(item.value, normalized.unit);
              const compareDisplay =
                item.compareValue !== undefined
                  ? formatBarChartNumber(item.compareValue, normalized.unit)
                  : null;
              const tooltipParts = [
                item.label,
                compareDisplay !== null ? `${compareDisplay} → ${valueDisplay}` : valueDisplay,
                normalized.showDelta && item.deltaLabel ? item.deltaLabel : null,
                item.hint ?? null,
              ].filter(Boolean);

              return (
                <div
                  key={`${item.label}-${idx}`}
                  className="schema-bar-col"
                  role="listitem"
                  title={tooltipParts.join(' · ')}
                >
                  <div className="schema-bar-col-top">
                    <span className="schema-bar-col-value">{valueDisplay}</span>
                    {normalized.showDelta && item.deltaLabel && item.deltaTone && (
                      <span
                        className={`schema-bar-delta schema-tone-${item.deltaTone}`}
                        data-testid="schema-bar-delta"
                      >
                        {item.deltaLabel}
                      </span>
                    )}
                  </div>
                  <div className="schema-bar-col-plot">
                    {comparePct !== null && (
                      <div
                        className="schema-bar-col-bar is-compare"
                        style={{
                          height: `${comparePct > 0 ? Math.max(4, comparePct) : 0}%`,
                        }}
                      />
                    )}
                    <div
                      className="schema-bar-col-bar is-primary"
                      style={{
                        height: `${primaryPct > 0 ? Math.max(4, primaryPct) : 0}%`,
                        background: toneToCssColor(item.tone),
                      }}
                    />
                  </div>
                  <span className="schema-bar-col-label" title={item.label}>
                    {item.label}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div
          className="schema-bar-list"
          role="list"
          aria-label={normalized.label ?? 'Bar chart'}
        >
          {normalized.items.map((item, idx) => {
            const primaryPct = clampPct(item.value, normalized.max);
            const comparePct =
              item.compareValue !== undefined ? clampPct(item.compareValue, normalized.max) : null;
            const valueDisplay =
              item.valueLabel ?? formatBarChartNumber(item.value, normalized.unit);
            const compareDisplay =
              item.compareValue !== undefined
                ? formatBarChartNumber(item.compareValue, normalized.unit)
                : null;
            const tooltipParts = [
              item.label,
              compareDisplay !== null ? `${compareDisplay} → ${valueDisplay}` : valueDisplay,
              normalized.showDelta && item.deltaLabel ? item.deltaLabel : null,
              item.hint ?? null,
            ].filter(Boolean);

            return (
              <div
                key={`${item.label}-${idx}`}
                className="schema-bar-row"
                role="listitem"
                title={tooltipParts.join(' · ')}
              >
                <div className="schema-bar-row-meta">
                  <span className="schema-bar-label" title={item.label}>
                    {item.label}
                  </span>
                  <div className="schema-bar-row-numbers">
                    {compareDisplay !== null && (
                      <span className="schema-bar-compare-value">
                        {compareDisplay}
                        <span className="schema-bar-arrow" aria-hidden="true">
                          →
                        </span>
                      </span>
                    )}
                    <span
                      className={`schema-bar-value ${item.hasExplicitTone ? `schema-value-${item.tone}` : ''}`}
                    >
                      {valueDisplay}
                    </span>
                    {normalized.showDelta && item.deltaLabel && item.deltaTone && (
                      <span
                        className={`schema-bar-delta schema-tone-${item.deltaTone}`}
                        data-testid="schema-bar-delta"
                      >
                        {item.deltaLabel}
                      </span>
                    )}
                  </div>
                </div>

                {comparePct !== null ? (
                  <div className="schema-bar-track-pair">
                    <div className="schema-bar-track is-compare">
                      <div
                        className="schema-bar-fill is-compare"
                        style={{ width: `${comparePct}%` }}
                      />
                    </div>
                    <div className="schema-bar-track is-primary">
                      <div
                        className="schema-bar-fill is-primary"
                        style={{
                          width: `${primaryPct}%`,
                          background: toneToCssColor(item.tone),
                        }}
                      />
                    </div>
                  </div>
                ) : (
                  <div className="schema-bar-track">
                    <div
                      className="schema-bar-fill is-primary"
                      style={{
                        width: `${primaryPct}%`,
                        background: toneToCssColor(item.tone),
                      }}
                    />
                  </div>
                )}

                {item.hint && (
                  <div className="schema-bar-hint" title={item.hint}>
                    {item.hint}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
