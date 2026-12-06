import type {
  CanvasInfo,
  CanvasLayoutItem,
  WidgetPackage,
} from '../generated/protocol';

export const DEMO_CANVASES: CanvasInfo[] = [
  { id: 'default', name: '默认画布', sortOrder: 0 },
  { id: 'dev-monitor', name: '开发监控', sortOrder: 1 },
];

export const DEMO_WIDGETS: WidgetPackage[] = [
  {
    manifest: {
      schemaVersion: '1.0',
      id: 'com.pulsehub.pulse-radar',
      name: '系统脉搏雷达',
      version: '0.1.0',
      author: 'pulse-hub',
      renderer: 'schema',
      defaultSize: { w: 340, h: 190 },
      topics: ['system.pulse'],
      sources: [],
      permissions: { network: [], commands: [] },
      configSchema: {},
      actions: [],
    },
    logicJs: null,
    viewJs: 'export function render() { return false; }',
  },
  {
    manifest: {
      schemaVersion: '1.0',
      id: 'com.pulsehub.service-metrics',
      name: '核心服务延迟',
      version: '0.1.0',
      author: 'pulse-hub',
      renderer: 'schema',
      defaultSize: { w: 320, h: 190 },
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
    title: '系统脉搏雷达',
    badge: 'healthy',
    metrics: [
      { label: 'CPU 使用率', value: '24%' },
      { label: '内存占用', value: '6.4 GB' },
      { label: '活跃事件流', value: '18 / min' },
    ],
  },
  'com.pulsehub.service-metrics': {
    title: '核心服务延迟',
    badge: 'online',
    metrics: [
      { label: 'Pulse Core', value: '9 ms' },
      { label: 'MCP Gateway', value: '3 ms' },
      { label: 'SQLite WAL', value: 'OK' },
    ],
  },
};

export const DEMO_LAYOUTS_BY_CANVAS: Record<string, CanvasLayoutItem[]> = {
  default: [
    {
      canvasId: 'default',
      widgetId: 'com.pulsehub.pulse-radar',
      x: 80,
      y: 110,
      w: 340,
      h: 190,
      visible: true,
      zIndex: 1,
    },
    {
      canvasId: 'default',
      widgetId: 'com.pulsehub.service-metrics',
      x: 460,
      y: 110,
      w: 320,
      h: 190,
      visible: true,
      zIndex: 2,
    },
  ],
  'dev-monitor': [
    {
      canvasId: 'dev-monitor',
      widgetId: 'com.pulsehub.service-metrics',
      x: 100,
      y: 120,
      w: 340,
      h: 190,
      visible: true,
      zIndex: 1,
    },
  ],
};
