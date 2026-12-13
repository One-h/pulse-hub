import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { extractArtifactCopyText } from '../../canvas-runtime/artifactDeliverables';
import {
  collectVisibleFileBackedWidgetIds,
  extractSourceFilename,
  isFileBackedArtifact,
  resolveArtifactExportExtension,
  resolveArtifactExportFilename,
  triggerBrowserArtifactDownload,
  type ArtifactSourceUiState,
} from '../../canvas-runtime/artifactSourceFiles';
import type { ArtifactFileExportResult, ArtifactSourceReloadResult, DesktopSettings } from '@contracts';
import { toPlainRecord, type WidgetBundleDto } from '../../canvas-runtime/canvasSync';
import { getDictionary, resolveWidgetName } from '../../i18n';
import type { WidgetRuntimeStore } from '../../state/widgetRuntimeStore';
import { isTauriRuntime } from '../useDesktopSettings';
import type { ShowToastFn } from '../useToast';

export interface UseArtifactSourceFilesParams {
  bundles: WidgetBundleDto[];
  bundlesRef: React.MutableRefObject<WidgetBundleDto[]>;
  desktopSettingsRef: React.MutableRefObject<DesktopSettings>;
  widgetRuntimeStore: WidgetRuntimeStore;
  applyBundles: (
    nextOrUpdater: WidgetBundleDto[] | ((prev: WidgetBundleDto[]) => WidgetBundleDto[]),
  ) => WidgetBundleDto[];
  focusArtifactWidgetId: string | null;
  showToast: ShowToastFn;
}

export function useArtifactSourceFiles({
  bundles,
  bundlesRef,
  desktopSettingsRef,
  widgetRuntimeStore,
  applyBundles,
  focusArtifactWidgetId,
  showToast,
}: UseArtifactSourceFilesParams) {
  const [sourceStateByWidget, setSourceStateByWidget] = useState<
    Record<string, ArtifactSourceUiState>
  >({});
  const inFlightReloadsRef = useRef<Set<string>>(new Set());
  const inFlightFocusSyncRef = useRef(false);

  const setWidgetSourceUiState = useCallback(
    (widgetId: string, patch: Partial<ArtifactSourceUiState> & { status: ArtifactSourceUiState['status'] }) => {
      setSourceStateByWidget((prev) => ({
        ...prev,
        [widgetId]: {
          ...prev[widgetId],
          ...patch,
        },
      }));
    },
    [],
  );

  const applyReloadResultToStore = useCallback(
    (res: ArtifactSourceReloadResult) => {
      const wid = res.widgetId;
      const now = Date.now();
      if (res.status === 'updated') {
        if (res.state) {
          widgetRuntimeStore.setState(wid, toPlainRecord(res.state));
        }
        if (res.package) {
          const updatedPkg = res.package;
          applyBundles((prev) =>
            prev.map((item) => {
              if (item.package.manifest.id !== wid) return item;
              return {
                ...item,
                package: updatedPkg,
                state: res.state
                  ? { widgetId: wid, state: res.state, updatedAt: now }
                  : item.state,
              };
            }),
          );
        }
        setWidgetSourceUiState(wid, {
          status: 'synced',
          busy: false,
          error: null,
          checkedAt: now,
        });
      } else if (res.status === 'unchanged') {
        setWidgetSourceUiState(wid, {
          status: 'synced',
          busy: false,
          error: null,
          checkedAt: now,
        });
      } else if (res.status === 'missing') {
        setWidgetSourceUiState(wid, {
          status: 'missing',
          busy: false,
          error: res.error ?? null,
          checkedAt: now,
        });
      } else {
        setWidgetSourceUiState(wid, {
          status: 'invalid',
          busy: false,
          error: res.error ?? null,
          checkedAt: now,
        });
      }
    },
    [applyBundles, setWidgetSourceUiState, widgetRuntimeStore],
  );

  const handleReloadArtifactFromSource = useCallback(
    async (
      widgetId: string,
      options?: { explicit?: boolean },
    ): Promise<ArtifactSourceReloadResult | null> => {
      const explicit = Boolean(options?.explicit);
      const target = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      const artifact = target?.package.manifest.artifact;
      if (!target || !artifact || !isFileBackedArtifact(artifact) || !artifact.sourcePath?.trim()) {
        return null;
      }
      if (!isTauriRuntime()) {
        return null;
      }
      if (inFlightReloadsRef.current.has(widgetId)) {
        return null;
      }
      inFlightReloadsRef.current.add(widgetId);
      setSourceStateByWidget((prev) => ({
        ...prev,
        [widgetId]: {
          status: prev[widgetId]?.status ?? 'synced',
          busy: true,
          error: prev[widgetId]?.error ?? null,
          checkedAt: prev[widgetId]?.checkedAt,
        },
      }));

      const sfCopy = getDictionary().artifactCard.sourceFile;
      const filename =
        extractSourceFilename(artifact.sourcePath) ?? resolveWidgetName(target.package.manifest);

      try {
        const res = await invoke<ArtifactSourceReloadResult>('reload_artifact_from_source', {
          widgetId,
        });
        applyReloadResultToStore(res);
        if (explicit) {
          if (res.status === 'updated') {
            showToast(sfCopy.reloadedToast(filename), 'success');
          } else if (res.status === 'unchanged') {
            showToast(sfCopy.unchangedToast(filename), 'info');
          } else if (res.status === 'missing') {
            showToast(sfCopy.missingToastSummary, 'info', {
              suggestion: sfCopy.missingToastSuggestion,
            });
          } else if (res.status === 'invalid') {
            showToast(sfCopy.reloadFailedSummary, 'error', {
              suggestion: sfCopy.reloadFailedSuggestion,
              details: res.error,
            });
          }
        }
        return res;
      } catch (err) {
        setWidgetSourceUiState(widgetId, {
          status: 'invalid',
          busy: false,
          error: err instanceof Error ? err.message : String(err),
          checkedAt: Date.now(),
        });
        if (explicit) {
          showToast(sfCopy.reloadFailedSummary, 'error', {
            suggestion: sfCopy.reloadFailedSuggestion,
            details: err,
          });
        }
        return null;
      } finally {
        inFlightReloadsRef.current.delete(widgetId);
      }
    },
    [applyReloadResultToStore, bundlesRef, setWidgetSourceUiState, showToast],
  );

  const syncVisibleArtifactSources = useCallback(async () => {
    if (!isTauriRuntime() || inFlightFocusSyncRef.current) return;
    const activeCanvasId = desktopSettingsRef.current.activeCanvasId || 'default';
    const visibleIds = collectVisibleFileBackedWidgetIds(bundlesRef.current, activeCanvasId);
    if (visibleIds.length === 0) return;

    inFlightFocusSyncRef.current = true;
    try {
      const results = await invoke<ArtifactSourceReloadResult[]>('sync_artifact_sources', {
        widgetIds: visibleIds,
      });
      for (const res of results) {
        applyReloadResultToStore(res);
      }
    } catch {
      // Passive focus sync degrades silently without interrupting user workflow
    } finally {
      inFlightFocusSyncRef.current = false;
    }
  }, [applyReloadResultToStore, bundlesRef, desktopSettingsRef]);

  const handleRevealArtifactSourceFile = useCallback(
    async (widgetId: string) => {
      const target = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      const sourcePath = target?.package.manifest.artifact?.sourcePath?.trim();
      if (!target || !sourcePath || !isTauriRuntime()) {
        return;
      }
      const sfCopy = getDictionary().artifactCard.sourceFile;
      try {
        await invoke('reveal_artifact_source_file', { widgetId });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.toLowerCase().includes('not exist') || msg.toLowerCase().includes('missing')) {
          setWidgetSourceUiState(widgetId, {
            status: 'missing',
            busy: false,
            error: msg,
            checkedAt: Date.now(),
          });
          showToast(sfCopy.missingToastSummary, 'info', {
            suggestion: sfCopy.missingToastSuggestion,
          });
        } else {
          showToast(sfCopy.revealFailedSummary, 'error', {
            suggestion: sfCopy.revealFailedSuggestion,
            details: err,
          });
        }
      }
    },
    [bundlesRef, setWidgetSourceUiState, showToast],
  );

  const handleExportArtifactFile = useCallback(
    async (widgetId: string) => {
      const target = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      const artifact = target?.package.manifest.artifact;
      if (!target || !artifact || !isFileBackedArtifact(artifact)) {
        return;
      }
      const sfCopy = getDictionary().artifactCard.sourceFile;
      try {
        if (isTauriRuntime()) {
          const res = await invoke<ArtifactFileExportResult>('export_artifact_file', {
            widgetId,
          });
          if (res.cancelled || !res.saved) {
            return;
          }
          showToast(sfCopy.exportedToast(res.filename), 'success');
          return;
        }
        const liveState = widgetRuntimeStore.getState(widgetId) ?? toPlainRecord(target.state?.state);
        const content = extractArtifactCopyText(target, liveState);
        if (!content) {
          throw new Error('empty artifact content');
        }
        const filename = resolveArtifactExportFilename(target);
        const ext = resolveArtifactExportExtension(artifact.kind, artifact.sourcePath);
        const mimeType = ext === 'html' ? 'text/html;charset=utf-8' : 'text/markdown;charset=utf-8';
        triggerBrowserArtifactDownload(filename, content, mimeType);
        showToast(sfCopy.exportedToast(filename), 'success');
      } catch (err) {
        showToast(sfCopy.exportFailedSummary, 'error', {
          suggestion: sfCopy.exportFailedSuggestion,
          details: err,
        });
      }
    },
    [bundlesRef, showToast, widgetRuntimeStore],
  );

  // On-demand check when ArtifactFocusModal opens on a file-backed artifact with sourcePath
  useEffect(() => {
    if (!focusArtifactWidgetId) return;
    const target = bundlesRef.current.find((b) => b.package.manifest.id === focusArtifactWidgetId);
    if (!target) return;
    const artifact = target.package.manifest.artifact;
    if (!artifact || !isFileBackedArtifact(artifact) || !artifact.sourcePath?.trim()) return;
    void handleReloadArtifactFromSource(focusArtifactWidgetId, { explicit: false });
  }, [focusArtifactWidgetId, bundlesRef, handleReloadArtifactFromSource]);

  // On-demand lightweight check when the window regains focus (zero background polling, 0 FPS idle)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onFocus = () => {
      void syncVisibleArtifactSources();
    };
    const onVisibility = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        void syncVisibleArtifactSources();
      }
    };
    window.addEventListener('focus', onFocus);
    document?.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', onFocus);
      document?.removeEventListener('visibilitychange', onVisibility);
    };
  }, [syncVisibleArtifactSources]);

  // Prune transient state when widgets are removed
  useEffect(() => {
    const validIds = new Set(bundles.map((b) => b.package.manifest.id));
    setSourceStateByWidget((prev) => {
      const keys = Object.keys(prev);
      if (keys.every((k) => validIds.has(k))) return prev;
      const next: Record<string, ArtifactSourceUiState> = {};
      for (const k of keys) {
        if (validIds.has(k)) {
          next[k] = prev[k];
        }
      }
      return next;
    });
  }, [bundles]);

  return {
    sourceStateByWidget,
    handleReloadArtifactFromSource,
    syncVisibleArtifactSources,
    handleRevealArtifactSourceFile,
    handleExportArtifactFile,
  };
}
