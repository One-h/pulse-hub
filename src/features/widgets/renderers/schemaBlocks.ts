import { sanitizeCssColor } from '../catalog/configSchema';
import { resolveSemanticTone, unescapeDoubleEscapedNewlines } from './richTextUtils';
import { coerceRichBlocks } from './coerceRichBlocks';
import type {
  RichBarChartBlock,
  RichBarChartItem,
  RichBarChartOrientation,
  RichLogEntry,
  RichMediaCompareBlock,
  RichMediaCompareEndpoint,
  RichMediaCompareGalleryItem,
  RichMediaCompareMode,
  RichSketchStyle,
  RichTableCellValue,
  RichTableColumn,
  RichTableRow,
  RichTimelineItemStatus,
  RichTone,
  WidgetPermissions,
} from '@contracts';

export { coerceRichBlocks, resolveSemanticTone, unescapeDoubleEscapedNewlines };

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

export type RichSurfaceMode = 'card' | 'whiteboard';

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

function findFirstSketchStyle(blocks: unknown, depth = 0): RichSketchStyle | null {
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
): RichSketchStyle {
  if (!state) return 'clean';
  if (typeof state.inkStyle === 'string') {
    const norm = state.inkStyle.trim().toLowerCase();
    if (norm === 'hand') return 'hand';
    if (norm === 'clean') return 'clean';
  }
  return findFirstSketchStyle(state.blocks) ?? 'clean';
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

/**
 * Resolve a cell value for `col` in `row`:
 * - Array rows resolve by column index `row[colIndex]`.
 * - Object rows match `row[col.key]` first, falling back to `row[col.label]` when `col.label !== col.key`.
 */
export function resolveTableCellValue(
  row: RichTableRow | unknown,
  col: RichTableColumn,
  colIndex: number,
): RichTableCellValue | undefined {
  if (Array.isArray(row)) {
    const val = row[colIndex];
    return val === null ? undefined : (val as RichTableCellValue | undefined);
  }
  if (row && typeof row === 'object') {
    const record = row as Record<string, RichTableCellValue | null | undefined>;
    if (Object.prototype.hasOwnProperty.call(record, col.key) && record[col.key] != null) {
      return record[col.key] ?? undefined;
    }
    if (
      col.label !== col.key &&
      Object.prototype.hasOwnProperty.call(record, col.label) &&
      record[col.label] != null
    ) {
      return record[col.label] ?? undefined;
    }
  }
  return undefined;
}

export type ComputedBarChartItem = Omit<
  RichBarChartItem,
  'compareLabel' | 'compareValue' | 'hint' | 'tone' | 'valueLabel'
> & {
  compareValue?: number;
  compareLabel?: string;
  valueLabel?: string;
  tone: RichTone;
  hasExplicitTone: boolean;
  hint?: string;
  deltaPercent: number | null;
  deltaLabel: string | null;
  deltaTone: RichTone | null;
};

export type ComputedBarChart = Omit<
  RichBarChartBlock,
  'faded' | 'id' | 'items' | 'label' | 'max' | 'orientation' | 'showDelta' | 'unit'
> & {
  label?: string;
  unit?: string;
  orientation: RichBarChartOrientation;
  items: ComputedBarChartItem[];
  max: number;
  showDelta: boolean;
  hasComparison: boolean;
};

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
 * Compute chart scale, delta percentages, and display metadata from a canonical `RichBarChartBlock`.
 */
export function computeBarChartMetrics(block: RichBarChartBlock): ComputedBarChart {
  const orientation: RichBarChartOrientation =
    block.orientation === 'vertical' ? 'vertical' : 'horizontal';
  const label = trimOptionalString(block.label);
  const unit = trimOptionalString(block.unit);
  const showDelta = block.showDelta !== false;

  const items: ComputedBarChartItem[] = [];
  for (const entry of block.items ?? []) {
    if (!entry || typeof entry.label !== 'string') continue;
    const itemLabel = entry.label.trim();
    if (!itemLabel) continue;

    const value = Number.isFinite(entry.value) ? Math.max(0, entry.value) : 0;
    const compareValue =
      typeof entry.compareValue === 'number' && Number.isFinite(entry.compareValue)
        ? Math.max(0, entry.compareValue)
        : undefined;

    const hasExplicitTone = entry.tone != null;
    const tone: RichTone = entry.tone ?? 'accent';

    let deltaPercent: number | null = null;
    let deltaLabel: string | null = null;
    let deltaTone: RichTone | null = null;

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
    typeof block.max === 'number' && Number.isFinite(block.max) && block.max > 0 ? block.max : null;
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

export type ResolvedMediaCompareEndpoint = Omit<RichMediaCompareEndpoint, 'label'> & {
  label?: string;
  validation: ImageValidationResult;
};

export type ResolvedMediaCompareGalleryItem = Omit<RichMediaCompareGalleryItem, 'caption' | 'tag'> & {
  caption?: string;
  tag?: string;
  validation: ImageValidationResult;
};

export interface ResolvedMediaCompare {
  label?: string;
  mode: RichMediaCompareMode;
  before: ResolvedMediaCompareEndpoint | null;
  after: ResolvedMediaCompareEndpoint | null;
  initialPosition: number;
  items: ResolvedMediaCompareGalleryItem[];
  columns: 2 | 3;
}

function resolveMediaEndpoint(
  endpoint: RichMediaCompareEndpoint | null | undefined,
  permissions: WidgetPermissions,
): ResolvedMediaCompareEndpoint | null {
  if (!endpoint || typeof endpoint.src !== 'string') return null;
  const src = endpoint.src.trim();
  if (!src) return null;
  return {
    src,
    label: trimOptionalString(endpoint.label),
    validation: validateImageSource(src, permissions),
  };
}

/**
 * Resolve mode selection, slider clamp, and image permission validation for a `RichMediaCompareBlock`.
 */
export function resolveMediaCompareView(
  block: RichMediaCompareBlock,
  permissions: WidgetPermissions = { network: [] },
): ResolvedMediaCompare {
  const label = trimOptionalString(block.label);
  const before = resolveMediaEndpoint(block.before, permissions);
  const after = resolveMediaEndpoint(block.after, permissions);

  const items: ResolvedMediaCompareGalleryItem[] = [];
  for (const entry of block.items ?? []) {
    if (!entry || typeof entry.src !== 'string') continue;
    const src = entry.src.trim();
    if (!src) continue;
    items.push({
      src,
      caption: trimOptionalString(entry.caption),
      tag: trimOptionalString(entry.tag),
      validation: validateImageSource(src, permissions),
    });
  }

  let mode: RichMediaCompareMode;
  if (block.mode === 'slider' || block.mode === 'gallery') {
    mode = block.mode;
  } else if (before && after) {
    mode = 'slider';
  } else if (items.length > 0) {
    mode = 'gallery';
  } else if (before || after) {
    mode = 'slider';
  } else {
    mode = 'gallery';
  }

  const rawPos = block.initialPosition;
  const initialPosition =
    typeof rawPos === 'number' && Number.isFinite(rawPos)
      ? Math.min(100, Math.max(0, rawPos))
      : 50;

  const columns: 2 | 3 = block.columns === 3 ? 3 : 2;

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

export function timelineStatusDefaultTone(status: RichTimelineItemStatus): RichTone {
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

export function inferLogLevelFromMessage(message: string): RichTone {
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

export function formatLogEntriesForCopy(entries: RichLogEntry[]): string {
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
    const currentChecked =
      typeof item.checked === 'boolean'
        ? item.checked
        : typeof item.done === 'boolean'
          ? item.done
          : false;
    const nextChecked = !currentChecked;
    const nextItem: Record<string, unknown> = { ...item, checked: nextChecked };
    if ('done' in nextItem) {
      nextItem.done = nextChecked;
    }
    nextItems[itemIndex] = nextItem;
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
  layoutSketchBlock,
  MAX_SKETCH_COORD,
  MAX_SKETCH_DIM,
  MAX_SKETCH_HEIGHT,
  MAX_SKETCH_PNG_EDGE_PX,
  MAX_SKETCH_SHAPES,
  MIN_READABLE_SKETCH_SCALE,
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
  type SketchPoint,
  type SketchRenderScene,
  type SketchZoomPreference,
} from './schema-blocks/sketchLayout';
