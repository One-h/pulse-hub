import type {
  RichBarChartBlock,
  RichBlock,
  RichKpiItem,
  RichSketchBlock,
  RichSketchColor,
  RichTableColumn,
  RichTone,
} from '@contracts';
import { widgetSchemaHelpers, type ShapeBox } from '@features/widgets';
import type { GraphVideoThemePalette } from './types';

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

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (!text || maxW <= 0) return '';
  if (ctx.measureText(text).width <= maxW) return text;
  const ellipsis = '…';
  const ellipsisW = ctx.measureText(ellipsis).width;
  if (ellipsisW >= maxW) return ellipsis;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(text.slice(0, mid)).width + ellipsisW <= maxW) {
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

function readTableCellText(cell: unknown): { text: string; tone: RichTone | null } {
  if (isRecord(cell) && 'text' in cell) {
    const tone =
      typeof cell.tone === 'string'
        ? widgetSchemaHelpers.resolveSemanticTone(cell.tone, 'accent')
        : null;
    return { text: String(cell.text ?? '—'), tone };
  }
  if (cell === null || cell === undefined) return { text: '—', tone: null };
  return { text: String(cell), tone: null };
}

function sketchColorPair(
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
        ? { ink: '#1f2937', fill: 'rgba(31, 41, 55, 0.06)' }
        : { ink: '#e5e7eb', fill: 'rgba(229, 231, 235, 0.08)' };
  }
}

function drawSingleBlockPreview(
  ctx: CanvasRenderingContext2D,
  rawBlock: RichBlock | unknown,
  x: number,
  y: number,
  w: number,
  availH: number,
  palette: GraphVideoThemePalette,
  depth: number,
): number {
  if (!isRecord(rawBlock) || typeof rawBlock.type !== 'string' || availH < 18 || w < 44 || depth > 3) {
    return 0;
  }

  const surfaceFill = palette.surface;
  const borderColor = palette.border;

  switch (rawBlock.type) {
    case 'kpi': {
      const kpiItems = Array.isArray(rawBlock.items)
        ? (rawBlock.items.filter(isRecord) as unknown as RichKpiItem[])
        : [];
      const primaryItem = kpiItems[0] ?? null;
      const boxH = Math.min(availH, 42);
      drawRoundedRectPath(ctx, x, y, w, boxH, 6);
      ctx.fillStyle = surfaceFill;
      ctx.fill();
      ctx.lineWidth = 0.8;
      ctx.strokeStyle = borderColor;
      ctx.stroke();

      const label = primaryItem?.label ?? (typeof rawBlock.label === 'string' ? rawBlock.label : '');
      const value = primaryItem
        ? `${String(primaryItem.value ?? '')}${primaryItem.unit ?? ''}`
        : `${String(rawBlock.value ?? '')}${typeof rawBlock.unit === 'string' ? rawBlock.unit : ''}`;
      const delta = primaryItem?.delta ?? (typeof rawBlock.delta === 'string' ? rawBlock.delta : '');
      const rawTone = primaryItem?.tone ?? rawBlock.tone;
      const t = rawTone ? widgetSchemaHelpers.resolveSemanticTone(rawTone, 'accent') : null;

      ctx.font = `600 8.5px ${palette.fontSans}`;
      ctx.fillStyle = palette.textMuted;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(truncateText(ctx, label, w - (delta ? 44 : 14)), x + 7, y + 5);

      if (delta) {
        const rawDeltaTone = primaryItem?.deltaTone ?? rawBlock.deltaTone;
        const dTone = rawDeltaTone
          ? widgetSchemaHelpers.resolveSemanticTone(rawDeltaTone, 'accent')
          : delta.startsWith('-')
            ? 'danger'
            : delta.startsWith('+')
              ? 'success'
              : 'accent';
        ctx.font = `700 8.5px ${palette.fontMono}`;
        ctx.fillStyle = toneColor(dTone, palette);
        ctx.textAlign = 'right';
        ctx.fillText(truncateText(ctx, delta, 44), x + w - 7, y + 5);
      }

      ctx.font = `700 13px ${palette.fontSans}`;
      ctx.fillStyle = t ? toneColor(t, palette) : palette.textPrimary;
      ctx.textAlign = 'left';
      ctx.fillText(truncateText(ctx, value, w - 14), x + 7, y + 20);
      return boxH;
    }

    case 'progress': {
      const boxH = Math.min(availH, 28);
      const maxVal =
        typeof rawBlock.max === 'number' && Number.isFinite(rawBlock.max) && rawBlock.max > 0
          ? rawBlock.max
          : 100;
      const val = typeof rawBlock.value === 'number' && Number.isFinite(rawBlock.value) ? rawBlock.value : 0;
      const pct = Math.max(0, Math.min(1, val / maxVal));
      const t = rawBlock.tone
        ? widgetSchemaHelpers.resolveSemanticTone(rawBlock.tone, 'accent')
        : pct >= 0.9
          ? 'danger'
          : pct >= 0.75
            ? 'warning'
            : 'accent';

      ctx.font = `600 9px ${palette.fontSans}`;
      ctx.fillStyle = palette.textSecondary;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(truncateText(ctx, String(rawBlock.label ?? ''), w - 42), x, y + 1);

      ctx.font = `700 9px ${palette.fontMono}`;
      ctx.fillStyle = toneColor(t, palette);
      ctx.textAlign = 'right';
      ctx.fillText(`${Math.round(pct * 100)}%`, x + w, y + 1);

      const trackY = y + 15;
      drawRoundedRectPath(ctx, x, trackY, w, 6, 3);
      ctx.fillStyle = borderColor;
      ctx.fill();
      if (pct > 0) {
        drawRoundedRectPath(ctx, x, trackY, Math.max(4, w * pct), 6, 3);
        ctx.fillStyle = toneColor(t, palette);
        ctx.fill();
      }
      return boxH;
    }

    case 'sparkline': {
      const values = Array.isArray(rawBlock.values)
        ? rawBlock.values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
        : [];
      const boxH = Math.min(availH, 44);
      drawRoundedRectPath(ctx, x, y, w, boxH, 6);
      ctx.fillStyle = surfaceFill;
      ctx.fill();
      ctx.lineWidth = 0.8;
      ctx.strokeStyle = borderColor;
      ctx.stroke();

      const t = widgetSchemaHelpers.resolveSemanticTone(rawBlock.tone ?? 'accent', 'accent');
      const color = toneColor(t, palette);
      ctx.font = `600 8.5px ${palette.fontSans}`;
      ctx.fillStyle = palette.textSecondary;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(truncateText(ctx, String(rawBlock.label ?? 'Trend'), w - 50), x + 7, y + 4);

      if (values.length > 0) {
        const valLabel =
          typeof rawBlock.valueLabel === 'string'
            ? rawBlock.valueLabel
            : String(values[values.length - 1]);
        ctx.font = `700 8.5px ${palette.fontMono}`;
        ctx.fillStyle = color;
        ctx.textAlign = 'right';
        ctx.fillText(truncateText(ctx, valLabel, 48), x + w - 7, y + 4);

        const plotX = x + 7;
        const plotY = y + 18;
        const plotW = Math.max(20, w - 14);
        const plotH = Math.max(10, boxH - 23);
        const minV = Math.min(...values);
        const maxV = Math.max(...values);
        const span = maxV - minV || 1;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        values.forEach((v, idx) => {
          const px = values.length === 1 ? plotX + plotW / 2 : plotX + (idx / (values.length - 1)) * plotW;
          const py = plotY + plotH - ((v - minV) / span) * plotH;
          if (idx === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.stroke();
        ctx.restore();
      }
      return boxH;
    }

    case 'bar_chart': {
      const normalized = widgetSchemaHelpers.computeBarChartMetrics(
        rawBlock as unknown as RichBarChartBlock,
      );
      const visibleItems = normalized.items.slice(0, 4);
      const headerH = normalized.label ? 13 : 0;
      const rowH = 19;
      const boxH = Math.min(availH, headerH + Math.max(1, visibleItems.length) * rowH + 10);
      drawRoundedRectPath(ctx, x, y, w, boxH, 6);
      ctx.fillStyle = surfaceFill;
      ctx.fill();
      ctx.lineWidth = 0.8;
      ctx.strokeStyle = borderColor;
      ctx.stroke();

      let curY = y + 5;
      if (normalized.label) {
        ctx.font = `600 8.5px ${palette.fontSans}`;
        ctx.fillStyle = palette.textSecondary;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(truncateText(ctx, normalized.label, w - 14), x + 7, curY);
        curY += headerH;
      }

      for (const item of visibleItems) {
        if (curY + rowH - 2 > y + boxH) break;
        const color = toneColor(item.tone, palette);
        ctx.font = `500 8.5px ${palette.fontSans}`;
        ctx.fillStyle = palette.textPrimary;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(truncateText(ctx, item.label, w - 52), x + 7, curY);

        const valStr = item.valueLabel ?? `${item.value}${normalized.unit ?? ''}`;
        ctx.font = `600 8.5px ${palette.fontMono}`;
        ctx.fillStyle = color;
        ctx.textAlign = 'right';
        ctx.fillText(truncateText(ctx, valStr, 46), x + w - 7, curY);

        const barY = curY + 11;
        const barW = Math.max(10, w - 14);
        drawRoundedRectPath(ctx, x + 7, barY, barW, 4.5, 2.2);
        ctx.fillStyle = borderColor;
        ctx.fill();

        const ratio = Math.max(0, Math.min(1, item.value / normalized.max));
        if (ratio > 0) {
          drawRoundedRectPath(ctx, x + 7, barY, Math.max(3, barW * ratio), 4.5, 2.2);
          ctx.fillStyle = color;
          ctx.fill();
        }
        curY += rowH;
      }
      return boxH;
    }

    case 'table': {
      const cols = Array.isArray(rawBlock.columns)
        ? (rawBlock.columns as RichTableColumn[])
        : [];
      const rows = Array.isArray(rawBlock.rows) ? rawBlock.rows : [];
      if (cols.length === 0) return 0;

      const labelH = typeof rawBlock.label === 'string' && rawBlock.label.trim() ? 13 : 0;
      const headH = 17;
      const rowH = 16;
      const maxRows = Math.max(1, Math.min(rows.length, Math.floor((availH - labelH - headH - 4) / rowH), 5));
      const tableH = labelH + headH + maxRows * rowH + 2;

      let curY = y;
      if (labelH > 0) {
        ctx.font = `600 8.5px ${palette.fontSans}`;
        ctx.fillStyle = palette.textSecondary;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(truncateText(ctx, String(rawBlock.label), w), x, curY);
        curY += labelH;
      }

      const boxH = headH + maxRows * rowH + 2;
      drawRoundedRectPath(ctx, x, curY, w, boxH, 6);
      ctx.fillStyle = surfaceFill;
      ctx.fill();
      ctx.lineWidth = 0.8;
      ctx.strokeStyle = borderColor;
      ctx.stroke();

      // Header row strip
      ctx.save();
      drawRoundedRectPath(ctx, x, curY, w, headH, 5);
      ctx.fillStyle = palette.border;
      ctx.globalAlpha = palette.mode === 'light' ? 0.45 : 0.35;
      ctx.fill();
      ctx.restore();

      const colW = (w - 8) / cols.length;
      ctx.font = `700 8.5px ${palette.fontSans}`;
      ctx.fillStyle = palette.textSecondary;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      cols.forEach((col, ci) => {
        ctx.fillText(truncateText(ctx, col.label, colW - 6), x + 5 + ci * colW, curY + headH / 2 + 0.5);
      });

      let ry = curY + headH;
      for (let ri = 0; ri < maxRows; ri += 1) {
        const row = rows[ri];
        if (ri > 0) {
          ctx.fillStyle = borderColor;
          ctx.fillRect(x + 2, ry, w - 4, 0.6);
        }
        ctx.font = `500 8.5px ${palette.fontSans}`;
        cols.forEach((col, ci) => {
          const rawCell = widgetSchemaHelpers.resolveTableCellValue(row, col, ci);
          const cell = readTableCellText(rawCell);
          ctx.fillStyle = cell.tone ? toneColor(cell.tone, palette) : palette.textPrimary;
          ctx.fillText(truncateText(ctx, cell.text, colW - 6), x + 5 + ci * colW, ry + rowH / 2 + 0.5);
        });
        ry += rowH;
      }
      return tableH;
    }

    case 'callout': {
      const t = widgetSchemaHelpers.resolveSemanticTone(rawBlock.tone ?? 'accent', 'accent');
      const color = toneColor(t, palette);
      const title = typeof rawBlock.title === 'string' ? rawBlock.title.trim() : '';
      const detail = typeof rawBlock.detail === 'string' ? rawBlock.detail.trim() : '';
      const boxH = Math.min(availH, detail ? 34 : 22);

      drawRoundedRectPath(ctx, x, y, w, boxH, 5);
      ctx.save();
      ctx.fillStyle = color;
      ctx.globalAlpha = palette.mode === 'light' ? 0.1 : 0.14;
      ctx.fill();
      ctx.restore();

      ctx.fillStyle = color;
      ctx.fillRect(x, y + 2, 3, boxH - 4);

      ctx.font = `700 9px ${palette.fontSans}`;
      ctx.fillStyle = palette.textPrimary;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(truncateText(ctx, title, w - 14), x + 8, y + 4);

      if (detail && boxH >= 30) {
        ctx.font = `400 8.5px ${palette.fontSans}`;
        ctx.fillStyle = palette.textSecondary;
        ctx.fillText(truncateText(ctx, detail, w - 14), x + 8, y + 18);
      }
      return boxH;
    }

    case 'checklist': {
      const items = Array.isArray(rawBlock.items)
        ? rawBlock.items.filter((i): i is Record<string, unknown> => isRecord(i) && typeof i.label === 'string')
        : [];
      const visible = items.slice(0, 4);
      const rowH = 15;
      const boxH = Math.min(availH, 16 + Math.max(1, visible.length) * rowH);
      drawRoundedRectPath(ctx, x, y, w, boxH, 6);
      ctx.fillStyle = surfaceFill;
      ctx.fill();
      ctx.lineWidth = 0.8;
      ctx.strokeStyle = borderColor;
      ctx.stroke();

      const doneCount = items.filter((i) => Boolean(i.checked)).length;
      ctx.font = `600 8.5px ${palette.fontSans}`;
      ctx.fillStyle = palette.textSecondary;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(truncateText(ctx, String(rawBlock.label ?? 'Checklist'), w - 38), x + 7, y + 4);
      ctx.font = `600 8.5px ${palette.fontMono}`;
      ctx.fillStyle = palette.textMuted;
      ctx.textAlign = 'right';
      ctx.fillText(`${doneCount}/${items.length}`, x + w - 7, y + 4);

      let cy = y + 17;
      for (const item of visible) {
        if (cy + rowH - 3 > y + boxH) break;
        const checked = Boolean(item.checked);
        ctx.font = `600 9px ${palette.fontSans}`;
        ctx.fillStyle = checked ? palette.success : palette.textMuted;
        ctx.textAlign = 'left';
        ctx.fillText(checked ? '☑' : '☐', x + 7, cy);

        ctx.font = `500 8.5px ${palette.fontSans}`;
        ctx.fillStyle = checked ? palette.textMuted : palette.textPrimary;
        ctx.fillText(truncateText(ctx, String(item.label), w - 26), x + 19, cy + 0.5);
        cy += rowH;
      }
      return boxH;
    }

    case 'status_grid': {
      const items = Array.isArray(rawBlock.items)
        ? rawBlock.items.filter((i): i is Record<string, unknown> => isRecord(i) && typeof i.label === 'string')
        : [];
      const cols = Math.max(1, Math.min(3, Math.round(typeof rawBlock.columns === 'number' ? rawBlock.columns : 2)));
      const visible = items.slice(0, cols * 2);
      const rows = Math.max(1, Math.ceil(visible.length / cols));
      const cellH = 18;
      const gap = 4;
      const boxH = Math.min(availH, rows * cellH + (rows - 1) * gap);
      const cellW = (w - (cols - 1) * gap) / cols;

      visible.forEach((item, idx) => {
        const r = Math.floor(idx / cols);
        const c = idx % cols;
        const cx = x + c * (cellW + gap);
        const cy = y + r * (cellH + gap);
        if (cy + cellH > y + boxH + 1) return;
        drawRoundedRectPath(ctx, cx, cy, cellW, cellH, 4);
        ctx.fillStyle = surfaceFill;
        ctx.fill();
        ctx.lineWidth = 0.7;
        ctx.strokeStyle = borderColor;
        ctx.stroke();

        const t = widgetSchemaHelpers.resolveSemanticTone(item.status ?? 'muted', 'muted');
        ctx.fillStyle = toneColor(t, palette);
        ctx.beginPath();
        ctx.arc(cx + 8, cy + cellH / 2, 2.8, 0, Math.PI * 2);
        ctx.fill();

        ctx.font = `500 8.5px ${palette.fontSans}`;
        ctx.fillStyle = palette.textPrimary;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(truncateText(ctx, String(item.label), cellW - 18), cx + 14, cy + cellH / 2 + 0.5);
      });
      return boxH;
    }

    case 'timeline': {
      const items = Array.isArray(rawBlock.items)
        ? rawBlock.items.filter((i): i is Record<string, unknown> => isRecord(i) && typeof i.title === 'string')
        : [];
      const visible = items.slice(0, 3);
      const rowH = 16;
      const boxH = Math.min(availH, Math.max(1, visible.length) * rowH + 8);
      drawRoundedRectPath(ctx, x, y, w, boxH, 6);
      ctx.fillStyle = surfaceFill;
      ctx.fill();
      ctx.lineWidth = 0.8;
      ctx.strokeStyle = borderColor;
      ctx.stroke();

      let cy = y + 7;
      visible.forEach((item, idx) => {
        if (cy + 10 > y + boxH) return;
        const t = widgetSchemaHelpers.resolveSemanticTone(item.tone ?? item.status ?? 'accent', 'accent');
        ctx.fillStyle = toneColor(t, palette);
        ctx.beginPath();
        ctx.arc(x + 10, cy + 4, 2.8, 0, Math.PI * 2);
        ctx.fill();
        if (idx < visible.length - 1) {
          ctx.fillStyle = borderColor;
          ctx.fillRect(x + 9.5, cy + 7, 1, rowH - 6);
        }
        ctx.font = `500 8.5px ${palette.fontSans}`;
        ctx.fillStyle = palette.textPrimary;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(truncateText(ctx, String(item.title), w - 24), x + 18, cy);
        cy += rowH;
      });
      return boxH;
    }

    case 'log': {
      const entries = Array.isArray(rawBlock.entries) ? rawBlock.entries.slice(-3) : [];
      const boxH = Math.min(availH, Math.max(24, entries.length * 12 + 12));
      drawRoundedRectPath(ctx, x, y, w, boxH, 5);
      ctx.fillStyle = palette.canvasBg;
      ctx.fill();
      ctx.lineWidth = 0.8;
      ctx.strokeStyle = borderColor;
      ctx.stroke();

      let cy = y + 5;
      ctx.font = `500 8px ${palette.fontMono}`;
      ctx.fillStyle = palette.textSecondary;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      for (const entry of entries) {
        if (cy + 10 > y + boxH) break;
        const msg = typeof entry === 'string' ? entry : isRecord(entry) ? String(entry.message ?? '') : '';
        ctx.fillText(truncateText(ctx, msg, w - 12), x + 6, cy);
        cy += 12;
      }
      return boxH;
    }

    case 'flow': {
      const nodes = Array.isArray(rawBlock.nodes)
        ? rawBlock.nodes.filter((n): n is Record<string, unknown> => isRecord(n) && typeof n.label === 'string')
        : [];
      const boxH = Math.min(availH, 28);
      drawRoundedRectPath(ctx, x, y, w, boxH, 6);
      ctx.fillStyle = surfaceFill;
      ctx.fill();
      ctx.lineWidth = 0.8;
      ctx.strokeStyle = borderColor;
      ctx.stroke();

      const summary = nodes.map((n) => String(n.label)).join(' → ');
      ctx.font = `600 8.5px ${palette.fontSans}`;
      ctx.fillStyle = palette.accent;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(truncateText(ctx, summary || 'Flow', w - 14), x + 7, y + boxH / 2 + 0.5);
      return boxH;
    }

    case 'sketch': {
      const sketch = widgetSchemaHelpers.layoutSketchBlock(rawBlock as unknown as RichSketchBlock);
      const headerH = sketch.title ? 15 : 4;
      const targetAspectH = Math.round(((w - 8) * sketch.height) / Math.max(120, sketch.width));
      const boxH = Math.min(availH, Math.max(54, headerH + targetAspectH + 6));

      drawRoundedRectPath(ctx, x, y, w, boxH, 6);
      ctx.fillStyle = surfaceFill;
      ctx.fill();
      ctx.lineWidth = 0.8;
      ctx.strokeStyle = borderColor;
      ctx.stroke();

      if (sketch.title) {
        ctx.font = `600 8.5px ${palette.fontSans}`;
        ctx.fillStyle = palette.textPrimary;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(truncateText(ctx, sketch.title, w - 14), x + 7, y + 4);
      }

      const vx = x + 5;
      const vy = y + headerH;
      const vw = Math.max(20, w - 10);
      const vh = Math.max(20, boxH - headerH - 5);
      const scale = Math.min(vw / sketch.width, vh / sketch.height);
      const offX = vx + (vw - sketch.width * scale) / 2;
      const offY = vy + (vh - sketch.height * scale) / 2;
      const mapX = (px: number) => offX + px * scale;
      const mapY = (py: number) => offY + py * scale;

      const boxById = new Map<string, ShapeBox>();
      for (const s of sketch.shapes) {
        if (s.kind !== 'line' && s.kind !== 'arrow') {
          boxById.set(s.id, widgetSchemaHelpers.resolveShapeBox(s, sketch.width));
        }
      }

      ctx.save();
      ctx.beginPath();
      ctx.rect(vx, vy, vw, vh);
      ctx.clip();

      for (const s of sketch.shapes) {
        const { ink, fill } = sketchColorPair(s.color, palette);
        ctx.save();
        ctx.strokeStyle = ink;
        ctx.lineWidth = 1;
        ctx.setLineDash(s.dashed ? [3, 2] : []);

        if (s.kind === 'rect') {
          const b = boxById.get(s.id) ?? widgetSchemaHelpers.resolveShapeBox(s, sketch.width);
          const rx = mapX(b.x);
          const ry = mapY(b.y);
          const rw = Math.max(2, b.w * scale);
          const rh = Math.max(2, b.h * scale);
          drawRoundedRectPath(ctx, rx, ry, rw, rh, Math.min(4, rw / 3, rh / 3));
          if (s.fill) {
            ctx.fillStyle = fill;
            ctx.fill();
          }
          ctx.stroke();

          const caption = s.label ?? s.text;
          if (caption && rw >= 22 && rh >= 11) {
            const fontPx = Math.max(6.5, Math.min(9.5, s.size * scale));
            ctx.font = `500 ${fontPx.toFixed(1)}px ${palette.fontSans}`;
            ctx.fillStyle = s.label ? ink : palette.textPrimary;
            ctx.textAlign = s.label ? 'left' : 'center';
            ctx.textBaseline = s.label ? 'top' : 'middle';
            const tx = s.label ? rx + 3 : rx + rw / 2;
            const ty = s.label ? ry + 2.5 : ry + rh / 2;
            ctx.fillText(truncateText(ctx, caption, rw - 6), tx, ty);
          }
        } else if (s.kind === 'ellipse') {
          const b = boxById.get(s.id) ?? widgetSchemaHelpers.resolveShapeBox(s, sketch.width);
          const ecx = mapX(b.cx);
          const ecy = mapY(b.cy);
          const erx = Math.max(2, (b.w * scale) / 2);
          const ery = Math.max(2, (b.h * scale) / 2);
          ctx.beginPath();
          ctx.ellipse(ecx, ecy, erx, ery, 0, 0, Math.PI * 2);
          if (s.fill) {
            ctx.fillStyle = fill;
            ctx.fill();
          }
          ctx.stroke();

          const caption = s.text ?? s.label;
          if (caption && erx >= 10) {
            const fontPx = Math.max(6.5, Math.min(9.5, s.size * scale));
            ctx.font = `500 ${fontPx.toFixed(1)}px ${palette.fontSans}`;
            ctx.fillStyle = palette.textPrimary;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(truncateText(ctx, caption, erx * 1.4), ecx, ecy);
          }
        } else if (s.kind === 'polygon') {
          const pts = s.points;
          if (pts.length >= 3) {
            ctx.beginPath();
            pts.forEach(([px, py], i) => {
              if (i === 0) ctx.moveTo(mapX(px), mapY(py));
              else ctx.lineTo(mapX(px), mapY(py));
            });
            ctx.closePath();
            if (s.fill) {
              ctx.fillStyle = fill;
              ctx.fill();
            }
            ctx.stroke();
          }
        } else if (s.kind === 'curve') {
          const pts = s.points;
          if (pts.length >= 2) {
            ctx.beginPath();
            pts.forEach(([px, py], i) => {
              if (i === 0) ctx.moveTo(mapX(px), mapY(py));
              else ctx.lineTo(mapX(px), mapY(py));
            });
            ctx.stroke();
          }
        } else if (s.kind === 'line' || s.kind === 'arrow') {
          const pts = widgetSchemaHelpers.resolveConnectorPoints(s, boxById);
          if (pts.length >= 2) {
            ctx.beginPath();
            pts.forEach(([px, py], i) => {
              if (i === 0) ctx.moveTo(mapX(px), mapY(py));
              else ctx.lineTo(mapX(px), mapY(py));
            });
            ctx.stroke();
            if (s.kind === 'arrow') {
              const pPrev = pts[pts.length - 2];
              const pTip = pts[pts.length - 1];
              const x1 = mapX(pPrev[0]);
              const y1 = mapY(pPrev[1]);
              const x2 = mapX(pTip[0]);
              const y2 = mapY(pTip[1]);
              const ang = Math.atan2(y2 - y1, x2 - x1);
              const len = 4.5;
              ctx.setLineDash([]);
              ctx.beginPath();
              ctx.moveTo(x2 - len * Math.cos(ang - 0.45), y2 - len * Math.sin(ang - 0.45));
              ctx.lineTo(x2, y2);
              ctx.lineTo(x2 - len * Math.cos(ang + 0.45), y2 - len * Math.sin(ang + 0.45));
              ctx.stroke();
            }
          }
        } else if (s.kind === 'text') {
          const label = s.text ?? s.label;
          if (label) {
            const fontPx = Math.max(6.5, Math.min(9.5, s.size * scale));
            ctx.font = `600 ${fontPx.toFixed(1)}px ${palette.fontSans}`;
            ctx.fillStyle = ink;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'top';
            ctx.fillText(truncateText(ctx, label, Math.max(24, s.w * scale)), mapX(s.x), mapY(s.y));
          }
        }
        ctx.restore();
      }

      ctx.restore();
      return boxH;
    }

    case 'image':
    case 'media_compare': {
      const boxH = Math.min(availH, 40);
      drawRoundedRectPath(ctx, x, y, w, boxH, 6);
      ctx.fillStyle = surfaceFill;
      ctx.fill();
      ctx.lineWidth = 0.8;
      ctx.strokeStyle = borderColor;
      ctx.stroke();

      if (rawBlock.type === 'media_compare') {
        const midX = x + w / 2;
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(midX, y + 4);
        ctx.lineTo(midX, y + boxH - 4);
        ctx.stroke();
      }

      const caption =
        typeof rawBlock.caption === 'string'
          ? rawBlock.caption
          : typeof rawBlock.label === 'string'
            ? rawBlock.label
            : typeof rawBlock.alt === 'string'
              ? rawBlock.alt
              : rawBlock.type === 'media_compare'
                ? 'Before | After'
                : 'Image';
      ctx.font = `500 8.5px ${palette.fontSans}`;
      ctx.fillStyle = palette.textSecondary;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(truncateText(ctx, caption, w - 16), x + w / 2, y + boxH / 2 + 0.5);
      return boxH;
    }

    case 'markdown': {
      const content = typeof rawBlock.content === 'string' ? rawBlock.content : '';
      const plain = content
        .replace(/[#*_`>[\]()]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (!plain) return 0;
      const boxH = Math.min(availH, 22);
      ctx.font = `400 9px ${palette.fontSans}`;
      ctx.fillStyle = palette.textSecondary;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(truncateText(ctx, plain, w), x, y + 2);
      return boxH;
    }

    case 'row':
    case 'grid': {
      const children = Array.isArray(rawBlock.children)
        ? rawBlock.children
        : Array.isArray(rawBlock.blocks)
          ? rawBlock.blocks
          : [];
      const cols =
        rawBlock.type === 'grid'
          ? Math.max(1, Math.min(4, Math.round(typeof rawBlock.columns === 'number' ? rawBlock.columns : 2)))
          : Math.max(1, Math.min(children.length, 4));
      if (children.length === 0) return 0;
      const gap = 5;
      const cellW = (w - (cols - 1) * gap) / cols;
      let totalH = 0;
      const maxRows = rawBlock.type === 'row' ? 1 : Math.min(2, Math.ceil(children.length / cols));
      for (let r = 0; r < maxRows; r += 1) {
        const remH = availH - totalH;
        if (remH < 18) break;
        let rowMaxH = 0;
        for (let c = 0; c < cols; c += 1) {
          const child = children[r * cols + c];
          if (!child) continue;
          const drawnH = drawSingleBlockPreview(
            ctx,
            child,
            x + c * (cellW + gap),
            y + totalH,
            cellW,
            remH,
            palette,
            depth + 1,
          );
          rowMaxH = Math.max(rowMaxH, drawnH);
        }
        if (rowMaxH <= 0) break;
        totalH += rowMaxH + (r < maxRows - 1 ? gap : 0);
      }
      return totalH;
    }

    case 'tabs': {
      const tabs = Array.isArray(rawBlock.tabs)
        ? rawBlock.tabs.filter((t): t is Record<string, unknown> => isRecord(t) && typeof t.label === 'string')
        : [];
      if (tabs.length === 0) return 0;
      const tabBarH = 17;
      let tx = x;
      ctx.font = `600 8.5px ${palette.fontSans}`;
      tabs.slice(0, 4).forEach((tab, idx) => {
        const lbl = truncateText(ctx, String(tab.label), 76);
        const pillW = Math.min(86, Math.ceil(ctx.measureText(lbl).width + 12));
        if (tx + pillW > x + w) return;
        drawRoundedRectPath(ctx, tx, y, pillW, 14, 4);
        ctx.fillStyle = idx === 0 ? palette.accent : surfaceFill;
        ctx.save();
        ctx.globalAlpha = idx === 0 ? 0.2 : 1;
        ctx.fill();
        ctx.restore();
        ctx.strokeStyle = idx === 0 ? palette.accent : borderColor;
        ctx.lineWidth = 0.7;
        ctx.stroke();

        ctx.fillStyle = idx === 0 ? palette.accent : palette.textSecondary;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(lbl, tx + pillW / 2, y + 7.5);
        tx += pillW + 4;
      });

      const activeTab = tabs[0];
      const tabBlocks = Array.isArray(activeTab.blocks) ? activeTab.blocks : [];
      let curY = y + tabBarH;
      for (const child of tabBlocks) {
        const remH = y + availH - curY;
        if (remH < 18) break;
        const drawnH = drawSingleBlockPreview(ctx, child, x, curY, w, remH, palette, depth + 1);
        if (drawnH > 0) curY += drawnH + 4;
      }
      return Math.min(availH, curY - y);
    }

    default:
      return 0;
  }
}

/**
 * Draw lightweight, crisp vector previews of embedded SchemaCard `blocks` inside a Living Graph
 * node during offline HD video export. Strictly synchronous and clipped to `(x, y, w, maxH)`.
 */
export function drawRichNodeBlocksPreview(
  ctx: CanvasRenderingContext2D,
  blocks: readonly RichBlock[],
  x: number,
  y: number,
  w: number,
  maxH: number,
  palette: GraphVideoThemePalette,
): void {
  if (!Array.isArray(blocks) || blocks.length === 0 || maxH < 20 || w < 50) return;

  ctx.save();
  ctx.beginPath();
  ctx.rect(x - 1, y, w + 2, maxH);
  ctx.clip();

  // Subtle top divider separating header/summary from rich blocks
  ctx.fillStyle = palette.border;
  ctx.fillRect(x, y, w, 0.8);

  let curY = y + 5;
  const bottom = y + maxH;
  const blockGap = 5;

  for (const block of blocks) {
    const availH = bottom - curY;
    if (availH < 18) break;
    const drawnH = drawSingleBlockPreview(ctx, block, x, curY, w, availH, palette, 0);
    if (drawnH > 0) {
      curY += drawnH + blockGap;
    }
  }

  ctx.restore();
}
