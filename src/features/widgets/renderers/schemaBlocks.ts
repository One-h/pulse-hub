import { sanitizeCssColor } from '../catalog/configSchema';
import { normalizeSketchColor, normalizeSketchStyle } from './schema-blocks/sketchLayout';
import type { WidgetPermissions } from '@contracts';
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
} from '@shared/ui/safeMarkdown';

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
  faded?: boolean;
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
  faded?: boolean;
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
  faded?: boolean;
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
  faded?: boolean;
  label?: string;
  columns?: number;
  items: StatusGridItem[];
}

export interface MarkdownBlock {
  type: 'markdown';
  id?: string;
  faded?: boolean;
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
  faded?: boolean;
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
  faded?: boolean;
  label?: string;
  entries: Array<LogEntry | string>;
  maxHeight?: number;
  autoScroll?: boolean;
}

export interface ImageBlock {
  type: 'image';
  id?: string;
  faded?: boolean;
  src: string;
  alt?: string;
  caption?: string;
  height?: number;
  fit?: 'contain' | 'cover';
}

export interface RowBlock {
  type: 'row';
  id?: string;
  faded?: boolean;
  gap?: 'xs' | 'sm' | 'md';
  align?: 'start' | 'center' | 'stretch';
  children?: SchemaBlock[];
  blocks?: SchemaBlock[];
}

export interface GridBlock {
  type: 'grid';
  id?: string;
  faded?: boolean;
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
  faded?: boolean;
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
  faded?: boolean;
  label?: string;
  items: ChecklistItem[];
}

export type BarChartOrientation = 'horizontal' | 'vertical';

export interface BarChartItem {
  label: string;
  value: number;
  compareValue?: number;
  compareLabel?: string;
  valueLabel?: string;
  tone?: string;
  hint?: string;
}

export interface BarChartBlock {
  type: 'bar_chart';
  id?: string;
  faded?: boolean;
  label?: string;
  unit?: string;
  orientation?: BarChartOrientation;
  items: BarChartItem[];
  max?: number;
  showDelta?: boolean;
}

export type MediaCompareMode = 'slider' | 'gallery';

export interface MediaCompareEndpoint {
  src: string;
  label?: string;
}

export interface MediaCompareGalleryItem {
  src: string;
  caption?: string;
  tag?: string;
}

export interface MediaCompareBlock {
  type: 'media_compare';
  id?: string;
  faded?: boolean;
  label?: string;
  mode?: MediaCompareMode;
  before?: MediaCompareEndpoint;
  after?: MediaCompareEndpoint;
  initialPosition?: number;
  items?: MediaCompareGalleryItem[];
  columns?: 2 | 3;
}

export type TimelineItemStatus = 'done' | 'active' | 'pending' | 'warning' | 'error';

export interface TimelineItem {
  id?: string;
  title: string;
  status?: TimelineItemStatus;
  time?: string;
  detail?: string;
  badge?: string;
  tone?: string;
}

export interface TimelineBlock {
  type: 'timeline';
  id?: string;
  faded?: boolean;
  label?: string;
  compact?: boolean;
  items: TimelineItem[];
}

export interface CalloutBlock {
  type: 'callout';
  id?: string;
  faded?: boolean;
  title: string;
  detail?: string;
  text?: string;
  content?: string;
  body?: string;
  badge?: string;
  tone?: SchemaTone;
}

export type FlowDirection = 'LR' | 'TB';
export type FlowNodeShape = 'rect' | 'ellipse' | 'diamond';
export type FlowNodeState = 'todo' | 'doing' | 'done' | 'failed' | 'dim';

export interface FlowGroupItem {
  id: string;
  label?: string;
  color?: SketchColor;
}

export interface FlowNodeItem {
  id: string;
  label: string;
  sublabel?: string;
  sub?: string;
  shape?: FlowNodeShape;
  color?: SketchColor;
  state?: FlowNodeState;
  tone?: SchemaTone;
  group?: string;
  targetTab?: string;
}

export interface FlowEdgeItem {
  id?: string;
  from: string;
  to: string;
  label?: string;
  dashed?: boolean;
  tone?: SchemaTone;
  color?: SketchColor;
}

export interface FlowBlock {
  type: 'flow';
  id?: string;
  faded?: boolean;
  label?: string;
  title?: string;
  style?: SketchStyle;
  direction?: FlowDirection;
  groups?: FlowGroupItem[];
  nodes: FlowNodeItem[];
  edges: FlowEdgeItem[];
}

export type RichSurfaceMode = 'card' | 'whiteboard';
export type SketchStyle = 'clean' | 'hand';
export type SketchLayoutMode = 'free' | 'stack';
export type SketchAlign = 'left' | 'center' | 'right';
export type SketchShapeKind =
  | 'rect'
  | 'ellipse'
  | 'line'
  | 'arrow'
  | 'text'
  | 'polygon'
  | 'curve';
export type SketchColor =
  | 'default'
  | 'gray'
  | 'red'
  | 'orange'
  | 'yellow'
  | 'green'
  | 'teal'
  | 'blue'
  | 'violet'
  | 'pink';
export type SketchPoint = [number, number];

export interface SketchShape {
  id: string;
  kind: SketchShapeKind;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  width?: number;
  height?: number;
  points?: SketchPoint[];
  from?: string;
  to?: string;
  group?: string;
  columns?: number;
  text?: string;
  content?: string;
  label?: string;
  size?: number;
  align?: SketchAlign;
  color?: SketchColor;
  fill?: boolean;
  dashed?: boolean;
}

export interface SketchBlock {
  type: 'sketch';
  id?: string;
  faded?: boolean;
  title?: string;
  subtitle?: string;
  width?: number;
  height?: number;
  style?: SketchStyle;
  layout?: SketchLayoutMode;
  columns?: number;
  shapes: SketchShape[];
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
  | ChecklistBlock
  | BarChartBlock
  | MediaCompareBlock
  | TimelineBlock
  | CalloutBlock
  | FlowBlock
  | SketchBlock;

export type BlockPath = Array<number | string>;

export interface RichReplayMotionSignal {
  epoch: number;
  animateForward: boolean;
  stepSeq?: number;
  addedBlockIds: ReadonlySet<string>;
  addedShapeIds: ReadonlySet<string>;
}

export function hasWhiteboardVisualBlock(blocks: unknown, depth = 0): boolean {
  if (depth > 8 || !Array.isArray(blocks)) return false;
  for (const block of blocks) {
    if (!block || typeof block !== 'object' || Array.isArray(block)) continue;
    const rec = block as Record<string, unknown>;
    if (rec.type === 'sketch' || rec.type === 'flow' || rec.type === 'diagram') return true;
    if (rec.type === 'row' || rec.type === 'grid') {
      if (
        hasWhiteboardVisualBlock(rec.children, depth + 1) ||
        hasWhiteboardVisualBlock(rec.blocks, depth + 1)
      ) {
        return true;
      }
    } else if (rec.type === 'tabs' && Array.isArray(rec.tabs)) {
      for (const tab of rec.tabs) {
        if (
          tab &&
          typeof tab === 'object' &&
          !Array.isArray(tab) &&
          hasWhiteboardVisualBlock((tab as Record<string, unknown>).blocks, depth + 1)
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

export function hasSketchBlock(blocks: unknown, depth = 0): boolean {
  if (depth > 8 || !Array.isArray(blocks)) return false;
  for (const block of blocks) {
    if (!block || typeof block !== 'object' || Array.isArray(block)) continue;
    const rec = block as Record<string, unknown>;
    if (rec.type === 'sketch') return true;
    if (rec.type === 'row' || rec.type === 'grid') {
      if (hasSketchBlock(rec.children, depth + 1) || hasSketchBlock(rec.blocks, depth + 1)) {
        return true;
      }
    } else if (rec.type === 'tabs' && Array.isArray(rec.tabs)) {
      for (const tab of rec.tabs) {
        if (
          tab &&
          typeof tab === 'object' &&
          !Array.isArray(tab) &&
          hasSketchBlock((tab as Record<string, unknown>).blocks, depth + 1)
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

export function resolveRichSurfaceMode(
  state: Record<string, unknown> | null | undefined,
): RichSurfaceMode {
  if (!state) return 'card';
  if (typeof state.surface === 'string') {
    const norm = state.surface.trim().toLowerCase();
    if (norm === 'card') return 'card';
    if (norm === 'whiteboard') return 'whiteboard';
  }
  return hasWhiteboardVisualBlock(state.blocks) ? 'whiteboard' : 'card';
}

function findFirstSketchStyle(blocks: unknown, depth = 0): SketchStyle | null {
  if (depth > 8 || !Array.isArray(blocks)) return null;
  for (const block of blocks) {
    if (!block || typeof block !== 'object' || Array.isArray(block)) continue;
    const rec = block as Record<string, unknown>;
    if (rec.type === 'sketch' || rec.type === 'flow' || rec.type === 'diagram') {
      if (typeof rec.style === 'string' && rec.style.trim().toLowerCase() === 'hand') {
        return 'hand';
      }
      if (rec.type === 'sketch' || typeof rec.style === 'string') {
        return 'clean';
      }
    }
    if (rec.type === 'row' || rec.type === 'grid') {
      const found =
        findFirstSketchStyle(rec.children, depth + 1) ??
        findFirstSketchStyle(rec.blocks, depth + 1);
      if (found) return found;
    } else if (rec.type === 'tabs' && Array.isArray(rec.tabs)) {
      for (const tab of rec.tabs) {
        if (tab && typeof tab === 'object' && !Array.isArray(tab)) {
          const found = findFirstSketchStyle((tab as Record<string, unknown>).blocks, depth + 1);
          if (found) return found;
        }
      }
    }
  }
  return null;
}

export function resolveRichInkStyle(
  state: Record<string, unknown> | null | undefined,
): SketchStyle {
  if (!state) return 'clean';
  if (typeof state.inkStyle === 'string') {
    const norm = state.inkStyle.trim().toLowerCase();
    if (norm === 'hand') return 'hand';
    if (norm === 'clean') return 'clean';
  }
  return findFirstSketchStyle(state.blocks) ?? 'clean';
}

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

const SAFE_LOCAL_ASSET_PATH_RE =
  /^(?:\.\/|\/)assets\/[A-Za-z0-9._/-]+\.(?:png|jpe?g|gif|webp|avif|bmp|ico)$/i;

const SAFE_RASTER_EXT_RE = /\.(?:png|jpe?g|gif|webp|avif|bmp|ico)$/i;
const DANGEROUS_SVG_EXT_RE = /\.svgz?$/i;

export type ImageValidationResult =
  | { ok: true; src: string }
  | { ok: false; reason: string };

function isSafeBlobImageUrl(trimmed: string): boolean {
  const rest = trimmed.slice(5);
  if (!rest || /[\s<>"'`]/.test(rest)) {
    return false;
  }
  const restLower = rest.toLowerCase();
  if (
    !restLower.startsWith('http://') &&
    !restLower.startsWith('https://') &&
    !restLower.startsWith('tauri://') &&
    !restLower.startsWith('null/')
  ) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'blob:';
  } catch {
    return false;
  }
}

function isSafeControlledLocalAsset(trimmed: string): boolean {
  if (trimmed.includes('..') || trimmed.includes('\\') || /[\s<>"'`?#]/.test(trimmed)) {
    return false;
  }
  if (SAFE_LOCAL_ASSET_PATH_RE.test(trimmed)) {
    return true;
  }
  if (trimmed.toLowerCase().startsWith('asset://localhost/')) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'asset:' || parsed.hostname !== 'localhost') {
        return false;
      }
      const decodedPath = decodeURIComponent(parsed.pathname);
      if (decodedPath.includes('..') || decodedPath.includes('\\')) {
        return false;
      }
      return SAFE_RASTER_EXT_RE.test(decodedPath) && !DANGEROUS_SVG_EXT_RE.test(decodedPath);
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Validate `image` and `media_compare` source URLs against strict sandbox policy:
 * - Safe raster `data:image/*` URLs (explicitly blocking `data:image/svg+xml` and `data:text/*`)
 * - Safe `blob:` object URLs (`http(s)://`, `tauri://`, or opaque `null/` origin)
 * - Controlled local raster assets (`/assets/*`, `./assets/*`, or `asset://localhost/*`, rejecting `..` and `.svg`)
 * - Or `http:`/`https:` URLs whose host is explicitly allowed in `manifest.permissions.network` (blocking `.svg`).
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
  if (lower.startsWith('javascript:') || lower.startsWith('vbscript:')) {
    return { ok: false, reason: 'unsafe script URL scheme is blocked' };
  }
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

  if (lower.startsWith('blob:')) {
    if (!isSafeBlobImageUrl(trimmed)) {
      return { ok: false, reason: 'invalid blob image URL' };
    }
    return { ok: true, src: trimmed };
  }

  if (trimmed.startsWith('/assets/') || trimmed.startsWith('./assets/') || lower.startsWith('asset://')) {
    if (!isSafeControlledLocalAsset(trimmed)) {
      return { ok: false, reason: 'unsafe or non-raster local asset path' };
    }
    return { ok: true, src: trimmed };
  }

  const permCheck = validateImageUrlPermissions(trimmed, permissions);
  if (!permCheck.ok) {
    return { ok: false, reason: permCheck.error };
  }
  try {
    const parsed = new URL(trimmed);
    if (DANGEROUS_SVG_EXT_RE.test(decodeURIComponent(parsed.pathname))) {
      return { ok: false, reason: 'remote SVG image URL is blocked to prevent SVG script XSS' };
    }
  } catch {
    return { ok: false, reason: 'invalid image URL' };
  }
  return { ok: true, src: trimmed };
}

function validateImageUrlPermissions(
  rawUrl: string,
  permissions: WidgetPermissions,
): { ok: true } | { ok: false; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, error: `invalid URL '${rawUrl}'` };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: `unsupported URL scheme '${parsed.protocol}'` };
  }

  const hostOnly = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!hostOnly) {
    return { ok: false, error: `missing host in '${rawUrl}'` };
  }
  if (hostOnly === '169.254.169.254') {
    return { ok: false, error: `blocked cloud metadata host: ${hostOnly}` };
  }

  for (const entry of permissions.network ?? []) {
    if (entry.includes('*')) {
      return { ok: false, error: `wildcard host '${entry}' is forbidden in permissions.network` };
    }
  }

  const authority = parsed.port ? `${hostOnly}:${parsed.port}` : hostOnly;
  const allowed = (permissions.network ?? []).some(
    (entry) => entry === authority || entry === hostOnly,
  );
  if (!allowed) {
    return {
      ok: false,
      error: `host '${authority}' is not declared in permissions.network`,
    };
  }
  return { ok: true };
}

function trimOptionalString(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export interface NormalizedBarChartItem {
  label: string;
  value: number;
  compareValue?: number;
  compareLabel?: string;
  valueLabel?: string;
  tone: SchemaTone;
  hasExplicitTone: boolean;
  hint?: string;
  deltaPercent: number | null;
  deltaLabel: string | null;
  deltaTone: SchemaTone | null;
}

export interface NormalizedBarChart {
  label?: string;
  unit?: string;
  orientation: BarChartOrientation;
  items: NormalizedBarChartItem[];
  max: number;
  showDelta: boolean;
  hasComparison: boolean;
}

export function formatBarChartDeltaPercent(value: number, compareValue: number): {
  deltaPercent: number | null;
  deltaLabel: string | null;
} {
  if (!Number.isFinite(value) || !Number.isFinite(compareValue) || compareValue < 0 || value < 0) {
    return { deltaPercent: null, deltaLabel: null };
  }
  if (compareValue === 0) {
    if (value === 0) {
      return { deltaPercent: 0, deltaLabel: '0%' };
    }
    return { deltaPercent: null, deltaLabel: null };
  }
  const pct = Number((((value - compareValue) / compareValue) * 100).toFixed(4));
  if (!Number.isFinite(pct)) {
    return { deltaPercent: null, deltaLabel: null };
  }
  if (Math.abs(pct) < 0.05) {
    return { deltaPercent: 0, deltaLabel: '0%' };
  }
  if (Math.abs(pct) < 1) {
    const fixed = pct.toFixed(1);
    return { deltaPercent: pct, deltaLabel: `${pct > 0 ? '+' : ''}${fixed}%` };
  }
  const rounded = Math.round(pct);
  return {
    deltaPercent: pct,
    deltaLabel: `${rounded > 0 ? '+' : ''}${rounded}%`,
  };
}

export function formatBarChartNumber(value: number, unit?: string): string {
  const formatted = Number.isInteger(value)
    ? String(value)
    : Number(value.toFixed(2)).toString();
  return unit ? `${formatted}${unit}` : formatted;
}

/**
 * Safely normalize a `bar_chart` block with bounds clamping, finite-number guards,
 * auto-max calculation, and before/after delta percentage computation.
 */
export function normalizeBarChartBlock(block: Partial<BarChartBlock> | unknown): NormalizedBarChart {
  const rec = isPlainRecord(block) ? block : {};
  const orientation: BarChartOrientation =
    rec.orientation === 'vertical' ? 'vertical' : 'horizontal';
  const label = trimOptionalString(rec.label);
  const unit = trimOptionalString(rec.unit);
  const showDelta = rec.showDelta !== false;

  const rawItems = Array.isArray(rec.items) ? rec.items : [];
  const items: NormalizedBarChartItem[] = [];

  for (const entry of rawItems) {
    if (!isPlainRecord(entry)) continue;
    const itemLabel = trimOptionalString(entry.label);
    if (!itemLabel) continue;

    const rawVal = entry.value;
    const value = typeof rawVal === 'number' && Number.isFinite(rawVal) ? Math.max(0, rawVal) : 0;

    const rawCompare = entry.compareValue;
    const compareValue =
      typeof rawCompare === 'number' && Number.isFinite(rawCompare)
        ? Math.max(0, rawCompare)
        : undefined;

    const hasExplicitTone = typeof entry.tone === 'string' && entry.tone.trim().length > 0;
    const tone = hasExplicitTone ? normalizeTone(entry.tone, 'accent') : 'accent';

    let deltaPercent: number | null = null;
    let deltaLabel: string | null = null;
    let deltaTone: SchemaTone | null = null;

    if (compareValue !== undefined) {
      const computed = formatBarChartDeltaPercent(value, compareValue);
      deltaPercent = computed.deltaPercent;
      deltaLabel = computed.deltaLabel;
      if (deltaPercent !== null) {
        if (hasExplicitTone) {
          deltaTone = tone;
        } else if (deltaPercent < -0.05) {
          deltaTone = 'success';
        } else if (deltaPercent > 0.05) {
          deltaTone = 'accent';
        } else {
          deltaTone = 'muted';
        }
      }
    }

    items.push({
      label: itemLabel,
      value,
      compareValue,
      compareLabel: trimOptionalString(entry.compareLabel),
      valueLabel: trimOptionalString(entry.valueLabel),
      tone,
      hasExplicitTone,
      hint: trimOptionalString(entry.hint),
      deltaPercent,
      deltaLabel,
      deltaTone,
    });
  }

  let dataMax = 0;
  for (const item of items) {
    if (item.value > dataMax) dataMax = item.value;
    if (item.compareValue !== undefined && item.compareValue > dataMax) {
      dataMax = item.compareValue;
    }
  }

  const explicitMax =
    typeof rec.max === 'number' && Number.isFinite(rec.max) && rec.max > 0 ? rec.max : null;
  const max = explicitMax !== null ? explicitMax : dataMax > 0 ? dataMax : 1;

  return {
    label,
    unit,
    orientation,
    items,
    max,
    showDelta,
    hasComparison: items.some((item) => item.compareValue !== undefined),
  };
}

export interface NormalizedMediaCompareEndpoint {
  src: string;
  label?: string;
  validation: ImageValidationResult;
}

export interface NormalizedMediaCompareGalleryItem {
  src: string;
  caption?: string;
  tag?: string;
  validation: ImageValidationResult;
}

export interface NormalizedMediaCompare {
  label?: string;
  mode: MediaCompareMode;
  before: NormalizedMediaCompareEndpoint | null;
  after: NormalizedMediaCompareEndpoint | null;
  initialPosition: number;
  items: NormalizedMediaCompareGalleryItem[];
  columns: 2 | 3;
}

function normalizeMediaEndpoint(
  raw: unknown,
  permissions: WidgetPermissions,
): NormalizedMediaCompareEndpoint | null {
  if (!isPlainRecord(raw)) return null;
  const src = typeof raw.src === 'string' ? raw.src.trim() : '';
  if (!src) return null;
  return {
    src,
    label: trimOptionalString(raw.label),
    validation: validateImageSource(src, permissions),
  };
}

/**
 * Safely normalize a `media_compare` block:
 * - Infers `slider` vs `gallery` when `mode` is omitted
 * - Clamps `initialPosition` to [0, 100] (default 50)
 * - Validates every image URL via `validateImageSource`.
 */
export function normalizeMediaCompareBlock(
  block: Partial<MediaCompareBlock> | unknown,
  permissions: WidgetPermissions = { network: [] },
): NormalizedMediaCompare {
  const rec = isPlainRecord(block) ? block : {};
  const label = trimOptionalString(rec.label);
  const before = normalizeMediaEndpoint(rec.before, permissions);
  const after = normalizeMediaEndpoint(rec.after, permissions);

  const rawItems = Array.isArray(rec.items) ? rec.items : [];
  const items: NormalizedMediaCompareGalleryItem[] = [];
  for (const entry of rawItems) {
    if (!isPlainRecord(entry)) continue;
    const src = typeof entry.src === 'string' ? entry.src.trim() : '';
    if (!src) continue;
    items.push({
      src,
      caption: trimOptionalString(entry.caption),
      tag: trimOptionalString(entry.tag),
      validation: validateImageSource(src, permissions),
    });
  }

  let mode: MediaCompareMode;
  if (rec.mode === 'slider' || rec.mode === 'gallery') {
    mode = rec.mode;
  } else if (before && after) {
    mode = 'slider';
  } else if (items.length > 0) {
    mode = 'gallery';
  } else if (before || after) {
    mode = 'slider';
  } else {
    mode = 'gallery';
  }

  const rawPos = rec.initialPosition;
  const initialPosition =
    typeof rawPos === 'number' && Number.isFinite(rawPos)
      ? Math.min(100, Math.max(0, rawPos))
      : 50;

  const columns: 2 | 3 = rec.columns === 3 ? 3 : 2;

  return {
    label,
    mode,
    before,
    after,
    initialPosition,
    items,
    columns,
  };
}

export interface NormalizedTimelineItem {
  id?: string;
  title: string;
  status: TimelineItemStatus;
  time?: string;
  detail?: string;
  badge?: string;
  tone: SchemaTone;
}

export interface NormalizedTimeline {
  label?: string;
  compact: boolean;
  items: NormalizedTimelineItem[];
}

export function normalizeTimelineStatus(raw: unknown): TimelineItemStatus {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'done' || s === 'completed' || s === 'complete' || s === 'success' || s === 'passed' || s === 'ok') {
    return 'done';
  }
  if (s === 'active' || s === 'running' || s === 'in_progress' || s === 'in-progress' || s === 'current') {
    return 'active';
  }
  if (s === 'warning' || s === 'warn' || s === 'degraded') {
    return 'warning';
  }
  if (s === 'error' || s === 'failed' || s === 'fail' || s === 'danger' || s === 'critical') {
    return 'error';
  }
  return 'pending';
}

export function timelineStatusDefaultTone(status: TimelineItemStatus): SchemaTone {
  switch (status) {
    case 'done':
      return 'success';
    case 'active':
      return 'accent';
    case 'warning':
      return 'warning';
    case 'error':
      return 'danger';
    case 'pending':
    default:
      return 'muted';
  }
}

/**
 * Safely normalize a `timeline` block, filtering malformed items and resolving
 * canonical statuses and default semantic tones.
 */
export function normalizeTimelineBlock(block: Partial<TimelineBlock> | unknown): NormalizedTimeline {
  const rec = isPlainRecord(block) ? block : {};
  const label = trimOptionalString(rec.label);
  const compact = Boolean(rec.compact);
  const rawItems = Array.isArray(rec.items) ? rec.items : [];
  const items: NormalizedTimelineItem[] = [];

  for (const entry of rawItems) {
    if (!isPlainRecord(entry)) continue;
    const title = trimOptionalString(entry.title);
    if (!title) continue;
    const status = normalizeTimelineStatus(entry.status);
    const defaultTone = timelineStatusDefaultTone(status);
    const tone =
      typeof entry.tone === 'string' && entry.tone.trim().length > 0
        ? normalizeTone(entry.tone, defaultTone)
        : defaultTone;

    items.push({
      id: trimOptionalString(entry.id),
      title,
      status,
      time: trimOptionalString(entry.time),
      detail: trimOptionalString(entry.detail),
      badge: trimOptionalString(entry.badge),
      tone,
    });
  }

  return {
    label,
    compact,
    items,
  };
}

export interface NormalizedCallout {
  title: string;
  detail?: string;
  badge?: string;
  tone: SchemaTone;
}

/**
 * Safely normalize a `callout` conclusion / alert banner block.
 * Supports `detail` with fallback aliases `text`, `content`, and `body`.
 * Returns null when `title` is missing or blank.
 */
export function normalizeCalloutBlock(
  block: Partial<CalloutBlock> | unknown,
): NormalizedCallout | null {
  const rec = isPlainRecord(block) ? block : {};
  const title = trimOptionalString(rec.title);
  if (!title) return null;

  const tone =
    typeof rec.tone === 'string' && rec.tone.trim().length > 0
      ? normalizeTone(rec.tone, 'accent')
      : 'accent';

  const detail =
    trimOptionalString(rec.detail) ??
    trimOptionalString(rec.text) ??
    trimOptionalString(rec.content) ??
    trimOptionalString(rec.body);

  return {
    title,
    detail,
    badge: trimOptionalString(rec.badge),
    tone,
  };
}

export interface NormalizedFlowGroup {
  id: string;
  label?: string;
  color: SketchColor;
}

export interface NormalizedFlowNode {
  id: string;
  label: string;
  sublabel?: string;
  shape: FlowNodeShape;
  color: SketchColor;
  hasExplicitColor: boolean;
  state?: FlowNodeState;
  tone: SchemaTone;
  hasExplicitTone: boolean;
  group?: string;
  targetTab?: string;
}

export interface NormalizedFlowEdge {
  id: string;
  from: string;
  to: string;
  label?: string;
  dashed: boolean;
  tone?: SchemaTone;
  color?: SketchColor;
}

export interface NormalizedFlow {
  id?: string;
  label?: string;
  style?: SketchStyle;
  direction: FlowDirection;
  groups: NormalizedFlowGroup[];
  nodes: NormalizedFlowNode[];
  edges: NormalizedFlowEdge[];
}

function normalizeFlowNodeShape(raw: unknown): FlowNodeShape {
  if (typeof raw !== 'string') return 'rect';
  const s = raw.trim().toLowerCase();
  if (s === 'ellipse' || s === 'circle' || s === 'oval') return 'ellipse';
  if (s === 'diamond' || s === 'rhombus') return 'diamond';
  return 'rect';
}

function normalizeFlowNodeState(raw: unknown): FlowNodeState | undefined {
  if (typeof raw !== 'string') return undefined;
  const s = raw.trim().toLowerCase();
  if (s === 'todo' || s === 'pending' || s === 'queued') return 'todo';
  if (s === 'doing' || s === 'active' || s === 'running' || s === 'in_progress' || s === 'in-progress') {
    return 'doing';
  }
  if (s === 'done' || s === 'completed' || s === 'complete' || s === 'success' || s === 'ok') {
    return 'done';
  }
  if (s === 'failed' || s === 'fail' || s === 'error') return 'failed';
  if (s === 'dim' || s === 'muted' || s === 'faded' || s === 'skipped') return 'dim';
  return undefined;
}

function toneToSketchColor(tone: SchemaTone): SketchColor {
  switch (tone) {
    case 'success':
      return 'green';
    case 'warning':
      return 'orange';
    case 'danger':
      return 'red';
    case 'accent':
      return 'blue';
    case 'muted':
      return 'gray';
  }
}

function stateToToneAndColor(state: FlowNodeState): { tone: SchemaTone; color: SketchColor } {
  switch (state) {
    case 'done':
      return { tone: 'success', color: 'green' };
    case 'doing':
      return { tone: 'accent', color: 'blue' };
    case 'failed':
      return { tone: 'danger', color: 'red' };
    case 'dim':
      return { tone: 'muted', color: 'gray' };
    case 'todo':
    default:
      return { tone: 'muted', color: 'default' };
  }
}

function sketchColorToTone(color: SketchColor): SchemaTone | null {
  switch (color) {
    case 'green':
    case 'teal':
      return 'success';
    case 'orange':
    case 'yellow':
      return 'warning';
    case 'red':
    case 'pink':
      return 'danger';
    case 'blue':
    case 'violet':
      return 'accent';
    case 'gray':
      return 'muted';
    case 'default':
    default:
      return null;
  }
}

/**
 * Safely normalize a `flow` (or `diagram` alias) causal/topology diagram block:
 * - Normalizes `direction` (`"right" -> "LR"`, `"down" -> "TB"`)
 * - Normalizes `shape`, `color` (10-color palette + aliases), `state`, `sublabel ?? sub`, and `groups`
 * - Deduplicates nodes by id and drops dangling edges whose `from` or `to` does not exist
 * - Preserves self-loops so the layout engine can render them safely
 */
export function normalizeFlowBlock(block: Partial<FlowBlock> | unknown): NormalizedFlow {
  const rec = isPlainRecord(block) ? block : {};
  const id = trimOptionalString(rec.id);
  const label = trimOptionalString(rec.label) ?? trimOptionalString(rec.title);
  const style =
    typeof rec.style === 'string' && rec.style.trim()
      ? normalizeSketchStyle(rec.style)
      : undefined;
  const rawDir = typeof rec.direction === 'string' ? rec.direction.trim().toUpperCase() : '';
  const direction: FlowDirection = rawDir === 'TB' || rawDir === 'DOWN' ? 'TB' : 'LR';

  const rawGroups = Array.isArray(rec.groups) ? rec.groups : [];
  const seenGroupIds = new Set<string>();
  const groups: NormalizedFlowGroup[] = [];
  for (const entry of rawGroups) {
    if (!isPlainRecord(entry)) continue;
    const gid = trimOptionalString(entry.id);
    if (!gid || seenGroupIds.has(gid)) continue;
    seenGroupIds.add(gid);
    groups.push({
      id: gid,
      label: trimOptionalString(entry.label) ?? trimOptionalString(entry.title),
      color: normalizeSketchColor(entry.color),
    });
  }

  const rawNodes = Array.isArray(rec.nodes) ? rec.nodes : [];
  const seenNodeIds = new Set<string>();
  const nodes: NormalizedFlowNode[] = [];

  for (const entry of rawNodes) {
    if (!isPlainRecord(entry)) continue;
    const nid = trimOptionalString(entry.id);
    const nodeLabel = trimOptionalString(entry.label) ?? trimOptionalString(entry.text);
    if (!nid || !nodeLabel || seenNodeIds.has(nid)) continue;
    seenNodeIds.add(nid);

    const shape = normalizeFlowNodeShape(entry.shape);
    const state = normalizeFlowNodeState(entry.state);
    const hasExplicitColor = typeof entry.color === 'string' && entry.color.trim().length > 0;
    const explicitToneStr = typeof entry.tone === 'string' && entry.tone.trim().length > 0;

    let tone: SchemaTone = 'muted';
    let hasExplicitTone = false;
    let color: SketchColor = 'default';

    if (explicitToneStr) {
      tone = normalizeTone(entry.tone, 'accent');
      hasExplicitTone = true;
      color = hasExplicitColor ? normalizeSketchColor(entry.color) : toneToSketchColor(tone);
    } else if (hasExplicitColor) {
      color = normalizeSketchColor(entry.color);
      const mappedTone = sketchColorToTone(color);
      if (mappedTone) {
        tone = mappedTone;
        hasExplicitTone = true;
      } else if (state) {
        const fromState = stateToToneAndColor(state);
        tone = fromState.tone;
        hasExplicitTone = state !== 'todo';
      }
    } else if (state) {
      const fromState = stateToToneAndColor(state);
      tone = fromState.tone;
      color = fromState.color;
      hasExplicitTone = state !== 'todo';
    }

    const group = trimOptionalString(entry.group);
    if (group && !seenGroupIds.has(group)) {
      seenGroupIds.add(group);
      groups.push({ id: group, label: group, color: 'gray' });
    }

    nodes.push({
      id: nid,
      label: nodeLabel,
      sublabel: trimOptionalString(entry.sublabel) ?? trimOptionalString(entry.sub),
      shape,
      color,
      hasExplicitColor: hasExplicitColor || Boolean(state && color !== 'default') || hasExplicitTone,
      state,
      tone,
      hasExplicitTone,
      group,
      targetTab: trimOptionalString(entry.targetTab),
    });
  }

  const rawEdges = Array.isArray(rec.edges) ? rec.edges : [];
  const edges: NormalizedFlowEdge[] = [];

  for (let idx = 0; idx < rawEdges.length; idx += 1) {
    const entry = rawEdges[idx];
    if (!isPlainRecord(entry)) continue;
    const from = trimOptionalString(entry.from);
    const to = trimOptionalString(entry.to);
    if (!from || !to) continue;
    // Drop dangling edges safely
    if (!seenNodeIds.has(from) || !seenNodeIds.has(to)) continue;

    const tone =
      typeof entry.tone === 'string' && entry.tone.trim().length > 0
        ? normalizeTone(entry.tone, 'accent')
        : undefined;
    const color =
      typeof entry.color === 'string' && entry.color.trim().length > 0
        ? normalizeSketchColor(entry.color)
        : tone
          ? toneToSketchColor(tone)
          : undefined;

    edges.push({
      id: trimOptionalString(entry.id) ?? `edge-${idx}-${from}-${to}`,
      from,
      to,
      label: trimOptionalString(entry.label),
      dashed: Boolean(entry.dashed),
      tone,
      color,
    });
  }

  return {
    id,
    label,
    style,
    direction,
    groups,
    nodes,
    edges,
  };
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

export {
  buildSketchRenderScene,
  computeRequiredClosedShapeHeight,
  computeSketchDisplayLayout,
  computeSketchPngExportSize,
  hashSketchSeed,
  MAX_SKETCH_COORD,
  MAX_SKETCH_DIM,
  MAX_SKETCH_HEIGHT,
  MAX_SKETCH_PNG_EDGE_PX,
  MAX_SKETCH_SHAPES,
  MIN_READABLE_SKETCH_SCALE,
  normalizeSketchBlock,
  normalizeSketchColor,
  normalizeSketchLayout,
  normalizeSketchStyle,
  SKETCH_COLORS,
  SKETCH_LAYOUTS,
  SKETCH_SHAPE_KINDS,
  wrapSketchText,
  type NormalizedSketchBlock,
  type NormalizedSketchShape,
  type RenderedSketchShape,
  type SketchDisplayLayout,
  type SketchDisplayMode,
  type SketchPngExportSize,
  type SketchRenderScene,
  type SketchZoomPreference,
} from './schema-blocks/sketchLayout';
