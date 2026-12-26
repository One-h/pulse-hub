import { readArtifactSeriesCounts, readArtifactSeriesHistory } from '@platform/api/rich';
import type { ArtifactSeriesHistoryResponse } from '@contracts';

export type ArtifactViewMode = 'latest' | 'trend';

const countsBySeriesKey = new Map<string, number>();
const pendingKeys = new Set<string>();
const requestedKeys = new Set<string>();
const countListeners = new Set<() => void>();
let flushScheduled = false;

const viewModeByWidgetId = new Map<string, ArtifactViewMode>();
const viewModeListeners = new Set<() => void>();

function notifyCountListeners(): void {
  for (const listener of countListeners) {
    listener();
  }
}

function notifyViewModeListeners(): void {
  for (const listener of viewModeListeners) {
    listener();
  }
}

async function flushPendingSeriesCounts(): Promise<void> {
  flushScheduled = false;
  if (pendingKeys.size === 0) return;
  const batch = Array.from(pendingKeys);
  pendingKeys.clear();
  for (const key of batch) {
    requestedKeys.add(key);
  }
  try {
    const summaries = await readArtifactSeriesCounts({ seriesKeys: batch });
    let changed = false;
    const seen = new Set<string>();
    for (const item of summaries ?? []) {
      seen.add(item.seriesKey);
      if (countsBySeriesKey.get(item.seriesKey) !== item.snapshotCount) {
        countsBySeriesKey.set(item.seriesKey, item.snapshotCount);
        changed = true;
      }
    }
    for (const key of batch) {
      if (!seen.has(key) && !countsBySeriesKey.has(key)) {
        countsBySeriesKey.set(key, 0);
        changed = true;
      }
    }
    if (changed) {
      notifyCountListeners();
    }
  } catch {
    for (const key of batch) {
      if (!countsBySeriesKey.has(key)) {
        countsBySeriesKey.set(key, 0);
      }
    }
  }
}

/**
 * Coalesce header count checks across all mounted artifact cards into a single batch IPC call
 * (zero N+1 SQL queries).
 */
export function ensureArtifactSeriesCountRequested(seriesKey: string): void {
  const clean = seriesKey.trim();
  if (!clean) return;
  if (countsBySeriesKey.has(clean) || requestedKeys.has(clean) || pendingKeys.has(clean)) {
    return;
  }
  pendingKeys.add(clean);
  if (!flushScheduled) {
    flushScheduled = true;
    queueMicrotask(() => {
      void flushPendingSeriesCounts();
    });
  }
}

export function getCachedArtifactSeriesCount(seriesKey: string): number {
  return countsBySeriesKey.get(seriesKey.trim()) ?? 0;
}

export function updateArtifactSeriesCount(seriesKey: string, snapshotCount: number): void {
  const clean = seriesKey.trim();
  if (!clean || !Number.isFinite(snapshotCount)) return;
  const next = Math.max(0, Math.floor(snapshotCount));
  requestedKeys.add(clean);
  if (countsBySeriesKey.get(clean) !== next) {
    countsBySeriesKey.set(clean, next);
    notifyCountListeners();
  }
}

export function subscribeArtifactSeriesCounts(listener: () => void): () => void {
  countListeners.add(listener);
  return () => {
    countListeners.delete(listener);
  };
}

export function getArtifactViewMode(widgetId: string): ArtifactViewMode {
  return viewModeByWidgetId.get(widgetId) ?? 'latest';
}

export function setArtifactViewMode(widgetId: string, mode: ArtifactViewMode): void {
  if (!widgetId) return;
  const prev = viewModeByWidgetId.get(widgetId) ?? 'latest';
  if (prev === mode) return;
  if (mode === 'latest') {
    viewModeByWidgetId.delete(widgetId);
  } else {
    viewModeByWidgetId.set(widgetId, mode);
  }
  notifyViewModeListeners();
}

export function subscribeArtifactViewMode(listener: () => void): () => void {
  viewModeListeners.add(listener);
  return () => {
    viewModeListeners.delete(listener);
  };
}

export async function fetchArtifactSeriesHistory(
  artifactId: string,
  seriesKey: string | null | undefined,
  limit: number,
): Promise<ArtifactSeriesHistoryResponse | null> {
  const cleanArtifact = artifactId.trim();
  if (!cleanArtifact) return null;
  try {
    return await readArtifactSeriesHistory({
      artifactId: cleanArtifact,
      seriesKey: seriesKey?.trim() || null,
      limit,
    });
  } catch {
    return null;
  }
}

/** Clear module-level caches between unit tests. */
export function resetArtifactSeriesStoresForTests(): void {
  countsBySeriesKey.clear();
  pendingKeys.clear();
  requestedKeys.clear();
  viewModeByWidgetId.clear();
  flushScheduled = false;
  notifyCountListeners();
  notifyViewModeListeners();
}
