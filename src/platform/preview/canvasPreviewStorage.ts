import {
  buildPreviewSeedEvents,
  buildPreviewSeedInitialStates,
  loadPreviewAiReadOverrides,
  loadPreviewBundles,
  loadPreviewLayoutsByCanvas,
  loadPreviewSecretKeys,
  loadPreviewViewportsByCanvas,
  removePreviewViewport,
  savePreviewCanvases,
  savePreviewConfig,
  savePreviewLayout,
  savePreviewLayoutsByCanvas,
  savePreviewSecretKeyName,
  savePreviewState,
  savePreviewViewport,
  savePreviewWidgetAiRead,
} from './browserPreview';
import {
  previewProjectBundlesForCanvas as projectBundlesForCanvas,
  previewResolveWidgetConfig as resolveWidgetConfig,
  previewToPlainRecord as toPlainRecord,
  type PreviewViewportState as ViewportState,
} from './previewHelpers';
import {
  HUB_SYNTHETIC_TOPICS,
  type BusEvent,
  type CanvasInfo,
  type CanvasLayoutItem,
  type DesktopSettings,
  type WidgetBundle,
} from '@contracts';
import { buildSampleEventsForWidget } from './previewRuntime';
import { getCurrentLocale } from '@shared/i18n';
import { isTauriRuntime } from '../runtime';

export function formatActionResponseSummary(response: unknown): string {
  if (response == null || response === '') return '';
  if (typeof response === 'string') {
    const trimmed = response.trim();
    return trimmed ? ` · ${trimmed.slice(0, 60)}` : '';
  }
  if (typeof response === 'object' && !Array.isArray(response)) {
    const rec = response as Record<string, unknown>;
    if (typeof rec.message === 'string' && rec.message.trim()) {
      return ` · ${rec.message.trim().slice(0, 60)}`;
    }
    if (typeof rec.status === 'string' && rec.status.trim()) {
      return ` · ${rec.status.trim()}`;
    }
  }
  return '';
}

export function loadInitialPreviewLayouts(): Record<string, CanvasLayoutItem[]> {
  return isTauriRuntime() ? {} : loadPreviewLayoutsByCanvas();
}

export function loadInitialPreviewViewports(): Record<string, ViewportState> {
  return isTauriRuntime() ? {} : loadPreviewViewportsByCanvas();
}

export function loadInitialPreviewSecretKeys(): string[] {
  return isTauriRuntime() ? [] : loadPreviewSecretKeys();
}

export function resolvePreviewBundlesForCanvas(
  currentBundles: readonly WidgetBundle[],
  layoutsByCanvas: Record<string, CanvasLayoutItem[]>,
  targetCanvasId: string,
): WidgetBundle[] {
  const basePreview = loadPreviewBundles();
  const aiReadOverrides = loadPreviewAiReadOverrides();
  const baseIds = new Set(basePreview.map((b) => b.package.manifest.id));
  const extraInstalled = currentBundles
    .filter((b) => !baseIds.has(b.package.manifest.id))
    .map((b) => {
      const id = b.package.manifest.id;
      const allowAiRead =
        typeof aiReadOverrides[id] === 'boolean'
          ? aiReadOverrides[id]
          : (b.allowAiRead ?? b.package.manifest.allowAiRead ?? true);
      return { ...b, allowAiRead };
    });
  return projectBundlesForCanvas([...basePreview, ...extraInstalled], layoutsByCanvas, targetCanvasId);
}

export function extractBundleStatesAndConfigs(list: readonly WidgetBundle[]): {
  states: Record<string, Record<string, unknown>>;
  configs: Record<string, Record<string, unknown>>;
} {
  const states: Record<string, Record<string, unknown>> = {};
  const configs: Record<string, Record<string, unknown>> = {};
  for (const b of list) {
    const id = b.package.manifest.id;
    if (b.state?.state !== undefined && b.state.state !== null) {
      states[id] = toPlainRecord(b.state.state);
    }
    configs[id] = resolveWidgetConfig(
      b.package.manifest.configSchema,
      b.config?.config != null ? toPlainRecord(b.config.config) : null,
    );
  }
  return { states, configs };
}

export function buildConfigReevalEvent(
  bundle: WidgetBundle,
  currentState: Record<string, unknown>,
  prevEvent: BusEvent | undefined,
  isTauri: boolean,
  now = Date.now(),
): { eventToRun: BusEvent; previewFallbackEvent: BusEvent | undefined } {
  const widgetId = bundle.package.manifest.id;
  const previewFallbackEvent = !isTauri
    ? buildSampleEventsForWidget(widgetId, now, getCurrentLocale())[0]
    : undefined;
  const eventToRun: BusEvent = prevEvent
    ? { ...prevEvent, ts: now, source: 'ui:config' }
    : previewFallbackEvent
      ? { ...previewFallbackEvent, ts: now, source: 'ui:config' }
      : {
          topic: (bundle.package.manifest.topics ?? [])[0] ?? HUB_SYNTHETIC_TOPICS.configUpdated,
          payload: currentState,
          ts: now,
          source: 'ui:config',
        };
  return { eventToRun, previewFallbackEvent };
}

export function cleanupDeletedCanvasSettings(
  prev: DesktopSettings,
  canvasId: string,
): DesktopSettings {
  const nextActiveCanvasId = prev.activeCanvasId === canvasId ? 'default' : prev.activeCanvasId;
  const es = prev.edgeSummon;
  const edgeChanged =
    es?.left?.canvasId === canvasId ||
    es?.right?.canvasId === canvasId ||
    es?.top?.canvasId === canvasId ||
    es?.bottom?.canvasId === canvasId;
  if (nextActiveCanvasId === prev.activeCanvasId && !edgeChanged) {
    return prev;
  }
  return {
    ...prev,
    activeCanvasId: nextActiveCanvasId,
    edgeSummon: es
      ? {
          left: es.left?.canvasId === canvasId ? { ...es.left, canvasId: 'default' } : es.left,
          right: es.right?.canvasId === canvasId ? { ...es.right, canvasId: 'default' } : es.right,
          top: es.top?.canvasId === canvasId ? { ...es.top, canvasId: 'default' } : es.top,
          bottom: es.bottom?.canvasId === canvasId ? { ...es.bottom, canvasId: 'default' } : es.bottom,
        }
      : prev.edgeSummon,
  };
}

export function persistPreviewCanvases(next: CanvasInfo[]): void {
  savePreviewCanvases(next);
}

export function persistPreviewLayouts(next: Record<string, CanvasLayoutItem[]>): void {
  savePreviewLayoutsByCanvas(next);
}

export function persistPreviewLayoutItems(items: readonly CanvasLayoutItem[]): void {
  for (const item of items) {
    savePreviewLayout(item);
  }
}

export function persistPreviewViewport(canvasId: string, viewport: ViewportState): void {
  savePreviewViewport(canvasId, viewport);
}

export function removePreviewCanvasViewport(canvasId: string): void {
  removePreviewViewport(canvasId);
}

export function persistPreviewWidgetState(widgetId: string, nextState: Record<string, unknown>): void {
  savePreviewState(widgetId, nextState);
}

export function persistPreviewConfig(widgetId: string, nextConfig: Record<string, unknown>): void {
  savePreviewConfig(widgetId, nextConfig);
}

export function persistPreviewWidgetAiRead(widgetId: string, allowAiRead: boolean): void {
  savePreviewWidgetAiRead(widgetId, allowAiRead);
}

export function persistPreviewSecretKey(cleanKey: string): string[] {
  return savePreviewSecretKeyName(cleanKey);
}

export { buildPreviewSeedEvents, buildPreviewSeedInitialStates, loadPreviewSecretKeys };
