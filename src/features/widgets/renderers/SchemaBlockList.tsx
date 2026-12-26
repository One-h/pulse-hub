import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  RichBarChartBlock,
  RichBlock,
  RichCalloutBlock,
  RichChecklistBlock,
  RichFlowBlock,
  RichGridBlock,
  RichImageBlock,
  RichKpiBlock,
  RichKpiItem,
  RichLogBlock,
  RichLogEntry,
  RichMarkdownBlock,
  RichMediaCompareBlock,
  RichProgressBlock,
  RichRowBlock,
  RichSketchBlock,
  RichSketchStyle,
  RichSparklineBlock,
  RichStatusGridBlock,
  RichStatusGridItem,
  RichTabItem,
  RichTableBlock,
  RichTableCellObject,
  RichTabsBlock,
  RichTimelineBlock,
  RichTone,
  WidgetPermissions,
} from '@contracts';
import { useI18n } from '@shared/i18n';
import { SafeInlineText, SafeMarkdownView } from '@shared/ui/MarkdownContent';
import {
  BarChartBlockView,
  FlowBlockView,
  MediaCompareBlockView,
  SketchBlockView,
  TimelineBlockView,
} from './schema-blocks';
import {
  formatLogEntriesForCopy,
  inferLogLevelFromMessage,
  resolveSemanticTone,
  resolveTableCellValue,
  toggleChecklistItemInState,
  unescapeDoubleEscapedNewlines,
  validateImageSource,
  type BlockPath,
  type RichReplayMotionSignal,
  type RichSurfaceMode,
} from './schemaBlocks';
import {
  buildGenericBlockCommentTarget,
  buildChecklistItemCommentTarget,
  buildKpiItemCommentTarget,
  buildTableRowCommentTarget,
  type SchemaBlockCommentTarget,
} from './schemaBlockComment';
import './schema-card.css';
import './schema-rich-blocks-viz.css';

const MAX_BLOCK_DEPTH = 6;
const EMPTY_PERMISSIONS: WidgetPermissions = { network: [] };

const INTERACTIVE_BLOCK_CONTROL_SELECTOR =
  'button, a, input, label, select, textarea, [role="tab"], [role="slider"], .schema-media-slider, .schema-media-gallery-item, .schema-checklist-item, .schema-flow-node, .schema-log-copy-btn';

export interface SchemaCompactOverflowLabels {
  moreRows?: (remaining: number) => string;
  moreEntries?: (remaining: number) => string;
}

export interface SchemaBlockListProps {
  blocks: RichBlock[];
  permissions?: WidgetPermissions;
  /** Compact embedded density (used inside Living Graph canvas nodes). */
  compact?: boolean;
  /** Optional row cap for tables when `compact` is true (default 6; 0 disables cap). */
  maxCompactTableRows?: number;
  /** Optional entry cap for logs when `compact` is true (default 6; 0 disables cap). */
  maxCompactLogEntries?: number;
  /** Optional localized overflow hint formatters for compact tables and logs. */
  compactOverflowLabels?: SchemaCompactOverflowLabels;
  /** Optional controlled checklist toggle handler; falls back to local interactive state when omitted. */
  onToggleChecklist?: (path: BlockPath, itemIndex: number) => void;
  /** Prevent interactive block controls (tabs, sliders, links, checkboxes) from bubbling to parent cards/nodes. */
  isolateInteractions?: boolean;
  /** Optional replay motion signal for forward step-by-step draw-in & block entrance transitions. */
  replayMotion?: RichReplayMotionSignal | null;
  /** Optional handler invoked when clicking the Video export button in a Sketch block toolbar. */
  onExportSketchVideo?: (block: RichSketchBlock, style: RichSketchStyle) => void;
  /** Optional handler invoked when clicking the Video export button in a Flow block toolbar. */
  onExportFlowVideo?: (block: RichFlowBlock, style: RichSketchStyle) => void;
  /** Whether a rich/sketch video export is currently in progress. */
  isExportingVideo?: boolean;
  /** Card-level surface mode (`card` | `whiteboard`). */
  surfaceMode?: RichSurfaceMode;
  /** Card-level whiteboard ink style override (`clean` | `hand`). */
  inkStyle?: RichSketchStyle;
  /** Optional opt-in handler for block-level inline comments (disabled when `compact` is true). */
  onRequestBlockComment?: (target: SchemaBlockCommentTarget, anchorEl: HTMLElement) => void;
  /** Localized tooltip / accessible label for block-level inline comment buttons. */
  blockCommentLabel?: string;
  className?: string;
}

function clampNumber(raw: unknown, min: number, max: number, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, raw));
}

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

function isObjectRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

interface RequestedTabSwitch {
  tabId: string;
  nonce: number;
}

export function collectAvailableTabs(
  blocks: RichBlock[],
  depth = 0,
  acc: Map<string, string> = new Map(),
): Map<string, string> {
  if (depth > MAX_BLOCK_DEPTH || !Array.isArray(blocks)) return acc;
  for (const block of blocks) {
    if (!isObjectRecord(block) || typeof block.type !== 'string') continue;
    if (block.type === 'tabs' && Array.isArray(block.tabs)) {
      for (const tab of block.tabs) {
        if (
          isObjectRecord(tab) &&
          typeof tab.id === 'string' &&
          tab.id.trim().length > 0 &&
          typeof tab.label === 'string'
        ) {
          if (!acc.has(tab.id)) {
            acc.set(tab.id, tab.label);
          }
          if (Array.isArray(tab.blocks)) {
            collectAvailableTabs(tab.blocks as RichBlock[], depth + 1, acc);
          }
        }
      }
    } else if (block.type === 'row' || block.type === 'grid') {
      const children = Array.isArray(block.children) ? (block.children as RichBlock[]) : [];
      collectAvailableTabs(children, depth + 1, acc);
    }
  }
  return acc;
}

export function isInteractiveSchemaBlockTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest(INTERACTIVE_BLOCK_CONTROL_SELECTOR));
}

const InlineCommentGlyph: React.FC = () => (
  <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M2.5 3.75A1.75 1.75 0 0 1 4.25 2h7.5a1.75 1.75 0 0 1 1.75 1.75v5.5A1.75 1.75 0 0 1 11.75 11H7.2L4 13.75V11h-.25A1.75 1.75 0 0 1 2 9.25V3.75h.5Z"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinejoin="round"
    />
  </svg>
);

const BlockCommentIconBtn: React.FC<{
  testId: string;
  label: string;
  className?: string;
  dataAttrs?: Record<string, string | number | undefined>;
  onTrigger: (anchorEl: HTMLElement) => void;
}> = ({ testId, label, className = '', dataAttrs, onTrigger }) => (
  <button
    type="button"
    className={`schema-inline-comment-btn ${className}`.trim()}
    data-testid={testId}
    title={label}
    aria-label={label}
    {...dataAttrs}
    onPointerDown={(e) => e.stopPropagation()}
    onClick={(e) => {
      e.preventDefault();
      e.stopPropagation();
      onTrigger(e.currentTarget);
    }}
  >
    <InlineCommentGlyph />
  </button>
);

const CalloutBlockView: React.FC<{ block: RichCalloutBlock }> = ({ block }) => {
  const title = typeof block.title === 'string' ? block.title.trim() : '';
  if (!title) return null;
  const detail =
    typeof block.detail === 'string' && block.detail.trim() ? block.detail.trim() : undefined;
  const badge =
    typeof block.badge === 'string' && block.badge.trim() ? block.badge.trim() : undefined;
  const tone: RichTone = block.tone ?? 'accent';

  return (
    <div
      className={`schema-callout-block schema-callout-tone-${tone}`}
      data-testid="schema-callout"
      data-tone={tone}
      role={tone === 'danger' || tone === 'warning' ? 'alert' : 'note'}
    >
      <div className="schema-callout-head">
        {badge && (
          <span
            className={`schema-callout-badge schema-tone-${tone}`}
            data-testid="schema-callout-badge"
          >
            {badge}
          </span>
        )}
        <span className="schema-callout-title" data-testid="schema-callout-title">
          {title}
        </span>
      </div>
      {detail && (
        <div className="schema-callout-detail" data-testid="schema-callout-detail">
          <SafeInlineText text={detail} variant="schema" breaks />
        </div>
      )}
    </div>
  );
};

const SingleKpiView: React.FC<{ item: RichKpiItem }> = ({ item }) => {
  const tone = item.tone ?? null;
  const deltaTone: RichTone | null = item.deltaTone
    ? item.deltaTone
    : item.delta
      ? item.delta.trim().startsWith('-')
        ? 'danger'
        : item.delta.trim().startsWith('+')
          ? 'success'
          : tone ?? 'accent'
      : null;

  return (
    <div className="schema-kpi-block" data-testid="schema-kpi-item">
      <div className="schema-kpi-top">
        <span className="schema-kpi-label" title={item.label}>
          {item.label}
        </span>
        {item.delta && deltaTone && (
          <span className={`schema-kpi-delta schema-tone-${deltaTone}`}>{item.delta}</span>
        )}
      </div>
      <div className="schema-kpi-value-row">
        <span className={`schema-kpi-value ${tone ? `schema-value-${tone}` : ''}`}>
          {String(item.value)}
        </span>
        {item.unit && <span className="schema-kpi-unit">{item.unit}</span>}
      </div>
      {item.hint && (
        <div className="schema-kpi-hint" title={item.hint}>
          {item.hint}
        </div>
      )}
    </div>
  );
};

const KpiBlockView: React.FC<{
  block: RichKpiBlock;
  blockPath: BlockPath;
  compact?: boolean;
  onRequestBlockComment?: (target: SchemaBlockCommentTarget, anchorEl: HTMLElement) => void;
  blockCommentLabel?: string;
}> = ({ block, blockPath, compact = false, onRequestBlockComment, blockCommentLabel }) => {
  if (Array.isArray(block.items) && block.items.length > 0) {
    const validItems = block.items.filter(
      (entry): entry is RichKpiItem =>
        Boolean(entry) &&
        typeof entry.label === 'string' &&
        (typeof entry.value === 'string' || typeof entry.value === 'number'),
    );
    if (validItems.length === 0) return null;
    const cols = Math.round(
      clampNumber(block.columns, 1, 4, Math.min(3, Math.max(1, validItems.length))),
    );
    const label =
      typeof block.label === 'string' && block.label.trim() ? block.label.trim() : undefined;
    const commentHandler = !compact ? onRequestBlockComment : undefined;
    return (
      <div className="schema-kpi-group" data-testid="schema-kpi-group">
        {label && <div className="schema-block-caption">{label}</div>}
        <div
          className="schema-grid-block schema-kpi-grid"
          data-testid="schema-kpi-grid"
          style={{
            gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
            gap: compact ? 5 : 8,
          }}
        >
          {validItems.map((item, idx) => (
            <div
              key={item.id ?? `${item.label}-${idx}`}
              className={`schema-layout-cell ${commentHandler ? 'schema-commentable-subitem' : ''}`}
            >
              <SingleKpiView item={item} />
              {commentHandler && (
                <BlockCommentIconBtn
                  testId="schema-kpi-comment-btn"
                  className="schema-inline-comment-btn--corner"
                  label={blockCommentLabel ?? 'Comment'}
                  dataAttrs={{ 'data-kpi-index': idx }}
                  onTrigger={(el) =>
                    commentHandler(buildKpiItemCommentTarget(item, blockPath, idx, label), el)
                  }
                />
              )}
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (
    typeof block.label === 'string' &&
    (typeof block.value === 'string' || typeof block.value === 'number')
  ) {
    return (
      <SingleKpiView
        item={{
          id: block.id,
          label: block.label,
          value: block.value,
          unit: block.unit,
          delta: block.delta,
          deltaTone: block.deltaTone,
          tone: block.tone,
          hint: block.hint,
        }}
      />
    );
  }

  return null;
};

const ProgressBlockView: React.FC<{ block: RichProgressBlock }> = ({ block }) => {
  const maxVal =
    typeof block.max === 'number' && Number.isFinite(block.max) && block.max > 0 ? block.max : 100;
  const rawVal = typeof block.value === 'number' && Number.isFinite(block.value) ? block.value : 0;
  const pct = Math.max(0, Math.min(100, (rawVal / maxVal) * 100));
  const tone: RichTone =
    block.tone ?? (pct >= 90 ? 'danger' : pct >= 75 ? 'warning' : 'accent');

  const rightTextParts: string[] = [];
  const detailText =
    typeof block.detail === 'string'
      ? block.detail
      : typeof block.valueLabel === 'string'
        ? block.valueLabel
        : '';
  if (detailText) rightTextParts.push(detailText);
  if (block.showPercent !== false) {
    rightTextParts.push(`${Math.round(pct)}%`);
  }

  return (
    <div className="schema-progress-block">
      <div className="schema-progress-header">
        <span className="schema-progress-label" title={block.label}>
          {block.label}
        </span>
        {rightTextParts.length > 0 && (
          <span
            className={`schema-progress-meta ${tone !== 'accent' ? `schema-value-${tone}` : ''}`}
          >
            {rightTextParts.join(' · ')}
          </span>
        )}
      </div>
      <div
        className="schema-progress-track"
        role="progressbar"
        aria-label={block.label}
        aria-valuemin={0}
        aria-valuemax={maxVal}
        aria-valuenow={rawVal}
      >
        <div
          className="schema-progress-fill"
          style={{
            width: `${pct}%`,
            background: toneToCssColor(tone),
          }}
        />
      </div>
    </div>
  );
};

const SparklineBlockView: React.FC<{ block: RichSparklineBlock; compact?: boolean }> = ({
  block,
  compact = false,
}) => {
  const values = Array.isArray(block.values)
    ? block.values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    : [];
  const variant = block.variant === 'line' || block.variant === 'bar' ? block.variant : 'area';
  const tone: RichTone = block.tone ?? 'accent';
  const strokeColor = toneToCssColor(tone);
  const rawHeight = Math.round(clampNumber(block.height, 24, 96, compact ? 32 : 42));
  const svgHeight = compact ? Math.min(rawHeight, 36) : rawHeight;
  const svgWidth = 200;
  const padY = 4;

  const summaryValue =
    block.valueLabel ?? (values.length > 0 ? String(values[values.length - 1]) : undefined);

  const computed = useMemo(() => {
    if (values.length === 0) return null;
    const rawMin =
      typeof block.min === 'number' && Number.isFinite(block.min) ? block.min : Math.min(...values);
    const rawMax =
      typeof block.max === 'number' && Number.isFinite(block.max) ? block.max : Math.max(...values);
    const span = rawMax - rawMin;
    const plotH = Math.max(8, svgHeight - padY * 2);

    const points = values.map((v, idx) => {
      const x = values.length === 1 ? svgWidth / 2 : (idx / (values.length - 1)) * svgWidth;
      const norm = span === 0 ? 0.5 : (v - rawMin) / span;
      const y = padY + plotH - Math.max(0, Math.min(1, norm)) * plotH;
      return { x, y, v, norm };
    });

    return { points, rawMin, rawMax, span, plotH };
  }, [values, block.min, block.max, svgHeight]);

  return (
    <div className="schema-sparkline-block">
      {(block.label || summaryValue) && (
        <div className="schema-sparkline-header">
          <span className="schema-sparkline-label">{block.label ?? 'Trend'}</span>
          {summaryValue && (
            <span className={`schema-sparkline-value schema-value-${tone}`}>{summaryValue}</span>
          )}
        </div>
      )}
      {!computed ? (
        <div className="schema-empty">No telemetry points</div>
      ) : (
        <svg
          className="schema-sparkline-svg"
          viewBox={`0 0 ${svgWidth} ${svgHeight}`}
          style={{ height: svgHeight }}
          preserveAspectRatio="none"
          role="img"
          aria-label={block.label ?? 'Sparkline chart'}
        >
          {variant === 'bar' ? (
            computed.points.map((pt, idx) => {
              const step = svgWidth / Math.max(1, computed.points.length);
              const barW = Math.max(2, step * 0.68);
              const x = idx * step + (step - barW) / 2;
              const barH = Math.max(2, pt.norm * computed.plotH);
              const y = svgHeight - padY - barH;
              return (
                <rect
                  key={idx}
                  x={x.toFixed(2)}
                  y={y.toFixed(2)}
                  width={barW.toFixed(2)}
                  height={barH.toFixed(2)}
                  rx={1.5}
                  fill={strokeColor}
                  fillOpacity={idx === computed.points.length - 1 ? 0.95 : 0.58}
                />
              );
            })
          ) : computed.points.length === 1 ? (
            <>
              <line
                x1={0}
                y1={computed.points[0].y}
                x2={svgWidth}
                y2={computed.points[0].y}
                stroke={strokeColor}
                strokeOpacity={0.35}
                strokeWidth={1.5}
                vectorEffect="non-scaling-stroke"
              />
              <circle
                cx={computed.points[0].x}
                cy={computed.points[0].y}
                r={3}
                fill={strokeColor}
              />
            </>
          ) : (
            <>
              {variant === 'area' && (
                <polygon
                  points={`0,${svgHeight - padY} ${computed.points
                    .map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`)
                    .join(' ')} ${svgWidth},${svgHeight - padY}`}
                  fill={strokeColor}
                  fillOpacity={0.16}
                />
              )}
              <polyline
                fill="none"
                stroke={strokeColor}
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
                points={computed.points.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ')}
              />
              <circle
                cx={computed.points[computed.points.length - 1].x}
                cy={computed.points[computed.points.length - 1].y}
                r={2.5}
                fill={strokeColor}
              />
            </>
          )}
        </svg>
      )}
    </div>
  );
};

const StatusGridBlockView: React.FC<{ block: RichStatusGridBlock }> = ({ block }) => {
  const cols = Math.round(clampNumber(block.columns, 1, 4, 2));
  const items = Array.isArray(block.items)
    ? block.items.filter(
        (item): item is RichStatusGridItem => isObjectRecord(item) && typeof item.label === 'string',
      )
    : [];

  return (
    <div className="schema-status-grid-block">
      {block.label && <div className="schema-block-caption">{block.label}</div>}
      <div
        className="schema-status-grid"
        style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
      >
        {items.map((item, idx) => {
          const tone = resolveSemanticTone(item.status ?? 'muted', 'muted');
          const tooltip = [item.label, item.detail, item.status].filter(Boolean).join(' · ');
          return (
            <div key={`${item.label}-${idx}`} className="schema-status-cell" title={tooltip}>
              <span className={`schema-feed-dot schema-dot-${tone}`} />
              <span className="schema-status-name">{item.label}</span>
              {item.detail && <span className="schema-status-detail">{item.detail}</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
};

export const MarkdownBlockView: React.FC<{ block: RichMarkdownBlock }> = ({ block }) => (
  <SafeMarkdownView
    content={typeof block.content === 'string' ? block.content : ''}
    variant="schema"
  />
);

function isTableCellObject(val: unknown): val is RichTableCellObject {
  return isObjectRecord(val) && 'text' in val;
}

const TableBlockView: React.FC<{
  block: RichTableBlock;
  blockPath: BlockPath;
  compact?: boolean;
  maxCompactRows?: number;
  overflowLabel?: (remaining: number) => string;
  onRequestBlockComment?: (target: SchemaBlockCommentTarget, anchorEl: HTMLElement) => void;
  blockCommentLabel?: string;
}> = ({
  block,
  blockPath,
  compact = false,
  maxCompactRows = 6,
  overflowLabel,
  onRequestBlockComment,
  blockCommentLabel,
}) => {
  const { t } = useI18n();
  const columns = Array.isArray(block.columns) ? block.columns : [];
  const allRows = Array.isArray(block.rows) ? block.rows : [];
  const shouldTruncate = compact && maxCompactRows > 0 && allRows.length > maxCompactRows;
  const visibleRows = shouldTruncate ? allRows.slice(0, maxCompactRows) : allRows;
  const hiddenRowCount = allRows.length - visibleRows.length;
  const commentHandler = !compact ? onRequestBlockComment : undefined;

  if (columns.length === 0) {
    return <div className="schema-empty">{t.cards.tableEmpty}</div>;
  }

  return (
    <div className="schema-table-block">
      {block.label && <div className="schema-block-caption">{block.label}</div>}
      <div className="schema-table-scroll">
        <table className={`schema-table ${block.compact || compact ? 'schema-table-compact' : ''}`}>
          <thead>
            <tr>
              {columns.map((col, cIdx) => (
                <th
                  key={`${col.key}-${cIdx}`}
                  style={{
                    textAlign: col.align ?? 'left',
                    width: col.width ?? undefined,
                  }}
                >
                  {col.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((row, rIdx) => (
              <tr
                key={rIdx}
                className={commentHandler ? 'schema-table-row-commentable' : undefined}
                data-row-index={rIdx}
              >
                {columns.map((col, cIdx) => {
                  const rawCell = resolveTableCellValue(row, col, cIdx);
                  const isLastCol = cIdx === columns.length - 1;

                  let text = '—';
                  let tone: RichTone | null = null;
                  let asBadge = false;

                  if (isTableCellObject(rawCell)) {
                    text = unescapeDoubleEscapedNewlines(String(rawCell.text ?? '—'));
                    tone = rawCell.tone ?? null;
                    asBadge = Boolean(rawCell.badge);
                  } else if (rawCell !== undefined && rawCell !== null) {
                    text = unescapeDoubleEscapedNewlines(String(rawCell));
                  }

                  const isMultiline = !asBadge && text.includes('\n');

                  return (
                    <td
                      key={`${col.key}-${cIdx}`}
                      className={
                        [
                          isMultiline ? 'schema-table-cell-multiline' : '',
                          isLastCol && commentHandler ? 'schema-table-last-cell-commentable' : '',
                        ]
                          .filter(Boolean)
                          .join(' ') || undefined
                      }
                      style={{ textAlign: col.align ?? 'left' }}
                      title={text}
                    >
                      {asBadge && tone ? (
                        <span className={`schema-table-badge schema-tone-${tone}`}>{text}</span>
                      ) : (
                        <span
                          className={`schema-table-cell-text ${tone ? `schema-value-${tone}` : ''}`}
                        >
                          {text}
                        </span>
                      )}
                      {isLastCol && commentHandler && (
                        <BlockCommentIconBtn
                          testId="schema-table-row-comment-btn"
                          className="schema-inline-comment-btn--row"
                          label={blockCommentLabel ?? 'Comment'}
                          dataAttrs={{ 'data-row-index': rIdx }}
                          onTrigger={(el) =>
                            commentHandler(buildTableRowCommentTarget(block, blockPath, rIdx), el)
                          }
                        />
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {hiddenRowCount > 0 && (
        <div className="schema-compact-overflow-hint" data-testid="schema-compact-overflow-hint">
          {overflowLabel ? overflowLabel(hiddenRowCount) : `+${hiddenRowCount}`}
        </div>
      )}
    </div>
  );
};

const LogBlockView: React.FC<{
  block: RichLogBlock;
  compact?: boolean;
  maxCompactEntries?: number;
  overflowLabel?: (remaining: number) => string;
}> = ({ block, compact = false, maxCompactEntries = 6, overflowLabel }) => {
  const { t } = useI18n();
  const entries = useMemo(
    () => (Array.isArray(block.entries) ? block.entries : []),
    [block.entries],
  );
  const shouldTruncate = compact && maxCompactEntries > 0 && entries.length > maxCompactEntries;
  const visibleEntries = useMemo(
    () => (shouldTruncate ? entries.slice(-maxCompactEntries) : entries),
    [entries, shouldTruncate, maxCompactEntries],
  );
  const hiddenEntryCount = entries.length - visibleEntries.length;

  const listRef = useRef<HTMLDivElement | null>(null);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  const rawMaxHeight = Math.round(clampNumber(block.maxHeight, 60, 320, compact ? 92 : 140));
  const maxHeight = compact ? Math.min(rawMaxHeight, 96) : rawMaxHeight;
  const autoScroll = block.autoScroll !== false;

  useEffect(() => {
    if (!autoScroll || !listRef.current) return;
    listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [visibleEntries, autoScroll]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopy = async () => {
    const text = formatLogEntriesForCopy(entries);
    try {
      await navigator.clipboard?.writeText(text);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard unavailable in restricted context
    }
  };

  return (
    <div className="schema-log-block">
      <div className="schema-log-toolbar">
        <span className="schema-log-title">{block.label ?? t.cards.logsLabel}</span>
        <button
          type="button"
          className="schema-log-copy-btn"
          onClick={(e) => {
            e.stopPropagation();
            void handleCopy();
          }}
          title={t.cards.copyLogTitle}
        >
          {copied ? t.cards.copiedBadge : t.common.copy}
        </button>
      </div>
      <div ref={listRef} className="schema-log-stream" style={{ maxHeight }}>
        {hiddenEntryCount > 0 && (
          <div className="schema-compact-overflow-hint" data-testid="schema-compact-overflow-hint">
            {overflowLabel ? overflowLabel(hiddenEntryCount) : `+${hiddenEntryCount}`}
          </div>
        )}
        {visibleEntries.length === 0 ? (
          <div className="schema-empty">{t.cards.noLogLines}</div>
        ) : (
          visibleEntries.map((entry, idx) => {
            const parsed: Exclude<RichLogEntry, string> =
              typeof entry === 'string'
                ? { message: entry }
                : isObjectRecord(entry) && typeof entry.message === 'string'
                  ? entry
                  : { message: String(entry) };

            const tone = parsed.level
              ? resolveSemanticTone(parsed.level, 'muted')
              : inferLogLevelFromMessage(parsed.message);

            return (
              <div key={idx} className={`schema-log-line schema-log-tone-${tone}`}>
                {parsed.time && <span className="schema-log-time">{parsed.time}</span>}
                {parsed.level && (
                  <span className={`schema-log-level schema-value-${tone}`}>
                    [{parsed.level.toUpperCase()}]
                  </span>
                )}
                <span className="schema-log-msg">{parsed.message}</span>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};

const ImageBlockView: React.FC<{
  block: RichImageBlock;
  permissions: WidgetPermissions;
  compact?: boolean;
}> = ({ block, permissions, compact = false }) => {
  const { t } = useI18n();
  const check = useMemo(
    () => validateImageSource(block.src, permissions),
    [block.src, permissions],
  );
  const rawMaxHeight = Math.round(clampNumber(block.height, 40, 280, compact ? 96 : 128));
  const maxHeight = compact ? Math.min(rawMaxHeight, 116) : rawMaxHeight;
  const fit = block.fit === 'contain' ? 'contain' : 'cover';

  if (!check.ok) {
    return (
      <div className="schema-image-blocked" role="status">
        <span className="schema-image-blocked-badge">{t.cards.blockedImageBadge}</span>
        <span className="schema-image-blocked-reason">{check.reason}</span>
      </div>
    );
  }

  return (
    <figure className="schema-image-wrap">
      <img
        className="schema-image-el"
        src={check.src}
        alt={block.alt ?? block.caption ?? ''}
        style={{ maxHeight, objectFit: fit }}
        loading="lazy"
      />
      {block.caption && <figcaption className="schema-image-caption">{block.caption}</figcaption>}
    </figure>
  );
};

const ChecklistBlockView: React.FC<{
  block: RichChecklistBlock;
  blockPath: BlockPath;
  compact?: boolean;
  onToggle: (path: BlockPath, itemIndex: number) => void;
  onRequestBlockComment?: (target: SchemaBlockCommentTarget, anchorEl: HTMLElement) => void;
  blockCommentLabel?: string;
}> = ({ block, blockPath, compact = false, onToggle, onRequestBlockComment, blockCommentLabel }) => {
  const items = Array.isArray(block.items) ? block.items : [];
  const checkedCount = items.filter((item) => item.checked === true).length;
  const commentHandler = !compact ? onRequestBlockComment : undefined;

  return (
    <div className="schema-checklist-block">
      {(block.label || items.length > 0) && (
        <div className="schema-checklist-header">
          <span className="schema-block-caption">{block.label ?? 'Checklist'}</span>
          <span className="schema-checklist-count">
            {checkedCount}/{items.length}
          </span>
        </div>
      )}
      <div className="schema-checklist-list">
        {items.map((item, idx) => {
          const checked = item.checked === true;
          const tone = item.tone ?? null;
          return (
            <label
              key={item.id ?? `${item.label}-${idx}`}
              className={`schema-checklist-item ${checked ? 'is-checked' : ''} ${commentHandler ? 'schema-checklist-item-commentable' : ''}`.trim()}
              data-checklist-index={idx}
              onClick={(e) => e.stopPropagation()}
            >
              <input
                type="checkbox"
                className="schema-checklist-input"
                checked={checked}
                onChange={() => onToggle(blockPath, idx)}
              />
              <span className="schema-checklist-box" aria-hidden="true">
                {checked && (
                  <svg viewBox="0 0 12 12" className="schema-checklist-check-svg">
                    <polyline points="2.2,6.4 4.8,9 9.8,3.2" />
                  </svg>
                )}
              </span>
              <span className="schema-checklist-label">{item.label}</span>
              {item.meta && (
                <span className={`schema-checklist-meta ${tone ? `schema-value-${tone}` : ''}`}>
                  {item.meta}
                </span>
              )}
              {commentHandler && (
                <BlockCommentIconBtn
                  testId="schema-checklist-item-comment-btn"
                  className="schema-inline-comment-btn--inline"
                  label={blockCommentLabel ?? 'Comment'}
                  dataAttrs={{ 'data-item-index': idx }}
                  onTrigger={(el) =>
                    commentHandler(buildChecklistItemCommentTarget(block, blockPath, idx), el)
                  }
                />
              )}
            </label>
          );
        })}
      </div>
    </div>
  );
};

interface InternalBlockListProps {
  blocks: RichBlock[];
  basePath: BlockPath;
  depth: number;
  permissions: WidgetPermissions;
  compact: boolean;
  maxCompactTableRows: number;
  maxCompactLogEntries: number;
  compactOverflowLabels?: SchemaCompactOverflowLabels;
  onToggleChecklist: (path: BlockPath, itemIndex: number) => void;
  availableTabs: ReadonlyMap<string, string>;
  requestedTab: RequestedTabSwitch | null;
  onSelectTab: (tabId: string) => void;
  isolateInteractions: boolean;
  replayMotion?: RichReplayMotionSignal | null;
  enteringBlockIds: ReadonlySet<string>;
  onExportSketchVideo?: (block: RichSketchBlock, style: RichSketchStyle) => void;
  onExportFlowVideo?: (block: RichFlowBlock, style: RichSketchStyle) => void;
  isExportingVideo?: boolean;
  surfaceMode: RichSurfaceMode;
  inkStyle?: RichSketchStyle;
  onRequestBlockComment?: (target: SchemaBlockCommentTarget, anchorEl: HTMLElement) => void;
  blockCommentLabel?: string;
}

const TabsBlockView: React.FC<{
  block: RichTabsBlock;
  blockPath: BlockPath;
  depth: number;
  permissions: WidgetPermissions;
  compact: boolean;
  maxCompactTableRows: number;
  maxCompactLogEntries: number;
  compactOverflowLabels?: SchemaCompactOverflowLabels;
  onToggleChecklist: (path: BlockPath, itemIndex: number) => void;
  availableTabs: ReadonlyMap<string, string>;
  requestedTab: RequestedTabSwitch | null;
  onSelectTab: (tabId: string) => void;
  isolateInteractions: boolean;
  replayMotion?: RichReplayMotionSignal | null;
  enteringBlockIds: ReadonlySet<string>;
  onExportSketchVideo?: (block: RichSketchBlock, style: RichSketchStyle) => void;
  onExportFlowVideo?: (block: RichFlowBlock, style: RichSketchStyle) => void;
  isExportingVideo?: boolean;
  surfaceMode: RichSurfaceMode;
  inkStyle?: RichSketchStyle;
  onRequestBlockComment?: (target: SchemaBlockCommentTarget, anchorEl: HTMLElement) => void;
  blockCommentLabel?: string;
}> = ({
  block,
  blockPath,
  depth,
  permissions,
  compact,
  maxCompactTableRows,
  maxCompactLogEntries,
  compactOverflowLabels,
  onToggleChecklist,
  availableTabs,
  requestedTab,
  onSelectTab,
  isolateInteractions,
  replayMotion,
  enteringBlockIds,
  onExportSketchVideo,
  onExportFlowVideo,
  isExportingVideo,
  surfaceMode,
  inkStyle,
  onRequestBlockComment,
  blockCommentLabel,
}) => {
  const tabsRootRef = useRef<HTMLDivElement | null>(null);
  const validTabs = useMemo(
    () =>
      Array.isArray(block.tabs)
        ? block.tabs.filter(
            (t): t is RichTabItem =>
              isObjectRecord(t) &&
              typeof t.id === 'string' &&
              typeof t.label === 'string' &&
              Array.isArray(t.blocks),
          )
        : [],
    [block.tabs],
  );

  const initialTab = block.activeTab ?? block.defaultTab ?? validTabs[0]?.id ?? '';
  const [selectedId, setSelectedId] = useState<string>(initialTab);

  useEffect(() => {
    if (block.activeTab && validTabs.some((t) => t.id === block.activeTab)) {
      setSelectedId(block.activeTab);
    }
  }, [block.activeTab, validTabs]);

  useEffect(() => {
    if (requestedTab && validTabs.some((t) => t.id === requestedTab.tabId)) {
      setSelectedId(requestedTab.tabId);
      tabsRootRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    }
  }, [requestedTab, validTabs]);

  const currentTab = validTabs.find((t) => t.id === selectedId) ?? validTabs[0];
  if (!currentTab) {
    return <div className="schema-empty">No tabs configured</div>;
  }

  return (
    <div ref={tabsRootRef} className="schema-tabs-block">
      <div className="schema-tabs-bar" role="tablist" aria-label={block.id ?? 'Card views'}>
        {validTabs.map((tab) => {
          const isActive = tab.id === currentTab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              data-tab-id={tab.id}
              className={`schema-tab-btn ${isActive ? 'active' : ''}`}
              onPointerDown={isolateInteractions ? (e) => e.stopPropagation() : undefined}
              onClick={(e) => {
                if (isolateInteractions) e.stopPropagation();
                setSelectedId(tab.id);
              }}
            >
              <span>{tab.label}</span>
              {tab.badge && <span className="schema-tab-badge">{tab.badge}</span>}
            </button>
          );
        })}
      </div>
      <div
        className="schema-tabs-panel"
        role="tabpanel"
        aria-label={currentTab.label}
        data-active-tab-id={currentTab.id}
      >
        <InternalSchemaBlockList
          blocks={currentTab.blocks ?? []}
          basePath={[...blockPath, currentTab.id]}
          depth={depth + 1}
          permissions={permissions}
          compact={compact}
          maxCompactTableRows={maxCompactTableRows}
          maxCompactLogEntries={maxCompactLogEntries}
          compactOverflowLabels={compactOverflowLabels}
          onToggleChecklist={onToggleChecklist}
          availableTabs={availableTabs}
          requestedTab={requestedTab}
          onSelectTab={onSelectTab}
          isolateInteractions={isolateInteractions}
          replayMotion={replayMotion}
          enteringBlockIds={enteringBlockIds}
          onExportSketchVideo={onExportSketchVideo}
          onExportFlowVideo={onExportFlowVideo}
          isExportingVideo={isExportingVideo}
          surfaceMode={surfaceMode}
          inkStyle={inkStyle}
          onRequestBlockComment={onRequestBlockComment}
          blockCommentLabel={blockCommentLabel}
        />
      </div>
    </div>
  );
};

const UnknownBlockView: React.FC<{ block: RichBlock }> = ({ block }) => {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);

  const rawJson = useMemo(() => {
    try {
      return JSON.stringify(block, null, 2);
    } catch {
      return String(block);
    }
  }, [block]);

  const handleCopy = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      navigator.clipboard?.writeText(rawJson).catch(() => {});
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    },
    [rawJson],
  );

  const blockType =
    typeof block.type === 'string' && block.type.trim() ? block.type.trim() : 'unknown';

  return (
    <div
      className="schema-unknown-block"
      data-testid="schema-unknown-block"
      data-unknown-type={blockType}
    >
      <div className="schema-unknown-head">
        <div className="schema-unknown-copy">
          <span className="schema-unknown-title">{t.cards.unknownBlockTitle(blockType)}</span>
          <span className="schema-unknown-hint">{t.cards.unknownBlockHint}</span>
        </div>
        <button
          type="button"
          className="schema-unknown-copy-btn"
          data-testid="schema-unknown-copy-json"
          onClick={handleCopy}
        >
          {copied ? t.cards.copiedBadge : t.cards.unknownBlockCopyJson}
        </button>
      </div>
    </div>
  );
};

const SchemaBlockItem: React.FC<{
  block: RichBlock;
  blockPath: BlockPath;
  depth: number;
  permissions: WidgetPermissions;
  compact: boolean;
  maxCompactTableRows: number;
  maxCompactLogEntries: number;
  compactOverflowLabels?: SchemaCompactOverflowLabels;
  onToggleChecklist: (path: BlockPath, itemIndex: number) => void;
  availableTabs: ReadonlyMap<string, string>;
  requestedTab: RequestedTabSwitch | null;
  onSelectTab: (tabId: string) => void;
  isolateInteractions: boolean;
  replayMotion?: RichReplayMotionSignal | null;
  enteringBlockIds: ReadonlySet<string>;
  onExportSketchVideo?: (block: RichSketchBlock, style: RichSketchStyle) => void;
  onExportFlowVideo?: (block: RichFlowBlock, style: RichSketchStyle) => void;
  isExportingVideo?: boolean;
  surfaceMode: RichSurfaceMode;
  inkStyle?: RichSketchStyle;
  onRequestBlockComment?: (target: SchemaBlockCommentTarget, anchorEl: HTMLElement) => void;
  blockCommentLabel?: string;
}> = ({
  block,
  blockPath,
  depth,
  permissions,
  compact,
  maxCompactTableRows,
  maxCompactLogEntries,
  compactOverflowLabels,
  onToggleChecklist,
  availableTabs,
  requestedTab,
  onSelectTab,
  isolateInteractions,
  replayMotion,
  enteringBlockIds,
  onExportSketchVideo,
  onExportFlowVideo,
  isExportingVideo,
  surfaceMode,
  inkStyle,
  onRequestBlockComment,
  blockCommentLabel,
}) => {
  if (!isObjectRecord(block) || typeof block.type !== 'string') {
    return null;
  }
  if (depth > MAX_BLOCK_DEPTH) {
    return <div className="schema-empty">Max block nesting depth reached</div>;
  }

  const blockType = block.type as string;
  const blockId = typeof block.id === 'string' && block.id.trim() ? block.id.trim() : null;
  const isBlockEntering = Boolean(
    blockId &&
      blockType !== 'sketch' &&
      blockType !== 'flow' &&
      enteringBlockIds.has(blockId),
  );

  const renderInner = (): React.ReactNode => {
  switch (block.type) {
    case 'kpi':
      return (
        <KpiBlockView
          block={block as RichKpiBlock}
          blockPath={blockPath}
          compact={compact}
          onRequestBlockComment={onRequestBlockComment}
          blockCommentLabel={blockCommentLabel}
        />
      );
    case 'progress':
      return typeof block.label === 'string' ? (
        <ProgressBlockView block={block as unknown as RichProgressBlock} />
      ) : null;
    case 'sparkline':
      return <SparklineBlockView block={block as RichSparklineBlock} compact={compact} />;
    case 'status_grid':
      return <StatusGridBlockView block={block as RichStatusGridBlock} />;
    case 'markdown':
      return <MarkdownBlockView block={block as unknown as RichMarkdownBlock} />;
    case 'table':
      return (
        <TableBlockView
          block={block as RichTableBlock}
          blockPath={blockPath}
          compact={compact}
          maxCompactRows={maxCompactTableRows}
          overflowLabel={compactOverflowLabels?.moreRows}
          onRequestBlockComment={onRequestBlockComment}
          blockCommentLabel={blockCommentLabel}
        />
      );
    case 'log':
      return (
        <LogBlockView
          block={block as RichLogBlock}
          compact={compact}
          maxCompactEntries={maxCompactLogEntries}
          overflowLabel={compactOverflowLabels?.moreEntries}
        />
      );
    case 'image':
      return (
        <ImageBlockView
          block={block as unknown as RichImageBlock}
          permissions={permissions}
          compact={compact}
        />
      );
    case 'bar_chart':
      return <BarChartBlockView block={block as RichBarChartBlock} />;
    case 'media_compare':
      return (
        <MediaCompareBlockView
          block={block as RichMediaCompareBlock}
          permissions={permissions}
        />
      );
    case 'timeline':
      return <TimelineBlockView block={block as RichTimelineBlock} />;
    case 'callout':
      return <CalloutBlockView block={block as unknown as RichCalloutBlock} />;
    case 'flow':
      return (
        <FlowBlockView
          block={block as RichFlowBlock}
          availableTabs={availableTabs}
          onSelectTab={onSelectTab}
          compact={compact}
          isolateInteractions={isolateInteractions}
          replayMotion={replayMotion}
          surfaceMode={surfaceMode}
          inkStyleOverride={inkStyle}
          onExportVideo={onExportFlowVideo}
          isExportingVideo={isExportingVideo}
        />
      );
    case 'sketch':
      return (
        <SketchBlockView
          block={block as unknown as RichSketchBlock}
          compact={compact}
          isolateInteractions={isolateInteractions}
          replayMotion={replayMotion}
          surfaceMode={surfaceMode}
          inkStyleOverride={inkStyle}
          onExportVideo={onExportSketchVideo}
          isExportingVideo={isExportingVideo}
        />
      );
    case 'checklist':
      return (
        <ChecklistBlockView
          block={block as RichChecklistBlock}
          blockPath={blockPath}
          compact={compact}
          onToggle={onToggleChecklist}
          onRequestBlockComment={onRequestBlockComment}
          blockCommentLabel={blockCommentLabel}
        />
      );
    case 'row': {
      const rowBlock = block as RichRowBlock;
      const children = Array.isArray(rowBlock.children) ? rowBlock.children : [];
      const validChildren = children.filter((c) => isObjectRecord(c));
      const gap = compact
        ? rowBlock.gap === 'md'
          ? 8
          : 5
        : rowBlock.gap === 'xs'
          ? 4
          : rowBlock.gap === 'md'
            ? 12
            : 8;
      return (
        <div
          className="schema-row-block"
          style={{
            gridTemplateColumns: `repeat(${Math.max(1, validChildren.length)}, minmax(0, 1fr))`,
            gap,
            alignItems: rowBlock.align ?? 'stretch',
          }}
        >
          {children.map((child, idx) => (
            <div
              key={(isObjectRecord(child) && typeof child.id === 'string' ? child.id : null) ?? idx}
              className="schema-layout-cell"
            >
              <SchemaBlockItem
                block={child}
                blockPath={[...blockPath, idx]}
                depth={depth + 1}
                permissions={permissions}
                compact={compact}
                maxCompactTableRows={maxCompactTableRows}
                maxCompactLogEntries={maxCompactLogEntries}
                compactOverflowLabels={compactOverflowLabels}
                onToggleChecklist={onToggleChecklist}
                availableTabs={availableTabs}
                requestedTab={requestedTab}
                onSelectTab={onSelectTab}
                isolateInteractions={isolateInteractions}
                replayMotion={replayMotion}
                enteringBlockIds={enteringBlockIds}
                onExportSketchVideo={onExportSketchVideo}
                onExportFlowVideo={onExportFlowVideo}
                isExportingVideo={isExportingVideo}
                surfaceMode={surfaceMode}
                inkStyle={inkStyle}
                onRequestBlockComment={onRequestBlockComment}
                blockCommentLabel={blockCommentLabel}
              />
            </div>
          ))}
        </div>
      );
    }
    case 'grid': {
      const gridBlock = block as RichGridBlock;
      const children = Array.isArray(gridBlock.children) ? gridBlock.children : [];
      const cols = Math.round(clampNumber(gridBlock.columns, 1, 4, 2));
      const gap = compact
        ? gridBlock.gap === 'md'
          ? 8
          : 5
        : gridBlock.gap === 'xs'
          ? 4
          : gridBlock.gap === 'md'
            ? 12
            : 8;
      return (
        <div
          className="schema-grid-block"
          style={{
            gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
            gap,
          }}
        >
          {children.map((child, idx) => (
            <div
              key={(isObjectRecord(child) && typeof child.id === 'string' ? child.id : null) ?? idx}
              className="schema-layout-cell"
            >
              <SchemaBlockItem
                block={child}
                blockPath={[...blockPath, idx]}
                depth={depth + 1}
                permissions={permissions}
                compact={compact}
                maxCompactTableRows={maxCompactTableRows}
                maxCompactLogEntries={maxCompactLogEntries}
                compactOverflowLabels={compactOverflowLabels}
                onToggleChecklist={onToggleChecklist}
                availableTabs={availableTabs}
                requestedTab={requestedTab}
                onSelectTab={onSelectTab}
                isolateInteractions={isolateInteractions}
                replayMotion={replayMotion}
                enteringBlockIds={enteringBlockIds}
                onExportSketchVideo={onExportSketchVideo}
                onExportFlowVideo={onExportFlowVideo}
                isExportingVideo={isExportingVideo}
                surfaceMode={surfaceMode}
                inkStyle={inkStyle}
                onRequestBlockComment={onRequestBlockComment}
                blockCommentLabel={blockCommentLabel}
              />
            </div>
          ))}
        </div>
      );
    }
    case 'tabs':
      return (
        <TabsBlockView
          block={block as unknown as RichTabsBlock}
          blockPath={blockPath}
          depth={depth}
          permissions={permissions}
          compact={compact}
          maxCompactTableRows={maxCompactTableRows}
          maxCompactLogEntries={maxCompactLogEntries}
          compactOverflowLabels={compactOverflowLabels}
          onToggleChecklist={onToggleChecklist}
          availableTabs={availableTabs}
          requestedTab={requestedTab}
          onSelectTab={onSelectTab}
          isolateInteractions={isolateInteractions}
          replayMotion={replayMotion}
          enteringBlockIds={enteringBlockIds}
          onExportSketchVideo={onExportSketchVideo}
          onExportFlowVideo={onExportFlowVideo}
          isExportingVideo={isExportingVideo}
          surfaceMode={surfaceMode}
          inkStyle={inkStyle}
          onRequestBlockComment={onRequestBlockComment}
          blockCommentLabel={blockCommentLabel}
        />
      );
    default:
      return <UnknownBlockView block={block} />;
  }
  };

  const inner = renderInner();
  if (!inner) return null;
  const isFaded = block.faded === true;
  const kpiItems = (block as { items?: unknown }).items;
  const hasGroupKpiItems =
    blockType === 'kpi' && Array.isArray(kpiItems) && kpiItems.length > 0;
  const showBlockCommentBtn =
    !compact &&
    Boolean(onRequestBlockComment) &&
    blockType !== 'row' &&
    blockType !== 'grid' &&
    blockType !== 'tabs' &&
    blockType !== 'table' &&
    blockType !== 'checklist' &&
    !hasGroupKpiItems;

  return (
    <div
      className={[
        'schema-block-item',
        showBlockCommentBtn ? 'schema-block-item-commentable' : '',
        isBlockEntering ? 'schema-block-replay-wrap is-rich-block-entering' : '',
        isFaded ? 'schema-block-faded' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-rich-block-entering={isBlockEntering ? 'true' : undefined}
      data-block-faded={isFaded ? 'true' : undefined}
      data-block-type={blockType}
    >
      {inner}
      {showBlockCommentBtn && onRequestBlockComment && (
        <BlockCommentIconBtn
          testId="schema-block-comment-btn"
          className="schema-inline-comment-btn--corner"
          label={blockCommentLabel ?? 'Comment'}
          dataAttrs={{ 'data-block-type': blockType }}
          onTrigger={(el) =>
            onRequestBlockComment(buildGenericBlockCommentTarget(block, blockPath), el)
          }
        />
      )}
    </div>
  );
};

const InternalSchemaBlockList: React.FC<InternalBlockListProps> = ({
  blocks,
  basePath,
  depth,
  permissions,
  compact,
  maxCompactTableRows,
  maxCompactLogEntries,
  compactOverflowLabels,
  onToggleChecklist,
  availableTabs,
  requestedTab,
  onSelectTab,
  isolateInteractions,
  replayMotion,
  enteringBlockIds,
  onExportSketchVideo,
  onExportFlowVideo,
  isExportingVideo,
  surfaceMode,
  inkStyle,
  onRequestBlockComment,
  blockCommentLabel,
}) => (
  <div className={`schema-block-stack ${compact ? 'schema-block-stack--compact' : ''}`}>
    {blocks.map((block, idx) => (
      <SchemaBlockItem
        key={isObjectRecord(block) && typeof block.id === 'string' ? block.id : `blk-${idx}`}
        block={block}
        blockPath={[...basePath, idx]}
        depth={depth}
        permissions={permissions}
        compact={compact}
        maxCompactTableRows={maxCompactTableRows}
        maxCompactLogEntries={maxCompactLogEntries}
        compactOverflowLabels={compactOverflowLabels}
        onToggleChecklist={onToggleChecklist}
        availableTabs={availableTabs}
        requestedTab={requestedTab}
        onSelectTab={onSelectTab}
        isolateInteractions={isolateInteractions}
        replayMotion={replayMotion}
        enteringBlockIds={enteringBlockIds}
        onExportSketchVideo={onExportSketchVideo}
        onExportFlowVideo={onExportFlowVideo}
        isExportingVideo={isExportingVideo}
        surfaceMode={surfaceMode}
        inkStyle={inkStyle}
        onRequestBlockComment={onRequestBlockComment}
        blockCommentLabel={blockCommentLabel}
      />
    ))}
  </div>
);

/**
 * Shared renderer for all 18 SchemaCard rich blocks, reused verbatim by both `SchemaCard`
 * and `ArtifactGraphCard` (compact inside graph canvas nodes, full-size inside the inspector).
 */
export const SchemaBlockList: React.FC<SchemaBlockListProps> = React.memo(function SchemaBlockList({
  blocks,
  permissions = EMPTY_PERMISSIONS,
  compact = false,
  maxCompactTableRows = 6,
  maxCompactLogEntries = 6,
  compactOverflowLabels,
  onToggleChecklist,
  isolateInteractions = false,
  replayMotion = null,
  onExportSketchVideo,
  onExportFlowVideo,
  isExportingVideo = false,
  surfaceMode = 'card',
  inkStyle,
  onRequestBlockComment,
  blockCommentLabel,
  className,
}) {
  const [localBlocks, setLocalBlocks] = useState<RichBlock[]>(blocks);

  useEffect(() => {
    setLocalBlocks(blocks);
  }, [blocks]);

  const effectiveBlocks = onToggleChecklist ? blocks : localBlocks;

  const handleToggleChecklist = useCallback(
    (path: BlockPath, itemIndex: number) => {
      if (onToggleChecklist) {
        onToggleChecklist(path, itemIndex);
        return;
      }
      setLocalBlocks((prev) => {
        const next = toggleChecklistItemInState({ blocks: prev }, path, itemIndex);
        return Array.isArray(next.blocks) ? (next.blocks as RichBlock[]) : prev;
      });
    },
    [onToggleChecklist],
  );

  const availableTabs = useMemo(() => collectAvailableTabs(effectiveBlocks), [effectiveBlocks]);
  const [requestedTab, setRequestedTab] = useState<RequestedTabSwitch | null>(null);
  const prevReplayEpochRef = useRef<number>(replayMotion?.epoch ?? 0);
  const [enteringBlockIds, setEnteringBlockIds] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    if (!replayMotion) {
      if (enteringBlockIds.size > 0) setEnteringBlockIds(new Set());
      return;
    }
    if (replayMotion.epoch !== prevReplayEpochRef.current) {
      prevReplayEpochRef.current = replayMotion.epoch;
      if (replayMotion.animateForward && replayMotion.addedBlockIds.size > 0) {
        setEnteringBlockIds(new Set(replayMotion.addedBlockIds));
      } else {
        setEnteringBlockIds(new Set());
      }
    } else if (!replayMotion.animateForward && enteringBlockIds.size > 0) {
      setEnteringBlockIds(new Set());
    }
  }, [replayMotion, enteringBlockIds.size]);

  useEffect(() => {
    if (enteringBlockIds.size === 0) return undefined;
    const timer = window.setTimeout(() => {
      setEnteringBlockIds(new Set());
    }, 340);
    return () => window.clearTimeout(timer);
  }, [enteringBlockIds]);

  const handleSelectTab = useCallback((tabId: string) => {
    setRequestedTab((prev) => ({ tabId, nonce: (prev?.nonce ?? 0) + 1 }));
  }, []);

  if (!Array.isArray(effectiveBlocks) || effectiveBlocks.length === 0) {
    return null;
  }

  return (
    <div
      className={[
        'schema-block-list-host',
        compact ? 'schema-block-list-host--compact' : '',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
      onPointerDown={
        isolateInteractions
          ? (e) => {
              if (isInteractiveSchemaBlockTarget(e.target)) {
                e.stopPropagation();
              }
            }
          : undefined
      }
      onClick={
        isolateInteractions
          ? (e) => {
              if (isInteractiveSchemaBlockTarget(e.target)) {
                e.stopPropagation();
              }
            }
          : undefined
      }
      onKeyDown={
        isolateInteractions
          ? (e) => {
              if (isInteractiveSchemaBlockTarget(e.target)) {
                e.stopPropagation();
              }
            }
          : undefined
      }
    >
      <InternalSchemaBlockList
        blocks={effectiveBlocks}
        basePath={[]}
        depth={0}
        permissions={permissions}
        compact={compact}
        maxCompactTableRows={maxCompactTableRows}
        maxCompactLogEntries={maxCompactLogEntries}
        compactOverflowLabels={compactOverflowLabels}
        onToggleChecklist={handleToggleChecklist}
        availableTabs={availableTabs}
        requestedTab={requestedTab}
        onSelectTab={handleSelectTab}
        isolateInteractions={isolateInteractions}
        replayMotion={replayMotion}
        enteringBlockIds={enteringBlockIds}
        onExportSketchVideo={onExportSketchVideo}
        onExportFlowVideo={onExportFlowVideo}
        isExportingVideo={isExportingVideo}
        surfaceMode={surfaceMode}
        inkStyle={inkStyle}
        onRequestBlockComment={onRequestBlockComment}
        blockCommentLabel={blockCommentLabel}
      />
    </div>
  );
});
