let phase = 0;
let pinnedIndex = -1;

function findNearestSampleIndex(x, width, pad, count) {
  if (count <= 1) return 0;
  const span = Math.max(1, width - pad * 2);
  const ratio = Math.min(1, Math.max(0, (x - pad) / span));
  return Math.round(ratio * (count - 1));
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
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

export function setup() {
  phase = 0;
  pinnedIndex = -1;
}

export function onPointer(event, state, meta) {
  if (event.kind === 'leave') {
    return { cursor: 'default' };
  }
  const history = Array.isArray(state?.history) && state.history.length > 0 ? state.history : [0];
  const pad = meta?.tokens?.spacing?.md || 14;
  const idx = findNearestSampleIndex(event.x, meta.width, pad, history.length);
  if (event.kind === 'click') {
    pinnedIndex = pinnedIndex === idx ? -1 : idx;
  }
  return { cursor: 'crosshair' };
}

export function render(ctx, state, dt, meta) {
  const { width, height, tokens } = meta;
  const c = tokens?.colors || {};
  const sp = tokens?.spacing || { md: 14 };
  const pad = sp.md || 14;
  const fontSans = tokens?.typography?.fontSans || 'system-ui, sans-serif';
  const fontMono = tokens?.typography?.fontMono || 'ui-monospace, monospace';

  const bg = state?.overrideBg || c.surface || '#13151a';
  const tooltipBg = c.surfaceElevated || '#1b1e25';
  const value = typeof state?.value === 'number' ? state.value : 0;
  const history = Array.isArray(state?.history) && state.history.length > 0 ? state.history : [0];
  const warnThreshold = typeof state?.warnThreshold === 'number' ? state.warnThreshold : 80;
  const showGrid = state?.showGrid !== false;
  const isAlert = state?.status === 'error' || value >= warnThreshold;
  const isZh = typeof meta?.locale === 'string' && meta.locale.toLowerCase().startsWith('zh');
  const pinLabel = isZh ? '固定 #' : 'PIN #';
  const pointPrefix = isZh ? '点位 ' : 'PT ';
  const defaultTitle = isZh ? '本机 CPU · 原生' : 'LOCAL CPU · NATIVE';
  const accent = state?.overrideAccent || (isAlert ? c.danger || '#fb7185' : c.accent || '#7c8cf8');
  const pinAccent = c.warning || '#fbbf24';
  const textPrimary = c.textPrimary || '#f3f4f6';
  const textMuted = c.textSecondary || '#9ca3af';
  const gridColor = c.border || 'rgba(255,255,255,0.08)';

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  phase = Math.min(1, phase + dt * 0.0018);

  if (showGrid) {
    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;
    for (let i = 1; i <= 2; i++) {
      const gy = height - pad - ((height - 84) * i) / 3;
      ctx.beginPath();
      ctx.moveTo(pad, gy);
      ctx.lineTo(width - pad, gy);
      ctx.stroke();
    }
  }

  const plotLeft = pad;
  const plotRight = width - pad;
  const plotBottom = height - pad - 4;
  const plotHeight = Math.max(40, height - 88);
  const plotTop = plotBottom - plotHeight;

  const clampedThreshold = Math.min(100, Math.max(0, warnThreshold));
  const thresholdY = plotBottom - (clampedThreshold / 100) * plotHeight;
  ctx.save();
  ctx.strokeStyle = isAlert ? accent : pinAccent;
  ctx.globalAlpha = isAlert ? 0.55 : 0.35;
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(plotLeft, thresholdY);
  ctx.lineTo(plotRight, thresholdY);
  ctx.stroke();
  ctx.restore();

  const pts = history.map((rawVal, i) => {
    const numVal = typeof rawVal === 'number' && Number.isFinite(rawVal) ? rawVal : 0;
    return {
      x: plotLeft + (i / Math.max(1, history.length - 1)) * (plotRight - plotLeft),
      y: plotBottom - (Math.min(100, Math.max(0, numVal)) / 100) * plotHeight,
      value: numVal,
    };
  });

  if (pts.length > 1) {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, plotBottom);
    pts.forEach((p) => ctx.lineTo(p.x, p.y));
    ctx.lineTo(pts[pts.length - 1].x, plotBottom);
    ctx.closePath();
    ctx.fillStyle = accent;
    ctx.globalAlpha = 0.14;
    ctx.fill();
    ctx.globalAlpha = 1;

    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.stroke();
  }

  if (phase < 1) {
    ctx.strokeStyle = accent;
    ctx.globalAlpha = (1 - phase) * 0.85;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(width - pad - 10, pad + 12, 5 + phase * 16, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  const pointer = meta?.pointer;
  const hoverIdx =
    pointer && pointer.inside && pts.length > 0
      ? findNearestSampleIndex(pointer.x, width, pad, pts.length)
      : -1;
  const activePinned = pinnedIndex >= 0 && pinnedIndex < pts.length ? pinnedIndex : -1;

  if (hoverIdx >= 0 || activePinned >= 0) {
    ctx.save();
    for (let i = 0; i < pts.length; i++) {
      ctx.fillStyle = accent;
      ctx.globalAlpha = 0.45;
      ctx.beginPath();
      ctx.arc(pts[i].x, pts[i].y, 2, 0, Math.PI * 2);
      ctx.fill();
    }

    if (activePinned >= 0) {
      const pinPt = pts[activePinned];
      ctx.strokeStyle = pinAccent;
      ctx.globalAlpha = 0.45;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(pinPt.x, plotTop);
      ctx.lineTo(pinPt.x, plotBottom);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.globalAlpha = 1;
      ctx.strokeStyle = pinAccent;
      ctx.lineWidth = 1.75;
      ctx.beginPath();
      ctx.arc(pinPt.x, pinPt.y, 5.5, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = pinAccent;
      ctx.beginPath();
      ctx.arc(pinPt.x, pinPt.y, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }

    if (hoverIdx >= 0) {
      const hoverPt = pts[hoverIdx];
      ctx.strokeStyle = textMuted;
      ctx.globalAlpha = 0.55;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hoverPt.x, plotTop);
      ctx.lineTo(hoverPt.x, plotBottom);
      ctx.moveTo(plotLeft, hoverPt.y);
      ctx.lineTo(plotRight, hoverPt.y);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.globalAlpha = 0.24;
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(hoverPt.x, hoverPt.y, 7, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalAlpha = 1;
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(hoverPt.x, hoverPt.y, 3.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = bg;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    const focusIdx = hoverIdx >= 0 ? hoverIdx : activePinned;
    const focusPt = pts[focusIdx];
    const isPinnedFocus = focusIdx === activePinned;
    const prefix = isPinnedFocus ? pinLabel : '#';
    const tooltipText = prefix + (focusIdx + 1) + ' · ' + focusPt.value.toFixed(1) + '%';

    ctx.font = '600 11px ' + fontMono;
    const textW =
      typeof ctx.measureText === 'function'
        ? ctx.measureText(tooltipText).width
        : tooltipText.length * 6.6;
    const boxW = Math.ceil(textW + 16);
    const boxH = 22;
    const tx = Math.min(Math.max(plotLeft, focusPt.x - boxW / 2), plotRight - boxW);
    const aboveY = focusPt.y - boxH - 10;
    const ty =
      aboveY >= pad + 48 ? aboveY : Math.min(plotBottom - boxH - 4, focusPt.y + 10);

    drawRoundedRect(ctx, tx, ty, boxW, boxH, 6);
    ctx.fillStyle = tooltipBg;
    ctx.globalAlpha = 0.96;
    ctx.fill();
    ctx.strokeStyle = isPinnedFocus ? pinAccent : accent;
    ctx.globalAlpha = 0.78;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.globalAlpha = 1;
    ctx.fillStyle = textPrimary;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(tooltipText, tx + 8, ty + boxH / 2 + 0.5);
    ctx.restore();
  }

  ctx.fillStyle = textMuted;
  ctx.font = '500 11px ' + fontMono;
  ctx.fillText(String(state?.title || defaultTitle), pad, pad + 11);

  if (activePinned >= 0 || hoverIdx >= 0) {
    ctx.save();
    ctx.textAlign = 'right';
    ctx.font = '500 10px ' + fontMono;
    ctx.fillStyle = activePinned >= 0 ? pinAccent : textMuted;
    const statusBadge =
      activePinned >= 0
        ? pinLabel + (activePinned + 1) + ' · ' + pts[activePinned].value.toFixed(1) + '%'
        : pointPrefix + (hoverIdx + 1) + '/' + pts.length;
    ctx.fillText(statusBadge, width - pad, pad + 11);
    ctx.restore();
  }

  ctx.fillStyle = textPrimary;
  ctx.font = '700 26px ' + fontSans;
  ctx.fillText(value.toFixed(1) + '%', pad, pad + 42);

  return phase < 1;
}
