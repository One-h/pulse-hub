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

const DEFAULT_SPRINT_TASKS_BY_DAY = {
  '4': [
    { id: 't-4-1', text: '架构评审与契约冻结', done: true },
    { id: 't-4-2', text: 'Schema 导出校验', done: true },
  ],
  '6': [
    { id: 't-6-1', text: '桌面组件联调与体验验收', done: true },
    { id: 't-6-2', text: '多主题配色一致性检查', done: false },
    { id: 't-6-3', text: '重要操作二次确认流程', done: false },
  ],
  '8': [{ id: 't-8-1', text: '跨平台 CI 回归检查', done: false }],
};

export function toContext(state = {}, config = {}) {
  const sprintLabel =
    typeof state?.sprintLabel === 'string' && state.sprintLabel.trim()
      ? state.sprintLabel.trim()
      : typeof config?.sprintLabel === 'string' && config.sprintLabel.trim()
        ? config.sprintLabel.trim()
        : 'SPRINT W49';
  const selectedDay = Number.isInteger(state?.selectedDay) ? state.selectedDay : 6;
  const showDone =
    typeof state?.showDone === 'boolean' ? state.showDone : config?.showDone !== false;
  const sourceMap =
    state?.tasksByDay && typeof state.tasksByDay === 'object' && !Array.isArray(state.tasksByDay)
      ? state.tasksByDay
      : DEFAULT_SPRINT_TASKS_BY_DAY;
  const scheduleByDay = {};
  let total = 0;
  let done = 0;
  for (const [dayKey, list] of Object.entries(sourceMap)) {
    if (!Array.isArray(list)) continue;
    const normalized = list
      .filter((t) => t && typeof t === 'object')
      .map((t) => ({
        id: String(t.id || ''),
        text: String(t.text || ''),
        done: Boolean(t.done),
      }));
    for (const task of normalized) {
      total += 1;
      if (task.done) done += 1;
    }
    scheduleByDay[dayKey] = normalized;
  }
  const selectedDayTasks = scheduleByDay[String(selectedDay)] || [];
  return {
    sprintLabel,
    selectedDay,
    showDone,
    focusLabel:
      typeof state?.focusLabel === 'string' && state.focusLabel.trim()
        ? state.focusLabel.trim()
        : 'Deep Work',
    pulseStatus:
      typeof state?.pulseStatus === 'string' && state.pulseStatus.trim()
        ? state.pulseStatus.trim()
        : 'ready',
    progress: {
      total,
      done,
      remaining: Math.max(0, total - done),
    },
    selectedDayTasks,
    scheduleByDay,
  };
}
