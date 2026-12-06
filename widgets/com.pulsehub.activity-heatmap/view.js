const SERIES_META = [
  { id: 'cpu', label: 'CPU', shortLabel: 'C', unit: '%' },
  { id: 'memory', label: 'MEM', shortLabel: 'M', unit: '%' },
  { id: 'focus', label: 'FOCUS', shortLabel: 'F', unit: 'pt' },
];

const FALLBACK_CPU = [
  18, 24, 31, 46, 62, 74, 58,
  36, 44, 68, 82, 79, 52, 41,
  29, 48, 65, 86, 91, 72, 60,
  34, 42, 57, 69, 63, 45, 33
];
const FALLBACK_MEM = [
  44, 46, 49, 53, 58, 63, 61,
  55, 57, 64, 71, 74, 69, 66,
  62, 65, 70, 76, 81, 78, 73,
  68, 67, 71, 74, 72, 69, 66
];
const FALLBACK_FOCUS = [
  25, 45, 72, 88, 92, 85, 60,
  30, 58, 84, 95, 90, 48, 42,
  50, 76, 89, 94, 86, 74, 55,
  40, 62, 80, 91, 78, 52, 38
];

let activeSeries = 'cpu';
let lastConfigSeries = '';
let anim = 1;
let pinnedIdx = -1;
let hoverIdx = -1;
let isDragging = false;
let dragAnchorIdx = -1;
let dragStartX = 0;
let dragStartY = 0;
let didDragScrub = false;
let suppressNextClick = false;
let scrubStart = -1;
let scrubEnd = -1;

let cachedLegendHits = [];
let cachedCellHits = [];
let cachedPlotBox = null;

function drawRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function measureWidth(ctx, text, fallbackCharW) {
  if (typeof ctx.measureText === 'function') {
    return ctx.measureText(text).width;
  }
  return String(text).length * (fallbackCharW || 6.4);
}

function resolveBuckets(state) {
  if (Array.isArray(state?.buckets) && state.buckets.length > 0) {
    return state.buckets.map((b, i) => ({
      index: i,
      day: typeof b?.day === 'string' ? b.day : 'D' + (Math.floor(i / 7) + 1),
      timeLabel: typeof b?.timeLabel === 'string' ? b.timeLabel : '#' + (i + 1),
      cpu: typeof b?.cpu === 'number' && Number.isFinite(b.cpu) ? b.cpu : 0,
      memory: typeof b?.memory === 'number' && Number.isFinite(b.memory) ? b.memory : 0,
      focus: typeof b?.focus === 'number' && Number.isFinite(b.focus) ? b.focus : 0,
    }));
  }
  const hist = Array.isArray(state?.history) ? state.history : null;
  const days = ['Mon', 'Tue', 'Wed', 'Thu'];
  const out = [];
  for (let i = 0; i < 28; i++) {
    const startMin = 9 * 60 + i * 30;
    const hh = String(Math.floor(startMin / 60) % 24).padStart(2, '0');
    const mm = String(startMin % 60).padStart(2, '0');
    const cpuFallback = hist ? hist[i % hist.length] : FALLBACK_CPU[i];
    out.push({
      index: i,
      day: days[Math.floor(i / 7)],
      timeLabel: hh + ':' + mm,
      cpu: typeof cpuFallback === 'number' && Number.isFinite(cpuFallback) ? cpuFallback : FALLBACK_CPU[i],
      memory: FALLBACK_MEM[i],
      focus: FALLBACK_FOCUS[i],
    });
  }
  return out;
}

function getSeriesList(isZh) {
  return [
    { id: 'cpu', label: 'CPU', shortLabel: 'C', unit: '%' },
    { id: 'memory', label: isZh ? '内存' : 'MEM', shortLabel: 'M', unit: '%' },
    { id: 'focus', label: isZh ? '专注' : 'FOCUS', shortLabel: 'F', unit: isZh ? '分' : 'pt' },
  ];
}

function getSeriesMeta(seriesId, isZh) {
  const list = getSeriesList(isZh);
  return list.find((s) => s.id === seriesId) || list[0];
}

function getSeriesAccent(seriesId, state, c) {
  if (state?.overrideAccent) return state.overrideAccent;
  if (seriesId === 'memory') return c.success || '#34d399';
  if (seriesId === 'focus') return c.warning || '#fbbf24';
  return c.accent || '#7c8cf8';
}

function hitTestPoint(boxes, x, y) {
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) {
      return b;
    }
  }
  return null;
}

function bucketIndexFromTimelineX(x, plotBox, count) {
  if (!plotBox || count <= 0) return -1;
  if (x < plotBox.x - 4 || x > plotBox.x + plotBox.w + 4) return -1;
  const ratio = Math.min(0.9999, Math.max(0, (x - plotBox.x) / Math.max(1, plotBox.w)));
  return Math.min(count - 1, Math.max(0, Math.floor(ratio * count)));
}

function computeStats(buckets, seriesId, startIdx, endIdx) {
  if (!buckets.length) return { avg: 0, peak: 0, count: 0 };
  const lo = Math.max(0, Math.min(startIdx, endIdx));
  const hi = Math.min(buckets.length - 1, Math.max(startIdx, endIdx));
  let sum = 0;
  let peak = -Infinity;
  let count = 0;
  for (let i = lo; i <= hi; i++) {
    const val = Number(buckets[i][seriesId]) || 0;
    sum += val;
    if (val > peak) peak = val;
    count += 1;
  }
  return {
    avg: count > 0 ? sum / count : 0,
    peak: count > 0 ? peak : 0,
    count,
  };
}

function syncDefaultSeries(state) {
  const cfgSeries =
    state?.defaultSeries === 'memory' || state?.defaultSeries === 'focus'
      ? state.defaultSeries
      : state?.defaultSeries === 'cpu'
        ? 'cpu'
        : '';
  if (cfgSeries && cfgSeries !== lastConfigSeries) {
    lastConfigSeries = cfgSeries;
    activeSeries = cfgSeries;
  }
}

export function setup(ctx, state, meta) {
  activeSeries =
    state?.defaultSeries === 'memory' || state?.defaultSeries === 'focus'
      ? state.defaultSeries
      : 'cpu';
  lastConfigSeries = typeof state?.defaultSeries === 'string' ? state.defaultSeries : '';
  anim = 0;
  pinnedIdx = -1;
  hoverIdx = -1;
  isDragging = false;
  dragAnchorIdx = -1;
  didDragScrub = false;
  suppressNextClick = false;
  scrubStart = -1;
  scrubEnd = -1;
  cachedLegendHits = [];
  cachedCellHits = [];
  cachedPlotBox = meta ? { x: 14, y: meta.height * 0.5, w: Math.max(40, meta.width - 28), h: 48 } : null;
}

export function onPointer(event, state, meta) {
  syncDefaultSeries(state);
  const buckets = resolveBuckets(state);
  const count = buckets.length;

  if (event.kind === 'leave') {
    hoverIdx = -1;
    isDragging = false;
    didDragScrub = false;
    suppressNextClick = false;
    return { cursor: 'default' };
  }

  const legendHit = hitTestPoint(cachedLegendHits, event.x, event.y);
  const cellHit = hitTestPoint(cachedCellHits, event.x, event.y);
  const inTimeline =
    cachedPlotBox &&
    event.y >= cachedPlotBox.y - 6 &&
    event.y <= cachedPlotBox.y + cachedPlotBox.h + 8 &&
    event.x >= cachedPlotBox.x - 4 &&
    event.x <= cachedPlotBox.x + cachedPlotBox.w + 4;
  const timelineIdx = inTimeline ? bucketIndexFromTimelineX(event.x, cachedPlotBox, count) : -1;
  const targetIdx = cellHit ? cellHit.index : timelineIdx;

  if (event.kind === 'down') {
    if (legendHit) {
      return { cursor: 'pointer', redraw: false };
    }
    if (targetIdx >= 0) {
      isDragging = true;
      dragAnchorIdx = targetIdx;
      dragStartX = event.x;
      dragStartY = event.y;
      didDragScrub = false;
      hoverIdx = targetIdx;
      return { cursor: 'ew-resize' };
    }
    return { cursor: 'default', redraw: false };
  }

  if (event.kind === 'move') {
    if (isDragging && dragAnchorIdx >= 0) {
      const clampedIdx =
        targetIdx >= 0
          ? targetIdx
          : cachedPlotBox
            ? bucketIndexFromTimelineX(
                Math.min(cachedPlotBox.x + cachedPlotBox.w, Math.max(cachedPlotBox.x, event.x)),
                cachedPlotBox,
                count,
              )
            : dragAnchorIdx;
      const movedDist = Math.hypot(event.x - dragStartX, event.y - dragStartY);
      if (clampedIdx !== dragAnchorIdx || movedDist > 5) {
        didDragScrub = true;
        pinnedIdx = -1;
        scrubStart = Math.min(dragAnchorIdx, clampedIdx);
        scrubEnd = Math.max(dragAnchorIdx, clampedIdx);
      }
      hoverIdx = clampedIdx;
      return { cursor: 'ew-resize' };
    }

    hoverIdx = targetIdx;
    if (legendHit) return { cursor: 'pointer' };
    if (cellHit) return { cursor: 'pointer' };
    if (timelineIdx >= 0) return { cursor: 'crosshair' };
    return { cursor: 'default' };
  }

  if (event.kind === 'up') {
    if (isDragging) {
      isDragging = false;
      if (didDragScrub) {
        suppressNextClick = true;
        anim = 0;
        return { cursor: 'pointer' };
      }
    }
    return { cursor: legendHit || targetIdx >= 0 ? 'pointer' : 'default', redraw: false };
  }

  if (event.kind === 'click') {
    if (suppressNextClick) {
      suppressNextClick = false;
      didDragScrub = false;
      return { cursor: targetIdx >= 0 ? 'crosshair' : 'default', redraw: false };
    }
    if (legendHit) {
      if (activeSeries !== legendHit.id) {
        activeSeries = legendHit.id;
        anim = 0;
      }
      return { cursor: 'pointer' };
    }
    if (targetIdx >= 0) {
      scrubStart = -1;
      scrubEnd = -1;
      pinnedIdx = pinnedIdx === targetIdx ? -1 : targetIdx;
      hoverIdx = targetIdx;
      anim = 0;
      return { cursor: 'pointer' };
    }
    if (scrubStart >= 0 || pinnedIdx >= 0) {
      scrubStart = -1;
      scrubEnd = -1;
      pinnedIdx = -1;
      return { cursor: 'default' };
    }
    return { cursor: 'default', redraw: false };
  }

  return { cursor: 'default' };
}

export function render(ctx, state, dt, meta) {
  syncDefaultSeries(state);
  const { width, height, tokens } = meta;
  const isZh = meta?.locale === 'zh-CN';
  const c = tokens?.colors || {};
  const sp = tokens?.spacing || { sm: 8, md: 14 };
  const compact = width < 290 || height < 185;
  const ultraNarrow = width < 250;
  const pad = compact ? 10 : sp.md || 14;
  const fontSans = tokens?.typography?.fontSans || 'system-ui, sans-serif';
  const fontMono = tokens?.typography?.fontMono || 'ui-monospace, monospace';

  const bg = state?.overrideBg || c.surface || '#13151a';
  const elevated = c.surfaceElevated || '#1b1e25';
  const border = c.border || 'rgba(255,255,255,0.08)';
  const borderStrong = c.borderStrong || 'rgba(255,255,255,0.18)';
  const textPrimary = c.textPrimary || '#f3f4f6';
  const textSecondary = c.textSecondary || '#9ca3af';
  const textMuted = c.textMuted || '#6b7280';
  const accent = getSeriesAccent(activeSeries, state, c);
  const pinColor = c.danger || c.warning || '#fbbf24';
  const showGrid = state?.showGrid !== false;

  const buckets = resolveBuckets(state);
  const seriesList = getSeriesList(isZh);
  const sMeta = getSeriesMeta(activeSeries, isZh);

  if (anim < 1) {
    anim = Math.min(1, anim + Math.max(1, dt) / 160);
  }

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  // 1. Header: title + interactive series legend pills
  const headerY = pad;
  const rawTitle = typeof state?.title === 'string' ? state.title.trim() : '';
  const titleText =
    !rawTitle || rawTitle === 'ACTIVITY HEATMAP'
      ? isZh
        ? '活动热力图'
        : 'ACTIVITY HEATMAP'
      : rawTitle;
  ctx.fillStyle = textMuted;
  ctx.font = '600 ' + (compact ? '10px ' : '11px ') + fontSans;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(ultraNarrow ? (isZh ? '热力图' : 'HEATMAP') : titleText.slice(0, 20), pad, headerY + 9);

  const legendHits = [];
  let cursorX = width - pad;
  const pillH = 18;
  const pillGap = 4;
  ctx.font = '600 10px ' + fontMono;
  for (let i = seriesList.length - 1; i >= 0; i--) {
    const item = seriesList[i];
    const lbl = ultraNarrow ? item.shortLabel : item.label;
    const tw = measureWidth(ctx, lbl, 6);
    const pw = Math.ceil(tw + (ultraNarrow ? 10 : 14));
    const px = cursorX - pw;
    const py = headerY;
    const isActive = item.id === activeSeries;
    const itemColor = getSeriesAccent(item.id, state, c);

    drawRoundedRect(ctx, px, py, pw, pillH, 9);
    ctx.fillStyle = isActive ? itemColor : elevated;
    ctx.globalAlpha = isActive ? 0.18 : 0.9;
    ctx.fill();
    ctx.globalAlpha = isActive ? 0.95 : 0.7;
    ctx.strokeStyle = isActive ? itemColor : border;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.globalAlpha = 1;

    ctx.fillStyle = isActive ? itemColor : textSecondary;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(lbl, px + pw / 2, py + pillH / 2 + 0.5);

    legendHits.push({ id: item.id, x: px, y: py, w: pw, h: pillH });
    cursorX = px - pillGap;
  }
  cachedLegendHits = legendHits;

  // 2. Compute regions for Heatmap Matrix (4x7) + Timeline Scrubber + Footer
  const contentTop = headerY + pillH + (compact ? 7 : 10);
  const footerH = compact ? 18 : 22;
  const footerTop = height - pad - footerH;
  const availH = Math.max(64, footerTop - contentTop - (compact ? 6 : 8));
  const heatH = Math.max(36, Math.round(availH * 0.52));
  const timelineGap = compact ? 7 : 10;
  const plotTop = contentTop + heatH + timelineGap;
  const plotH = Math.max(24, footerTop - plotTop - (compact ? 4 : 6));
  const plotLeft = pad + (compact ? 0 : isZh ? 30 : 28);
  const plotW = Math.max(80, width - plotLeft - pad);

  cachedPlotBox = { x: plotLeft, y: plotTop, w: plotW, h: plotH };

  // Row labels on left when spacious
  const days = isZh ? ['周一', '周二', '周三', '周四'] : ['Mon', 'Tue', 'Wed', 'Thu'];
  const cols = 7;
  const rows = 4;
  const cellGap = compact ? 3 : 4;
  const cellW = Math.max(6, (plotW - cellGap * (cols - 1)) / cols);
  const cellH = Math.max(6, (heatH - cellGap * (rows - 1)) / rows);

  const hasRange = scrubStart >= 0 && scrubEnd >= scrubStart;
  const activePinned = pinnedIdx >= 0 && pinnedIdx < buckets.length ? pinnedIdx : -1;
  const activeHover =
    meta?.pointer?.inside && hoverIdx >= 0 && hoverIdx < buckets.length ? hoverIdx : -1;

  const cellHits = [];
  for (let r = 0; r < rows; r++) {
    const cy = contentTop + r * (cellH + cellGap);
    if (!compact) {
      ctx.fillStyle = textMuted;
      ctx.font = '500 9px ' + fontMono;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(days[r], pad, cy + cellH / 2);
    }
    for (let col = 0; col < cols; col++) {
      const idx = r * cols + col;
      if (idx >= buckets.length) continue;
      const cx = plotLeft + col * (cellW + cellGap);
      const val = Number(buckets[idx][activeSeries]) || 0;
      const norm = Math.min(1, Math.max(0.06, (val / 100) * (0.35 + 0.65 * anim)));
      const inRange = hasRange && idx >= scrubStart && idx <= scrubEnd;
      const isPinned = idx === activePinned;
      const isHover = idx === activeHover;

      drawRoundedRect(ctx, cx, cy, cellW, cellH, compact ? 3 : 4);
      ctx.fillStyle = elevated;
      ctx.globalAlpha = 1;
      ctx.fill();

      ctx.fillStyle = accent;
      ctx.globalAlpha = hasRange && !inRange ? norm * 0.28 : 0.14 + norm * 0.82;
      ctx.fill();
      ctx.globalAlpha = 1;

      if (isPinned || isHover || inRange) {
        ctx.strokeStyle = isPinned ? pinColor : isHover ? textPrimary : accent;
        ctx.lineWidth = isPinned || isHover ? 1.6 : 1;
        ctx.stroke();
      }

      cellHits.push({ index: idx, x: cx, y: cy, w: cellW, h: cellH });
    }
  }
  cachedCellHits = cellHits;

  // 3. Interactive Timeline Scrubber Bars
  if (showGrid) {
    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    for (let g = 0; g <= 1; g++) {
      const gy = plotTop + (plotH * g) / 2;
      ctx.beginPath();
      ctx.moveTo(plotLeft, gy);
      ctx.lineTo(plotLeft + plotW, gy);
      ctx.stroke();
    }
  }

  if (!compact) {
    ctx.fillStyle = textMuted;
    ctx.font = '500 9px ' + fontMono;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(isZh ? '回溯' : 'SCRUB', pad, plotTop + plotH / 2);
  }

  const barStep = plotW / Math.max(1, buckets.length);
  const barW = Math.max(2, barStep - 2);

  if (hasRange) {
    const rx = plotLeft + scrubStart * barStep;
    const rw = (scrubEnd - scrubStart + 1) * barStep;
    drawRoundedRect(ctx, rx, plotTop - 2, rw, plotH + 4, 4);
    ctx.fillStyle = accent;
    ctx.globalAlpha = 0.15;
    ctx.fill();
    ctx.globalAlpha = 0.8;
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  for (let i = 0; i < buckets.length; i++) {
    const val = Number(buckets[i][activeSeries]) || 0;
    const norm = Math.min(1, Math.max(0.08, (val / 100) * (0.35 + 0.65 * anim)));
    const bh = Math.max(3, norm * plotH);
    const bx = plotLeft + i * barStep + (barStep - barW) / 2;
    const by = plotTop + plotH - bh;
    const inRange = hasRange && i >= scrubStart && i <= scrubEnd;
    const isPinned = i === activePinned;
    const isHover = i === activeHover;

    drawRoundedRect(ctx, bx, by, barW, bh, 2);
    ctx.fillStyle = isPinned ? pinColor : accent;
    ctx.globalAlpha =
      isPinned || isHover
        ? 1
        : hasRange
          ? inRange
            ? 0.92
            : 0.26
          : 0.42 + norm * 0.52;
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  // Baseline hairline
  ctx.strokeStyle = borderStrong;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(plotLeft, plotTop + plotH);
  ctx.lineTo(plotLeft + plotW, plotTop + plotH);
  ctx.stroke();

  // 4. Footer Breakdown / Scrub Range Stats
  ctx.strokeStyle = border;
  ctx.beginPath();
  ctx.moveTo(pad, footerTop - 2);
  ctx.lineTo(width - pad, footerTop - 2);
  ctx.stroke();

  let leftFooter = '';
  let rightFooter = '';
  if (hasRange) {
    const stats = computeStats(buckets, activeSeries, scrubStart, scrubEnd);
    leftFooter =
      (width >= 360 ? (isZh ? '区间 ' : 'RANGE ') : '') +
      buckets[scrubStart].timeLabel +
      '-' +
      buckets[scrubEnd].timeLabel +
      ' (' +
      stats.count +
      ')';
    rightFooter =
      width < 320
        ? (isZh ? '均值 ' : 'avg ') + stats.avg.toFixed(0) + '% · ' + (isZh ? '峰 ' : 'pk ') + stats.peak.toFixed(0) + '%'
        : (isZh ? '均值 ' : 'avg ') +
          stats.avg.toFixed(1) +
          sMeta.unit +
          (isZh ? ' · 峰值 ' : ' · peak ') +
          stats.peak.toFixed(1) +
          sMeta.unit;
  } else if (activePinned >= 0) {
    const b = buckets[activePinned];
    const dayLabel = days[Math.floor(activePinned / 7)] || b.day;
    leftFooter = (isZh ? '固定 ' : 'PIN ') + dayLabel + ' ' + b.timeLabel;
    rightFooter =
      width < 340
        ? sMeta.label + ' ' + Number(b[activeSeries]).toFixed(0) + sMeta.unit
        : isZh
          ? 'CPU ' + b.cpu.toFixed(0) + '% · 内存 ' + b.memory.toFixed(0) + '% · 专注 ' + b.focus.toFixed(0)
          : 'CPU ' + b.cpu.toFixed(0) + '% · MEM ' + b.memory.toFixed(0) + '% · FOC ' + b.focus.toFixed(0);
  } else {
    const allStats = computeStats(buckets, activeSeries, 0, buckets.length - 1);
    leftFooter = ultraNarrow
      ? sMeta.label
      : width >= 350
        ? sMeta.label + (isZh ? ' · 悬停/拖拽' : ' · Hover/Drag')
        : sMeta.label + (isZh ? ' · 回溯' : ' · Scrub');
    rightFooter =
      width < 320
        ? (isZh ? '均值 ' : 'avg ') + allStats.avg.toFixed(0) + '% · ' + (isZh ? '峰 ' : 'pk ') + allStats.peak.toFixed(0) + '%'
        : (isZh ? '均值 ' : 'avg ') +
          allStats.avg.toFixed(1) +
          sMeta.unit +
          (isZh ? ' · 峰值 ' : ' · peak ') +
          allStats.peak.toFixed(0) +
          sMeta.unit;
  }

  // Reserve bottom-right margin so CanvasCard's "0 FPS" badge never overlaps footer stats.
  const fpsReserved = compact ? 48 : 56;
  ctx.textBaseline = 'middle';
  ctx.font = '600 ' + (compact ? '9px ' : '10px ') + fontMono;
  ctx.fillStyle = hasRange ? accent : activePinned >= 0 ? pinColor : textMuted;
  ctx.textAlign = 'left';
  ctx.fillText(leftFooter, pad, footerTop + footerH / 2 + 1);

  ctx.fillStyle = textPrimary;
  ctx.textAlign = 'right';
  ctx.fillText(rightFooter, width - pad - fpsReserved, footerTop + footerH / 2 + 1);

  // 5. Crisp floating canvas tooltip on hover or active scrub
  const focusIdx = activeHover >= 0 ? activeHover : -1;
  if (focusIdx >= 0 && focusIdx < buckets.length) {
    const b = buckets[focusIdx];
    const dayLabel = days[Math.floor(focusIdx / 7)] || b.day;
    const val = Number(b[activeSeries]) || 0;
    const tipText = hasRange
      ? (() => {
          const st = computeStats(buckets, activeSeries, scrubStart, scrubEnd);
          return (
            buckets[scrubStart].timeLabel +
            '–' +
            buckets[scrubEnd].timeLabel +
            (isZh ? ' · 均值 ' : ' · avg ') +
            st.avg.toFixed(1) +
            (isZh ? ' · 峰值 ' : ' · peak ') +
            st.peak.toFixed(1)
          );
        })()
      : dayLabel + ' ' + b.timeLabel + ' · ' + sMeta.label + ' ' + val.toFixed(1) + sMeta.unit;

    ctx.font = '600 10px ' + fontMono;
    const tw = measureWidth(ctx, tipText, 6.1);
    const boxW = Math.min(width - pad * 2, Math.ceil(tw + 14));
    const boxH = 20;
    const anchorX = plotLeft + (focusIdx + 0.5) * barStep;
    const tx = Math.min(Math.max(pad, anchorX - boxW / 2), width - pad - boxW);
    const ty = Math.max(contentTop, plotTop - boxH - 4);

    drawRoundedRect(ctx, tx, ty, boxW, boxH, 6);
    ctx.fillStyle = elevated;
    ctx.globalAlpha = 0.96;
    ctx.fill();
    ctx.globalAlpha = 0.85;
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.globalAlpha = 1;
    ctx.fillStyle = textPrimary;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(tipText, tx + boxW / 2, ty + boxH / 2 + 0.5);
  }

  return anim < 1;
}
