import radarManifest from '../../../widgets/com.pulsehub.pulse-radar/manifest.json';
import radarLogicJs from '../../../widgets/com.pulsehub.pulse-radar/logic.js?raw';
import radarViewJs from '../../../widgets/com.pulsehub.pulse-radar/view.js?raw';
import metricsManifest from '../../../widgets/com.pulsehub.service-metrics/manifest.json';
import metricsLogicJs from '../../../widgets/com.pulsehub.service-metrics/logic.js?raw';
import metricsViewJs from '../../../widgets/com.pulsehub.service-metrics/view.js?raw';
import { DEMO_CANVASES, DEMO_LAYOUTS_BY_CANVAS } from './previewData';
import type {
  BusEvent,
  CanvasInfo,
  CanvasLayoutItem,
  HitlInboxSnapshot,
  RichArtifactHistoryMeta,
  RichArtifactStepSnapshot,
  RichStepMeta,
  WidgetManifest,
  WidgetPackage,
  WidgetPermissions,
} from '@contracts';
import type { ActionExecutionResult } from '../../canvas-runtime/aiActionRuntime';
import type { WidgetBundleDto } from '../../canvas-runtime/canvasSync';
import { actionRequiresConfirm, resolveActionKind } from '../../canvas-runtime/aiActionRuntime';
import { upsertCanvasLayoutMap } from '../../canvas-runtime/canvasSync';
import { sanitizeViewportState, type ViewportState } from '../../canvas-runtime/Viewport';

const PREVIEW_CANVASES_KEY = 'pulse-hub:preview:canvases';
const PREVIEW_LAYOUTS_BY_CANVAS_KEY = 'pulse-hub:preview:layouts-by-canvas';
const PREVIEW_VIEWPORTS_BY_CANVAS_KEY = 'pulse-hub:preview:viewports-by-canvas';
const PREVIEW_LAYOUTS_KEY = 'pulse-hub:preview:layouts';
const PREVIEW_CONFIGS_KEY = 'pulse-hub:preview:configs';
const PREVIEW_STATES_KEY = 'pulse-hub:preview:states';
const PREVIEW_AI_READ_KEY = 'pulse-hub:preview:ai-read';
const PREVIEW_SECRET_KEYS_KEY = 'pulse-hub:preview:secret-keys';
const DEFAULT_PREVIEW_SECRET_KEYS = ['demo_github_token', 'ollama_local_key'];
export const PREVIEW_CUSTOM_WIDGETS_KEY = 'pulse-hub:preview:custom-widgets';
export const PREVIEW_HITL_KEY = 'pulse-hub:preview:hitl';
export const PREVIEW_RICH_HISTORY_KEY = 'pulse-hub:preview:rich-history';

export function loadPreviewHitlSnapshot(): HitlInboxSnapshot {
  const empty: HitlInboxSnapshot = {
    pendingAsks: [],
    ephemeralCards: [],
    pendingAskCount: 0,
    totalCount: 0,
    hasAttention: false,
  };
  if (typeof window === 'undefined') return empty;
  try {
    const raw = window.localStorage.getItem(PREVIEW_HITL_KEY);
    if (!raw) return empty;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return empty;
    }
    const rec = parsed as Partial<HitlInboxSnapshot>;
    const pendingAsks = Array.isArray(rec.pendingAsks) ? rec.pendingAsks : [];
    const ephemeralCards = Array.isArray(rec.ephemeralCards) ? rec.ephemeralCards : [];
    const pendingAskCount = pendingAsks.length;
    const totalCount = pendingAskCount + ephemeralCards.length;
    const hasAttention =
      pendingAsks.some((a) => a.urgency === 'attention') ||
      ephemeralCards.some((c) => c.status === 'running' && c.urgency === 'attention');
    return { pendingAsks, ephemeralCards, pendingAskCount, totalCount, hasAttention };
  } catch {
    return empty;
  }
}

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
  if (typeof window === 'undefined') return {};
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
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, JSON.stringify(data));
  } catch {
    // Ignore storage quota errors
  }
}

function cloneLayoutsByCanvas(
  source: Record<string, CanvasLayoutItem[]>,
): Record<string, CanvasLayoutItem[]> {
  const out: Record<string, CanvasLayoutItem[]> = {};
  for (const [cid, items] of Object.entries(source)) {
    out[cid] = items.map((item) => ({ ...item, canvasId: item.canvasId || cid }));
  }
  return out;
}

export function loadPreviewCanvases(): CanvasInfo[] {
  if (typeof window === 'undefined') {
    return DEMO_CANVASES.map((c) => ({ ...c }));
  }
  try {
    const raw = window.localStorage.getItem(PREVIEW_CANVASES_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const valid = parsed.filter(
          (item): item is CanvasInfo =>
            typeof item === 'object' &&
            item !== null &&
            typeof (item as CanvasInfo).id === 'string' &&
            typeof (item as CanvasInfo).name === 'string' &&
            typeof (item as CanvasInfo).sortOrder === 'number',
        );
        if (valid.some((c) => c.id === 'default')) {
          return valid;
        }
      }
    }
  } catch {
    // Ignore malformed preview canvases
  }
  return DEMO_CANVASES.map((c) => ({ ...c }));
}

export function savePreviewCanvases(canvases: CanvasInfo[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREVIEW_CANVASES_KEY, JSON.stringify(canvases));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadPreviewLayoutsByCanvas(): Record<string, CanvasLayoutItem[]> {
  if (typeof window === 'undefined') {
    return cloneLayoutsByCanvas(DEMO_LAYOUTS_BY_CANVAS);
  }
  try {
    const raw = window.localStorage.getItem(PREVIEW_LAYOUTS_BY_CANVAS_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        const normalized: Record<string, CanvasLayoutItem[]> = {};
        for (const [cid, list] of Object.entries(parsed as Record<string, unknown>)) {
          if (!Array.isArray(list)) continue;
          normalized[cid] = list
            .filter(
              (item): item is CanvasLayoutItem =>
                typeof item === 'object' &&
                item !== null &&
                typeof (item as CanvasLayoutItem).widgetId === 'string',
            )
            .map((item) => ({ ...item, canvasId: cid, pinned: Boolean(item.pinned) }));
        }
        return normalized;
      }
    }
  } catch {
    // Ignore malformed preview layouts
  }

  const seeded = cloneLayoutsByCanvas(DEMO_LAYOUTS_BY_CANVAS);
  const legacyDefaultLayouts = readJsonMap<CanvasLayoutItem>(PREVIEW_LAYOUTS_KEY);
  for (const item of Object.values(legacyDefaultLayouts)) {
    if (item && item.canvasId === 'default') {
      const cur = seeded.default ?? [];
      const exists = cur.some((entry) => entry.widgetId === item.widgetId);
      seeded.default = exists
        ? cur.map((entry) => (entry.widgetId === item.widgetId ? item : entry))
        : [...cur, item];
    }
  }
  return seeded;
}

export function savePreviewLayoutsByCanvas(
  layoutsByCanvas: Record<string, CanvasLayoutItem[]>,
): void {
  writeJsonMap(PREVIEW_LAYOUTS_BY_CANVAS_KEY, layoutsByCanvas);
}

export function loadPreviewViewportsByCanvas(): Record<string, ViewportState> {
  const raw = readJsonMap<unknown>(PREVIEW_VIEWPORTS_BY_CANVAS_KEY);
  const out: Record<string, ViewportState> = {};
  for (const [cid, value] of Object.entries(raw)) {
    const cleanId = cid.trim();
    if (!cleanId) continue;
    out[cleanId] = sanitizeViewportState(value);
  }
  return out;
}

export function savePreviewViewportsByCanvas(byCanvas: Record<string, ViewportState>): void {
  writeJsonMap(PREVIEW_VIEWPORTS_BY_CANVAS_KEY, byCanvas);
}

export function loadPreviewViewport(canvasId = 'default'): ViewportState {
  const cleanId = canvasId.trim() || 'default';
  const all = loadPreviewViewportsByCanvas();
  return all[cleanId] ? { ...all[cleanId] } : sanitizeViewportState(null);
}

export function savePreviewViewport(canvasId: string, viewport: ViewportState): void {
  const cleanId = canvasId.trim() || 'default';
  const all = loadPreviewViewportsByCanvas();
  all[cleanId] = sanitizeViewportState(viewport);
  savePreviewViewportsByCanvas(all);
}

export function removePreviewViewport(canvasId: string): void {
  const cleanId = canvasId.trim();
  if (!cleanId || cleanId === 'default') return;
  const all = loadPreviewViewportsByCanvas();
  if (cleanId in all) {
    delete all[cleanId];
    savePreviewViewportsByCanvas(all);
  }
}

function loadPreviewCustomPackages(): WidgetPackage[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(PREVIEW_CUSTOM_WIDGETS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is WidgetPackage =>
        Boolean(item) &&
        typeof item === 'object' &&
        Boolean((item as WidgetPackage).manifest) &&
        typeof (item as WidgetPackage).manifest.id === 'string' &&
        typeof (item as WidgetPackage).manifest.name === 'string',
    );
  } catch {
    return [];
  }
}

export function upsertPreviewCustomPackage(pkg: WidgetPackage): void {
  if (typeof window === 'undefined') return;
  try {
    const existing = loadPreviewCustomPackages();
    const idx = existing.findIndex((item) => item.manifest.id === pkg.manifest.id);
    const next =
      idx >= 0 ? existing.map((item, i) => (i === idx ? pkg : item)) : [...existing, pkg];
    window.localStorage.setItem(PREVIEW_CUSTOM_WIDGETS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
}

export function removePreviewCustomPackage(widgetId: string): void {
  if (typeof window === 'undefined') return;
  try {
    const existing = loadPreviewCustomPackages();
    const next = existing.filter((item) => item.manifest.id !== widgetId);
    if (next.length !== existing.length) {
      window.localStorage.setItem(PREVIEW_CUSTOM_WIDGETS_KEY, JSON.stringify(next));
    }
    const states = readJsonMap<Record<string, unknown>>(PREVIEW_STATES_KEY);
    if (widgetId in states) {
      delete states[widgetId];
      writeJsonMap(PREVIEW_STATES_KEY, states);
    }
    const configs = readJsonMap<Record<string, unknown>>(PREVIEW_CONFIGS_KEY);
    if (widgetId in configs) {
      delete configs[widgetId];
      writeJsonMap(PREVIEW_CONFIGS_KEY, configs);
    }
    const artifactMatch = existing.find((item) => item.manifest.id === widgetId)?.manifest.artifact;
    if (artifactMatch?.artifactId) {
      removePreviewRichHistory(artifactMatch.artifactId);
    }
  } catch {
    // Ignore storage errors
  }
}

export function loadPreviewBundles(): WidgetBundleDto[] {
  const layoutsByCanvas = loadPreviewLayoutsByCanvas();
  const hasExplicitDefault = Object.prototype.hasOwnProperty.call(layoutsByCanvas, 'default');
  const defaultLayouts = layoutsByCanvas.default ?? [];
  const configs = readJsonMap<Record<string, unknown>>(PREVIEW_CONFIGS_KEY);
  const states = readJsonMap<Record<string, unknown>>(PREVIEW_STATES_KEY);
  const aiReadOverrides = loadPreviewAiReadOverrides();

  const rawList: Array<{
    manifest: WidgetManifest;
    logicJs?: string | null;
    viewJs?: string;
    viewHtml?: string | null;
  }> = [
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
  const seenIds = new Set(rawList.map((entry) => entry.manifest.id));
  for (const customPkg of loadPreviewCustomPackages()) {
    if (seenIds.has(customPkg.manifest.id)) continue;
    seenIds.add(customPkg.manifest.id);
    rawList.push({
      manifest: customPkg.manifest,
      logicJs: customPkg.logicJs ?? null,
      viewJs: customPkg.viewJs ?? '',
      viewHtml: customPkg.viewHtml ?? null,
    });
  }

  return rawList.map((entry) => {
    const id = entry.manifest.id;
    const savedCfg = configs[id];
    const savedState = states[id];
    const defaultCanvasMatch = defaultLayouts.find((l) => l.widgetId === id) ?? null;
    const layout = hasExplicitDefault ? defaultCanvasMatch : (STARTER_LAYOUTS[id] ?? null);
    const allowAiRead =
      typeof aiReadOverrides[id] === 'boolean'
        ? aiReadOverrides[id]
        : (entry.manifest.allowAiRead ?? true);

    return {
      package: {
        manifest: entry.manifest,
        logicJs: entry.logicJs ?? null,
        viewJs: entry.viewJs ?? '',
        viewHtml: entry.viewHtml ?? null,
      },
      layout,
      allowAiRead,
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

export function loadPreviewAiReadOverrides(): Record<string, boolean> {
  return readJsonMap<boolean>(PREVIEW_AI_READ_KEY);
}

export function savePreviewWidgetAiRead(widgetId: string, allowAiRead: boolean): void {
  const map = loadPreviewAiReadOverrides();
  map[widgetId] = allowAiRead;
  writeJsonMap(PREVIEW_AI_READ_KEY, map);
}

export function savePreviewLayout(item: CanvasLayoutItem): void {
  const canvasId = item.canvasId || 'default';
  const normalized: CanvasLayoutItem = { ...item, canvasId, pinned: Boolean(item.pinned) };
  const nextByCanvas = upsertCanvasLayoutMap(loadPreviewLayoutsByCanvas(), normalized);
  savePreviewLayoutsByCanvas(nextByCanvas);
  if (canvasId === 'default') {
    const current = readJsonMap<CanvasLayoutItem>(PREVIEW_LAYOUTS_KEY);
    current[normalized.widgetId] = normalized;
    writeJsonMap(PREVIEW_LAYOUTS_KEY, current);
  }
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

/**
 * Browser preview stores ONLY secret key names (never plaintext secret values).
 * Desktop runtime delegates encryption and storage exclusively to Rust AES-256-GCM SQLite.
 */
export function loadPreviewSecretKeys(): string[] {
  if (typeof window === 'undefined') {
    return [...DEFAULT_PREVIEW_SECRET_KEYS];
  }
  try {
    const raw = window.localStorage.getItem(PREVIEW_SECRET_KEYS_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return Array.from(
          new Set(
            parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0),
          ),
        ).sort();
      }
    }
  } catch {
    // Ignore malformed preview secret keys
  }
  return [...DEFAULT_PREVIEW_SECRET_KEYS];
}

export function savePreviewSecretKeyName(keyName: string): string[] {
  const clean = keyName.trim();
  const next = Array.from(new Set([...loadPreviewSecretKeys(), ...(clean ? [clean] : [])])).sort();
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(PREVIEW_SECRET_KEYS_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
    }
  }
  return next;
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

  for (const entry of permissions.network ?? []) {
    if (entry.includes('*')) {
      return { ok: false, error: `wildcard host '${entry}' is forbidden in permissions.network` };
    }
  }

  const authority = parsed.port ? `${hostOnly}:${parsed.port}` : hostOnly;
  const allowed = (permissions.network ?? []).some(
    (entry) => entry === authority || entry === hostOnly,
  );
  if (!allowed) {
    return {
      ok: false,
      error: `host '${authority}' is not declared in permissions.network`,
    };
  }
  return { ok: true };
}

/**
 * Frontend counterpart of `widget_pkg::validate_bus_publish_topic` for preview mode.
 */
export function validateBusPublishTopic(
  rawTopic: unknown,
): { ok: true; topic: string } | { ok: false; error: string } {
  const topic = typeof rawTopic === 'string' ? rawTopic.trim() : '';
  if (!topic) {
    return { ok: false, error: "bus_publish action must specify a non-empty 'topic'" };
  }
  if (topic.startsWith('hub.')) {
    return { ok: false, error: `bus_publish action cannot target reserved system topic '${topic}'` };
  }
  if (topic.length > 128 || !/^[a-zA-Z0-9._-]+$/.test(topic)) {
    return { ok: false, error: `bus_publish action has invalid topic '${topic}'` };
  }
  return { ok: true, topic };
}

export async function executePreviewAction(
  bundle: WidgetBundleDto,
  actionId: string,
  confirmed: boolean,
  payloadOverride?: Record<string, unknown>,
): Promise<ActionExecutionResult> {
  const action = (bundle.package.manifest.actions ?? []).find((a) => a.id === actionId);
  if (!action) {
    throw new Error(`action '${actionId}' not found on widget '${bundle.package.manifest.id}'`);
  }
  if (actionRequiresConfirm(action) && !confirmed) {
    throw new Error(`confirmation required before executing action '${action.id}'`);
  }

  const kind = resolveActionKind(action);
  if (kind === 'bus_publish') {
    const topicCheck = validateBusPublishTopic(action.topic);
    if (!topicCheck.ok) {
      throw new Error(topicCheck.error);
    }
    const baseBody =
      action.body && typeof action.body === 'object' && !Array.isArray(action.body)
        ? (action.body as Record<string, unknown>)
        : {};
    const mergedPayload: Record<string, unknown> = {
      ...baseBody,
      ...(payloadOverride ?? {}),
    };
    const event: BusEvent = {
      topic: topicCheck.topic,
      payload: mergedPayload,
      ts: Date.now(),
      source: `action:${bundle.package.manifest.id}:${action.id}`,
    };
    return {
      widgetId: bundle.package.manifest.id,
      actionId: action.id,
      label: action.label,
      status: 200,
      ok: true,
      response: {
        status: 'published',
        topic: topicCheck.topic,
        event,
        mode: 'browser-preview-bus',
      },
    };
  }

  if (kind !== 'http_webhook') {
    throw new Error(`unsupported action type '${kind}'`);
  }

  const check = validateActionUrlPermissions(
    action.url ?? '',
    bundle.package.manifest.permissions ?? { network: [] },
  );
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

export interface RichPreviewHistoryStep {
  seq: number;
  ts: number;
  note?: string | null;
  addedBlockIds: string[];
  addedShapeIds: string[];
  state: Record<string, unknown>;
}

export interface RichPreviewHistoryEntry {
  artifactId: string;
  widgetId: string;
  steps: RichPreviewHistoryStep[];
}

export function loadPreviewRichHistoryMap(): Record<string, RichPreviewHistoryEntry> {
  return readJsonMap<RichPreviewHistoryEntry>(PREVIEW_RICH_HISTORY_KEY);
}

export function savePreviewRichHistoryMap(
  map: Record<string, RichPreviewHistoryEntry>,
): void {
  writeJsonMap(PREVIEW_RICH_HISTORY_KEY, map);
}

export function removePreviewRichHistory(artifactId: string): void {
  const map = loadPreviewRichHistoryMap();
  if (artifactId in map) {
    delete map[artifactId];
    savePreviewRichHistoryMap(map);
  }
}

export function getPreviewRichHistoryMeta(artifactId: string): RichArtifactHistoryMeta | null {
  const map = loadPreviewRichHistoryMap();
  const entry = map[artifactId];
  if (!entry || !Array.isArray(entry.steps)) {
    return null;
  }
  const steps: RichStepMeta[] = entry.steps
    .slice()
    .sort((a, b) => a.seq - b.seq)
    .map((step) => ({
      seq: step.seq,
      ts: step.ts,
      note: step.note ?? null,
      addedBlockIds: Array.isArray(step.addedBlockIds) ? step.addedBlockIds : [],
      addedShapeIds: Array.isArray(step.addedShapeIds) ? step.addedShapeIds : [],
    }));
  const totalSteps = steps.length;
  const minSeq = totalSteps > 0 ? steps[0].seq : 0;
  const latestSeq = totalSteps > 0 ? steps[totalSteps - 1].seq : 0;
  return {
    artifactId: entry.artifactId || artifactId,
    widgetId: entry.widgetId || `com.pulsehub.artifact.${artifactId}`,
    totalSteps,
    minSeq,
    latestSeq,
    steps,
  };
}

export function readPreviewRichStepSnapshot(
  artifactId: string,
  upToSeq?: number | null,
): RichArtifactStepSnapshot | null {
  const map = loadPreviewRichHistoryMap();
  const entry = map[artifactId];
  if (!entry || !Array.isArray(entry.steps) || entry.steps.length === 0) {
    return null;
  }
  const sorted = entry.steps.slice().sort((a, b) => a.seq - b.seq);
  let target: RichPreviewHistoryStep | undefined;
  if (typeof upToSeq === 'number' && Number.isFinite(upToSeq)) {
    for (let i = sorted.length - 1; i >= 0; i -= 1) {
      if (sorted[i].seq <= upToSeq) {
        target = sorted[i];
        break;
      }
    }
  } else {
    target = sorted[sorted.length - 1];
  }
  if (!target) return null;
  return {
    artifactId: entry.artifactId || artifactId,
    widgetId: entry.widgetId || `com.pulsehub.artifact.${artifactId}`,
    seq: target.seq,
    ts: target.ts,
    note: target.note ?? null,
    addedBlockIds: Array.isArray(target.addedBlockIds) ? target.addedBlockIds : [],
    addedShapeIds: Array.isArray(target.addedShapeIds) ? target.addedShapeIds : [],
    state: target.state ?? {},
  };
}
