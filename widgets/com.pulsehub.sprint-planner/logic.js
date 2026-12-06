export function onEvent(event, state, config) {
  const sprintLabel =
    typeof config?.sprintLabel === 'string' && config.sprintLabel.trim()
      ? config.sprintLabel.trim()
      : state?.sprintLabel || 'SPRINT W49';
  const showDone =
    typeof config?.showDone === 'boolean' ? config.showDone : state?.showDone ?? true;

  const payload =
    event?.payload && typeof event.payload === 'object' ? event.payload : {};
  let pulseStatus = state?.pulseStatus || 'ready';
  let focusLabel = state?.focusLabel || 'Deep Work';

  if (event?.topic === 'focus.timer') {
    const mode = typeof payload.mode === 'string' ? payload.mode : 'focus';
    focusLabel =
      typeof payload.label === 'string'
        ? payload.label
        : mode === 'break'
          ? 'Short Break'
          : 'Deep Work';
    pulseStatus = mode;
  } else if (event?.topic === 'system.pulse') {
    const val = Number(payload.cpuPercent ?? payload.value);
    if (Number.isFinite(val)) {
      pulseStatus = val >= 80 ? 'high load' : `cpu ${val.toFixed(0)}%`;
    }
  }

  return {
    ...state,
    sprintLabel,
    showDone,
    pulseStatus,
    focusLabel,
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
    { id: 't-6-1', text: '隔离 HTML 沙箱联调', done: true },
    { id: 't-6-2', text: 'Design Tokens 主题同步', done: false },
    { id: 't-6-3', text: 'Action postMessage 确认流', done: false },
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
