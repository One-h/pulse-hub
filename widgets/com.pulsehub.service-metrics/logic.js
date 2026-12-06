export function onEvent(event, state) {
  const p = event.payload || {};
  const isNative = typeof p.memoryTotalMb === 'number';
  return {
    title: isNative ? 'Host System' : p.service || 'Local Bus',
    badge: p.status || 'healthy',
    metrics: isNative
      ? [
          { label: 'CPU', value: (p.cpuPercent ?? 0) + '% (' + (p.cpuCores ?? '-') + ' cores)' },
          { label: 'Memory', value: (p.memoryUsedMb ?? 0) + ' / ' + (p.memoryTotalMb ?? 0) + ' MB' },
          { label: 'Mem Usage', value: (p.memoryPercent ?? 0) + '%' },
        ]
      : [
          { label: 'Topic', value: event.topic },
          { label: 'Latency', value: (p.latencyMs ?? 12) + 'ms' },
          { label: 'Events', value: String((state.count || 0) + 1) },
        ],
    count: (state.count || 0) + 1,
  };
}
