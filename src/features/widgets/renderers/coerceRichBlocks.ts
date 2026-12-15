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
import { resolveSemanticTone, unescapeDoubleEscapedNewlines } from './richTextUtils';

const MAX_COERCE_DEPTH = 8;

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

function coerceOptionalTone(raw: unknown): RichTone | undefined {
  const s = trimOptionalString(raw);
  return s ? resolveSemanticTone(s, 'accent') : undefined;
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
        status: coerceTimelineStatus(entry.status),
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

  const groups: RichFlowGroup[] | undefined = Array.isArray(rec.groups)
    ? rec.groups
        .filter(isPlainRecord)
        .map((g): RichFlowGroup | null => {
          const gid = trimOptionalString(g.id);
          if (!gid) return null;
          return {
            id: gid,
            label: trimOptionalString(g.label) ?? trimOptionalString(g.title),
            color: typeof g.color === 'string' && g.color.trim() ? coerceSketchColor(g.color) : undefined,
          };
        })
        .filter((g): g is RichFlowGroup => g !== null)
    : undefined;

  const nodes: RichFlowNode[] = [];
  if (Array.isArray(rec.nodes)) {
    for (let idx = 0; idx < rec.nodes.length; idx += 1) {
      const n = rec.nodes[idx];
      if (!isPlainRecord(n)) continue;
      const nid = trimOptionalString(n.id) ?? `node-${idx}`;
      const label = trimOptionalString(n.label) ?? trimOptionalString(n.text) ?? nid;
      nodes.push({
        id: nid,
        label,
        sublabel: trimOptionalString(n.sublabel) ?? trimOptionalString(n.sub),
        shape: n.shape !== undefined ? coerceFlowShape(n.shape) : undefined,
        color: typeof n.color === 'string' && n.color.trim() ? coerceSketchColor(n.color) : undefined,
        state: coerceFlowState(n.state),
        tone: coerceOptionalTone(n.tone),
        group: trimOptionalString(n.group),
        targetTab: trimOptionalString(n.targetTab),
      });
    }
  }

  const edges: RichFlowEdge[] = [];
  if (Array.isArray(rec.edges)) {
    for (const e of rec.edges) {
      if (!isPlainRecord(e)) continue;
      const from = trimOptionalString(e.from);
      const to = trimOptionalString(e.to);
      if (!from || !to) continue;
      edges.push({
        id: trimOptionalString(e.id),
        from,
        to,
        label: trimOptionalString(e.label),
        dashed: typeof e.dashed === 'boolean' ? e.dashed : undefined,
        tone: coerceOptionalTone(e.tone),
        color: typeof e.color === 'string' && e.color.trim() ? coerceSketchColor(e.color) : undefined,
      });
    }
  }

  return {
    type: 'flow',
    id: trimOptionalString(rec.id),
    faded: typeof rec.faded === 'boolean' ? rec.faded : undefined,
    label: trimOptionalString(rec.label) ?? trimOptionalString(rec.title),
    style: typeof rec.style === 'string' && rec.style.trim() ? coerceSketchStyle(rec.style) : undefined,
    direction,
    groups,
    nodes,
    edges,
  };
}

function coercePoint(raw: unknown): [number, number] | null {
  if (Array.isArray(raw) && raw.length >= 2) {
    const [x, y] = raw;
    if (typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)) {
      return [x, y];
    }
    return null;
  }
  if (isPlainRecord(raw)) {
    const { x, y } = raw;
    if (typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)) {
      return [x, y];
    }
  }
  return null;
}

function coerceSketchBlock(rec: Record<string, unknown>): RichSketchBlock & { type: 'sketch' } {
  const shapes: RichSketchShape[] = [];
  if (Array.isArray(rec.shapes)) {
    for (let idx = 0; idx < rec.shapes.length; idx += 1) {
      const s = rec.shapes[idx];
      if (!isPlainRecord(s)) continue;
      const rawKind = typeof s.kind === 'string' ? s.kind.trim().toLowerCase() : '';
      if (!SKETCH_KINDS_SET.has(rawKind as RichSketchShapeKind)) continue;
      const kind = rawKind as RichSketchShapeKind;
      const text = trimOptionalString(s.text) ?? trimOptionalString(s.content);
      const label = trimOptionalString(s.label);
      const defaultAlign: RichSketchAlign =
        kind === 'text' || (kind === 'rect' && Boolean(label && text)) ? 'left' : 'center';
      const points = Array.isArray(s.points)
        ? s.points.map(coercePoint).filter((p): p is [number, number] => p !== null)
        : undefined;
      const w =
        typeof s.w === 'number' && Number.isFinite(s.w)
          ? s.w
          : typeof s.width === 'number' && Number.isFinite(s.width)
            ? s.width
            : undefined;
      const h =
        typeof s.h === 'number' && Number.isFinite(s.h)
          ? s.h
          : typeof s.height === 'number' && Number.isFinite(s.height)
            ? s.height
            : undefined;

      shapes.push({
        id: trimOptionalString(s.id) ?? `shape-${idx}`,
        kind,
        x: typeof s.x === 'number' && Number.isFinite(s.x) ? s.x : undefined,
        y: typeof s.y === 'number' && Number.isFinite(s.y) ? s.y : undefined,
        w,
        h,
        points,
        from: trimOptionalString(s.from),
        to: trimOptionalString(s.to),
        group: trimOptionalString(s.group),
        columns: typeof s.columns === 'number' && Number.isFinite(s.columns) ? s.columns : undefined,
        text,
        label,
        size: typeof s.size === 'number' && Number.isFinite(s.size) ? s.size : undefined,
        align: s.align !== undefined ? coerceSketchAlign(s.align, defaultAlign) : undefined,
        color: coerceSketchColor(s.color),
        fill: typeof s.fill === 'boolean' ? s.fill : undefined,
        dashed: typeof s.dashed === 'boolean' ? s.dashed : undefined,
      });
    }
  }

  return {
    type: 'sketch',
    id: trimOptionalString(rec.id),
    faded: typeof rec.faded === 'boolean' ? rec.faded : undefined,
    title: trimOptionalString(rec.title),
    subtitle: trimOptionalString(rec.subtitle),
    width: typeof rec.width === 'number' && Number.isFinite(rec.width) ? rec.width : undefined,
    height: typeof rec.height === 'number' && Number.isFinite(rec.height) ? rec.height : undefined,
    style: coerceSketchStyle(rec.style),
    layout: coerceSketchLayout(rec.layout),
    columns: typeof rec.columns === 'number' && Number.isFinite(rec.columns) ? rec.columns : undefined,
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
    case 'diagram':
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
