export function onEvent(event, state, config = {}) {
  const p = event.payload || {};
  const isNative = typeof p.memoryTotalMb === 'number';
  const customTitle =
    typeof config.serviceTitle === 'string' && config.serviceTitle.trim().length > 0
      ? config.serviceTitle.trim()
      : null;
  const showCores = config.showCores !== false;
  const nextCount = event.source === 'ui:config' ? state.count || 1 : (state.count || 0) + 1;

  return {
    title: customTitle || (isNative ? 'Host System' : p.service || 'Local Bus'),
    badge: p.status || state.badge || 'healthy',
    metrics: isNative
      ? [
          {
            label: 'CPU',
            value: showCores
              ? (p.cpuPercent ?? 0) + '% (' + (p.cpuCores ?? '-') + ' cores)'
              : (p.cpuPercent ?? 0) + '%',
          },
          { label: 'Memory', value: (p.memoryUsedMb ?? 0) + ' / ' + (p.memoryTotalMb ?? 0) + ' MB' },
          { label: 'Mem Usage', value: (p.memoryPercent ?? 0) + '%' },
        ]
      : [
          { label: 'Topic', value: event.topic },
          { label: 'Latency', value: (p.latencyMs ?? 12) + 'ms' },
          { label: 'Events', value: String(nextCount) },
        ],
    count: nextCount,
  };
}
