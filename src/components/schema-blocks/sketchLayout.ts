import rough from 'roughjs';
import type { Options as RoughOptions } from 'roughjs/bin/core';
import type {
  SketchAlign,
  SketchBlock,
  SketchColor,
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

export const MAX_SKETCH_SHAPES = 120;
export const MAX_SKETCH_POINTS_PER_SHAPE = 128;
export const DEFAULT_SKETCH_WIDTH = 560;
export const DEFAULT_SKETCH_HEIGHT = 340;
export const MIN_SKETCH_WIDTH = 120;
export const MAX_SKETCH_WIDTH = 2000;
export const MIN_SKETCH_HEIGHT = 80;
export const MAX_SKETCH_HEIGHT = 1600;
export const MIN_SKETCH_COORD = -2000;
export const MAX_SKETCH_COORD = 4000;
export const MAX_SKETCH_DIM = 4000;
export const MIN_SKETCH_FONT_SIZE = 9;
export const MAX_SKETCH_FONT_SIZE = 36;
export const SKETCH_RECT_RADIUS = 8;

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

export function normalizeSketchColor(raw: unknown): SketchColor {
  if (typeof raw !== 'string') return 'default';
  const normalized = raw.trim().toLowerCase();
  return SKETCH_COLOR_SET.has(normalized) ? (normalized as SketchColor) : 'default';
}

export function normalizeSketchStyle(raw: unknown): SketchStyle {
  if (typeof raw === 'string' && raw.trim().toLowerCase() === 'hand') {
    return 'hand';
  }
  return 'clean';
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
  shapes: NormalizedSketchShape[];
}

export const ELLIPSE_SAFE_TEXT_WIDTH_FACTOR = 0.7;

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
  const width = Math.round(
    clampFinite(rec.width, MIN_SKETCH_WIDTH, MAX_SKETCH_WIDTH, DEFAULT_SKETCH_WIDTH),
  );
  const height = Math.round(
    clampFinite(rec.height, MIN_SKETCH_HEIGHT, MAX_SKETCH_HEIGHT, DEFAULT_SKETCH_HEIGHT),
  );
  const style = normalizeSketchStyle(rec.style);
  const id = sanitizeSingleLine(rec.id, 128);
  const title = sanitizeSingleLine(rec.title, 200);
  const subtitle = sanitizeSingleLine(rec.subtitle, 400);

  const rawShapes = Array.isArray(rec.shapes) ? rec.shapes.slice(0, MAX_SKETCH_SHAPES) : [];
  const shapes: NormalizedSketchShape[] = [];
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

    const x = clampFinite(entry.x, MIN_SKETCH_COORD, MAX_SKETCH_COORD, 16);
    const y = clampFinite(entry.y, MIN_SKETCH_COORD, MAX_SKETCH_COORD, 16);
    const size = clampFinite(entry.size, MIN_SKETCH_FONT_SIZE, MAX_SKETCH_FONT_SIZE, 13);
    const align = normalizeSketchAlign(entry.align, kind === 'text' ? 'left' : 'center');
    const color = normalizeSketchColor(entry.color);
    const text =
      sanitizeMultilineText(entry.text, 2000) ??
      sanitizeMultilineText(entry.content, 2000);
    const label = sanitizeMultilineText(entry.label, 200);

    const rawW = resolveFiniteNumber(entry.w) ?? resolveFiniteNumber(entry.width);
    const rawH = resolveFiniteNumber(entry.h) ?? resolveFiniteNumber(entry.height);
    const { w, h } = estimateAutoShapeDims(kind, x, width, size, text, label, rawW, rawH);

    shapes.push({
      id: shapeId,
      kind,
      x,
      y,
      w,
      h,
      points,
      from: sanitizeSingleLine(entry.from, 128),
      to: sanitizeSingleLine(entry.to, 128),
      text,
      label,
      size,
      align,
      color,
      fill: entry.fill === true,
      dashed: entry.dashed === true,
    });
  }

  return {
    id,
    title,
    subtitle,
    width,
    height,
    style,
    shapes,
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
  const finalDist = Math.min(dist * 0.45, edgeDist + (dist > edgeDist + gap + 6 ? gap : 0));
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
    const pStart = intersectBoundaryPoint(fromBox, toBox.cx, toBox.cy, 2);
    const pEnd = intersectBoundaryPoint(toBox, fromBox.cx, fromBox.cy, shape.kind === 'arrow' ? 3 : 2);
    return [pStart, pEnd];
  }

  if (shape.points.length >= 2) {
    const pts = shape.points.slice();
    if (fromBox) {
      pts[0] = intersectBoundaryPoint(fromBox, pts[1][0], pts[1][1], 2);
    }
    if (toBox) {
      const prev = pts[pts.length - 2];
      pts[pts.length - 1] = intersectBoundaryPoint(
        toBox,
        prev[0],
        prev[1],
        shape.kind === 'arrow' ? 3 : 2,
      );
    }
    return pts;
  }

  if (fromBox && !toBox) {
    const endX = shape.x + shape.w;
    const endY = shape.y + shape.h;
    return [intersectBoundaryPoint(fromBox, endX, endY, 2), [endX, endY]];
  }
  if (!fromBox && toBox) {
    return [[shape.x, shape.y], intersectBoundaryPoint(toBox, shape.x, shape.y, 3)];
  }

  return [
    [shape.x, shape.y],
    [shape.x + (shape.w || 80), shape.y + shape.h],
  ];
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

export interface RenderedSketchShape {
  shape: NormalizedSketchShape;
  seed: number;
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
    : Math.max(24, box.w - 20);
  const lines = wrapSketchText(shape.label, availW, labelFontSize);
  if (lines.length === 0) {
    return { labelLayout: null, topReserve: 8 };
  }
  const topOffset = isEllipse ? Math.max(10, box.h * 0.14) : 8;
  const y = Number((box.y + topOffset + labelFontSize * 0.85).toFixed(2));
  const x = isEllipse ? Number(box.cx.toFixed(2)) : Number((box.x + 10).toFixed(2));
  const topReserve = topOffset + lines.length * lineHeight + 4;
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
  const startY = contentTop + Math.max(0, (contentH - totalTextH) / 2) + fontSize * 0.85;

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
    const textLayout = computeClosedShapeTextLayout(shape, box, shape.text, topReserve);
    return { labelLayout, textLayout };
  }
  const bodyText = shape.text ?? shape.label;
  return {
    labelLayout: null,
    textLayout: computeClosedShapeTextLayout(shape, box, bodyText, 8),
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
  for (const shape of normalized.shapes) {
    if (shape.kind !== 'line' && shape.kind !== 'arrow') {
      boxById.set(shape.id, resolveShapeBox(shape, normalized.width));
    }
  }

  const rendered: RenderedSketchShape[] = [];

  for (const shape of normalized.shapes) {
    const seed = hashSketchSeed(shape.id);
    const options: RoughOptions = {
      roughness: isHand ? 1.0 : 0,
      bowing: isHand ? 1.1 : 0,
      disableMultiStroke: !isHand,
      strokeWidth: isHand ? 1.4 : 1.35,
      stroke: 'currentColor',
      seed,
      ...(shape.fill ? { fill: 'currentColor', fillStyle: 'solid' } : {}),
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
    title: normalized.title,
    subtitle: normalized.subtitle,
    shapes: rendered,
  };
}
