function localizeStatusBadge(raw, isZh) {
  const clean = String(raw || 'healthy').trim().toLowerCase();
  if (!isZh) return clean;
  if (clean === 'healthy' || clean === 'ok') return '健康';
  if (clean === 'degraded' || clean === 'warning') return '降级';
  if (clean === 'error' || clean === 'down') return '异常';
  return String(raw);
}

export function onEvent(event, state, config = {}, meta = {}) {
  const isZh = typeof meta?.locale === 'string' && meta.locale.toLowerCase().startsWith('zh');
  const p = event.payload || {};
  const isNative = typeof p.memoryTotalMb === 'number';
  const customTitle =
    typeof config.serviceTitle === 'string' && config.serviceTitle.trim().length > 0
      ? config.serviceTitle.trim()
      : null;
  const showCores = config.showCores !== false;
  const preserveCount = event.source === 'ui:config' || event.source === 'ui:locale';
  const nextCount = preserveCount ? state.count || 1 : (state.count || 0) + 1;
  const rawBadge = p.status || 'healthy';

  return {
    title:
      customTitle ||
      (isNative
        ? isZh
          ? '本机系统'
          : 'Host System'
        : p.service || (isZh ? '本地总线' : 'Local Bus')),
    badge: localizeStatusBadge(rawBadge, isZh),
    badgeTone:
      rawBadge === 'error' || rawBadge === 'down'
        ? 'danger'
        : rawBadge === 'degraded' || rawBadge === 'warning'
          ? 'warning'
          : 'success',
    metrics: isNative
      ? [
          {
            label: 'CPU',
            value: showCores
              ? (p.cpuPercent ?? 0) +
                '% (' +
                (p.cpuCores ?? '-') +
                (isZh ? ' 核)' : ' cores)')
              : (p.cpuPercent ?? 0) + '%',
          },
          {
            label: isZh ? '内存' : 'Memory',
            value: (p.memoryUsedMb ?? 0) + ' / ' + (p.memoryTotalMb ?? 0) + ' MB',
          },
          { label: isZh ? '内存占用率' : 'Mem Usage', value: (p.memoryPercent ?? 0) + '%' },
        ]
      : [
          { label: isZh ? '订阅主题' : 'Topic', value: event.topic },
          { label: isZh ? '延迟' : 'Latency', value: (p.latencyMs ?? 12) + 'ms' },
          { label: isZh ? '事件计数' : 'Events', value: String(nextCount) },
        ],
    count: nextCount,
  };
}
