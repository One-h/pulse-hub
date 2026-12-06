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

export function onEvent(event, state, config) {
  const p = event && event.payload && typeof event.payload === 'object' ? event.payload : {};
  const maxItems =
    typeof config?.maxItems === 'number' && config.maxItems > 0 ? Math.min(6, config.maxItems) : 4;

  const prevItems = Array.isArray(state?.items) ? state.items : [];
  const prevTotal = typeof state?.totalEvents === 'number' ? state.totalEvents : 0;
  let gatewayStatus = typeof state?.gatewayStatus === 'string' ? state.gatewayStatus : 'listening';
  let gatewayVersion = typeof state?.gatewayVersion === 'string' ? state.gatewayVersion : 'v0.1.0';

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
    return {
      title: 'Webhook & Alert Stream',
      subtitle: 'Gateway ' + gatewayStatus + ' · ' + gatewayVersion + ' (127.0.0.1:4820)',
      badge: state?.badge || 'listening',
      badgeTone: state?.badgeTone || 'success',
      gatewayStatus,
      gatewayVersion,
      totalEvents: prevTotal,
      metrics: [
        { label: 'Gateway', value: gatewayStatus + ' (' + gatewayVersion + ')', tone: 'success' },
        { label: 'Feed Events', value: String(prevTotal) },
      ],
      items: prevItems,
      footer: 'http_poll + push · ' + formatClock(event.ts),
      ...overrides,
    };
  }

  const norm = normalizeLevel(p.severity || p.level || p.status);
  const title =
    p.title ||
    p.message ||
    (p.repo ? p.repo + ' · ' + norm.label : null) ||
    p.service ||
    event.topic;
  const detail =
    p.detail ||
    p.env ||
    p.branch ||
    event.topic;

  const entry = {
    title: String(title),
    detail: String(detail),
    level: norm.level,
    time: formatClock(event.ts),
  };

  const nextItems = [entry].concat(prevItems).slice(0, maxItems);
  const nextTotal = prevTotal + 1;

  const hasDanger = nextItems.some((item) => item.level === 'danger');
  const hasWarn = nextItems.some((item) => item.level === 'warning');
  const badgeTone = hasDanger ? 'danger' : hasWarn ? 'warning' : 'success';
  const badge = hasDanger ? 'alert' : hasWarn ? 'warning' : nextTotal + ' events';

  return {
    title: 'Webhook & Alert Stream',
    subtitle: 'Gateway ' + gatewayStatus + ' · ' + gatewayVersion,
    badge,
    badgeTone,
    gatewayStatus,
    gatewayVersion,
    totalEvents: nextTotal,
    metrics: [
      { label: 'Last Topic', value: event.topic, tone: 'accent' },
      { label: 'Stream', value: String(nextTotal) + ' received', tone: badgeTone },
    ],
    items: nextItems,
    footer: 'http_poll + push · ' + formatClock(event.ts),
    ...overrides,
  };
}
