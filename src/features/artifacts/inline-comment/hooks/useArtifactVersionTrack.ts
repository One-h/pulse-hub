import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { ResolvedLocale } from '@shared/i18n';
import {
  defaultArtifactVersionHistoryStore,
  type ArtifactVersionHistoryStore,
  type ArtifactVersionSnapshot,
  type ArtifactVersionTrackRecord,
} from '../model/artifactVersionHistory';

export interface UseArtifactVersionTrackResult {
  record: ArtifactVersionTrackRecord;
  viewingVersion: number | null;
  isPreviewingHistory: boolean;
  previewSnapshot: ArtifactVersionSnapshot | null;
  selectVersion: (version: number | null) => void;
  dismissNotice: () => void;
}

export function useArtifactVersionTrack(params: {
  artifactId: string;
  version: number;
  title: string;
  widgetState: Record<string, unknown>;
  locale?: ResolvedLocale;
  store?: ArtifactVersionHistoryStore;
}): UseArtifactVersionTrackResult {
  const {
    artifactId,
    version,
    title,
    widgetState,
    locale,
    store = defaultArtifactVersionHistoryStore,
  } = params;

  const record = useSyncExternalStore(
    useCallback((onStoreChange: () => void) => store.subscribe(artifactId, onStoreChange), [artifactId, store]),
    () => store.getRecord(artifactId),
    () => store.getRecord(artifactId),
  );

  useEffect(() => {
    if (!artifactId.trim()) return;
    store.observe({ artifactId, version, title, state: widgetState, locale });
  }, [artifactId, locale, store, title, version, widgetState]);

  const safeViewingVersion =
    record.viewingVersion !== null && record.viewingVersion !== version
      ? record.viewingVersion
      : null;

  const previewSnapshot =
    safeViewingVersion !== null
      ? record.versions.find((v) => v.version === safeViewingVersion) ?? null
      : null;

  const selectVersion = useCallback(
    (nextVersion: number | null) => {
      store.setViewingVersion(artifactId, nextVersion === version ? null : nextVersion);
    },
    [artifactId, store, version],
  );

  const dismissNotice = useCallback(() => {
    store.dismissNotice(artifactId);
  }, [artifactId, store]);

  return {
    record,
    viewingVersion: safeViewingVersion,
    isPreviewingHistory: previewSnapshot !== null,
    previewSnapshot,
    selectVersion,
    dismissNotice,
  };
}
