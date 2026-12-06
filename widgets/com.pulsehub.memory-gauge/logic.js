function clampPct(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, v));
}

function safeColor(v) {
  if (typeof v !== 'string') return null;
  const trimmed = v.trim();
  return /^[#a-zA-Z0-9(),.%_\s-]+$/.test(trimmed) ? trimmed : null;
}

function fmtGb(mb) {
  return (Math.max(0, mb) / 1024).toFixed(1) + ' GB';
}

export function onEvent(event, state, config, meta = {}) {
  const isZh = meta?.locale === 'zh-CN';
  const p = event && event.payload && typeof event.payload === 'object' ? event.payload : {};
  const totalMb =
    typeof p.memoryTotalMb === 'number' && p.memoryTotalMb > 0
      ? p.memoryTotalMb
      : typeof state?.memoryTotalMb === 'number' && state.memoryTotalMb > 0
        ? state.memoryTotalMb
        : 16384;
  const usedMb =
    typeof p.memoryUsedMb === 'number'
      ? Math.max(0, p.memoryUsedMb)
      : typeof p.memoryPercent === 'number'
        ? Math.round((clampPct(p.memoryPercent) / 100) * totalMb)
        : typeof state?.memoryUsedMb === 'number'
          ? Math.max(0, state.memoryUsedMb)
          : 0;
  const memPct =
    typeof p.memoryPercent === 'number'
      ? clampPct(p.memoryPercent)
      : typeof p.memoryUsedMb === 'number'
        ? clampPct((usedMb / totalMb) * 100)
        : typeof state?.memoryPercent === 'number'
          ? clampPct(state.memoryPercent)
          : clampPct((usedMb / totalMb) * 100);
  const cpuRaw =
    typeof p.cpuPercent === 'number'
      ? p.cpuPercent
      : typeof p.value === 'number'
        ? p.value
        : state?.cpuPercent;
  const cpuPct = clampPct(cpuRaw);
  const freeMb = Math.max(0, totalMb - usedMb);

  const warnThreshold =
    typeof config?.warnThreshold === 'number' ? config.warnThreshold : 75;
  const dangerThreshold =
    typeof config?.dangerThreshold === 'number' ? config.dangerThreshold : 90;

  let pressure = isZh ? '负载正常' : 'Nominal';
  let statusToken = 'var(--ph-accent, #7c8cf8)';
  if (memPct >= dangerThreshold) {
    pressure = isZh ? '内存告警' : 'Critical';
    statusToken = 'var(--ph-danger, #fb7185)';
  } else if (memPct >= warnThreshold) {
    pressure = isZh ? '偏高预警' : 'Elevated';
    statusToken = 'var(--ph-warning, #fbbf24)';
  } else if (memPct > 0 && memPct < 55) {
    statusToken = 'var(--ph-success, #34d399)';
  }

  const overrideBg = safeColor(p.overrideBg ?? state?.overrideBg ?? config?.overrideBg);
  const overrideAccent = safeColor(
    p.overrideAccent ?? state?.overrideAccent ?? config?.overrideAccent,
  );
  const overrideTrack = safeColor(p.overrideTrack ?? state?.overrideTrack);

  const bg = overrideBg || 'var(--ph-surface, #13151a)';
  const accent = overrideAccent || statusToken;
  const track = overrideTrack || 'var(--ph-border-strong, rgba(255,255,255,0.16))';
  const textPrimary = 'var(--ph-text-primary, #f3f4f6)';
  const textSecondary = 'var(--ph-text-secondary, #9ca3af)';
  const textMuted = 'var(--ph-text-muted, #6b7280)';
  const surfaceElevated = 'var(--ph-surface-elevated, #1b1e25)';
  const border = 'var(--ph-border, rgba(255,255,255,0.08))';

  const r = 52;
  const circ = 2 * Math.PI * r;
  const dashOffset = circ * (1 - memPct / 100);
  const cpuBarW = Math.round((cpuPct / 100) * 112);

  const svg =
    '<svg viewBox="0 0 284 184" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg">' +
    '<rect x="0" y="0" width="284" height="184" rx="10" fill="' + bg + '" />' +
    '<circle cx="76" cy="92" r="62" fill="' + surfaceElevated + '" stroke="' + border + '" stroke-width="1" />' +
    '<circle cx="76" cy="92" r="' + r + '" fill="none" stroke="' + track + '" stroke-width="9" />' +
    '<circle cx="76" cy="92" r="' + r + '" fill="none" stroke="' + accent + '" stroke-width="9" stroke-linecap="round" ' +
    'stroke-dasharray="' + circ.toFixed(2) + '" stroke-dashoffset="' + dashOffset.toFixed(2) + '" ' +
    'transform="rotate(-90 76 92)" style="transition: stroke-dashoffset 280ms ease, stroke 180ms ease;" />' +
    '<circle cx="76" cy="92" r="39" fill="none" stroke="' + border + '" stroke-dasharray="2 4" stroke-width="1" />' +
    '<text x="76" y="90" text-anchor="middle" dominant-baseline="central" fill="' + textPrimary + '" font-size="21" font-weight="700" style="font-family: var(--ph-font-mono)">' + memPct.toFixed(0) + '%</text>' +
    '<text x="76" y="110" text-anchor="middle" fill="' + textMuted + '" font-size="9" font-weight="600" letter-spacing="0.08em" style="font-family: var(--ph-font-mono)">' + (isZh ? '内存占用' : 'MEMORY') + '</text>' +
    '<rect x="154" y="20" width="88" height="20" rx="10" fill="' + surfaceElevated + '" stroke="' + accent + '" stroke-opacity="0.55" stroke-width="1" />' +
    '<circle cx="166" cy="30" r="3.5" fill="' + accent + '" />' +
    '<text x="175" y="33.5" fill="' + accent + '" font-size="10" font-weight="600" style="font-family: var(--ph-font-mono)">' + pressure + '</text>' +
    '<text x="154" y="68" fill="' + textPrimary + '" font-size="19" font-weight="700" style="font-family: var(--ph-font-mono)">' + fmtGb(usedMb) + '</text>' +
    '<text x="154" y="86" fill="' + textSecondary + '" font-size="11" style="font-family: var(--ph-font-mono)">' + (isZh ? '总容量 ' + fmtGb(totalMb) : 'of ' + fmtGb(totalMb) + ' total') + '</text>' +
    '<text x="154" y="106" fill="' + textMuted + '" font-size="11" style="font-family: var(--ph-font-mono)">' + (isZh ? '可用: ' : 'Free: ') + fmtGb(freeMb) + '</text>' +
    '<line x1="154" y1="120" x2="268" y2="120" stroke="' + border + '" stroke-width="1" />' +
    '<text x="154" y="138" fill="' + textSecondary + '" font-size="10" style="font-family: var(--ph-font-mono)">' + (isZh ? 'CPU 协同负载' : 'CPU CO-LOAD') + '</text>' +
    '<text x="268" y="138" text-anchor="end" fill="' + textPrimary + '" font-size="10" font-weight="600" style="font-family: var(--ph-font-mono)">' + cpuPct.toFixed(1) + '%</text>' +
    '<rect x="154" y="146" width="114" height="7" rx="3.5" fill="' + surfaceElevated + '" stroke="' + border + '" stroke-width="1" />' +
    '<rect x="155" y="147" width="' + Math.max(4, cpuBarW) + '" height="5" rx="2.5" fill="var(--ph-accent, #7c8cf8)" style="transition: width 260ms ease;" />' +
    '</svg>';

  return {
    memoryPercent: memPct,
    memoryUsedMb: usedMb,
    memoryTotalMb: totalMb,
    cpuPercent: cpuPct,
    pressure,
    overrideBg,
    overrideAccent,
    overrideTrack,
    svg,
    updatedAt: event.ts || Date.now(),
  };
}
