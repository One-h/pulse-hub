import { invoke } from '@tauri-apps/api/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { GraphLayoutDirection } from '../canvas-runtime/artifactGraph';
import {
  blobToBase64,
  exportGraphReplayVideo,
  GraphVideoExportCancelledError,
  GraphVideoUnsupportedFormatError,
  pickSupportedVideoMimeType,
  planGraphVideoKeyframes,
  resolveGraphVideoPalette,
  triggerBrowserBlobDownload,
  type GraphVideoExtension,
  type GraphVideoSpeed,
} from '../canvas-runtime/graphVideoExport';
import type { GraphArtifactSnapshot } from '../generated/protocol';
import { useI18n } from '../i18n';
import { isTauriRuntime } from './useDesktopSettings';

export type GraphVideoExportPhase = 'idle' | 'exporting' | 'done' | 'error';

export interface GraphVideoExportState {
  phase: GraphVideoExportPhase;
  currentFrame: number;
  totalFrames: number;
  filename: string | null;
  savedPath: string | null;
  extension: GraphVideoExtension | null;
  errorSummary: string | null;
  errorSuggestion: string | null;
}

interface ExportedMediaFileResult {
  path: string;
  filename: string;
  sizeBytes: number;
}

const INITIAL_EXPORT_STATE: GraphVideoExportState = {
  phase: 'idle',
  currentFrame: 0,
  totalFrames: 0,
  filename: null,
  savedPath: null,
  extension: null,
  errorSummary: null,
  errorSuggestion: null,
};

export interface UseGraphVideoExportParams {
  snapshot: GraphArtifactSnapshot | null;
  branchId: string;
  branchLabel: string;
  title: string;
  speed: GraphVideoSpeed;
  hideRejected: boolean;
  direction: GraphLayoutDirection;
  onBeforeStart?: () => void;
}

export function useGraphVideoExport({
  snapshot,
  branchId,
  branchLabel,
  title,
  speed,
  hideRejected,
  direction,
  onBeforeStart,
}: UseGraphVideoExportParams) {
  const { resolvedLocale, t } = useI18n();
  const ve = t.artifactGraph.videoExport;

  const [exportState, setExportState] = useState<GraphVideoExportState>(INITIAL_EXPORT_STATE);
  const abortControllerRef = useRef<AbortController | null>(null);
  const clearBannerTimerRef = useRef<number | null>(null);

  const clearBannerTimer = useCallback(() => {
    if (clearBannerTimerRef.current !== null) {
      window.clearTimeout(clearBannerTimerRef.current);
      clearBannerTimerRef.current = null;
    }
  }, []);

  // Abort active export & release resources immediately on unmount
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      clearBannerTimer();
    };
  }, [clearBannerTimer]);

  const dismissFeedback = useCallback(() => {
    clearBannerTimer();
    setExportState((prev) => (prev.phase === 'exporting' ? prev : INITIAL_EXPORT_STATE));
  }, [clearBannerTimer]);

  const cancelExport = useCallback(() => {
    const controller = abortControllerRef.current;
    abortControllerRef.current = null;
    if (controller) {
      controller.abort();
    }
    clearBannerTimer();
    setExportState(INITIAL_EXPORT_STATE);
  }, [clearBannerTimer]);

  const startExport = useCallback(async () => {
    if (abortControllerRef.current) return;
    clearBannerTimer();

    if (!snapshot) {
      setExportState({
        ...INITIAL_EXPORT_STATE,
        phase: 'error',
        errorSummary: ve.emptySummary,
        errorSuggestion: ve.emptySuggestion,
      });
      return;
    }

    const supported = pickSupportedVideoMimeType();
    if (!supported) {
      setExportState({
        ...INITIAL_EXPORT_STATE,
        phase: 'error',
        errorSummary: ve.unsupportedSummary,
        errorSuggestion: ve.unsupportedSuggestion,
      });
      return;
    }

    const plan = planGraphVideoKeyframes(snapshot, {
      branchId,
      branchLabel,
      title,
      speed,
      hideRejected,
      direction,
      locale: resolvedLocale,
    });

    if (plan.keyframes.length === 0) {
      setExportState({
        ...INITIAL_EXPORT_STATE,
        phase: 'error',
        errorSummary: ve.emptySummary,
        errorSuggestion: ve.emptySuggestion,
      });
      return;
    }

    onBeforeStart?.();

    const controller = new AbortController();
    abortControllerRef.current = controller;

    setExportState({
      ...INITIAL_EXPORT_STATE,
      phase: 'exporting',
      currentFrame: 1,
      totalFrames: plan.keyframes.length,
    });

    try {
      const palette = resolveGraphVideoPalette(document.documentElement);
      const result = await exportGraphReplayVideo({
        plan,
        palette,
        locale: resolvedLocale,
        signal: controller.signal,
        formatOverride: supported,
        onProgress: ({ currentFrame, totalFrames }) => {
          if (controller.signal.aborted) return;
          setExportState((prev) =>
            prev.phase === 'exporting'
              ? { ...prev, currentFrame, totalFrames }
              : prev,
          );
        },
      });

      if (controller.signal.aborted) {
        return;
      }

      let savedPath: string | null = null;
      let finalFilename = result.filename;

      if (isTauriRuntime()) {
        const base64Data = await blobToBase64(result.blob);
        if (controller.signal.aborted) {
          return;
        }
        const saved = await invoke<ExportedMediaFileResult>('save_exported_media_file', {
          filename: result.filename,
          base64Data,
        });
        savedPath = saved.path;
        finalFilename = saved.filename;
      } else {
        triggerBrowserBlobDownload(result.blob, result.filename);
      }

      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }

      setExportState({
        phase: 'done',
        currentFrame: result.keyframeCount,
        totalFrames: result.keyframeCount,
        filename: finalFilename,
        savedPath,
        extension: result.extension,
        errorSummary: null,
        errorSuggestion: null,
      });

      clearBannerTimerRef.current = window.setTimeout(() => {
        clearBannerTimerRef.current = null;
        setExportState((prev) => (prev.phase === 'done' ? INITIAL_EXPORT_STATE : prev));
      }, 15_000);
    } catch (err) {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      if (err instanceof GraphVideoExportCancelledError || controller.signal.aborted) {
        setExportState(INITIAL_EXPORT_STATE);
        return;
      }
      if (err instanceof GraphVideoUnsupportedFormatError) {
        setExportState({
          ...INITIAL_EXPORT_STATE,
          phase: 'error',
          errorSummary: ve.unsupportedSummary,
          errorSuggestion: ve.unsupportedSuggestion,
        });
        return;
      }
      setExportState({
        ...INITIAL_EXPORT_STATE,
        phase: 'error',
        errorSummary: ve.failedSummary,
        errorSuggestion: ve.failedSuggestion,
      });
    }
  }, [
    snapshot,
    branchId,
    branchLabel,
    title,
    speed,
    hideRejected,
    direction,
    resolvedLocale,
    onBeforeStart,
    clearBannerTimer,
    ve,
  ]);

  const revealSavedFile = useCallback(async () => {
    if (!exportState.savedPath || !isTauriRuntime()) return;
    try {
      await invoke('reveal_exported_media_file', { path: exportState.savedPath });
    } catch {
      setExportState((prev) => ({
        ...prev,
        phase: 'error',
        errorSummary: ve.revealFailedSummary,
        errorSuggestion: ve.revealFailedSuggestion,
      }));
    }
  }, [exportState.savedPath, ve.revealFailedSummary, ve.revealFailedSuggestion]);

  return {
    exportState,
    startExport,
    cancelExport,
    revealSavedFile,
    dismissFeedback,
  };
}
