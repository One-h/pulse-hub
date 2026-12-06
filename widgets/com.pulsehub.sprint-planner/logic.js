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
