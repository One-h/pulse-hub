export function onEvent(event, state, config = {}, meta = {}) {
  const isZh = typeof meta?.locale === 'string' && meta.locale.toLowerCase().startsWith('zh');
  const history = Array.isArray(state.history) ? state.history.slice(-24) : [];
  const val =
    typeof event.payload?.cpuPercent === 'number'
      ? event.payload.cpuPercent
      : typeof event.payload?.value === 'number'
        ? event.payload.value
        : typeof state.value === 'number'
          ? state.value
          : 0;
  if ((event.source !== 'ui:config' && event.source !== 'ui:locale') || history.length === 0) {
    history.push(val);
  }
  const warnThreshold =
    typeof config.warnThreshold === 'number' && Number.isFinite(config.warnThreshold)
      ? config.warnThreshold
      : 80;
  const showGrid = config.showGrid !== false;
  const customLabel =
    typeof config.label === 'string' && config.label.trim().length > 0
      ? config.label.trim()
      : null;
  const isAlert = val >= warnThreshold || event.payload?.status === 'error';
  const defaultTitle = isZh ? '本机 CPU · 原生' : 'LOCAL CPU · NATIVE';

  return {
    title: customLabel || (event.topic === 'system.pulse' ? defaultTitle : event.topic),
    value: val,
    status: isAlert ? 'error' : 'ok',
    warnThreshold,
    showGrid,
    history,
    updatedAt: event.ts,
  };
}
