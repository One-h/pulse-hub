let phase = 0;

export function setup() {
  phase = 0;
}

export function render(ctx, state, dt, meta) {
  const { width, height, tokens } = meta;
  const c = tokens?.colors || {};
  const sp = tokens?.spacing || { md: 14 };
  const pad = sp.md || 14;
  const fontSans = tokens?.typography?.fontSans || 'system-ui, sans-serif';
  const fontMono = tokens?.typography?.fontMono || 'ui-monospace, monospace';

  const bg = state?.overrideBg || c.surface || '#13151a';
  const value = typeof state?.value === 'number' ? state.value : 0;
  const history = Array.isArray(state?.history) ? state.history : [0];
  const warnThreshold = typeof state?.warnThreshold === 'number' ? state.warnThreshold : 80;
  const showGrid = state?.showGrid !== false;
  const isAlert = state?.status === 'error' || value >= warnThreshold;
  const accent = state?.overrideAccent || (isAlert ? c.danger || '#fb7185' : c.accent || '#7c8cf8');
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

  const clampedThreshold = Math.min(100, Math.max(0, warnThreshold));
  const thresholdY = plotBottom - (clampedThreshold / 100) * plotHeight;
  ctx.save();
  ctx.strokeStyle = isAlert ? accent : (c.warning || '#fbbf24');
  ctx.globalAlpha = isAlert ? 0.55 : 0.35;
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(plotLeft, thresholdY);
  ctx.lineTo(plotRight, thresholdY);
  ctx.stroke();
  ctx.restore();

  const pts = history.map((v, i) => ({
    x: plotLeft + (i / Math.max(1, history.length - 1)) * (plotRight - plotLeft),
    y: plotBottom - (Math.min(100, Math.max(0, v)) / 100) * plotHeight,
  }));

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

  ctx.fillStyle = textMuted;
  ctx.font = '500 11px ' + fontMono;
  ctx.fillText(String(state?.title || 'LOCAL CPU · NATIVE'), pad, pad + 11);

  ctx.fillStyle = textPrimary;
  ctx.font = '700 26px ' + fontSans;
  ctx.fillText(value.toFixed(1) + '%', pad, pad + 42);

  return phase < 1;
}
