function formatTime(ts) {
  const d = typeof ts === 'number' && ts > 0 ? new Date(ts) : new Date();
  return (
    String(d.getHours()).padStart(2, '0') +
    ':' +
    String(d.getMinutes()).padStart(2, '0') +
    ':' +
    String(d.getSeconds()).padStart(2, '0')
  );
}

export function onEvent(event, state, config, meta = {}) {
  const isZh = meta?.locale === 'zh-CN';
  const p = event && event.payload && typeof event.payload === 'object' ? event.payload : {};

  const serviceName =
    typeof p.serviceName === 'string' && p.serviceName.trim()
      ? p.serviceName.trim()
      : typeof config?.serviceName === 'string' && config.serviceName.trim()
        ? config.serviceName.trim()
        : 'Local API Gateway';
  const endpointPath =
    typeof config?.endpointPath === 'string' && config.endpointPath.trim()
      ? config.endpointPath.trim().replace(/^\/+/, '')
      : 'api/v1/health';
  const warnLatencyMs =
    typeof config?.warnLatencyMs === 'number' && config.warnLatencyMs > 0 ? config.warnLatencyMs : 300;
  const timeoutMs =
    typeof config?.timeoutMs === 'number' && config.timeoutMs > 0 ? config.timeoutMs : 2000;

  const overrides = {
    overrideBg: p.overrideBg ?? state?.overrideBg ?? config?.overrideBg ?? null,
    overrideAccent: p.overrideAccent ?? state?.overrideAccent ?? config?.overrideAccent ?? null,
    overrideBorder: p.overrideBorder ?? state?.overrideBorder ?? config?.overrideBorder ?? null,
    overrideText: p.overrideText ?? state?.overrideText ?? config?.overrideText ?? null,
  };

  let aiDiagnosis = typeof state?.aiDiagnosis === 'string' ? state.aiDiagnosis : '';
  if (event?.topic === 'monitor.uptime.ai') {
    if (typeof p.text === 'string' && p.text.trim()) aiDiagnosis = p.text;
    else if (typeof p.result === 'string' && p.result.trim()) aiDiagnosis = p.result;
  }

  let statusCode = typeof state?.statusCode === 'number' ? state.statusCode : 200;
  let latencyMs = typeof state?.latencyMs === 'number' ? state.latencyMs : 0;
  let consecutiveFailures =
    typeof state?.consecutiveFailures === 'number' ? state.consecutiveFailures : 0;
  let totalChecks = typeof state?.totalChecks === 'number' ? state.totalChecks : 0;
  let totalSuccess = typeof state?.totalSuccess === 'number' ? state.totalSuccess : 0;
  let latencies = Array.isArray(state?.latencies) ? state.latencies.slice(-16) : [];
  let probeLog = Array.isArray(state?.probeLog) ? state.probeLog.slice(-6) : [];
  let endpointDisplay =
    typeof p.url === 'string' && p.url.trim()
      ? p.url.trim()
      : typeof state?.endpointDisplay === 'string' && state.endpointDisplay
        ? state.endpointDisplay
        : `http://127.0.0.1:4820/${endpointPath}`;

  const isProbeEvent =
    event?.topic === 'monitor.uptime' &&
    event?.source !== 'ui:locale' &&
    event?.source !== 'ui:config' &&
    (typeof p.statusCode === 'number' ||
      typeof p.latencyMs === 'number' ||
      typeof p.status === 'string' ||
      typeof p.ok === 'boolean');

  if (isProbeEvent) {
    const reportedLatency =
      typeof p.latencyMs === 'number' && Number.isFinite(p.latencyMs)
        ? Math.max(1, Math.round(p.latencyMs))
        : 18;
    const isErr =
      p.ok === false ||
      p.status === 'error' ||
      p.status === 'down' ||
      (typeof p.statusCode === 'number' && p.statusCode >= 400) ||
      reportedLatency >= timeoutMs;
    statusCode =
      typeof p.statusCode === 'number' ? p.statusCode : isErr ? 503 : 200;
    latencyMs = reportedLatency;
    totalChecks += 1;
    if (isErr) {
      consecutiveFailures =
        typeof p.consecutiveFailures === 'number'
          ? p.consecutiveFailures
          : consecutiveFailures + 1;
    } else {
      totalSuccess += 1;
      consecutiveFailures = 0;
    }
    latencies = [...latencies, latencyMs].slice(-16);
    probeLog = [
      ...probeLog,
      {
        time: formatTime(event.ts),
        code: statusCode,
        latencyMs,
        ok: !isErr,
        detail: typeof p.error === 'string' ? p.error : '',
      },
    ].slice(-6);
  }

  const uptimePct =
    totalChecks > 0 ? Number(((totalSuccess / totalChecks) * 100).toFixed(1)) : 100;
  const isDown = consecutiveFailures > 0 || statusCode >= 400 || latencyMs >= timeoutMs;
  const isSlow = !isDown && latencyMs >= warnLatencyMs;

  const badgeText = isDown
    ? isZh ? `异常 · ${statusCode}` : `Down · ${statusCode}`
    : isSlow
      ? isZh ? `偏慢 · ${latencyMs}ms` : `Slow · ${latencyMs}ms`
      : isZh ? `正常 · ${statusCode}` : `Healthy · ${statusCode}`;
  const badgeTone = isDown ? 'danger' : isSlow ? 'warning' : 'success';

  const blocks = [
    {
      type: 'grid',
      id: 'uptime-kpi-grid',
      columns: 3,
      gap: 'sm',
      children: [
        {
          type: 'kpi',
          id: 'uptime-code-kpi',
          label: isZh ? '状态码' : 'HTTP',
          value: statusCode,
          tone: isDown ? 'danger' : 'success',
          hint: isZh ? `可用率 ${uptimePct}%` : `${uptimePct}% uptime`,
        },
        {
          type: 'kpi',
          id: 'uptime-latency-kpi',
          label: isZh ? '响应耗时' : 'LATENCY',
          value: latencyMs,
          unit: 'ms',
          tone: isDown ? 'danger' : isSlow ? 'warning' : 'accent',
          hint: isZh ? `阈值 ${warnLatencyMs}ms` : `Warn ${warnLatencyMs}ms`,
        },
        {
          type: 'kpi',
          id: 'uptime-fail-kpi',
          label: isZh ? '连续失败' : 'STREAK ERR',
          value: consecutiveFailures,
          tone: consecutiveFailures > 0 ? 'danger' : 'success',
          hint: isZh ? `累计 ${totalChecks} 次` : `${totalChecks} checks`,
        },
      ],
    },
    {
      type: 'sparkline',
      id: 'uptime-latency-sparkline',
      label: isZh ? '响应耗时趋势 (ms)' : 'Response Latency (ms)',
      values: latencies.length >= 2 ? latencies : [latencyMs || 16, latencyMs || 18],
      variant: 'area',
      tone: isDown ? 'danger' : isSlow ? 'warning' : 'accent',
      valueLabel: `${latencyMs} ms`,
      height: 52,
    },
    {
      type: 'log',
      id: 'uptime-probe-log',
      label: isZh ? '最近探测记录' : 'Recent Probes',
      maxHeight: 84,
      entries: probeLog.map((entry) => ({
        time: entry.time,
        level: entry.ok ? (entry.latencyMs >= warnLatencyMs ? 'warning' : 'success') : 'danger',
        message: entry.ok
          ? `HTTP ${entry.code} · ${entry.latencyMs} ms`
          : `HTTP ${entry.code} · ${entry.latencyMs} ms` +
            (entry.detail ? ` (${entry.detail})` : isZh ? ' (失败)' : ' (failed)'),
      })),
    },
  ];

  if (aiDiagnosis.trim()) {
    blocks.push({
      type: 'markdown',
      id: 'uptime-ai-diagnosis',
      content: aiDiagnosis,
    });
  }

  return {
    title: serviceName,
    subtitle: endpointDisplay,
    badge: badgeText,
    badgeTone,
    statusCode,
    latencyMs,
    consecutiveFailures,
    totalChecks,
    totalSuccess,
    uptimePct,
    latencies,
    probeLog,
    endpointDisplay,
    blocks,
    footer: (isZh ? '接口存活探针 · ' : 'Uptime Probe · ') + formatTime(event.ts),
    ...(aiDiagnosis ? { aiDiagnosis } : {}),
    ...(state?.aiActionMeta ? { aiActionMeta: state.aiActionMeta } : {}),
    ...overrides,
  };
}

export function toContext(state = {}, config = {}) {
  return {
    serviceName: config?.serviceName || state?.title || 'Local API Gateway',
    endpoint: state?.endpointDisplay || config?.endpointPath || 'api/v1/health',
    statusCode: state?.statusCode ?? 200,
    latencyMs: state?.latencyMs ?? 0,
    consecutiveFailures: state?.consecutiveFailures ?? 0,
    uptimePct: state?.uptimePct ?? 100,
    recentLatencies: Array.isArray(state?.latencies) ? state.latencies.slice(-10) : [],
    recentProbes: Array.isArray(state?.probeLog) ? state.probeLog.slice(-5) : [],
  };
}
