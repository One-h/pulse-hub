import React from 'react';
import {
  computeSemanticZoomCompensation,
  type SemanticCardSummaryModel,
  type SemanticIconKind,
  type SemanticZoomLod,
} from '../canvas-runtime/semanticZoom';
import { isInteractiveElement } from '../hooks/canvas-gestures/cardDrag';
import { useI18n } from '../i18n';
import '../styles/canvas-semantic-zoom.css';

export interface SemanticCardShellProps {
  cardId: string;
  lod: Exclude<SemanticZoomLod, 'detail'>;
  scale: number;
  width: number;
  height: number;
  model: SemanticCardSummaryModel;
  onDragStart: (e: React.PointerEvent<HTMLDivElement>) => void;
  onDiveIn: () => void;
}

const SemanticGlyph: React.FC<{ kind: SemanticIconKind; sizePx: number }> = ({ kind, sizePx }) => {
  const size = Math.max(14, Math.round(sizePx));
  switch (kind) {
    case 'acp-running':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M12 3.5l1.9 4.7 4.7 1.9-4.7 1.9-1.9 4.7-1.9-4.7-4.7-1.9 4.7-1.9L12 3.5Z"
            fill="currentColor"
          />
          <circle cx="18.5" cy="18.5" r="2.2" fill="currentColor" opacity="0.75" />
        </svg>
      );
    case 'acp-waiting':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="2.1" />
          <path
            d="M12 7.5v4.8l3.2 2"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'acp-error':
    case 'widget-alert':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M12 3.5 21 19.5H3L12 3.5Z"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinejoin="round"
          />
          <path d="M12 10v4.2" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
          <circle cx="12" cy="16.8" r="1.1" fill="currentColor" />
        </svg>
      );
    case 'acp-unread':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="2.1" />
          <path
            d="m8.2 12.2 2.6 2.6 5-5.2"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'acp-idle':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M5 6.5A2.5 2.5 0 0 1 7.5 4h9A2.5 2.5 0 0 1 19 6.5v7A2.5 2.5 0 0 1 16.5 16H10l-4.2 3.6c-.4.3-.8.1-.8-.4V6.5Z"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinejoin="round"
          />
          <circle cx="9.5" cy="10" r="1.2" fill="currentColor" />
          <circle cx="14.5" cy="10" r="1.2" fill="currentColor" />
        </svg>
      );
    case 'artifact-graph':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="6" cy="7" r="2.5" stroke="currentColor" strokeWidth="2" />
          <circle cx="18" cy="7" r="2.5" stroke="currentColor" strokeWidth="2" />
          <circle cx="12" cy="18" r="2.5" stroke="currentColor" strokeWidth="2" />
          <path
            d="M8.2 8.4 10.6 15.6M15.8 8.4 13.4 15.6M8.5 7h7"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'artifact-pr':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="7" cy="6.5" r="2.3" stroke="currentColor" strokeWidth="2" />
          <circle cx="7" cy="17.5" r="2.3" stroke="currentColor" strokeWidth="2" />
          <circle cx="17" cy="17.5" r="2.3" stroke="currentColor" strokeWidth="2" />
          <path
            d="M7 8.8v6.4M9.3 6.5h4.2a3.5 3.5 0 0 1 3.5 3.5v5.2"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'artifact-markdown':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="4.5" y="3.5" width="15" height="17" rx="2.5" stroke="currentColor" strokeWidth="2" />
          <path
            d="M8 9h8M8 13h8M8 17h5"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'artifact-html':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" stroke="currentColor" strokeWidth="2" />
          <path
            d="m9.5 10-2.5 2.5L9.5 15M14.5 10l2.5 2.5-2.5 2.5"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'artifact-rich':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" stroke="currentColor" strokeWidth="2" />
          <path
            d="M8 15v-3M12 15V9M16 15v-5"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'widget-monitor':
    default:
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M3.5 12h4l2.3-5 4.2 10 2.5-5h4"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
  }
};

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
    const comp = computeSemanticZoomCompensation(scale, lod, { width, height });

    const cssVars: SemanticCssStyle = {
      width,
      height,
      '--ph-sz-title-px': `${comp.titleFontPx}px`,
      '--ph-sz-summary-px': `${comp.summaryFontPx}px`,
      '--ph-sz-badge-px': `${comp.badgeFontPx}px`,
      '--ph-sz-metric-px': `${comp.metricFontPx}px`,
      '--ph-sz-icon-px': `${comp.iconPx}px`,
      '--ph-sz-pad': `${comp.paddingPx}px`,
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
              <SemanticGlyph kind={model.iconKind} sizePx={comp.iconPx} />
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
              <SemanticGlyph kind={model.iconKind} sizePx={comp.iconPx} />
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
                width={Math.max(12, Math.round(comp.iconPx * 0.68))}
                height={Math.max(12, Math.round(comp.iconPx * 0.68))}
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
