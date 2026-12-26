import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  RichFlowBlock,
  RichSketchBlock,
  RichSketchStyle,
  WidgetPermissions,
} from '@contracts';
import { useI18n } from '@shared/i18n';
import { MarkdownBlockView, SchemaBlockList } from './SchemaBlockList';
import {
  coerceRichBlocks,
  resolveRichInkStyle,
  resolveRichSurfaceMode,
  resolveSemanticTone,
  sanitizeOverrideColor,
  toggleChecklistItemInState,
  type BlockPath,
  type RichReplayMotionSignal,
} from './schemaBlocks';
import type { SchemaBlockCommentTarget } from './schemaBlockComment';
import './schema-card.css';
import './schema-whiteboard.css';

export { MarkdownBlockView, SchemaBlockList };

interface LegacyMetricRow {
  label: string;
  value: string;
  tone?: string;
}

interface LegacyFeedItem {
  title: string;
  detail?: string;
  level?: string;
  time?: string;
}

interface SchemaCardProps {
  title: string;
  state: Record<string, unknown>;
  permissions?: WidgetPermissions;
  hideDefaultBadge?: boolean;
  replayMotion?: RichReplayMotionSignal | null;
  inkStyle?: RichSketchStyle;
  onInkStyleChange?: (style: RichSketchStyle) => void;
  onExportSketchVideo?: (block: RichSketchBlock, style: RichSketchStyle) => void;
  onExportFlowVideo?: (block: RichFlowBlock, style: RichSketchStyle) => void;
  isExportingVideo?: boolean;
  onRequestBlockComment?: (target: SchemaBlockCommentTarget, anchorEl: HTMLElement) => void;
  blockCommentLabel?: string;
  onStateChange?: (nextState: Record<string, unknown>) => void;
}

type CssVarStyle = React.CSSProperties & Record<`--${string}`, string>;

const EMPTY_PERMISSIONS: WidgetPermissions = { network: [] };

export const SchemaCard: React.FC<SchemaCardProps> = React.memo(function SchemaCard({
  title,
  state,
  permissions = EMPTY_PERMISSIONS,
  hideDefaultBadge = false,
  replayMotion = null,
  inkStyle: controlledInkStyle,
  onInkStyleChange,
  onExportSketchVideo,
  onExportFlowVideo,
  isExportingVideo = false,
  onRequestBlockComment,
  blockCommentLabel,
  onStateChange,
}) {
  const { t } = useI18n();
  const [uncontrolledState, setUncontrolledState] = useState<Record<string, unknown>>(state);

  useEffect(() => {
    setUncontrolledState(state);
  }, [state]);

  const effectiveState = onStateChange ? state : uncontrolledState;
  const surfaceMode = useMemo(() => resolveRichSurfaceMode(effectiveState), [effectiveState]);
  const derivedInkStyle = useMemo(() => resolveRichInkStyle(effectiveState), [effectiveState]);
  const [localInkStyle, setLocalInkStyle] = useState<RichSketchStyle>(derivedInkStyle);

  useEffect(() => {
    setLocalInkStyle(derivedInkStyle);
  }, [derivedInkStyle]);

  const activeInkStyle = controlledInkStyle ?? localInkStyle;

  const handleChangeInkStyle = useCallback(
    (nextStyle: RichSketchStyle) => {
      setLocalInkStyle(nextStyle);
      onInkStyleChange?.(nextStyle);
      if (onStateChange) {
        onStateChange({ ...effectiveState, inkStyle: nextStyle });
      } else {
        setUncontrolledState((prev) => ({ ...prev, inkStyle: nextStyle }));
      }
    },
    [effectiveState, onInkStyleChange, onStateChange],
  );

  const handleToggleChecklist = useCallback(
    (blockPath: BlockPath, itemIndex: number) => {
      const nextState = toggleChecklistItemInState(effectiveState, blockPath, itemIndex);
      if (nextState === effectiveState) return;
      if (onStateChange) {
        onStateChange(nextState);
      } else {
        setUncontrolledState(nextState);
      }
    },
    [effectiveState, onStateChange],
  );

  const displayTitle = typeof effectiveState.title === 'string' ? effectiveState.title : title;
  const subtitle = typeof effectiveState.subtitle === 'string' ? effectiveState.subtitle : null;
  const hasExplicitBadge = typeof effectiveState.badge === 'string';
  const badge = hasExplicitBadge
    ? (effectiveState.badge as string)
    : hideDefaultBadge
      ? null
      : 'ready';
  const badgeTone = resolveSemanticTone(
    effectiveState.badgeTone ?? (hasExplicitBadge && badge ? badge : 'muted'),
    'muted',
  );
  const footer = typeof effectiveState.footer === 'string' ? effectiveState.footer : null;

  const rawBlocks = useMemo(
    () => coerceRichBlocks(effectiveState.blocks),
    [effectiveState.blocks],
  );

  const rawMetrics = Array.isArray(effectiveState.metrics)
    ? effectiveState.metrics.filter(
        (m): m is LegacyMetricRow =>
          Boolean(m) &&
          typeof m === 'object' &&
          typeof (m as LegacyMetricRow).label === 'string' &&
          typeof (m as LegacyMetricRow).value === 'string',
      )
    : [];

  const rawItems = Array.isArray(effectiveState.items)
    ? effectiveState.items.filter(
        (item): item is LegacyFeedItem =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as LegacyFeedItem).title === 'string',
      )
    : [];

  const overrideBg = sanitizeOverrideColor(effectiveState.overrideBg);
  const overrideAccent = sanitizeOverrideColor(effectiveState.overrideAccent);
  const overrideBorder = sanitizeOverrideColor(effectiveState.overrideBorder);
  const overrideText = sanitizeOverrideColor(effectiveState.overrideText);

  const styleVars: CssVarStyle = {};
  if (overrideBg) styleVars['--ph-card-bg'] = overrideBg;
  if (overrideAccent) styleVars['--ph-card-accent'] = overrideAccent;
  if (overrideBorder) styleVars['--ph-card-border'] = overrideBorder;
  if (overrideText) styleVars['--ph-card-text'] = overrideText;

  const hasContent = rawBlocks.length > 0 || rawMetrics.length > 0 || rawItems.length > 0;

  return (
    <div
      className={[
        'schema-card',
        overrideBorder ? 'has-override-border' : '',
        surfaceMode === 'whiteboard' ? 'schema-surface-whiteboard' : 'schema-surface-card',
        surfaceMode === 'whiteboard' ? `schema-whiteboard-ink-${activeInkStyle}` : '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-rich-surface={surfaceMode}
      data-rich-ink-style={surfaceMode === 'whiteboard' ? activeInkStyle : undefined}
      style={styleVars}
    >
      <div className="schema-card-header">
        <div className="schema-card-heading">
          <span className="schema-card-title">{displayTitle}</span>
          {subtitle && <span className="schema-card-subtitle">{subtitle}</span>}
        </div>
        <div className="schema-card-header-actions">
          {surfaceMode === 'whiteboard' && (
            <div
              className="schema-whiteboard-ink-toggle"
              data-testid="whiteboard-ink-toggle"
              role="group"
              aria-label={t.cards.sketchStyleToggleAria}
            >
              <button
                type="button"
                className={`schema-whiteboard-ink-btn ${activeInkStyle === 'clean' ? 'is-active' : ''}`}
                data-testid="sketch-style-clean-btn"
                aria-pressed={activeInkStyle === 'clean'}
                onClick={() => handleChangeInkStyle('clean')}
              >
                {t.cards.sketchStyleClean}
              </button>
              <button
                type="button"
                className={`schema-whiteboard-ink-btn ${activeInkStyle === 'hand' ? 'is-active' : ''}`}
                data-testid="sketch-style-hand-btn"
                aria-pressed={activeInkStyle === 'hand'}
                onClick={() => handleChangeInkStyle('hand')}
              >
                {t.cards.sketchStyleHand}
              </button>
            </div>
          )}
          {badge !== null && (
            <span className={`schema-card-badge schema-tone-${badgeTone}`}>{badge}</span>
          )}
        </div>
      </div>

      <div className="schema-card-body">
        {!hasContent ? (
          <div className="schema-empty">{t.cards.waitingEvents}</div>
        ) : (
          <>
            {rawBlocks.length > 0 && (
              <SchemaBlockList
                blocks={rawBlocks}
                permissions={permissions}
                replayMotion={replayMotion}
                surfaceMode={surfaceMode}
                inkStyle={surfaceMode === 'whiteboard' ? activeInkStyle : undefined}
                onExportSketchVideo={onExportSketchVideo}
                onExportFlowVideo={onExportFlowVideo}
                isExportingVideo={isExportingVideo}
                onRequestBlockComment={onRequestBlockComment}
                blockCommentLabel={blockCommentLabel}
                onToggleChecklist={handleToggleChecklist}
              />
            )}

            {rawMetrics.map((m, idx) => {
              const valTone = m.tone ? resolveSemanticTone(m.tone, 'accent') : null;
              return (
                <div key={`${m.label}-${idx}`} className="schema-metric-row">
                  <span className="schema-metric-label">{m.label}</span>
                  <span
                    className={`schema-metric-value ${valTone ? `schema-value-${valTone}` : ''}`}
                  >
                    {m.value}
                  </span>
                </div>
              );
            })}

            {rawItems.length > 0 && (
              <div className="schema-feed-list">
                {rawItems.map((item, idx) => {
                  const level = resolveSemanticTone(item.level ?? 'accent', 'accent');
                  return (
                    <div key={`${item.title}-${idx}`} className="schema-feed-item">
                      <span className={`schema-feed-dot schema-dot-${level}`} />
                      <span className="schema-feed-title" title={item.title}>
                        {item.title}
                      </span>
                      {(item.detail || item.time) && (
                        <span className="schema-feed-meta">
                          {item.detail}
                          {item.detail && item.time ? ' · ' : ''}
                          {item.time}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>

      {footer && <div className="schema-card-footer">{footer}</div>}
    </div>
  );
});
