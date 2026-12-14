import {
  widgetSchemaHelpers,
  type FlowBlock,
  type SketchColor,
  type SketchStyle,
} from '@features/widgets';

type FlowLayoutEdge = ReturnType<typeof widgetSchemaHelpers.computeFlowLayout>['edges'][number];
type FlowScene = ReturnType<typeof widgetSchemaHelpers.buildFlowRoughScene>;
type RenderedFlowGroup = FlowScene['groups'][number];
type RenderedFlowNode = FlowScene['nodes'][number];
import { clamp01 } from '../graphVideo/motion';
import type { GraphVideoThemePalette } from '../graphVideo/types';
import {
  computeStaggeredShapeProgress,
  resolveVideoSketchColorPair,
  sliceSketchSubpaths,
  splitAndSampleSketchSvgPath,
} from './sketchRenderer';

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

function drawSvgPathListFill(
  ctx: CanvasRenderingContext2D,
  paths: readonly string[],
  fillStyle: string,
  alpha: number,
): void {
  if (alpha <= 0.01 || paths.length === 0) return;
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.fillStyle = fillStyle;
  for (const d of paths) {
    const subpaths = splitAndSampleSketchSvgPath(d);
    for (const sp of subpaths) {
      if (sp.points.length < 3) continue;
      ctx.beginPath();
      ctx.moveTo(sp.points[0].x, sp.points[0].y);
      for (let i = 1; i < sp.points.length; i += 1) {
        ctx.lineTo(sp.points[i].x, sp.points[i].y);
      }
      ctx.closePath();
      ctx.fill();
    }
  }
  ctx.restore();
}

function resolveEdgeColorForVideo(
  edge: FlowLayoutEdge,
  palette: GraphVideoThemePalette,
): string {
  if (edge.color && edge.color !== 'default') {
    return resolveVideoSketchColorPair(edge.color, palette).ink;
  }
  switch (edge.tone) {
    case 'accent':
      return palette.accent;
    case 'success':
      return palette.success;
    case 'warning':
      return palette.warning;
    case 'danger':
      return palette.danger;
    case 'muted':
      return palette.textMuted;
    default:
      return edge.kind === 'back' ? palette.warning : palette.textSecondary;
  }
}

function drawArrowHeadForVideo(
  ctx: CanvasRenderingContext2D,
  edge: FlowLayoutEdge,
  color: string,
): void {
  const pts = edge.points;
  if (pts.length < 2) return;
  const pPrev = pts[pts.length - 2];
  const pTip = pts[pts.length - 1];
  const angle = Math.atan2(pTip.y - pPrev.y, pTip.x - pPrev.x);
  const headLen = 7.5;
  const spread = 0.44;
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(pTip.x, pTip.y);
  ctx.lineTo(
    pTip.x - headLen * Math.cos(angle - spread),
    pTip.y - headLen * Math.sin(angle - spread),
  );
  ctx.lineTo(
    pTip.x - headLen * Math.cos(angle + spread),
    pTip.y - headLen * Math.sin(angle + spread),
  );
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawFlowGroupForVideo(
  ctx: CanvasRenderingContext2D,
  item: RenderedFlowGroup,
  palette: GraphVideoThemePalette,
): void {
  const { group, fillPaths, strokePaths } = item;
  const { ink, fill } = resolveVideoSketchColorPair(group.color, palette);
  drawSvgPathListFill(ctx, fillPaths, fill, 0.7);
  ctx.save();
  ctx.strokeStyle = ink;
  ctx.lineWidth = 1.2;
  ctx.globalAlpha *= 0.72;
  ctx.setLineDash([6, 4]);
  for (const d of strokePaths) {
    for (const sp of splitAndSampleSketchSvgPath(d)) {
      if (sp.points.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(sp.points[0].x, sp.points[0].y);
      for (let i = 1; i < sp.points.length; i += 1) {
        ctx.lineTo(sp.points[i].x, sp.points[i].y);
      }
      ctx.stroke();
    }
  }
  ctx.setLineDash([]);
  ctx.restore();

  if (group.labelLines.length > 0) {
    ctx.save();
    ctx.font = `600 11px ${palette.fontSans}`;
    ctx.fillStyle = ink;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    group.labelLines.forEach((line, idx) => {
      ctx.fillText(line, group.x + 12, group.y + 17 + idx * 14);
    });
    ctx.restore();
  }
}

function drawFlowNodeForVideo(
  ctx: CanvasRenderingContext2D,
  item: RenderedFlowNode,
  styleMode: SketchStyle,
  progress: number,
  palette: GraphVideoThemePalette,
): void {
  if (progress <= 0.005) return;
  const { node, fillPaths, strokePaths } = item;
  const isLight = palette.mode === 'light';
  const colorKey: SketchColor = node.hasExplicitColor ? node.color : 'default';
  const { ink, fill } = resolveVideoSketchColorPair(colorKey, palette);
  const effectiveFill = node.hasExplicitColor
    ? fill
    : isLight
      ? 'rgba(15, 23, 42, 0.03)'
      : 'rgba(255, 255, 255, 0.04)';

  ctx.save();
  if (node.state === 'dim') {
    ctx.globalAlpha *= 0.5;
  }

  const fillAlpha = clamp01((progress - 0.15) / 0.85);
  drawSvgPathListFill(ctx, fillPaths, effectiveFill, fillAlpha);

  const sampledStrokes = strokePaths.flatMap((d) => splitAndSampleSketchSvgPath(d));
  const sliced = sliceSketchSubpaths(sampledStrokes, progress);
  if (sliced.subpaths.length > 0) {
    ctx.save();
    ctx.strokeStyle = ink;
    ctx.lineWidth = node.state === 'doing' ? 1.9 : styleMode === 'hand' ? 1.4 : 1.3;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (node.state === 'todo') {
      ctx.setLineDash([5, 4]);
    }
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
    ctx.restore();
  }

  const textAlpha = clamp01((progress - 0.35) / 0.65);
  if (textAlpha > 0.01) {
    ctx.save();
    ctx.globalAlpha *= textAlpha;
    const textBlockH =
      node.labelLines.length * 16 +
      (node.sublabelLines.length > 0 ? 3 + node.sublabelLines.length * 14 : 0);
    const textStartY = node.y + (node.height - textBlockH) / 2;

    ctx.font = `600 12px ${palette.fontSans}`;
    ctx.fillStyle = palette.textPrimary;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    node.labelLines.forEach((line, idx) => {
      ctx.fillText(line, node.cx, textStartY + idx * 16 + 12);
    });

    if (node.sublabelLines.length > 0) {
      ctx.font = `400 10.5px ${palette.fontMono}`;
      ctx.fillStyle = palette.textSecondary;
      node.sublabelLines.forEach((line, idx) => {
        ctx.fillText(
          line,
          node.cx,
          textStartY + node.labelLines.length * 16 + 3 + idx * 14 + 10.5,
        );
      });
    }
    ctx.restore();
  }

  ctx.restore();
}

export interface DrawFlowBlockVideoOptions {
  x: number;
  y: number;
  w: number;
  h: number;
  palette: GraphVideoThemePalette;
  addedShapeIds: ReadonlySet<string>;
  transitionProgress: number;
  styleOverride?: SketchStyle;
}

/**
 * Draw a full-resolution `type: "flow"` / `"diagram"` whiteboard block onto a 2D canvas
 * for offline video export, animating newly added nodes (`addedShapeIds`) smoothly.
 */
export function drawFlowBlockForVideo(
  ctx: CanvasRenderingContext2D,
  rawBlock: FlowBlock | unknown,
  options: DrawFlowBlockVideoOptions,
): void {
  const { x, y, w, h, palette, addedShapeIds, transitionProgress, styleOverride } = options;
  const normalized = widgetSchemaHelpers.normalizeFlowBlock(rawBlock);
  const layout = widgetSchemaHelpers.computeFlowLayout(normalized);
  const styleMode = styleOverride ?? layout.style ?? 'clean';
  const scene = widgetSchemaHelpers.buildFlowRoughScene(layout, styleMode);

  const isLight = palette.mode === 'light';
  const boardBg = isLight ? '#fcfbf8' : '#13161d';
  const boardDot = isLight ? 'rgba(24, 24, 27, 0.09)' : 'rgba(255, 255, 255, 0.085)';
  const badgeBg = isLight ? 'rgba(255, 255, 255, 0.94)' : 'rgba(19, 21, 26, 0.92)';

  ctx.save();
  drawRoundedRect(ctx, x, y, w, h, 8);
  ctx.fillStyle = palette.surfaceElevated;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = palette.border;
  ctx.stroke();

  let headerOffset = 8;
  if (layout.label) {
    ctx.font = `600 12px ${palette.fontSans}`;
    ctx.fillStyle = palette.textPrimary;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(layout.label, x + 10, y + 8, Math.max(40, w - 20));
    headerOffset += 17;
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

  if (layout.nodes.length === 0 || layout.width <= 0 || layout.height <= 0) {
    ctx.restore();
    return;
  }

  const scale = Math.min(stageW / layout.width, stageH / layout.height);
  const offsetX = stageX + (stageW - layout.width * scale) / 2;
  const offsetY = stageY + (stageH - layout.height * scale) / 2;

  ctx.save();
  ctx.beginPath();
  ctx.rect(stageX, stageY, stageW, stageH);
  ctx.clip();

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

  // Layer 1: Groups
  for (const grp of scene.groups) {
    drawFlowGroupForVideo(ctx, grp, palette);
  }

  // Layer 2: Edges (progressive draw when connecting newly added nodes)
  const newNodesIndex = new Map<string, number>();
  let newCount = 0;
  for (const item of scene.nodes) {
    if (addedShapeIds.has(item.node.id)) {
      newNodesIndex.set(item.node.id, newCount);
      newCount += 1;
    }
  }

  for (const rEdge of scene.edges) {
    const { edge } = rEdge;
    const fromNew = newNodesIndex.get(edge.from);
    const toNew = newNodesIndex.get(edge.to);
    const edgeProgress =
      toNew !== undefined
        ? computeStaggeredShapeProgress(toNew, newCount, transitionProgress)
        : fromNew !== undefined
          ? computeStaggeredShapeProgress(fromNew, newCount, transitionProgress)
          : 1;
    if (edgeProgress <= 0.01) continue;

    const edgeColor = resolveEdgeColorForVideo(edge, palette);
    const sampled = rEdge.strokePaths.flatMap((d) => splitAndSampleSketchSvgPath(d));
    const sliced = sliceSketchSubpaths(sampled, edgeProgress);

    ctx.save();
    ctx.strokeStyle = edgeColor;
    ctx.lineWidth = 1.6;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.globalAlpha *= 0.88;
    if (edge.dashed) {
      ctx.setLineDash([5, 4]);
    }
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
    if (edgeProgress >= 0.92) {
      drawArrowHeadForVideo(ctx, edge, edgeColor);
    }
    if (edge.label && edge.labelPos && edgeProgress >= 0.75) {
      const pillW = Math.max(28, edge.labelWidth ?? 44);
      const pillH = 18;
      drawRoundedRect(
        ctx,
        edge.labelPos.x - pillW / 2,
        edge.labelPos.y - pillH / 2,
        pillW,
        pillH,
        9,
      );
      ctx.fillStyle = badgeBg;
      ctx.fill();
      ctx.strokeStyle = palette.border;
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.font = `500 10px ${palette.fontMono}`;
      ctx.fillStyle = palette.textSecondary;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(edge.label, edge.labelPos.x, edge.labelPos.y + 0.5);
    }
    ctx.restore();
  }

  // Layer 3: Nodes
  for (const item of scene.nodes) {
    const newIdx = newNodesIndex.get(item.node.id);
    const nodeProgress =
      newIdx !== undefined
        ? computeStaggeredShapeProgress(newIdx, newCount, transitionProgress)
        : 1;
    drawFlowNodeForVideo(ctx, item, styleMode, nodeProgress, palette);
  }

  ctx.restore();
  ctx.restore();
}
