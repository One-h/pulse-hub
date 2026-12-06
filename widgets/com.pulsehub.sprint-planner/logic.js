const FOCUS_ALIASES = {
  'deep work': ['深度专注', 'Deep Work'],
  '深度专注': ['深度专注', 'Deep Work'],
  'short break': ['短休放松', 'Short Break'],
  '短休放松': ['短休放松', 'Short Break'],
  'rest & recharge': ['休息充能', 'Rest & Recharge'],
  '休息充能': ['休息充能', 'Rest & Recharge'],
};

function formatFocusLabel(raw, isZh) {
  if (typeof raw !== 'string' || !raw.trim()) return isZh ? '深度专注' : 'Deep Work';
  const pair = FOCUS_ALIASES[raw.trim().toLowerCase()];
  return pair ? (isZh ? pair[0] : pair[1]) : raw.trim();
}

function formatPulseStatus(raw, isZh) {
  const s = typeof raw === 'string' && raw.trim() ? raw.trim() : 'ready';
  if (!isZh) {
    if (s === '就绪') return 'ready';
    if (s === '专注中') return 'focus';
    if (s === '休息中') return 'break';
    if (s === '高负载') return 'high load';
    if (s.startsWith('CPU ')) return 'cpu ' + s.slice(4);
    return s;
  }
  if (s === 'ready') return '就绪';
  if (s === 'focus') return '专注中';
  if (s === 'break') return '休息中';
  if (s === 'high load') return '高负载';
  if (s.toLowerCase().startsWith('cpu ')) return 'CPU ' + s.slice(4);
  return s;
}

export function onEvent(event, state, config, meta = {}) {
  const isZh = meta?.locale === 'zh-CN';
  const sprintLabel =
    typeof config?.sprintLabel === 'string' && config.sprintLabel.trim()
      ? config.sprintLabel.trim()
      : state?.sprintLabel || 'SPRINT W49';
  const showDone =
    typeof config?.showDone === 'boolean' ? config.showDone : state?.showDone ?? true;

  const payload =
    event?.payload && typeof event.payload === 'object' ? event.payload : {};
  let rawPulseStatus = state?.pulseStatusRaw || state?.pulseStatus || 'ready';
  let rawFocusLabel = state?.focusLabelRaw || state?.focusLabel || 'Deep Work';

  if (event?.source !== 'ui:config' && event?.source !== 'ui:locale') {
    if (event?.topic === 'focus.timer') {
      const mode = typeof payload.mode === 'string' ? payload.mode : 'focus';
      rawFocusLabel =
        typeof payload.label === 'string'
          ? payload.label
          : mode === 'break'
            ? 'Short Break'
            : 'Deep Work';
      rawPulseStatus = mode;
    } else if (event?.topic === 'system.pulse') {
      const val = Number(payload.cpuPercent ?? payload.value);
      if (Number.isFinite(val)) {
        rawPulseStatus = val >= 80 ? 'high load' : `cpu ${val.toFixed(0)}%`;
      }
    }
  }

  return {
    ...state,
    sprintLabel,
    showDone,
    pulseStatusRaw: rawPulseStatus,
    focusLabelRaw: rawFocusLabel,
    pulseStatus: formatPulseStatus(rawPulseStatus, isZh),
    focusLabel: formatFocusLabel(rawFocusLabel, isZh),
    selectedDay: typeof state?.selectedDay === 'number' ? state.selectedDay : 6,
    overrideBg: config?.overrideBg || state?.overrideBg || '',
    overrideAccent: config?.overrideAccent || state?.overrideAccent || '',
  };
}
