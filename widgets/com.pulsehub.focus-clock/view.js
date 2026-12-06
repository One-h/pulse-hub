let anim = 0;
let fromProgress = 0;
let shownProgress = 0.72;
let lastSig = '';

function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}

function formatClock(ts) {
  const d = typeof ts === 'number' && ts > 0 ? new Date(ts) : new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return hh + ':' + mm;
}

function formatDuration(sec) {
  const safe = Math.max(0, Math.round(sec));
  const mm = String(Math.floor(safe / 60)).padStart(2, '0');
  const ss = String(safe % 60).padStart(2, '0');
  return mm + ':' + ss;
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

export function setup(ctx, state) {
  anim = 0;
  const target = typeof state?.progress === 'number' ? state.progress : 0.72;
  fromProgress = 0;
  shownProgress = 0;
  lastSig = String(state?.updatedAt || '') + ':' + target + ':' + String(state?.mode || 'ready');
}

export function render(ctx, state, dt, meta) {
  const { width, height, tokens } = meta;
  const isZh = meta?.locale === 'zh-CN';
  const c = tokens?.colors || {};
  const sp = tokens?.spacing || { sm: 8, md: 14 };
  const pad = sp.md || 14;
  const fontSans = tokens?.typography?.fontSans || 'system-ui, sans-serif';
  const fontMono = tokens?.typography?.fontMono || 'ui-monospace, monospace';

  const mode = typeof state?.mode === 'string' ? state.mode : 'ready';
  const remainingSec = typeof state?.remainingSec === 'number' ? state.remainingSec : 25 * 60;
  const totalSec = typeof state?.totalSec === 'number' && state.totalSec > 0 ? state.totalSec : 25 * 60;
  const targetProgress =
    typeof state?.progress === 'number'
      ? Math.max(0, Math.min(1, state.progress))
      : 0.72;
  const cycle = typeof state?.cycle === 'number' ? state.cycle : 1;
  const label = typeof state?.label === 'string' ? state.label : isZh ? '深度专注' : 'Deep Work';

  const sig = String(state?.updatedAt || '') + ':' + targetProgress + ':' + mode;
  if (sig !== lastSig) {
    fromProgress = shownProgress;
    anim = 0;
    lastSig = sig;
  }

  anim = Math.min(1, anim + Math.max(1, dt) / 420);
  const eased = easeOutCubic(anim);
  shownProgress = fromProgress + (targetProgress - fromProgress) * eased;

  const modeAccent =
    mode === 'break' || mode === 'done'
      ? c.success || '#34d399'
      : mode === 'paused'
        ? c.warning || '#fbbf24'
        : c.accent || '#7c8cf8';

  const bg = state?.overrideBg || c.surface || '#13151a';
  const surfaceElevated = c.surfaceElevated || '#1b1e25';
  const accent = state?.overrideAccent || modeAccent;
  const accentSoft = c.accentSoft || 'rgba(124, 140, 248, 0.16)';
  const track = state?.overrideTrack || c.borderStrong || 'rgba(255, 255, 255, 0.16)';
  const border = c.border || 'rgba(255, 255, 255, 0.08)';
  const textPrimary = state?.overrideText || c.textPrimary || '#f3f4f6';
  const textSecondary = c.textSecondary || '#9ca3af';
  const textMuted = c.textMuted || '#6b7280';

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  // Left precision chronograph dial
  const cx = Math.min(width * 0.31, pad + 78);
  const cy = height * 0.51;
  const radius = Math.min(62, height * 0.34);

  ctx.fillStyle = surfaceElevated;
  ctx.beginPath();
  ctx.arc(cx, cy, radius + 12, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = border;
  ctx.lineWidth = 1;
  ctx.stroke();

  // 24 subtle dial ticks
  for (let i = 0; i < 24; i++) {
    const a = -Math.PI / 2 + (i / 24) * Math.PI * 2;
    const isMajor = i % 6 === 0;
    const inner = radius - (isMajor ? 10 : 7);
    const outer = radius - 3;
    ctx.strokeStyle = isMajor ? textSecondary : border;
    ctx.lineWidth = isMajor ? 1.5 : 1;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
    ctx.lineTo(cx + Math.cos(a) * outer, cy + Math.sin(a) * outer);
    ctx.stroke();
  }

  // Track ring
  ctx.strokeStyle = track;
  ctx.lineWidth = 7;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();

  // Active arc
  const startAngle = -Math.PI / 2;
  const endAngle = startAngle + Math.max(0.02, shownProgress) * Math.PI * 2;
  ctx.strokeStyle = accent;
  ctx.lineWidth = 7;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(cx, cy, radius, startAngle, endAngle);
  ctx.stroke();

  // Expanding pulse halo during transition only (0 FPS once anim === 1)
  if (anim < 1) {
    ctx.strokeStyle = accent;
    ctx.globalAlpha = (1 - anim) * 0.45;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, cy, radius + 12 + anim * 10, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  // Center timer readout
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = textPrimary;
  ctx.font = '700 22px ' + fontMono;
  ctx.fillText(formatDuration(remainingSec), cx, cy - 4);

  ctx.fillStyle = textMuted;
  ctx.font = '500 10px ' + fontMono;
  ctx.fillText(Math.round(targetProgress * 100) + '% · ' + Math.round(totalSec / 60) + (isZh ? ' 分钟' : 'M'), cx, cy + 18);

  // Right editorial panel
  const rightX = cx + radius + 28;
  const rightW = Math.max(96, width - rightX - pad);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';

  const modeLabels = isZh
    ? { focus: '专注中', break: '休息中', paused: '已暂停', done: '已完成', ready: '就绪' }
    : { focus: 'FOCUS', break: 'BREAK', paused: 'PAUSED', done: 'DONE', ready: 'READY' };
  const modeLabel = modeLabels[mode] || mode.toUpperCase();
  ctx.font = '600 10px ' + fontMono;
  const labelWidth =
    typeof ctx.measureText === 'function'
      ? ctx.measureText(modeLabel).width
      : modeLabel.length * (isZh ? 12 : 8);
  const pillW = Math.min(rightW, Math.max(58, Math.ceil(labelWidth) + 20));
  drawRoundedRect(ctx, rightX, pad + 4, pillW, 20, 10);
  ctx.fillStyle = accentSoft;
  ctx.fill();
  ctx.strokeStyle = accent;
  ctx.globalAlpha = 0.55;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.globalAlpha = 1;

  ctx.fillStyle = accent;
  ctx.font = '600 10px ' + fontMono;
  ctx.fillText(modeLabel, rightX + 10, pad + 17);

  ctx.fillStyle = textPrimary;
  ctx.font = '600 16px ' + fontSans;
  ctx.fillText(label.slice(0, 16), rightX, pad + 46);

  // Divider
  ctx.strokeStyle = border;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(rightX, pad + 58);
  ctx.lineTo(width - pad, pad + 58);
  ctx.stroke();

  // Local studio clock & cycle streak
  ctx.fillStyle = textMuted;
  ctx.font = '500 10px ' + fontMono;
  ctx.fillText(isZh ? '本地时间' : 'LOCAL TIME', rightX, pad + 76);

  ctx.fillStyle = textPrimary;
  ctx.font = '600 20px ' + fontMono;
  ctx.fillText(formatClock(state?.updatedAt), rightX, pad + 100);

  ctx.fillStyle = textSecondary;
  ctx.font = '500 11px ' + fontMono;
  ctx.fillText(isZh ? '轮次' : 'CYCLE', rightX, pad + 126);

  for (let i = 0; i < 4; i++) {
    const dx = rightX + 48 + i * 14;
    const dy = pad + 122;
    ctx.beginPath();
    ctx.arc(dx, dy, 4, 0, Math.PI * 2);
    if (i < ((cycle - 1) % 4) + 1) {
      ctx.fillStyle = accent;
      ctx.fill();
    } else {
      ctx.strokeStyle = track;
      ctx.lineWidth = 1.25;
      ctx.stroke();
    }
  }

  ctx.fillStyle = textMuted;
  ctx.font = '500 10px ' + fontMono;
  ctx.fillText(isZh ? '主题: focus.timer' : 'TOPIC: focus.timer', rightX, pad + 148);

  return anim < 1;
}
