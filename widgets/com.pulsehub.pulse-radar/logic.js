export function onEvent(event, state) {
  const history = Array.isArray(state.history) ? state.history.slice(-24) : [];
  const val =
    typeof event.payload?.cpuPercent === 'number'
      ? event.payload.cpuPercent
      : typeof event.payload?.value === 'number'
        ? event.payload.value
        : 0;
  history.push(val);
  return {
    title: event.topic === 'system.pulse' ? 'LOCAL CPU · NATIVE' : event.topic,
    value: val,
    status: event.payload?.status || (val >= 80 ? 'error' : 'ok'),
    history,
    updatedAt: event.ts,
  };
}
