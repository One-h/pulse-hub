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

export function onEvent(event, state, config) {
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
  const nextHistory = event.source === 'ui:config'
    ? prevHistory
    : prevHistory.concat([cpu]).slice(-12);

  const checkedMap = {};
  collectChecklistChecked(state?.blocks, checkedMap);

  const isWarn = cpu >= 75 || memPct >= 85;
  const badgeTone = isWarn ? 'warning' : 'success';
  const badge = isWarn ? 'elevated' : 'healthy';

  const overrides = {
    overrideBg: p.overrideBg ?? cfg.overrideBg ?? state?.overrideBg ?? null,
    overrideAccent: p.overrideAccent ?? cfg.overrideAccent ?? state?.overrideAccent ?? null,
    overrideBorder: p.overrideBorder ?? cfg.overrideBorder ?? state?.overrideBorder ?? null,
  };

  const prevLogs = Array.isArray(state?.logs)
    ? state.logs
    : [
        { time: '18:10:02', level: 'info', message: 'core-bus listening on 127.0.0.1:4820' },
        { time: '18:10:05', level: 'ok', message: 'mcp.tools registered (12 tools)' },
        { time: '18:11:18', level: 'warn', message: 'pull scheduler jitter +4ms on local node' },
      ];
  const nextLogs = event.source === 'ui:config'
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
    title: 'Service Ops Cockpit',
    subtitle: `${cluster} · Rich Block Schema`,
    badge,
    badgeTone,
    history: nextHistory,
    logs: nextLogs,
    footer: `schema/blocks · updated ${formatClock(event.ts)}`,
    blocks: [
      {
        type: 'row',
        id: 'kpi-row',
        gap: 'sm',
        children: [
          {
            type: 'kpi',
            id: 'kpi-rps',
            label: 'Throughput',
            value: rps,
            unit: 'req/s',
            delta: '+12.4%',
            tone: 'accent',
          },
          {
            type: 'kpi',
            id: 'kpi-cpu',
            label: 'CPU Load',
            value: cpu,
            unit: '%',
            delta: isWarn ? '+high' : '-2.1%',
            deltaTone: isWarn ? 'warning' : 'success',
            tone: isWarn ? 'warning' : 'success',
          },
          {
            type: 'kpi',
            id: 'kpi-lat',
            label: 'P95 Latency',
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
        label: 'Memory Quota',
        value: memUsedMb,
        max: memTotalMb,
        detail: `${(memUsedMb / 1024).toFixed(1)} / ${(memTotalMb / 1024).toFixed(0)} GB`,
        tone: memPct >= 85 ? 'danger' : memPct >= 70 ? 'warning' : 'accent',
      },
      {
        type: 'sparkline',
        id: 'cpu-sparkline',
        label: 'CPU Telemetry',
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
            label: '服务矩阵',
            badge: '4',
            blocks: [
              {
                type: 'status_grid',
                columns: 2,
                items: [
                  { label: 'core-bus', status: 'ok', detail: '4ms' },
                  { label: 'mcp-server', status: 'ok', detail: '12 tools' },
                  { label: 'sqlite-wal', status: 'ok', detail: 'sync' },
                  { label: 'worker-pool', status: isWarn ? 'warning' : 'ok', detail: '2/5' },
                ],
              },
              {
                type: 'table',
                compact: true,
                columns: [
                  { key: 'service', label: 'Node', align: 'left' },
                  { key: 'state', label: 'Status', align: 'center', width: '88px' },
                  { key: 'p95', label: 'P95', align: 'right', width: '64px' },
                ],
                rows: [
                  {
                    service: 'api-gateway-01',
                    state: { text: 'healthy', tone: 'success', badge: true },
                    p95: `${latencyMs}ms`,
                  },
                  {
                    service: 'pull-scheduler',
                    state: { text: isWarn ? 'busy' : 'ready', tone: isWarn ? 'warning' : 'accent', badge: true },
                    p95: '11ms',
                  },
                  {
                    service: 'acp-bridge',
                    state: { text: 'idle 0MB', tone: 'muted', badge: true },
                    p95: '0ms',
                  },
                ],
              },
            ],
          },
          {
            id: 'ops',
            label: '日志 & 待办',
            blocks: [
              {
                type: 'log',
                label: 'Runtime Stream',
                maxHeight: 78,
                entries: nextLogs,
              },
              {
                type: 'checklist',
                id: 'release-checklist',
                label: '发布前检查',
                items: [
                  {
                    id: 'chk-schema',
                    label: 'Schema & 沙箱测试通过',
                    checked: checkedMap['chk-schema'] ?? true,
                    meta: 'L1/L2',
                  },
                  {
                    id: 'chk-canary',
                    label: '观察灰度节点 P95 延迟',
                    checked: checkedMap['chk-canary'] ?? false,
                    meta: '18ms',
                  },
                ],
              },
            ],
          },
          {
            id: 'notes',
            label: '文档 & 预览',
            blocks: [
              {
                type: 'markdown',
                content:
                  '### Runbook\n- 运行 `pnpm schema:check` 校验契约\n- **零轮询静止 0 FPS**，参考 [Pulse Hub Docs](https://github.com/One-h/pulse-hub)',
              },
              {
                type: 'image',
                src: PREVIEW_BANNER_PNG,
                alt: 'Embedded telemetry waveform snapshot',
                caption: 'data:image/png 沙箱内嵌波形快照',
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
