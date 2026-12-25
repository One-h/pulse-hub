import {
  HUB_TOPICS,
  type ActionExecutionResult,
  ActionSpec,
  AdoptWidgetAiActionArgs,
  AffectedArtifactsSummary,
  AiActionBackfillOutcome,
  AppUpdateState,
  ArtifactFileExportResult,
  ArtifactGraphForkArgs,
  ArtifactGraphReadArgs,
  ArtifactLiveProposal,
  AutoLayoutCanvasResult,
  BusEvent,
  CanvasInfo,
  CanvasLayoutItem,
  CanvasViewport,
  CanvasZone,
  DesktopSettings,
  DesktopStateDto,
  EdgeDirection,
  EdgeDrawerResizeDto,
  ExportedMediaFileResult,
  GatherSessionArtifactsResult,
  GraphArtifactSnapshot,
  GraphBranchMeta,
  GraphForkResult,
  GraphOpRecord,
  HitlAskResult,
  HitlAskSubmission,
  HitlClearResult,
  HitlInboxSnapshot,
  type HubBusEvent,
  NotificationRule,
  PlaceCardArgs,
  PlaceCardResult,
  PromoteWidgetResolverResult,
  RichArtifactHistoryMeta,
  RichArtifactStepSnapshot,
  SharedResolverSpec,
  SharedResolverSummary,
  SharedResolverTestResult,
  StartWidgetAiActionArgs,
  StartWidgetAiActionOutcome,
  WidgetArtifactMeta,
  WidgetBundle,
  WidgetConfigRecord,
  WidgetPackage,
  WorkspaceSearchHit,
  WorkspaceSearchQuery,
} from '@contracts';
import { HOST_EVENT_NAMES } from '@platform/api/transport';
import {
  getCurrentLocale,
  getDictionary,
  resolveCanvasDisplayName,
  resolveWidgetActionLabel,
  resolveWidgetName,
} from '@shared/i18n';
import {
  executePreviewAction,
  getPreviewRichHistoryMeta,
  loadPreviewAiReadOverrides,
  loadPreviewBundles,
  loadPreviewCanvases,
  loadPreviewHitlSnapshot,
  loadPreviewLayoutsByCanvas,
  loadPreviewSecretKeys,
  PREVIEW_HITL_KEY,
  readPreviewRichStepSnapshot,
  removePreviewCustomPackage,
  removePreviewViewport,
  savePreviewCanvases,
  savePreviewConfig,
  savePreviewLayoutsByCanvas,
  savePreviewSecretKeyName,
  savePreviewState,
  savePreviewViewport,
  savePreviewWidgetAiRead,
  upsertPreviewCustomPackage,
} from './browserPreview';
import { loadPreviewDrawerSession, loadPreviewSessions, savePreviewSessions } from './acpPreviewRuntime';
import {
  previewAcpCreateSession,
  previewAcpRemoveSessionsForCanvas,
  previewAcpSendSessionPrompt,
} from './previewAcpHandlers';
import {
  emitPreviewBusEvent,
  emitPreviewHostEvent,
  registerPreviewBridgeHooks,
} from './previewEventBridge';
import {
  previewToPlainRecord,
  previewUpsertCanvasLayoutMap,
  type PreviewViewportState,
} from './previewHelpers';
import {
  evaluatePreviewBusEventsAndEmit,
  previewListBusTopics,
  syncPreviewArtifactFeedbackRules,
} from './previewNotificationHandlers';
import { buildSampleEventsForWidget } from './previewRuntime';
import { placeCardInPreviewSnapshot } from './previewPlacement';
import {
  computePreviewClusterLayout,
  computePreviewGatherSessionArtifacts,
  isPreviewTaskZoneId,
  previewTaskZoneIdForSession,
  previewZoneBoundsFromBoxes,
} from './previewClusterLayout';

declare const __APP_VERSION__: string | undefined;

const PREVIEW_SETTINGS_KEY = 'pulse-hub:desktop-settings-preview';
const PREVIEW_ZONES_BY_CANVAS_KEY = 'pulse-hub:preview:zones-by-canvas';
const PREVIEW_SHARED_RESOLVERS_KEY = 'pulse-hub:preview:shared-resolvers';
const PREVIEW_SECRET_KEYS_KEY = 'pulse-hub:preview:secret-keys';
const DEFAULT_APP_UPDATER_ENDPOINT =
  'https://github.com/One-h/pulse-hub/releases/latest/download/latest.json';

const EDGE_DIRECTIONS: readonly EdgeDirection[] = ['left', 'right', 'top', 'bottom'];
const EDGE_DEFAULTS: Record<EdgeDirection, { sizePercent: number; hotkey: string }> = {
  left: { sizePercent: 30, hotkey: 'CommandOrControl+Shift+1' },
  right: { sizePercent: 30, hotkey: 'CommandOrControl+Shift+2' },
  top: { sizePercent: 30, hotkey: 'CommandOrControl+Shift+3' },
  bottom: { sizePercent: 30, hotkey: 'CommandOrControl+Shift+4' },
};

interface ActivePreviewAiRun {
  widgetId: string;
  actionId: string;
  label: string;
  cwd: string;
  timers: number[];
}

let previewActiveEdge: EdgeDirection | null = null;
let previewWindowHidden = false;
const installedPackagesMemory = new Map<string, WidgetPackage>();
const aiActionRuns = new Map<string, ActivePreviewAiRun>();
const liveRefreshSeq: Record<string, number> = {};

let previewHitlSnapshot: HitlInboxSnapshot | null = null;

function createDefaultAppUpdateState(): AppUpdateState {
  const ver =
    typeof __APP_VERSION__ === 'string' && __APP_VERSION__.trim()
      ? __APP_VERSION__.trim().replace(/^v/i, '')
      : '0.1.1';
  return {
    currentVersion: ver || '0.1.1',
    status: 'idle',
    availableRelease: null,
    progress: null,
    lastCheckedAt: null,
    error: null,
    updaterConfigured: false,
    endpoint: DEFAULT_APP_UPDATER_ENDPOINT,
  };
}

let previewUpdateState: AppUpdateState = createDefaultAppUpdateState();

registerPreviewBridgeHooks({
  onHitlSnapshot: (snapshot) => {
    previewHitlSnapshot = snapshot;
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(PREVIEW_HITL_KEY, JSON.stringify(snapshot));
      } catch {
        // Ignore quota errors
      }
    }
  },
  onUpdateState: (detail) => {
    if (detail.state) {
      previewUpdateState = { ...previewUpdateState, ...detail.state };
    }
    return previewUpdateState;
  },
});

function createDefaultEdgeSummon() {
  return {
    left: {
      enabled: false,
      hotkey: EDGE_DEFAULTS.left.hotkey,
      canvasId: 'default',
      sizePercent: EDGE_DEFAULTS.left.sizePercent,
      autoHideOnBlur: true,
      autoAdaptLayout: true,
    },
    right: {
      enabled: false,
      hotkey: EDGE_DEFAULTS.right.hotkey,
      canvasId: 'default',
      sizePercent: EDGE_DEFAULTS.right.sizePercent,
      autoHideOnBlur: true,
      autoAdaptLayout: true,
    },
    top: {
      enabled: false,
      hotkey: EDGE_DEFAULTS.top.hotkey,
      canvasId: 'default',
      sizePercent: EDGE_DEFAULTS.top.sizePercent,
      autoHideOnBlur: true,
      autoAdaptLayout: true,
    },
    bottom: {
      enabled: false,
      hotkey: EDGE_DEFAULTS.bottom.hotkey,
      canvasId: 'default',
      sizePercent: EDGE_DEFAULTS.bottom.sizePercent,
      autoHideOnBlur: true,
      autoAdaptLayout: true,
    },
  };
}

function defaultDesktopSettings(): DesktopSettings {
  return {
    alwaysOnTop: false,
    framelessGlass: false,
    globalHotkeyEnabled: true,
    globalHotkey: 'CommandOrControl+Shift+P',
    quickCaptureHotkeyEnabled: true,
    quickCaptureHotkey: 'Alt+Shift+P',
    quickCaptureCanvasId: null,
    quickCaptureEngine: null,
    quickCaptureCwd: null,
    closeToTray: true,
    activeCanvasId: 'default',
    edgeSummon: createDefaultEdgeSummon(),
    maxActiveHtmlSandboxes: 4,
    maxConcurrentAcpSessions: 4,
    locale: 'system',
    defaultAcpPermissionMode: 'ask',
    autoDeliverCanvasArtifacts: false,
    autoResumeAcpSessionsOnRestart: true,
    canvasObserver: { enabled: false, engine: '', model: '', thoughtLevel: '', throttleSec: 30 },
    checkUpdatesOnStartup: true,
    skippedUpdateVersion: null,
  };
}

function loadDesktopSettings(): DesktopSettings {
  const fallback = defaultDesktopSettings();
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(PREVIEW_SETTINGS_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<DesktopSettings>;
    return {
      ...fallback,
      ...parsed,
      activeCanvasId:
        typeof parsed.activeCanvasId === 'string' && parsed.activeCanvasId.trim()
          ? parsed.activeCanvasId.trim()
          : fallback.activeCanvasId,
      edgeSummon: parsed.edgeSummon
        ? {
            left: { ...fallback.edgeSummon!.left, ...parsed.edgeSummon.left },
            right: { ...fallback.edgeSummon!.right, ...parsed.edgeSummon.right },
            top: { ...fallback.edgeSummon!.top, ...parsed.edgeSummon.top },
            bottom: { ...fallback.edgeSummon!.bottom, ...parsed.edgeSummon.bottom },
          }
        : fallback.edgeSummon,
    };
  } catch {
    return fallback;
  }
}

function saveDesktopSettings(settings: DesktopSettings): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREVIEW_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage errors
  }
}

function buildDesktopStateDto(settings: DesktopSettings): DesktopStateDto {
  const edgeSlotStatus = (dir: EdgeDirection) => ({
    shortcut: settings.edgeSummon?.[dir]?.hotkey ?? EDGE_DEFAULTS[dir].hotkey,
    registered: Boolean(settings.edgeSummon?.[dir]?.enabled),
    error: null,
  });
  return {
    settings,
    hotkeyRegistered: Boolean(settings.globalHotkeyEnabled),
    hotkeyError: null,
    quickCaptureHotkeyRegistered: Boolean(settings.quickCaptureHotkeyEnabled ?? true),
    quickCaptureHotkeyError: null,
    edgeHotkeys: {
      left: edgeSlotStatus('left'),
      right: edgeSlotStatus('right'),
      top: edgeSlotStatus('top'),
      bottom: edgeSlotStatus('bottom'),
    },
    activeEdge: previewActiveEdge,
    windowHidden: previewWindowHidden,
  };
}

function findPreviewHotkeyConflict(settings: DesktopSettings): string | null {
  const dict = getDictionary().hotkeys;
  const used = new Map<string, string>();
  if (settings.globalHotkeyEnabled) {
    const mainKey = (settings.globalHotkey ?? '').trim().toLowerCase();
    if (!mainKey) return dict.primaryEmptyError;
    used.set(mainKey, dict.primaryLabel);
  }
  if (settings.quickCaptureHotkeyEnabled) {
    const qcKey = (settings.quickCaptureHotkey ?? '').trim().toLowerCase();
    if (!qcKey) return dict.quickCaptureEmptyError;
    const existing = used.get(qcKey);
    if (existing) {
      return dict.conflictError(dict.quickCaptureLabel, existing, settings.quickCaptureHotkey ?? '');
    }
    used.set(qcKey, dict.quickCaptureLabel);
  }
  const edgeLabels = getDictionary().edgeDirections;
  for (const dir of EDGE_DIRECTIONS) {
    const slot = settings.edgeSummon?.[dir];
    if (!slot?.enabled) continue;
    const key = (slot.hotkey ?? '').trim().toLowerCase();
    const label = edgeLabels[dir].label;
    if (!key) return dict.edgeEmptyError(label);
    const existing = used.get(key);
    if (existing) {
      return dict.conflictError(label, existing, slot.hotkey ?? '');
    }
    used.set(key, label);
  }
  return null;
}

export function previewGetDesktopState(): DesktopStateDto {
  const canvases = loadPreviewCanvases();
  const settings = loadDesktopSettings();
  const activeValid = canvases.some((c) => c.id === settings.activeCanvasId);
  const resolvedSettings = activeValid
    ? settings
    : { ...settings, activeCanvasId: canvases[0]?.id ?? 'default' };
  return buildDesktopStateDto(resolvedSettings);
}

export function previewUpdateDesktopSettings(settings: DesktopSettings): DesktopSettings {
  const conflict = findPreviewHotkeyConflict(settings);
  if (conflict) {
    throw new Error(conflict);
  }
  saveDesktopSettings(settings);
  emitPreviewHostEvent(HOST_EVENT_NAMES.desktopSettingsChanged, settings);
  emitPreviewHostEvent(HOST_EVENT_NAMES.desktopStateChanged, buildDesktopStateDto(settings));
  return settings;
}

export function previewSummonEdge(edge: EdgeDirection | null): void {
  const settings = loadDesktopSettings();
  if (edge === null) {
    previewActiveEdge = null;
    emitPreviewHostEvent(HOST_EVENT_NAMES.edgeModeChanged, {
      edge: null,
      autoAdaptLayout: false,
    });
    emitPreviewHostEvent(HOST_EVENT_NAMES.desktopStateChanged, buildDesktopStateDto(settings));
    return;
  }
  const canvases = loadPreviewCanvases();
  const slot = settings.edgeSummon?.[edge];
  const targetCanvasId =
    slot?.canvasId && canvases.some((c) => c.id === slot.canvasId) ? slot.canvasId : 'default';
  previewActiveEdge = edge;
  const nextSettings: DesktopSettings = { ...settings, activeCanvasId: targetCanvasId };
  saveDesktopSettings(nextSettings);
  emitPreviewHostEvent(HOST_EVENT_NAMES.edgeModeChanged, {
    edge,
    autoAdaptLayout: Boolean(slot?.autoAdaptLayout),
  });
  emitPreviewHostEvent(HOST_EVENT_NAMES.desktopStateChanged, buildDesktopStateDto(nextSettings));
  emitPreviewHostEvent(HOST_EVENT_NAMES.canvasSwitched, targetCanvasId);
}

export function previewResizeEdgeDrawer(args: {
  edge: EdgeDirection;
  sizePx?: number | null;
  sizePercent?: number | null;
  persist?: boolean | null;
}): EdgeDrawerResizeDto {
  const settings = loadDesktopSettings();
  const curSlot = settings.edgeSummon?.[args.edge];
  const startPercent = curSlot?.sizePercent ?? EDGE_DEFAULTS[args.edge].sizePercent;
  const winW = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const winH = typeof window !== 'undefined' ? window.innerHeight : 800;
  const refExtent = Math.max(1, args.edge === 'left' || args.edge === 'right' ? winW : winH);

  let rawPercent = startPercent;
  if (typeof args.sizePercent === 'number' && Number.isFinite(args.sizePercent)) {
    rawPercent = args.sizePercent;
  } else if (typeof args.sizePx === 'number' && Number.isFinite(args.sizePx)) {
    const delta = args.sizePx - refExtent;
    rawPercent = startPercent + (delta / refExtent) * 100;
  }
  const sizePercent = Math.min(60, Math.max(20, Math.round(rawPercent)));

  if (args.persist) {
    const nextSettings: DesktopSettings = {
      ...settings,
      edgeSummon: {
        ...createDefaultEdgeSummon(),
        ...settings.edgeSummon,
        [args.edge]: {
          ...createDefaultEdgeSummon()[args.edge],
          ...curSlot,
          sizePercent,
        },
      },
    };
    saveDesktopSettings(nextSettings);
  }
  return {
    edge: args.edge,
    innerWidth: winW,
    innerHeight: winH,
    sizePercent,
  };
}

export function previewSetWindowHidden(hidden: boolean): void {
  previewWindowHidden = hidden;
}

export function previewOpenExternalUrl(url: string): void {
  if (typeof window !== 'undefined' && typeof window.open === 'function') {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

export function previewCreateCanvas(args: { name: string; id?: string | null }): CanvasInfo {
  const clean = args.name.trim();
  const canvases = loadPreviewCanvases();
  let id = args.id?.trim() || '';
  if (!id) {
    const existing = new Set(canvases.map((c) => c.id));
    let n = 1;
    while (existing.has(`canvas-${n}`)) n += 1;
    id = `canvas-${n}`;
  }
  const nextOrder = canvases.reduce((max, c) => Math.max(max, c.sortOrder), 0) + 1;
  const created: CanvasInfo = { id, name: clean, sortOrder: nextOrder };
  savePreviewCanvases([...canvases, created]);
  const layouts = loadPreviewLayoutsByCanvas();
  if (!layouts[id]) {
    savePreviewLayoutsByCanvas({ ...layouts, [id]: [] });
  }
  return created;
}

export function previewRenameCanvas(id: string, name: string): boolean {
  const clean = name.trim();
  const canvases = loadPreviewCanvases();
  if (!canvases.some((c) => c.id === id)) return false;
  savePreviewCanvases(canvases.map((c) => (c.id === id ? { ...c, name: clean } : c)));
  return true;
}

export function previewDeleteCanvas(id: string): boolean {
  if (id === 'default') return false;
  const canvases = loadPreviewCanvases();
  if (!canvases.some((c) => c.id === id)) return false;
  savePreviewCanvases(canvases.filter((c) => c.id !== id));

  const layouts = loadPreviewLayoutsByCanvas();
  if (id in layouts) {
    const nextLayouts = { ...layouts };
    delete nextLayouts[id];
    savePreviewLayoutsByCanvas(nextLayouts);
  }
  removePreviewViewport(id);

  const zonesMap = loadZonesMap();
  if (id in zonesMap) {
    const nextZones = { ...zonesMap };
    delete nextZones[id];
    saveZonesMap(nextZones);
  }
  previewAcpRemoveSessionsForCanvas(id);

  const prev = loadDesktopSettings();
  const es = prev.edgeSummon;
  const nextSettings: DesktopSettings = {
    ...prev,
    activeCanvasId: prev.activeCanvasId === id ? 'default' : prev.activeCanvasId,
    quickCaptureCanvasId: prev.quickCaptureCanvasId === id ? null : prev.quickCaptureCanvasId,
    edgeSummon: es
      ? {
          left: es.left?.canvasId === id ? { ...es.left, canvasId: 'default' } : es.left,
          right: es.right?.canvasId === id ? { ...es.right, canvasId: 'default' } : es.right,
          top: es.top?.canvasId === id ? { ...es.top, canvasId: 'default' } : es.top,
          bottom: es.bottom?.canvasId === id ? { ...es.bottom, canvasId: 'default' } : es.bottom,
        }
      : prev.edgeSummon,
  };
  saveDesktopSettings(nextSettings);
  return true;
}

export function previewSwitchCanvas(canvasId: string): DesktopSettings {
  const prev = loadDesktopSettings();
  const next: DesktopSettings = { ...prev, activeCanvasId: canvasId };
  saveDesktopSettings(next);
  return next;
}

export function previewSaveCanvasViewport(
  canvasId: string,
  viewport: CanvasViewport,
): CanvasViewport {
  const sanitized: PreviewViewportState = {
    offsetX: typeof viewport.offsetX === 'number' && Number.isFinite(viewport.offsetX) ? viewport.offsetX : 0,
    offsetY: typeof viewport.offsetY === 'number' && Number.isFinite(viewport.offsetY) ? viewport.offsetY : 0,
    scale:
      typeof viewport.scale === 'number' && Number.isFinite(viewport.scale)
        ? Math.min(5.0, Math.max(0.05, viewport.scale))
        : 1,
  };
  savePreviewViewport(canvasId, sanitized);
  return sanitized;
}

function loadZonesMap(): Record<string, CanvasZone[]> {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(PREVIEW_ZONES_BY_CANVAS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, CanvasZone[]>)
      : {};
  } catch {
    return {};
  }
}

function saveZonesMap(map: Record<string, CanvasZone[]>): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(PREVIEW_ZONES_BY_CANVAS_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage errors
  }
}

export function previewListCanvasZones(canvasId?: string | null): CanvasZone[] {
  const cid = canvasId?.trim() || 'default';
  return loadZonesMap()[cid] ?? [];
}

export function previewUpsertCanvasZone(zone: CanvasZone): CanvasZone {
  const cid = zone.canvasId?.trim() || 'default';
  const normalized: CanvasZone = { ...zone, canvasId: cid, updatedAt: Date.now() };
  const map = loadZonesMap();
  const cur = map[cid] ?? [];
  const exists = cur.some((z) => z.id === normalized.id);
  map[cid] = exists ? cur.map((z) => (z.id === normalized.id ? normalized : z)) : [...cur, normalized];
  saveZonesMap(map);
  return normalized;
}

export function previewDeleteCanvasZone(id: string): boolean {
  const map = loadZonesMap();
  let deleted = false;
  for (const cid of Object.keys(map)) {
    const prev = map[cid] ?? [];
    const next = prev.filter((z) => z.id !== id);
    if (next.length !== prev.length) {
      map[cid] = next;
      deleted = true;
    }
  }
  if (deleted) saveZonesMap(map);
  return deleted;
}

export function previewRemoveWidgetFromCanvas(canvasId: string, widgetId: string): boolean {
  const map = loadPreviewLayoutsByCanvas();
  const cur = map[canvasId] ?? [];
  const next = cur.filter((item) => item.widgetId !== widgetId);
  if (next.length === cur.length) return false;
  savePreviewLayoutsByCanvas({ ...map, [canvasId]: next });
  return true;
}

export function previewPlaceCard(args: PlaceCardArgs): PlaceCardResult {
  const cid = args.canvasId?.trim() || loadDesktopSettings().activeCanvasId || 'default';
  const bundles = previewListWidgetsWithState(cid);
  const sessions = loadPreviewSessions();
  const layoutsByCanvas = loadPreviewLayoutsByCanvas();
  return placeCardInPreviewSnapshot({
    args: { ...args, canvasId: cid },
    widgets: bundles.map((b) => b.package),
    layouts: layoutsByCanvas[cid] ?? [],
    acpSessions: sessions,
  });
}

export function previewListWidgetsWithState(canvasId?: string | null): WidgetBundle[] {
  const targetCanvasId = canvasId?.trim() || loadDesktopSettings().activeCanvasId || 'default';
  const layoutsByCanvas = loadPreviewLayoutsByCanvas();
  const baseBundles = loadPreviewBundles();
  const aiReadOverrides = loadPreviewAiReadOverrides();
  const seen = new Set(baseBundles.map((b) => b.package.manifest.id));
  const extra: WidgetBundle[] = [];
  for (const [id, pkg] of installedPackagesMemory.entries()) {
    if (seen.has(id)) continue;
    extra.push({
      package: pkg,
      layout: null,
      allowAiRead:
        typeof aiReadOverrides[id] === 'boolean'
          ? aiReadOverrides[id]
          : (pkg.manifest.allowAiRead ?? true),
      config: null,
      state: null,
    });
  }
  const all = [...baseBundles, ...extra];
  const canvasLayouts = layoutsByCanvas[targetCanvasId] ?? [];
  return all.map((b) => {
    const id = b.package.manifest.id;
    const layout =
      canvasLayouts.find((item) => item.widgetId === id && item.canvasId === targetCanvasId) ??
      null;
    return { ...b, layout };
  });
}

export function previewAutoLayoutCanvas(args: {
  strategy: string;
  columns?: number | null;
  canvasId?: string | null;
  syncZones?: boolean | null;
}): AutoLayoutCanvasResult {
  const cid = args.canvasId?.trim() || loadDesktopSettings().activeCanvasId || 'default';
  const bundles = previewListWidgetsWithState(cid);
  const sessions = loadPreviewSessions();
  const layoutsByCanvas = loadPreviewLayoutsByCanvas();

  const pinnedWidgets: CanvasLayoutItem[] = [];
  for (const b of bundles) {
    if (!b.layout || !b.layout.visible || (b.layout.canvasId ?? cid) !== cid) continue;
    if (b.layout.pinned) {
      pinnedWidgets.push(b.layout);
    }
  }

  let widgets: CanvasLayoutItem[] = [];
  let acpSessions: CanvasLayoutItem[] = [];
  let zones: CanvasZone[] = [];

  if (args.strategy.trim().toLowerCase() === 'cluster') {
    const syncZones = Boolean(args.syncZones);
    const clusterOutcome = computePreviewClusterLayout({
      canvasId: cid,
      bundles,
      sessions,
      columns: args.columns,
      syncZones,
    });
    widgets = clusterOutcome.widgets;
    acpSessions = clusterOutcome.acpSessions;

    if (syncZones) {
      const zonesMap = loadZonesMap();
      const existingZones = zonesMap[cid] ?? [];
      const existingById = new Map(existingZones.map((z) => [z.id, z]));
      let nextZ = existingZones.reduce((m, z) => Math.max(m, z.zIndex ?? 0), 0);
      const plannedIds = new Set<string>();
      const nowMs = Date.now();
      const keptManualZones = existingZones.filter((z) => !isPreviewTaskZoneId(z.id));
      const nextTaskZones: CanvasZone[] = [];

      for (const plan of clusterOutcome.taskZones) {
        plannedIds.add(plan.id);
        const prev = existingById.get(plan.id);
        const zIndex = prev ? prev.zIndex : ++nextZ;
        nextTaskZones.push({
          id: plan.id,
          canvasId: cid,
          title: plan.title,
          color: plan.color,
          x: plan.x,
          y: plan.y,
          w: plan.w,
          h: plan.h,
          zIndex,
          collapsed: prev ? Boolean(prev.collapsed) : false,
          updatedAt: nowMs,
        });
      }

      const nextAllZones = [...keptManualZones, ...nextTaskZones];
      zonesMap[cid] = nextAllZones;
      saveZonesMap(zonesMap);
      zones = nextAllZones;
      void plannedIds;
    }
  } else {
    interface Cand {
      kind: 'widget' | 'acp';
      id: string;
      x: number;
      y: number;
      w: number;
      h: number;
      boxW: number;
      boxH: number;
    }
    const cands: Cand[] = [];
    for (const b of bundles) {
      if (!b.layout || !b.layout.visible || (b.layout.canvasId ?? cid) !== cid) continue;
      if (b.layout.pinned) continue;
      const bar = (b.package.manifest.actions ?? []).length > 0 ? 40 : 0;
      cands.push({
        kind: 'widget',
        id: b.package.manifest.id,
        x: b.layout.x,
        y: b.layout.y,
        w: b.layout.w,
        h: b.layout.h,
        boxW: b.layout.w + 2,
        boxH: b.layout.h + 32 + bar,
      });
    }
    for (const s of sessions) {
      if (!s.visible || s.archivedAt != null || (s.canvasId || 'default') !== cid) continue;
      if (s.pinned) continue;
      cands.push({
        kind: 'acp',
        id: s.sessionId,
        x: s.x,
        y: s.y,
        w: s.w,
        h: s.h,
        boxW: s.w + 2,
        boxH: Math.max(140, s.h) + 32,
      });
    }
    cands.sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id));
    const cols = Math.max(1, args.columns ?? Math.min(3, Math.max(1, Math.ceil(Math.sqrt(cands.length)))));
    const colWidths = new Array<number>(cols).fill(0);
    const rowHeights = new Array<number>(Math.ceil(cands.length / cols)).fill(0);
    cands.forEach((c, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      colWidths[col] = Math.max(colWidths[col], c.boxW);
      rowHeights[row] = Math.max(rowHeights[row], c.boxH);
    });
    const snap = (v: number) => Math.ceil(v / 20) * 20;
    const colX = new Array<number>(cols).fill(60);
    for (let i = 1; i < cols; i += 1) colX[i] = snap(colX[i - 1] + colWidths[i - 1] + 24);
    const rowY = new Array<number>(rowHeights.length).fill(80);
    for (let i = 1; i < rowHeights.length; i += 1) rowY[i] = snap(rowY[i - 1] + rowHeights[i - 1] + 24);

    cands.forEach((c, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const item: CanvasLayoutItem = {
        canvasId: cid,
        widgetId: c.id,
        x: colX[col],
        y: rowY[row],
        w: c.w,
        h: c.h,
        visible: true,
        zIndex: idx + 1,
        pinned: false,
      };
      if (c.kind === 'acp') acpSessions.push(item);
      else widgets.push(item);
    });
  }

  const replacedIds = new Set([...pinnedWidgets.map((i) => i.widgetId), ...widgets.map((i) => i.widgetId)]);
  const preservedHidden = (layoutsByCanvas[cid] ?? []).filter(
    (item) => !item.visible && !replacedIds.has(item.widgetId),
  );
  savePreviewLayoutsByCanvas({
    ...layoutsByCanvas,
    [cid]: [...pinnedWidgets, ...widgets, ...preservedHidden],
  });

  if (acpSessions.length > 0) {
    const byId = new Map(acpSessions.map((i) => [i.widgetId, i]));
    const updatedSessions = sessions.map((s) => {
      const m = byId.get(s.sessionId);
      return m ? { ...s, x: m.x, y: m.y, w: m.w, h: m.h, zIndex: m.zIndex, updatedAt: Date.now() } : s;
    });
    savePreviewSessions(updatedSessions);
  }
  return { widgets, acpSessions, zones };
}

export function previewGatherSessionArtifacts(args: {
  sessionId: string;
  canvasId?: string | null;
}): GatherSessionArtifactsResult {
  const cleanSid = args.sessionId.trim();
  const sessions = loadPreviewSessions();
  const target = sessions.find((s) => s.sessionId === cleanSid);
  const cid =
    args.canvasId?.trim() || target?.canvasId?.trim() || loadDesktopSettings().activeCanvasId || 'default';
  if (!target || target.archived || target.archivedAt != null) {
    return { canvasId: cid, sessionId: cleanSid, widgets: [], zones: [] };
  }
  const bundles = previewListWidgetsWithState(cid);
  const { movedWidgets, clusterBoxes } = computePreviewGatherSessionArtifacts({
    canvasId: cid,
    session: target,
    bundles,
    sessions,
  });

  let updatedZones: CanvasZone[] = [];
  if (movedWidgets.length > 0) {
    const layoutsByCanvas = loadPreviewLayoutsByCanvas();
    const movedById = new Map(movedWidgets.map((item) => [item.widgetId, item]));
    const existingList = layoutsByCanvas[cid] ?? [];
    const nextList = existingList.map((item) => movedById.get(item.widgetId) ?? item);
    for (const item of movedWidgets) {
      if (!nextList.some((x) => x.widgetId === item.widgetId)) {
        nextList.push(item);
      }
    }
    savePreviewLayoutsByCanvas({ ...layoutsByCanvas, [cid]: nextList });

    const zoneId = previewTaskZoneIdForSession(cleanSid);
    const zonesMap = loadZonesMap();
    const canvasZones = zonesMap[cid] ?? [];
    const existingZone = canvasZones.find((z) => z.id === zoneId);
    if (existingZone) {
      const bounds = previewZoneBoundsFromBoxes(clusterBoxes);
      if (bounds) {
        const nextZones = canvasZones.map((z) =>
          z.id === zoneId ? { ...z, ...bounds, updatedAt: Date.now() } : z,
        );
        zonesMap[cid] = nextZones;
        saveZonesMap(zonesMap);
        updatedZones = nextZones;
      }
    }
  }

  return {
    canvasId: cid,
    sessionId: cleanSid,
    widgets: movedWidgets,
    zones: updatedZones,
  };
}

export function previewSaveWidgetConfig(widgetId: string, config: unknown): WidgetConfigRecord {
  const rec = previewToPlainRecord(config);
  savePreviewConfig(widgetId, rec);
  return { widgetId, config: rec, updatedAt: Date.now() };
}

export function previewSetWidgetAiReadable(widgetId: string, allowAiRead: boolean): boolean {
  savePreviewWidgetAiRead(widgetId, allowAiRead);
  return allowAiRead;
}

export function previewInstallWidgetPackage(pkg: WidgetPackage): void {
  installedPackagesMemory.set(pkg.manifest.id, pkg);
  upsertPreviewCustomPackage(pkg);
}

export function previewDeleteWidget(widgetId: string): boolean {
  installedPackagesMemory.delete(widgetId);
  removePreviewCustomPackage(widgetId);
  const map = loadPreviewLayoutsByCanvas();
  const nextMap: Record<string, CanvasLayoutItem[]> = {};
  for (const [cid, list] of Object.entries(map)) {
    nextMap[cid] = list.filter((item) => item.widgetId !== widgetId);
  }
  savePreviewLayoutsByCanvas(nextMap);
  return true;
}

export async function previewExecuteWidgetAction(args: {
  widgetId: string;
  actionId: string;
  confirmed: boolean;
  payload?: unknown;
}): Promise<ActionExecutionResult> {
  const bundles = previewListWidgetsWithState(null);
  const bundle = bundles.find((b) => b.package.manifest.id === args.widgetId);
  if (!bundle) {
    throw new Error(`widget '${args.widgetId}' not found`);
  }
  const result = await executePreviewAction(
    bundle,
    args.actionId,
    args.confirmed,
    args.payload ? previewToPlainRecord(args.payload) : undefined,
  );
  const action = (bundle.package.manifest.actions ?? []).find((a) => a.id === args.actionId);
  const kind = (action?.kind ?? action?.type ?? '').trim();
  if (kind === 'bus_publish' && result.response) {
    const respRec = result.response as { event?: BusEvent };
    if (respRec.event && typeof respRec.event.topic === 'string') {
      emitPreviewBusEvent(respRec.event);
      evaluatePreviewBusEventsAndEmit([respRec.event]);
    }
  } else if (kind === 'http_webhook' && action?.url) {
    try {
      const parsed = new URL(action.url);
      const match = /^\/api\/v1\/push\/([^/]+)$/.exec(parsed.pathname);
      if (match && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')) {
        const evt: BusEvent = {
          topic: decodeURIComponent(match[1]),
          payload: action.body ?? result.response ?? {},
          ts: Date.now(),
          source: `widget:${args.widgetId}`,
        };
        emitPreviewBusEvent(evt);
        evaluatePreviewBusEventsAndEmit([evt]);
      }
    } catch {
      // Ignore malformed action URLs
    }
  }
  return result;
}

export function previewGetRecentTopicEvents(topics: string[]): BusEvent[] {
  const topicSet = new Set(topics);
  const out: BusEvent[] = [];
  const bundles = previewListWidgetsWithState(null);
  for (const b of bundles) {
    const bTopics = b.package.manifest.topics ?? [];
    if (!bTopics.some((t) => topicSet.has(t))) continue;
    const samples = buildSampleEventsForWidget(
      b.package.manifest.id,
      Date.now(),
      getCurrentLocale(),
    );
    for (const evt of samples) {
      if (topicSet.has(evt.topic)) {
        out.push(evt);
      }
    }
  }
  return out;
}

export function previewSaveExportedMediaFile(args: {
  filename: string;
  base64Data: string;
}): ExportedMediaFileResult {
  const bin = atob(args.base64Data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  const ext = args.filename.toLowerCase().endsWith('.mp4') ? 'video/mp4' : 'video/webm';
  const blob = new Blob([bytes], { type: ext });
  if (typeof document !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = args.filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return { filename: args.filename, path: '', sizeBytes: bytes.byteLength };
}

export function previewSetSecret(key: string): void {
  savePreviewSecretKeyName(key);
}

export function previewDeleteSecret(key: string): boolean {
  const clean = key.trim();
  const prev = loadPreviewSecretKeys();
  const next = prev.filter((k) => k !== clean);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(PREVIEW_SECRET_KEYS_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage errors
    }
  }
  return next.length !== prev.length;
}

interface PreviewAiMockHookConfig {
  chunks?: string[];
  chunkDelayMs?: number;
  toolCall?: { title: string; status: string };
  thought?: string;
}

const PREVIEW_AI_CWD_KEYS = [
  'cwd',
  'workingDir',
  'workDir',
  'repoPath',
  'projectPath',
  'workspacePath',
] as const;

const PREVIEW_DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function resolvePreviewAiEffectiveConfig(
  configSchema: Record<string, unknown> | undefined,
  rawConfig: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...rawConfig };
  const props = configSchema?.properties;
  if (props && typeof props === 'object' && !Array.isArray(props)) {
    for (const [k, spec] of Object.entries(props as Record<string, unknown>)) {
      if (out[k] === undefined && spec && typeof spec === 'object' && 'default' in spec) {
        out[k] = (spec as Record<string, unknown>).default;
      }
    }
  }
  return out;
}

function resolvePreviewAiCwd(
  action: ActionSpec,
  configSchema: Record<string, unknown> | undefined,
  effectiveConfig: Record<string, unknown>,
  globalDefaultCwd: string | null | undefined,
): string {
  const baseGlobal =
    typeof globalDefaultCwd === 'string' && globalDefaultCwd.trim()
      ? globalDefaultCwd.trim()
      : '/workspace/pulse-hub';
  const resolveCandidate = (raw: string): string => {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === '.') return baseGlobal;
    if (trimmed.startsWith('/') || trimmed.startsWith('~') || /^[a-zA-Z]:[\\/]/.test(trimmed)) {
      return trimmed;
    }
    const cleanRel = trimmed.replace(/^\.[\\/]/, '');
    if (!cleanRel || cleanRel === '.') return baseGlobal;
    return `${baseGlobal.replace(/[\\/]+$/, '')}/${cleanRel}`;
  };
  if (typeof action.cwd === 'string' && action.cwd.trim()) {
    const tpl = action.cwd.replace(
      /\{\{\s*config\s*[:.]\s*([a-zA-Z0-9._-]+)\s*\}\}/g,
      (_m, key: string) => {
        const val = effectiveConfig[key];
        return typeof val === 'string' || typeof val === 'number' ? String(val) : '';
      },
    );
    if (tpl.trim()) return resolveCandidate(tpl);
  }
  for (const key of PREVIEW_AI_CWD_KEYS) {
    const val = effectiveConfig[key];
    if (typeof val === 'string' && val.trim()) return resolveCandidate(val);
  }
  const props = configSchema?.properties;
  if (props && typeof props === 'object' && !Array.isArray(props)) {
    for (const [key, spec] of Object.entries(props as Record<string, unknown>)) {
      if (!spec || typeof spec !== 'object') continue;
      const fmt = (spec as Record<string, unknown>).format;
      if (fmt === 'directory' || fmt === 'cwd') {
        const val = effectiveConfig[key];
        if (typeof val === 'string' && val.trim()) return resolveCandidate(val);
      }
    }
  }
  return baseGlobal;
}

function extractStructuredPreviewAiResult(rawText: string): unknown | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      // fall through
    }
  }
  const fenceRe = /```(?:json)?\s*\n([\s\S]*?)```/gi;
  let match: RegExpExecArray | null = fenceRe.exec(trimmed);
  while (match) {
    const body = match[1]?.trim() ?? '';
    if (body.startsWith('{') || body.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(body);
        if (parsed && typeof parsed === 'object') return parsed;
      } catch {
        // continue
      }
    }
    match = fenceRe.exec(trimmed);
  }
  return null;
}

function buildPreviewAiResponseText(
  pkg: Pick<WidgetPackage, 'manifest'>,
  action: ActionSpec,
  cwd: string,
  state: Record<string, unknown>,
): string {
  const locale = getCurrentLocale();
  const ai = getDictionary(locale).aiActions;
  const widgetDisplayName = resolveWidgetName(pkg.manifest, locale);
  const actionDisplayLabel = resolveWidgetActionLabel(pkg.manifest, action, locale);
  const widgetId = pkg.manifest.id.toLowerCase();
  const actionMeta = `${action.id} ${action.label} ${actionDisplayLabel}`.toLowerCase();

  if (
    widgetId.includes('quick-scratchpad') ||
    actionMeta.includes('待办') ||
    actionMeta.includes('todo')
  ) {
    const notes = Array.isArray(state.notes)
      ? (state.notes as Array<{ id?: string; title?: string; content?: string }>)
      : [];
    const activeId = typeof state.activeNoteId === 'string' ? state.activeNoteId : '';
    const active = notes.find((n) => n.id === activeId) ?? notes[0];
    const sourceLines = String(active?.content ?? '')
      .split(/\r?\n/)
      .map((l) =>
        l
          .trim()
          .replace(/^(?:[-#>]+|\*(?!\*))\s*/, '')
          .replace(/^\[[ xX]\]\s*/, '')
          .trim(),
      )
      .filter((l) => l.length > 2 && !l.startsWith('```'))
      .slice(0, 4);
    const todos =
      sourceLines.length > 0
        ? sourceLines.map((line, i) => `- [ ] **[P${Math.min(i, 2)}]** ${line}`)
        : ai.previewTodoFallback;
    return [ai.previewTodoHeading(active?.title ?? widgetDisplayName), ...todos].join('\n');
  }

  if (
    widgetId.includes('github-dev-watcher') ||
    actionMeta.includes('review_latest_pr') ||
    actionMeta.includes('diagnose_ci')
  ) {
    const repo = typeof state.repoSlug === 'string' ? state.repoSlug : 'One-h/pulse-hub';
    const prs = Array.isArray(state.prs)
      ? (state.prs as Array<{ number?: number; title?: string }>)
      : [];
    const topPr = prs[0];
    const prLabel = topPr ? `#${topPr.number ?? 1} ${topPr.title ?? ''}` : repo;
    if (locale === 'zh-CN') {
      return [
        `### AI 巡检结论（${repo}）`,
        `- **重点关注 PR**：${prLabel}`,
        `- **工作目录**：\`${cwd}\``,
        '- **合并前建议**：确认冲突分支已同步 `origin/main`，并复核失败 CI 的日志输出。',
      ].join('\n');
    }
    return [
      `### AI Review Summary (${repo})`,
      `- **Top PR**: ${prLabel}`,
      `- **Working Dir**: \`${cwd}\``,
      '- **Pre-Merge Check**: Rebase conflicting branches onto `origin/main` and inspect failed CI logs.',
    ].join('\n');
  }

  if (actionMeta.includes('站会') || actionMeta.includes('standup')) {
    const focusMin = typeof state.focusMin === 'number' ? state.focusMin : 86;
    const openTasks = typeof state.openTasks === 'number' ? state.openTasks : 4;
    const doneTasks = typeof state.doneTasks === 'number' ? state.doneTasks : 5;
    const snippet =
      typeof state.latestSnippet === 'string' ? state.latestSnippet : ai.previewStandupSnippetFallback;
    return ai.previewStandupLines(cwd, doneTasks, focusMin, openTasks, snippet).join('\n');
  }

  if (
    widgetId.includes('git-status') ||
    actionMeta.includes('commit') ||
    actionMeta.includes('git')
  ) {
    const items = Array.isArray(state.items)
      ? (state.items as Array<{ title?: string; detail?: string }>)
      : [];
    const branchRow = Array.isArray(state.metrics)
      ? (state.metrics as Array<{ label?: string; value?: string }>).find(
          (m) => m.label === 'Branch' || m.label === '分支',
        )
      : undefined;
    const branch =
      branchRow?.value ??
      (typeof state.branch === 'string' && state.branch.trim() ? state.branch.trim() : 'main');
    const fileBullets =
      items.length > 0
        ? items
            .slice(0, 5)
            .map((it) => `- \`${it.title ?? 'file'}\` (${it.detail ?? 'modified'})`)
            .join('\n')
        : ai.previewGitNoItems;
    return [
      ai.previewGitHeading(branch, cwd),
      fileBullets,
      '',
      ai.previewGitCommitHeading,
      '```text',
      `feat(widgets): update ${items[0]?.title ? items[0].title.split('/').pop() : 'workspace changes'}`,
      '```',
    ].join('\n');
  }

  return [
    `### ${actionDisplayLabel}（\`${cwd}\`）`,
    ai.previewGenericCardLine(widgetDisplayName),
    ai.previewGenericSummary,
  ].join('\n');
}

function buildPreviewAiTopicPayload(params: {
  widgetId: string;
  action: ActionSpec;
  cwd: string;
  rawText: string;
  structured: unknown | null;
  adopted: boolean;
}): Record<string, unknown> {
  const boundedText =
    params.rawText.length > 40 * 1024
      ? `${params.rawText.slice(0, 40 * 1024)}\n...[truncated]`
      : params.rawText;
  return {
    widgetId: params.widgetId,
    actionId: params.action.id,
    label: params.action.label,
    cwd: params.cwd,
    text: boundedText,
    result: params.structured ?? boundedText,
    structured: params.structured,
    adopted: params.adopted,
    ts: Date.now(),
  };
}

export function previewStartWidgetAiAction(
  args: StartWidgetAiActionArgs,
): StartWidgetAiActionOutcome {
  const bundle = previewListWidgetsWithState(null).find(
    (b) => b.package.manifest.id === args.widgetId,
  );
  const action = (bundle?.package.manifest.actions ?? []).find((a) => a.id === args.actionId);
  if (!bundle || !action) {
    throw new Error(`AI action '${args.actionId}' not found on '${args.widgetId}'`);
  }
  const runId = `preview-ai-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const effectiveCfg = resolvePreviewAiEffectiveConfig(
    bundle.package.manifest.configSchema,
    previewToPlainRecord(bundle.config?.config),
  );
  const cwd = resolvePreviewAiCwd(
    action,
    bundle.package.manifest.configSchema,
    effectiveCfg,
    loadDesktopSettings().defaultCwd,
  );
  const locale = getCurrentLocale();
  const ai = getDictionary(locale).aiActions;
  const label = resolveWidgetActionLabel(bundle.package.manifest, action, locale) || action.label || action.id;
  const currentState = previewToPlainRecord(args.currentState);

  const mockCfg =
    typeof window !== 'undefined'
      ? (window as Window & { __PULSE_HUB_PREVIEW_AI_MOCK__?: PreviewAiMockHookConfig })
          .__PULSE_HUB_PREVIEW_AI_MOCK__
      : undefined;
  const fullText =
    mockCfg?.chunks && mockCfg.chunks.length > 0
      ? mockCfg.chunks.join('')
      : buildPreviewAiResponseText(bundle.package, action, cwd, currentState);
  const chunks =
    mockCfg?.chunks && mockCfg.chunks.length > 0
      ? mockCfg.chunks
      : [
          fullText.slice(0, Math.ceil(fullText.length * 0.35)),
          fullText.slice(Math.ceil(fullText.length * 0.35), Math.ceil(fullText.length * 0.72)),
          fullText.slice(Math.ceil(fullText.length * 0.72)),
        ].filter((c) => c.length > 0);
  const stepDelay = typeof mockCfg?.chunkDelayMs === 'number' ? mockCfg.chunkDelayMs : 45;
  const thought = mockCfg?.thought ?? ai.previewThought(cwd);
  const toolCall = mockCfg?.toolCall ?? {
    title:
      bundle.package.manifest.id.includes('git-status') || action.id.includes('summarize')
        ? `git diff (${cwd})`
        : ai.previewReadContext(resolveWidgetName(bundle.package.manifest, locale)),
    status: 'completed',
  };

  const timers: number[] = [];
  aiActionRuns.set(runId, { widgetId: args.widgetId, actionId: args.actionId, label, cwd, timers });

  emitPreviewHostEvent(HOST_EVENT_NAMES.widgetAiEvent, {
    kind: 'started',
    runId,
    widgetId: args.widgetId,
    actionId: args.actionId,
    label,
    cwd,
    resultTopic: action.resultTopic ?? null,
    resultTarget: action.resultTarget ?? null,
  });

  timers.push(
    window.setTimeout(() => {
      if (!aiActionRuns.has(runId)) return;
      emitPreviewHostEvent(HOST_EVENT_NAMES.widgetAiEvent, {
        kind: 'thoughtChunk',
        runId,
        widgetId: args.widgetId,
        actionId: args.actionId,
        label,
        cwd,
        text: thought,
      });
    }, 15),
  );

  timers.push(
    window.setTimeout(() => {
      if (!aiActionRuns.has(runId)) return;
      emitPreviewHostEvent(HOST_EVENT_NAMES.widgetAiEvent, {
        kind: 'toolCall',
        runId,
        widgetId: args.widgetId,
        actionId: args.actionId,
        label,
        cwd,
        title: toolCall.title,
        status: toolCall.status,
      });
    }, 15 + stepDelay),
  );

  let emitted = '';
  const finishDelay = 15 + stepDelay * (Math.max(1, chunks.length) + 1);
  if (chunks.length === 0) {
    timers.push(
      window.setTimeout(() => {
        if (!aiActionRuns.has(runId)) return;
        aiActionRuns.delete(runId);
        const backfill = previewApplyAiResult(
          currentState,
          action,
          cwd,
          '',
          null,
          false,
        );
        if (backfill) {
          savePreviewState(args.widgetId, backfill);
        }
        let publishedEvent: BusEvent | null = null;
        if (action.resultTopic) {
          publishedEvent = {
            topic: action.resultTopic,
            payload: buildPreviewAiTopicPayload({
              widgetId: args.widgetId,
              action,
              cwd,
              rawText: '',
              structured: null,
              adopted: false,
            }),
            ts: Date.now(),
            source: `action:${args.widgetId}:${args.actionId}`,
          };
          emitPreviewBusEvent(publishedEvent);
          evaluatePreviewBusEventsAndEmit([publishedEvent]);
        }
        emitPreviewHostEvent(HOST_EVENT_NAMES.widgetAiEvent, {
          kind: 'completed',
          runId,
          widgetId: args.widgetId,
          actionId: args.actionId,
          label,
          cwd,
          text: '',
          structured: null,
          resultTopic: action.resultTopic ?? null,
          resultTarget: action.resultTarget ?? null,
          backfilledState: backfill,
          publishedEvent,
        });
      }, finishDelay),
    );
  } else {
    chunks.forEach((chunk, idx) => {
      timers.push(
        window.setTimeout(() => {
          if (!aiActionRuns.has(runId)) return;
          emitted += chunk;
          emitPreviewHostEvent(HOST_EVENT_NAMES.widgetAiEvent, {
            kind: 'textChunk',
            runId,
            widgetId: args.widgetId,
            actionId: args.actionId,
            label,
            cwd,
            text: chunk,
          });
          if (idx === chunks.length - 1) {
            aiActionRuns.delete(runId);
            const structured = extractStructuredPreviewAiResult(emitted);
            const backfill = previewApplyAiResult(
              currentState,
              action,
              cwd,
              emitted,
              structured,
              false,
            );
            if (backfill) {
              savePreviewState(args.widgetId, backfill);
            }
            let publishedEvent: BusEvent | null = null;
            if (action.resultTopic) {
              publishedEvent = {
                topic: action.resultTopic,
                payload: buildPreviewAiTopicPayload({
                  widgetId: args.widgetId,
                  action,
                  cwd,
                  rawText: emitted,
                  structured,
                  adopted: false,
                }),
                ts: Date.now(),
                source: `action:${args.widgetId}:${args.actionId}`,
              };
              emitPreviewBusEvent(publishedEvent);
              evaluatePreviewBusEventsAndEmit([publishedEvent]);
            }
            emitPreviewHostEvent(HOST_EVENT_NAMES.widgetAiEvent, {
              kind: 'completed',
              runId,
              widgetId: args.widgetId,
              actionId: args.actionId,
              label,
              cwd,
              text: emitted,
              structured,
              resultTopic: action.resultTopic ?? null,
              resultTarget: action.resultTarget ?? null,
              backfilledState: backfill,
              publishedEvent,
            });
          }
        }, 15 + stepDelay * (idx + 2)),
      );
    });
  }

  return { runId, widgetId: args.widgetId, actionId: args.actionId, label, cwd };
}

export function previewCancelWidgetAiAction(runId: string): boolean {
  const run = aiActionRuns.get(runId);
  if (!run) return false;
  for (const t of run.timers) window.clearTimeout(t);
  aiActionRuns.delete(runId);
  emitPreviewHostEvent(HOST_EVENT_NAMES.widgetAiEvent, {
    kind: 'cancelled',
    runId,
    widgetId: run.widgetId,
    actionId: run.actionId,
    label: run.label,
    cwd: run.cwd,
  });
  return true;
}

function previewSetNestedPath(
  root: Record<string, unknown>,
  segments: string[],
  value: unknown,
): void {
  let cursor = root;
  for (let i = 0; i < segments.length - 1; i += 1) {
    const seg = segments[i];
    if (PREVIEW_DANGEROUS_KEYS.has(seg)) return;
    const existing = cursor[seg];
    if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
      cursor[seg] = {};
    }
    cursor = cursor[seg] as Record<string, unknown>;
  }
  const leaf = segments[segments.length - 1];
  if (leaf && !PREVIEW_DANGEROUS_KEYS.has(leaf)) {
    cursor[leaf] = value;
  }
}

function previewApplyAiResult(
  currentState: Record<string, unknown>,
  action: ActionSpec,
  cwd: string,
  text: string,
  structured: unknown,
  adopted: boolean,
): Record<string, unknown> | null {
  const rawTarget = (action.resultTarget ?? '').trim();
  const isStateRoot = !rawTarget || rawTarget === 'state';
  const isStatePath = rawTarget.startsWith('state.');
  if (!adopted && !isStateRoot && !isStatePath) {
    return null;
  }
  const nextState: Record<string, unknown> = { ...currentState };
  const resultValue = structured !== null && structured !== undefined ? structured : text;

  if (isStatePath) {
    const segments = rawTarget.slice('state.'.length).split('.').filter(Boolean);
    if (segments.length > 0) {
      previewSetNestedPath(nextState, segments, resultValue);
    }
  } else if (structured && typeof structured === 'object' && !Array.isArray(structured)) {
    for (const [k, v] of Object.entries(structured as Record<string, unknown>)) {
      if (PREVIEW_DANGEROUS_KEYS.has(k)) continue;
      nextState[k] = v;
    }
    if (!('aiResult' in nextState)) {
      nextState.aiResult = text;
    }
  } else {
    nextState.aiResult = text;
  }

  nextState.aiActionMeta = {
    actionId: action.id,
    label: action.label,
    cwd,
    adopted,
    updatedAt: Date.now(),
  };
  return nextState;
}

export function previewAdoptWidgetAiAction(args: AdoptWidgetAiActionArgs): AiActionBackfillOutcome {
  const bundle = previewListWidgetsWithState(null).find(
    (b) => b.package.manifest.id === args.widgetId,
  );
  const action = (bundle?.package.manifest.actions ?? []).find((a) => a.id === args.actionId);
  if (!action) {
    return { backfilledState: null, publishedEvent: null };
  }
  const backfilledState = previewApplyAiResult(
    previewToPlainRecord(args.currentState),
    action,
    args.cwd,
    args.text,
    args.structured,
    true,
  );
  if (backfilledState) {
    savePreviewState(args.widgetId, backfilledState);
  }
  let publishedEvent: BusEvent | null = null;
  if (action.resultTopic) {
    publishedEvent = {
      topic: action.resultTopic,
      payload: buildPreviewAiTopicPayload({
        widgetId: args.widgetId,
        action,
        cwd: args.cwd,
        rawText: args.text,
        structured: args.structured,
        adopted: true,
      }),
      ts: Date.now(),
      source: `action:${args.widgetId}:${args.actionId}`,
    };
    emitPreviewBusEvent(publishedEvent);
    evaluatePreviewBusEventsAndEmit([publishedEvent]);
  }
  return { backfilledState, publishedEvent };
}

function findPackageById(widgetId: string): WidgetPackage {
  const match = previewListWidgetsWithState(null).find((b) => b.package.manifest.id === widgetId);
  if (!match) throw new Error(`Widget '${widgetId}' not found`);
  return match.package;
}

function buildLiveLogicJs(artifact: WidgetArtifactMeta, proposal: ArtifactLiveProposal): string {
  const custom = proposal.logicJs?.trim();
  if (custom) return custom;
  return `export function onEvent(event, state) {
  const safeState = state && typeof state === 'object' ? { ...state } : {};
  const payload = event && event.payload !== undefined ? event.payload : null;
  const ts = event && typeof event.ts === 'number' ? event.ts : Date.now();
  safeState.lastUpdatedAt = ts;
  safeState.livePulseTs = ts;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ...safeState, liveData: payload };
  }
  if (typeof payload.title === 'string' && payload.title.trim()) safeState.title = payload.title.trim();
  if (typeof payload.subtitle === 'string' && payload.subtitle.trim()) safeState.subtitle = payload.subtitle.trim();
  if (typeof payload.badge === 'string' && payload.badge.trim()) safeState.badge = payload.badge.trim();
  if (typeof payload.badgeTone === 'string' && payload.badgeTone.trim()) safeState.badgeTone = payload.badgeTone.trim();
  if (typeof payload.footer === 'string' && payload.footer.trim()) safeState.footer = payload.footer.trim();
  if (Array.isArray(payload.blocks) && payload.blocks.length > 0) safeState.blocks = payload.blocks;
  if (${JSON.stringify(artifact.kind)} === 'pr' && payload.pr && typeof payload.pr === 'object') {
    safeState.pr = { ...(safeState.pr && typeof safeState.pr === 'object' ? safeState.pr : {}), ...payload.pr };
  }
  return { ...safeState, liveData: payload };
}
export function toContext(state) { return state; }`;
}

export function previewActivateArtifactLive(args: {
  widgetId: string;
  enableFeedback?: boolean | null;
}): WidgetPackage {
  const pkg = findPackageById(args.widgetId);
  const artifact = pkg.manifest.artifact;
  const proposal = artifact?.liveProposal;
  if (!artifact || !proposal) throw new Error('Artifact does not declare a live proposal');
  const nextArtifact: WidgetArtifactMeta = { ...artifact, liveStatus: 'active' };
  const sources = (proposal.sources ?? []).filter((s) => s.type !== 'push');
  const topicSet = new Set<string>(proposal.topics ?? []);
  for (const s of proposal.sources ?? []) {
    if (s.topic?.trim()) topicSet.add(s.topic.trim());
  }
  const updated: WidgetPackage = {
    ...pkg,
    manifest: {
      ...pkg.manifest,
      permissions: {
        network: [...(proposal.permissions?.network ?? [])],
        commands: [...(proposal.permissions?.commands ?? [])],
        resolvers: [...(proposal.permissions?.resolvers ?? [])],
      },
      sources,
      resolvers: [...(proposal.resolvers ?? [])],
      topics: Array.from(topicSet),
      actions: [...(proposal.actions ?? [])],
      artifact: nextArtifact,
    },
    logicJs: buildLiveLogicJs(nextArtifact, proposal),
  };
  upsertPreviewCustomPackage(updated);
  syncPreviewArtifactFeedbackRules('sync', updated, args.enableFeedback ?? true);
  if ((updated.manifest.sources?.length ?? 0) > 0) {
    previewRefreshArtifactLive(args.widgetId);
  }
  return updated;
}

export function previewSetArtifactFeedbackEnabled(
  widgetId: string,
  enabled: boolean,
): NotificationRule[] {
  const pkg = findPackageById(widgetId);
  return syncPreviewArtifactFeedbackRules(enabled ? 'sync' : 'disable', pkg, enabled);
}

export function previewPauseArtifactLive(widgetId: string): WidgetPackage {
  const pkg = findPackageById(widgetId);
  const artifact = pkg.manifest.artifact;
  if (!artifact) throw new Error('Widget is not a deliverable artifact');
  const updated: WidgetPackage = {
    ...pkg,
    manifest: {
      ...pkg.manifest,
      permissions: { network: [], commands: [], resolvers: [] },
      sources: [],
      resolvers: [],
      topics: [],
      actions: [],
      artifact: { ...artifact, liveStatus: 'static' },
    },
    logicJs:
      'export function onEvent(_event, state) { return state; }\nexport function toContext(state) { return state; }',
  };
  upsertPreviewCustomPackage(updated);
  syncPreviewArtifactFeedbackRules('disable', widgetId);
  return updated;
}

export function previewRefreshArtifactLive(widgetId: string): boolean {
  const bundle = previewListWidgetsWithState(null).find((b) => b.package.manifest.id === widgetId);
  if (!bundle) return false;
  const seq = (liveRefreshSeq[widgetId] ?? 0) + 1;
  liveRefreshSeq[widgetId] = seq;
  const now = Date.now();
  const topic = (bundle.package.manifest.topics ?? [])[0] ?? 'artifact.live';
  const kind = bundle.package.manifest.artifact?.kind ?? 'rich';
  const timeLabel = new Date(now).toISOString().slice(11, 19);
  const currentState = previewToPlainRecord(bundle.state?.state);
  let event: BusEvent;
  if (kind === 'pr') {
    const existingBlocks = Array.isArray(currentState.blocks) ? currentState.blocks : [];
    const nextBlocks = existingBlocks.map((blk) => {
      if (
        blk &&
        typeof blk === 'object' &&
        (blk as Record<string, unknown>).type === 'row' &&
        Array.isArray((blk as Record<string, unknown>).children)
      ) {
        return {
          ...(blk as Record<string, unknown>),
          children: ((blk as Record<string, unknown>).children as Array<Record<string, unknown>>).map(
            (child) =>
              child.label === 'CI'
                ? { ...child, value: `passed #${seq}`, tone: 'success' }
                : child,
          ),
        };
      }
      return blk;
    });
    event = {
      topic,
      ts: now,
      source: `preview:live:${widgetId}`,
      payload: {
        badge: 'APPROVED',
        badgeTone: 'success',
        footer: `Synced · #${seq} (${timeLabel})`,
        blocks: nextBlocks.length > 0 ? nextBlocks : undefined,
        pr: { status: 'approved', ci: `passed #${seq}`, reviewDecision: 'APPROVED' },
      },
    };
  } else {
    event = {
      topic,
      ts: now,
      source: `preview:live:${widgetId}`,
      payload: {
        badge: `LIVE #${seq}`,
        badgeTone: 'success',
        footer: `Synced · #${seq} (${timeLabel})`,
      },
    };
  }
  const dispatch = () => {
    emitPreviewBusEvent(event);
    evaluatePreviewBusEventsAndEmit([event]);
  };
  if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
    window.setTimeout(dispatch, 0);
  } else {
    dispatch();
  }
  return true;
}

export function previewPromoteArtifact(widgetId: string): WidgetPackage {
  const pkg = findPackageById(widgetId);
  const artifact = pkg.manifest.artifact;
  if (!artifact) throw new Error('Widget is not a deliverable artifact');
  const wasActive = artifact.liveStatus === 'active';
  const updated: WidgetPackage = {
    ...pkg,
    manifest: {
      ...pkg.manifest,
      permissions: wasActive
        ? pkg.manifest.permissions
        : { network: [], commands: [], resolvers: [] },
      sources: wasActive ? pkg.manifest.sources : [],
      resolvers: wasActive ? (pkg.manifest.resolvers ?? []) : [],
      topics: wasActive ? pkg.manifest.topics : [],
      actions: wasActive ? pkg.manifest.actions : [],
      artifact: null,
    },
  };
  upsertPreviewCustomPackage(updated);
  return updated;
}

export function previewArchiveArtifact(widgetId: string): WidgetPackage {
  let pkg = findPackageById(widgetId);
  if (!pkg.manifest.artifact) throw new Error('Widget is not a deliverable artifact');
  if (pkg.manifest.artifact.liveStatus === 'active') {
    pkg = previewPauseArtifactLive(widgetId);
  }
  const layouts = loadPreviewLayoutsByCanvas();
  const sourceCanvasId =
    Object.entries(layouts).find(([, list]) =>
      list.some((item) => item.widgetId === widgetId && item.visible !== false),
    )?.[0] ??
    pkg.manifest.artifact!.archivedFromCanvasId?.trim() ??
    loadDesktopSettings().activeCanvasId ??
    'default';

  const updated: WidgetPackage = {
    ...pkg,
    manifest: {
      ...pkg.manifest,
      artifact: {
        ...pkg.manifest.artifact!,
        archivedAt: Date.now(),
        archivedFromCanvasId: sourceCanvasId,
      },
    },
  };
  upsertPreviewCustomPackage(updated);
  const nextLayouts: Record<string, CanvasLayoutItem[]> = {};
  for (const [cid, list] of Object.entries(layouts)) {
    nextLayouts[cid] = list.map((item) =>
      item.widgetId === widgetId ? { ...item, visible: false } : item,
    );
  }
  savePreviewLayoutsByCanvas(nextLayouts);
  return updated;
}

export function previewRestoreArtifact(args: {
  widgetId: string;
  fallbackCanvasId?: string | null;
}): WidgetBundle {
  const pkg = findPackageById(args.widgetId);
  if (!pkg.manifest.artifact) throw new Error('Widget is not a deliverable artifact');
  const canvases = loadPreviewCanvases();
  const available = new Set(canvases.map((c) => c.id));
  const preferred = pkg.manifest.artifact.archivedFromCanvasId?.trim();
  const targetCanvasId =
    preferred && available.has(preferred) ? preferred : args.fallbackCanvasId?.trim() || 'default';

  const restoredPkg: WidgetPackage = {
    ...pkg,
    manifest: {
      ...pkg.manifest,
      artifact: { ...pkg.manifest.artifact, archivedAt: null },
    },
  };
  upsertPreviewCustomPackage(restoredPkg);

  const layoutsByCanvas = loadPreviewLayoutsByCanvas();
  const curLayouts = layoutsByCanvas[targetCanvasId] ?? [];
  const maxZ = curLayouts.reduce((m, i) => Math.max(m, i.zIndex ?? 0), 0);
  const existing = curLayouts.find((i) => i.widgetId === args.widgetId);
  const nextLayout: CanvasLayoutItem = existing
    ? { ...existing, canvasId: targetCanvasId, visible: true, zIndex: maxZ + 1 }
    : {
        canvasId: targetCanvasId,
        widgetId: args.widgetId,
        x: 80,
        y: 100,
        w: restoredPkg.manifest.defaultSize.w,
        h: restoredPkg.manifest.defaultSize.h,
        visible: true,
        zIndex: maxZ + 1,
        pinned: false,
      };
  savePreviewLayoutsByCanvas(previewUpsertCanvasLayoutMap(layoutsByCanvas, nextLayout));
  return {
    package: restoredPkg,
    layout: nextLayout,
    allowAiRead: restoredPkg.manifest.allowAiRead ?? true,
    config: null,
    state: null,
  };
}

export function previewListArchivedArtifacts(): WidgetBundle[] {
  return previewListWidgetsWithState(null).filter((b) => {
    const at = b.package.manifest.artifact?.archivedAt;
    return typeof at === 'number' && Number.isFinite(at) && at > 0;
  });
}

export function previewClearArchivedArtifacts(confirmed: boolean): AffectedArtifactsSummary {
  if (!confirmed) {
    return { action: 'delete', count: 0, widgetIds: [] };
  }
  const archived = previewListArchivedArtifacts();
  const ids = archived.map((b) => b.package.manifest.id);
  for (const id of ids) {
    previewDeleteWidget(id);
  }
  return { action: 'delete', count: ids.length, widgetIds: ids };
}

export function previewExportArtifactFile(widgetId: string): ArtifactFileExportResult {
  const bundle = previewListWidgetsWithState(null).find((b) => b.package.manifest.id === widgetId);
  if (!bundle) throw new Error(`Artifact '${widgetId}' not found`);
  const artifact = bundle.package.manifest.artifact;
  if (!artifact) throw new Error(`Widget '${widgetId}' is not an artifact`);
  const state = previewToPlainRecord(bundle.state?.state);
  const content =
    artifact.kind === 'html'
      ? bundle.package.viewHtml ?? (typeof state.html === 'string' ? state.html : '')
      : typeof state.markdown === 'string'
        ? state.markdown
        : typeof state.content === 'string'
          ? state.content
          : JSON.stringify(state, null, 2);
  if (!content) throw new Error('empty artifact content');
  const ext = artifact.kind === 'html' ? 'html' : 'md';
  const baseName = (bundle.package.manifest.name || artifact.artifactId || 'artifact')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const filename = `${baseName || 'artifact'}.${ext}`;
  const mime = ext === 'html' ? 'text/html;charset=utf-8' : 'text/markdown;charset=utf-8';
  if (typeof document !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return { cancelled: false, filename, path: null, saved: true, sizeBytes: content.length };
}

interface StoredSharedResolver {
  spec: SharedResolverSpec;
  status?: {
    cached?: boolean;
    consecutiveFailures?: number;
    circuitOpen?: boolean;
    lastError?: string | null;
    cachedExpiresInSec?: number | null;
  };
}

function readSharedResolvers(): StoredSharedResolver[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(PREVIEW_SHARED_RESOLVERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item): StoredSharedResolver | null => {
        if (!item || typeof item !== 'object') return null;
        if ('spec' in item && item.spec && typeof item.spec === 'object') {
          return item as StoredSharedResolver;
        }
        if ('id' in item && 'name' in item) {
          return { spec: item as SharedResolverSpec };
        }
        return null;
      })
      .filter((e): e is StoredSharedResolver => e !== null);
  } catch {
    return [];
  }
}

function writeSharedResolvers(entries: StoredSharedResolver[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREVIEW_SHARED_RESOLVERS_KEY, JSON.stringify(entries));
  } catch {
    // Ignore storage errors
  }
}

function toSharedResolverSummary(
  entry: StoredSharedResolver,
  bundles: readonly WidgetBundle[],
): SharedResolverSummary {
  const { spec } = entry;
  const hasSensitiveVars = (spec.steps ?? []).some((step) =>
    (step.extract ?? []).some((ex) => ex.sensitive !== false),
  );
  const exportedVarNames: string[] = [];
  for (const step of spec.steps ?? []) {
    for (const ex of step.extract ?? []) {
      if (ex.name && !exportedVarNames.includes(ex.name)) exportedVarNames.push(ex.name);
    }
  }
  const referencedWidgetIds: string[] = [];
  for (const b of bundles) {
    const m = b.package.manifest;
    const refs = [...(m.permissions?.resolvers ?? []), ...(m.artifact?.liveProposal?.permissions?.resolvers ?? [])];
    if (refs.includes(spec.id)) referencedWidgetIds.push(m.id);
  }
  referencedWidgetIds.sort();
  const st = entry.status ?? {};
  return {
    spec,
    status: {
      cached: Boolean(st.cached),
      consecutiveFailures: st.consecutiveFailures ?? 0,
      circuitOpen: Boolean(st.circuitOpen),
      lastError: st.lastError ?? null,
      cachedExpiresInSec: st.cached ? (st.cachedExpiresInSec ?? spec.cacheTtlSec ?? 300) : null,
    },
    hasSensitiveVars,
    exportedVarNames,
    referencedWidgetIds,
    referencedWidgetCount: referencedWidgetIds.length,
  };
}

export function previewListSharedResolvers(): SharedResolverSummary[] {
  const bundles = previewListWidgetsWithState(null);
  return readSharedResolvers().map((e) => toSharedResolverSummary(e, bundles));
}

export function previewSaveSharedResolver(spec: SharedResolverSpec): SharedResolverSummary {
  const now = Date.now();
  const entries = readSharedResolvers();
  const idx = entries.findIndex((e) => e.spec.id === spec.id);
  const nextEntry: StoredSharedResolver = {
    spec: {
      ...spec,
      createdAt: idx >= 0 ? (entries[idx].spec.createdAt ?? now) : now,
      updatedAt: now,
    },
    status: { cached: false, consecutiveFailures: 0, circuitOpen: false, lastError: null },
  };
  if (idx >= 0) entries[idx] = nextEntry;
  else entries.unshift(nextEntry);
  writeSharedResolvers(entries);
  return toSharedResolverSummary(nextEntry, previewListWidgetsWithState(null));
}

export function previewDeleteSharedResolver(id: string): boolean {
  const entries = readSharedResolvers();
  const next = entries.filter((e) => e.spec.id !== id);
  writeSharedResolvers(next);
  return next.length !== entries.length;
}

export function previewResetSharedResolver(id: string): SharedResolverSummary {
  const entries = readSharedResolvers();
  const target = entries.find((e) => e.spec.id === id);
  if (!target) throw new Error(`Shared resolver '${id}' not found`);
  target.status = {
    cached: false,
    consecutiveFailures: 0,
    circuitOpen: false,
    lastError: null,
    cachedExpiresInSec: null,
  };
  writeSharedResolvers(entries);
  return toSharedResolverSummary(target, previewListWidgetsWithState(null));
}

export function previewTestSharedResolver(args: {
  id: string | null;
  spec: SharedResolverSpec | null;
}): SharedResolverTestResult {
  const entries = readSharedResolvers();
  const existing = args.id ? entries.find((e) => e.spec.id === args.id) : undefined;
  const spec = args.spec ?? existing?.spec;
  if (!spec) throw new Error(`Shared resolver '${args.id ?? ''}' not found`);
  const vars = (spec.steps ?? []).flatMap((step) =>
    (step.extract ?? []).map((ex) => ({
      name: ex.name,
      sensitive: ex.sensitive !== false,
      preview: ex.sensitive !== false ? '••••••••' : `ok_${ex.name}`,
    })),
  );
  const status = {
    cached: true,
    consecutiveFailures: 0,
    circuitOpen: false,
    lastError: null,
    cachedExpiresInSec: spec.cacheTtlSec ?? 300,
  };
  if (existing) {
    existing.status = status;
    writeSharedResolvers(entries);
  }
  return { ok: true, resolverId: spec.id, elapsedMs: 18, vars, error: null, status };
}

export function previewPromoteWidgetResolverToShared(args: {
  widgetId: string;
  privateResolverId: string;
  sharedId: string;
  name: string | null;
  description: string | null;
  allowedTargetHosts: string[] | null;
}): PromoteWidgetResolverResult {
  const bundle = previewListWidgetsWithState(null).find(
    (b) => b.package.manifest.id === args.widgetId,
  );
  const priv = bundle?.package.manifest.resolvers?.find((r) => r.id === args.privateResolverId);
  if (!bundle || !priv) {
    throw new Error(`Private resolver '${args.privateResolverId}' not found on '${args.widgetId}'`);
  }
  const hosts = args.allowedTargetHosts?.length
    ? args.allowedTargetHosts
    : [...(bundle.package.manifest.permissions?.network ?? [])];
  const spec: SharedResolverSpec = {
    id: args.sharedId,
    name: args.name?.trim() || priv.label?.trim() || args.sharedId,
    description: args.description?.trim() || null,
    steps: priv.steps,
    cacheTtlSec: priv.cacheTtlSec ?? 300,
    ttlFrom: priv.ttlFrom ?? null,
    refreshSkewSec: priv.refreshSkewSec ?? null,
    failureThreshold: priv.failureThreshold ?? null,
    allowedTargetHosts: hosts,
    permissions: {
      network: [...(bundle.package.manifest.permissions?.network ?? [])],
      commands: [...(bundle.package.manifest.permissions?.commands ?? [])],
      resolvers: [],
    },
  };
  const shared = previewSaveSharedResolver(spec);
  return { sharedResolver: shared, updatedWidget: bundle.package };
}

export function previewArtifactGraphRead(args: ArtifactGraphReadArgs): GraphArtifactSnapshot {
  const bundle = previewListWidgetsWithState(null).find(
    (b) => b.package.manifest.artifact?.artifactId === args.artifactId,
  );
  const state = previewToPlainRecord(bundle?.state?.state);
  const graph = state.graph as GraphArtifactSnapshot | undefined;
  if (!graph || typeof graph !== 'object') {
    throw new Error(`Graph snapshot '${args.artifactId}' not found`);
  }
  return graph;
}

export function previewArtifactGraphFork(args: ArtifactGraphForkArgs): GraphForkResult {
  const bundle = previewListWidgetsWithState(null).find(
    (b) => b.package.manifest.artifact?.artifactId === args.artifactId,
  );
  if (!bundle) throw new Error(`Graph artifact '${args.artifactId}' not found`);
  const widgetId = bundle.package.manifest.id;
  const currentState = previewToPlainRecord(bundle.state?.state);
  const snapshot = currentState.graph as GraphArtifactSnapshot | undefined;
  if (!snapshot) throw new Error('Graph snapshot unavailable');

  const existingIds = new Set((snapshot.branches ?? []).map((b) => b.branchId));
  let idx = 1;
  while (existingIds.has(`fork-${idx}`)) idx += 1;
  const branchId = `fork-${idx}`;
  const now = Date.now();
  const sourceSessionId = bundle.package.manifest.artifact?.sourceSessionId ?? null;
  const settings = loadDesktopSettings();

  const spawned = previewAcpCreateSession({
    engine: args.engine || 'claude',
    cwd: args.cwd || settings.defaultCwd || '~/workspace/pulse-hub',
    title: `${args.title.trim() || branchId} · ${branchId}`,
    canvasId: settings.activeCanvasId ?? 'default',
    systemPrompt: `Forked Living Graph "${args.artifactId}" on branch "${branchId}" from ${args.fromBranch} @ Step ${args.fromSeq}.`,
  });
  if (sourceSessionId) {
    const allSessions = loadPreviewSessions().map((s) =>
      s.sessionId === spawned.sessionId ? { ...s, parentSessionId: sourceSessionId } : s,
    );
    savePreviewSessions(allSessions);
    spawned.parentSessionId = sourceSessionId;
  }

  const branch: GraphBranchMeta = {
    branchId,
    title: args.title.trim() || branchId,
    forkedFromBranch: args.fromBranch,
    forkedFromSeq: args.fromSeq,
    forkedFromNodeId: args.focusNodeId ?? null,
    sourceSessionId: spawned.sessionId,
    createdAt: now,
  };
  const firstForkSeq = args.fromSeq + 1;
  const forkNodeId = `fork-start-${branchId}`;
  const initialOp: GraphOpRecord = {
    seq: firstForkSeq,
    branchId,
    parentSeq: args.fromSeq > 0 ? args.fromSeq : null,
    ts: now,
    sessionId: spawned.sessionId,
    actor: branch.title,
    note: args.prompt?.trim() || branch.title,
    op: {
      op: 'add_node',
      id: forkNodeId,
      title: branch.title,
      summary: args.prompt?.trim() || null,
      status: 'active',
      groupId: null,
      sessionId: spawned.sessionId,
      tags: [branchId],
    },
  };
  const nextSnapshot: GraphArtifactSnapshot = {
    ...snapshot,
    activeBranchId: branchId,
    branches: [...(snapshot.branches ?? []), branch],
    opsByBranch: {
      ...(snapshot.opsByBranch ?? {}),
      [branchId]: [initialOp],
    },
  };
  const nextState = { ...currentState, graph: nextSnapshot };
  savePreviewState(widgetId, nextState);

  const truncatedContext = `[Living Graph Fork — artifactId: ${args.artifactId} | branchId: ${branchId} | forked from ${args.fromBranch} @ Step ${args.fromSeq}]\nNew branch goal: ${args.prompt?.trim() || branch.title}`;
  previewAcpSendSessionPrompt({
    sessionId: spawned.sessionId,
    text: truncatedContext,
  });
  const graphEvent: HubBusEvent<typeof HUB_TOPICS.graphPatched> = {
    topic: HUB_TOPICS.graphPatched,
    payload: {
      action: 'forked',
      widgetId,
      artifactId: args.artifactId,
      branchId,
      forkedFromBranch: args.fromBranch,
      forkedFromSeq: args.fromSeq,
      sessionId: spawned.sessionId,
      snapshot: nextSnapshot,
      state: nextState,
    },
    ts: now,
    source: 'preview:graph',
  };
  emitPreviewBusEvent(graphEvent);
  const acpEvent: HubBusEvent<typeof HUB_TOPICS.acpUpdated> = {
    topic: HUB_TOPICS.acpUpdated,
    payload: {},
    ts: now,
    source: 'preview:graph',
  };
  emitPreviewBusEvent(acpEvent);
  return {
    ok: true,
    artifactId: args.artifactId,
    widgetId,
    branch,
    session: spawned,
    truncatedContext,
  };
}

export function previewRichHistoryMeta(artifactId: string): RichArtifactHistoryMeta {
  const meta = getPreviewRichHistoryMeta(artifactId);
  if (!meta) {
    return { artifactId, widgetId: `com.pulsehub.artifact.${artifactId}`, totalSteps: 0, minSeq: 0, latestSeq: 0, steps: [] };
  }
  return meta;
}

export function previewRichStepRead(args: {
  artifactId: string;
  upToSeq?: number | null;
}): RichArtifactStepSnapshot {
  const snap = readPreviewRichStepSnapshot(args.artifactId, args.upToSeq);
  if (!snap) {
    throw new Error(`Rich artifact step not found for '${args.artifactId}'`);
  }
  return snap;
}

export function previewSearchWorkspaceContent(query: WorkspaceSearchQuery): WorkspaceSearchHit[] {
  const trimmed = query.query.trim();
  if (Array.from(trimmed).length < 2) return [];
  const limit = Math.min(30, Math.max(0, query.limit ?? 12));
  if (limit === 0) return [];
  const tokens = Array.from(new Set(trimmed.split(/\s+/).filter(Boolean))).slice(0, 8);
  if (tokens.length === 0) return [];

  const locale = getCurrentLocale();
  const canvases = loadPreviewCanvases();
  const canvasNameMap = new Map(canvases.map((c) => [c.id, resolveCanvasDisplayName(c, locale)]));
  const layoutsByCanvas = loadPreviewLayoutsByCanvas();
  const canvasFilter = query.canvasId?.trim() || null;
  const bundles = previewListWidgetsWithState(null);
  const scored: Array<{ score: number; hit: WorkspaceSearchHit }> = [];

  const matchText = (text: string): { score: number; snippet: string; matchRanges: Array<{ start: number; end: number }> } | null => {
    const lower = text.toLowerCase();
    let firstIdx = -1;
    let score = 0;
    for (const tok of tokens) {
      const idx = lower.indexOf(tok.toLowerCase());
      if (idx < 0) return null;
      if (firstIdx < 0 || idx < firstIdx) firstIdx = idx;
      score += 10;
    }
    const start = Math.max(0, firstIdx - 32);
    const snippet = (start > 0 ? '...' : '') + text.slice(start, start + 140);
    const ranges: Array<{ start: number; end: number }> = [];
    const snipLower = snippet.toLowerCase();
    for (const tok of tokens) {
      const idx = snipLower.indexOf(tok.toLowerCase());
      if (idx >= 0) ranges.push({ start: idx, end: idx + tok.length });
    }
    return { score, snippet, matchRanges: ranges };
  };

  for (const b of bundles) {
    const m = b.package.manifest;
    if (!m.artifact || (m.artifact.archivedAt != null && m.artifact.archivedAt > 0)) continue;
    let cid: string | null = null;
    if (canvasFilter) {
      if ((layoutsByCanvas[canvasFilter] ?? []).some((i) => i.widgetId === m.id)) cid = canvasFilter;
    } else {
      for (const [k, list] of Object.entries(layoutsByCanvas)) {
        if (list.some((i) => i.widgetId === m.id)) {
          cid = k;
          break;
        }
      }
    }
    if (!cid) continue;
    const rawText = JSON.stringify(b.state?.state ?? {});
    const match = matchText(rawText);
    if (!match) continue;
    scored.push({
      score: match.score,
      hit: {
        kind: 'artifact',
        targetId: m.id,
        canvasId: cid,
        canvasName: canvasNameMap.get(cid) ?? cid,
        title: m.name,
        artifactKind: m.artifact.kind,
        snippet: match.snippet,
        matchRanges: match.matchRanges,
        updatedAt: b.state?.updatedAt ?? 0,
        messageSeq: null,
      },
    });
  }

  const sessions = [...loadPreviewSessions()];
  const drawer = loadPreviewDrawerSession('claude', '~/workspace/pulse-hub', 'ask', 'default', false);
  sessions.push(drawer);
  for (const s of sessions) {
    if (s.archived || s.archivedAt != null) continue;
    if (!s.visible && s.sessionId !== 'acp-drawer') continue;
    const cid = s.canvasId || 'default';
    if (canvasFilter && cid !== canvasFilter) continue;
    const timeline = s.timeline ?? [];
    for (let i = timeline.length - 1; i >= 0; i -= 1) {
      const item = timeline[i] as { kind?: string; text?: string; ts?: number };
      if ((item.kind !== 'user' && item.kind !== 'assistant') || typeof item.text !== 'string') continue;
      const match = matchText(item.text);
      if (!match) continue;
      scored.push({
        score: match.score,
        hit: {
          kind: 'session',
          targetId: s.sessionId,
          canvasId: cid,
          canvasName: canvasNameMap.get(cid) ?? cid,
          title: s.title || s.sessionId,
          artifactKind: null,
          snippet: match.snippet,
          matchRanges: match.matchRanges,
          updatedAt: Math.max(item.ts ?? 0, s.updatedAt ?? 0),
          messageSeq: i + 1,
        },
      });
      break;
    }
  }

  scored.sort((a, b) => b.score - a.score || b.hit.updatedAt - a.hit.updatedAt);
  return scored.slice(0, limit).map((e) => e.hit);
}

function getCurrentHitlSnapshot(): HitlInboxSnapshot {
  if (!previewHitlSnapshot) {
    previewHitlSnapshot = loadPreviewHitlSnapshot();
  }
  return previewHitlSnapshot;
}

function saveHitlSnapshot(snapshot: HitlInboxSnapshot): void {
  previewHitlSnapshot = snapshot;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(PREVIEW_HITL_KEY, JSON.stringify(snapshot));
    } catch {
      // Ignore quota errors
    }
  }
}

export function previewListHitlCards(): HitlInboxSnapshot {
  return getCurrentHitlSnapshot();
}

export function previewSubmitHitlResponse(submission: HitlAskSubmission): HitlAskResult {
  const cur = getCurrentHitlSnapshot();
  const nextAsks = (cur.pendingAsks ?? []).filter((a) => a.requestId !== submission.requestId);
  const ephemeral = cur.ephemeralCards ?? [];
  const nextSnapshot: HitlInboxSnapshot = {
    pendingAsks: nextAsks,
    ephemeralCards: ephemeral,
    pendingAskCount: nextAsks.length,
    totalCount: nextAsks.length + ephemeral.length,
    hasAttention:
      nextAsks.some((a) => a.urgency === 'attention') ||
      ephemeral.some((c) => c.status === 'running' && c.urgency === 'attention'),
  };
  saveHitlSnapshot(nextSnapshot);
  return {
    requestId: submission.requestId,
    status: submission.status,
    choice: submission.choice ?? null,
    comment: submission.comment ?? null,
    values: submission.values,
    answeredAt: new Date().toISOString(),
  };
}

export function previewDismissHitlPresentCard(cardId: string): boolean {
  const cur = getCurrentHitlSnapshot();
  const pending = cur.pendingAsks ?? [];
  const prevEphemeral = cur.ephemeralCards ?? [];
  const nextEphemeral = prevEphemeral.filter((c) => c.cardId !== cardId);
  const nextSnapshot: HitlInboxSnapshot = {
    pendingAsks: pending,
    ephemeralCards: nextEphemeral,
    pendingAskCount: pending.length,
    totalCount: pending.length + nextEphemeral.length,
    hasAttention:
      pending.some((a) => a.urgency === 'attention') ||
      nextEphemeral.some((c) => c.status === 'running' && c.urgency === 'attention'),
  };
  saveHitlSnapshot(nextSnapshot);
  return nextEphemeral.length !== prevEphemeral.length;
}

export function previewClearCompletedPresentCards(): HitlClearResult {
  const cur = getCurrentHitlSnapshot();
  const pending = cur.pendingAsks ?? [];
  const prevEphemeral = cur.ephemeralCards ?? [];
  const nextEphemeral = prevEphemeral.filter((c) => c.status === 'running');
  const clearedCount = prevEphemeral.length - nextEphemeral.length;
  const snapshot: HitlInboxSnapshot = {
    pendingAsks: pending,
    ephemeralCards: nextEphemeral,
    pendingAskCount: pending.length,
    totalCount: pending.length + nextEphemeral.length,
    hasAttention:
      pending.some((a) => a.urgency === 'attention') ||
      nextEphemeral.some((c) => c.status === 'running' && c.urgency === 'attention'),
  };
  saveHitlSnapshot(snapshot);
  return { clearedCount, snapshot };
}

export function previewClearAllPresentCards(): HitlClearResult {
  const cur = getCurrentHitlSnapshot();
  const pending = cur.pendingAsks ?? [];
  const clearedCount = (cur.ephemeralCards ?? []).length;
  const snapshot: HitlInboxSnapshot = {
    pendingAsks: pending,
    ephemeralCards: [],
    pendingAskCount: pending.length,
    totalCount: pending.length,
    hasAttention: pending.some((a) => a.urgency === 'attention'),
  };
  saveHitlSnapshot(snapshot);
  return { clearedCount, snapshot };
}

export function previewGetAppUpdateState(): AppUpdateState {
  return previewUpdateState;
}

export function previewDownloadAndInstallAppUpdate(): AppUpdateState {
  if (
    previewUpdateState.status === 'available' &&
    previewUpdateState.availableRelease?.canInAppInstall
  ) {
    previewUpdateState = {
      ...previewUpdateState,
      status: 'downloading',
      progress: {
        downloadedBytes: 16_384_000,
        totalBytes: 25_600_000,
        percent: 64,
      },
      error: null,
    };
    emitPreviewHostEvent(HOST_EVENT_NAMES.appUpdateStateChanged, previewUpdateState);
    return previewUpdateState;
  }
  throw new Error('Command \'download_and_install_app_update\' is not supported in preview');
}

export function previewSkipAppUpdateVersion(version: string | null): DesktopSettings {
  const settings = loadDesktopSettings();
  const next: DesktopSettings = { ...settings, skippedUpdateVersion: version };
  saveDesktopSettings(next);
  return next;
}

export function previewListBusTopicsForWorkspace(): ReturnType<typeof previewListBusTopics> {
  return previewListBusTopics(previewListWidgetsWithState(null));
}
