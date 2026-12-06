import radarManifest from '../../widgets/com.pulsehub.pulse-radar/manifest.json';
import radarLogicJs from '../../widgets/com.pulsehub.pulse-radar/logic.js?raw';
import radarViewJs from '../../widgets/com.pulsehub.pulse-radar/view.js?raw';
import metricsManifest from '../../widgets/com.pulsehub.service-metrics/manifest.json';
import metricsLogicJs from '../../widgets/com.pulsehub.service-metrics/logic.js?raw';
import metricsViewJs from '../../widgets/com.pulsehub.service-metrics/view.js?raw';
import type {
  ActionExecutionResult,
  BusEvent,
  CanvasLayoutItem,
  WidgetBundleDto,
  WidgetManifest,
  WidgetPermissions,
} from '../generated/protocol';

const PREVIEW_LAYOUTS_KEY = 'pulse-hub:preview:layouts';
const PREVIEW_CONFIGS_KEY = 'pulse-hub:preview:configs';
const PREVIEW_STATES_KEY = 'pulse-hub:preview:states';

const STARTER_LAYOUTS: Record<string, CanvasLayoutItem> = {
  'com.pulsehub.pulse-radar': {
    canvasId: 'default',
    widgetId: 'com.pulsehub.pulse-radar',
    x: 60,
    y: 120,
    w: 340,
    h: 200,
    visible: true,
    zIndex: 1,
  },
  'com.pulsehub.service-metrics': {
    canvasId: 'default',
    widgetId: 'com.pulsehub.service-metrics',
    x: 440,
    y: 120,
    w: 300,
    h: 180,
    visible: true,
    zIndex: 2,
  },
};

function readJsonMap<T>(key: string): Record<string, T> {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, T>;
    }
  } catch {
    // Ignore malformed preview storage
  }
  return {};
}

function writeJsonMap<T>(key: string, data: Record<string, T>): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(data));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadPreviewBundles(): WidgetBundleDto[] {
  const layouts = readJsonMap<CanvasLayoutItem>(PREVIEW_LAYOUTS_KEY);
  const configs = readJsonMap<Record<string, unknown>>(PREVIEW_CONFIGS_KEY);
  const states = readJsonMap<Record<string, unknown>>(PREVIEW_STATES_KEY);

  const rawList: Array<{ manifest: WidgetManifest; logicJs: string; viewJs: string }> = [
    {
      manifest: radarManifest as unknown as WidgetManifest,
      logicJs: radarLogicJs,
      viewJs: radarViewJs,
    },
    {
      manifest: metricsManifest as unknown as WidgetManifest,
      logicJs: metricsLogicJs,
      viewJs: metricsViewJs,
    },
  ];

  return rawList.map((entry) => {
    const id = entry.manifest.id;
    const savedCfg = configs[id];
    const savedState = states[id];
    const layout = layouts[id] ?? STARTER_LAYOUTS[id] ?? null;

    return {
      package: {
        manifest: entry.manifest,
        logicJs: entry.logicJs,
        viewJs: entry.viewJs,
      },
      layout,
      config: savedCfg
        ? {
            widgetId: id,
            config: savedCfg,
            updatedAt: Date.now(),
          }
        : null,
      state: savedState
        ? {
            widgetId: id,
            state: savedState,
            updatedAt: Date.now(),
          }
        : null,
    };
  });
}

export function savePreviewLayout(item: CanvasLayoutItem): void {
  const current = readJsonMap<CanvasLayoutItem>(PREVIEW_LAYOUTS_KEY);
  current[item.widgetId] = item;
  writeJsonMap(PREVIEW_LAYOUTS_KEY, current);
}

export function savePreviewConfig(widgetId: string, config: Record<string, unknown>): void {
  const current = readJsonMap<Record<string, unknown>>(PREVIEW_CONFIGS_KEY);
  current[widgetId] = config;
  writeJsonMap(PREVIEW_CONFIGS_KEY, current);
}

export function savePreviewState(widgetId: string, state: Record<string, unknown>): void {
  const current = readJsonMap<Record<string, unknown>>(PREVIEW_STATES_KEY);
  current[widgetId] = state;
  writeJsonMap(PREVIEW_STATES_KEY, current);
}

export function buildPreviewSeedInitialStates(): Record<string, Record<string, unknown>> {
  return {
    'com.pulsehub.pulse-radar': {
      history: [24.5, 31.2, 28.6, 36.4, 41.8, 38.2],
    },
  };
}

export function buildPreviewSeedEvents(): Record<string, BusEvent> {
  const now = Date.now();
  return {
    'com.pulsehub.pulse-radar': {
      topic: 'system.pulse',
      payload: {
        cpuPercent: 42.6,
        memoryPercent: 54.2,
        status: 'ok',
      },
      ts: now,
      source: 'system:preview',
    },
    'com.pulsehub.service-metrics': {
      topic: 'system.metrics',
      payload: {
        cpuPercent: 42.6,
        cpuCores: 8,
        memoryUsedMb: 8880,
        memoryTotalMb: 16384,
        memoryPercent: 54.2,
        status: 'healthy',
      },
      ts: now,
      source: 'system:preview',
    },
  };
}

/**
 * Frontend counterpart of `widget_pkg::validate_url_against_permissions` for standalone browser preview mode.
 * Real desktop mode always enforces this inside Rust (`NetworkProxy`).
 */
export function validateActionUrlPermissions(
  rawUrl: string,
  permissions: WidgetPermissions,
): { ok: true } | { ok: false; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, error: `invalid URL '${rawUrl}'` };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: `unsupported URL scheme '${parsed.protocol}'` };
  }

  const hostOnly = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!hostOnly) {
    return { ok: false, error: `missing host in '${rawUrl}'` };
  }
  if (hostOnly === '169.254.169.254') {
    return { ok: false, error: `blocked cloud metadata host: ${hostOnly}` };
  }

  for (const entry of permissions.network) {
    if (entry.includes('*')) {
      return { ok: false, error: `wildcard host '${entry}' is forbidden in permissions.network` };
    }
  }

  const authority = parsed.port ? `${hostOnly}:${parsed.port}` : hostOnly;
  const allowed = permissions.network.some((entry) => entry === authority || entry === hostOnly);
  if (!allowed) {
    return {
      ok: false,
      error: `host '${authority}' is not declared in permissions.network`,
    };
  }
  return { ok: true };
}

export async function executePreviewAction(
  bundle: WidgetBundleDto,
  actionId: string,
  confirmed: boolean,
): Promise<ActionExecutionResult> {
  const action = bundle.package.manifest.actions.find((a) => a.id === actionId);
  if (!action) {
    throw new Error(`action '${actionId}' not found on widget '${bundle.package.manifest.id}'`);
  }
  if (action.requiresConfirm !== false && !confirmed) {
    throw new Error(`confirmation required before executing action '${action.id}'`);
  }
  if (action.type !== 'http_webhook') {
    throw new Error(`unsupported action type '${action.type}'`);
  }

  const check = validateActionUrlPermissions(action.url, bundle.package.manifest.permissions);
  if (!check.ok) {
    throw new Error(check.error);
  }

  return {
    widgetId: bundle.package.manifest.id,
    actionId: action.id,
    label: action.label,
    status: 200,
    ok: true,
    response: {
      status: 'ok',
      mode: 'browser-preview-proxy',
    },
  };
}
