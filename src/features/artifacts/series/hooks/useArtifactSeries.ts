import { useEffect, useState, useSyncExternalStore } from 'react';
import type { ArtifactSeriesHistoryResponse } from '@contracts';
import {
  ensureArtifactSeriesCountRequested,
  fetchArtifactSeriesHistory,
  getArtifactViewMode,
  getCachedArtifactSeriesCount,
  setArtifactViewMode,
  subscribeArtifactSeriesCounts,
  subscribeArtifactViewMode,
  type ArtifactViewMode,
} from '../model/seriesHistory';
import type { SeriesTrendWindow } from '../model/artifactSeries';

export function useArtifactSeriesCount(seriesKey: string | null | undefined): number {
  const clean = seriesKey?.trim() ?? '';
  useEffect(() => {
    if (clean) {
      ensureArtifactSeriesCountRequested(clean);
    }
  }, [clean]);
  return useSyncExternalStore(
    subscribeArtifactSeriesCounts,
    () => (clean ? getCachedArtifactSeriesCount(clean) : 0),
    () => 0,
  );
}

export function useArtifactViewMode(
  widgetId: string,
): [ArtifactViewMode, (next: ArtifactViewMode) => void] {
  const mode = useSyncExternalStore(
    subscribeArtifactViewMode,
    () => getArtifactViewMode(widgetId),
    () => 'latest' as ArtifactViewMode,
  );
  return [
    mode,
    (next: ArtifactViewMode) => {
      setArtifactViewMode(widgetId, next);
    },
  ];
}

export interface UseArtifactSeriesHistoryResult {
  data: ArtifactSeriesHistoryResponse | null;
  loading: boolean;
  error: boolean;
}

export function useArtifactSeriesHistory(
  artifactId: string,
  seriesKey: string | null | undefined,
  windowSize: SeriesTrendWindow,
  artifactVersion: number,
  enabled: boolean,
): UseArtifactSeriesHistoryResult {
  const [state, setState] = useState<UseArtifactSeriesHistoryResult>({
    data: null,
    loading: enabled,
    error: false,
  });

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    setState((prev) => ({ data: prev.data, loading: true, error: false }));
    void fetchArtifactSeriesHistory(artifactId, seriesKey, windowSize).then((res) => {
      if (cancelled) return;
      if (!res) {
        setState({ data: null, loading: false, error: true });
      } else {
        setState({ data: res, loading: false, error: false });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [artifactId, seriesKey, windowSize, artifactVersion, enabled]);

  return state;
}
