const PREVIEW_BANNER_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAKAAAAAcCAYAAADmx7QjAAABF0lEQVR4nO2Suw0CMRAFtwYkUgJCaqEkSqBgMogIQId/eP3WvgkmsWRpR2/scDw9AVSY+gDYNwQIUggQpBAgSCFAkEKAIIUAQUq4AG/3RxL1ffikfWqdQgRYIjXTeKv5tDqFD7B1qKjDrebTyylcgKljz5frT6KOlhugxSeyU8+NhgbYIlQrGmWoWZ1G+9goyV5SUUbrOVSJ02o+byfzlvSSUoXoOZQqRKWPeUmOHGrEaJF8PJ28fb6drLekaiiv4VbzieL0EWBOMiea+jd6qFKflFPuX1SnGTeyrcfcAKUoxfCZw2czwH9E1UIew6nvXtknGWCNqFqk93jq+/biUxQggBcECFIIEKQQIEghQJBCgCCFAEHKC3doAK90+DrCAAAAAElFTkSuQmCC';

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

function collectChecklistChecked(blocks, map) {
  if (!Array.isArray(blocks)) return;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (!b || typeof b !== 'object') continue;
    if (b.type === 'checklist' && Array.isArray(b.items)) {
      for (let j = 0; j < b.items.length; j++) {
        const item = b.items[j];
        if (item && typeof item.id === 'string') {
          map[item.id] = Boolean(item.checked);
        }
      }
    } else if ((b.type === 'row' || b.type === 'grid') && Array.isArray(b.children)) {
      collectChecklistChecked(b.children, map);
    } else if (b.type === 'tabs' && Array.isArray(b.tabs)) {
      for (let k = 0; k < b.tabs.length; k++) {
        const t = b.tabs[k];
        if (t && Array.isArray(t.blocks)) {
          collectChecklistChecked(t.blocks, map);
        }
      }
    }
  }
}

const SEED_LOG_MAP = {
  'ops-gw': {
    level: 'info',
    time: '18:10:02',
    'zh-CN': '服务网关健康检查通过',
    'en-US': 'Service gateway health check passed',
  },
  'ops-tools': {
    level: 'ok',
    time: '18:10:05',
    'zh-CN': '12 项监控工具已就绪',
    'en-US': '12 monitoring tools ready',
  },
  'ops-jitter': {
    level: 'warn',
    time: '18:11:18',
    'zh-CN': '节点响应出现短暂抖动 (+4ms)',
    'en-US': 'Brief node latency jitter observed (+4ms)',
  },
};

function localizeLogs(rawLogs, isZh) {
  const key = isZh ? 'zh-CN' : 'en-US';
  const source =
    Array.isArray(rawLogs) && rawLogs.length > 0
      ? rawLogs
      : [
          { time: '18:10:02', level: 'info', seedId: 'ops-gw', message: SEED_LOG_MAP['ops-gw'][key] },
          { time: '18:10:05', level: 'ok', seedId: 'ops-tools', message: SEED_LOG_MAP['ops-tools'][key] },
          { time: '18:11:18', level: 'warn', seedId: 'ops-jitter', message: SEED_LOG_MAP['ops-jitter'][key] },
        ];
  return source.map((entry) => {
    const seed =
      (entry?.seedId && SEED_LOG_MAP[entry.seedId]) ||
      Object.values(SEED_LOG_MAP).find(
        (item) => item['zh-CN'] === entry?.message || item['en-US'] === entry?.message,
      );
    if (seed) {
      return { ...entry, message: seed[key] };
    }
    return entry;
  });
}

export function onEvent(event, state, config, meta = {}) {
  const isZh = meta?.locale === 'zh-CN';
  const isPassiveRefresh = event?.source === 'ui:config' || event?.source === 'ui:locale';
  const p = event && event.payload && typeof event.payload === 'object' ? event.payload : {};
  const cfg = config && typeof config === 'object' ? config : {};
  const cluster =
    typeof cfg.clusterName === 'string' && cfg.clusterName.trim().length > 0
      ? cfg.clusterName.trim()
      : 'prod-us-west';

  const cpu = typeof p.cpuPercent === 'number' ? Number(p.cpuPercent.toFixed(1)) : 31.4;
  const memUsedMb = typeof p.memoryUsedMb === 'number' ? p.memoryUsedMb : 11468;
  const memTotalMb = typeof p.memoryTotalMb === 'number' ? p.memoryTotalMb : 16384;
  const memPct =
    typeof p.memoryPercent === 'number'
      ? Number(p.memoryPercent.toFixed(1))
      : Number(((memUsedMb / memTotalMb) * 100).toFixed(1));
  const latencyMs = typeof p.latencyMs === 'number' ? p.latencyMs : 18;
  const rps = typeof p.rps === 'number' ? p.rps : Math.round(420 + cpu * 6);

  const prevHistory = Array.isArray(state?.history) ? state.history : [22.1, 24.8, 28.0, 26.4, 29.7, 33.2];
  const nextHistory = isPassiveRefresh
    ? prevHistory
    : prevHistory.concat([cpu]).slice(-12);

  const checkedMap = {};
  collectChecklistChecked(state?.blocks, checkedMap);

  const isWarn = cpu >= 75 || memPct >= 85;
  const badgeTone = isWarn ? 'warning' : 'success';
  const badge = isWarn ? (isZh ? '负载升高' : 'elevated') : isZh ? '运行正常' : 'healthy';

  const overrides = {
    overrideBg: p.overrideBg ?? cfg.overrideBg ?? state?.overrideBg ?? null,
    overrideAccent: p.overrideAccent ?? cfg.overrideAccent ?? state?.overrideAccent ?? null,
    overrideBorder: p.overrideBorder ?? cfg.overrideBorder ?? state?.overrideBorder ?? null,
  };

  const prevLogs = localizeLogs(state?.logs, isZh);
  const nextLogs = isPassiveRefresh
    ? prevLogs
    : prevLogs
        .concat([
          {
            time: formatClock(event.ts),
            level: isWarn ? 'warn' : 'info',
            message: `${event.topic} · cpu=${cpu}% mem=${memPct}% (${rps} req/s)`,
          },
        ])
        .slice(-8);

  return {
    title: isZh ? '服务运维驾驶舱' : 'Service Ops Cockpit',
    subtitle: `${cluster} · ${isZh ? '运行状态总览' : 'Status Overview'}`,
    badge,
    badgeTone,
    history: nextHistory,
    logs: nextLogs,
    footer: `${isZh ? '更新于 ' : 'Updated '}${formatClock(event.ts)}`,
    blocks: [
      {
        type: 'row',
        id: 'kpi-row',
        gap: 'sm',
        children: [
          {
            type: 'kpi',
            id: 'kpi-rps',
            label: isZh ? '吞吐量' : 'Throughput',
            value: rps,
            unit: 'req/s',
            delta: '+12.4%',
            tone: 'accent',
          },
          {
            type: 'kpi',
            id: 'kpi-cpu',
            label: isZh ? 'CPU 负载' : 'CPU Load',
            value: cpu,
            unit: '%',
            delta: isWarn ? (isZh ? '+偏高' : '+high') : '-2.1%',
            deltaTone: isWarn ? 'warning' : 'success',
            tone: isWarn ? 'warning' : 'success',
          },
          {
            type: 'kpi',
            id: 'kpi-lat',
            label: isZh ? 'P95 延迟' : 'P95 Latency',
            value: latencyMs,
            unit: 'ms',
            delta: '-4ms',
            deltaTone: 'success',
          },
        ],
      },
      {
        type: 'progress',
        id: 'mem-progress',
        label: isZh ? '内存配额' : 'Memory Quota',
        value: memUsedMb,
        max: memTotalMb,
        detail: `${(memUsedMb / 1024).toFixed(1)} / ${(memTotalMb / 1024).toFixed(0)} GB`,
        tone: memPct >= 85 ? 'danger' : memPct >= 70 ? 'warning' : 'accent',
      },
      {
        type: 'sparkline',
        id: 'cpu-sparkline',
        label: isZh ? 'CPU 时序' : 'CPU Telemetry',
        variant: 'area',
        values: nextHistory,
        valueLabel: `${cpu}%`,
        tone: isWarn ? 'warning' : 'accent',
        height: 30,
      },
      {
        type: 'tabs',
        id: 'cockpit-tabs',
        defaultTab: 'overview',
        tabs: [
          {
            id: 'overview',
            label: isZh ? '服务矩阵' : 'Services',
            badge: '4',
            blocks: [
              {
                type: 'status_grid',
                columns: 2,
                items: [
                  { label: isZh ? '消息总线' : 'Event Relay', status: 'ok', detail: '4ms' },
                  { label: isZh ? '工具服务' : 'Tooling', status: 'ok', detail: isZh ? '12 项' : '12 tools' },
                  { label: isZh ? '本地存储' : 'Local Store', status: 'ok', detail: isZh ? '正常' : 'healthy' },
                  { label: isZh ? '工作节点' : 'Workers', status: isWarn ? 'warning' : 'ok', detail: '2/5' },
                ],
              },
              {
                type: 'table',
                compact: true,
                columns: [
                  { key: 'service', label: isZh ? '节点' : 'Node', align: 'left' },
                  { key: 'state', label: isZh ? '状态' : 'Status', align: 'center', width: '88px' },
                  { key: 'p95', label: 'P95', align: 'right', width: '64px' },
                ],
                rows: [
                  {
                    service: 'api-gateway-01',
                    state: { text: isZh ? '正常' : 'healthy', tone: 'success', badge: true },
                    p95: `${latencyMs}ms`,
                  },
                  {
                    service: 'pull-scheduler',
                    state: {
                      text: isZh ? (isWarn ? '繁忙' : '就绪') : isWarn ? 'busy' : 'ready',
                      tone: isWarn ? 'warning' : 'accent',
                      badge: true,
                    },
                    p95: '11ms',
                  },
                  {
                    service: 'acp-bridge',
                    state: { text: isZh ? '空闲 0MB' : 'idle 0MB', tone: 'muted', badge: true },
                    p95: '0ms',
                  },
                ],
              },
            ],
          },
          {
            id: 'ops',
            label: isZh ? '日志与待办' : 'Logs & Todo',
            blocks: [
              {
                type: 'log',
                label: isZh ? '运行日志流' : 'Runtime Stream',
                maxHeight: 78,
                entries: nextLogs,
              },
              {
                type: 'checklist',
                id: 'release-checklist',
                label: isZh ? '发布前检查' : 'Release Checklist',
                items: [
                  {
                    id: 'chk-schema',
                    label: isZh ? '核心接口与回归检查通过' : 'Core API & regression checks passed',
                    checked: checkedMap['chk-schema'] ?? true,
                    meta: 'L1/L2',
                  },
                  {
                    id: 'chk-canary',
                    label: isZh ? '观察灰度节点 P95 延迟' : 'Monitor canary P95 latency',
                    checked: checkedMap['chk-canary'] ?? false,
                    meta: '18ms',
                  },
                ],
              },
            ],
          },
          {
            id: 'notes',
            label: isZh ? '文档与预览' : 'Docs & Preview',
            blocks: [
              {
                type: 'markdown',
                content: isZh
                  ? '### 值班摘要\n- 核心节点负载平稳，未见异常积压\n- 更多帮助请查看 [Pulse Hub Docs](https://github.com/One-h/pulse-hub)'
                  : '### On-Call Summary\n- Core nodes healthy with no backlog\n- See [Pulse Hub Docs](https://github.com/One-h/pulse-hub)',
              },
              {
                type: 'image',
                src: PREVIEW_BANNER_PNG,
                alt: isZh ? '系统运行波动缩略图' : 'Service latency waveform thumbnail',
                caption: isZh ? '近期服务响应波动预览' : 'Recent service response preview',
                height: 36,
                fit: 'cover',
              },
            ],
          },
        ],
      },
    ],
    ...overrides,
  };
}
