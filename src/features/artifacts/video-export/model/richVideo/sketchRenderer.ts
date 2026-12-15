import type { RichSketchBlock, RichSketchColor, RichSketchStyle } from '@contracts';
import { widgetSchemaHelpers } from '@features/widgets';

type RenderedSketchShape = ReturnType<typeof widgetSchemaHelpers.buildSketchRenderScene>['shapes'][number];
import type { Point2D } from '@shared/lib/math';
import {
  clamp01,
  lerp,
  sliceSampledPath,
  type SampledSvgPath,
} from '../graphVideo/motion';
import type { GraphVideoThemePalette } from '../graphVideo/types';

export interface SlicedSubpathResult {
  subpaths: Point2D[][];
  headPoint: Point2D | null;
}

interface ParsedSketchTokenSeg {
  cmd: 'M' | 'L' | 'Q' | 'C' | 'Z';
  nums: number[];
}

function evalQuad(p0: Point2D, p1: Point2D, p2: Point2D, t: number): Point2D {
  const mt = 1 - t;
  return {
    x: mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x,
    y: mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y,
  };
}

function evalCubic(p0: Point2D, p1: Point2D, p2: Point2D, p3: Point2D, t: number): Point2D {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  return {
    x: mt2 * mt * p0.x + 3 * mt2 * t * p1.x + 3 * mt * t2 * p2.x + t2 * t * p3.x,
    y: mt2 * mt * p0.y + 3 * mt2 * t * p1.y + 3 * mt * t2 * p2.y + t2 * t * p3.y,
  };
}

function parseSketchSubpaths(d: string): ParsedSketchTokenSeg[][] {
  const tokens = d.match(/[MLQCZmlqcz]|-?\d*\.?\d+(?:e[-+]?\d+)?/g) ?? [];
  const subpaths: ParsedSketchTokenSeg[][] = [];
  let current: ParsedSketchTokenSeg[] = [];
  let i = 0;

  while (i < tokens.length) {
    const rawCmd = tokens[i];
    const cmd = rawCmd.toUpperCase();
    if (cmd === 'M' || cmd === 'L') {
      const x = Number(tokens[i + 1]);
      const y = Number(tokens[i + 2]);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        if (cmd === 'M' && current.length > 0) {
          subpaths.push(current);
          current = [];
        }
        current.push({ cmd, nums: [x, y] });
      }
      i += 3;
    } else if (cmd === 'Q') {
      const cx = Number(tokens[i + 1]);
      const cy = Number(tokens[i + 2]);
      const x = Number(tokens[i + 3]);
      const y = Number(tokens[i + 4]);
      if ([cx, cy, x, y].every(Number.isFinite)) {
        current.push({ cmd: 'Q', nums: [cx, cy, x, y] });
      }
      i += 5;
    } else if (cmd === 'C') {
      const c1x = Number(tokens[i + 1]);
      const c1y = Number(tokens[i + 2]);
      const c2x = Number(tokens[i + 3]);
      const c2y = Number(tokens[i + 4]);
      const x = Number(tokens[i + 5]);
      const y = Number(tokens[i + 6]);
      if ([c1x, c1y, c2x, c2y, x, y].every(Number.isFinite)) {
        current.push({ cmd: 'C', nums: [c1x, c1y, c2x, c2y, x, y] });
      }
      i += 7;
    } else if (cmd === 'Z') {
      current.push({ cmd: 'Z', nums: [] });
      i += 1;
    } else {
      i += 1;
    }
  }

  if (current.length > 0) {
    subpaths.push(current);
  }
  return subpaths;
}

function buildSampledFromPoints(points: Point2D[]): SampledSvgPath {
  if (points.length === 0) {
    return { points: [], cumulativeLengths: [], totalLength: 0, endAngle: 0 };
  }
  const cumulativeLengths: number[] = [0];
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    total += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    cumulativeLengths.push(total);
  }
  let endAngle = 0;
  for (let i = points.length - 1; i >= 1; i -= 1) {
    const dx = points[i].x - points[i - 1].x;
    const dy = points[i].y - points[i - 1].y;
    if (Math.hypot(dx, dy) > 1e-4) {
      endAngle = Math.atan2(dy, dx);
      break;
    }
  }
  return { points, cumulativeLengths, totalLength: total, endAngle };
}

/**
 * Split an SVG path (including multiple `M` subpaths and `Z` closures from roughjs)
 * into independently sampled polyline subpaths with accurate arc lengths.
 */
export function splitAndSampleSketchSvgPath(d: string, curveSteps = 18): SampledSvgPath[] {
  const rawSubpaths = parseSketchSubpaths(d);
  const out: SampledSvgPath[] = [];

  for (const segs of rawSubpaths) {
    const points: Point2D[] = [];
    let cur: Point2D = { x: 0, y: 0 };
    let start: Point2D = { x: 0, y: 0 };

    const pushPt = (pt: Point2D) => {
      const prev = points[points.length - 1];
      if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > 1e-4) {
        points.push(pt);
      }
    };

    for (const seg of segs) {
      if (seg.cmd === 'M') {
        cur = { x: seg.nums[0], y: seg.nums[1] };
        start = cur;
        pushPt(cur);
      } else if (seg.cmd === 'L') {
        const target = { x: seg.nums[0], y: seg.nums[1] };
        const dist = Math.hypot(target.x - cur.x, target.y - cur.y);
        const steps = Math.max(1, Math.min(10, Math.ceil(dist / 20)));
        for (let s = 1; s <= steps; s += 1) {
          const u = s / steps;
          pushPt({ x: lerp(cur.x, target.x, u), y: lerp(cur.y, target.y, u) });
        }
        cur = target;
      } else if (seg.cmd === 'Q') {
        const ctrl = { x: seg.nums[0], y: seg.nums[1] };
        const target = { x: seg.nums[2], y: seg.nums[3] };
        for (let s = 1; s <= curveSteps; s += 1) {
          pushPt(evalQuad(cur, ctrl, target, s / curveSteps));
        }
        cur = target;
      } else if (seg.cmd === 'C') {
        const c1 = { x: seg.nums[0], y: seg.nums[1] };
        const c2 = { x: seg.nums[2], y: seg.nums[3] };
        const target = { x: seg.nums[4], y: seg.nums[5] };
        for (let s = 1; s <= curveSteps; s += 1) {
          pushPt(evalCubic(cur, c1, c2, target, s / curveSteps));
        }
        cur = target;
      } else if (seg.cmd === 'Z') {
        const dist = Math.hypot(start.x - cur.x, start.y - cur.y);
        if (dist > 0.5) {
          const steps = Math.max(1, Math.min(8, Math.ceil(dist / 24)));
          for (let s = 1; s <= steps; s += 1) {
            const u = s / steps;
            pushPt({ x: lerp(cur.x, start.x, u), y: lerp(cur.y, start.y, u) });
          }
        }
        cur = start;
      }
    }

    const sampled = buildSampledFromPoints(points);
    if (sampled.points.length > 0) {
      out.push(sampled);
    }
  }

  return out;
}

/**
 * Slice a sequence of sampled subpaths sequentially from `0` to `progress in [0, 1]`.
 */
export function sliceSketchSubpaths(
  subpaths: readonly SampledSvgPath[],
  progress: number,
): SlicedSubpathResult {
  const clamped = clamp01(progress);
  if (subpaths.length === 0 || clamped <= 0) {
    return { subpaths: [], headPoint: null };
  }

  const totalLength = subpaths.reduce((acc, sp) => acc + Math.max(1, sp.totalLength), 0);
  if (clamped >= 1 || totalLength <= 1e-6) {
    const all = subpaths.map((sp) => sp.points);
    const lastSp = subpaths[subpaths.length - 1];
    const head =
      lastSp && lastSp.points.length > 0 ? lastSp.points[lastSp.points.length - 1] : null;
    return { subpaths: all, headPoint: head };
  }

  const targetDist = clamped * totalLength;
  let traversed = 0;
  const visible: Point2D[][] = [];
  let headPoint: Point2D | null = null;

  for (const sp of subpaths) {
    const segLen = Math.max(1, sp.totalLength);
    if (traversed >= targetDist) {
      break;
    }
    if (traversed + segLen <= targetDist) {
      visible.push(sp.points);
      headPoint = sp.points[sp.points.length - 1] ?? headPoint;
      traversed += segLen;
    } else {
      const localProgress = clamp01((targetDist - traversed) / segLen);
      const sliced = sliceSampledPath(sp, localProgress);
      if (sliced.points.length >= 2) {
        visible.push(sliced.points);
        headPoint = sliced.headPoint;
      } else if (sliced.points.length === 1) {
        headPoint = sliced.points[0];
      }
      break;
    }
  }

  return { subpaths: visible, headPoint };
}

/**
 * Compute staggered draw-in progress `0..1` for newly added `sketch` shapes within a keyframe.
 */
export function computeStaggeredShapeProgress(
  newShapeIndex: number,
  totalNewShapes: number,
  transitionProgress: number,
): number {
  const t = clamp01(transitionProgress);
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  if (totalNewShapes <= 1) return t;

  const idx = Math.max(0, Math.min(totalNewShapes - 1, newShapeIndex));
  const windowWidth = Math.max(0.28, Math.min(0.65, 1.5 / totalNewShapes));
  const start = (idx / Math.max(1, totalNewShapes - 1)) * (1 - windowWidth);
  return clamp01((t - start) / windowWidth);
}

export function resolveVideoSketchColorPair(
  color: RichSketchColor,
  palette: GraphVideoThemePalette,
): { ink: string; fill: string } {
  const isLight = palette.mode === 'light';
  switch (color) {
    case 'gray':
      return isLight
        ? { ink: '#6b7280', fill: 'rgba(107, 114, 128, 0.09)' }
        : { ink: '#9ca3af', fill: 'rgba(156, 163, 175, 0.12)' };
    case 'red':
      return isLight
        ? { ink: '#e11d48', fill: 'rgba(225, 29, 72, 0.09)' }
        : { ink: '#fb7185', fill: 'rgba(251, 113, 133, 0.14)' };
    case 'orange':
      return isLight
        ? { ink: '#ea580c', fill: 'rgba(234, 88, 12, 0.095)' }
        : { ink: '#fb923c', fill: 'rgba(251, 146, 60, 0.14)' };
    case 'yellow':
      return isLight
        ? { ink: '#ca8a04', fill: 'rgba(202, 138, 4, 0.10)' }
        : { ink: '#facc15', fill: 'rgba(250, 204, 21, 0.13)' };
    case 'green':
      return isLight
        ? { ink: '#059669', fill: 'rgba(5, 150, 105, 0.09)' }
        : { ink: '#34d399', fill: 'rgba(52, 211, 153, 0.13)' };
    case 'teal':
      return isLight
        ? { ink: '#0d9488', fill: 'rgba(13, 148, 136, 0.09)' }
        : { ink: '#2dd4bf', fill: 'rgba(45, 212, 191, 0.13)' };
    case 'blue':
      return isLight
        ? { ink: '#2563eb', fill: 'rgba(37, 99, 235, 0.09)' }
        : { ink: '#60a5fa', fill: 'rgba(96, 165, 250, 0.15)' };
    case 'violet':
      return isLight
        ? { ink: '#7c3aed', fill: 'rgba(124, 58, 237, 0.09)' }
        : { ink: '#a78bfa', fill: 'rgba(167, 139, 250, 0.15)' };
    case 'pink':
      return isLight
        ? { ink: '#db2777', fill: 'rgba(219, 39, 119, 0.09)' }
        : { ink: '#f472b6', fill: 'rgba(244, 114, 182, 0.14)' };
    case 'default':
    default:
      return isLight
        ? { ink: 'rgba(51, 65, 85, 0.48)', fill: 'rgba(31, 41, 55, 0.06)' }
        : { ink: 'rgba(203, 213, 225, 0.42)', fill: 'rgba(226, 232, 240, 0.08)' };
  }
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawSketchShapeItem(
  ctx: CanvasRenderingContext2D,
  item: RenderedSketchShape,
  styleMode: RichSketchStyle,
  progress: number,
  palette: GraphVideoThemePalette,
): void {
  if (progress <= 0.005) return;
  const { shape, fillMode, fillPaths, strokePaths, labelLayout, textLayout, connectorBadge } =
    item;
  const { ink, fill } = resolveVideoSketchColorPair(shape.color, palette);
  const isLight = palette.mode === 'light';
  const labelInk =
    shape.color === 'default' ? (isLight ? '#0f172a' : '#e2e8f0') : ink;
  const effectiveFill =
    fillMode === 'tint'
      ? isLight
        ? 'rgba(15, 23, 42, 0.025)'
        : 'rgba(255, 255, 255, 0.03)'
      : fill;
  const boardTextColor = isLight ? '#18181b' : 'rgba(226, 232, 240, 0.88)';
  const badgeBg = isLight ? 'rgba(255, 255, 255, 0.94)' : 'rgba(19, 21, 26, 0.92)';

  ctx.save();

  // 1. Fill paths fade in cleanly as stroke reaches completion
  if (fillPaths.length > 0) {
    const fillAlpha = progress >= 0.999 ? 1 : clamp01((progress - 0.35) / 0.65);
    if (fillAlpha > 0.01) {
      ctx.save();
      ctx.globalAlpha = fillAlpha;
      ctx.fillStyle = effectiveFill;
      for (const d of fillPaths) {
        const subpaths = splitAndSampleSketchSvgPath(d);
        ctx.beginPath();
        for (const sp of subpaths) {
          if (sp.points.length < 2) continue;
          ctx.moveTo(sp.points[0].x, sp.points[0].y);
          for (let i = 1; i < sp.points.length; i += 1) {
            ctx.lineTo(sp.points[i].x, sp.points[i].y);
          }
          ctx.closePath();
        }
        ctx.fill();
      }
      ctx.restore();
    }
  }

  // 2. Stroke paths draw progressively from 0 -> 1
  if (strokePaths.length > 0) {
    const allSubpaths: SampledSvgPath[] = [];
    for (const d of strokePaths) {
      allSubpaths.push(...splitAndSampleSketchSvgPath(d));
    }

    const sliced = sliceSketchSubpaths(allSubpaths, progress);
    if (sliced.subpaths.length > 0) {
      ctx.save();
      ctx.strokeStyle = ink;
      ctx.lineWidth = styleMode === 'hand' ? 1.45 : 1.35;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.setLineDash(shape.dashed ? [6, 4] : []);

      for (const pts of sliced.subpaths) {
        if (pts.length < 2) continue;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i += 1) {
          ctx.lineTo(pts[i].x, pts[i].y);
        }
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // Subtle glowing pen tip while actively drawing
      if (progress < 0.995 && sliced.headPoint) {
        const tip = sliced.headPoint;
        const grad = ctx.createRadialGradient(tip.x, tip.y, 0.5, tip.x, tip.y, 7.5);
        grad.addColorStop(0, '#ffffff');
        grad.addColorStop(0.35, ink);
        grad.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(tip.x, tip.y, 7.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  // 3. Labels, text, and connector badges fade in smoothly
  const textAlpha =
    shape.kind === 'text' ? clamp01(progress * 1.4) : clamp01((progress - 0.35) / 0.65);

  if (textAlpha > 0.01) {
    ctx.save();
    ctx.globalAlpha = textAlpha;

    if (labelLayout && labelLayout.lines.length > 0) {
      ctx.font = `600 ${labelLayout.fontSize}px ${palette.fontSans}`;
      ctx.fillStyle = labelInk;
      ctx.textAlign =
        labelLayout.anchor === 'middle'
          ? 'center'
          : labelLayout.anchor === 'end'
            ? 'right'
            : 'left';
      ctx.textBaseline = 'alphabetic';
      labelLayout.lines.forEach((line, lIdx) => {
        ctx.fillText(line, labelLayout.x, labelLayout.y + lIdx * labelLayout.lineHeight);
      });
    }

    if (textLayout && textLayout.lines.length > 0) {
      ctx.font = `500 ${textLayout.fontSize}px ${palette.fontSans}`;
      ctx.fillStyle = shape.kind === 'text' ? labelInk : boardTextColor;
      ctx.textAlign =
        textLayout.anchor === 'middle'
          ? 'center'
          : textLayout.anchor === 'end'
            ? 'right'
            : 'left';
      ctx.textBaseline = 'alphabetic';
      textLayout.lines.forEach((line, lIdx) => {
        ctx.fillText(line, textLayout.x, textLayout.startY + lIdx * textLayout.lineHeight);
      });
    }

    if (connectorBadge) {
      const bx = connectorBadge.cx - connectorBadge.w / 2;
      const by = connectorBadge.cy - connectorBadge.h / 2;
      drawRoundedRect(ctx, bx, by, connectorBadge.w, connectorBadge.h, 4);
      ctx.fillStyle = badgeBg;
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = ink;
      ctx.stroke();

      ctx.font = `600 ${connectorBadge.fontSize}px ${palette.fontSans}`;
      ctx.fillStyle = labelInk;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      const lineH = Math.round(connectorBadge.fontSize * 1.3);
      const baseTop =
        connectorBadge.cy -
        (connectorBadge.lines.length * lineH) / 2 +
        connectorBadge.fontSize * 0.88;
      connectorBadge.lines.forEach((line, lIdx) => {
        ctx.fillText(line, connectorBadge.cx, baseTop + lIdx * lineH);
      });
    }

    ctx.restore();
  }

  ctx.restore();
}

export interface DrawSketchBlockVideoOptions {
  x: number;
  y: number;
  w: number;
  h: number;
  palette: GraphVideoThemePalette;
  addedShapeIds: ReadonlySet<string>;
  transitionProgress: number;
  styleOverride?: RichSketchStyle;
}

/**
 * Draw a full-resolution `type: "sketch"` block onto a 2D canvas for offline video export,
 * animating newly added shapes (`addedShapeIds`) with progressive `clean` or `hand` stroke draw-in.
 */
export function drawSketchBlockForVideo(
  ctx: CanvasRenderingContext2D,
  rawBlock: RichSketchBlock,
  options: DrawSketchBlockVideoOptions,
): void {
  const { x, y, w, h, palette, addedShapeIds, transitionProgress, styleOverride } = options;
  const normalized = widgetSchemaHelpers.layoutSketchBlock(rawBlock);
  const styleMode = styleOverride ?? normalized.style;
  const scene = widgetSchemaHelpers.buildSketchRenderScene(normalized, styleMode);

  const isLight = palette.mode === 'light';
  const boardBg = isLight ? '#fcfbf8' : '#13161d';
  const boardDot = isLight ? 'rgba(24, 24, 27, 0.09)' : 'rgba(255, 255, 255, 0.085)';

  ctx.save();
  drawRoundedRect(ctx, x, y, w, h, 8);
  ctx.fillStyle = palette.surfaceElevated;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = palette.border;
  ctx.stroke();

  let headerOffset = 8;
  if (scene.title) {
    ctx.font = `600 12px ${palette.fontSans}`;
    ctx.fillStyle = palette.textPrimary;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(scene.title, x + 10, y + 8, Math.max(40, w - 20));
    headerOffset += 17;
  }
  if (scene.subtitle) {
    ctx.font = `400 10.5px ${palette.fontSans}`;
    ctx.fillStyle = palette.textMuted;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(scene.subtitle, x + 10, y + headerOffset, Math.max(40, w - 20));
    headerOffset += 15;
  }

  const stageX = x + 10;
  const stageY = y + headerOffset + 2;
  const stageW = Math.max(40, w - 20);
  const stageH = Math.max(40, h - headerOffset - 12);

  drawRoundedRect(ctx, stageX, stageY, stageW, stageH, 6);
  ctx.fillStyle = boardBg;
  ctx.fill();
  ctx.lineWidth = 0.9;
  ctx.strokeStyle = palette.border;
  ctx.stroke();

  const scale = Math.min(stageW / scene.width, stageH / scene.height);
  const offsetX = stageX + (stageW - scene.width * scale) / 2;
  const offsetY = stageY + (stageH - scene.height * scale) / 2;

  ctx.save();
  ctx.beginPath();
  ctx.rect(stageX, stageY, stageW, stageH);
  ctx.clip();

  // Dot matrix background matching SketchBlockView
  ctx.fillStyle = boardDot;
  const dotStep = 16 * scale;
  if (dotStep >= 5) {
    for (let dx = offsetX + 1.5 * scale; dx < stageX + stageW; dx += dotStep) {
      for (let dy = offsetY + 1.5 * scale; dy < stageY + stageH; dy += dotStep) {
        ctx.beginPath();
        ctx.arc(dx, dy, Math.max(0.6, 0.85 * scale), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  ctx.translate(offsetX, offsetY);
  ctx.scale(scale, scale);

  const newShapesIndices = new Map<string, number>();
  let newCounter = 0;
  for (const item of scene.shapes) {
    if (addedShapeIds.has(item.shape.id)) {
      newShapesIndices.set(item.shape.id, newCounter);
      newCounter += 1;
    }
  }

  for (const item of scene.shapes) {
    const newIdx = newShapesIndices.get(item.shape.id);
    const shapeProgress =
      newIdx !== undefined
        ? computeStaggeredShapeProgress(newIdx, newCounter, transitionProgress)
        : 1;
    drawSketchShapeItem(ctx, item, styleMode, shapeProgress, palette);
  }

  ctx.restore();
  ctx.restore();
}
