import { validateActionUrlPermissions } from '../canvas-runtime/browserPreview';
import { sanitizeCssColor } from '../canvas-runtime/configSchema';
import type { WidgetPermissions } from '../generated/protocol';
export {
  parseSafeMarkdown,
  sanitizeMarkdownUrl,
  tokenizeMarkdownInline,
  type MarkdownBlockNode,
  type MarkdownInlineNode,
  type MarkdownListBlock,
  type MarkdownListItem,
  type MarkdownTableAlign,
  type MarkdownTableBlock,
  type ParseSafeMarkdownOptions,
} from './safeMarkdown';

export type SchemaTone = 'success' | 'warning' | 'danger' | 'accent' | 'muted';

export interface MetricRow {
  label: string;
  value: string;
  tone?: string;
}

export interface FeedItem {
  title: string;
  detail?: string;
  level?: string;
  time?: string;
}

export interface KpiBlock {
  type: 'kpi';
  id?: string;
  label: string;
  value: string | number;
  unit?: string;
  delta?: string;
  deltaTone?: string;
  tone?: string;
  hint?: string;
}

export interface ProgressBlock {
  type: 'progress';
  id?: string;
  label: string;
  value: number;
  max?: number;
  detail?: string;
  valueLabel?: string;
  tone?: string;
  showPercent?: boolean;
}

export interface SparklineBlock {
  type: 'sparkline';
  id?: string;
  label?: string;
  values: number[];
  variant?: 'line' | 'area' | 'bar';
  tone?: string;
  valueLabel?: string;
  min?: number;
  max?: number;
  height?: number;
}

export interface StatusGridItem {
  label: string;
  status?: string;
  detail?: string;
}

export interface StatusGridBlock {
  type: 'status_grid';
  id?: string;
  label?: string;
  columns?: number;
  items: StatusGridItem[];
}

export interface MarkdownBlock {
  type: 'markdown';
  id?: string;
  content: string;
}

export interface TableColumn {
  key: string;
  label: string;
  align?: 'left' | 'center' | 'right';
  width?: string;
}

export type TableCellObject = {
  text: string | number;
  tone?: string;
  badge?: boolean;
};

export type TableCellValue = string | number | boolean | TableCellObject;

export interface TableBlock {
  type: 'table';
  id?: string;
  label?: string;
  columns: TableColumn[];
  rows: Array<Record<string, TableCellValue> | TableCellValue[]>;
  compact?: boolean;
}

export interface LogEntry {
  time?: string;
  level?: string;
  message: string;
}

export interface LogBlock {
  type: 'log';
  id?: string;
  label?: string;
  entries: Array<LogEntry | string>;
  maxHeight?: number;
  autoScroll?: boolean;
}

export interface ImageBlock {
  type: 'image';
  id?: string;
  src: string;
  alt?: string;
  caption?: string;
  height?: number;
  fit?: 'contain' | 'cover';
}

export interface RowBlock {
  type: 'row';
  id?: string;
  gap?: 'xs' | 'sm' | 'md';
  align?: 'start' | 'center' | 'stretch';
  children?: SchemaBlock[];
  blocks?: SchemaBlock[];
}

export interface GridBlock {
  type: 'grid';
  id?: string;
  columns?: number;
  gap?: 'xs' | 'sm' | 'md';
  children?: SchemaBlock[];
  blocks?: SchemaBlock[];
}

export interface TabItem {
  id: string;
  label: string;
  badge?: string;
  blocks: SchemaBlock[];
}

export interface TabsBlock {
  type: 'tabs';
  id?: string;
  defaultTab?: string;
  activeTab?: string;
  tabs: TabItem[];
}

export interface ChecklistItem {
  id?: string;
  label: string;
  checked: boolean;
  meta?: string;
  tone?: string;
}

export interface ChecklistBlock {
  type: 'checklist';
  id?: string;
  label?: string;
  items: ChecklistItem[];
}

export type SchemaBlock =
  | KpiBlock
  | ProgressBlock
  | SparklineBlock
  | StatusGridBlock
  | MarkdownBlock
  | TableBlock
  | LogBlock
  | ImageBlock
  | RowBlock
  | GridBlock
  | TabsBlock
  | ChecklistBlock;

export type BlockPath = Array<number | string>;

export function normalizeTone(raw: unknown, fallback: SchemaTone = 'success'): SchemaTone {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (
    s === 'danger' ||
    s === 'error' ||
    s === 'critical' ||
    s === 'failed' ||
    s === 'fail' ||
    s === 'alert' ||
    s === 'down'
  ) {
    return 'danger';
  }
  if (
    s === 'warning' ||
    s === 'warn' ||
    s === 'degraded' ||
    s === 'pending' ||
    s.includes('dirty')
  ) {
    return 'warning';
  }
  if (
    s === 'accent' ||
    s === 'info' ||
    s === 'active' ||
    s === 'running' ||
    s === 'untracked'
  ) {
    return 'accent';
  }
  if (
    s === 'muted' ||
    s === 'no-repo' ||
    s === 'offline' ||
    s === 'idle' ||
    s === 'debug' ||
    s === 'unknown' ||
    s === 'disabled'
  ) {
    return 'muted';
  }
  if (
    s === 'success' ||
    s === 'ok' ||
    s === 'healthy' ||
    s === 'clean' ||
    s === 'passed' ||
    s === 'pass' ||
    s === 'up' ||
    s === 'online' ||
    s === 'ready'
  ) {
    return 'success';
  }
  return fallback;
}

/**
 * Validate card-level CSS color overrides, rejecting unsafe `url(...)`, `expression(...)`,
 * or style-breaking tokens while allowing standard CSS colors and `--ph-*` variables.
 */
export const sanitizeOverrideColor = sanitizeCssColor;

function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

const SAFE_RASTER_DATA_IMAGE_RE =
  /^data:image\/(png|jpeg|jpg|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)(?:;[a-z0-9=+-]+)*(;base64)?,(.*)$/i;

export type ImageValidationResult =
  | { ok: true; src: string }
  | { ok: false; reason: string };

/**
 * Validate `image` block source against strict sandbox policy:
 * - Only safe raster `data:image/*` URLs (explicitly blocking `data:image/svg+xml` and `data:text/*`)
 * - Or `http:`/`https:` URLs whose host is explicitly allowed in `manifest.permissions.network`.
 */
export function validateImageSource(
  rawSrc: unknown,
  permissions: WidgetPermissions = { network: [] },
): ImageValidationResult {
  if (typeof rawSrc !== 'string') {
    return { ok: false, reason: 'missing image src' };
  }
  const trimmed = rawSrc.trim();
  if (!trimmed) {
    return { ok: false, reason: 'empty image src' };
  }
  if (hasControlChars(trimmed)) {
    return { ok: false, reason: 'image src contains control characters' };
  }

  const lower = trimmed.toLowerCase();
  if (lower.startsWith('data:')) {
    if (lower.startsWith('data:image/svg+xml')) {
      return { ok: false, reason: 'data:image/svg+xml is blocked to prevent SVG script XSS' };
    }
    const match = SAFE_RASTER_DATA_IMAGE_RE.exec(trimmed);
    if (!match) {
      return { ok: false, reason: 'unsupported data URL (only raster data:image/* is allowed)' };
    }
    const isBase64 = Boolean(match[2]);
    const payload = match[3] ?? '';
    if (!payload) {
      return { ok: false, reason: 'empty data:image payload' };
    }
    if (isBase64) {
      if (!/^[A-Za-z0-9+/=\s]+$/.test(payload)) {
        return { ok: false, reason: 'invalid base64 image payload' };
      }
    } else if (/[<>]/.test(payload)) {
      return { ok: false, reason: 'unsafe characters in data:image payload' };
    }
    return { ok: true, src: trimmed };
  }

  const permCheck = validateActionUrlPermissions(trimmed, permissions);
  if (!permCheck.ok) {
    return { ok: false, reason: permCheck.error };
  }
  return { ok: true, src: trimmed };
}

export function inferLogLevelFromMessage(message: string): SchemaTone {
  const upper = message.trim().slice(0, 48).toUpperCase();
  if (upper.includes('ERROR') || upper.includes('FATAL') || upper.includes('CRITICAL') || upper.includes('FAIL')) {
    return 'danger';
  }
  if (upper.includes('WARN')) {
    return 'warning';
  }
  if (upper.includes('OK') || upper.includes('PASS') || upper.includes('SUCCESS') || upper.includes('READY')) {
    return 'success';
  }
  if (upper.includes('INFO')) {
    return 'accent';
  }
  return 'muted';
}

export function formatLogEntriesForCopy(entries: Array<LogEntry | string>): string {
  return entries
    .map((entry) => {
      if (typeof entry === 'string') return entry;
      const parts: string[] = [];
      if (entry.time) parts.push(entry.time);
      if (entry.level) parts.push(`[${entry.level.toUpperCase()}]`);
      parts.push(entry.message);
      return parts.join(' ');
    })
    .join('\n');
}

function updateBlocksAtPath(
  blocks: unknown[],
  path: BlockPath,
  itemIndex: number,
): unknown[] {
  if (path.length === 0) return blocks;
  const [head, ...rest] = path;
  if (typeof head !== 'number' || head < 0 || head >= blocks.length) {
    return blocks;
  }

  const target = blocks[head];
  if (!target || typeof target !== 'object') {
    return blocks;
  }

  const record = target as Record<string, unknown>;
  if (rest.length === 0) {
    if (record.type !== 'checklist' || !Array.isArray(record.items)) {
      return blocks;
    }
    const items = record.items as Array<Record<string, unknown>>;
    if (itemIndex < 0 || itemIndex >= items.length) {
      return blocks;
    }
    const item = items[itemIndex];
    if (!item || typeof item !== 'object') {
      return blocks;
    }
    const nextItems = items.slice();
    nextItems[itemIndex] = { ...item, checked: !item.checked };
    const nextBlocks = blocks.slice();
    nextBlocks[head] = { ...record, items: nextItems };
    return nextBlocks;
  }

  if (record.type === 'row' || record.type === 'grid') {
    const childKey = Array.isArray(record.children) ? 'children' : 'blocks';
    const childList = record[childKey];
    if (!Array.isArray(childList)) return blocks;
    const nextChildren = updateBlocksAtPath(childList, rest, itemIndex);
    if (nextChildren === childList) return blocks;
    const nextBlocks = blocks.slice();
    nextBlocks[head] = { ...record, [childKey]: nextChildren };
    return nextBlocks;
  }

  if (record.type === 'tabs' && Array.isArray(record.tabs) && rest.length >= 2) {
    const [tabId, ...tabRest] = rest;
    const tabs = record.tabs as Array<Record<string, unknown>>;
    const tabIdx = tabs.findIndex((t) => t && typeof t === 'object' && t.id === tabId);
    if (tabIdx === -1) return blocks;
    const tab = tabs[tabIdx];
    if (!tab || !Array.isArray(tab.blocks)) return blocks;
    const nextTabBlocks = updateBlocksAtPath(tab.blocks, tabRest, itemIndex);
    if (nextTabBlocks === tab.blocks) return blocks;
    const nextTabs = tabs.slice();
    nextTabs[tabIdx] = { ...tab, blocks: nextTabBlocks };
    const nextBlocks = blocks.slice();
    nextBlocks[head] = { ...record, tabs: nextTabs };
    return nextBlocks;
  }

  return blocks;
}

/**
 * Immutably toggle a checklist item's `checked` state inside `state.blocks`
 * (supports top-level checklists and checklists nested inside `row`, `grid`, or `tabs`).
 */
export function toggleChecklistItemInState(
  state: Record<string, unknown>,
  blockPath: BlockPath,
  itemIndex: number,
): Record<string, unknown> {
  if (!Array.isArray(state.blocks)) {
    return state;
  }
  const nextBlocks = updateBlocksAtPath(state.blocks, blockPath, itemIndex);
  if (nextBlocks === state.blocks) {
    return state;
  }
  return {
    ...state,
    blocks: nextBlocks,
  };
}
