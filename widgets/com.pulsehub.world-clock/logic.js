const ZONE_LABELS = {
  'America/Los_Angeles': { zh: '美西 (旧金山)', en: 'US West (SF)' },
  'America/New_York': { zh: '美东 (纽约)', en: 'US East (NYC)' },
  'Europe/London': { zh: '伦敦 (UK)', en: 'London (UK)' },
  'Europe/Berlin': { zh: '柏林 (CET)', en: 'Berlin (CET)' },
  'Asia/Tokyo': { zh: '东京 (JST)', en: 'Tokyo (JST)' },
  'Asia/Singapore': { zh: '新加坡 (SGT)', en: 'Singapore (SGT)' },
  'Asia/Shanghai': { zh: '北京 / 上海', en: 'Shanghai (CST)' },
  UTC: { zh: 'UTC 标准时间', en: 'UTC' },
};

function formatClockInZone(date, timeZone, use24Hour) {
  try {
    // Use a single en-US h23 formatter with formatToParts instead of 3 separate
    // Intl.DateTimeFormat instances (2 locales) so cold worker execution stays well
    // within the 50ms sandbox budget on slower CI hosts.
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);

    let weekday = '';
    let month = '';
    let day = '';
    let hourStr = '00';
    let minuteStr = '00';
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (part.type === 'weekday') weekday = part.value;
      else if (part.type === 'month') month = part.value;
      else if (part.type === 'day') day = part.value;
      else if (part.type === 'hour') hourStr = part.value;
      else if (part.type === 'minute') minuteStr = part.value;
    }

    const hourNum = (Number(hourStr) || 0) % 24;
    let time;
    if (use24Hour) {
      time = String(hourNum).padStart(2, '0') + ':' + minuteStr;
    } else {
      const h12 = hourNum % 12 || 12;
      const suffix = hourNum >= 12 ? 'pm' : 'am';
      time = String(h12).padStart(2, '0') + ':' + minuteStr + ' ' + suffix;
    }

    return {
      ok: true,
      time,
      day: weekday && month && day ? `${weekday}, ${month} ${day}` : '',
      hour: hourNum,
    };
  } catch {
    return { ok: false, time: '--:--', day: '', hour: 12 };
  }
}

function zoneDisplayName(zone, isZh) {
  const known = ZONE_LABELS[zone];
  if (known) return isZh ? known.zh : known.en;
  const parts = String(zone).split('/');
  return parts[parts.length - 1].replace(/_/g, ' ');
}

function formatCountdown(nowMs, targetIso, isZh) {
  const targetMs = Date.parse(String(targetIso || ''));
  if (!Number.isFinite(targetMs)) {
    return { text: '--', tone: 'muted', hint: isZh ? '请在设置填写 ISO 时间' : 'Set ISO time in settings' };
  }
  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) {
    return {
      text: isZh ? '已到达' : 'Reached',
      tone: 'success',
      hint: new Date(targetMs).toISOString().slice(0, 16).replace('T', ' ') + 'Z',
    };
  }
  const totalMin = Math.floor(diffMs / 60000);
  const days = Math.floor(totalMin / (60 * 24));
  const hours = Math.floor((totalMin % (60 * 24)) / 60);
  const mins = totalMin % 60;
  const text =
    days > 0
      ? isZh ? `${days}天 ${hours}时` : `${days}d ${hours}h`
      : isZh ? `${hours}时 ${mins}分` : `${hours}h ${mins}m`;
  return {
    text,
    tone: days <= 3 ? 'warning' : 'accent',
    hint: new Date(targetMs).toISOString().slice(0, 10) + ' UTC',
  };
}

export function onEvent(event, state, config, meta = {}) {
  const isZh = meta?.locale === 'zh-CN';
  const p = event && event.payload && typeof event.payload === 'object' ? event.payload : {};

  const nowMs =
    typeof p.nowMs === 'number' && Number.isFinite(p.nowMs)
      ? p.nowMs
      : typeof event?.ts === 'number' && event.ts > 0
        ? event.ts
        : Date.now();
  const nowDate = new Date(nowMs);
  const use24Hour = config?.use24Hour !== false;
  const rawZones =
    typeof config?.zones === 'string' && config.zones.trim()
      ? config.zones
      : 'America/Los_Angeles,America/New_York,Europe/London,Asia/Tokyo';
  const zones = rawZones
    .split(',')
    .map((z) => z.trim())
    .filter(Boolean)
    .slice(0, 6);

  const milestoneLabel =
    typeof config?.milestoneLabel === 'string' && config.milestoneLabel.trim()
      ? config.milestoneLabel.trim()
      : isZh
        ? '发版窗口'
        : 'Release Window';
  const milestoneIso =
    typeof config?.milestoneIso === 'string' && config.milestoneIso.trim()
      ? config.milestoneIso.trim()
      : '2026-12-31T16:00:00Z';

  const overrides = {
    overrideBg: p.overrideBg ?? state?.overrideBg ?? config?.overrideBg ?? null,
    overrideAccent: p.overrideAccent ?? state?.overrideAccent ?? config?.overrideAccent ?? null,
    overrideBorder: p.overrideBorder ?? state?.overrideBorder ?? config?.overrideBorder ?? null,
    overrideText: p.overrideText ?? state?.overrideText ?? config?.overrideText ?? null,
  };

  const localTimeStr =
    String(nowDate.getHours()).padStart(2, '0') +
    ':' +
    String(nowDate.getMinutes()).padStart(2, '0');
  const utcTimeStr =
    String(nowDate.getUTCHours()).padStart(2, '0') +
    ':' +
    String(nowDate.getUTCMinutes()).padStart(2, '0');
  const utcIsoCompact = nowDate.toISOString().slice(0, 16) + 'Z';
  const countdown = formatCountdown(nowMs, milestoneIso, isZh);

  const zoneRows = zones.map((zone) => {
    const info = formatClockInZone(nowDate, zone, use24Hour);
    const inWorkHours = info.ok && info.hour >= 9 && info.hour < 18;
    return {
      zone,
      label: zoneDisplayName(zone, isZh),
      time: info.time,
      day: info.day,
      inWorkHours,
      ok: info.ok,
    };
  });

  const blocks = [
    {
      type: 'grid',
      id: 'clock-hero-grid',
      columns: 3,
      gap: 'sm',
      children: [
        {
          type: 'kpi',
          id: 'clock-local-kpi',
          label: isZh ? '本地时间' : 'LOCAL',
          value: localTimeStr,
          tone: 'accent',
          hint: isZh ? '本机时区' : 'Host local',
        },
        {
          type: 'kpi',
          id: 'clock-utc-kpi',
          label: 'UTC',
          value: utcTimeStr,
          tone: 'success',
          hint: utcIsoCompact.slice(5, 10),
        },
        {
          type: 'kpi',
          id: 'clock-countdown-kpi',
          label: milestoneLabel.slice(0, 14),
          value: countdown.text,
          tone: countdown.tone,
          hint: countdown.hint,
        },
      ],
    },
    {
      type: 'table',
      id: 'clock-zones-table',
      compact: true,
      columns: [
        { key: 'city', label: isZh ? '协作地区' : 'Region', align: 'left' },
        { key: 'time', label: isZh ? '当前时间' : 'Time', align: 'right' },
        { key: 'slot', label: isZh ? '时段' : 'Status', align: 'right' },
      ],
      rows: zoneRows.map((row) => ({
        city: row.label,
        time: row.time,
        slot: {
          text: !row.ok
            ? isZh ? '无效时区' : 'Invalid'
            : row.inWorkHours
              ? isZh ? '办公时段' : 'Working'
              : isZh ? '非办公' : 'Off-hours',
          tone: !row.ok ? 'danger' : row.inWorkHours ? 'success' : 'muted',
          badge: true,
        },
      })),
    },
  ];

  return {
    title: isZh ? '多时区与倒计时' : 'World Clock',
    subtitle: `UTC ${utcIsoCompact}`,
    badge: `UTC ${utcTimeStr}`,
    badgeTone: 'accent',
    nowMs,
    utcIsoCompact,
    countdownText: countdown.text,
    zones: zoneRows,
    blocks,
    footer: `${milestoneLabel} · ${countdown.text}`,
    ...overrides,
  };
}

export function toContext(state = {}, config = {}) {
  return {
    utcIso: state?.utcIsoCompact || '',
    milestoneLabel: config?.milestoneLabel || 'Release Window',
    milestoneIso: config?.milestoneIso || '',
    countdown: state?.countdownText || '',
    zones: Array.isArray(state?.zones) ? state.zones : [],
  };
}
