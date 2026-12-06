import { validateActionUrlPermissions } from '../canvas-runtime/browserPreview';
import type { WidgetPermissions } from '../generated/protocol';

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

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const NAMED_COLOR_RE = /^[a-zA-Z]{3,24}$/;
const CSS_COLOR_FUNC_PREFIX_RE = /^(?:rgb|rgba|hsl|hsla|oklch|oklab|color-mix)\([a-zA-Z0-9\s.,%#/()-]+\)$/;
const CSS_VAR_COLOR_RE = /^var\(--ph-[a-z0-9-]+\)$/;

function hasBalancedParens(input: string, maxDepth = 3): boolean {
  let depth = 0;
  for (let i = 0; i < input.length; i += 1) {
    if (input[i] === '(') {
      depth += 1;
      if (depth > maxDepth) return false;
    } else if (input[i] === ')') {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

/**
 * Validate card-level CSS color overrides, rejecting unsafe `url(...)`, `expression(...)`,
 * or style-breaking tokens while allowing standard CSS colors and `--ph-*` variables.
 */
export function sanitizeOverrideColor(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 96) return undefined;
  const lower = trimmed.toLowerCase();
  if (
    lower.includes('url(') ||
    lower.includes('expression(') ||
    lower.includes('javascript:') ||
    /[;{}"'<>\\]/.test(trimmed)
  ) {
    return undefined;
  }
  if (
    HEX_COLOR_RE.test(trimmed) ||
    NAMED_COLOR_RE.test(trimmed) ||
    CSS_VAR_COLOR_RE.test(trimmed) ||
    (CSS_COLOR_FUNC_PREFIX_RE.test(trimmed) && hasBalancedParens(trimmed))
  ) {
    return trimmed;
  }
  return undefined;
}

function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Allow strictly `http:` and `https:` external links in Markdown.
 * Rejects `javascript:`, `vbscript:`, `data:`, `file:`, and control-character bypasses.
 */
export function sanitizeMarkdownUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || hasControlChars(trimmed)) {
    return null;
  }
  // Reject schemes with embedded whitespace tricks before URL parsing
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*\s*:/.test(trimmed) && !/^https?:/i.test(trimmed)) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  return parsed.toString();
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

export type MarkdownInlineNode =
  | { kind: 'text'; text: string }
  | { kind: 'bold'; children: MarkdownInlineNode[] }
  | { kind: 'italic'; children: MarkdownInlineNode[] }
  | { kind: 'code'; text: string }
  | { kind: 'link'; label: string; href: string }
  | { kind: 'blocked-link'; label: string };

export type MarkdownBlockNode =
  | { kind: 'heading'; level: 1 | 2 | 3; children: MarkdownInlineNode[] }
  | { kind: 'paragraph'; children: MarkdownInlineNode[] }
  | { kind: 'list'; ordered: boolean; items: MarkdownInlineNode[][] }
  | { kind: 'blockquote'; children: MarkdownInlineNode[] }
  | { kind: 'codeblock'; text: string };

export function tokenizeMarkdownInline(input: string, depth = 0): MarkdownInlineNode[] {
  const nodes: MarkdownInlineNode[] = [];
  let plain = '';
  let i = 0;

  const flushPlain = () => {
    if (plain.length > 0) {
      nodes.push({ kind: 'text', text: plain });
      plain = '';
    }
  };

  while (i < input.length) {
    const ch = input[i];

    // Inline code `...`
    if (ch === '`') {
      const end = input.indexOf('`', i + 1);
      if (end > i + 1) {
        flushPlain();
        nodes.push({ kind: 'code', text: input.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    // Markdown link [label](url) with balanced parenthesis matching
    if (ch === '[') {
      const closeBracket = input.indexOf(']', i + 1);
      if (closeBracket > i + 1 && input[closeBracket + 1] === '(') {
        let depthParen = 1;
        let closeParen = -1;
        for (let k = closeBracket + 2; k < input.length; k += 1) {
          if (input[k] === '\n') break;
          if (input[k] === '(') depthParen += 1;
          else if (input[k] === ')') {
            depthParen -= 1;
            if (depthParen === 0) {
              closeParen = k;
              break;
            }
          }
        }
        if (closeParen > closeBracket + 2) {
          const label = input.slice(i + 1, closeBracket);
          const rawUrl = input.slice(closeBracket + 2, closeParen);
          const safeHref = sanitizeMarkdownUrl(rawUrl);
          flushPlain();
          if (safeHref) {
            nodes.push({ kind: 'link', label, href: safeHref });
          } else {
            nodes.push({ kind: 'blocked-link', label });
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Bold **...** or __...__
    if (
      depth < 3 &&
      ((ch === '*' && input[i + 1] === '*') || (ch === '_' && input[i + 1] === '_'))
    ) {
      const delim = input.slice(i, i + 2);
      const end = input.indexOf(delim, i + 2);
      if (end > i + 2) {
        flushPlain();
        nodes.push({
          kind: 'bold',
          children: tokenizeMarkdownInline(input.slice(i + 2, end), depth + 1),
        });
        i = end + 2;
        continue;
      }
    }

    // Italic *...*
    if (depth < 3 && ch === '*' && input[i + 1] !== '*' && input[i + 1] !== ' ') {
      const end = input.indexOf('*', i + 1);
      if (end > i + 1 && input[end - 1] !== ' ') {
        flushPlain();
        nodes.push({
          kind: 'italic',
          children: tokenizeMarkdownInline(input.slice(i + 1, end), depth + 1),
        });
        i = end + 1;
        continue;
      }
    }

    plain += ch;
    i += 1;
  }

  flushPlain();
  return nodes;
}

/**
 * Parse a safe subset of Markdown into AST nodes (headings, bold/italic, lists,
 * blockquotes, inline/fenced code, and strictly http/https links).
 * Never produces raw HTML strings.
 */
export function parseSafeMarkdown(content: string): MarkdownBlockNode[] {
  const lines = content.split(/\r?\n/);
  const blocks: MarkdownBlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length && lines[i].trim().startsWith('```')) {
        i += 1;
      }
      blocks.push({ kind: 'codeblock', text: codeLines.join('\n') });
      continue;
    }

    // Heading (#, ##, ###)
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length as 1 | 2 | 3;
      blocks.push({
        kind: 'heading',
        level,
        children: tokenizeMarkdownInline(headingMatch[2].trim()),
      });
      i += 1;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('> ')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('> ')) {
        quoteLines.push(lines[i].trim().slice(2));
        i += 1;
      }
      blocks.push({
        kind: 'blockquote',
        children: tokenizeMarkdownInline(quoteLines.join(' ')),
      });
      continue;
    }

    // Unordered list
    if (/^[-*]\s+/.test(trimmed)) {
      const items: MarkdownInlineNode[][] = [];
      while (i < lines.length) {
        const cur = lines[i].trim();
        const m = /^[-*]\s+(.+)$/.exec(cur);
        if (!m) break;
        items.push(tokenizeMarkdownInline(m[1]));
        i += 1;
      }
      blocks.push({ kind: 'list', ordered: false, items });
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: MarkdownInlineNode[][] = [];
      while (i < lines.length) {
        const cur = lines[i].trim();
        const m = /^\d+\.\s+(.+)$/.exec(cur);
        if (!m) break;
        items.push(tokenizeMarkdownInline(m[1]));
        i += 1;
      }
      blocks.push({ kind: 'list', ordered: true, items });
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (
        !cur ||
        cur.startsWith('```') ||
        /^#{1,3}\s+/.test(cur) ||
        cur.startsWith('> ') ||
        /^[-*]\s+/.test(cur) ||
        /^\d+\.\s+/.test(cur)
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({
        kind: 'paragraph',
        children: tokenizeMarkdownInline(paraLines.join(' ')),
      });
    }
  }

  return blocks;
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
