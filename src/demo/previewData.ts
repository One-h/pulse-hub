import type { CanvasInfo, CanvasLayoutItem, WidgetPackage } from '../generated/protocol';

export const DEMO_CANVASES: CanvasInfo[] = [
  { id: 'default', name: '默认画布', sortOrder: 0 },
  { id: 'focus', name: '专注雷达', sortOrder: 1 },
];

export const DEMO_WIDGETS: WidgetPackage[] = [
  {
    manifest: {
      schemaVersion: '1.0',
      id: 'com.pulsehub.pulse-radar',
      name: 'CPU Pulse Radar',
      version: '0.1.0',
      author: 'pulse-hub',
      renderer: 'canvas-worker',
      defaultSize: { w: 340, h: 200 },
      topics: ['system.pulse'],
      sources: [
        {
          id: 'native-cpu',
          type: 'system_metrics',
          method: 'GET',
          intervalSec: 2,
          topic: 'system.pulse',
          headers: {},
          metrics: ['cpu', 'memory'],
        },
      ],
      permissions: { network: [], commands: [] },
      configSchema: {},
      actions: [],
    },
    logicJs: null,
    viewJs: `
let phase = 0;
export function setup() { phase = 0; }
export function render(ctx, state, dt, meta) {
  const { width, height, tokens } = meta;
  const c = tokens?.colors || {};
  const pad = tokens?.spacing?.md || 14;
  const fontSans = tokens?.typography?.fontSans || 'system-ui, sans-serif';
  const fontMono = tokens?.typography?.fontMono || 'ui-monospace, monospace';
  const bg = state?.overrideBg || c.surface || '#13151a';
  const value = typeof state?.value === 'number' ? state.value : 24.5;
  const history = Array.isArray(state?.history) ? state.history : [16, 22, 19, 28, 25, 31, 24.5];
  const accent = c.accent || '#7c8cf8';
  const textPrimary = c.textPrimary || '#f3f4f6';
  const textMuted = c.textSecondary || '#9ca3af';
  const gridColor = c.border || 'rgba(255,255,255,0.08)';

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  phase = Math.min(1, phase + dt * 0.002);

  ctx.strokeStyle = gridColor;
  ctx.lineWidth = 1;
  for (let i = 1; i <= 2; i++) {
    const gy = height - pad - ((height - 84) * i) / 3;
    ctx.beginPath();
    ctx.moveTo(pad, gy);
    ctx.lineTo(width - pad, gy);
    ctx.stroke();
  }

  const plotLeft = pad;
  const plotRight = width - pad;
  const plotBottom = height - pad - 4;
  const plotHeight = Math.max(40, height - 88);
  const pts = history.map((v, i) => ({
    x: plotLeft + (i / Math.max(1, history.length - 1)) * (plotRight - plotLeft),
    y: plotBottom - (Math.min(100, Math.max(0, v)) / 100) * plotHeight,
  }));

  if (pts.length > 1) {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, plotBottom);
    pts.forEach((p) => ctx.lineTo(p.x, p.y));
    ctx.lineTo(pts[pts.length - 1].x, plotBottom);
    ctx.closePath();
    ctx.fillStyle = accent;
    ctx.globalAlpha = 0.14;
    ctx.fill();
    ctx.globalAlpha = 1;

    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.stroke();
  }

  ctx.fillStyle = textMuted;
  ctx.font = '500 11px ' + fontMono;
  const isZh = meta?.locale === 'zh-CN';
  const rawTitle = typeof state?.title === 'string' ? state.title.trim() : '';
  const displayTitle =
    !rawTitle || rawTitle === 'LOCAL CPU · NATIVE'
      ? isZh
        ? '本机 CPU · 原生采集'
        : 'LOCAL CPU · NATIVE'
      : rawTitle;
  ctx.fillText(displayTitle, pad, pad + 11);

  ctx.fillStyle = textPrimary;
  ctx.font = '700 26px ' + fontSans;
  ctx.fillText(value.toFixed(1) + '%', pad, pad + 42);
  return phase < 1;
}
`,
  },
  {
    manifest: {
      schemaVersion: '1.0',
      id: 'com.pulsehub.service-metrics',
      name: 'System & Service Metrics',
      version: '0.1.0',
      author: 'pulse-hub',
      renderer: 'schema',
      defaultSize: { w: 300, h: 180 },
      topics: ['system.metrics'],
      sources: [],
      permissions: { network: [], commands: [] },
      configSchema: {},
      actions: [],
    },
    logicJs: null,
    viewJs: 'export function render() { return false; }',
  },
];

export const DEMO_STATES: Record<string, Record<string, unknown>> = {
  'com.pulsehub.pulse-radar': {
    title: 'LOCAL CPU · NATIVE',
    value: 26.8,
    status: 'ok',
    history: [18.4, 21.2, 24.0, 29.5, 22.1, 25.4, 26.8],
  },
  'com.pulsehub.service-metrics': {
    title: 'System & Service Metrics',
    badge: 'healthy',
    metrics: [
      { label: 'CPU Load', value: '26.8%' },
      { label: 'Memory', value: '6.4 / 16 GB' },
      { label: 'Tray Daemon', value: '127.0.0.1:4820' },
    ],
  },
};

export const DEMO_LAYOUTS_BY_CANVAS: Record<string, CanvasLayoutItem[]> = {
  default: [
    {
      canvasId: 'default',
      widgetId: 'com.pulsehub.pulse-radar',
      x: 64,
      y: 92,
      w: 340,
      h: 200,
      visible: true,
      zIndex: 1,
    },
    {
      canvasId: 'default',
      widgetId: 'com.pulsehub.service-metrics',
      x: 440,
      y: 92,
      w: 300,
      h: 180,
      visible: true,
      zIndex: 2,
    },
  ],
  focus: [
    {
      canvasId: 'focus',
      widgetId: 'com.pulsehub.pulse-radar',
      x: 120,
      y: 100,
      w: 360,
      h: 220,
      visible: true,
      zIndex: 1,
    },
  ],
};
