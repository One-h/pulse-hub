import rough from 'roughjs';
import type { Options as RoughOptions } from 'roughjs/bin/core';
import type {
  SketchAlign,
  SketchBlock,
  SketchColor,
  SketchLayoutMode,
  SketchPoint,
  SketchShapeKind,
  SketchStyle,
} from '../schemaBlocks';

export const SKETCH_COLORS = [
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
] as const;

export const SKETCH_SHAPE_KINDS = [
  'rect',
  'ellipse',
  'line',
  'arrow',
  'text',
  'polygon',
  'curve',
] as const;

export const SKETCH_LAYOUTS = ['free', 'stack'] as const;

export const MAX_SKETCH_SHAPES = 300;
export const MAX_SKETCH_POINTS_PER_SHAPE = 128;
export const DEFAULT_SKETCH_WIDTH = 560;
export const DEFAULT_SKETCH_HEIGHT = 340;
export const MIN_SKETCH_WIDTH = 120;
export const MAX_SKETCH_WIDTH = 2000;
export const MIN_SKETCH_HEIGHT = 80;
export const MAX_SKETCH_HEIGHT = 6000;
export const MIN_SKETCH_COORD = -2000;
export const MAX_SKETCH_COORD = 8000;
export const MAX_SKETCH_DIM = 8000;
export const MIN_SKETCH_FONT_SIZE = 9;
export const MAX_SKETCH_FONT_SIZE = 36;
export const SKETCH_RECT_RADIUS = 8;
export const MIN_READABLE_SKETCH_SCALE = 0.72;
export const MAX_SKETCH_PNG_EDGE_PX = 8192;

const SKETCH_COLOR_SET = new Set<string>(SKETCH_COLORS);
const SKETCH_KIND_SET = new Set<string>(SKETCH_SHAPE_KINDS);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function clampFinite(raw: unknown, min: number, max: number, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, raw));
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
  const norm = raw.replace(/\r\n?/g, '\n');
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

const SKETCH_COLOR_ALIASES: Record<string, SketchColor> = {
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

function mapRgbToSketchColor(r: number, g: number, b: number): SketchColor {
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
    return l <= 0.10 || l >= 0.88 ? 'default' : 'gray';
  }

  const denom = 1 - Math.abs(2 * l - 1);
  const s = denom > 0 ? delta / denom : 0;
  if (delta < 0.08 || s < 0.18) {
    return l <= 0.10 || l >= 0.88 ? 'default' : 'gray';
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

export function normalizeSketchColor(raw: unknown): SketchColor {
  if (typeof raw !== 'string') return 'default';
  const normalized = raw.trim().toLowerCase();
  if (!normalized) return 'default';
  if (SKETCH_COLOR_SET.has(normalized)) {
    return normalized as SketchColor;
  }
  const alias = SKETCH_COLOR_ALIASES[normalized];
  if (alias) return alias;
  const rgb = parseHexRgb(normalized);
  if (rgb) {
    return mapRgbToSketchColor(rgb[0], rgb[1], rgb[2]);
  }
  return 'default';
}

export function normalizeSketchStyle(raw: unknown): SketchStyle {
  if (typeof raw === 'string' && raw.trim().toLowerCase() === 'hand') {
    return 'hand';
  }
  return 'clean';
}

export function normalizeSketchLayout(raw: unknown): SketchLayoutMode {
  if (typeof raw === 'string' && raw.trim().toLowerCase() === 'stack') {
    return 'stack';
  }
  return 'free';
}

function normalizeSketchColumns(raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  return Math.min(2, Math.max(1, Math.round(raw)));
}

export function normalizeSketchAlign(raw: unknown, fallback: SketchAlign): SketchAlign {
  if (typeof raw !== 'string') return fallback;
  const s = raw.trim().toLowerCase();
  if (s === 'left' || s === 'center' || s === 'right') return s;
  return fallback;
}

function normalizePoint(raw: unknown): SketchPoint | null {
  if (Array.isArray(raw) && raw.length >= 2) {
    const x = raw[0];
    const y = raw[1];
    if (typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)) {
      return [
        Math.min(MAX_SKETCH_COORD, Math.max(MIN_SKETCH_COORD, x)),
        Math.min(MAX_SKETCH_COORD, Math.max(MIN_SKETCH_COORD, y)),
      ];
    }
    return null;
  }
  if (isPlainRecord(raw)) {
    const x = raw.x;
    const y = raw.y;
    if (typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)) {
      return [
        Math.min(MAX_SKETCH_COORD, Math.max(MIN_SKETCH_COORD, x)),
        Math.min(MAX_SKETCH_COORD, Math.max(MIN_SKETCH_COORD, y)),
      ];
    }
  }
  return null;
}

export interface NormalizedSketchShape {
  id: string;
  kind: SketchShapeKind;
  x: number;
  y: number;
  w: number;
  h: number;
  points: SketchPoint[];
  from?: string;
  to?: string;
  group?: string;
  columns?: number;
  text?: string;
  label?: string;
  size: number;
  align: SketchAlign;
  color: SketchColor;
  fill: boolean;
  dashed: boolean;
}

export interface NormalizedSketchBlock {
  id?: string;
  title?: string;
  subtitle?: string;
  width: number;
  height: number;
  style: SketchStyle;
  layout: SketchLayoutMode;
  columns?: number;
  shapes: NormalizedSketchShape[];
}

export const ELLIPSE_SAFE_TEXT_WIDTH_FACTOR = 0.7;

interface ParsedSketchShapeEntry {
  shape: NormalizedSketchShape;
  hasExplicitW: boolean;
  hasExplicitH: boolean;
}

function resolveFiniteNumber(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined;
}

function getNaturalMaxLineWidth(text: string | undefined, fontSize: number): number {
  if (!text) return 0;
  let maxW = 0;
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const w = measureEstimatedWidth(line.trim(), fontSize);
    if (w > maxW) maxW = w;
  }
  return maxW;
}

function estimateAutoShapeDims(
  kind: SketchShapeKind,
  x: number,
  canvasWidth: number,
  size: number,
  text: string | undefined,
  label: string | undefined,
  rawW: number | undefined,
  rawH: number | undefined,
): { w: number; h: number } {
  if (kind === 'text') {
    const naturalW = getNaturalMaxLineWidth(text ?? label, size);
    const availCanvasW = Math.max(180, canvasWidth - Math.max(0, x) - 16);
    const autoW = naturalW > 0
      ? Math.max(140, Math.min(availCanvasW, Math.ceil(naturalW + 8)))
      : 180;
    const w = clampFinite(rawW, 0, MAX_SKETCH_DIM, autoW);
    const bodyText = text ?? label ?? '';
    const lineHeight = Math.round(size * 1.38);
    const lineCount = bodyText ? Math.max(1, wrapSketchText(bodyText, Math.max(40, w), size).length) : 1;
    const autoH = Math.max(28, lineCount * lineHeight);
    const h = clampFinite(rawH, 0, MAX_SKETCH_DIM, autoH);
    return { w, h };
  }

  if (kind !== 'rect' && kind !== 'ellipse' && kind !== 'polygon') {
    return {
      w: clampFinite(rawW, 0, MAX_SKETCH_DIM, 80),
      h: clampFinite(rawH, 0, MAX_SKETCH_DIM, 0),
    };
  }

  const isEllipse = kind === 'ellipse';
  const hasBoth = Boolean(label && text);
  const bodyText = text ?? label;
  const labelFontSize = Math.min(12, Math.max(10, size - 1));

  let w: number;
  if (rawW !== undefined) {
    w = clampFinite(rawW, 0, MAX_SKETCH_DIM, 140);
  } else if (!bodyText && !label) {
    w = 140;
  } else {
    const bodyNaturalW = getNaturalMaxLineWidth(bodyText, size);
    const labelNaturalW = hasBoth ? getNaturalMaxLineWidth(label, labelFontSize) : 0;
    const maxNaturalW = Math.max(bodyNaturalW, labelNaturalW);
    const availCanvasW = Math.max(180, canvasWidth - Math.max(0, x) - 16);
    const maxAutoW = Math.min(280, availCanvasW);
    const minAutoW = isEllipse ? Math.min(160, maxAutoW) : 140;
    const naturalBoxW = isEllipse
      ? Math.ceil((maxNaturalW + 12) / ELLIPSE_SAFE_TEXT_WIDTH_FACTOR)
      : Math.ceil(maxNaturalW + 24);
    w = Math.max(minAutoW, Math.min(maxAutoW, naturalBoxW));
  }

  let h: number;
  if (rawH !== undefined) {
    h = clampFinite(rawH, 0, MAX_SKETCH_DIM, 64);
  } else if (!bodyText && !label) {
    h = 64;
  } else {
    const safeTextW = isEllipse
      ? Math.max(24, w * ELLIPSE_SAFE_TEXT_WIDTH_FACTOR)
      : Math.max(24, w - 24);
    const labelAvailW = isEllipse
      ? Math.max(24, w * ELLIPSE_SAFE_TEXT_WIDTH_FACTOR)
      : Math.max(24, w - 20);
    const labelLines = hasBoth && label ? wrapSketchText(label, labelAvailW, labelFontSize) : [];
    const bodyLines = bodyText ? wrapSketchText(bodyText, safeTextW, size) : [];
    const labelLineH = Math.round(labelFontSize * 1.3);
    const bodyLineH = Math.round(size * 1.38);
    const labelH = labelLines.length > 0 ? labelLines.length * labelLineH + 6 : 0;
    const bodyH = bodyLines.length * bodyLineH;
    const contentH = labelH + bodyH;
    const rawAutoH = isEllipse
      ? Math.ceil(Math.max(contentH + 28, contentH / 0.72))
      : Math.ceil(contentH + 18);
    h = Math.max(64, rawAutoH);
  }

  return { w, h };
}

export function normalizeSketchBlock(
  block: Partial<SketchBlock> | unknown,
): NormalizedSketchBlock {
  const rec = isPlainRecord(block) ? block : {};
  const layout = normalizeSketchLayout(rec.layout);
  const blockColumns = normalizeSketchColumns(rec.columns);
  const width = Math.round(
    clampFinite(rec.width, MIN_SKETCH_WIDTH, MAX_SKETCH_WIDTH, DEFAULT_SKETCH_WIDTH),
  );
  const rawBlockHeight = resolveFiniteNumber(rec.height);
  const explicitFreeHeight =
    rawBlockHeight !== undefined
      ? Math.round(
          clampFinite(rawBlockHeight, MIN_SKETCH_HEIGHT, MAX_SKETCH_HEIGHT, DEFAULT_SKETCH_HEIGHT),
        )
      : undefined;
  const style = normalizeSketchStyle(rec.style);
  const id = sanitizeSingleLine(rec.id, 128);
  const title = sanitizeSingleLine(rec.title, 200);
  const subtitle = sanitizeSingleLine(rec.subtitle, 400);

  const rawShapes = Array.isArray(rec.shapes) ? rec.shapes.slice(0, MAX_SKETCH_SHAPES) : [];
  const parsedEntries: ParsedSketchShapeEntry[] = [];
  const usedIds = new Set<string>();

  for (let idx = 0; idx < rawShapes.length; idx += 1) {
    const entry = rawShapes[idx];
    if (!isPlainRecord(entry)) continue;
    const rawKind = typeof entry.kind === 'string' ? entry.kind.trim().toLowerCase() : '';
    if (!SKETCH_KIND_SET.has(rawKind)) continue;
    const kind = rawKind as SketchShapeKind;

    let shapeId = sanitizeSingleLine(entry.id, 128) ?? `shape-${idx}`;
    if (usedIds.has(shapeId)) {
      shapeId = `${shapeId}-${idx}`;
    }
    usedIds.add(shapeId);

    const rawPoints = Array.isArray(entry.points)
      ? entry.points.slice(0, MAX_SKETCH_POINTS_PER_SHAPE)
      : [];
    const points: SketchPoint[] = [];
    for (const pt of rawPoints) {
      const norm = normalizePoint(pt);
      if (norm) points.push(norm);
    }

    const rawW = resolveFiniteNumber(entry.w) ?? resolveFiniteNumber(entry.width);
    const rawH = resolveFiniteNumber(entry.h) ?? resolveFiniteNumber(entry.height);
    const hasExplicitW = rawW !== undefined && rawW > 0;
    const hasExplicitH = rawH !== undefined && rawH > 0;
    const x = clampFinite(entry.x, MIN_SKETCH_COORD, MAX_SKETCH_COORD, 16);
    const y = clampFinite(entry.y, MIN_SKETCH_COORD, MAX_SKETCH_COORD, 16);
    const size = clampFinite(entry.size, MIN_SKETCH_FONT_SIZE, MAX_SKETCH_FONT_SIZE, 13);
    const text =
      sanitizeMultilineText(entry.text, 2000) ??
      sanitizeMultilineText(entry.content, 2000);
    const label = sanitizeMultilineText(entry.label, 200);
    const defaultAlign: SketchAlign =
      kind === 'text' || (kind === 'rect' && Boolean(label && text))
        ? 'left'
        : 'center';
    const align = normalizeSketchAlign(entry.align, defaultAlign);
    const color = normalizeSketchColor(entry.color);
    const group = sanitizeSingleLine(entry.group, 128);
    const shapeColumns = normalizeSketchColumns(entry.columns);

    const defaultW = kind === 'rect' || kind === 'ellipse' ? 140 : kind === 'text' ? 180 : 80;
    const defaultH = kind === 'rect' || kind === 'ellipse' ? 64 : kind === 'text' ? 28 : 0;
    const dims =
      layout === 'stack'
        ? {
            w: clampFinite(rawW, 0, MAX_SKETCH_DIM, defaultW),
            h: clampFinite(rawH, 0, MAX_SKETCH_DIM, defaultH),
          }
        : estimateAutoShapeDims(kind, x, width, size, text, label, rawW, rawH);

    parsedEntries.push({
      hasExplicitW,
      hasExplicitH,
      shape: {
        id: shapeId,
        kind,
        x,
        y,
        w: dims.w,
        h: dims.h,
        points,
        from: sanitizeSingleLine(entry.from, 128),
        to: sanitizeSingleLine(entry.to, 128),
        ...(group ? { group } : {}),
        ...(shapeColumns ? { columns: shapeColumns } : {}),
        text,
        label,
        size,
        align,
        color,
        fill: entry.fill === true,
        dashed: entry.dashed === true,
      },
    });
  }

  if (layout === 'stack') {
    const stacked = layoutStackSketch(parsedEntries, width, blockColumns ?? 1);
    return {
      id,
      title,
      subtitle,
      width,
      height: stacked.height,
      style,
      layout,
      ...(blockColumns ? { columns: blockColumns } : {}),
      shapes: stacked.shapes,
    };
  }

  const freed = layoutFreeSketch(
    parsedEntries.map((item) => item.shape),
    width,
    explicitFreeHeight,
  );
  return {
    id,
    title,
    subtitle,
    width: freed.width,
    height: freed.height,
    style,
    layout,
    ...(blockColumns ? { columns: blockColumns } : {}),
    shapes: freed.shapes,
  };
}

/**
 * Deterministic 32-bit positive integer seed from shape ID (FNV-1a), ensuring
 * `hand` mode strokes never jitter across re-renders.
 */
export function hashSketchSeed(shapeId: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < shapeId.length; i += 1) {
    hash ^= shapeId.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return ((hash >>> 0) % 0x7ffffffe) + 1;
}

const CJK_OR_FULLWIDTH_RE =
  /[\u2e80-\u2eff\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/;
const WIDE_LATIN_RE = /[MW@%&]/;
const NARROW_CHAR_RE = /[iltfj1.,:;!|/\-'`()[\]{}]/;
const TRAILING_PUNCT_RE = /^[，。、！？：；」』】）),.!?:;]/;

export function estimateSketchCharWidth(ch: string, fontSize: number): number {
  if (ch === ' ') return fontSize * 0.28;
  if (CJK_OR_FULLWIDTH_RE.test(ch)) return fontSize * 1.0;
  if (WIDE_LATIN_RE.test(ch)) return fontSize * 0.74;
  if (ch >= 'A' && ch <= 'Z') return fontSize * 0.64;
  if (NARROW_CHAR_RE.test(ch)) return fontSize * 0.34;
  return fontSize * 0.56;
}

function measureEstimatedWidth(text: string, fontSize: number): number {
  let width = 0;
  for (const ch of text) {
    width += estimateSketchCharWidth(ch, fontSize);
  }
  return width;
}

function tokenizeMixedParagraph(paragraph: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  while (i < paragraph.length) {
    const ch = paragraph[i];
    if (ch === ' ' || ch === '\t') {
      let j = i + 1;
      while (j < paragraph.length && (paragraph[j] === ' ' || paragraph[j] === '\t')) {
        j += 1;
      }
      tokens.push(' ');
      i = j;
      continue;
    }
    if (/[A-Za-z0-9_./:@+-]/.test(ch)) {
      let j = i + 1;
      while (j < paragraph.length && /[A-Za-z0-9_./:@+-]/.test(paragraph[j])) {
        j += 1;
      }
      tokens.push(paragraph.slice(i, j));
      i = j;
      continue;
    }
    tokens.push(ch);
    i += 1;
  }
  return tokens;
}

/**
 * Mixed Chinese/English automatic line wrapper tailored for SVG sketch shapes.
 * Keeps ASCII words together when they fit, wraps CJK per-character cleanly, and
 * breaks oversized tokens without overflowing `maxWidth`.
 */
export function wrapSketchText(text: string, maxWidth: number, fontSize = 13): string[] {
  if (!text) return [];
  const safeMaxW = Math.max(fontSize * 1.2, maxWidth);
  const paragraphs = text.replace(/\r\n?/g, '\n').split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    const trimmedPara = para.trim();
    if (!trimmedPara) {
      if (lines.length > 0) lines.push('');
      continue;
    }

    const tokens = tokenizeMixedParagraph(trimmedPara);
    let currentLine = '';
    let currentW = 0;

    for (const token of tokens) {
      if (token === ' ') {
        if (!currentLine) continue;
        const spaceW = estimateSketchCharWidth(' ', fontSize);
        if (currentW + spaceW <= safeMaxW) {
          currentLine += ' ';
          currentW += spaceW;
        } else {
          lines.push(currentLine.trimEnd());
          currentLine = '';
          currentW = 0;
        }
        continue;
      }

      const tokenW = measureEstimatedWidth(token, fontSize);
      if (currentLine && currentW + tokenW <= safeMaxW) {
        currentLine += token;
        currentW += tokenW;
        continue;
      }

      // Attach short trailing punctuation to current line if slack allows
      if (currentLine && TRAILING_PUNCT_RE.test(token) && currentW + tokenW <= safeMaxW + fontSize * 0.4) {
        currentLine += token;
        currentW += tokenW;
        continue;
      }

      if (currentLine) {
        lines.push(currentLine.trimEnd());
        currentLine = '';
        currentW = 0;
      }

      if (tokenW <= safeMaxW) {
        currentLine = token;
        currentW = tokenW;
      } else {
        // Hard-break oversized ASCII word/URL
        for (const ch of token) {
          const chW = estimateSketchCharWidth(ch, fontSize);
          if (currentLine && currentW + chW > safeMaxW) {
            lines.push(currentLine);
            currentLine = ch;
            currentW = chW;
          } else {
            currentLine += ch;
            currentW += chW;
          }
        }
      }
    }

    if (currentLine.trimEnd().length > 0) {
      lines.push(currentLine.trimEnd());
    }
  }

  return lines;
}

export interface ShapeBox {
  id: string;
  kind: SketchShapeKind;
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
}

export function resolveShapeBox(
  shape: NormalizedSketchShape,
  canvasWidth: number,
): ShapeBox {
  if ((shape.kind === 'polygon' || shape.kind === 'curve' || shape.kind === 'line' || shape.kind === 'arrow') && shape.points.length > 0) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [px, py] of shape.points) {
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }
    const w = Math.max(8, maxX - minX);
    const h = Math.max(8, maxY - minY);
    return {
      id: shape.id,
      kind: shape.kind,
      x: minX,
      y: minY,
      w,
      h,
      cx: minX + w / 2,
      cy: minY + h / 2,
    };
  }

  const w =
    shape.kind === 'text'
      ? Math.max(40, shape.w > 0 ? shape.w : Math.max(80, canvasWidth - shape.x - 16))
      : Math.max(8, shape.w);
  const h =
    shape.kind === 'text'
      ? Math.max(shape.size * 1.4, shape.h > 0 ? shape.h : shape.size * 1.6)
      : Math.max(8, shape.h);

  return {
    id: shape.id,
    kind: shape.kind,
    x: shape.x,
    y: shape.y,
    w,
    h,
    cx: shape.x + w / 2,
    cy: shape.y + h / 2,
  };
}

function intersectBoundaryPoint(
  box: ShapeBox,
  targetX: number,
  targetY: number,
  gap: number,
  clampHalfDist = true,
): SketchPoint {
  const dx = targetX - box.cx;
  const dy = targetY - box.cy;
  const dist = Math.hypot(dx, dy);
  if (dist < 1e-3) {
    return [box.cx, box.cy];
  }

  const rx = Math.max(4, box.w / 2);
  const ry = Math.max(4, box.h / 2);

  let edgeDist = 0;
  if (box.kind === 'ellipse') {
    const scale = 1 / Math.hypot(dx / rx, dy / ry);
    edgeDist = dist * scale;
  } else {
    const tx = Math.abs(dx) > 1e-6 ? rx / Math.abs(dx) : Infinity;
    const ty = Math.abs(dy) > 1e-6 ? ry / Math.abs(dy) : Infinity;
    edgeDist = dist * Math.min(tx, ty);
  }

  const ux = dx / dist;
  const uy = dy / dist;
  const desiredDist = edgeDist + (dist > edgeDist + gap + 6 ? gap : 0);
  const finalDist = clampHalfDist ? Math.min(dist * 0.45, desiredDist) : Math.min(dist, desiredDist);
  return [
    Number((box.cx + ux * finalDist).toFixed(2)),
    Number((box.cy + uy * finalDist).toFixed(2)),
  ];
}

export function resolveConnectorPoints(
  shape: NormalizedSketchShape,
  boxById: ReadonlyMap<string, ShapeBox>,
): SketchPoint[] {
  const fromBox = shape.from ? boxById.get(shape.from) : undefined;
  const toBox = shape.to ? boxById.get(shape.to) : undefined;

  if (fromBox && toBox && shape.points.length < 2) {
    const pStart = intersectBoundaryPoint(fromBox, toBox.cx, toBox.cy, 2, false);
    const pEnd = intersectBoundaryPoint(
      toBox,
      fromBox.cx,
      fromBox.cy,
      shape.kind === 'arrow' ? 3 : 2,
      false,
    );
    const dx = pEnd[0] - pStart[0];
    const dy = pEnd[1] - pStart[1];
    const centerDx = toBox.cx - fromBox.cx;
    const centerDy = toBox.cy - fromBox.cy;
    if (dx * centerDx + dy * centerDy > 0) {
      return [pStart, pEnd];
    }
    return [
      intersectBoundaryPoint(fromBox, toBox.cx, toBox.cy, 2, true),
      intersectBoundaryPoint(
        toBox,
        fromBox.cx,
        fromBox.cy,
        shape.kind === 'arrow' ? 3 : 2,
        true,
      ),
    ];
  }

  if (shape.points.length >= 2) {
    const pts = shape.points.slice();
    if (fromBox) {
      pts[0] = intersectBoundaryPoint(fromBox, pts[1][0], pts[1][1], 2, false);
    }
    if (toBox) {
      const prev = pts[pts.length - 2];
      pts[pts.length - 1] = intersectBoundaryPoint(
        toBox,
        prev[0],
        prev[1],
        shape.kind === 'arrow' ? 3 : 2,
        false,
      );
    }
    return pts;
  }

  if (fromBox && !toBox) {
    const endX = shape.x + shape.w;
    const endY = shape.y + shape.h;
    return [intersectBoundaryPoint(fromBox, endX, endY, 2, false), [endX, endY]];
  }
  if (!fromBox && toBox) {
    return [[shape.x, shape.y], intersectBoundaryPoint(toBox, shape.x, shape.y, 3, false)];
  }

  return [
    [shape.x, shape.y],
    [shape.x + (shape.w || 80), shape.y + shape.h],
  ];
}

const STACK_PAD_X = 20;
const STACK_PAD_Y = 20;
const STACK_COL_GAP = 16;
const STACK_TOP_ROW_GAP = 30;
const STACK_TOP_LABELED_ROW_GAP = 50;
const STACK_GROUP_INNER_GAP = 22;
const STACK_GROUP_LABELED_GAP = 40;
const STACK_GROUP_PAD_X = 14;
const STACK_GROUP_PAD_BOTTOM = 14;

type StackNodeItem =
  | { kind: 'leaf'; entry: ParsedSketchShapeEntry }
  | {
      kind: 'group';
      container: ParsedSketchShapeEntry;
      children: StackNodeItem[];
      columns: number;
    };

function isConnectorEntry(shape: NormalizedSketchShape): boolean {
  if (shape.kind === 'arrow') return true;
  if (shape.kind === 'line' || shape.kind === 'curve') {
    return Boolean(shape.from || shape.to);
  }
  return false;
}

function measureLabelLines(label: string | undefined, availW: number, fontSize: number): string[] {
  if (!label) return [];
  const labelFontSize = Math.min(12, Math.max(10, fontSize - 1));
  return wrapSketchText(label, Math.max(36, availW), labelFontSize);
}

export function computeRequiredClosedShapeHeight(
  shape: Pick<NormalizedSketchShape, 'kind' | 'label' | 'text' | 'size'>,
  w: number,
): number {
  if (shape.kind !== 'rect' && shape.kind !== 'ellipse' && shape.kind !== 'polygon') {
    return 0;
  }
  if (!shape.label && !shape.text) {
    return 0;
  }

  const lineH = Math.round(shape.size * 1.38);
  const labelFontSize = Math.min(12, Math.max(10, shape.size - 1));
  const labelLineH = Math.round(labelFontSize * 1.3);
  const hasBoth = Boolean(shape.label && shape.text);
  const bodyText = shape.text ?? shape.label;

  if (shape.kind === 'ellipse') {
    const availTextW = Math.max(24, w * ELLIPSE_SAFE_TEXT_WIDTH_FACTOR);
    const labelLines = hasBoth ? measureLabelLines(shape.label, availTextW, shape.size) : [];
    const lines = bodyText ? wrapSketchText(bodyText, availTextW, shape.size) : [];
    const topReserve = labelLines.length > 0 ? 16 + labelLines.length * labelLineH + 6 : 16;
    const labelOnlyH = labelLines.length * labelLineH;
    const bodyH = lines.length * lineH;
    return Math.max(
      topReserve + bodyH + 16,
      Math.ceil((labelOnlyH + bodyH + 16) / 0.72),
    );
  }

  if (shape.kind === 'polygon') {
    const availTextW = Math.max(24, w * 0.56);
    const labelLines = hasBoth ? measureLabelLines(shape.label, availTextW, shape.size) : [];
    const lines = bodyText ? wrapSketchText(bodyText, availTextW, shape.size) : [];
    const labelH = labelLines.length > 0 ? labelLines.length * labelLineH + 6 : 0;
    return labelH + lines.length * lineH + 34;
  }

  // rect
  const availTextW = Math.max(24, w - 24);
  const labelLines = hasBoth ? measureLabelLines(shape.label, availTextW, shape.size) : [];
  const lines = bodyText ? wrapSketchText(bodyText, availTextW, shape.size) : [];
  const topReserve =
    labelLines.length > 0
      ? Math.max(28, 12 + labelLines.length * labelLineH + 6)
      : 10;
  return topReserve + lines.length * lineH + 12;
}

function computeStackLeafSize(
  entry: ParsedSketchShapeEntry,
  slotW: number,
): { w: number; h: number } {
  const { shape, hasExplicitW, hasExplicitH } = entry;
  if (shape.kind === 'line') {
    return { w: slotW, h: 12 };
  }
  if (shape.kind === 'curve') {
    const w = hasExplicitW ? Math.min(slotW, Math.max(80, shape.w)) : slotW;
    return { w, h: hasExplicitH ? Math.max(36, shape.h) : 44 };
  }
  if (shape.kind === 'text') {
    const w = hasExplicitW ? Math.min(slotW, Math.max(80, shape.w)) : slotW;
    const textVal = shape.text ?? shape.label ?? '';
    const lines = textVal ? wrapSketchText(textVal, w, shape.size) : [];
    const lineH = Math.round(shape.size * 1.38);
    const computedH = Math.max(shape.size * 1.4 + 4, lines.length * lineH + 6);
    return {
      w,
      h: hasExplicitH ? Math.max(computedH, shape.h) : computedH,
    };
  }
  if (shape.kind === 'ellipse') {
    const w = hasExplicitW
      ? Math.min(slotW, Math.max(120, shape.w))
      : slotW > 340
        ? Math.round(slotW * 0.76)
        : slotW;
    const computedH = Math.max(62, computeRequiredClosedShapeHeight(shape, w));
    return {
      w,
      h: hasExplicitH ? Math.max(computedH, shape.h) : computedH,
    };
  }
  if (shape.kind === 'polygon') {
    const w = hasExplicitW
      ? Math.min(slotW, Math.max(120, shape.w))
      : slotW > 340
        ? Math.round(slotW * 0.68)
        : slotW;
    const computedH = Math.max(64, computeRequiredClosedShapeHeight(shape, w));
    return {
      w,
      h: hasExplicitH ? Math.max(computedH, shape.h) : computedH,
    };
  }
  // rect
  const w = hasExplicitW ? Math.min(slotW, Math.max(100, shape.w)) : slotW;
  const computedH = Math.max(44, computeRequiredClosedShapeHeight(shape, w));
  return {
    w,
    h: hasExplicitH ? Math.max(computedH, shape.h) : computedH,
  };
}

function collectNodeDescendantIds(item: StackNodeItem, acc: Set<string>): void {
  if (item.kind === 'leaf') {
    acc.add(item.entry.shape.id);
    return;
  }
  acc.add(item.container.shape.id);
  for (const child of item.children) {
    collectNodeDescendantIds(child, acc);
  }
}

function rowHasLabeledConnectorBetween(
  rowA: StackNodeItem[],
  rowB: StackNodeItem[],
  labeledConnectors: readonly NormalizedSketchShape[],
): boolean {
  if (labeledConnectors.length === 0) return false;
  const idsA = new Set<string>();
  const idsB = new Set<string>();
  for (const item of rowA) collectNodeDescendantIds(item, idsA);
  for (const item of rowB) collectNodeDescendantIds(item, idsB);
  return labeledConnectors.some(
    (c) =>
      c.from &&
      c.to &&
      ((idsA.has(c.from) && idsB.has(c.to)) || (idsB.has(c.from) && idsA.has(c.to))),
  );
}

function partitionStackRows(items: StackNodeItem[], containerCols: number): StackNodeItem[][] {
  const rows: StackNodeItem[][] = [];
  let idx = 0;
  while (idx < items.length) {
    const cur = items[idx];
    const isDivider = cur.kind === 'leaf' && cur.entry.shape.kind === 'line';
    if (isDivider) {
      rows.push([cur]);
      idx += 1;
      continue;
    }
    const curWantsTwo =
      cur.kind === 'leaf'
        ? cur.entry.shape.columns === 2 || (containerCols === 2 && cur.entry.shape.columns !== 1)
        : containerCols === 2 && cur.container.shape.columns !== 1;

    if (curWantsTwo && idx + 1 < items.length) {
      const next = items[idx + 1];
      const nextIsDivider = next.kind === 'leaf' && next.entry.shape.kind === 'line';
      const nextWantsTwo =
        !nextIsDivider &&
        (next.kind === 'leaf'
          ? next.entry.shape.columns === 2 || (containerCols === 2 && next.entry.shape.columns !== 1)
          : containerCols === 2 && next.container.shape.columns !== 1);
      if (nextWantsTwo) {
        rows.push([cur, next]);
        idx += 2;
        continue;
      }
    }
    rows.push([cur]);
    idx += 1;
  }
  return rows;
}

function layoutStackContainer(
  items: StackNodeItem[],
  startX: number,
  startY: number,
  availW: number,
  containerCols: number,
  isTopLevel: boolean,
  labeledConnectors: readonly NormalizedSketchShape[],
  orderedOut: NormalizedSketchShape[],
): number {
  if (items.length === 0) return 0;
  const rows = partitionStackRows(items, containerCols);
  const baseGap = isTopLevel ? STACK_TOP_ROW_GAP : STACK_GROUP_INNER_GAP;
  const labeledGap = isTopLevel ? STACK_TOP_LABELED_ROW_GAP : STACK_GROUP_LABELED_GAP;

  let curY = startY;
  for (let rIdx = 0; rIdx < rows.length; rIdx += 1) {
    const row = rows[rIdx];
    const isTwoCol = row.length === 2;
    const slotW = isTwoCol ? Math.floor((availW - STACK_COL_GAP) / 2) : availW;

    const placedItems: Array<{
      item: StackNodeItem;
      slotX: number;
      w: number;
      h: number;
      emitted: NormalizedSketchShape[];
    }> = [];

    for (let cIdx = 0; cIdx < row.length; cIdx += 1) {
      const item = row[cIdx];
      const slotX = startX + (isTwoCol && cIdx === 1 ? slotW + STACK_COL_GAP : 0);

      if (item.kind === 'leaf') {
        const { w, h } = computeStackLeafSize(item.entry, slotW);
        const shape = item.entry.shape;
        const x =
          shape.kind === 'ellipse' || shape.kind === 'polygon'
            ? Number((slotX + (slotW - w) / 2).toFixed(2))
            : slotX;
        shape.x = x;
        shape.y = curY;
        shape.w = w;
        shape.h = h;
        if (shape.kind === 'line') {
          shape.points = [
            [slotX, curY + 6],
            [slotX + slotW, curY + 6],
          ];
        } else if (shape.kind === 'curve' && shape.points.length < 2) {
          shape.points = [
            [slotX, curY + h * 0.7],
            [slotX + w * 0.35, curY + h * 0.25],
            [slotX + w * 0.7, curY + h * 0.75],
            [slotX + w, curY + h * 0.3],
          ];
        } else if (shape.kind === 'polygon' && shape.points.length >= 3) {
          // Clear stale explicit polygon points when dimensions were auto-computed without points
        }
        placedItems.push({ item, slotX, w, h, emitted: [shape] });
      } else {
        const container = item.container.shape;
        if (!container.label && container.text) {
          container.label = container.text;
          container.text = undefined;
        } else if (container.label && container.text) {
          // Group containers render label in header; avoid colliding body text with children
          container.text = undefined;
        }
        const labelFontSize = Math.min(12, Math.max(10, container.size - 1));
        const labelLineH = Math.round(labelFontSize * 1.35);
        const labelLines = measureLabelLines(container.label, slotW - 20, container.size);
        const headerH =
          labelLines.length > 0 ? Math.max(30, 12 + labelLines.length * labelLineH + 6) : 14;
        const innerStartX = slotX + STACK_GROUP_PAD_X;
        const innerW = Math.max(80, slotW - STACK_GROUP_PAD_X * 2);
        const childOut: NormalizedSketchShape[] = [];
        const childrenH = layoutStackContainer(
          item.children,
          innerStartX,
          curY + headerH,
          innerW,
          item.columns,
          false,
          labeledConnectors,
          childOut,
        );
        const totalGroupH = Math.max(
          headerH + STACK_GROUP_PAD_BOTTOM + (childrenH > 0 ? childrenH : 28),
          item.container.hasExplicitH ? container.h : 0,
        );
        container.x = slotX;
        container.y = curY;
        container.w = slotW;
        container.h = totalGroupH;
        placedItems.push({
          item,
          slotX,
          w: slotW,
          h: totalGroupH,
          emitted: [container, ...childOut],
        });
      }
    }

    const rowH = Math.max(...placedItems.map((p) => p.h));
    if (isTwoCol) {
      for (const p of placedItems) {
        if (p.item.kind === 'group') {
          p.item.container.shape.h = rowH;
        } else if (p.item.entry.shape.kind === 'rect') {
          p.item.entry.shape.h = rowH;
        } else if (
          (p.item.entry.shape.kind === 'ellipse' || p.item.entry.shape.kind === 'polygon') &&
          p.h < rowH
        ) {
          p.item.entry.shape.y = Number((curY + (rowH - p.h) / 2).toFixed(2));
        }
      }
    }

    for (const p of placedItems) {
      for (const s of p.emitted) {
        orderedOut.push(s);
      }
    }

    curY += rowH;
    if (rIdx < rows.length - 1) {
      const hasLabeledLink = rowHasLabeledConnectorBetween(row, rows[rIdx + 1], labeledConnectors);
      curY += hasLabeledLink ? labeledGap : baseGap;
    }
  }

  return curY - startY;
}

function sampleCubicBezier(
  p0: SketchPoint,
  p1: SketchPoint,
  p2: SketchPoint,
  p3: SketchPoint,
  steps = 8,
): SketchPoint[] {
  const pts: SketchPoint[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const u = 1 - t;
    const x =
      u * u * u * p0[0] +
      3 * u * u * t * p1[0] +
      3 * u * t * t * p2[0] +
      t * t * t * p3[0];
    const y =
      u * u * u * p0[1] +
      3 * u * u * t * p1[1] +
      3 * u * t * t * p2[1] +
      t * t * t * p3[1];
    pts.push([Number(x.toFixed(2)), Number(y.toFixed(2))]);
  }
  return pts;
}

function routeStackConnector(
  connector: NormalizedSketchShape,
  boxById: ReadonlyMap<string, ShapeBox>,
  groupIds: ReadonlySet<string>,
  parentGroupOf: ReadonlyMap<string, string>,
  canvasWidth: number,
): void {
  if (connector.points.length >= 2) return;
  const fromBox = connector.from ? boxById.get(connector.from) : undefined;
  const toBox = connector.to ? boxById.get(connector.to) : undefined;
  if (!fromBox || !toBox) return;

  const tipGap = connector.kind === 'arrow' ? 3 : 2;
  const sameRow =
    Math.abs(fromBox.cy - toBox.cy) <= Math.max(fromBox.h, toBox.h) * 0.45 &&
    Math.abs(fromBox.cx - toBox.cx) > 20;

  if (sameRow) {
    if (fromBox.cx < toBox.cx) {
      connector.points = [
        [Number((fromBox.x + fromBox.w + 2).toFixed(2)), Number(fromBox.cy.toFixed(2))],
        [Number((toBox.x - tipGap).toFixed(2)), Number(toBox.cy.toFixed(2))],
      ];
    } else {
      connector.points = [
        [Number((fromBox.x - 2).toFixed(2)), Number(fromBox.cy.toFixed(2))],
        [Number((toBox.x + toBox.w + tipGap).toFixed(2)), Number(toBox.cy.toFixed(2))],
      ];
    }
    return;
  }

  const isDownward = toBox.y >= fromBox.y + fromBox.h - 2;
  if (isDownward) {
    const bandTop = fromBox.y + fromBox.h;
    const bandBottom = toBox.y;
    const minX = Math.min(fromBox.cx, toBox.cx) - 12;
    const maxX = Math.max(fromBox.cx, toBox.cx) + 12;
    const fromAncestors = new Set<string>();
    const toAncestors = new Set<string>();
    let cur = parentGroupOf.get(fromBox.id);
    while (cur && !fromAncestors.has(cur)) {
      fromAncestors.add(cur);
      cur = parentGroupOf.get(cur);
    }
    cur = parentGroupOf.get(toBox.id);
    while (cur && !toAncestors.has(cur)) {
      toAncestors.add(cur);
      cur = parentGroupOf.get(cur);
    }

    let maxObstacleRight = Math.max(fromBox.x + fromBox.w, toBox.x + toBox.w);
    let hasObstacle = false;
    for (const [id, box] of boxById.entries()) {
      if (id === fromBox.id || id === toBox.id) continue;
      if (groupIds.has(id) && (fromAncestors.has(id) || toAncestors.has(id))) continue;
      if (box.y + box.h > bandTop + 2 && box.y < bandBottom - 2) {
        if (box.x + box.w >= minX && box.x <= maxX) {
          hasObstacle = true;
          if (box.x + box.w > maxObstacleRight) {
            maxObstacleRight = box.x + box.w;
          }
        }
      }
    }

    if (hasObstacle) {
      const laneX = Number(Math.min(canvasWidth - 6, maxObstacleRight + 10).toFixed(2));
      connector.points = [
        [Number((fromBox.x + fromBox.w + 2).toFixed(2)), Number(fromBox.cy.toFixed(2))],
        [laneX, Number(fromBox.cy.toFixed(2))],
        [laneX, Number(toBox.cy.toFixed(2))],
        [Number((toBox.x + toBox.w + tipGap).toFixed(2)), Number(toBox.cy.toFixed(2))],
      ];
      return;
    }

    const p0: SketchPoint = [Number(fromBox.cx.toFixed(2)), Number((fromBox.y + fromBox.h + 2).toFixed(2))];
    const p3: SketchPoint = [Number(toBox.cx.toFixed(2)), Number((toBox.y - tipGap).toFixed(2))];
    if (Math.abs(p0[0] - p3[0]) <= 2) {
      connector.points = [p0, [p0[0], p3[1]]];
    } else {
      const midY = Number(((p0[1] + p3[1]) / 2).toFixed(2));
      connector.points = sampleCubicBezier(p0, [p0[0], midY], [p3[0], midY], p3, 8);
    }
    return;
  }

  // Upward / feedback edge routed cleanly along the right channel
  const laneX = Number(
    Math.min(canvasWidth - 6, Math.max(fromBox.x + fromBox.w, toBox.x + toBox.w) + 10).toFixed(2),
  );
  connector.points = [
    [Number((fromBox.x + fromBox.w + 2).toFixed(2)), Number(fromBox.cy.toFixed(2))],
    [laneX, Number(fromBox.cy.toFixed(2))],
    [laneX, Number(toBox.cy.toFixed(2))],
    [Number((toBox.x + toBox.w + tipGap).toFixed(2)), Number(toBox.cy.toFixed(2))],
  ];
}

/**
 * Deterministic vertical auto-stack layout engine for `layout: "stack"` sketch boards.
 * Automatically sizes shapes by wrapped CJK/Latin line count, wraps grouped items in
 * bounding frames, supports 2-column comparison rows, and routes vertical connectors.
 */
function layoutStackSketch(
  entries: ParsedSketchShapeEntry[],
  canvasWidth: number,
  topLevelCols: number,
): { height: number; shapes: NormalizedSketchShape[] } {
  if (entries.length === 0) {
    return { height: MIN_SKETCH_HEIGHT, shapes: [] };
  }

  const contentEntries: ParsedSketchShapeEntry[] = [];
  const connectorEntries: ParsedSketchShapeEntry[] = [];
  for (const entry of entries) {
    if (isConnectorEntry(entry.shape)) {
      connectorEntries.push(entry);
    } else {
      contentEntries.push(entry);
    }
  }

  const entryById = new Map<string, ParsedSketchShapeEntry>();
  for (const entry of contentEntries) {
    entryById.set(entry.shape.id, entry);
  }

  // Identify explicit group containers (rect shapes referenced via `group` by at least one child)
  const referencedGroups = new Set<string>();
  for (const entry of contentEntries) {
    if (entry.shape.group && entry.shape.group !== entry.shape.id) {
      referencedGroups.add(entry.shape.group);
    }
  }

  const explicitGroupIds = new Set<string>();
  for (const gid of referencedGroups) {
    const candidate = entryById.get(gid);
    if (candidate && candidate.shape.kind === 'rect') {
      explicitGroupIds.add(gid);
    }
  }

  const childrenByGroup = new Map<string, ParsedSketchShapeEntry[]>();
  const syntheticGroupByKey = new Map<string, ParsedSketchShapeEntry>();
  const parentGroupOf = new Map<string, string>();
  let syntheticCounter = 0;

  for (const entry of contentEntries) {
    const rawGroup = entry.shape.group;
    if (!rawGroup || rawGroup === entry.shape.id) continue;

    if (explicitGroupIds.has(rawGroup)) {
      const list = childrenByGroup.get(rawGroup) ?? [];
      list.push(entry);
      childrenByGroup.set(rawGroup, list);
      parentGroupOf.set(entry.shape.id, rawGroup);
    } else {
      // Implicit group frame synthesized from semantic group label
      let synth = syntheticGroupByKey.get(rawGroup);
      if (!synth) {
        syntheticCounter += 1;
        synth = {
          hasExplicitW: false,
          hasExplicitH: false,
          shape: {
            id: `__stack-group-${syntheticCounter}`,
            kind: 'rect',
            x: 0,
            y: 0,
            w: 140,
            h: 64,
            points: [],
            label: rawGroup,
            size: 13,
            align: 'center',
            color: 'gray',
            fill: false,
            dashed: true,
          },
        };
        syntheticGroupByKey.set(rawGroup, synth);
      }
      const synthId = synth.shape.id;
      const list = childrenByGroup.get(synthId) ?? [];
      list.push(entry);
      childrenByGroup.set(synthId, list);
      parentGroupOf.set(entry.shape.id, synthId);
    }
  }

  const buildNodeTree = (
    entry: ParsedSketchShapeEntry,
    visited: Set<string>,
  ): StackNodeItem => {
    const id = entry.shape.id;
    const rawChildren = childrenByGroup.get(id);
    if (rawChildren && rawChildren.length > 0 && !visited.has(id)) {
      visited.add(id);
      const childNodes = rawChildren.map((ch) => buildNodeTree(ch, visited));
      visited.delete(id);
      return {
        kind: 'group',
        container: entry,
        children: childNodes,
        columns: entry.shape.columns ?? 1,
      };
    }
    return { kind: 'leaf', entry };
  };

  const topItems: StackNodeItem[] = [];
  const emittedSynthetic = new Set<string>();
  const visitedTree = new Set<string>();

  for (const entry of contentEntries) {
    const rawGroup = entry.shape.group;
    if (rawGroup && rawGroup !== entry.shape.id) {
      if (explicitGroupIds.has(rawGroup)) {
        // Rendered inside its explicit group container
        continue;
      }
      const synth = syntheticGroupByKey.get(rawGroup);
      if (synth) {
        if (!emittedSynthetic.has(synth.shape.id)) {
          emittedSynthetic.add(synth.shape.id);
          topItems.push(buildNodeTree(synth, visitedTree));
        }
        continue;
      }
    }
    topItems.push(buildNodeTree(entry, visitedTree));
  }

  const labeledConnectors = connectorEntries
    .map((e) => e.shape)
    .filter((s) => Boolean(s.label || s.text));

  const innerW = Math.max(80, canvasWidth - STACK_PAD_X * 2);
  const orderedOut: NormalizedSketchShape[] = [];
  const contentH = layoutStackContainer(
    topItems,
    STACK_PAD_X,
    STACK_PAD_Y,
    innerW,
    topLevelCols,
    true,
    labeledConnectors,
    orderedOut,
  );

  const totalHeight = Math.max(
    MIN_SKETCH_HEIGHT,
    Math.min(MAX_SKETCH_DIM, Math.ceil(STACK_PAD_Y + contentH + STACK_PAD_Y)),
  );

  const boxById = new Map<string, ShapeBox>();
  for (const s of orderedOut) {
    if (!isConnectorEntry(s)) {
      boxById.set(s.id, resolveShapeBox(s, canvasWidth));
    }
  }
  const allGroupIds = new Set<string>([
    ...explicitGroupIds,
    ...Array.from(syntheticGroupByKey.values()).map((s) => s.shape.id),
  ]);

  for (const entry of connectorEntries) {
    routeStackConnector(entry.shape, boxById, allGroupIds, parentGroupOf, canvasWidth);
    orderedOut.push(entry.shape);
  }

  return {
    height: totalHeight,
    shapes: orderedOut,
  };
}

function computeBoxOverlapRatio(a: ShapeBox, b: ShapeBox): number {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const interArea = ix * iy;
  if (interArea <= 0) return 0;
  const minArea = Math.min(Math.max(1, a.w * a.h), Math.max(1, b.w * b.h));
  return interArea / minArea;
}

/**
 * Deterministic geometry autofit & de-overlap guard for `layout: "free"` sketch boards:
 * 1. Expands leaf closed shapes (`rect` / `ellipse` / `polygon`) whose explicit `h` is
 *    shorter than their wrapped text height (`computeRequiredClosedShapeHeight`).
 * 2. Smoothly shifts colliding lower siblings (preserving original visual gaps), runs a
 *    deterministic sibling collision-avoidance pass (>= 25% non-contained overlap -> push
 *    down +16px or right +20px when horizontal column fits), and expands enclosing frames.
 * 3. Tightly updates anchored connectors and bounds (`width` / `height`).
 */
function layoutFreeSketch(
  shapes: NormalizedSketchShape[],
  canvasWidth: number,
  explicitHeight: number | undefined,
): { width: number; height: number; shapes: NormalizedSketchShape[] } {
  if (shapes.length === 0) {
    return {
      width: canvasWidth,
      height: explicitHeight ?? DEFAULT_SKETCH_HEIGHT,
      shapes,
    };
  }

  const orderById = new Map<string, number>();
  shapes.forEach((s, idx) => orderById.set(s.id, idx));

  const shapeById = new Map<string, NormalizedSketchShape>();
  const referencedGroupIds = new Set<string>();
  const spatialShapes: NormalizedSketchShape[] = [];
  const anchoredConnectors: NormalizedSketchShape[] = [];

  for (const shape of shapes) {
    shapeById.set(shape.id, shape);
    if (shape.group && shape.group !== shape.id) {
      referencedGroupIds.add(shape.group);
    }
    const isAnchored =
      (shape.kind === 'arrow' || shape.kind === 'line' || shape.kind === 'curve') &&
      Boolean(shape.from || shape.to);
    if (isAnchored) {
      anchoredConnectors.push(shape);
    } else {
      spatialShapes.push(shape);
    }
  }

  const origBoxById = new Map<string, ShapeBox>();
  const curBoxById = new Map<string, ShapeBox>();
  for (const node of spatialShapes) {
    const box = resolveShapeBox(node, canvasWidth);
    origBoxById.set(node.id, box);
    curBoxById.set(node.id, { ...box });
  }

  const ROOT_KEY = '__free_root__';
  const parentIdOf = new Map<string, string>();
  const childrenOf = new Map<string, NormalizedSketchShape[]>();
  childrenOf.set(ROOT_KEY, []);

  const wouldCreateCycle = (childId: string, candidateParentId: string): boolean => {
    let cur: string | undefined = candidateParentId;
    const seen = new Set<string>([childId]);
    while (cur) {
      if (seen.has(cur)) return true;
      seen.add(cur);
      cur = parentIdOf.get(cur);
    }
    return false;
  };

  for (const node of spatialShapes) {
    const nodeBox = origBoxById.get(node.id)!;
    let chosenParentId: string | undefined;

    if (node.group && node.group !== node.id) {
      const target = shapeById.get(node.group);
      if (target && target.kind === 'rect' && !wouldCreateCycle(node.id, target.id)) {
        chosenParentId = target.id;
      }
    }

    if (!chosenParentId) {
      let bestArea = Infinity;
      for (const candidate of spatialShapes) {
        if (candidate.id === node.id || candidate.kind !== 'rect') continue;
        const candBox = origBoxById.get(candidate.id)!;
        if (isBoxStrictlyInside(nodeBox, candBox)) {
          const area = candBox.w * candBox.h;
          if (area < bestArea && !wouldCreateCycle(node.id, candidate.id)) {
            bestArea = area;
            chosenParentId = candidate.id;
          }
        }
      }
    }

    if (chosenParentId) {
      parentIdOf.set(node.id, chosenParentId);
      const list = childrenOf.get(chosenParentId) ?? [];
      list.push(node);
      childrenOf.set(chosenParentId, list);
    } else {
      childrenOf.get(ROOT_KEY)!.push(node);
    }
  }

  let hasHorizontalDeoverlap = false;

  const shiftNodeAndDescendants = (node: NormalizedSketchShape, dx: number, dy: number): void => {
    if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) return;
    if (Math.abs(dx) >= 0.01) hasHorizontalDeoverlap = true;
    const curBox = curBoxById.get(node.id)!;
    curBox.x = Number((curBox.x + dx).toFixed(2));
    curBox.y = Number((curBox.y + dy).toFixed(2));
    curBox.cx = Number((curBox.x + curBox.w / 2).toFixed(2));
    curBox.cy = Number((curBox.y + curBox.h / 2).toFixed(2));
    node.x = Number((node.x + dx).toFixed(2));
    node.y = Number((node.y + dy).toFixed(2));
    if (node.points.length > 0) {
      node.points = node.points.map(([px, py]) => [
        Number((px + dx).toFixed(2)),
        Number((py + dy).toFixed(2)),
      ]);
    }
    const kids = childrenOf.get(node.id);
    if (kids) {
      for (const kid of kids) {
        shiftNodeAndDescendants(kid, dx, dy);
      }
    }
  };

  const processLevel = (containerId: string | null): void => {
    const levelKey = containerId ?? ROOT_KEY;
    const siblings = childrenOf.get(levelKey) ?? [];

    for (const child of siblings) {
      const isContainer =
        child.kind === 'rect' &&
        ((childrenOf.get(child.id)?.length ?? 0) > 0 || referencedGroupIds.has(child.id));

      if (isContainer) {
        processLevel(child.id);
      } else if (child.kind === 'rect' || child.kind === 'ellipse' || child.kind === 'polygon') {
        const origBox = origBoxById.get(child.id)!;
        const minRequiredH = computeRequiredClosedShapeHeight(child, origBox.w);
        if (minRequiredH > origBox.h) {
          const nextH = Math.ceil(minRequiredH);
          const curBox = curBoxById.get(child.id)!;
          if (child.kind === 'polygon' && child.points.length >= 3) {
            const scaleY = nextH / Math.max(1, origBox.h);
            child.points = child.points.map(([px, py]) => [
              px,
              Number((origBox.y + (py - origBox.y) * scaleY).toFixed(2)),
            ]);
          }
          child.h = nextH;
          curBox.h = nextH;
          curBox.cy = Number((curBox.y + nextH / 2).toFixed(2));
        }
      } else if (child.kind === 'text') {
        const origBox = origBoxById.get(child.id)!;
        const textVal = child.text ?? child.label ?? '';
        const lines = textVal ? wrapSketchText(textVal, origBox.w, child.size) : [];
        const lineH = Math.round(child.size * 1.38);
        const requiredTextH =
          lines.length > 0 ? lines.length * lineH + 6 : Math.round(child.size * 1.4);
        if (requiredTextH > origBox.h) {
          const nextH = Math.ceil(requiredTextH);
          const curBox = curBoxById.get(child.id)!;
          child.h = nextH;
          curBox.h = nextH;
          curBox.cy = Number((curBox.y + nextH / 2).toFixed(2));
        }
      }
    }

    const sorted = siblings.slice().sort((a, b) => {
      const ba = origBoxById.get(a.id)!;
      const bb = origBoxById.get(b.id)!;
      if (ba.y !== bb.y) return ba.y - bb.y;
      return ba.x - bb.x;
    });

    for (let i = 0; i < sorted.length; i += 1) {
      const upper = sorted[i];
      const origUpper = origBoxById.get(upper.id)!;
      const curUpper = curBoxById.get(upper.id)!;
      const origUpperBottom = origUpper.y + origUpper.h;
      const curUpperBottom = curUpper.y + curUpper.h;
      if (curUpperBottom <= origUpperBottom + 0.01) continue;

      for (let j = i + 1; j < sorted.length; j += 1) {
        const lower = sorted[j];
        const origLower = origBoxById.get(lower.id)!;
        const curLower = curBoxById.get(lower.id)!;

        const horizOverlap =
          Math.min(origUpper.x + origUpper.w, origLower.x + origLower.w) -
            Math.max(origUpper.x, origLower.x) >
          1;
        if (!horizOverlap) continue;

        const origGap = origLower.y - origUpperBottom;
        if (origGap < -2) continue;

        const preserveGap = Math.min(Math.max(0, origGap), 24);
        const neededY = curUpperBottom + preserveGap;
        if (neededY > curLower.y + 0.01) {
          shiftNodeAndDescendants(lower, 0, neededY - curLower.y);
        }
      }
    }

    // Deterministic sibling collision & de-overlap pass for closed shapes (>= 25% non-contained overlap)
    const closedSiblings = siblings
      .filter((s) => s.kind === 'rect' || s.kind === 'ellipse' || s.kind === 'polygon')
      .slice()
      .sort((a, b) => {
        const ba = origBoxById.get(a.id)!;
        const bb = origBoxById.get(b.id)!;
        if (ba.y !== bb.y) return ba.y - bb.y;
        if (ba.x !== bb.x) return ba.x - bb.x;
        return (orderById.get(a.id) ?? 0) - (orderById.get(b.id) ?? 0);
      });

    const rightMarginLimit =
      containerId !== null && curBoxById.has(containerId)
        ? Math.max(canvasWidth - 16, curBoxById.get(containerId)!.x + curBoxById.get(containerId)!.w)
        : Math.max(canvasWidth - 16, 480);

    const maxPasses = closedSiblings.length <= 64 ? Math.max(2, closedSiblings.length * 2) : 0;
    for (let pass = 0; pass < maxPasses; pass += 1) {
      let movedInPass = false;
      for (let i = 0; i < closedSiblings.length; i += 1) {
        const anchor = closedSiblings[i];
        const anchorBox = curBoxById.get(anchor.id)!;
        const origAnchor = origBoxById.get(anchor.id)!;

        for (let j = i + 1; j < closedSiblings.length; j += 1) {
          const target = closedSiblings[j];
          const targetBox = curBoxById.get(target.id)!;
          const origTarget = origBoxById.get(target.id)!;

          if (isBoxStrictlyInside(anchorBox, targetBox) || isBoxStrictlyInside(targetBox, anchorBox)) {
            continue;
          }
          const ratio = computeBoxOverlapRatio(anchorBox, targetBox);
          if (ratio < 0.25) {
            continue;
          }

          const intendedRightColumn =
            origTarget.x > origAnchor.x + 8 &&
            Math.abs(origTarget.y - origAnchor.y) < Math.min(origAnchor.h, origTarget.h) * 0.5;
          const candRightX = anchorBox.x + anchorBox.w + 20;
          if (intendedRightColumn && candRightX + targetBox.w <= rightMarginLimit) {
            const dx = candRightX - targetBox.x;
            if (dx > 0.5) {
              shiftNodeAndDescendants(target, dx, 0);
              movedInPass = true;
              continue;
            }
          }

          const candDownY = anchorBox.y + anchorBox.h + 16;
          const dy = candDownY - targetBox.y;
          if (dy > 0.5) {
            shiftNodeAndDescendants(target, 0, dy);
            movedInPass = true;
          }
        }
      }
      if (!movedInPass) {
        break;
      }
    }

    if (containerId !== null) {
      const container = shapeById.get(containerId);
      const origContainer = origBoxById.get(containerId);
      const curContainer = curBoxById.get(containerId);
      if (container && origContainer && curContainer && siblings.length > 0) {
        let origMaxChildBottom = -Infinity;
        let curMaxChildBottom = -Infinity;
        let origMaxChildRight = -Infinity;
        let curMaxChildRight = -Infinity;
        for (const kid of siblings) {
          const ob = origBoxById.get(kid.id)!;
          const cb = curBoxById.get(kid.id)!;
          origMaxChildBottom = Math.max(origMaxChildBottom, ob.y + ob.h);
          curMaxChildBottom = Math.max(curMaxChildBottom, cb.y + cb.h);
          origMaxChildRight = Math.max(origMaxChildRight, ob.x + ob.w);
          curMaxChildRight = Math.max(curMaxChildRight, cb.x + cb.w);
        }
        if (curMaxChildBottom > origMaxChildBottom + 0.01) {
          const origContainerBottom = origContainer.y + origContainer.h;
          const origPadBottom = origContainerBottom - origMaxChildBottom;
          const targetPadBottom = Math.min(24, Math.max(10, origPadBottom));
          const neededH = Math.ceil(curMaxChildBottom + targetPadBottom - curContainer.y);
          if (neededH > curContainer.h) {
            container.h = neededH;
            curContainer.h = neededH;
            curContainer.cy = Number((curContainer.y + neededH / 2).toFixed(2));
          }
        }
        if (curMaxChildRight > origMaxChildRight + 0.01) {
          const origContainerRight = origContainer.x + origContainer.w;
          const origPadRight = origContainerRight - origMaxChildRight;
          const targetPadRight = Math.min(24, Math.max(10, origPadRight));
          const neededW = Math.ceil(curMaxChildRight + targetPadRight - curContainer.x);
          if (neededW > curContainer.w) {
            container.w = neededW;
            curContainer.w = neededW;
            curContainer.cx = Number((curContainer.x + neededW / 2).toFixed(2));
          }
        }
      }
    }
  };

  processLevel(null);

  for (const conn of anchoredConnectors) {
    const dxFrom =
      conn.from && curBoxById.has(conn.from)
        ? curBoxById.get(conn.from)!.x - origBoxById.get(conn.from)!.x
        : 0;
    const dyFrom =
      conn.from && curBoxById.has(conn.from)
        ? curBoxById.get(conn.from)!.y - origBoxById.get(conn.from)!.y
        : 0;
    const dxTo =
      conn.to && curBoxById.has(conn.to)
        ? curBoxById.get(conn.to)!.x - origBoxById.get(conn.to)!.x
        : 0;
    const dyTo =
      conn.to && curBoxById.has(conn.to)
        ? curBoxById.get(conn.to)!.y - origBoxById.get(conn.to)!.y
        : 0;

    if (conn.points.length >= 2) {
      if (conn.from && conn.to) {
        if (
          Math.abs(dxFrom - dxTo) < 0.01 &&
          Math.abs(dyFrom - dyTo) < 0.01 &&
          (Math.abs(dxFrom) > 0.01 || dyFrom > 0)
        ) {
          conn.points = conn.points.map(([px, py]) => [
            Number((px + dxFrom).toFixed(2)),
            Number((py + dyFrom).toFixed(2)),
          ]);
        } else if (conn.points.length > 2 && (Math.abs(dxFrom) > 0.01 || Math.abs(dxTo) > 0.01 || dyFrom > 0 || dyTo > 0)) {
          const midDx = (dxFrom + dxTo) / 2;
          const midDy = (dyFrom + dyTo) / 2;
          conn.points = conn.points.map(([px, py], idx) =>
            idx === 0
              ? [Number((px + dxFrom).toFixed(2)), Number((py + dyFrom).toFixed(2))]
              : idx === conn.points.length - 1
                ? [Number((px + dxTo).toFixed(2)), Number((py + dyTo).toFixed(2))]
                : [Number((px + midDx).toFixed(2)), Number((py + midDy).toFixed(2))],
          );
        }
      } else if (conn.from && (Math.abs(dxFrom) > 0.01 || dyFrom > 0)) {
        conn.points = conn.points.map(([px, py]) => [
          Number((px + dxFrom).toFixed(2)),
          Number((py + dyFrom).toFixed(2)),
        ]);
      } else if (conn.to && (Math.abs(dxTo) > 0.01 || dyTo > 0)) {
        conn.points = conn.points.map(([px, py]) => [
          Number((px + dxTo).toFixed(2)),
          Number((py + dyTo).toFixed(2)),
        ]);
      }
    } else if (conn.from && !conn.to && (Math.abs(dxFrom) > 0.01 || dyFrom > 0)) {
      conn.x = Number((conn.x + dxFrom).toFixed(2));
      conn.y = Number((conn.y + dyFrom).toFixed(2));
    } else if (!conn.from && conn.to && (Math.abs(dxTo) > 0.01 || dyTo > 0)) {
      conn.x = Number((conn.x + dxTo).toFixed(2));
      conn.y = Number((conn.y + dyTo).toFixed(2));
    }
  }

  const finalBoxById = new Map<string, ShapeBox>();
  for (const s of shapes) {
    if (s.kind !== 'line' && s.kind !== 'arrow') {
      finalBoxById.set(s.id, resolveShapeBox(s, canvasWidth));
    }
  }

  let contentMaxX = -Infinity;
  let contentMaxY = -Infinity;
  for (const s of shapes) {
    if (s.kind === 'line' || s.kind === 'arrow') {
      const pts = resolveConnectorPoints(s, finalBoxById);
      for (const [px, py] of pts) {
        if (px > contentMaxX) contentMaxX = px;
        if (py > contentMaxY) contentMaxY = py;
      }
      const badgeLabel = s.label ?? s.text;
      if (badgeLabel) {
        const badge = computeConnectorBadge(badgeLabel, pts, s.size);
        if (badge) {
          contentMaxX = Math.max(contentMaxX, badge.cx + badge.w / 2);
          contentMaxY = Math.max(contentMaxY, badge.cy + badge.h / 2);
        }
      }
    } else if (s.kind === 'curve') {
      const curvePts: SketchPoint[] =
        s.points.length >= 2
          ? s.points
          : [
              [s.x, s.y + s.h / 2],
              [s.x + s.w / 2, s.y],
              [s.x + s.w, s.y + s.h / 2],
            ];
      for (const [px, py] of curvePts) {
        if (px > contentMaxX) contentMaxX = px;
        if (py > contentMaxY) contentMaxY = py;
      }
      const badgeLabel = s.label ?? s.text;
      if (badgeLabel) {
        const badge = computeConnectorBadge(badgeLabel, curvePts, s.size);
        if (badge) {
          contentMaxX = Math.max(contentMaxX, badge.cx + badge.w / 2);
          contentMaxY = Math.max(contentMaxY, badge.cy + badge.h / 2);
        }
      }
    } else {
      const box = finalBoxById.get(s.id) ?? resolveShapeBox(s, canvasWidth);
      contentMaxX = Math.max(contentMaxX, box.x + box.w);
      contentMaxY = Math.max(contentMaxY, box.y + box.h);
    }
  }

  if (!Number.isFinite(contentMaxY)) {
    return {
      width: canvasWidth,
      height: explicitHeight ?? DEFAULT_SKETCH_HEIGHT,
      shapes,
    };
  }

  const finalWidth =
    Number.isFinite(contentMaxX) &&
    ((hasHorizontalDeoverlap && contentMaxX + 20 > canvasWidth) || contentMaxX > canvasWidth)
      ? Math.round(clampFinite(Math.ceil(contentMaxX + 20), MIN_SKETCH_WIDTH, MAX_SKETCH_WIDTH, canvasWidth))
      : canvasWidth;

  let finalHeight: number;
  if (explicitHeight === undefined) {
    finalHeight = Math.round(
      clampFinite(
        Math.ceil(contentMaxY + 20),
        MIN_SKETCH_HEIGHT,
        MAX_SKETCH_HEIGHT,
        DEFAULT_SKETCH_HEIGHT,
      ),
    );
  } else if (contentMaxY + 20 > explicitHeight) {
    finalHeight = Math.round(
      clampFinite(
        Math.ceil(contentMaxY + 20),
        MIN_SKETCH_HEIGHT,
        MAX_SKETCH_HEIGHT,
        explicitHeight,
      ),
    );
  } else if (explicitHeight > contentMaxY + 60) {
    finalHeight = Math.round(
      clampFinite(
        Math.ceil(contentMaxY + 24),
        MIN_SKETCH_HEIGHT,
        MAX_SKETCH_HEIGHT,
        explicitHeight,
      ),
    );
  } else {
    finalHeight = explicitHeight;
  }

  return {
    width: finalWidth,
    height: finalHeight,
    shapes,
  };
}

export function roundedRectSvgPath(
  x: number,
  y: number,
  w: number,
  h: number,
  radius = SKETCH_RECT_RADIUS,
): string {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  if (r <= 0.1) {
    return `M ${x} ${y} L ${x + w} ${y} L ${x + w} ${y + h} L ${x} ${y + h} Z`;
  }
  return [
    `M ${x + r} ${y}`,
    `L ${x + w - r} ${y}`,
    `Q ${x + w} ${y} ${x + w} ${y + r}`,
    `L ${x + w} ${y + h - r}`,
    `Q ${x + w} ${y + h} ${x + w - r} ${y + h}`,
    `L ${x + r} ${y + h}`,
    `Q ${x} ${y + h} ${x} ${y + h - r}`,
    `L ${x} ${y + r}`,
    `Q ${x} ${y} ${x + r} ${y}`,
    'Z',
  ].join(' ');
}

function buildArrowHeadWings(pPrev: SketchPoint, pTip: SketchPoint): [SketchPoint, SketchPoint] {
  const angle = Math.atan2(pTip[1] - pPrev[1], pTip[0] - pPrev[0]);
  const headLen = 10;
  const spread = 0.46; // ~26 deg
  const left: SketchPoint = [
    Number((pTip[0] - headLen * Math.cos(angle - spread)).toFixed(2)),
    Number((pTip[1] - headLen * Math.sin(angle - spread)).toFixed(2)),
  ];
  const right: SketchPoint = [
    Number((pTip[0] - headLen * Math.cos(angle + spread)).toFixed(2)),
    Number((pTip[1] - headLen * Math.sin(angle + spread)).toFixed(2)),
  ];
  return [left, right];
}

export interface SketchTextLayout {
  lines: string[];
  x: number;
  startY: number;
  lineHeight: number;
  fontSize: number;
  anchor: 'start' | 'middle' | 'end';
}

export interface SketchLabelLayout {
  lines: string[];
  text: string;
  x: number;
  y: number;
  lineHeight: number;
  fontSize: number;
  anchor: 'start' | 'middle' | 'end';
}

export interface SketchMidpointBadgeLayout {
  lines: string[];
  cx: number;
  cy: number;
  w: number;
  h: number;
  fontSize: number;
}

export type SketchFillMode = 'solid' | 'tint' | 'none';

export interface RenderedSketchShape {
  shape: NormalizedSketchShape;
  seed: number;
  fillMode: SketchFillMode;
  fillPaths: string[];
  strokePaths: string[];
  labelLayout: SketchLabelLayout | null;
  textLayout: SketchTextLayout | null;
  connectorBadge: SketchMidpointBadgeLayout | null;
}

export interface SketchRenderScene {
  width: number;
  height: number;
  style: SketchStyle;
  layout: SketchLayoutMode;
  title?: string;
  subtitle?: string;
  shapes: RenderedSketchShape[];
}

function isBoxStrictlyInside(inner: ShapeBox, outer: ShapeBox): boolean {
  const innerArea = inner.w * inner.h;
  const outerArea = outer.w * outer.h;
  if (outerArea <= innerArea * 1.05) return false;
  return (
    inner.x >= outer.x - 1 &&
    inner.y >= outer.y - 1 &&
    inner.x + inner.w <= outer.x + outer.w + 1 &&
    inner.y + inner.h <= outer.y + outer.h + 1
  );
}

function hasNestedChildShape(
  parentBox: ShapeBox,
  boxById: ReadonlyMap<string, ShapeBox>,
): boolean {
  for (const candidate of boxById.values()) {
    if (candidate.id === parentBox.id) continue;
    if (isBoxStrictlyInside(candidate, parentBox)) return true;
  }
  return false;
}

function computeClosedShapeLabelLayout(
  shape: NormalizedSketchShape,
  box: ShapeBox,
): { labelLayout: SketchLabelLayout | null; topReserve: number } {
  if (!shape.label) {
    return { labelLayout: null, topReserve: 8 };
  }
  const labelFontSize = Math.min(12, Math.max(10, shape.size - 1));
  const lineHeight = Math.round(labelFontSize * 1.3);
  const isEllipse = shape.kind === 'ellipse';
  const availW = isEllipse
    ? Math.max(24, box.w * ELLIPSE_SAFE_TEXT_WIDTH_FACTOR)
    : Math.max(24, box.w - 24);
  const lines = wrapSketchText(shape.label, availW, labelFontSize);
  if (lines.length === 0) {
    return { labelLayout: null, topReserve: 8 };
  }
  const topOffset = isEllipse ? Math.max(10, box.h * 0.14) : 9;
  const y = Number((box.y + topOffset + labelFontSize * 0.85).toFixed(2));
  const x = isEllipse ? Number(box.cx.toFixed(2)) : Number((box.x + 12).toFixed(2));
  const topReserve = topOffset + lines.length * lineHeight + (isEllipse ? 4 : 5);
  return {
    labelLayout: {
      lines,
      text: lines.join('\n'),
      x,
      y,
      lineHeight,
      fontSize: labelFontSize,
      anchor: isEllipse ? 'middle' : 'start',
    },
    topReserve,
  };
}

function computeClosedShapeTextLayout(
  shape: NormalizedSketchShape,
  box: ShapeBox,
  bodyText: string | undefined,
  topReserve: number,
  compactTopAlign = false,
): SketchTextLayout | null {
  if (!bodyText) return null;
  const availW =
    shape.kind === 'ellipse'
      ? Math.max(24, box.w * ELLIPSE_SAFE_TEXT_WIDTH_FACTOR)
      : Math.max(24, box.w - 24);
  const padX = (box.w - availW) / 2;
  const bottomReserve = 8;
  const fontSize = shape.size;
  const lineHeight = Math.round(fontSize * 1.38);
  const lines = wrapSketchText(bodyText, availW, fontSize);
  if (lines.length === 0) return null;

  const totalTextH = lines.length * lineHeight;
  const contentTop = box.y + topReserve;
  const contentH = Math.max(lineHeight, box.h - topReserve - bottomReserve);
  const startY = compactTopAlign
    ? contentTop + fontSize * 0.85
    : contentTop + Math.max(0, (contentH - totalTextH) / 2) + fontSize * 0.85;

  let x = box.cx;
  let anchor: 'start' | 'middle' | 'end' = 'middle';
  if (shape.align === 'left') {
    x = box.x + padX;
    anchor = 'start';
  } else if (shape.align === 'right') {
    x = box.x + box.w - padX;
    anchor = 'end';
  }

  return {
    lines,
    x: Number(x.toFixed(2)),
    startY: Number(startY.toFixed(2)),
    lineHeight,
    fontSize,
    anchor,
  };
}

function resolveClosedShapeTextAndLabel(
  shape: NormalizedSketchShape,
  box: ShapeBox,
  boxById: ReadonlyMap<string, ShapeBox>,
): { labelLayout: SketchLabelLayout | null; textLayout: SketchTextLayout | null } {
  // When both `label` (short title) and `text` (body) exist, OR when a parent container
  // encloses child shapes, render `label` as a multi-line top header without truncation.
  // Otherwise, when only `label` is provided on a leaf closed shape, render it as centered
  // multi-line body text inside the shape so nothing is ever truncated or drifts outside.
  if (shape.label && (shape.text || hasNestedChildShape(box, boxById))) {
    const { labelLayout, topReserve } = computeClosedShapeLabelLayout(shape, box);
    const compactTopAlign = shape.kind === 'rect' && Boolean(shape.text);
    const textLayout = computeClosedShapeTextLayout(
      shape,
      box,
      shape.text,
      topReserve,
      compactTopAlign,
    );
    return { labelLayout, textLayout };
  }
  const bodyText = shape.text ?? shape.label;
  return {
    labelLayout: null,
    textLayout: computeClosedShapeTextLayout(shape, box, bodyText, 8, false),
  };
}

function computeConnectorBadge(
  text: string,
  points: SketchPoint[],
  fontSize: number,
): SketchMidpointBadgeLayout | null {
  if (!text || points.length < 2) return null;
  const midIdx = Math.floor((points.length - 1) / 2);
  const a = points[midIdx];
  const b = points[midIdx + 1] ?? a;
  const cx = (a[0] + b[0]) / 2;
  const cy = (a[1] + b[1]) / 2;
  const safeFont = Math.min(12, Math.max(9.5, fontSize - 1));
  const lines = wrapSketchText(text, 140, safeFont).slice(0, 2);
  if (lines.length === 0) return null;
  const maxLineW = Math.max(...lines.map((l) => measureEstimatedWidth(l, safeFont)));
  const w = Math.max(28, Math.ceil(maxLineW + 14));
  const h = lines.length * Math.round(safeFont * 1.3) + 6;
  return {
    lines,
    cx: Number(cx.toFixed(2)),
    cy: Number(cy.toFixed(2)),
    w,
    h,
    fontSize: safeFont,
  };
}

export function buildSketchRenderScene(
  normalized: NormalizedSketchBlock,
  styleOverride?: SketchStyle,
): SketchRenderScene {
  const effectiveStyle = styleOverride ?? normalized.style;
  const isHand = effectiveStyle === 'hand';
  const gen = rough.generator();

  const boxById = new Map<string, ShapeBox>();
  const referencedGroupIds = new Set<string>();
  for (const shape of normalized.shapes) {
    if (shape.group && shape.group !== shape.id) {
      referencedGroupIds.add(shape.group);
    }
    if (shape.kind !== 'line' && shape.kind !== 'arrow') {
      boxById.set(shape.id, resolveShapeBox(shape, normalized.width));
    }
  }

  const rendered: RenderedSketchShape[] = [];

  for (const shape of normalized.shapes) {
    const seed = hashSketchSeed(shape.id);
    const shapeBox =
      shape.kind === 'rect' || shape.kind === 'ellipse'
        ? (boxById.get(shape.id) ?? resolveShapeBox(shape, normalized.width))
        : null;
    const isGroupContainer =
      shapeBox !== null &&
      (referencedGroupIds.has(shape.id) || hasNestedChildShape(shapeBox, boxById));
    const fillMode: SketchFillMode = shape.fill
      ? 'solid'
      : (shape.kind === 'rect' || shape.kind === 'ellipse') && !isGroupContainer
        ? 'tint'
        : 'none';
    const options: RoughOptions = {
      roughness: isHand ? 1.0 : 0,
      bowing: isHand ? 1.1 : 0,
      disableMultiStroke: !isHand,
      strokeWidth: isHand ? 1.4 : 1.35,
      stroke: 'currentColor',
      seed,
      ...(fillMode !== 'none' ? { fill: 'currentColor', fillStyle: 'solid' } : {}),
    };

    const fillPaths: string[] = [];
    const strokePaths: string[] = [];
    let labelLayout: SketchLabelLayout | null = null;
    let textLayout: SketchTextLayout | null = null;
    let connectorBadge: SketchMidpointBadgeLayout | null = null;

    if (shape.kind === 'text') {
      const box = boxById.get(shape.id) ?? resolveShapeBox(shape, normalized.width);
      const textVal = shape.text ?? shape.label ?? '';
      if (textVal) {
        const lines = wrapSketchText(textVal, box.w, shape.size);
        const lineHeight = Math.round(shape.size * 1.38);
        let x = box.x;
        let anchor: 'start' | 'middle' | 'end' = 'start';
        if (shape.align === 'center') {
          x = box.x + box.w / 2;
          anchor = 'middle';
        } else if (shape.align === 'right') {
          x = box.x + box.w;
          anchor = 'end';
        }
        textLayout = {
          lines,
          x: Number(x.toFixed(2)),
          startY: Number((box.y + shape.size * 0.95).toFixed(2)),
          lineHeight,
          fontSize: shape.size,
          anchor,
        };
      }
    } else if (shape.kind === 'rect') {
      const box = boxById.get(shape.id) ?? resolveShapeBox(shape, normalized.width);
      const drawable = gen.path(
        roundedRectSvgPath(box.x, box.y, box.w, box.h, SKETCH_RECT_RADIUS),
        options,
      );
      for (const p of gen.toPaths(drawable)) {
        if (p.fill && p.fill !== 'none') fillPaths.push(p.d);
        if (p.stroke && p.stroke !== 'none') strokePaths.push(p.d);
      }
      const resolved = resolveClosedShapeTextAndLabel(shape, box, boxById);
      labelLayout = resolved.labelLayout;
      textLayout = resolved.textLayout;
    } else if (shape.kind === 'ellipse') {
      const box = boxById.get(shape.id) ?? resolveShapeBox(shape, normalized.width);
      const drawable = gen.ellipse(box.cx, box.cy, box.w, box.h, options);
      for (const p of gen.toPaths(drawable)) {
        if (p.fill && p.fill !== 'none') fillPaths.push(p.d);
        if (p.stroke && p.stroke !== 'none') strokePaths.push(p.d);
      }
      const resolved = resolveClosedShapeTextAndLabel(shape, box, boxById);
      labelLayout = resolved.labelLayout;
      textLayout = resolved.textLayout;
    } else if (shape.kind === 'polygon') {
      const box = boxById.get(shape.id) ?? resolveShapeBox(shape, normalized.width);
      const polyPts: SketchPoint[] =
        shape.points.length >= 3
          ? shape.points
          : [
              [box.cx, box.y],
              [box.x + box.w, box.cy],
              [box.cx, box.y + box.h],
              [box.x, box.cy],
            ];
      const drawable = gen.polygon(polyPts, options);
      for (const p of gen.toPaths(drawable)) {
        if (p.fill && p.fill !== 'none') fillPaths.push(p.d);
        if (p.stroke && p.stroke !== 'none') strokePaths.push(p.d);
      }
      const resolved = resolveClosedShapeTextAndLabel(shape, box, boxById);
      labelLayout = resolved.labelLayout;
      textLayout = resolved.textLayout;
    } else if (shape.kind === 'curve') {
      const curvePts: SketchPoint[] =
        shape.points.length >= 2
          ? shape.points
          : [
              [shape.x, shape.y + shape.h / 2],
              [shape.x + shape.w / 2, shape.y],
              [shape.x + shape.w, shape.y + shape.h / 2],
            ];
      const drawable = gen.curve(curvePts, { ...options, fill: undefined });
      for (const p of gen.toPaths(drawable)) {
        if (p.stroke && p.stroke !== 'none') strokePaths.push(p.d);
      }
      const badgeLabel = shape.label ?? shape.text;
      if (badgeLabel) {
        connectorBadge = computeConnectorBadge(badgeLabel, curvePts, shape.size);
      }
    } else if (shape.kind === 'line' || shape.kind === 'arrow') {
      const pts = resolveConnectorPoints(shape, boxById);
      const shaftDrawable =
        pts.length === 2
          ? gen.line(pts[0][0], pts[0][1], pts[1][0], pts[1][1], { ...options, fill: undefined })
          : gen.linearPath(pts, { ...options, fill: undefined });
      for (const p of gen.toPaths(shaftDrawable)) {
        if (p.stroke && p.stroke !== 'none') strokePaths.push(p.d);
      }
      if (shape.kind === 'arrow' && pts.length >= 2) {
        const pPrev = pts[pts.length - 2];
        const pTip = pts[pts.length - 1];
        const [leftWing, rightWing] = buildArrowHeadWings(pPrev, pTip);
        const headDrawable = gen.linearPath([leftWing, pTip, rightWing], {
          ...options,
          fill: undefined,
          seed: seed + 1,
        });
        for (const p of gen.toPaths(headDrawable)) {
          if (p.stroke && p.stroke !== 'none') strokePaths.push(p.d);
        }
      }
      const badgeLabel = shape.label ?? shape.text;
      if (badgeLabel) {
        connectorBadge = computeConnectorBadge(badgeLabel, pts, shape.size);
      }
    }

    rendered.push({
      shape,
      seed,
      fillMode,
      fillPaths,
      strokePaths,
      labelLayout,
      textLayout,
      connectorBadge,
    });
  }

  return {
    width: normalized.width,
    height: normalized.height,
    style: effectiveStyle,
    layout: normalized.layout,
    title: normalized.title,
    subtitle: normalized.subtitle,
    shapes: rendered,
  };
}

export interface SketchPngExportSize {
  scale: number;
  pixelWidth: number;
  pixelHeight: number;
  wasClamped: boolean;
}

/**
 * Compute PNG rasterization scale and pixel dimensions with a strict single-edge ceiling
 * (default 8192px) so tall vertical-scroll sketches never exceed Canvas texture limits.
 */
export function computeSketchPngExportSize(
  width: number,
  height: number,
  preferredScale = 2,
  maxEdgePx = MAX_SKETCH_PNG_EDGE_PX,
): SketchPngExportSize {
  const safeW = Number.isFinite(width) && width > 0 ? width : DEFAULT_SKETCH_WIDTH;
  const safeH = Number.isFinite(height) && height > 0 ? height : DEFAULT_SKETCH_HEIGHT;
  const safePreferred =
    Number.isFinite(preferredScale) && preferredScale > 0 ? preferredScale : 2;
  const safeMaxEdge =
    Number.isFinite(maxEdgePx) && maxEdgePx >= 64
      ? Math.floor(maxEdgePx)
      : MAX_SKETCH_PNG_EDGE_PX;
  const maxLogicalDim = Math.max(safeW, safeH);
  const maxAllowedScale = safeMaxEdge / maxLogicalDim;
  const scale = Math.min(safePreferred, maxAllowedScale);
  const wasClamped = maxAllowedScale < safePreferred;
  const pixelWidth = Math.max(1, Math.min(safeMaxEdge, Math.round(safeW * scale)));
  const pixelHeight = Math.max(1, Math.min(safeMaxEdge, Math.round(safeH * scale)));
  return {
    scale,
    pixelWidth,
    pixelHeight,
    wasClamped,
  };
}

export type SketchZoomPreference = 'auto' | 'fit' | 'full';
export type SketchDisplayMode = 'fit' | 'vertical-1x' | 'readable-floor' | 'full';

export interface SketchDisplayLayout {
  mode: SketchDisplayMode;
  scale: number;
  displayWidth: number | null;
  displayHeight: number | null;
  isVerticalScroll: boolean;
  needsHorizontalScroll: boolean;
  canToggleZoom: boolean;
}

/**
 * Compute readable viewport sizing for a SVG sketch board:
 * - Vertical scrolls (`width <= stageWidth` and `height > containerHeight`) preserve 1:1 crisp typography.
 * - Ultra-wide boards whose fit scale drops below `minReadableScale` (0.72) enforce a readable width floor
 *   with horizontal micro-scroll and expose a one-click Fit / 100% toggle.
 */
export function computeSketchDisplayLayout(params: {
  sceneWidth: number;
  sceneHeight: number;
  stageWidth: number;
  containerHeight?: number;
  compact?: boolean;
  zoomPref?: SketchZoomPreference;
  minReadableScale?: number;
}): SketchDisplayLayout {
  const {
    sceneWidth,
    sceneHeight,
    stageWidth,
    containerHeight = 0,
    compact = false,
    zoomPref = 'auto',
    minReadableScale = MIN_READABLE_SKETCH_SCALE,
  } = params;

  if (compact || !Number.isFinite(sceneWidth) || sceneWidth <= 0 || !Number.isFinite(sceneHeight) || sceneHeight <= 0) {
    return {
      mode: 'fit',
      scale: 1,
      displayWidth: null,
      displayHeight: null,
      isVerticalScroll: false,
      needsHorizontalScroll: false,
      canToggleZoom: false,
    };
  }

  if (!Number.isFinite(stageWidth) || stageWidth <= 0) {
    return {
      mode: 'fit',
      scale: 1,
      displayWidth: null,
      displayHeight: null,
      isVerticalScroll: containerHeight > 0 && sceneHeight > containerHeight,
      needsHorizontalScroll: false,
      canToggleZoom: false,
    };
  }

  const safeMinReadable =
    Number.isFinite(minReadableScale) && minReadableScale > 0 && minReadableScale <= 1
      ? minReadableScale
      : MIN_READABLE_SKETCH_SCALE;
  const fitScale = stageWidth / sceneWidth;
  const isTall = containerHeight > 0 && sceneHeight > containerHeight;
  const isVerticalStrip = sceneWidth <= stageWidth && isTall;
  const needsReadableFloor = sceneWidth > stageWidth && fitScale < safeMinReadable;
  const canToggleZoom = needsReadableFloor;

  if (zoomPref === 'fit' && canToggleZoom) {
    const fittedH = Math.round(sceneHeight * fitScale);
    return {
      mode: 'fit',
      scale: Math.round(fitScale * 1000) / 1000,
      displayWidth: Math.round(stageWidth),
      displayHeight: fittedH,
      isVerticalScroll: containerHeight > 0 && fittedH > containerHeight,
      needsHorizontalScroll: false,
      canToggleZoom: true,
    };
  }

  if (zoomPref === 'full' && canToggleZoom) {
    return {
      mode: 'full',
      scale: 1,
      displayWidth: Math.round(sceneWidth),
      displayHeight: Math.round(sceneHeight),
      isVerticalScroll: isTall,
      needsHorizontalScroll: sceneWidth > stageWidth + 1,
      canToggleZoom: true,
    };
  }

  if (isVerticalStrip) {
    return {
      mode: 'vertical-1x',
      scale: 1,
      displayWidth: Math.round(sceneWidth),
      displayHeight: Math.round(sceneHeight),
      isVerticalScroll: true,
      needsHorizontalScroll: false,
      canToggleZoom: false,
    };
  }

  if (needsReadableFloor) {
    const flooredW = Math.round(sceneWidth * safeMinReadable);
    const flooredH = Math.round(sceneHeight * safeMinReadable);
    return {
      mode: 'readable-floor',
      scale: safeMinReadable,
      displayWidth: flooredW,
      displayHeight: flooredH,
      isVerticalScroll: containerHeight > 0 && flooredH > containerHeight,
      needsHorizontalScroll: flooredW > stageWidth + 1,
      canToggleZoom: true,
    };
  }

  const clampedScale = Math.round(Math.min(1, fitScale) * 1000) / 1000;
  const renderedH = Math.round(sceneHeight * Math.min(1, fitScale));
  return {
    mode: 'fit',
    scale: clampedScale,
    displayWidth: null,
    displayHeight: null,
    isVerticalScroll: containerHeight > 0 && renderedH > containerHeight,
    needsHorizontalScroll: false,
    canToggleZoom: false,
  };
}
