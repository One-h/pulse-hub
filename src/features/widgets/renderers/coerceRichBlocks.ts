/**
 * Frontend ingestion boundary for `state.blocks` (`RichBlock[]`).
 *
 * Why this module must remain alongside Rust `RichBlock` serde normalization (`crates/hub-contracts/src/blocks/`):
 * Several runtime data paths produce or forward `state.blocks` without passing through Rust `DeliverService`
 * or `RichBlock` serde deserialization:
 * 1. Widget `logic.js` Web Worker sandbox (`widgetsBusHandlers['*']` / `refreshWidgetsForLocale` -> `runLogicInSandbox`
 *    -> `widgetRuntimeStore`), including built-in widgets (e.g. `com.pulsehub.gh-actions`, `git-status` `aiBlocks`)
 *    and live artifact `buildLiveLogicJs` wrappers that copy external HTTP/WS Push (`POST /api/v1/push/{topic}`)
 *    `payload.blocks` directly into `state.blocks` (`saveWidgetState` persists untyped JSON `Value` in SQLite).
 * 2. AI action backfill (`crates/core-bus/src/bus/actions.rs::backfill_ai_action_result`), which writes structured
 *    action JSON into `widget_states` without depending on `hub-contracts::blocks::RichBlock`.
 * 3. Browser preview mode (`src/platform/preview/previewWorkspaceHandlers.ts`), which simulates workspace state in TS.
 * 4. Legacy `widget_states` rows persisted before `#426`/`#429` schema normalization.
 *
 * Conformance with Rust `RichBlock` serde is enforced by shared fixtures in `fixtures/rich-blocks/`
 * (`crates/hub-contracts/tests/rich_blocks_conformance.rs` & `tests/rich-blocks-conformance.test.ts`).
 */
import type {
  RichBarChartBlock,
  RichBarChartItem,
  RichBlock,
  RichCalloutBlock,
  RichChecklistBlock,
  RichChecklistItem,
  RichFlowBlock,
  RichFlowDirection,
  RichFlowEdge,
  RichFlowGroup,
  RichFlowNode,
  RichFlowNodeShape,
  RichFlowNodeState,
  RichGridBlock,
  RichKpiBlock,
  RichKpiItem,
  RichRowBlock,
  RichSketchAlign,
  RichSketchBlock,
  RichSketchColor,
  RichSketchLayout,
  RichSketchShape,
  RichSketchShapeKind,
  RichSketchStyle,
  RichTabItem,
  RichTableCellObject,
  RichTableCellValue,
  RichTableColumn,
  RichTableRow,
  RichTabsBlock,
  RichTimelineBlock,
  RichTimelineItem,
  RichTimelineItemStatus,
  RichTone,
} from '@contracts';
import {
  DEFAULT_SKETCH_HEIGHT,
  DEFAULT_SKETCH_WIDTH,
  MAX_SKETCH_COORD,
  MAX_SKETCH_DIM,
  MAX_SKETCH_FONT_SIZE,
  MAX_SKETCH_HEIGHT,
  MAX_SKETCH_POINTS_PER_SHAPE,
  MAX_SKETCH_SHAPES,
  MAX_SKETCH_WIDTH,
  MIN_SKETCH_COORD,
  MIN_SKETCH_FONT_SIZE,
  MIN_SKETCH_HEIGHT,
  MIN_SKETCH_WIDTH,
} from './schema-blocks/sketchLayout';
import { parseSemanticTone, unescapeDoubleEscapedNewlines } from './richTextUtils';

const MAX_COERCE_DEPTH = 8;
const MAX_FLOW_NODES = 120;
const MAX_FLOW_EDGES = 300;
const MAX_FLOW_GROUPS = 40;
const MAX_FLOW_ID_LEN = 128;
const MAX_FLOW_LABEL_LEN = 200;
const MAX_FLOW_SUBLABEL_LEN = 400;
const MAX_SKETCH_ID_LEN = 128;
const MAX_SKETCH_TITLE_LEN = 200;
const MAX_SKETCH_SUBTITLE_LEN = 400;
const MAX_SKETCH_LABEL_LEN = 200;
const MAX_SKETCH_TEXT_LEN = 2000;

const SKETCH_COLORS_SET = new Set<RichSketchColor>([
  'default',
  'gray',
  'red',
  'orange',
  'yellow',
  'green',
  'teal',
  'blue',
  'violet',
  'pink',
]);

const SKETCH_KINDS_SET = new Set<RichSketchShapeKind>([
  'rect',
  'ellipse',
  'line',
  'arrow',
  'text',
  'polygon',
  'curve',
]);

const SKETCH_COLOR_ALIASES: Record<string, RichSketchColor> = {
  info: 'blue',
  primary: 'blue',
  active: 'blue',
  sky: 'blue',
  azure: 'blue',
  success: 'green',
  ok: 'green',
  done: 'green',
  emerald: 'green',
  mint: 'green',
  warning: 'orange',
  warn: 'orange',
  pending: 'orange',
  amber: 'orange',
  gold: 'orange',
  danger: 'red',
  error: 'red',
  failed: 'red',
  critical: 'red',
  rose: 'red',
  crimson: 'red',
  accent: 'violet',
  purple: 'violet',
  indigo: 'violet',
  lavender: 'violet',
  cyan: 'teal',
  aqua: 'teal',
  turquoise: 'teal',
  magenta: 'pink',
  fuchsia: 'pink',
  muted: 'gray',
  secondary: 'gray',
  neutral: 'gray',
  slate: 'gray',
  zinc: 'gray',
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function trimOptionalString(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function coerceBoolean(raw: unknown): boolean | undefined {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return raw !== 0;
  if (typeof raw === 'string') {
    const norm = raw.trim().toLowerCase();
    if (norm === 'true' || norm === '1' || norm === 'yes') return true;
    if (norm === 'false' || norm === '0' || norm === 'no' || norm === '') return false;
  }
  return undefined;
}

function sanitizeSingleLine(raw: unknown, maxLen: number): string | undefined {
  if (typeof raw !== 'string') return undefined;
  let cleaned = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code === 0x0a || code === 0x0d || code === 0x09) {
      cleaned += ' ';
    } else if (code >= 0x20 && code !== 0x7f) {
      cleaned += raw[i];
    }
  }
  const trimmed = cleaned.trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

function sanitizeMultilineText(raw: unknown, maxLen: number): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const unescaped = unescapeDoubleEscapedNewlines(raw);
  const norm = unescaped.replace(/\r\n?/g, '\n');
  let cleaned = '';
  for (let i = 0; i < norm.length; i += 1) {
    const code = norm.charCodeAt(i);
    if (code === 0x0a || (code >= 0x20 && code !== 0x7f)) {
      cleaned += norm[i];
    }
  }
  const trimmed = cleaned.trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

function clampFiniteNumber(raw: unknown, min: number, max: number): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  return Math.min(max, Math.max(min, raw));
}

function clampIntRange(raw: unknown, min: number, max: number): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  return Math.round(Math.min(max, Math.max(min, raw)));
}

function coerceOptionalTone(raw: unknown): RichTone | undefined {
  return typeof raw === 'string' ? parseSemanticTone(raw) : undefined;
}

function parseHexRgb(lower: string): [number, number, number] | null {
  if (!lower.startsWith('#')) return null;
  const hex = lower.slice(1);
  if (/^[0-9a-f]{3}$/.test(hex)) {
    return [
      Number.parseInt(hex[0], 16) * 17,
      Number.parseInt(hex[1], 16) * 17,
      Number.parseInt(hex[2], 16) * 17,
    ];
  }
  if (/^[0-9a-f]{6}$/.test(hex)) {
    return [
      Number.parseInt(hex.slice(0, 2), 16),
      Number.parseInt(hex.slice(2, 4), 16),
      Number.parseInt(hex.slice(4, 6), 16),
    ];
  }
  return null;
}

function mapRgbToSketchColor(r: number, g: number, b: number): RichSketchColor {
  const maxU8 = Math.max(r, g, b);
  const minU8 = Math.min(r, g, b);
  const rf = r / 255;
  const gf = g / 255;
  const bf = b / 255;
  const maxF = maxU8 / 255;
  const minF = minU8 / 255;
  const delta = maxF - minF;
  const l = (maxF + minF) / 2;

  if (maxU8 === minU8) {
    return l <= 0.1 || l >= 0.88 ? 'default' : 'gray';
  }

  const denom = 1 - Math.abs(2 * l - 1);
  const s = denom > 0 ? delta / denom : 0;
  if (delta < 0.08 || s < 0.18) {
    return l <= 0.1 || l >= 0.88 ? 'default' : 'gray';
  }

  let h =
    maxU8 === r
      ? 60 * (((gf - bf) / delta) % 6)
      : maxU8 === g
        ? 60 * ((bf - rf) / delta + 2)
        : 60 * ((rf - gf) / delta + 4);
  if (h < 0) h += 360;

  if (h < 15 || h >= 340) return 'red';
  if (h < 40) return 'orange';
  if (h < 70) return 'yellow';
  if (h < 166) return 'green';
  if (h < 196) return 'teal';
  if (h < 248) return 'blue';
  if (h < 290) return 'violet';
  return 'pink';
}

function coerceSketchColor(raw: unknown): RichSketchColor {
  if (typeof raw !== 'string') return 'default';
  const norm = raw.trim().toLowerCase();
  if (!norm) return 'default';
  if (SKETCH_COLORS_SET.has(norm as RichSketchColor)) {
    return norm as RichSketchColor;
  }
  const alias = SKETCH_COLOR_ALIASES[norm];
  if (alias) return alias;
  const rgb = parseHexRgb(norm);
  if (rgb) {
    return mapRgbToSketchColor(rgb[0], rgb[1], rgb[2]);
  }
  return 'default';
}

function coerceSketchStyle(raw: unknown): RichSketchStyle {
  return typeof raw === 'string' && raw.trim().toLowerCase() === 'hand' ? 'hand' : 'clean';
}

function coerceSketchLayout(raw: unknown): RichSketchLayout {
  return typeof raw === 'string' && raw.trim().toLowerCase() === 'stack' ? 'stack' : 'free';
}

function coerceSketchAlign(raw: unknown, fallback: RichSketchAlign): RichSketchAlign {
  if (typeof raw !== 'string') return fallback;
  const s = raw.trim().toLowerCase();
  return s === 'left' || s === 'center' || s === 'right' ? s : fallback;
}

function coerceFlowShape(raw: unknown): RichFlowNodeShape {
  if (typeof raw !== 'string') return 'rect';
  const s = raw.trim().toLowerCase();
  if (s === 'ellipse' || s === 'circle' || s === 'oval') return 'ellipse';
  if (s === 'diamond' || s === 'rhombus') return 'diamond';
  return 'rect';
}

function coerceFlowState(raw: unknown): RichFlowNodeState | undefined {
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

function coerceTimelineStatus(raw: unknown): RichTimelineItemStatus {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'done' || s === 'completed' || s === 'complete' || s === 'success' || s === 'passed' || s === 'ok') {
    return 'done';
  }
  if (s === 'active' || s === 'running' || s === 'in_progress' || s === 'in-progress' || s === 'current') {
    return 'active';
  }
  if (s === 'warning' || s === 'warn' || s === 'degraded') return 'warning';
  if (s === 'error' || s === 'failed' || s === 'fail' || s === 'danger' || s === 'critical') return 'error';
  return 'pending';
}

function coerceKpiBlock(rec: Record<string, unknown>): RichKpiBlock & { type: 'kpi' } {
  const id = trimOptionalString(rec.id);
  const faded = typeof rec.faded === 'boolean' ? rec.faded : undefined;
  const label = trimOptionalString(rec.label) ?? trimOptionalString(rec.title);
  const hint = trimOptionalString(rec.hint);

  let items: RichKpiItem[] | undefined;
  if (Array.isArray(rec.items)) {
    items = [];
    for (const entry of rec.items) {
      if (!isPlainRecord(entry)) continue;
      const itemLabel = trimOptionalString(entry.label) ?? trimOptionalString(entry.title);
      if (!itemLabel) continue;
      const val = entry.value;
      if (typeof val !== 'string' && !(typeof val === 'number' && Number.isFinite(val))) {
        continue;
      }
      const itemHint = trimOptionalString(entry.hint);
      items.push({
        id: trimOptionalString(entry.id),
        label: itemLabel,
        value: val,
        unit: trimOptionalString(entry.unit),
        delta: trimOptionalString(entry.delta),
        deltaTone: coerceOptionalTone(entry.deltaTone),
        tone: coerceOptionalTone(entry.tone),
        hint: itemHint ? unescapeDoubleEscapedNewlines(itemHint) : undefined,
      });
    }
  }

  const rawCols = rec.columns;
  const columns =
    typeof rawCols === 'number' && Number.isFinite(rawCols)
      ? Math.round(Math.min(4, Math.max(1, rawCols)))
      : undefined;

  const value =
    typeof rec.value === 'string' || (typeof rec.value === 'number' && Number.isFinite(rec.value))
      ? rec.value
      : undefined;

  return {
    type: 'kpi',
    ...(id !== undefined ? { id } : {}),
    ...(faded !== undefined ? { faded } : {}),
    ...(label !== undefined ? { label } : {}),
    ...(value !== undefined ? { value } : {}),
    ...(trimOptionalString(rec.unit) !== undefined ? { unit: trimOptionalString(rec.unit) } : {}),
    ...(trimOptionalString(rec.delta) !== undefined ? { delta: trimOptionalString(rec.delta) } : {}),
    ...(coerceOptionalTone(rec.deltaTone) !== undefined ? { deltaTone: coerceOptionalTone(rec.deltaTone) } : {}),
    ...(coerceOptionalTone(rec.tone) !== undefined ? { tone: coerceOptionalTone(rec.tone) } : {}),
    ...(hint !== undefined ? { hint: unescapeDoubleEscapedNewlines(hint) } : {}),
    ...(columns !== undefined ? { columns } : {}),
    ...(items !== undefined ? { items } : {}),
  };
}

function coerceTableCellValue(raw: unknown): RichTableCellValue | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'string') return unescapeDoubleEscapedNewlines(raw);
  if (isPlainRecord(raw) && 'text' in raw) {
    const rawText = raw.text;
    const text =
      typeof rawText === 'number' && Number.isFinite(rawText)
        ? rawText
        : unescapeDoubleEscapedNewlines(String(rawText ?? ''));
    const cell: RichTableCellObject = {
      text,
      tone: coerceOptionalTone(raw.tone),
      badge: typeof raw.badge === 'boolean' ? raw.badge : undefined,
    };
    return cell;
  }
  return String(raw);
}

function coerceTableBlock(rec: Record<string, unknown>): RichBlock {
  const columns: RichTableColumn[] = [];
  if (Array.isArray(rec.columns)) {
    for (let idx = 0; idx < rec.columns.length; idx += 1) {
      const entry = rec.columns[idx];
      if (typeof entry === 'string') {
        const trimmed = entry.trim();
        if (trimmed) {
          columns.push({ key: trimmed, label: trimmed });
        }
        continue;
      }
      if (!isPlainRecord(entry)) continue;
      const key = trimOptionalString(entry.key);
      const label = trimOptionalString(entry.label) ?? trimOptionalString(entry.title);
      const resolvedKey = key ?? label;
      const resolvedLabel = label ?? key;
      if (!resolvedKey || !resolvedLabel) continue;
      const align =
        entry.align === 'left' || entry.align === 'center' || entry.align === 'right'
          ? entry.align
          : undefined;
      columns.push({
        key: resolvedKey,
        label: resolvedLabel,
        align,
        width: trimOptionalString(entry.width),
      });
    }
  }

  const rows: RichTableRow[] = [];
  if (Array.isArray(rec.rows)) {
    for (const row of rec.rows) {
      if (Array.isArray(row)) {
        rows.push(row.map((c) => coerceTableCellValue(c)));
      } else if (isPlainRecord(row)) {
        const outRow: Record<string, RichTableCellValue | null> = {};
        for (const [k, v] of Object.entries(row)) {
          outRow[k] = coerceTableCellValue(v);
        }
        rows.push(outRow);
      }
    }
  }

  return {
    type: 'table',
    id: trimOptionalString(rec.id),
    faded: typeof rec.faded === 'boolean' ? rec.faded : undefined,
    label: trimOptionalString(rec.label),
    columns,
    rows,
    compact: typeof rec.compact === 'boolean' ? rec.compact : undefined,
  };
}

function coerceChecklistBlock(rec: Record<string, unknown>): RichChecklistBlock & { type: 'checklist' } {
  const items: RichChecklistItem[] = [];
  if (Array.isArray(rec.items)) {
    for (const entry of rec.items) {
      if (typeof entry === 'string') {
        const trimmed = trimOptionalString(entry);
        if (trimmed) {
          items.push({ label: unescapeDoubleEscapedNewlines(trimmed), checked: false });
        }
        continue;
      }
      if (!isPlainRecord(entry)) continue;
      const rawLabel =
        trimOptionalString(entry.label) ??
        trimOptionalString(entry.text) ??
        trimOptionalString(entry.title);
      if (!rawLabel) continue;
      const checked = coerceBoolean(entry.checked) ?? coerceBoolean(entry.done) ?? false;
      const rawMeta = trimOptionalString(entry.meta);
      items.push({
        id: trimOptionalString(entry.id),
        label: unescapeDoubleEscapedNewlines(rawLabel),
        checked,
        meta: rawMeta ? unescapeDoubleEscapedNewlines(rawMeta) : undefined,
        tone: coerceOptionalTone(entry.tone),
      });
    }
  }

  return {
    type: 'checklist',
    id: trimOptionalString(rec.id),
    faded: typeof rec.faded === 'boolean' ? rec.faded : undefined,
    label: trimOptionalString(rec.label),
    items,
  };
}

function coerceCalloutBlock(
  rec: Record<string, unknown>,
): (RichCalloutBlock & { type: 'callout' }) | null {
  const title = trimOptionalString(rec.title);
  if (!title) return null;
  const rawDetail =
    trimOptionalString(rec.detail) ??
    trimOptionalString(rec.text) ??
    trimOptionalString(rec.content) ??
    trimOptionalString(rec.body);
  return {
    type: 'callout',
    id: trimOptionalString(rec.id),
    faded: typeof rec.faded === 'boolean' ? rec.faded : undefined,
    title,
    detail: rawDetail ? unescapeDoubleEscapedNewlines(rawDetail) : undefined,
    badge: trimOptionalString(rec.badge),
    tone: coerceOptionalTone(rec.tone),
  };
}

function coerceTimelineBlock(rec: Record<string, unknown>): RichTimelineBlock & { type: 'timeline' } {
  const items: RichTimelineItem[] = [];
  if (Array.isArray(rec.items)) {
    for (const entry of rec.items) {
      if (!isPlainRecord(entry)) continue;
      const title = trimOptionalString(entry.title);
      if (!title) continue;
      const rawDetail = trimOptionalString(entry.detail);
      items.push({
        id: trimOptionalString(entry.id),
        title,
        status: typeof entry.status === 'string' ? coerceTimelineStatus(entry.status) : undefined,
        time: trimOptionalString(entry.time),
        detail: rawDetail ? unescapeDoubleEscapedNewlines(rawDetail) : undefined,
        badge: trimOptionalString(entry.badge),
        tone: coerceOptionalTone(entry.tone),
      });
    }
  }
  return {
    type: 'timeline',
    id: trimOptionalString(rec.id),
    faded: typeof rec.faded === 'boolean' ? rec.faded : undefined,
    label: trimOptionalString(rec.label),
    compact: typeof rec.compact === 'boolean' ? rec.compact : undefined,
    items,
  };
}

function coerceBarChartBlock(rec: Record<string, unknown>): RichBarChartBlock & { type: 'bar_chart' } {
  const items: RichBarChartItem[] = [];
  if (Array.isArray(rec.items)) {
    for (const entry of rec.items) {
      if (!isPlainRecord(entry)) continue;
      const label = trimOptionalString(entry.label);
      if (!label) continue;
      const value = typeof entry.value === 'number' && Number.isFinite(entry.value) ? entry.value : 0;
      const compareValue =
        typeof entry.compareValue === 'number' && Number.isFinite(entry.compareValue)
          ? entry.compareValue
          : undefined;
      items.push({
        label,
        value,
        compareValue,
        compareLabel: trimOptionalString(entry.compareLabel),
        valueLabel: trimOptionalString(entry.valueLabel),
        tone: coerceOptionalTone(entry.tone),
        hint: trimOptionalString(entry.hint),
      });
    }
  }
  return {
    type: 'bar_chart',
    id: trimOptionalString(rec.id),
    faded: typeof rec.faded === 'boolean' ? rec.faded : undefined,
    label: trimOptionalString(rec.label),
    unit: trimOptionalString(rec.unit),
    orientation: rec.orientation === 'vertical' ? 'vertical' : rec.orientation === 'horizontal' ? 'horizontal' : undefined,
    items,
    max: typeof rec.max === 'number' && Number.isFinite(rec.max) ? rec.max : undefined,
    showDelta: typeof rec.showDelta === 'boolean' ? rec.showDelta : undefined,
  };
}

function coerceFlowBlock(rec: Record<string, unknown>): RichFlowBlock & { type: 'flow' } {
  const rawDir = typeof rec.direction === 'string' ? rec.direction.trim().toUpperCase() : '';
  const direction: RichFlowDirection = rawDir === 'TB' || rawDir === 'DOWN' ? 'TB' : 'LR';

  let groups: RichFlowGroup[] | undefined;
  if (Array.isArray(rec.groups)) {
    const seenGroupIds = new Set<string>();
    groups = [];
    for (const g of rec.groups.slice(0, MAX_FLOW_GROUPS)) {
      if (!isPlainRecord(g)) continue;
      const gid = trimOptionalString(g.id);
      if (!gid || gid.length > MAX_FLOW_ID_LEN || seenGroupIds.has(gid)) continue;
      seenGroupIds.add(gid);
      groups.push({
        id: gid,
        label:
          sanitizeSingleLine(g.label, MAX_FLOW_LABEL_LEN) ??
          sanitizeSingleLine(g.title, MAX_FLOW_LABEL_LEN),
        color: typeof g.color === 'string' ? coerceSketchColor(g.color) : undefined,
      });
    }
  }

  const nodes: RichFlowNode[] = [];
  if (Array.isArray(rec.nodes)) {
    const seenNodeIds = new Set<string>();
    const rawNodes = rec.nodes.slice(0, MAX_FLOW_NODES);
    for (let idx = 0; idx < rawNodes.length; idx += 1) {
      const n = rawNodes[idx];
      if (!isPlainRecord(n)) continue;
      let nid: string;
      if (typeof n.id === 'string') {
        const trimmed = n.id.trim();
        if (!trimmed) continue;
        nid = trimmed.slice(0, MAX_FLOW_ID_LEN);
      } else {
        nid = `node-${idx}`;
      }
      if (seenNodeIds.has(nid)) continue;
      seenNodeIds.add(nid);
      const label =
        sanitizeMultilineText(n.label, MAX_FLOW_LABEL_LEN) ??
        sanitizeMultilineText(n.text, MAX_FLOW_LABEL_LEN) ??
        sanitizeMultilineText(n.title, MAX_FLOW_LABEL_LEN) ??
        nid;
      nodes.push({
        id: nid,
        label,
        sublabel:
          sanitizeMultilineText(n.sublabel, MAX_FLOW_SUBLABEL_LEN) ??
          sanitizeMultilineText(n.sub, MAX_FLOW_SUBLABEL_LEN),
        shape: typeof n.shape === 'string' ? coerceFlowShape(n.shape) : undefined,
        color: typeof n.color === 'string' ? coerceSketchColor(n.color) : undefined,
        state: coerceFlowState(n.state),
        tone: coerceOptionalTone(n.tone),
        group: sanitizeSingleLine(n.group, MAX_FLOW_ID_LEN),
        targetTab: sanitizeSingleLine(n.targetTab, MAX_FLOW_ID_LEN),
      });
    }
  }

  const edges: RichFlowEdge[] = [];
  if (Array.isArray(rec.edges)) {
    for (const e of rec.edges.slice(0, MAX_FLOW_EDGES)) {
      if (!isPlainRecord(e)) continue;
      const from = sanitizeSingleLine(e.from, MAX_FLOW_ID_LEN);
      const to = sanitizeSingleLine(e.to, MAX_FLOW_ID_LEN);
      if (!from || !to) continue;
      edges.push({
        id: sanitizeSingleLine(e.id, MAX_FLOW_ID_LEN),
        from,
        to,
        label: sanitizeSingleLine(e.label, MAX_FLOW_LABEL_LEN),
        dashed: e.dashed === true ? true : undefined,
        tone: coerceOptionalTone(e.tone),
        color: typeof e.color === 'string' ? coerceSketchColor(e.color) : undefined,
      });
    }
  }

  return {
    type: 'flow',
    id: trimOptionalString(rec.id),
    faded: typeof rec.faded === 'boolean' ? rec.faded : undefined,
    label:
      sanitizeSingleLine(rec.label, MAX_FLOW_LABEL_LEN) ??
      sanitizeSingleLine(rec.title, MAX_FLOW_LABEL_LEN),
    style: typeof rec.style === 'string' ? coerceSketchStyle(rec.style) : undefined,
    direction,
    groups,
    nodes,
    edges,
  };
}

function coercePoint(raw: unknown): [number, number] | null {
  if (Array.isArray(raw) && raw.length >= 2) {
    const x = clampFiniteNumber(raw[0], MIN_SKETCH_COORD, MAX_SKETCH_COORD);
    const y = clampFiniteNumber(raw[1], MIN_SKETCH_COORD, MAX_SKETCH_COORD);
    if (x !== undefined && y !== undefined) {
      return [x, y];
    }
    return null;
  }
  if (isPlainRecord(raw)) {
    const x = clampFiniteNumber(raw.x, MIN_SKETCH_COORD, MAX_SKETCH_COORD);
    const y = clampFiniteNumber(raw.y, MIN_SKETCH_COORD, MAX_SKETCH_COORD);
    if (x !== undefined && y !== undefined) {
      return [x, y];
    }
  }
  return null;
}

function shouldAutoStackCoercedShapes(shapes: readonly RichSketchShape[]): boolean {
  let hasSpatial = false;
  for (const s of shapes) {
    if (s.kind === 'arrow' || s.kind === 'line' || s.kind === 'curve') continue;
    hasSpatial = true;
    const hasCoords =
      s.x !== undefined || s.y !== undefined || (Array.isArray(s.points) && s.points.length > 0);
    if (hasCoords) return false;
  }
  return hasSpatial;
}

function coerceSketchBlock(rec: Record<string, unknown>): RichSketchBlock & { type: 'sketch' } {
  const shapes: RichSketchShape[] = [];
  if (Array.isArray(rec.shapes)) {
    const rawShapes = rec.shapes.slice(0, MAX_SKETCH_SHAPES);
    for (let idx = 0; idx < rawShapes.length; idx += 1) {
      const s = rawShapes[idx];
      if (!isPlainRecord(s)) continue;
      const rawKind = typeof s.kind === 'string' ? s.kind.trim().toLowerCase() : '';
      if (!SKETCH_KINDS_SET.has(rawKind as RichSketchShapeKind)) continue;
      const kind = rawKind as RichSketchShapeKind;
      const text =
        sanitizeMultilineText(s.text, MAX_SKETCH_TEXT_LEN) ??
        sanitizeMultilineText(s.content, MAX_SKETCH_TEXT_LEN);
      const label = sanitizeMultilineText(s.label, MAX_SKETCH_LABEL_LEN);
      const defaultAlign: RichSketchAlign =
        kind === 'text' || (kind === 'rect' && Boolean(label && text)) ? 'left' : 'center';
      const coercedPoints = Array.isArray(s.points)
        ? s.points
            .slice(0, MAX_SKETCH_POINTS_PER_SHAPE)
            .map(coercePoint)
            .filter((p): p is [number, number] => p !== null)
        : [];
      const points = coercedPoints.length > 0 ? coercedPoints : undefined;
      const w =
        clampFiniteNumber(s.w, 0, MAX_SKETCH_DIM) ??
        clampFiniteNumber(s.width, 0, MAX_SKETCH_DIM);
      const h =
        clampFiniteNumber(s.h, 0, MAX_SKETCH_DIM) ??
        clampFiniteNumber(s.height, 0, MAX_SKETCH_DIM);

      shapes.push({
        id: trimOptionalString(s.id)?.slice(0, MAX_SKETCH_ID_LEN) ?? `shape-${idx}`,
        kind,
        x: clampFiniteNumber(s.x, MIN_SKETCH_COORD, MAX_SKETCH_COORD),
        y: clampFiniteNumber(s.y, MIN_SKETCH_COORD, MAX_SKETCH_COORD),
        w,
        h,
        points,
        from: sanitizeSingleLine(s.from, MAX_SKETCH_ID_LEN),
        to: sanitizeSingleLine(s.to, MAX_SKETCH_ID_LEN),
        group: sanitizeSingleLine(s.group, MAX_SKETCH_ID_LEN),
        columns: clampIntRange(s.columns, 1, 2),
        text,
        label,
        size: clampFiniteNumber(s.size, MIN_SKETCH_FONT_SIZE, MAX_SKETCH_FONT_SIZE),
        align: typeof s.align === 'string' ? coerceSketchAlign(s.align, defaultAlign) : undefined,
        color: coerceSketchColor(s.color),
        fill: s.fill === true ? true : undefined,
        dashed: s.dashed === true ? true : undefined,
      });
    }
  }

  const layout: RichSketchLayout =
    coerceSketchLayout(rec.layout) === 'stack' || shouldAutoStackCoercedShapes(shapes)
      ? 'stack'
      : 'free';
  const maxH = layout === 'stack' ? MAX_SKETCH_DIM : MAX_SKETCH_HEIGHT;
  const width =
    rec.width === undefined || rec.width === null
      ? undefined
      : (clampFiniteNumber(rec.width, MIN_SKETCH_WIDTH, MAX_SKETCH_WIDTH) ?? DEFAULT_SKETCH_WIDTH);
  const height =
    rec.height === undefined || rec.height === null
      ? undefined
      : (clampFiniteNumber(rec.height, MIN_SKETCH_HEIGHT, maxH) ??
        (layout === 'free' ? DEFAULT_SKETCH_HEIGHT : undefined));

  return {
    type: 'sketch',
    id: trimOptionalString(rec.id),
    faded: typeof rec.faded === 'boolean' ? rec.faded : undefined,
    title: sanitizeSingleLine(rec.title, MAX_SKETCH_TITLE_LEN),
    subtitle: sanitizeSingleLine(rec.subtitle, MAX_SKETCH_SUBTITLE_LEN),
    width,
    height,
    style: coerceSketchStyle(rec.style),
    layout,
    columns: clampIntRange(rec.columns, 1, 2),
    shapes,
  };
}

function coerceSingleRichBlock(raw: unknown, depth: number): RichBlock | null {
  if (depth > MAX_COERCE_DEPTH || !isPlainRecord(raw)) return null;
  const rawType = typeof raw.type === 'string' ? raw.type.trim() : '';
  if (!rawType) return null;

  switch (rawType) {
    case 'kpi':
      return coerceKpiBlock(raw);
    case 'table':
      return coerceTableBlock(raw);
    case 'checklist':
      return coerceChecklistBlock(raw);
    case 'callout':
      return coerceCalloutBlock(raw);
    case 'timeline':
      return coerceTimelineBlock(raw);
    case 'bar_chart':
      return coerceBarChartBlock(raw);
    case 'flow':
      return coerceFlowBlock(raw);
    case 'sketch':
      return coerceSketchBlock(raw);
    case 'progress':
      return {
        ...(raw as unknown as RichBlock & { type: 'progress' }),
        type: 'progress',
        tone: coerceOptionalTone(raw.tone),
      };
    case 'sparkline':
      return {
        ...(raw as unknown as RichBlock & { type: 'sparkline' }),
        type: 'sparkline',
        values: Array.isArray(raw.values)
          ? raw.values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
          : [],
        tone: coerceOptionalTone(raw.tone),
      };
    case 'row': {
      const rawChildren = Array.isArray(raw.children)
        ? raw.children
        : Array.isArray(raw.blocks)
          ? raw.blocks
          : [];
      const rowBlock: RichRowBlock & { type: 'row' } = {
        type: 'row',
        id: trimOptionalString(raw.id),
        faded: typeof raw.faded === 'boolean' ? raw.faded : undefined,
        gap: raw.gap === 'xs' || raw.gap === 'sm' || raw.gap === 'md' ? raw.gap : undefined,
        align: raw.align === 'start' || raw.align === 'center' || raw.align === 'stretch' ? raw.align : undefined,
        children: coerceRichBlocksInternal(rawChildren, depth + 1),
      };
      return rowBlock;
    }
    case 'grid': {
      const rawChildren = Array.isArray(raw.children)
        ? raw.children
        : Array.isArray(raw.blocks)
          ? raw.blocks
          : [];
      const gridBlock: RichGridBlock & { type: 'grid' } = {
        type: 'grid',
        id: trimOptionalString(raw.id),
        faded: typeof raw.faded === 'boolean' ? raw.faded : undefined,
        columns: typeof raw.columns === 'number' && Number.isFinite(raw.columns) ? raw.columns : undefined,
        gap: raw.gap === 'xs' || raw.gap === 'sm' || raw.gap === 'md' ? raw.gap : undefined,
        children: coerceRichBlocksInternal(rawChildren, depth + 1),
      };
      return gridBlock;
    }
    case 'tabs': {
      const rawTabs = Array.isArray(raw.tabs) ? raw.tabs : [];
      const tabs: RichTabItem[] = [];
      for (const t of rawTabs) {
        if (!isPlainRecord(t)) continue;
        const tid = trimOptionalString(t.id);
        const label = trimOptionalString(t.label);
        if (!tid || !label) continue;
        tabs.push({
          id: tid,
          label,
          badge: trimOptionalString(t.badge),
          blocks: coerceRichBlocksInternal(t.blocks, depth + 1),
        });
      }
      const tabsBlock: RichTabsBlock & { type: 'tabs' } = {
        type: 'tabs',
        id: trimOptionalString(raw.id),
        faded: typeof raw.faded === 'boolean' ? raw.faded : undefined,
        defaultTab: trimOptionalString(raw.defaultTab),
        activeTab: trimOptionalString(raw.activeTab),
        tabs,
      };
      return tabsBlock;
    }
    case 'status_grid':
    case 'log':
    case 'image':
    case 'markdown':
    case 'media_compare':
      return raw as unknown as RichBlock;
    default:
      if (rawType.toLowerCase() === 'diagram') {
        return coerceFlowBlock(raw);
      }
      return { ...raw, type: rawType };
  }
}

function coerceRichBlocksInternal(raw: unknown, depth: number): RichBlock[] {
  if (depth > MAX_COERCE_DEPTH || !Array.isArray(raw)) return [];
  const out: RichBlock[] = [];
  for (const item of raw) {
    const coerced = coerceSingleRichBlock(item, depth);
    if (coerced) out.push(coerced);
  }
  return out;
}

/**
 * Single ingestion boundary for untrusted / external-push `state.blocks` (e.g. HTTP Push API
 * or `logic.js` workers that bypass Rust `DeliverService` / `RichBlock` serde normalization).
 */
export function coerceRichBlocks(raw: unknown): RichBlock[] {
  return coerceRichBlocksInternal(raw, 0);
}
