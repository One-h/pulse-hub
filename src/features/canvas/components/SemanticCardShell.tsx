import React from 'react';
import type { SemanticCardSummaryModel, SemanticZoomLod } from '../engine/semanticZoom';
import { isInteractiveElement } from '../gestures/cardDrag';
import { useI18n } from '@shared/i18n';
import './canvas-semantic-zoom.css';

export interface SemanticCardShellProps {
  cardId: string;
  lod: Exclude<SemanticZoomLod, 'detail'>;
  scale?: number;
  width: number;
  height: number;
  model: SemanticCardSummaryModel;
  onDragStart: (e: React.PointerEvent<HTMLDivElement>) => void;
  onDiveIn: () => void;
}

const DefaultCardGlyph: React.FC = () => (
  <svg width={24} height={24} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path
      d="M3.5 12h4l2.3-5 4.2 10 2.5-5h4"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

type SemanticCssStyle = React.CSSProperties & Record<`--${string}`, string>;

export const SemanticCardShell: React.FC<SemanticCardShellProps> = React.memo(
  function SemanticCardShell({
    cardId,
    lod,
    scale,
    width,
    height,
    model,
    onDragStart,
    onDiveIn,
  }) {
    const { t } = useI18n();
    const sz = t.semanticZoom;

    const cssVars: SemanticCssStyle = {
      width,
      height,
      '--ph-sz-card-h': `${height}px`,
      ...(scale !== undefined && Number.isFinite(scale) && scale > 0
        ? { '--ph-sz-scale': String(scale) }
        : {}),
    };

    const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (isInteractiveElement(e.target)) {
        return;
      }
      onDragStart(e);
    };

    const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
      if (isInteractiveElement(e.target)) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      onDiveIn();
    };

    if (lod === 'overview') {
      return (
        <div
          className="semantic-card-shell semantic-card-shell--overview"
          data-testid="semantic-card-shell"
          data-semantic-card-id={cardId}
          data-semantic-lod="overview"
          title={`${model.title} · ${sz.doubleClickHint}`}
          style={cssVars}
          onPointerDown={handlePointerDown}
          onDoubleClick={handleDoubleClick}
        >
          <div className="semantic-overview-row">
            <span className="semantic-overview-icon" aria-hidden="true">
              {model.icon ?? <DefaultCardGlyph />}
            </span>
            <h3 className="semantic-overview-title" data-testid="semantic-card-title">
              {model.title}
            </h3>
          </div>
        </div>
      );
    }

    return (
      <div
        className="semantic-card-shell semantic-card-shell--summary"
        data-testid="semantic-card-shell"
        data-semantic-card-id={cardId}
        data-semantic-lod="summary"
        style={cssVars}
        onPointerDown={handlePointerDown}
        onDoubleClick={handleDoubleClick}
      >
        <div className="semantic-summary-header">
          <div className="semantic-summary-title-group">
            <span className="semantic-summary-icon" aria-hidden="true">
              {model.icon ?? <DefaultCardGlyph />}
            </span>
            <h3
              className="semantic-summary-title"
              data-testid="semantic-card-title"
              title={model.title}
            >
              {model.title}
            </h3>
          </div>

          <div className="semantic-summary-header-right" onPointerDown={(e) => e.stopPropagation()}>
            {model.badgeLabel && (
              <span className="semantic-summary-badge" data-testid="semantic-summary-badge">
                {model.badgeLabel}
              </span>
            )}
            <button
              type="button"
              className="semantic-dive-in-btn"
              data-testid="semantic-dive-in-btn"
              title={sz.diveInBtnTitle}
              aria-label={sz.diveInBtnAria(model.title)}
              onClick={(e) => {
                e.stopPropagation();
                onDiveIn();
              }}
            >
              <svg
                width={16}
                height={16}
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden="true"
              >
                <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.5" />
                <path
                  d="M10.4 10.4 13.5 13.5M7 5v4M5 7h4"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </div>
        </div>

        <div className="semantic-summary-body" data-testid="semantic-summary-body">
          {model.primaryMetricValue && (
            <div className="semantic-summary-metric-row">
              <span className="semantic-summary-metric-value" data-testid="semantic-summary-metric">
                {model.primaryMetricValue}
              </span>
              {model.primaryMetricLabel && (
                <span className="semantic-summary-metric-label">{model.primaryMetricLabel}</span>
              )}
            </div>
          )}
          <p
            className={`semantic-summary-text ${
              model.primaryMetricValue ? 'semantic-summary-text--compact' : ''
            }`}
            data-testid="semantic-summary-text"
          >
            {model.summaryText}
          </p>
        </div>

        {(model.metaText || model.secondaryBadgeLabel) && (
          <div className="semantic-summary-footer">
            <span className="semantic-summary-meta">{model.metaText ?? ''}</span>
            {model.secondaryBadgeLabel && (
              <span className="semantic-summary-secondary-pill">{model.secondaryBadgeLabel}</span>
            )}
          </div>
        )}
      </div>
    );
  },
);
