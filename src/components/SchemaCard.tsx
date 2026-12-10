import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { WidgetPermissions } from '../generated/protocol';
import { useI18n } from '../i18n';
import { MarkdownBlockView, SchemaBlockList } from './SchemaBlockList';
import {
  normalizeTone,
  sanitizeOverrideColor,
  toggleChecklistItemInState,
  type BlockPath,
  type FeedItem,
  type MetricRow,
  type RichReplayMotionSignal,
  type SchemaBlock,
  type SketchBlock,
  type SketchStyle,
} from './schemaBlocks';

export type { SchemaTone, SchemaBlock } from './schemaBlocks';
export { MarkdownBlockView, SchemaBlockList };

interface SchemaCardProps {
  title: string;
  state: Record<string, unknown>;
  permissions?: WidgetPermissions;
  hideDefaultBadge?: boolean;
  replayMotion?: RichReplayMotionSignal | null;
  onExportSketchVideo?: (block: SketchBlock, style: SketchStyle) => void;
  isExportingVideo?: boolean;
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
  onExportSketchVideo,
  isExportingVideo = false,
  onStateChange,
}) {
  const { t } = useI18n();
  const [uncontrolledState, setUncontrolledState] = useState<Record<string, unknown>>(state);

  useEffect(() => {
    setUncontrolledState(state);
  }, [state]);

  const effectiveState = onStateChange ? state : uncontrolledState;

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
  const badgeTone = normalizeTone(
    effectiveState.badgeTone ?? (hasExplicitBadge && badge ? badge : 'muted'),
    'muted',
  );
  const footer = typeof effectiveState.footer === 'string' ? effectiveState.footer : null;

  const rawBlocks = useMemo(
    () => (Array.isArray(effectiveState.blocks) ? (effectiveState.blocks as SchemaBlock[]) : []),
    [effectiveState.blocks],
  );

  const rawMetrics = Array.isArray(effectiveState.metrics)
    ? effectiveState.metrics.filter(
        (m): m is MetricRow =>
          Boolean(m) &&
          typeof m === 'object' &&
          typeof (m as MetricRow).label === 'string' &&
          typeof (m as MetricRow).value === 'string',
      )
    : [];

  const rawItems = Array.isArray(effectiveState.items)
    ? effectiveState.items.filter(
        (item): item is FeedItem =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as FeedItem).title === 'string',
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
      className={`schema-card ${overrideBorder ? 'has-override-border' : ''}`}
      style={styleVars}
    >
      <div className="schema-card-header">
        <div className="schema-card-heading">
          <span className="schema-card-title">{displayTitle}</span>
          {subtitle && <span className="schema-card-subtitle">{subtitle}</span>}
        </div>
        {badge !== null && (
          <span className={`schema-card-badge schema-tone-${badgeTone}`}>{badge}</span>
        )}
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
                onExportSketchVideo={onExportSketchVideo}
                isExportingVideo={isExportingVideo}
                onToggleChecklist={handleToggleChecklist}
              />
            )}

            {rawMetrics.map((m, idx) => {
              const valTone = m.tone ? normalizeTone(m.tone, 'accent') : null;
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
                  const level = normalizeTone(item.level ?? 'accent', 'accent');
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
