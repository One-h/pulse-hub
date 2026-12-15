import type {
  RichBarChartBlock,
  RichFlowBlock,
  RichKpiItem,
  RichSketchBlock,
  RichSketchStyle,
  RichTableColumn,
  RichTone,
} from '@contracts';
import { widgetSchemaHelpers } from '@features/widgets';
import { getCurrentLocale, getDictionary } from '@shared/i18n';
import { clamp01, easeInOutCubic, easeOutCubic, lerp } from '../graphVideo/motion';
import {
  DEFAULT_VIDEO_FOOTER_HEIGHT,
  DEFAULT_VIDEO_HEADER_HEIGHT,
  DEFAULT_VIDEO_LOGICAL_HEIGHT,
  DEFAULT_VIDEO_LOGICAL_WIDTH,
  DEFAULT_VIDEO_PIXEL_RATIO,
  type GraphVideoThemePalette,
} from '../graphVideo/types';
import { computeRichCameraTarget, interpolateRichCamera } from './planner';
import { drawFlowBlockForVideo } from './flowRenderer';
import { drawSketchBlockForVideo } from './sketchRenderer';
import type {
  RenderRichVideoFrameOptions,
  RichLayoutBlockBox,
  RichVideoKeyframe,
  RichVideoPlan,
} from './types';

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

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

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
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

function toneColor(tone: RichTone, palette: GraphVideoThemePalette): string {
  switch (tone) {
    case 'success':
      return palette.success;
    case 'warning':
      return palette.warning;
    case 'danger':
      return palette.danger;
    case 'muted':
      return palette.textMuted;
    case 'accent':
    default:
      return palette.accent;
  }
}

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const clean = text.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean || maxWidth <= 0 || maxLines <= 0) return [];
  const lines: string[] = [];
  let current = '';

  for (const ch of clean) {
    const candidate = current + ch;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (lines.length + 1 >= maxLines) {
        lines.push(truncateText(ctx, `${current}${ch}`, maxWidth));
        return lines;
      }
      if (current.trim()) lines.push(current.trimEnd());
      current = ch === ' ' ? '' : ch;
    }
  }
  if (current.trim()) {
    lines.push(current.trimEnd());
  }
  return lines.slice(0, maxLines);
}

function renderBlockBox(
  ctx: CanvasRenderingContext2D,
  box: RichLayoutBlockBox,
  palette: GraphVideoThemePalette,
  addedBlockIds: ReadonlySet<string>,
  addedShapeIds: ReadonlySet<string>,
  transitionProgress: number,
  sketchStyleOverride?: RichSketchStyle,
): void {
  const { x, y, w, h, block, id } = box;
  const isAddedBlock = Boolean(id && addedBlockIds.has(id));
  const isVectorBoard = box.type === 'sketch' || box.type === 'flow' || box.type === 'diagram';
  const revealT = isAddedBlock && !isVectorBoard ? easeOutCubic(transitionProgress) : 1;

  if (revealT <= 0.01) return;

  ctx.save();
  if (isAddedBlock && !isVectorBoard && revealT < 0.999) {
    ctx.globalAlpha = revealT;
    ctx.translate(0, lerp(10, 0, revealT));
  }

  switch (box.type) {
    case 'flow':
    case 'diagram': {
      drawFlowBlockForVideo(ctx, block as RichFlowBlock, {
        x,
        y,
        w,
        h,
        palette,
        addedShapeIds,
        transitionProgress,
        styleOverride: sketchStyleOverride,
      });
      break;
    }
    case 'sketch': {
      drawSketchBlockForVideo(ctx, block as RichSketchBlock, {
        x,
        y,
        w,
        h,
        palette,
        addedShapeIds,
        transitionProgress,
        styleOverride: sketchStyleOverride,
      });
      break;
    }

    case 'row':
    case 'grid': {
      if (box.children) {
        for (const child of box.children) {
          renderBlockBox(
            ctx,
            child,
            palette,
            addedBlockIds,
            addedShapeIds,
            transitionProgress,
            sketchStyleOverride,
          );
        }
      }
      break;
    }

    case 'tabs': {
      const rec = block as unknown as Record<string, unknown>;
      const tabs = Array.isArray(rec.tabs)
        ? rec.tabs.filter((t): t is Record<string, unknown> => isRecord(t) && typeof t.label === 'string')
        : [];
      const defaultTabId = typeof rec.defaultTab === 'string' ? rec.defaultTab : null;
      let tx = x;
      ctx.font = `600 10.5px ${palette.fontSans}`;
      tabs.slice(0, 6).forEach((tab, idx) => {
        const isActive = defaultTabId ? tab.id === defaultTabId : idx === 0;
        const lbl = truncateText(ctx, String(tab.label), 120);
        const pillW = Math.ceil(ctx.measureText(lbl).width + 18);
        if (tx + pillW > x + w) return;
        drawRoundedRectPath(ctx, tx, y, pillW, 22, 6);
        ctx.fillStyle = isActive ? palette.accentSoft : palette.surfaceElevated;
        ctx.fill();
        ctx.strokeStyle = isActive ? palette.accent : palette.border;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = isActive ? palette.accent : palette.textSecondary;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(lbl, tx + pillW / 2, y + 11.5);
        tx += pillW + 6;
      });
      if (box.children) {
        for (const child of box.children) {
          renderBlockBox(
            ctx,
            child,
            palette,
            addedBlockIds,
            addedShapeIds,
            transitionProgress,
            sketchStyleOverride,
          );
        }
      }
      break;
    }

    case 'kpi': {
      const rec = block as unknown as Record<string, unknown>;
      const kpiItems = Array.isArray(rec.items)
        ? (rec.items.filter(isRecord) as unknown as RichKpiItem[])
        : [];
      const primaryItem = kpiItems[0] ?? null;
      drawRoundedRectPath(ctx, x, y, w, h, 8);
      ctx.fillStyle = palette.surfaceElevated;
      ctx.fill();
      ctx.strokeStyle = isAddedBlock ? palette.accent : palette.border;
      ctx.lineWidth = isAddedBlock ? 1.2 : 0.9;
      ctx.stroke();

      const label = primaryItem?.label ?? (typeof rec.label === 'string' ? rec.label : '');
      const value = primaryItem
        ? `${String(primaryItem.value ?? '')}${primaryItem.unit ?? ''}`
        : `${String(rec.value ?? '')}${typeof rec.unit === 'string' ? rec.unit : ''}`;
      const delta = primaryItem?.delta ?? (typeof rec.delta === 'string' ? rec.delta : '');
      const rawTone = primaryItem?.tone ?? rec.tone;
      const t = rawTone ? widgetSchemaHelpers.resolveSemanticTone(rawTone, 'accent') : null;

      ctx.font = `600 10.5px ${palette.fontSans}`;
      ctx.fillStyle = palette.textMuted;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(truncateText(ctx, label, w - (delta ? 70 : 20)), x + 10, y + 8);

      if (delta) {
        const rawDeltaTone = primaryItem?.deltaTone ?? rec.deltaTone;
        const dTone = rawDeltaTone
          ? widgetSchemaHelpers.resolveSemanticTone(rawDeltaTone, 'accent')
          : delta.startsWith('-')
            ? 'danger'
            : delta.startsWith('+')
              ? 'success'
              : 'accent';
        ctx.font = `700 10.5px ${palette.fontMono}`;
        ctx.fillStyle = toneColor(dTone, palette);
        ctx.textAlign = 'right';
        ctx.fillText(truncateText(ctx, delta, 64), x + w - 10, y + 8);
      }

      ctx.font = `700 18px ${palette.fontSans}`;
      ctx.fillStyle = t ? toneColor(t, palette) : palette.textPrimary;
      ctx.textAlign = 'left';
      ctx.fillText(truncateText(ctx, value, w - 20), x + 10, y + 26);

      const hint = primaryItem?.hint ?? (typeof rec.hint === 'string' ? rec.hint.trim() : '');
      if (hint) {
        ctx.font = `400 10px ${palette.fontSans}`;
        ctx.fillStyle = palette.textMuted;
        ctx.fillText(truncateText(ctx, hint, w - 20), x + 10, y + 48);
      }
      break;
    }

    case 'progress': {
      const rec = block as unknown as Record<string, unknown>;
      drawRoundedRectPath(ctx, x, y, w, h, 8);
      ctx.fillStyle = palette.surfaceElevated;
      ctx.fill();
      ctx.strokeStyle = palette.border;
      ctx.lineWidth = 0.9;
      ctx.stroke();

      const maxVal =
        typeof rec.max === 'number' && Number.isFinite(rec.max) && rec.max > 0 ? rec.max : 100;
      const val = typeof rec.value === 'number' && Number.isFinite(rec.value) ? rec.value : 0;
      const pct = Math.max(0, Math.min(1, val / maxVal));
      const t = rec.tone
        ? widgetSchemaHelpers.resolveSemanticTone(rec.tone, 'accent')
        : pct >= 0.9
          ? 'danger'
          : pct >= 0.75
            ? 'warning'
            : 'accent';

      ctx.font = `600 11px ${palette.fontSans}`;
      ctx.fillStyle = palette.textSecondary;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(truncateText(ctx, String(rec.label ?? ''), w - 60), x + 10, y + 7);

      ctx.font = `700 11px ${palette.fontMono}`;
      ctx.fillStyle = toneColor(t, palette);
      ctx.textAlign = 'right';
      ctx.fillText(`${Math.round(pct * 100)}%`, x + w - 10, y + 7);

      drawRoundedRectPath(ctx, x + 10, y + 25, w - 20, 7, 3.5);
      ctx.fillStyle = palette.border;
      ctx.fill();
      if (pct > 0) {
        drawRoundedRectPath(ctx, x + 10, y + 25, Math.max(6, (w - 20) * pct), 7, 3.5);
        ctx.fillStyle = toneColor(t, palette);
        ctx.fill();
      }
      break;
    }

    case 'sparkline': {
      const rec = block as unknown as Record<string, unknown>;
      const values = Array.isArray(rec.values)
        ? rec.values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
        : [];
      drawRoundedRectPath(ctx, x, y, w, h, 8);
      ctx.fillStyle = palette.surfaceElevated;
      ctx.fill();
      ctx.strokeStyle = palette.border;
      ctx.lineWidth = 0.9;
      ctx.stroke();

      const t = widgetSchemaHelpers.resolveSemanticTone(rec.tone ?? 'accent', 'accent');
      const color = toneColor(t, palette);
      ctx.font = `600 11px ${palette.fontSans}`;
      ctx.fillStyle = palette.textSecondary;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(truncateText(ctx, String(rec.label ?? 'Trend'), w - 70), x + 10, y + 8);

      if (values.length > 0) {
        const valLabel =
          typeof rec.valueLabel === 'string' ? rec.valueLabel : String(values[values.length - 1]);
        ctx.font = `700 11px ${palette.fontMono}`;
        ctx.fillStyle = color;
        ctx.textAlign = 'right';
        ctx.fillText(truncateText(ctx, valLabel, 64), x + w - 10, y + 8);

        const plotX = x + 10;
        const plotY = y + 26;
        const plotW = Math.max(24, w - 20);
        const plotH = Math.max(16, h - 36);
        const minV = Math.min(...values);
        const maxV = Math.max(...values);
        const span = maxV - minV || 1;
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        values.forEach((v, idx) => {
          const px =
            values.length === 1 ? plotX + plotW / 2 : plotX + (idx / (values.length - 1)) * plotW;
          const py = plotY + plotH - ((v - minV) / span) * plotH;
          if (idx === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.stroke();
      }
      break;
    }

    case 'bar_chart': {
      const normalized = widgetSchemaHelpers.computeBarChartMetrics(
        block as RichBarChartBlock,
      );
      drawRoundedRectPath(ctx, x, y, w, h, 8);
      ctx.fillStyle = palette.surfaceElevated;
      ctx.fill();
      ctx.strokeStyle = palette.border;
      ctx.lineWidth = 0.9;
      ctx.stroke();

      let curY = y + 8;
      if (normalized.label) {
        ctx.font = `600 11px ${palette.fontSans}`;
        ctx.fillStyle = palette.textSecondary;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(truncateText(ctx, normalized.label, w - 20), x + 10, curY);
        curY += 16;
      }

      for (const item of normalized.items.slice(0, 8)) {
        if (curY + 18 > y + h) break;
        const color = toneColor(item.tone, palette);
        ctx.font = `500 10.5px ${palette.fontSans}`;
        ctx.fillStyle = palette.textPrimary;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(truncateText(ctx, item.label, w - 70), x + 10, curY);

        const valStr = item.valueLabel ?? `${item.value}${normalized.unit ?? ''}`;
        ctx.font = `600 10.5px ${palette.fontMono}`;
        ctx.fillStyle = color;
        ctx.textAlign = 'right';
        ctx.fillText(truncateText(ctx, valStr, 60), x + w - 10, curY);

        const barY = curY + 13;
        const barW = Math.max(16, w - 20);
        drawRoundedRectPath(ctx, x + 10, barY, barW, 5, 2.5);
        ctx.fillStyle = palette.border;
        ctx.fill();

        const ratio = Math.max(0, Math.min(1, item.value / normalized.max));
        if (ratio > 0) {
          drawRoundedRectPath(ctx, x + 10, barY, Math.max(4, barW * ratio), 5, 2.5);
          ctx.fillStyle = color;
          ctx.fill();
        }
        curY += 22;
      }
      break;
    }

    case 'table': {
      const rec = block as unknown as Record<string, unknown>;
      const cols = Array.isArray(rec.columns) ? (rec.columns as RichTableColumn[]) : [];
      const rows = Array.isArray(rec.rows) ? rec.rows : [];
      if (cols.length === 0) break;

      let curY = y;
      if (typeof rec.label === 'string' && rec.label.trim()) {
        ctx.font = `600 11px ${palette.fontSans}`;
        ctx.fillStyle = palette.textSecondary;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(truncateText(ctx, rec.label, w), x, curY);
        curY += 18;
      }

      const boxH = Math.max(30, y + h - curY);
      drawRoundedRectPath(ctx, x, curY, w, boxH, 8);
      ctx.fillStyle = palette.surfaceElevated;
      ctx.fill();
      ctx.strokeStyle = palette.border;
      ctx.lineWidth = 0.9;
      ctx.stroke();

      const headH = 22;
      ctx.save();
      drawRoundedRectPath(ctx, x, curY, w, headH, 6);
      ctx.fillStyle = palette.border;
      ctx.globalAlpha = palette.mode === 'light' ? 0.42 : 0.32;
      ctx.fill();
      ctx.restore();

      const colW = (w - 16) / cols.length;
      ctx.font = `700 10.5px ${palette.fontSans}`;
      ctx.fillStyle = palette.textSecondary;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      cols.forEach((col, ci) => {
        ctx.fillText(truncateText(ctx, col.label, colW - 8), x + 8 + ci * colW, curY + headH / 2);
      });

      let ry = curY + headH;
      const rowH = 22;
      for (const row of rows.slice(0, 10)) {
        if (ry + rowH > y + h) break;
        ctx.fillStyle = palette.border;
        ctx.fillRect(x + 4, ry, w - 8, 0.7);
        ctx.font = `500 10.5px ${palette.fontSans}`;
        cols.forEach((col, ci) => {
          const rawCell = widgetSchemaHelpers.resolveTableCellValue(row, col, ci);
          const cellText = widgetSchemaHelpers.unescapeDoubleEscapedNewlines(
            isRecord(rawCell) && 'text' in rawCell
              ? String(rawCell.text ?? '—')
              : rawCell == null
                ? '—'
                : String(rawCell),
          );
          ctx.fillStyle = palette.textPrimary;
          ctx.fillText(truncateText(ctx, cellText, colW - 8), x + 8 + ci * colW, ry + rowH / 2);
        });
        ry += rowH;
      }
      break;
    }

    case 'callout': {
      const rec = block as unknown as Record<string, unknown>;
      const t = widgetSchemaHelpers.resolveSemanticTone(rec.tone ?? 'accent', 'accent');
      const color = toneColor(t, palette);
      drawRoundedRectPath(ctx, x, y, w, h, 8);
      ctx.save();
      ctx.fillStyle = color;
      ctx.globalAlpha = palette.mode === 'light' ? 0.1 : 0.14;
      ctx.fill();
      ctx.restore();
      ctx.fillStyle = color;
      ctx.fillRect(x, y + 3, 3.5, h - 6);

      const title = typeof rec.title === 'string' ? rec.title.trim() : '';
      const detail = typeof rec.detail === 'string' ? rec.detail.trim() : '';
      ctx.font = `700 11.5px ${palette.fontSans}`;
      ctx.fillStyle = palette.textPrimary;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(truncateText(ctx, title, w - 22), x + 12, y + 7);

      if (detail) {
        ctx.font = `400 11px ${palette.fontSans}`;
        ctx.fillStyle = palette.textSecondary;
        const lines = wrapCanvasText(ctx, detail, w - 24, 4);
        lines.forEach((line, idx) => {
          ctx.fillText(line, x + 12, y + 25 + idx * 15);
        });
      }
      break;
    }

    case 'checklist': {
      const rec = block as unknown as Record<string, unknown>;
      const items = Array.isArray(rec.items)
        ? rec.items.filter((i): i is Record<string, unknown> => isRecord(i) && typeof i.label === 'string')
        : [];
      drawRoundedRectPath(ctx, x, y, w, h, 8);
      ctx.fillStyle = palette.surfaceElevated;
      ctx.fill();
      ctx.strokeStyle = palette.border;
      ctx.lineWidth = 0.9;
      ctx.stroke();

      const doneCount = items.filter((i) => Boolean(i.checked)).length;
      ctx.font = `600 11px ${palette.fontSans}`;
      ctx.fillStyle = palette.textSecondary;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(truncateText(ctx, String(rec.label ?? 'Checklist'), w - 56), x + 10, y + 7);
      ctx.font = `600 10.5px ${palette.fontMono}`;
      ctx.fillStyle = palette.textMuted;
      ctx.textAlign = 'right';
      ctx.fillText(`${doneCount}/${items.length}`, x + w - 10, y + 7);

      let cy = y + 26;
      for (const item of items.slice(0, 10)) {
        if (cy + 16 > y + h) break;
        const checked = Boolean(item.checked);
        ctx.font = `600 11px ${palette.fontSans}`;
        ctx.fillStyle = checked ? palette.success : palette.textMuted;
        ctx.textAlign = 'left';
        ctx.fillText(checked ? '☑' : '☐', x + 10, cy);
        ctx.font = `500 11px ${palette.fontSans}`;
        ctx.fillStyle = checked ? palette.textMuted : palette.textPrimary;
        ctx.fillText(truncateText(ctx, String(item.label), w - 36), x + 26, cy);
        cy += 20;
      }
      break;
    }

    case 'timeline': {
      const rec = block as unknown as Record<string, unknown>;
      const items = Array.isArray(rec.items)
        ? rec.items.filter((i): i is Record<string, unknown> => isRecord(i) && typeof i.title === 'string')
        : [];
      drawRoundedRectPath(ctx, x, y, w, h, 8);
      ctx.fillStyle = palette.surfaceElevated;
      ctx.fill();
      ctx.strokeStyle = palette.border;
      ctx.lineWidth = 0.9;
      ctx.stroke();

      let cy = y + 10;
      items.slice(0, 10).forEach((item, idx) => {
        if (cy + 16 > y + h) return;
        const t = widgetSchemaHelpers.resolveSemanticTone(item.tone ?? item.status ?? 'accent', 'accent');
        ctx.fillStyle = toneColor(t, palette);
        ctx.beginPath();
        ctx.arc(x + 14, cy + 6, 3.5, 0, Math.PI * 2);
        ctx.fill();
        if (idx < Math.min(items.length, 10) - 1) {
          ctx.fillStyle = palette.border;
          ctx.fillRect(x + 13.5, cy + 10, 1, 14);
        }
        ctx.font = `500 11px ${palette.fontSans}`;
        ctx.fillStyle = palette.textPrimary;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(truncateText(ctx, String(item.title), w - 90), x + 24, cy);
        if (typeof item.time === 'string' && item.time.trim()) {
          ctx.font = `500 10px ${palette.fontMono}`;
          ctx.fillStyle = palette.textMuted;
          ctx.textAlign = 'right';
          ctx.fillText(truncateText(ctx, item.time, 64), x + w - 10, cy + 1);
        }
        cy += 26;
      });
      break;
    }

    case 'status_grid': {
      const rec = block as unknown as Record<string, unknown>;
      const items = Array.isArray(rec.items)
        ? rec.items.filter((i): i is Record<string, unknown> => isRecord(i) && typeof i.label === 'string')
        : [];
      const cols = Math.max(1, Math.min(4, Math.round(typeof rec.columns === 'number' ? rec.columns : 2)));
      const gap = 6;
      const cellW = (w - (cols - 1) * gap) / cols;
      items.forEach((item, idx) => {
        const r = Math.floor(idx / cols);
        const c = idx % cols;
        const cx = x + c * (cellW + gap);
        const cy = y + r * (28 + gap);
        if (cy + 28 > y + h + 2) return;
        drawRoundedRectPath(ctx, cx, cy, cellW, 28, 6);
        ctx.fillStyle = palette.surfaceElevated;
        ctx.fill();
        ctx.strokeStyle = palette.border;
        ctx.lineWidth = 0.8;
        ctx.stroke();

        const t = widgetSchemaHelpers.resolveSemanticTone(item.status ?? 'muted', 'muted');
        ctx.fillStyle = toneColor(t, palette);
        ctx.beginPath();
        ctx.arc(cx + 10, cy + 14, 3.5, 0, Math.PI * 2);
        ctx.fill();

        ctx.font = `500 11px ${palette.fontSans}`;
        ctx.fillStyle = palette.textPrimary;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(truncateText(ctx, String(item.label), cellW - 24), cx + 18, cy + 14.5);
      });
      break;
    }

    case 'log': {
      const rec = block as unknown as Record<string, unknown>;
      const entries = Array.isArray(rec.entries) ? rec.entries.slice(-10) : [];
      drawRoundedRectPath(ctx, x, y, w, h, 8);
      ctx.fillStyle = palette.canvasBg;
      ctx.fill();
      ctx.strokeStyle = palette.border;
      ctx.lineWidth = 0.9;
      ctx.stroke();

      let cy = y + 8;
      ctx.font = `500 10.5px ${palette.fontMono}`;
      ctx.fillStyle = palette.textSecondary;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      for (const entry of entries) {
        if (cy + 14 > y + h) break;
        const msg =
          typeof entry === 'string' ? entry : isRecord(entry) ? String(entry.message ?? '') : '';
        ctx.fillText(truncateText(ctx, msg, w - 16), x + 8, cy);
        cy += 16;
      }
      break;
    }

    case 'markdown': {
      const rec = block as unknown as Record<string, unknown>;
      const content = typeof rec.content === 'string' ? rec.content : '';
      const plain = content.replace(/[#*_`>[\]()]/g, ' ').replace(/\s+/g, ' ').trim();
      ctx.font = `400 12px ${palette.fontSans}`;
      ctx.fillStyle = palette.textSecondary;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      const lines = wrapCanvasText(ctx, plain, w - 8, 16);
      lines.forEach((line, idx) => {
        ctx.fillText(line, x + 4, y + 4 + idx * 17);
      });
      break;
    }

    default: {
      drawRoundedRectPath(ctx, x, y, w, h, 8);
      ctx.fillStyle = palette.surfaceElevated;
      ctx.fill();
      ctx.strokeStyle = palette.border;
      ctx.lineWidth = 0.9;
      ctx.stroke();
      const rec = block as unknown as Record<string, unknown>;
      const summary =
        typeof rec.label === 'string'
          ? rec.label
          : typeof rec.caption === 'string'
            ? rec.caption
            : box.type;
      ctx.font = `500 11px ${palette.fontSans}`;
      ctx.fillStyle = palette.textSecondary;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(truncateText(ctx, summary, w - 20), x + 10, y + h / 2);
      break;
    }
  }

  ctx.restore();
}

/**
 * Render one deterministic 16:9 HD frame for a `RichVideoPlan` keyframe with:
 * - Smooth vertical auto-camera pan centering newly added `sketch` shapes or blocks
 * - Progressive `clean` / `hand` stroke draw-in for newly added `sketch` shapes
 * - Header (`title`, `Step k / N`) + Footer progress track + step `note` caption
 */
export function renderRichVideoFrame(
  ctx: CanvasRenderingContext2D,
  plan: RichVideoPlan,
  keyframe: RichVideoKeyframe,
  palette: GraphVideoThemePalette,
  options: RenderRichVideoFrameOptions = {},
): void {
  const logicalW = options.logicalWidth ?? DEFAULT_VIDEO_LOGICAL_WIDTH;
  const logicalH = options.logicalHeight ?? DEFAULT_VIDEO_LOGICAL_HEIGHT;
  const pixelRatio = options.pixelRatio ?? DEFAULT_VIDEO_PIXEL_RATIO;
  const locale = options.locale ?? getCurrentLocale();
  const dict = getDictionary(locale).richReplay;
  const transitionProgress = clamp01(options.transitionProgress ?? 1);

  const headerH = DEFAULT_VIDEO_HEADER_HEIGHT;
  const footerH = DEFAULT_VIDEO_FOOTER_HEIGHT;
  const stageY = headerH;
  const stageH = Math.max(120, logicalH - headerH - footerH);

  ctx.save();
  ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);

  // 1. Canvas background
  ctx.fillStyle = palette.canvasBg;
  ctx.fillRect(0, 0, logicalW, logicalH);

  // 2. Smooth vertical auto-camera pan
  const targetCam =
    options.targetCamera ??
    computeRichCameraTarget(keyframe.layout, keyframe.focusBounds, logicalW, stageH);
  const prevKf = keyframe.index > 0 ? plan.keyframes[keyframe.index - 1] ?? null : null;
  const prevCam =
    options.prevCamera ??
    (prevKf
      ? computeRichCameraTarget(prevKf.layout, prevKf.focusBounds, logicalW, stageH)
      : targetCam);
  const activeCamera =
    options.cameraOverride ??
    interpolateRichCamera(prevCam, targetCam, Math.min(1, transitionProgress * 1.15));

  // 3. Stage clipping & Document card world rendering
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, stageY, logicalW, stageH);
  ctx.clip();

  const docW = keyframe.layout.docWidth;
  const docX = (logicalW - docW * activeCamera.scale) / 2;
  const docY = stageY - activeCamera.scrollY * activeCamera.scale;

  ctx.translate(docX, docY);
  ctx.scale(activeCamera.scale, activeCamera.scale);

  // Card surface container
  drawRoundedRectPath(ctx, 0, 0, docW, keyframe.layout.totalHeight, 12);
  ctx.fillStyle = palette.surface;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = palette.borderStrong;
  ctx.stroke();

  // Document internal header (title, subtitle, badge)
  const docTitle =
    typeof keyframe.state.title === 'string' && keyframe.state.title.trim()
      ? keyframe.state.title.trim()
      : plan.title;
  const docSubtitle =
    typeof keyframe.state.subtitle === 'string' && keyframe.state.subtitle.trim()
      ? keyframe.state.subtitle.trim()
      : null;
  const docBadge =
    typeof keyframe.state.badge === 'string' && keyframe.state.badge.trim()
      ? keyframe.state.badge.trim()
      : null;

  ctx.font = `700 15px ${palette.fontSans}`;
  ctx.fillStyle = palette.textPrimary;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(truncateText(ctx, docTitle, docW - (docBadge ? 120 : 32)), 16, 14);

  if (docBadge) {
    const bTone = widgetSchemaHelpers.resolveSemanticTone(keyframe.state.badgeTone ?? 'accent', 'accent');
    const bColor = toneColor(bTone, palette);
    ctx.font = `600 10.5px ${palette.fontMono}`;
    const bw = Math.min(100, Math.ceil(ctx.measureText(docBadge).width + 16));
    drawRoundedRectPath(ctx, docW - 16 - bw, 13, bw, 20, 10);
    ctx.fillStyle = palette.surfaceElevated;
    ctx.fill();
    ctx.strokeStyle = bColor;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = bColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(truncateText(ctx, docBadge, bw - 10), docW - 16 - bw / 2, 23.5);
  }

  if (docSubtitle) {
    ctx.font = `400 11.5px ${palette.fontSans}`;
    ctx.fillStyle = palette.textSecondary;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(truncateText(ctx, docSubtitle, docW - 32), 16, 34);
  }

  // Render document blocks
  const addedBlockSet = new Set(keyframe.addedBlockIds);
  const addedShapeSet = new Set(keyframe.addedShapeIds);
  for (const box of keyframe.layout.blocks) {
    renderBlockBox(
      ctx,
      box,
      palette,
      addedBlockSet,
      addedShapeSet,
      transitionProgress,
      options.sketchStyleOverride,
    );
  }

  if (typeof keyframe.state.footer === 'string' && keyframe.state.footer.trim()) {
    ctx.font = `500 10px ${palette.fontMono}`;
    ctx.fillStyle = palette.textMuted;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(
      truncateText(ctx, keyframe.state.footer.trim(), docW - 32),
      16,
      keyframe.layout.totalHeight - 8,
    );
  }

  ctx.restore();

  // 4. Top Header Bar
  ctx.fillStyle = palette.surfaceElevated;
  ctx.fillRect(0, 0, logicalW, headerH);
  ctx.fillStyle = palette.border;
  ctx.fillRect(0, headerH - 1, logicalW, 1);

  ctx.fillStyle = palette.accent;
  ctx.beginPath();
  ctx.arc(20, headerH / 2, 4.5, 0, Math.PI * 2);
  ctx.fill();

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

  const maxTitleW = Math.max(120, stepPillX - 48);
  ctx.font = `700 14.5px ${palette.fontSans}`;
  ctx.fillStyle = palette.textPrimary;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(truncateText(ctx, plan.title, maxTitleW), 33, headerH / 2 + 0.5);

  // 5. Bottom Footer Bar (Progress Track + Step Note)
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
  ctx.fillStyle = palette.accent;
  ctx.fill();

  const captionCenterY = footerY + 38;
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

  const stepBadge = dict.stepPrefix(keyframe.stepSeq);
  ctx.font = `600 10.5px ${palette.fontMono}`;
  const badgeW = Math.ceil(ctx.measureText(stepBadge).width + 14);
  drawRoundedRectPath(ctx, 16, captionCenterY - 10, badgeW, 20, 10);
  ctx.fillStyle = palette.surface;
  ctx.fill();
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = palette.textSecondary;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(stepBadge, 16 + badgeW / 2, captionCenterY + 0.5);

  const captionStartX = 16 + badgeW + 10;
  const maxCaptionW = Math.max(80, speedX - captionStartX - 12);
  ctx.font = `500 12.5px ${palette.fontSans}`;
  ctx.fillStyle = palette.textSecondary;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(
    truncateText(ctx, keyframe.caption, maxCaptionW),
    captionStartX,
    captionCenterY + 0.5,
  );

  ctx.restore();
}
