import type { BusEvent, WidgetBundle } from '@contracts';
import { toPlainRecord } from '@shared/lib/plainRecord';
import { resolveWidgetConfig } from '../catalog/configSchema';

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
  fallbackEvent?: BusEvent | null,
  now = Date.now(),
): BusEvent {
  if (prevEvent) {
    return { ...prevEvent, ts: now, source: 'ui:config' };
  }
  if (fallbackEvent) {
    return { ...fallbackEvent, ts: now, source: 'ui:config' };
  }
  return {
    topic: (bundle.package.manifest.topics ?? [])[0] ?? 'hub.config.updated',
    payload: currentState,
    ts: now,
    source: 'ui:config',
  };
}
