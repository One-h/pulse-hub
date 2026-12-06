function formatClock(ts) {
  const d = typeof ts === 'number' && ts > 0 ? new Date(ts) : new Date();
  return (
    String(d.getHours()).padStart(2, '0') +
    ':' +
    String(d.getMinutes()).padStart(2, '0') +
    ':' +
    String(d.getSeconds()).padStart(2, '0')
  );
}

function normalizeLevel(raw) {
  const s = String(raw || '').toLowerCase();
  if (s === 'critical' || s === 'error' || s === 'failed' || s === 'danger') {
    return { level: 'danger', label: s || 'error' };
  }
  if (s === 'warn' || s === 'warning' || s === 'degraded') {
    return { level: 'warning', label: s || 'warn' };
  }
  if (s === 'ok' || s === 'passed' || s === 'healthy' || s === 'success' || s === 'deployed') {
    return { level: 'success', label: s || 'ok' };
  }
  return { level: 'accent', label: s || 'info' };
}

function formatGatewayStatus(status, isZh) {
  if (!isZh) return status;
  if (status === 'online') return '在线';
  if (status === 'listening') return '监听中';
  return status;
}

export function onEvent(event, state, config, meta = {}) {
  const isZh = meta?.locale === 'zh-CN';
  const p = event && event.payload && typeof event.payload === 'object' ? event.payload : {};
  const maxItems =
    typeof config?.maxItems === 'number' && config.maxItems > 0 ? Math.min(6, config.maxItems) : 4;

  const prevItems = Array.isArray(state?.items) ? state.items : [];
  const prevTotal = typeof state?.totalEvents === 'number' ? state.totalEvents : 0;
  let gatewayStatus = typeof state?.gatewayStatus === 'string' ? state.gatewayStatus : 'listening';
  let gatewayVersion = typeof state?.gatewayVersion === 'string' ? state.gatewayVersion : 'v0.1.0';
  const lastTopic = typeof state?.lastTopic === 'string' ? state.lastTopic : event.topic;

  const overrides = {
    overrideBg: p.overrideBg ?? state?.overrideBg ?? config?.overrideBg ?? null,
    overrideAccent: p.overrideAccent ?? state?.overrideAccent ?? config?.overrideAccent ?? null,
    overrideBorder: p.overrideBorder ?? state?.overrideBorder ?? config?.overrideBorder ?? null,
  };

  if (event.topic === 'bus.health') {
    gatewayStatus = p.status === 'ok' ? 'online' : String(p.status || 'online');
    if (typeof p.version === 'string') {
      gatewayVersion = 'v' + p.version.replace(/^v/, '');
    }
    const statusLabel = formatGatewayStatus(gatewayStatus, isZh);
    return {
      title: isZh ? 'Webhook 与告警流' : 'Webhook & Alert Stream',
      subtitle:
        (isZh ? '网关 ' : 'Gateway ') + statusLabel + ' · ' + gatewayVersion + ' (127.0.0.1:4820)',
      badge: state?.badge || (isZh ? '监听中' : 'listening'),
      badgeTone: state?.badgeTone || 'success',
      gatewayStatus,
      gatewayVersion,
      lastTopic,
      totalEvents: prevTotal,
      metrics: [
        {
          label: isZh ? '网关状态' : 'Gateway',
          value: statusLabel + ' (' + gatewayVersion + ')',
          tone: 'success',
        },
        { label: isZh ? '事件计数' : 'Feed Events', value: String(prevTotal) },
      ],
      items: prevItems,
      footer: (isZh ? '轮询探针 + 推送流 · ' : 'http_poll + push · ') + formatClock(event.ts),
      ...overrides,
    };
  }

  let nextItems = prevItems;
  let nextTotal = prevTotal;
  let activeTopic = lastTopic || event.topic;

  const SAMPLE_TEXT_MAP = {
    'ci 构建通过': ['CI 构建通过', 'CI Build Passed'],
    'ci build passed': ['CI 构建通过', 'CI Build Passed'],
    'rust + web 全部通过': ['Rust + Web 全部通过', 'rust + web green'],
    'rust + web green': ['Rust + Web 全部通过', 'rust + web green'],
    'ollama 预热完成': ['Ollama 预热完成', 'Ollama Warmup'],
    'ollama warmup': ['Ollama 预热完成', 'Ollama Warmup'],
  };
  const translateSample = (raw) => {
    const s = String(raw || '');
    const pair = SAMPLE_TEXT_MAP[s.toLowerCase()];
    return pair ? (isZh ? pair[0] : pair[1]) : s;
  };

  if (event.source !== 'ui:locale' && event.source !== 'ui:config') {
    const norm = normalizeLevel(p.severity || p.level || p.status);
    const title =
      p.title ||
      p.message ||
      (p.repo ? p.repo + ' · ' + norm.label : null) ||
      p.service ||
      event.topic;
    const detail = p.detail || p.env || p.branch || event.topic;

    const entry = {
      title: translateSample(title),
      detail: translateSample(detail),
      level: norm.level,
      time: formatClock(event.ts),
    };

    nextItems = [entry].concat(prevItems).slice(0, maxItems);
    nextTotal = prevTotal + 1;
    activeTopic = event.topic;
  } else {
    nextItems = prevItems.slice(0, maxItems).map((item) => ({
      ...item,
      title: translateSample(item?.title),
      detail: translateSample(item?.detail),
    }));
  }

  const hasDanger = nextItems.some((item) => item.level === 'danger');
  const hasWarn = nextItems.some((item) => item.level === 'warning');
  const badgeTone = hasDanger ? 'danger' : hasWarn ? 'warning' : 'success';
  const badge = hasDanger
    ? isZh
      ? '告警'
      : 'alert'
    : hasWarn
      ? isZh
        ? '预警'
        : 'warning'
      : isZh
        ? nextTotal + ' 条事件'
        : nextTotal + ' events';

  const statusLabel = formatGatewayStatus(gatewayStatus, isZh);

  return {
    title: isZh ? 'Webhook 与告警流' : 'Webhook & Alert Stream',
    subtitle: (isZh ? '网关 ' : 'Gateway ') + statusLabel + ' · ' + gatewayVersion,
    badge,
    badgeTone,
    gatewayStatus,
    gatewayVersion,
    lastTopic: activeTopic,
    totalEvents: nextTotal,
    metrics: [
      { label: isZh ? '最近主题' : 'Last Topic', value: activeTopic, tone: 'accent' },
      {
        label: isZh ? '事件流' : 'Stream',
        value: String(nextTotal) + (isZh ? ' 条已接收' : ' received'),
        tone: badgeTone,
      },
    ],
    items: nextItems,
    footer: (isZh ? '轮询探针 + 推送流 · ' : 'http_poll + push · ') + formatClock(event.ts),
    ...overrides,
  };
}
