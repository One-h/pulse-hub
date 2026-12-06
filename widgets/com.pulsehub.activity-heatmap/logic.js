const SEED_CPU = [
  18, 24, 31, 46, 62, 74, 58,
  36, 44, 68, 82, 79, 52, 41,
  29, 48, 65, 86, 91, 72, 60,
  34, 42, 57, 69, 63, 45, 33
];

const SEED_MEM = [
  44, 46, 49, 53, 58, 63, 61,
  55, 57, 64, 71, 74, 69, 66,
  62, 65, 70, 76, 81, 78, 73,
  68, 67, 71, 74, 72, 69, 66
];

const SEED_FOCUS = [
  25, 45, 72, 88, 92, 85, 60,
  30, 58, 84, 95, 90, 48, 42,
  50, 76, 89, 94, 86, 74, 55,
  40, 62, 80, 91, 78, 52, 38
];

function formatBucketTime(idx) {
  const startMin = 9 * 60 + idx * 30;
  const hh = String(Math.floor(startMin / 60) % 24).padStart(2, '0');
  const mm = String(startMin % 60).padStart(2, '0');
  return hh + ':' + mm;
}

function buildBaselineBuckets() {
  const days = ['Mon', 'Tue', 'Wed', 'Thu'];
  const list = [];
  for (let i = 0; i < 28; i++) {
    list.push({
      index: i,
      day: days[Math.floor(i / 7)],
      timeLabel: formatBucketTime(i),
      cpu: SEED_CPU[i],
      memory: SEED_MEM[i],
      focus: SEED_FOCUS[i],
    });
  }
  return list;
}

function clampPct(v, fallback) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.round(Math.min(100, Math.max(0, v)) * 10) / 10;
}

export function onEvent(event, state = {}, config = {}, meta = {}) {
  const isZh = meta?.locale === 'zh-CN';
  const prevBuckets =
    Array.isArray(state?.buckets) && state.buckets.length === 28
      ? state.buckets.map((b, i) => ({
          index: i,
          day: typeof b?.day === 'string' ? b.day : 'Today',
          timeLabel: typeof b?.timeLabel === 'string' ? b.timeLabel : formatBucketTime(i),
          cpu: clampPct(b?.cpu, SEED_CPU[i]),
          memory: clampPct(b?.memory, SEED_MEM[i]),
          focus: clampPct(b?.focus, SEED_FOCUS[i]),
        }))
      : buildBaselineBuckets();

  const payload =
    event?.payload && typeof event.payload === 'object' ? event.payload : {};

  if (event?.source !== 'ui:config' && event?.source !== 'ui:locale') {
    const last = prevBuckets[prevBuckets.length - 1];
    const nextCpu =
      typeof payload.cpuPercent === 'number'
        ? clampPct(payload.cpuPercent, last.cpu)
        : typeof payload.value === 'number'
          ? clampPct(payload.value, last.cpu)
          : last.cpu;
    const nextMem =
      typeof payload.memoryPercent === 'number'
        ? clampPct(payload.memoryPercent, last.memory)
        : last.memory;
    const nextFocus =
      event?.topic === 'focus.timer'
        ? payload.mode === 'break'
          ? 34
          : 90
        : last.focus;

    const d = typeof event?.ts === 'number' && event.ts > 0 ? new Date(event.ts) : null;
    const liveLabel = d
      ? String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
      : last.timeLabel;

    prevBuckets[prevBuckets.length - 1] = {
      ...last,
      timeLabel: liveLabel,
      cpu: nextCpu,
      memory: nextMem,
      focus: nextFocus,
    };
  }

  const rawTitle = typeof config.title === 'string' ? config.title.trim() : '';
  const title =
    rawTitle && rawTitle !== 'ACTIVITY HEATMAP'
      ? rawTitle
      : isZh
        ? '活动热力图'
        : 'ACTIVITY HEATMAP';
  const defaultSeries =
    config.defaultSeries === 'memory' || config.defaultSeries === 'focus'
      ? config.defaultSeries
      : 'cpu';

  return {
    title,
    defaultSeries,
    showGrid: config.showGrid !== false,
    buckets: prevBuckets,
    overrideBg: config.overrideBg || state?.overrideBg || '',
    overrideAccent: config.overrideAccent || state?.overrideAccent || '',
    updatedAt: event?.ts || Date.now(),
  };
}
