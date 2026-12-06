function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

export function onEvent(event, state, config) {
  const p = event && event.payload && typeof event.payload === 'object' ? event.payload : {};
  const defaultFocusMin =
    typeof config?.focusMinutes === 'number' && config.focusMinutes > 0
      ? config.focusMinutes
      : 25;

  const totalSec =
    typeof p.totalSec === 'number' && p.totalSec > 0
      ? Math.round(p.totalSec)
      : typeof p.totalMin === 'number' && p.totalMin > 0
        ? Math.round(p.totalMin * 60)
        : typeof state?.totalSec === 'number' && state.totalSec > 0
          ? state.totalSec
          : defaultFocusMin * 60;

  let remainingSec = totalSec;
  if (typeof p.remainingSec === 'number') {
    remainingSec = Math.max(0, Math.round(p.remainingSec));
  } else if (typeof p.remainingMin === 'number') {
    remainingSec = Math.max(0, Math.round(p.remainingMin * 60));
  } else if (typeof p.value === 'number' && event.topic === 'system.pulse') {
    const ratio = clamp01(p.value / 100);
    remainingSec = Math.round(totalSec * (1 - ratio));
  } else if (typeof state?.remainingSec === 'number') {
    remainingSec = state.remainingSec;
  }

  const progress =
    typeof p.progress === 'number'
      ? clamp01(p.progress)
      : totalSec > 0
        ? clamp01((totalSec - remainingSec) / totalSec)
        : 0;

  const mode =
    typeof p.mode === 'string' && p.mode.trim()
      ? p.mode.trim().toLowerCase()
      : remainingSec === 0
        ? 'done'
        : state?.mode || 'focus';

  const label =
    typeof p.label === 'string' && p.label.trim()
      ? p.label.trim()
      : mode === 'break'
        ? 'Rest & Recharge'
        : mode === 'paused'
          ? 'Session Paused'
          : 'Deep Work';

  const cycle =
    typeof p.cycle === 'number' && p.cycle > 0
      ? Math.round(p.cycle)
      : typeof state?.cycle === 'number'
        ? state.cycle
        : 1;

  return {
    mode,
    label,
    totalSec,
    remainingSec,
    progress,
    cycle,
    overrideBg: p.overrideBg ?? state?.overrideBg ?? config?.overrideBg ?? null,
    overrideAccent: p.overrideAccent ?? state?.overrideAccent ?? config?.overrideAccent ?? null,
    overrideTrack: p.overrideTrack ?? state?.overrideTrack ?? null,
    overrideText: p.overrideText ?? state?.overrideText ?? null,
    updatedAt: event.ts || Date.now(),
  };
}
