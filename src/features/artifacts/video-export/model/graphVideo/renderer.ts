import type { GraphEdgeKind, GraphMilestone, GraphNodeStatus } from '@contracts';
import type { SchemaBlock } from '../../../../../components/schemaBlocks'; // TODO(#378)
import { getCurrentLocale, getDictionary } from '@shared/i18n';
import { formatCompactFileRef } from '../../../graph/model/artifactGraph';
import {
  clamp01,
  computeGlobalGraphCamera,
  computeSmartCameraTarget,
  easeInOutCubic,
  easeOutBack,
  easeOutCubic,
  easeOutQuart,
  interpolateGraphSceneLayout,
  lerp,
  resolveFrameCameraTransform,
  type AnimatedEdgeFrame,
  type AnimatedGroupFrame,
  type AnimatedNodeFrame,
} from './motion';
import { drawRichNodeBlocksPreview } from './richNodeRenderer';
import {
  DEFAULT_VIDEO_FOOTER_HEIGHT,
  DEFAULT_VIDEO_HEADER_HEIGHT,
  DEFAULT_VIDEO_LOGICAL_HEIGHT,
  DEFAULT_VIDEO_LOGICAL_WIDTH,
  DEFAULT_VIDEO_PIXEL_RATIO,
  type GraphVideoKeyframe,
  type GraphVideoPlan,
  type GraphVideoThemePalette,
  type RenderGraphVideoFrameOptions,
} from './types';

const STATUS_ICONS: Record<GraphNodeStatus, string> = {
  exploring: '◌',
  active: '●',
  verified: '✓',
  rejected: '✕',
  blocked: '!',
  decided: '★',
};

function drawRoundedRectPath(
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

function truncateTextToWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string {
  if (!text || maxWidth <= 0) return '';
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ellipsis = '…';
  const ellipsisW = ctx.measureText(ellipsis).width;
  if (ellipsisW >= maxWidth) return ellipsis;

  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(text.slice(0, mid)).width + ellipsisW <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return `${text.slice(0, lo).trimEnd()}${ellipsis}`;
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned || maxWidth <= 0 || maxLines <= 0) return [];
  if (maxLines === 1) {
    return [truncateTextToWidth(ctx, cleaned, maxWidth)];
  }

  const lines: string[] = [];
  let remaining = cleaned;

  while (remaining.length > 0 && lines.length < maxLines) {
    if (lines.length === maxLines - 1) {
      lines.push(truncateTextToWidth(ctx, remaining, maxWidth));
      break;
    }
    if (ctx.measureText(remaining).width <= maxWidth) {
      lines.push(remaining);
      break;
    }

    let lo = 1;
    let hi = remaining.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (ctx.measureText(remaining.slice(0, mid)).width <= maxWidth) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }

    let cut = lo;
    const lastSpace = remaining.lastIndexOf(' ', cut);
    if (lastSpace > Math.floor(cut * 0.55)) {
      cut = lastSpace;
    }

    lines.push(remaining.slice(0, cut).trimEnd());
    remaining = remaining.slice(cut).trimStart();
  }

  return lines;
}

function getGroupToneColor(tone: string, palette: GraphVideoThemePalette): string | null {
  switch (tone) {
    case 'accent':
    case 'info':
      return palette.accent;
    case 'success':
      return palette.success;
    case 'warning':
      return palette.warning;
    case 'danger':
      return palette.danger;
    default:
      return null;
  }
}

function getEdgeColor(kind: GraphEdgeKind, palette: GraphVideoThemePalette): string {
  switch (kind) {
    case 'supports':
      return palette.success;
    case 'refutes':
      return palette.danger;
    case 'spawns':
      return palette.warning;
    case 'evolves_to':
      return palette.evolves;
    default:
      return palette.accent;
  }
}

function getStatusColor(status: GraphNodeStatus, palette: GraphVideoThemePalette): string {
  switch (status) {
    case 'exploring':
      return palette.exploring;
    case 'active':
      return palette.accent;
    case 'verified':
      return palette.success;
    case 'rejected':
      return palette.danger;
    case 'blocked':
      return palette.danger;
    case 'decided':
      return palette.success;
  }
}

function drawGroupZone(
  ctx: CanvasRenderingContext2D,
  frame: AnimatedGroupFrame,
  palette: GraphVideoThemePalette,
): void {
  const { group, x, y, w, h, alpha, scale } = frame;
  const toneColor = getGroupToneColor(group.tone, palette);

  ctx.save();
  if (Math.abs(scale - 1) > 0.001) {
    const cx = x + w / 2;
    const cy = y + h / 2;
    ctx.translate(cx, cy);
    ctx.scale(scale, scale);
    ctx.translate(-cx, -cy);
  }
  ctx.globalAlpha = alpha;

  // Tinted zone background
  drawRoundedRectPath(ctx, x, y, w, h, 14);
  ctx.fillStyle = palette.surfaceElevated;
  ctx.globalAlpha = alpha * (palette.mode === 'light' ? 0.68 : 0.58);
  ctx.fill();

  if (toneColor) {
    ctx.fillStyle = toneColor;
    ctx.globalAlpha = alpha * (palette.mode === 'light' ? 0.055 : 0.075);
    ctx.fill();
  }

  // Border (dashed normally, solid accent highlight when newly introduced or changed)
  ctx.globalAlpha = alpha * (group.isChanged ? 0.85 : 0.65);
  ctx.lineWidth = group.isChanged ? 1.6 : 1.1;
  ctx.strokeStyle = group.isChanged ? palette.accent : (toneColor ?? palette.borderStrong);
  ctx.setLineDash(group.isChanged ? [] : [5, 4]);
  ctx.stroke();
  ctx.setLineDash([]);

  // Header label
  ctx.globalAlpha = alpha;
  ctx.font = `700 11px ${palette.fontSans}`;
  ctx.fillStyle = palette.textSecondary;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillText(truncateTextToWidth(ctx, group.title, Math.max(40, w - 24)), x + 12, y + 8);

  ctx.restore();
}

function drawEdge(
  ctx: CanvasRenderingContext2D,
  frame: AnimatedEdgeFrame,
  palette: GraphVideoThemePalette,
  edgeLabels: Record<GraphEdgeKind, string>,
): void {
  const { edgeLayout, slicedPath, drawProgress, arrowAlpha, arrowScale, labelAlpha, pulseAlpha } =
    frame;
  const { edge } = edgeLayout;
  const pts = slicedPath.points;
  if (pts.length < 2 || drawProgress <= 0.005) return;

  const color = getEdgeColor(edge.kind, palette);
  const baseAlpha = edgeLayout.isChanged ? 0.96 : 0.88;

  ctx.save();
  ctx.globalAlpha = baseAlpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = edgeLayout.isChanged ? 2.6 : edge.kind === 'evolves_to' ? 2.1 : 1.8;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (edge.kind === 'refutes') {
    ctx.setLineDash([5, 4]);
  } else if (edge.kind === 'spawns') {
    ctx.setLineDash([3, 3]);
  }

  if (edgeLayout.isChanged) {
    ctx.shadowColor = color;
    ctx.shadowBlur = frame.isNew ? 9 : 6;
  }

  // Draw progressive / morphed polyline along sampled Bézier points
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i += 1) {
    ctx.lineTo(pts[i].x, pts[i].y);
  }
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.shadowBlur = 0;

  // Glowing pulse particle riding the growing line tip
  if (pulseAlpha > 0.01) {
    const tip = slicedPath.headPoint;
    ctx.save();
    const auraRadius = 11;
    const grad = ctx.createRadialGradient(tip.x, tip.y, 1, tip.x, tip.y, auraRadius);
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.32, color);
    grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.globalAlpha = pulseAlpha * 0.92;
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(tip.x, tip.y, auraRadius, 0, Math.PI * 2);
    ctx.fill();

    // Crisp luminous core dot
    ctx.globalAlpha = pulseAlpha;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(tip.x, tip.y, 2.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Arrowhead smoothly materializing upon reaching target node
  if (arrowAlpha > 0.01) {
    const endPt = frame.sampledPath.points[frame.sampledPath.points.length - 1] ?? slicedPath.headPoint;
    const endAngle = frame.sampledPath.endAngle;
    const arrowLen = (edgeLayout.isChanged ? 8.8 : 7.6) * arrowScale;
    const arrowHalfW = 3.7 * arrowScale;

    ctx.save();
    ctx.globalAlpha = baseAlpha * arrowAlpha;
    ctx.translate(endPt.x, endPt.y);
    ctx.rotate(endAngle);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(-arrowLen, -arrowHalfW);
    ctx.lineTo(-arrowLen * 0.82, 0);
    ctx.lineTo(-arrowLen, arrowHalfW);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // Edge label capsule smoothly emerging as line crosses midpoint
  const showLabel = Boolean(edge.label?.trim()) || edge.kind === 'refutes' || edgeLayout.isChanged;
  if (showLabel && labelAlpha > 0.02) {
    const labelText = edge.label?.trim() || edgeLabels[edge.kind];
    ctx.save();
    ctx.globalAlpha = baseAlpha * labelAlpha;
    ctx.font = `600 9.5px ${palette.fontSans}`;
    const textW = ctx.measureText(labelText).width;
    const pillW = Math.max(34, Math.ceil(textW + 14));
    const pillH = 18;
    const px = frame.labelX - pillW / 2;
    const py = frame.labelY - pillH / 2;

    drawRoundedRectPath(ctx, px, py, pillW, pillH, 9);
    ctx.fillStyle = palette.surfaceElevated;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = edgeLayout.isChanged ? color : palette.borderStrong;
    ctx.stroke();

    ctx.fillStyle = edgeLayout.isChanged ? palette.textPrimary : palette.textSecondary;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(labelText, frame.labelX, frame.labelY + 0.5);
    ctx.restore();
  }

  ctx.restore();
}

function drawStatusRipple(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  color: string,
  rippleProgress: number,
): void {
  const t = clamp01(rippleProgress);
  if (t <= 0 || t >= 1) return;

  // Primary semantic expanding halo
  const p1 = easeOutQuart(t);
  const spread1 = 3 + p1 * 22;
  const alpha1 = (1 - p1) * 0.72;
  if (alpha1 > 0.01) {
    ctx.save();
    drawRoundedRectPath(ctx, x - spread1, y - spread1, w + spread1 * 2, h + spread1 * 2, radius + spread1 * 0.45);
    ctx.strokeStyle = color;
    ctx.lineWidth = lerp(3.0, 0.9, p1);
    ctx.globalAlpha = alpha1;
    ctx.shadowColor = color;
    ctx.shadowBlur = 10 * (1 - p1);
    ctx.stroke();
    ctx.restore();
  }

  // Secondary delayed echo ring for cinema depth
  const t2 = clamp01((t - 0.16) / 0.84);
  if (t2 > 0 && t2 < 1) {
    const p2 = easeOutCubic(t2);
    const spread2 = 2 + p2 * 14;
    const alpha2 = (1 - p2) * 0.44;
    ctx.save();
    drawRoundedRectPath(ctx, x - spread2, y - spread2, w + spread2 * 2, h + spread2 * 2, radius + spread2 * 0.4);
    ctx.strokeStyle = color;
    ctx.lineWidth = lerp(2.0, 0.7, p2);
    ctx.globalAlpha = alpha2;
    ctx.stroke();
    ctx.restore();
  }
}

function drawNodeCard(
  ctx: CanvasRenderingContext2D,
  frame: AnimatedNodeFrame,
  palette: GraphVideoThemePalette,
  statusLabels: Record<GraphNodeStatus, string>,
  transitionProgress: number,
): void {
  const { nodeLayout, scale, alpha, liftY, statusChanged, rippleProgress } = frame;
  const { node } = nodeLayout;
  if (alpha <= 0.01) return;

  const statusColor = getStatusColor(node.status, palette);
  const isRejected = node.status === 'rejected';

  const x = frame.x;
  const y = frame.y + liftY;
  const w = frame.w;
  const h = frame.h;
  const r = 10;

  ctx.save();

  // Status transition expanding ripple ring behind card
  if (statusChanged && rippleProgress > 0 && rippleProgress < 1) {
    drawStatusRipple(ctx, x, y, w, h, r, statusColor, rippleProgress);
  }

  // Elastic pop-in scale around card center
  if (Math.abs(scale - 1) > 0.001) {
    const cx = x + w / 2;
    const cy = y + h / 2;
    ctx.translate(cx, cy);
    ctx.scale(scale, scale);
    ctx.translate(-cx, -cy);
  }

  ctx.globalAlpha = alpha;

  // Subtle card shadow
  ctx.save();
  ctx.shadowColor = palette.mode === 'light' ? 'rgba(24, 24, 27, 0.12)' : 'rgba(0, 0, 0, 0.34)';
  ctx.shadowBlur = frame.isNew ? 14 : 10;
  ctx.shadowOffsetY = 3;
  drawRoundedRectPath(ctx, x, y, w, h, r);
  ctx.fillStyle = isRejected ? palette.surface : palette.surfaceElevated;
  ctx.fill();
  ctx.restore();

  // Status surface tint (brighter pulse on status transition)
  if (
    node.status === 'active' ||
    node.status === 'verified' ||
    node.status === 'blocked' ||
    node.status === 'decided'
  ) {
    ctx.save();
    drawRoundedRectPath(ctx, x, y, w, h, r);
    ctx.fillStyle = statusColor;
    const flashBoost = statusChanged ? Math.sin(clamp01(rippleProgress) * Math.PI) * 0.14 : 0;
    ctx.globalAlpha = alpha * ((node.status === 'decided' ? 0.11 : 0.08) + flashBoost);
    ctx.fill();
    ctx.restore();
  }

  // Clipped left status stripe (4px)
  ctx.save();
  drawRoundedRectPath(ctx, x, y, w, h, r);
  ctx.clip();
  if (node.status === 'decided') {
    const grad = ctx.createLinearGradient(x, y, x, y + h);
    grad.addColorStop(0, palette.decidedAmber);
    grad.addColorStop(1, palette.success);
    ctx.fillStyle = grad;
  } else {
    ctx.fillStyle = statusColor;
  }
  ctx.fillRect(x, y, 4, h);
  ctx.restore();

  // Card border
  drawRoundedRectPath(ctx, x, y, w, h, r);
  ctx.lineWidth = nodeLayout.isChanged ? 1.85 : 1.1;
  ctx.strokeStyle = statusChanged
    ? statusColor
    : nodeLayout.isChanged
      ? palette.accent
      : statusColor;
  if (node.status === 'exploring' || isRejected) {
    ctx.setLineDash([4, 3]);
  }
  ctx.globalAlpha = alpha * (nodeLayout.isChanged ? 0.96 : 0.58);
  ctx.stroke();
  ctx.setLineDash([]);

  // Highlight halo for changed / newly created nodes in this step
  if (nodeLayout.isChanged) {
    const eased = easeOutCubic(transitionProgress);
    const haloAlpha = Math.max(0.18, 0.48 * (1 - eased * 0.45));
    drawRoundedRectPath(ctx, x - 2.5, y - 2.5, w + 5, h + 5, r + 2);
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = statusChanged ? statusColor : palette.accent;
    ctx.globalAlpha = alpha * haloAlpha;
    ctx.stroke();
  }

  ctx.globalAlpha = alpha;
  const padL = 13;
  const padR = 10;
  const contentW = w - padL - padR;

  // Row 1: Status pill + #seq
  const statusText = `${STATUS_ICONS[node.status]} ${statusLabels[node.status]}`;
  ctx.font = `700 9.5px ${palette.fontSans}`;
  const pillTextW = ctx.measureText(statusText).width;
  const pillW = Math.min(contentW - 28, Math.ceil(pillTextW + 12));
  const pillH = 16;
  const pillX = x + padL;
  const pillY = y + 8;

  ctx.save();
  drawRoundedRectPath(ctx, pillX, pillY, pillW, pillH, 8);
  ctx.fillStyle = statusColor;
  ctx.globalAlpha = alpha * 0.16;
  ctx.fill();
  ctx.restore();

  ctx.fillStyle = statusColor;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(truncateTextToWidth(ctx, statusText, pillW - 8), pillX + 6, pillY + pillH / 2 + 0.5);

  // Step seq badge on top-right
  ctx.font = `600 9.5px ${palette.fontMono}`;
  ctx.fillStyle = palette.textMuted;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText(`#${node.updatedSeq}`, x + w - padR, pillY + pillH / 2 + 0.5);

  // Row 2: Node title
  const titleY = pillY + pillH + 7;
  ctx.font = `600 12px ${palette.fontSans}`;
  ctx.fillStyle = isRejected ? palette.textSecondary : palette.textPrimary;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const renderedTitle = truncateTextToWidth(ctx, node.title, contentW);
  ctx.fillText(renderedTitle, x + padL, titleY);

  if (isRejected) {
    const tw = ctx.measureText(renderedTitle).width;
    ctx.strokeStyle = palette.textSecondary;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + padL, titleY + 6.5);
    ctx.lineTo(x + padL + tw, titleY + 6.5);
    ctx.stroke();
  }

  // Row 3: Node summary (1 line for rich nodes, up to 2 lines for plain nodes)
  const nodeBlocks = Array.isArray(node.blocks) ? node.blocks : [];
  const hasRichBlocks = nodeBlocks.length > 0;
  let nextContentY = titleY + 18;
  if (node.summary?.trim()) {
    ctx.font = `400 10.5px ${palette.fontSans}`;
    ctx.fillStyle = palette.textSecondary;
    const summaryLines = wrapTextLines(ctx, node.summary, contentW, hasRichBlocks ? 1 : 2);
    let sy = nextContentY;
    for (const line of summaryLines) {
      ctx.fillText(line, x + padL, sy);
      sy += 14;
    }
    nextContentY = sy + 2;
  }

  // Row 3.5: Rich node embedded SchemaCard blocks preview
  if (hasRichBlocks) {
    const footerReserve = node.fileRef?.trim() ? 30 : 8;
    const blocksMaxH = y + h - footerReserve - nextContentY;
    if (blocksMaxH >= 20) {
      drawRichNodeBlocksPreview(
        ctx,
        nodeBlocks as SchemaBlock[],
        x + padL,
        nextContentY,
        contentW,
        blocksMaxH,
        palette,
      );
    }
  }

  // Row 4: Compact fileRef chip (if present)
  if (node.fileRef?.trim()) {
    const compactRef = `⌘ ${formatCompactFileRef(node.fileRef)}`;
    ctx.font = `500 9.5px ${palette.fontMono}`;
    const chipText = truncateTextToWidth(ctx, compactRef, contentW - 12);
    const chipW = Math.min(contentW, Math.ceil(ctx.measureText(chipText).width + 12));
    const chipH = 18;
    const chipX = x + padL;
    const chipY = y + h - chipH - 7;

    drawRoundedRectPath(ctx, chipX, chipY, chipW, chipH, 5);
    ctx.fillStyle = palette.surface;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = palette.border;
    ctx.stroke();

    ctx.fillStyle = palette.textSecondary;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(chipText, chipX + 6, chipY + chipH / 2 + 0.5);
  }

  ctx.restore();
}

function drawMilestoneBannerOverlay(
  ctx: CanvasRenderingContext2D,
  milestone: GraphMilestone,
  badgeLabel: string,
  palette: GraphVideoThemePalette,
  logicalW: number,
  stageY: number,
  transitionProgress: number,
): void {
  const slideT = easeOutBack(clamp01(transitionProgress * 1.25), 1.05);
  const fadeT = easeOutCubic(clamp01(transitionProgress * 1.5));
  if (fadeT <= 0.01) return;

  ctx.save();
  const tagText = `★ ${badgeLabel}`;
  ctx.font = `700 10.5px ${palette.fontSans}`;
  const tagW = Math.ceil(ctx.measureText(tagText).width + 14);

  const summaryPart = milestone.summary?.trim() ? ` · ${milestone.summary.trim()}` : '';
  const bodyFull = `${milestone.title}${summaryPart}`;
  ctx.font = `600 11.5px ${palette.fontSans}`;
  const maxBannerW = Math.min(logicalW - 48, 620);
  const maxBodyW = Math.max(100, maxBannerW - tagW - 34);
  const bodyText = truncateTextToWidth(ctx, bodyFull, maxBodyW);
  const bodyW = Math.ceil(ctx.measureText(bodyText).width);

  const bannerW = Math.min(maxBannerW, tagW + bodyW + 30);
  const bannerH = 30;
  const bannerX = Math.round((logicalW - bannerW) / 2);
  const bannerY = lerp(stageY - bannerH - 6, stageY + 12, slideT);

  ctx.globalAlpha = fadeT;

  // Soft celebratory elevation shadow
  ctx.save();
  ctx.shadowColor = palette.mode === 'light' ? 'rgba(16, 185, 129, 0.22)' : 'rgba(16, 185, 129, 0.34)';
  ctx.shadowBlur = 16;
  ctx.shadowOffsetY = 4;
  drawRoundedRectPath(ctx, bannerX, bannerY, bannerW, bannerH, 15);
  ctx.fillStyle = palette.surfaceElevated;
  ctx.fill();
  ctx.restore();

  // Subtle green tint + crisp glowing border
  ctx.save();
  drawRoundedRectPath(ctx, bannerX, bannerY, bannerW, bannerH, 15);
  ctx.fillStyle = palette.success;
  ctx.globalAlpha = fadeT * (palette.mode === 'light' ? 0.1 : 0.14);
  ctx.fill();
  ctx.globalAlpha = fadeT * 0.78;
  ctx.strokeStyle = palette.success;
  ctx.lineWidth = 1.25;
  ctx.stroke();
  ctx.restore();

  // Left milestone pill
  const tagX = bannerX + 6;
  const tagY = bannerY + 5;
  const tagH = 20;
  ctx.save();
  drawRoundedRectPath(ctx, tagX, tagY, tagW, tagH, 10);
  ctx.fillStyle = palette.success;
  ctx.globalAlpha = fadeT * 0.22;
  ctx.fill();
  ctx.restore();

  ctx.font = `700 10.5px ${palette.fontSans}`;
  ctx.fillStyle = palette.success;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(tagText, tagX + tagW / 2, bannerY + bannerH / 2 + 0.5);

  // Milestone title & summary
  ctx.font = `600 11.5px ${palette.fontSans}`;
  ctx.fillStyle = palette.textPrimary;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(bodyText, tagX + tagW + 10, bannerY + bannerH / 2 + 0.5);

  ctx.restore();
}

/**
 * Draw a single deterministic HD vector frame for `keyframe` onto `ctx` with:
 * - Layout morphing (`prevLayout` -> `layout`)
 * - Progressive Bézier edge growth + glowing pulse head + smooth arrow reveal
 * - Elastic node pop-in (`scale 0.86 -> 1.0`) + status transition semantic ripples
 * - Milestone slide-in highlight banner
 * - Smart camera pan & zoom + ending panoramic Zoom-Out Reveal
 */
export function renderGraphVideoFrame(
  ctx: CanvasRenderingContext2D,
  plan: GraphVideoPlan,
  keyframe: GraphVideoKeyframe,
  palette: GraphVideoThemePalette,
  options: RenderGraphVideoFrameOptions = {},
): void {
  const logicalW = options.logicalWidth ?? DEFAULT_VIDEO_LOGICAL_WIDTH;
  const logicalH = options.logicalHeight ?? DEFAULT_VIDEO_LOGICAL_HEIGHT;
  const pixelRatio = options.pixelRatio ?? DEFAULT_VIDEO_PIXEL_RATIO;
  const locale = options.locale ?? getCurrentLocale();
  const dict = getDictionary(locale).artifactGraph;
  const transitionProgress = clamp01(options.transitionProgress ?? 1);
  const holdProgress = clamp01(options.holdProgress ?? 0);
  const eased = easeOutCubic(transitionProgress);

  const headerH = DEFAULT_VIDEO_HEADER_HEIGHT;
  const footerH = DEFAULT_VIDEO_FOOTER_HEIGHT;
  const stageY = headerH;
  const stageH = Math.max(120, logicalH - headerH - footerH);

  ctx.save();
  ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);

  // 1. Canvas background
  ctx.fillStyle = palette.surface;
  ctx.fillRect(0, 0, logicalW, logicalH);

  // Subtle dot grid inside main graph stage
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, stageY, logicalW, stageH);
  ctx.clip();
  ctx.fillStyle = palette.textMuted;
  ctx.globalAlpha = palette.mode === 'light' ? 0.22 : 0.18;
  const gridStep = 18;
  for (let gx = 9; gx < logicalW; gx += gridStep) {
    for (let gy = stageY + 9; gy < stageY + stageH; gy += gridStep) {
      ctx.fillRect(gx, gy, 1.2, 1.2);
    }
  }
  ctx.restore();

  // 2. Smart Camera Pan & Zoom + Ending Panoramic Zoom-Out Reveal
  const globalCam = computeGlobalGraphCamera(plan.worldBounds, logicalW, stageH);
  const targetCam =
    options.targetCamera ??
    computeSmartCameraTarget(keyframe, plan.worldBounds, logicalW, stageH);
  const prevKeyframe =
    keyframe.index > 0 ? plan.keyframes[keyframe.index - 1] ?? null : null;
  const prevCam =
    options.prevCamera ??
    (prevKeyframe
      ? computeSmartCameraTarget(prevKeyframe, plan.worldBounds, logicalW, stageH)
      : targetCam);
  const isFinalKeyframe =
    options.isFinalKeyframe ?? keyframe.index === plan.keyframes.length - 1;

  const activeCamera =
    options.cameraOverride ??
    resolveFrameCameraTransform({
      prevCamera: prevCam,
      targetCamera: targetCam,
      globalCamera: globalCam,
      transitionProgress,
      holdProgress,
      isFinalKeyframe,
      stageWidth: logicalW,
      stageHeight: stageH,
    });

  // 3. Interpolated scene elements (layout morphing, edge draw, pop-in, ripples)
  const scene = interpolateGraphSceneLayout(keyframe, transitionProgress);

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, stageY, logicalW, stageH);
  ctx.clip();
  ctx.translate(activeCamera.x, stageY + activeCamera.y);
  ctx.scale(activeCamera.scale, activeCamera.scale);

  for (const grpFrame of scene.groups) {
    drawGroupZone(ctx, grpFrame, palette);
  }
  for (const edgeFrame of scene.edges) {
    drawEdge(ctx, edgeFrame, palette, dict.edgeLabels);
  }
  for (const nodeFrame of scene.nodes) {
    drawNodeCard(ctx, nodeFrame, palette, dict.statusLabels, transitionProgress);
  }
  ctx.restore();

  // Milestone slide-in overlay inside stage top
  if (keyframe.milestone) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, stageY, logicalW, stageH);
    ctx.clip();
    drawMilestoneBannerOverlay(
      ctx,
      keyframe.milestone,
      dict.milestoneBadge,
      palette,
      logicalW,
      stageY,
      transitionProgress,
    );
    ctx.restore();
  }

  // 4. Top Header Bar (Title, Branch Pill, Step Progress)
  ctx.fillStyle = palette.surfaceElevated;
  ctx.fillRect(0, 0, logicalW, headerH);
  ctx.fillStyle = palette.border;
  ctx.fillRect(0, headerH - 1, logicalW, 1);

  // Accent indicator dot
  ctx.save();
  ctx.fillStyle = keyframe.milestone ? palette.success : palette.accent;
  ctx.beginPath();
  ctx.arc(20, headerH / 2, 4.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Right pills: step counter + branch pill
  const stepText = dict.stepCounter(keyframe.stepSeq, plan.totalSteps);
  ctx.font = `600 11.5px ${palette.fontMono}`;
  const stepPillW = Math.ceil(ctx.measureText(stepText).width + 18);
  const stepPillX = logicalW - 16 - stepPillW;
  const pillH = 24;
  const pillY = Math.round((headerH - pillH) / 2);

  drawRoundedRectPath(ctx, stepPillX, pillY, stepPillW, pillH, 12);
  ctx.fillStyle = palette.accentSoft;
  ctx.fill();
  ctx.strokeStyle = palette.accent;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = palette.accent;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(stepText, stepPillX + stepPillW / 2, pillY + pillH / 2 + 0.5);

  // Branch pill
  ctx.font = `600 11px ${palette.fontSans}`;
  const branchText = truncateTextToWidth(ctx, plan.branchLabel, 190);
  const branchPillW = Math.ceil(ctx.measureText(branchText).width + 18);
  const branchPillX = stepPillX - 8 - branchPillW;

  drawRoundedRectPath(ctx, branchPillX, pillY, branchPillW, pillH, 12);
  ctx.fillStyle = palette.surface;
  ctx.fill();
  ctx.strokeStyle = palette.borderStrong;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = palette.textSecondary;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(branchText, branchPillX + branchPillW / 2, pillY + pillH / 2 + 0.5);

  // Graph title on left
  const maxTitleW = Math.max(120, branchPillX - 44);
  ctx.font = `700 14.5px ${palette.fontSans}`;
  ctx.fillStyle = palette.textPrimary;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(truncateTextToWidth(ctx, plan.title, maxTitleW), 33, headerH / 2 + 0.5);

  // 5. Bottom Replay Subtitle Bar (Progress Track + Milestone/Note Subtitle)
  const footerY = logicalH - footerH;
  ctx.fillStyle = palette.surfaceElevated;
  ctx.fillRect(0, footerY, logicalW, footerH);
  ctx.fillStyle = palette.border;
  ctx.fillRect(0, footerY, logicalW, 1);

  const targetRatio = plan.totalSteps > 0 ? Math.min(1, keyframe.stepSeq / plan.totalSteps) : 0;
  const prevRatio = options.prevProgressRatio ?? targetRatio;
  const progressRatio = prevRatio + (targetRatio - prevRatio) * easeInOutCubic(transitionProgress);

  const trackX = 16;
  const trackY = footerY + 10;
  const trackW = logicalW - 32;
  const trackH = 5;

  drawRoundedRectPath(ctx, trackX, trackY, trackW, trackH, 3);
  ctx.fillStyle = palette.borderStrong;
  ctx.fill();

  const fillW = Math.max(trackH, Math.round(trackW * progressRatio));
  drawRoundedRectPath(ctx, trackX, trackY, Math.min(trackW, fillW), trackH, 3);
  ctx.fillStyle = keyframe.milestone ? palette.success : palette.accent;
  ctx.fill();

  // Caption row beneath progress bar
  const captionCenterY = footerY + 38;
  let captionStartX = 16;

  // Speed tag on far right
  const speedText = `${plan.speed}×`;
  ctx.font = `600 10.5px ${palette.fontMono}`;
  const speedW = Math.ceil(ctx.measureText(speedText).width + 14);
  const speedX = logicalW - 16 - speedW;
  drawRoundedRectPath(ctx, speedX, captionCenterY - 10, speedW, 20, 10);
  ctx.fillStyle = palette.surface;
  ctx.fill();
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = palette.textMuted;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(speedText, speedX + speedW / 2, captionCenterY + 0.5);

  // Milestone or Step badge on left
  if (keyframe.milestone) {
    const msBadge = `★ ${dict.milestoneBadge}`;
    ctx.font = `700 11px ${palette.fontSans}`;
    const badgeW = Math.ceil(ctx.measureText(msBadge).width + 16);
    const badgeSlide = (1 - eased) * -8;
    ctx.save();
    ctx.translate(badgeSlide, 0);
    ctx.globalAlpha = 0.25 + 0.75 * eased;
    drawRoundedRectPath(ctx, captionStartX, captionCenterY - 11, badgeW, 22, 11);
    ctx.fillStyle = palette.success;
    ctx.globalAlpha = (0.25 + 0.75 * eased) * 0.18;
    ctx.fill();
    ctx.globalAlpha = (0.25 + 0.75 * eased) * 0.75;
    ctx.strokeStyle = palette.success;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.translate(badgeSlide, 0);
    ctx.fillStyle = palette.success;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(msBadge, captionStartX + badgeW / 2, captionCenterY + 0.5);
    ctx.restore();
    captionStartX += badgeW + 10;
  } else {
    const stepBadge = dict.stepPrefix(keyframe.stepSeq);
    ctx.font = `600 10.5px ${palette.fontMono}`;
    const badgeW = Math.ceil(ctx.measureText(stepBadge).width + 14);
    drawRoundedRectPath(ctx, captionStartX, captionCenterY - 10, badgeW, 20, 10);
    ctx.fillStyle = palette.surface;
    ctx.fill();
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = palette.textSecondary;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(stepBadge, captionStartX + badgeW / 2, captionCenterY + 0.5);
    captionStartX += badgeW + 10;
  }

  // Subtitle text
  const maxCaptionW = Math.max(80, speedX - captionStartX - 12);
  ctx.font = `${keyframe.milestone ? '600' : '500'} 12.5px ${palette.fontSans}`;
  ctx.fillStyle = keyframe.milestone ? palette.textPrimary : palette.textSecondary;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(
    truncateTextToWidth(ctx, keyframe.caption, maxCaptionW),
    captionStartX,
    captionCenterY + 0.5,
  );

  ctx.restore();
}
