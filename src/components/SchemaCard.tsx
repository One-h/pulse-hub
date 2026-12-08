import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { WidgetPermissions } from '../generated/protocol';
import { useI18n } from '../i18n';
import { SafeInlineText, SafeMarkdownView } from './MarkdownContent';
import {
  BarChartBlockView,
  FlowBlockView,
  MediaCompareBlockView,
  TimelineBlockView,
} from './schema-blocks';
import {
  formatLogEntriesForCopy,
  inferLogLevelFromMessage,
  normalizeCalloutBlock,
  normalizeTone,
  sanitizeOverrideColor,
  toggleChecklistItemInState,
  validateImageSource,
  type BarChartBlock,
  type BlockPath,
  type CalloutBlock,
  type ChecklistBlock,
  type ChecklistItem,
  type FeedItem,
  type FlowBlock,
  type GridBlock,
  type ImageBlock,
  type KpiBlock,
  type LogBlock,
  type LogEntry,
  type MarkdownBlock,
  type MediaCompareBlock,
  type MetricRow,
  type ProgressBlock,
  type RowBlock,
  type SchemaBlock,
  type SchemaTone,
  type SparklineBlock,
  type StatusGridBlock,
  type StatusGridItem,
  type TabItem,
  type TableBlock,
  type TableCellObject,
  type TableCellValue,
  type TableColumn,
  type TabsBlock,
  type TimelineBlock,
} from './schemaBlocks';
import '../styles/schema-rich-blocks-viz.css';

export type { SchemaTone, SchemaBlock } from './schemaBlocks';

interface SchemaCardProps {
  title: string;
  state: Record<string, unknown>;
  permissions?: WidgetPermissions;
  hideDefaultBadge?: boolean;
  onStateChange?: (nextState: Record<string, unknown>) => void;
}

type CssVarStyle = React.CSSProperties & Record<`--${string}`, string>;

const MAX_BLOCK_DEPTH = 6;
const EMPTY_PERMISSIONS: WidgetPermissions = { network: [] };

function clampNumber(raw: unknown, min: number, max: number, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, raw));
}

function toneToCssColor(tone: SchemaTone): string {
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

function collectAvailableTabs(
  blocks: SchemaBlock[],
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
            collectAvailableTabs(tab.blocks as SchemaBlock[], depth + 1, acc);
          }
        }
      }
    } else if (block.type === 'row' || block.type === 'grid') {
      const children = Array.isArray(block.children)
        ? (block.children as SchemaBlock[])
        : Array.isArray(block.blocks)
          ? (block.blocks as SchemaBlock[])
          : [];
      collectAvailableTabs(children, depth + 1, acc);
    }
  }
  return acc;
}

const CalloutBlockView: React.FC<{ block: CalloutBlock }> = ({ block }) => {
  const normalized = useMemo(() => normalizeCalloutBlock(block), [block]);
  if (!normalized) return null;

  return (
    <div
      className={`schema-callout-block schema-callout-tone-${normalized.tone}`}
      data-testid="schema-callout"
      data-tone={normalized.tone}
      role={normalized.tone === 'danger' || normalized.tone === 'warning' ? 'alert' : 'note'}
    >
      <div className="schema-callout-head">
        {normalized.badge && (
          <span
            className={`schema-callout-badge schema-tone-${normalized.tone}`}
            data-testid="schema-callout-badge"
          >
            {normalized.badge}
          </span>
        )}
        <span className="schema-callout-title" data-testid="schema-callout-title">
          {normalized.title}
        </span>
      </div>
      {normalized.detail && (
        <div className="schema-callout-detail" data-testid="schema-callout-detail">
          <SafeInlineText text={normalized.detail} variant="schema" />
        </div>
      )}
    </div>
  );
};

const KpiBlockView: React.FC<{ block: KpiBlock }> = ({ block }) => {
  const tone = block.tone ? normalizeTone(block.tone, 'accent') : null;
  const deltaTone = block.deltaTone
    ? normalizeTone(block.deltaTone, 'accent')
    : block.delta
      ? block.delta.trim().startsWith('-')
        ? 'danger'
        : block.delta.trim().startsWith('+')
          ? 'success'
          : tone ?? 'accent'
      : null;

  return (
    <div className="schema-kpi-block">
      <div className="schema-kpi-top">
        <span className="schema-kpi-label" title={block.label}>
          {block.label}
        </span>
        {block.delta && deltaTone && (
          <span className={`schema-kpi-delta schema-tone-${deltaTone}`}>{block.delta}</span>
        )}
      </div>
      <div className="schema-kpi-value-row">
        <span className={`schema-kpi-value ${tone ? `schema-value-${tone}` : ''}`}>
          {String(block.value)}
        </span>
        {block.unit && <span className="schema-kpi-unit">{block.unit}</span>}
      </div>
      {block.hint && (
        <div className="schema-kpi-hint" title={block.hint}>
          {block.hint}
        </div>
      )}
    </div>
  );
};

const ProgressBlockView: React.FC<{ block: ProgressBlock }> = ({ block }) => {
  const maxVal = typeof block.max === 'number' && Number.isFinite(block.max) && block.max > 0 ? block.max : 100;
  const rawVal = typeof block.value === 'number' && Number.isFinite(block.value) ? block.value : 0;
  const pct = Math.max(0, Math.min(100, (rawVal / maxVal) * 100));
  const tone = block.tone
    ? normalizeTone(block.tone, 'accent')
    : pct >= 90
      ? 'danger'
      : pct >= 75
        ? 'warning'
        : 'accent';

  const rightTextParts: string[] = [];
  const detailText = typeof block.detail === 'string' ? block.detail : typeof block.valueLabel === 'string' ? block.valueLabel : '';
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
          <span className={`schema-progress-meta ${tone !== 'accent' ? `schema-value-${tone}` : ''}`}>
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

const SparklineBlockView: React.FC<{ block: SparklineBlock }> = ({ block }) => {
  const values = Array.isArray(block.values)
    ? block.values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    : [];
  const variant = block.variant === 'line' || block.variant === 'bar' ? block.variant : 'area';
  const tone = normalizeTone(block.tone ?? 'accent', 'accent');
  const strokeColor = toneToCssColor(tone);
  const svgHeight = Math.round(clampNumber(block.height, 24, 96, 42));
  const svgWidth = 200;
  const padY = 4;

  const summaryValue =
    block.valueLabel ??
    (values.length > 0 ? String(values[values.length - 1]) : undefined);

  const computed = useMemo(() => {
    if (values.length === 0) return null;
    const rawMin = typeof block.min === 'number' && Number.isFinite(block.min) ? block.min : Math.min(...values);
    const rawMax = typeof block.max === 'number' && Number.isFinite(block.max) ? block.max : Math.max(...values);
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
              <circle cx={computed.points[0].x} cy={computed.points[0].y} r={3} fill={strokeColor} />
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

const StatusGridBlockView: React.FC<{ block: StatusGridBlock }> = ({ block }) => {
  const cols = Math.round(clampNumber(block.columns, 1, 4, 2));
  const items = Array.isArray(block.items)
    ? block.items.filter((item): item is StatusGridItem => isObjectRecord(item) && typeof item.label === 'string')
    : [];

  return (
    <div className="schema-status-grid-block">
      {block.label && <div className="schema-block-caption">{block.label}</div>}
      <div
        className="schema-status-grid"
        style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
      >
        {items.map((item, idx) => {
          const tone = normalizeTone(item.status ?? 'muted', 'muted');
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

export const MarkdownBlockView: React.FC<{ block: MarkdownBlock }> = ({ block }) => (
  <SafeMarkdownView
    content={typeof block.content === 'string' ? block.content : ''}
    variant="schema"
  />
);

function isTableCellObject(val: unknown): val is TableCellObject {
  return isObjectRecord(val) && ('text' in val);
}

const TableBlockView: React.FC<{ block: TableBlock }> = ({ block }) => {
  const columns = Array.isArray(block.columns)
    ? block.columns.filter(
        (c): c is TableColumn => isObjectRecord(c) && typeof c.key === 'string' && typeof c.label === 'string',
      )
    : [];
  const rows = Array.isArray(block.rows) ? block.rows : [];

  if (columns.length === 0) {
    return <div className="schema-empty">Invalid table columns</div>;
  }

  return (
    <div className="schema-table-block">
      {block.label && <div className="schema-block-caption">{block.label}</div>}
      <div className="schema-table-scroll">
        <table className={`schema-table ${block.compact ? 'schema-table-compact' : ''}`}>
          <thead>
            <tr>
              {columns.map((col) => (
                <th
                  key={col.key}
                  style={{
                    textAlign: col.align ?? 'left',
                    width: col.width,
                  }}
                >
                  {col.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rIdx) => (
              <tr key={rIdx}>
                {columns.map((col, cIdx) => {
                  const rawCell: TableCellValue | undefined = Array.isArray(row)
                    ? row[cIdx]
                    : isObjectRecord(row)
                      ? (row[col.key] as TableCellValue | undefined)
                      : undefined;

                  let text = '—';
                  let tone: SchemaTone | null = null;
                  let asBadge = false;

                  if (isTableCellObject(rawCell)) {
                    text = String(rawCell.text ?? '—');
                    tone = rawCell.tone ? normalizeTone(rawCell.tone, 'accent') : null;
                    asBadge = Boolean(rawCell.badge);
                  } else if (rawCell !== undefined && rawCell !== null) {
                    text = String(rawCell);
                  }

                  return (
                    <td
                      key={col.key}
                      style={{ textAlign: col.align ?? 'left' }}
                      title={text}
                    >
                      {asBadge && tone ? (
                        <span className={`schema-table-badge schema-tone-${tone}`}>{text}</span>
                      ) : (
                        <span className={`schema-table-cell-text ${tone ? `schema-value-${tone}` : ''}`}>
                          {text}
                        </span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

const LogBlockView: React.FC<{ block: LogBlock }> = ({ block }) => {
  const { t } = useI18n();
  const entries = useMemo(() => (Array.isArray(block.entries) ? block.entries : []), [block.entries]);
  const listRef = useRef<HTMLDivElement | null>(null);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  const maxHeight = Math.round(clampNumber(block.maxHeight, 60, 320, 140));
  const autoScroll = block.autoScroll !== false;

  useEffect(() => {
    if (!autoScroll || !listRef.current) return;
    listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [entries, autoScroll]);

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
          onClick={() => void handleCopy()}
          title={t.cards.copyLogTitle}
        >
          {copied ? t.cards.copiedBadge : t.common.copy}
        </button>
      </div>
      <div
        ref={listRef}
        className="schema-log-stream"
        style={{ maxHeight }}
      >
        {entries.length === 0 ? (
          <div className="schema-empty">{t.cards.noLogLines}</div>
        ) : (
          entries.map((entry, idx) => {
            const parsed: LogEntry =
              typeof entry === 'string'
                ? { message: entry }
                : isObjectRecord(entry) && typeof entry.message === 'string'
                  ? (entry as unknown as LogEntry)
                  : { message: String(entry) };

            const tone = parsed.level
              ? normalizeTone(parsed.level, 'muted')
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
  block: ImageBlock;
  permissions: WidgetPermissions;
}> = ({ block, permissions }) => {
  const { t } = useI18n();
  const check = useMemo(
    () => validateImageSource(block.src, permissions),
    [block.src, permissions],
  );
  const maxHeight = Math.round(clampNumber(block.height, 40, 280, 128));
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
  block: ChecklistBlock;
  blockPath: BlockPath;
  onToggle: (path: BlockPath, itemIndex: number) => void;
}> = ({ block, blockPath, onToggle }) => {
  const items = Array.isArray(block.items)
    ? block.items.filter(
        (item): item is ChecklistItem => isObjectRecord(item) && typeof item.label === 'string',
      )
    : [];
  const checkedCount = items.filter((item) => Boolean(item.checked)).length;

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
          const checked = Boolean(item.checked);
          const tone = item.tone ? normalizeTone(item.tone, 'accent') : null;
          return (
            <label
              key={item.id ?? `${item.label}-${idx}`}
              className={`schema-checklist-item ${checked ? 'is-checked' : ''}`}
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
            </label>
          );
        })}
      </div>
    </div>
  );
};

interface BlockRendererProps {
  blocks: SchemaBlock[];
  basePath: BlockPath;
  depth: number;
  permissions: WidgetPermissions;
  onToggleChecklist: (path: BlockPath, itemIndex: number) => void;
  availableTabs: ReadonlyMap<string, string>;
  requestedTab: RequestedTabSwitch | null;
  onSelectTab: (tabId: string) => void;
}

const TabsBlockView: React.FC<{
  block: TabsBlock;
  blockPath: BlockPath;
  depth: number;
  permissions: WidgetPermissions;
  onToggleChecklist: (path: BlockPath, itemIndex: number) => void;
  availableTabs: ReadonlyMap<string, string>;
  requestedTab: RequestedTabSwitch | null;
  onSelectTab: (tabId: string) => void;
}> = ({
  block,
  blockPath,
  depth,
  permissions,
  onToggleChecklist,
  availableTabs,
  requestedTab,
  onSelectTab,
}) => {
  const tabsRootRef = useRef<HTMLDivElement | null>(null);
  const validTabs = useMemo(
    () =>
      Array.isArray(block.tabs)
        ? block.tabs.filter(
            (t): t is TabItem =>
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
              onClick={() => setSelectedId(tab.id)}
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
        <SchemaBlockList
          blocks={currentTab.blocks}
          basePath={[...blockPath, currentTab.id]}
          depth={depth + 1}
          permissions={permissions}
          onToggleChecklist={onToggleChecklist}
          availableTabs={availableTabs}
          requestedTab={requestedTab}
          onSelectTab={onSelectTab}
        />
      </div>
    </div>
  );
};

const SchemaBlockItem: React.FC<{
  block: SchemaBlock;
  blockPath: BlockPath;
  depth: number;
  permissions: WidgetPermissions;
  onToggleChecklist: (path: BlockPath, itemIndex: number) => void;
  availableTabs: ReadonlyMap<string, string>;
  requestedTab: RequestedTabSwitch | null;
  onSelectTab: (tabId: string) => void;
}> = ({
  block,
  blockPath,
  depth,
  permissions,
  onToggleChecklist,
  availableTabs,
  requestedTab,
  onSelectTab,
}) => {
  if (!isObjectRecord(block) || typeof block.type !== 'string') {
    return null;
  }
  if (depth > MAX_BLOCK_DEPTH) {
    return <div className="schema-empty">Max block nesting depth reached</div>;
  }

  switch (block.type) {
    case 'kpi':
      return typeof block.label === 'string' ? <KpiBlockView block={block} /> : null;
    case 'progress':
      return typeof block.label === 'string' ? <ProgressBlockView block={block} /> : null;
    case 'sparkline':
      return <SparklineBlockView block={block} />;
    case 'status_grid':
      return <StatusGridBlockView block={block} />;
    case 'markdown':
      return <MarkdownBlockView block={block} />;
    case 'table':
      return <TableBlockView block={block} />;
    case 'log':
      return <LogBlockView block={block} />;
    case 'image':
      return <ImageBlockView block={block} permissions={permissions} />;
    case 'bar_chart':
      return <BarChartBlockView block={block as BarChartBlock} />;
    case 'media_compare':
      return (
        <MediaCompareBlockView
          block={block as MediaCompareBlock}
          permissions={permissions}
        />
      );
    case 'timeline':
      return <TimelineBlockView block={block as TimelineBlock} />;
    case 'callout':
      return <CalloutBlockView block={block as CalloutBlock} />;
    case 'flow':
      return (
        <FlowBlockView
          block={block as FlowBlock}
          availableTabs={availableTabs}
          onSelectTab={onSelectTab}
        />
      );
    case 'checklist':
      return (
        <ChecklistBlockView
          block={block}
          blockPath={blockPath}
          onToggle={onToggleChecklist}
        />
      );
    case 'row': {
      const rowBlock = block as RowBlock;
      const children = Array.isArray(rowBlock.children)
        ? rowBlock.children
        : Array.isArray(rowBlock.blocks)
          ? rowBlock.blocks
          : [];
      const validChildren = children.filter((c) => isObjectRecord(c));
      const gap = rowBlock.gap === 'xs' ? 4 : rowBlock.gap === 'md' ? 12 : 8;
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
            <div key={child?.id ?? idx} className="schema-layout-cell">
              <SchemaBlockItem
                block={child}
                blockPath={[...blockPath, idx]}
                depth={depth + 1}
                permissions={permissions}
                onToggleChecklist={onToggleChecklist}
                availableTabs={availableTabs}
                requestedTab={requestedTab}
                onSelectTab={onSelectTab}
              />
            </div>
          ))}
        </div>
      );
    }
    case 'grid': {
      const gridBlock = block as GridBlock;
      const children = Array.isArray(gridBlock.children)
        ? gridBlock.children
        : Array.isArray(gridBlock.blocks)
          ? gridBlock.blocks
          : [];
      const cols = Math.round(clampNumber(gridBlock.columns, 1, 4, 2));
      const gap = gridBlock.gap === 'xs' ? 4 : gridBlock.gap === 'md' ? 12 : 8;
      return (
        <div
          className="schema-grid-block"
          style={{
            gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
            gap,
          }}
        >
          {children.map((child, idx) => (
            <div key={child?.id ?? idx} className="schema-layout-cell">
              <SchemaBlockItem
                block={child}
                blockPath={[...blockPath, idx]}
                depth={depth + 1}
                permissions={permissions}
                onToggleChecklist={onToggleChecklist}
                availableTabs={availableTabs}
                requestedTab={requestedTab}
                onSelectTab={onSelectTab}
              />
            </div>
          ))}
        </div>
      );
    }
    case 'tabs':
      return (
        <TabsBlockView
          block={block as TabsBlock}
          blockPath={blockPath}
          depth={depth}
          permissions={permissions}
          onToggleChecklist={onToggleChecklist}
          availableTabs={availableTabs}
          requestedTab={requestedTab}
          onSelectTab={onSelectTab}
        />
      );
    default:
      return null;
  }
};

const SchemaBlockList: React.FC<BlockRendererProps> = ({
  blocks,
  basePath,
  depth,
  permissions,
  onToggleChecklist,
  availableTabs,
  requestedTab,
  onSelectTab,
}) => (
  <div className="schema-block-stack">
    {blocks.map((block, idx) => (
      <SchemaBlockItem
        key={isObjectRecord(block) && typeof block.id === 'string' ? block.id : `blk-${idx}`}
        block={block}
        blockPath={[...basePath, idx]}
        depth={depth}
        permissions={permissions}
        onToggleChecklist={onToggleChecklist}
        availableTabs={availableTabs}
        requestedTab={requestedTab}
        onSelectTab={onSelectTab}
      />
    ))}
  </div>
);

export const SchemaCard: React.FC<SchemaCardProps> = React.memo(function SchemaCard({
  title,
  state,
  permissions = EMPTY_PERMISSIONS,
  hideDefaultBadge = false,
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
  const availableTabs = useMemo(() => collectAvailableTabs(rawBlocks), [rawBlocks]);
  const [requestedTab, setRequestedTab] = useState<RequestedTabSwitch | null>(null);

  const handleSelectTab = useCallback((tabId: string) => {
    setRequestedTab((prev) => ({ tabId, nonce: (prev?.nonce ?? 0) + 1 }));
  }, []);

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
                basePath={[]}
                depth={0}
                permissions={permissions}
                onToggleChecklist={handleToggleChecklist}
                availableTabs={availableTabs}
                requestedTab={requestedTab}
                onSelectTab={handleSelectTab}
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
