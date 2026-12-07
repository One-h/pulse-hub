function clampPct(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, v));
}

function safeColor(v) {
  if (typeof v !== 'string') return null;
  const trimmed = v.trim();
  return /^[#a-zA-Z0-9(),.%_\s-]+$/.test(trimmed) ? trimmed : null;
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtGb(gb) {
  if (!Number.isFinite(gb) || gb < 0) return '0 GB';
  if (gb >= 1024) return (gb / 1024).toFixed(2) + ' TB';
  return gb >= 100 ? gb.toFixed(0) + ' GB' : gb.toFixed(1) + ' GB';
}

function parseSizeToGb(token) {
  const m = String(token || '').trim().match(/^([\d.]+)\s*([KMGTP]i?B?|[KMGTP])?$/i);
  if (!m) return null;
  const num = Number(m[1]);
  if (!Number.isFinite(num)) return null;
  const unit = (m[2] || '').toUpperCase().replace(/I?B$/, '');
  if (unit === 'T') return num * 1024;
  if (unit === 'G') return num;
  if (unit === 'M') return num / 1024;
  if (unit === 'K') return num / (1024 * 1024);
  // Raw 1K blocks from `df -k`
  return num / (1024 * 1024);
}

function parseDfStdout(stdout) {
  if (typeof stdout !== 'string' || !stdout.trim()) return null;
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return null;
  const dataLine = lines[lines.length - 1];
  const parts = dataLine.split(/\s+/);
  if (parts.length < 5) return null;
  const totalGb = parseSizeToGb(parts[1]);
  const usedGb = parseSizeToGb(parts[2]);
  const freeGb = parseSizeToGb(parts[3]);
  const pctToken = parts.find((tok) => /^\d+%$/.test(tok));
  const pctFromCol = pctToken ? Number(pctToken.replace('%', '')) : null;
  if (totalGb === null || freeGb === null) return null;
  const computedUsed = usedGb !== null ? usedGb : Math.max(0, totalGb - freeGb);
  const diskPercent =
    pctFromCol !== null && Number.isFinite(pctFromCol)
      ? clampPct(pctFromCol)
      : totalGb > 0
        ? clampPct((computedUsed / totalGb) * 100)
        : 0;
  return {
    diskPercent,
    diskTotalGb: totalGb,
    diskUsedGb: computedUsed,
    diskFreeGb: freeGb,
  };
}

function parsePmsetStdout(stdout) {
  if (typeof stdout !== 'string' || !stdout.trim()) return null;
  const pctMatch = stdout.match(/(\d{1,3})%/);
  const onAc = /AC Power/i.test(stdout);
  if (!pctMatch) {
    return {
      hasBattery: false,
      batteryPercent: null,
      powerState: onAc ? 'ac' : 'desktop',
      remaining: '',
    };
  }
  const pct = clampPct(Number(pctMatch[1]));
  const isCharging = /\bcharging\b/i.test(stdout) && !/\bdischarging\b/i.test(stdout);
  const isCharged = /\bcharged\b|\bfinishing charge\b/i.test(stdout);
  const remMatch = stdout.match(/(\d+:\d+)\s+remaining/i);
  const powerState = isCharged ? 'charged' : isCharging ? 'charging' : onAc ? 'ac' : 'discharging';
  return {
    hasBattery: true,
    batteryPercent: pct,
    powerState,
    remaining: remMatch ? remMatch[1] : '',
  };
}

export function onEvent(event, state, config, meta = {}) {
  const isZh = meta?.locale === 'zh-CN';
  const p = event && event.payload && typeof event.payload === 'object' ? event.payload : {};

  let diskPercent = typeof state?.diskPercent === 'number' ? clampPct(state.diskPercent) : 0;
  let diskTotalGb = typeof state?.diskTotalGb === 'number' ? state.diskTotalGb : 0;
  let diskUsedGb = typeof state?.diskUsedGb === 'number' ? state.diskUsedGb : 0;
  let diskFreeGb = typeof state?.diskFreeGb === 'number' ? state.diskFreeGb : 0;
  let diskAvailable = state?.diskAvailable !== false;

  let hasBattery = typeof state?.hasBattery === 'boolean' ? state.hasBattery : false;
  let batteryPercent = typeof state?.batteryPercent === 'number' ? clampPct(state.batteryPercent) : null;
  let powerState = typeof state?.powerState === 'string' ? state.powerState : 'ac';
  let remaining = typeof state?.remaining === 'string' ? state.remaining : '';

  const topic = event?.topic || '';
  if (topic === 'system.disk' || typeof p.diskPercent === 'number') {
    if (p.status === 'error') {
      if (diskTotalGb === 0) diskAvailable = false;
    } else if (typeof p.diskPercent === 'number') {
      diskPercent = clampPct(p.diskPercent);
      diskTotalGb = typeof p.diskTotalGb === 'number' ? p.diskTotalGb : diskTotalGb || 512;
      diskFreeGb =
        typeof p.diskFreeGb === 'number'
          ? p.diskFreeGb
          : Math.max(0, diskTotalGb * (1 - diskPercent / 100));
      diskUsedGb =
        typeof p.diskUsedGb === 'number' ? p.diskUsedGb : Math.max(0, diskTotalGb - diskFreeGb);
      diskAvailable = true;
    } else if (typeof p.stdout === 'string') {
      const parsed = parseDfStdout(p.stdout);
      if (parsed) {
        diskPercent = parsed.diskPercent;
        diskTotalGb = parsed.diskTotalGb;
        diskUsedGb = parsed.diskUsedGb;
        diskFreeGb = parsed.diskFreeGb;
        diskAvailable = true;
      }
    }
  }

  if (topic === 'system.power' || typeof p.batteryPercent === 'number') {
    if (p.status === 'error') {
      // Graceful fallback on Windows / Linux desktop where pmset is unavailable
      if (batteryPercent === null) {
        hasBattery = false;
        powerState = 'desktop';
        remaining = '';
      }
    } else if (typeof p.batteryPercent === 'number') {
      hasBattery = true;
      batteryPercent = clampPct(p.batteryPercent);
      powerState = typeof p.powerState === 'string' ? p.powerState : 'discharging';
      remaining = typeof p.remaining === 'string' ? p.remaining : '';
    } else if (typeof p.stdout === 'string') {
      const parsed = parsePmsetStdout(p.stdout);
      if (parsed) {
        hasBattery = parsed.hasBattery;
        batteryPercent = parsed.batteryPercent;
        powerState = parsed.powerState;
        remaining = parsed.remaining;
      }
    }
  }

  const diskWarnPct = typeof config?.diskWarnPct === 'number' ? config.diskWarnPct : 80;
  const diskDangerPct = typeof config?.diskDangerPct === 'number' ? config.diskDangerPct : 90;
  const lowBatteryPct = typeof config?.lowBatteryPct === 'number' ? config.lowBatteryPct : 20;

  let diskStatusLabel = isZh ? '空间充足' : 'Healthy';
  let statusToken = 'var(--ph-success, #34d399)';
  if (!diskAvailable) {
    diskStatusLabel = isZh ? '待检测' : 'Unavailable';
    statusToken = 'var(--ph-text-muted, #6b7280)';
  } else if (diskPercent >= diskDangerPct) {
    diskStatusLabel = isZh ? '空间告警' : 'Low Disk';
    statusToken = 'var(--ph-danger, #fb7185)';
  } else if (diskPercent >= diskWarnPct) {
    diskStatusLabel = isZh ? '空间偏紧' : 'Elevated';
    statusToken = 'var(--ph-warning, #fbbf24)';
  } else {
    statusToken = 'var(--ph-accent, #7c8cf8)';
  }

  const batteryLow =
    hasBattery && batteryPercent !== null && powerState === 'discharging' && batteryPercent <= lowBatteryPct;
  const batteryColor = !hasBattery
    ? 'var(--ph-accent, #7c8cf8)'
    : batteryLow
      ? 'var(--ph-danger, #fb7185)'
      : powerState === 'charging' || powerState === 'charged'
        ? 'var(--ph-success, #34d399)'
        : 'var(--ph-accent, #7c8cf8)';

  const powerLabel = !hasBattery
    ? isZh ? '外接电源' : 'AC Power'
    : powerState === 'charging'
      ? isZh ? '充电中' : 'Charging'
      : powerState === 'charged'
        ? isZh ? '已充满' : 'Charged'
        : powerState === 'ac'
          ? isZh ? '电源供电' : 'On AC'
          : isZh ? '电池供电' : 'On Battery';

  const powerSubline = !hasBattery
    ? isZh ? '桌面供电模式' : 'Desktop / AC Mode'
    : remaining
      ? isZh ? `预计剩余 ${remaining}` : `${remaining} remaining`
      : powerState === 'charged'
        ? isZh ? '电源已满' : 'Fully charged'
        : isZh ? '电源状态正常' : 'Power nominal';

  const overrideBg = safeColor(p.overrideBg ?? state?.overrideBg ?? config?.overrideBg);
  const overrideAccent = safeColor(p.overrideAccent ?? state?.overrideAccent ?? config?.overrideAccent);
  const overrideTrack = safeColor(p.overrideTrack ?? state?.overrideTrack ?? config?.overrideTrack);

  const bg = overrideBg || 'var(--ph-surface, #13151a)';
  const accent = overrideAccent || statusToken;
  const track = overrideTrack || 'var(--ph-border-strong, rgba(255,255,255,0.16))';
  const textPrimary = 'var(--ph-text-primary, #f3f4f6)';
  const textSecondary = 'var(--ph-text-secondary, #9ca3af)';
  const textMuted = 'var(--ph-text-muted, #6b7280)';
  const surfaceElevated = 'var(--ph-surface-elevated, #1b1e25)';
  const border = 'var(--ph-border, rgba(255,255,255,0.08))';

  const r = 48;
  const circ = 2 * Math.PI * r;
  const dashOffset = circ * (1 - diskPercent / 100);
  const battFillPct = hasBattery && batteryPercent !== null ? batteryPercent : 100;
  const battBarW = Math.round((battFillPct / 100) * 114);
  const mountLabel = typeof config?.mountPath === 'string' && config.mountPath.trim() ? config.mountPath.trim() : '/';

  const svg =
    '<svg viewBox="0 0 304 184" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg">' +
    '<rect x="0" y="0" width="304" height="184" rx="10" fill="' + bg + '" />' +
    // Left Disk Ring
    '<circle cx="78" cy="92" r="58" fill="' + surfaceElevated + '" stroke="' + border + '" stroke-width="1" />' +
    '<circle cx="78" cy="92" r="' + r + '" fill="none" stroke="' + track + '" stroke-width="9" />' +
    '<circle cx="78" cy="92" r="' + r + '" fill="none" stroke="' + accent + '" stroke-width="9" stroke-linecap="round" ' +
    'stroke-dasharray="' + circ.toFixed(2) + '" stroke-dashoffset="' + dashOffset.toFixed(2) + '" ' +
    'transform="rotate(-90 78 92)" style="transition: stroke-dashoffset 280ms ease, stroke 180ms ease;" />' +
    '<circle cx="78" cy="92" r="35" fill="none" stroke="' + border + '" stroke-dasharray="2 4" stroke-width="1" />' +
    '<text x="78" y="88" text-anchor="middle" dominant-baseline="central" fill="' + textPrimary + '" font-size="20" font-weight="700" style="font-family: var(--ph-font-mono)">' +
    (diskAvailable ? diskPercent.toFixed(0) + '%' : '--') +
    '</text>' +
    '<text x="78" y="109" text-anchor="middle" fill="' + textMuted + '" font-size="9" font-weight="600" letter-spacing="0.06em" style="font-family: var(--ph-font-mono)">' +
    escapeXml(isZh ? '磁盘 ' + mountLabel : 'DISK ' + mountLabel) +
    '</text>' +
    // Right Top: Disk status pill + free/total stats
    '<rect x="156" y="18" width="96" height="20" rx="10" fill="' + surfaceElevated + '" stroke="' + accent + '" stroke-opacity="0.55" stroke-width="1" />' +
    '<circle cx="168" cy="28" r="3.5" fill="' + accent + '" />' +
    '<text x="177" y="31.5" fill="' + accent + '" font-size="10" font-weight="600" style="font-family: var(--ph-font-mono)">' +
    escapeXml(diskStatusLabel) +
    '</text>' +
    '<text x="156" y="62" fill="' + textPrimary + '" font-size="18" font-weight="700" style="font-family: var(--ph-font-mono)">' +
    escapeXml(diskAvailable ? fmtGb(diskFreeGb) : '--') +
    '</text>' +
    '<text x="156" y="79" fill="' + textSecondary + '" font-size="10.5" style="font-family: var(--ph-font-mono)">' +
    escapeXml(
      diskAvailable
        ? isZh
          ? '剩余可用 · 共 ' + fmtGb(diskTotalGb)
          : 'free of ' + fmtGb(diskTotalGb)
        : isZh
          ? '等待磁盘采样'
          : 'Waiting for disk info',
    ) +
    '</text>' +
    '<line x1="156" y1="96" x2="286" y2="96" stroke="' + border + '" stroke-width="1" />' +
    // Right Bottom: Battery / Power gauge
    '<text x="156" y="116" fill="' + textSecondary + '" font-size="10" font-weight="600" style="font-family: var(--ph-font-mono)">' +
    escapeXml(powerLabel) +
    '</text>' +
    '<text x="286" y="116" text-anchor="end" fill="' + batteryColor + '" font-size="12" font-weight="700" style="font-family: var(--ph-font-mono)">' +
    escapeXml(hasBattery && batteryPercent !== null ? batteryPercent.toFixed(0) + '%' : 'AC') +
    '</text>' +
    // Vector Battery Shell + Fill
    '<rect x="156" y="126" width="122" height="16" rx="4" fill="' + surfaceElevated + '" stroke="' + border + '" stroke-width="1.2" />' +
    '<rect x="280" y="130" width="4" height="8" rx="1.5" fill="' + textMuted + '" />' +
    '<rect x="160" y="130" width="' + Math.max(6, battBarW) + '" height="8" rx="2.5" fill="' + batteryColor + '" style="transition: width 260ms ease;" />' +
    '<text x="156" y="160" fill="' + textMuted + '" font-size="10" style="font-family: var(--ph-font-mono)">' +
    escapeXml(powerSubline) +
    '</text>' +
    '</svg>';

  return {
    diskPercent,
    diskTotalGb,
    diskUsedGb,
    diskFreeGb,
    diskAvailable,
    hasBattery,
    batteryPercent,
    powerState,
    remaining,
    overrideBg,
    overrideAccent,
    overrideTrack,
    svg,
    updatedAt: event.ts || Date.now(),
  };
}

export function toContext(state = {}, config = {}) {
  return {
    mountPath: config?.mountPath || '/',
    diskPercent: state?.diskPercent ?? 0,
    diskFreeGb: state?.diskFreeGb ?? 0,
    diskTotalGb: state?.diskTotalGb ?? 0,
    hasBattery: Boolean(state?.hasBattery),
    batteryPercent: state?.batteryPercent ?? null,
    powerState: state?.powerState || 'ac',
    remaining: state?.remaining || '',
  };
}
