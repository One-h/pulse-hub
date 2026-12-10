import { invoke } from '@tauri-apps/api/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  blobToBase64,
  GraphVideoExportCancelledError,
  GraphVideoUnsupportedFormatError,
  resolveGraphVideoPalette,
  triggerBrowserBlobDownload,
  type GraphVideoEncoderMode,
  type GraphVideoExportStage,
  type GraphVideoExtension,
  type GraphVideoSpeed,
} from '../canvas-runtime/graphVideoExport';
import {
  buildRichVideoFrameSchedule,
  exportRichReplayVideo,
  planRichVideoKeyframes,
  synthesizeSketchVideoSnapshots,
} from '../canvas-runtime/richVideoExport';
import type { SketchBlock, SketchStyle } from '../components/schemaBlocks';
import type { RichArtifactStepSnapshot } from '../generated/protocol';
import { useI18n } from '../i18n';
import { isTauriRuntime } from './useDesktopSettings';

export type RichVideoExportPhase = 'idle' | 'exporting' | 'done' | 'error';

export interface RichVideoExportState {
  phase: RichVideoExportPhase;
  stage: GraphVideoExportStage;
  currentFrame: number;
  totalFrames: number;
  renderedFrames: number;
  totalRenderFrames: number;
  percent: number;
  encoder: GraphVideoEncoderMode | null;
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

const INITIAL_EXPORT_STATE: RichVideoExportState = {
  phase: 'idle',
  stage: 'rendering',
  currentFrame: 0,
  totalFrames: 0,
  renderedFrames: 0,
  totalRenderFrames: 0,
  percent: 0,
  encoder: null,
  filename: null,
  savedPath: null,
  extension: null,
  errorSummary: null,
  errorSuggestion: null,
};

export interface UseRichVideoExportParams {
  artifactId: string;
  widgetId: string;
  title: string;
  speed: GraphVideoSpeed;
  widgetState: Record<string, unknown>;
  loadAllStepSnapshots: () => Promise<RichArtifactStepSnapshot[]>;
  onBeforeStart?: () => void;
}

export interface StartRichVideoExportOptions {
  sketchBlock?: SketchBlock;
  sketchStyle?: SketchStyle;
}

export function useRichVideoExport({
  artifactId,
  widgetId,
  title,
  speed,
  widgetState,
  loadAllStepSnapshots,
  onBeforeStart,
}: UseRichVideoExportParams) {
  const { resolvedLocale, t } = useI18n();
  const ve = t.richReplay.videoExport;

  const [exportState, setExportState] = useState<RichVideoExportState>(INITIAL_EXPORT_STATE);
  const abortControllerRef = useRef<AbortController | null>(null);
  const clearBannerTimerRef = useRef<number | null>(null);

  const clearBannerTimer = useCallback(() => {
    if (clearBannerTimerRef.current !== null) {
      window.clearTimeout(clearBannerTimerRef.current);
      clearBannerTimerRef.current = null;
    }
  }, []);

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

  const startExport = useCallback(
    async (opts: StartRichVideoExportOptions = {}) => {
      if (abortControllerRef.current) return;
      clearBannerTimer();

      onBeforeStart?.();

      const controller = new AbortController();
      abortControllerRef.current = controller;

      try {
        let snapshots = await loadAllStepSnapshots();
        if (controller.signal.aborted) {
          return;
        }

        if (snapshots.length < 2 && opts.sketchBlock) {
          const synth = synthesizeSketchVideoSnapshots(opts.sketchBlock, {
            artifactId,
            widgetId,
            title,
            styleOverride: opts.sketchStyle,
          });
          if (synth.length > 0) {
            snapshots = synth;
          }
        } else if (snapshots.length === 0 && Array.isArray(widgetState.blocks)) {
          snapshots = [
            {
              artifactId,
              widgetId,
              seq: 1,
              ts: Date.now(),
              note: null,
              addedBlockIds: [],
              addedShapeIds: [],
              state: widgetState,
            },
          ];
        }

        const plan = planRichVideoKeyframes(snapshots, {
          artifactId,
          title,
          speed,
          locale: resolvedLocale,
          sketchStyleOverride: opts.sketchStyle,
        });

        if (plan.keyframes.length === 0) {
          if (abortControllerRef.current === controller) {
            abortControllerRef.current = null;
          }
          setExportState({
            ...INITIAL_EXPORT_STATE,
            phase: 'error',
            errorSummary: ve.emptySummary,
            errorSuggestion: ve.emptySuggestion,
          });
          return;
        }

        const initialSchedule = buildRichVideoFrameSchedule(plan);
        setExportState({
          ...INITIAL_EXPORT_STATE,
          phase: 'exporting',
          stage: 'rendering',
          currentFrame: 1,
          totalFrames: plan.keyframes.length,
          renderedFrames: 0,
          totalRenderFrames: initialSchedule.length,
          percent: 0,
        });

        const palette = resolveGraphVideoPalette(document.documentElement);
        const result = await exportRichReplayVideo({
          plan,
          palette,
          locale: resolvedLocale,
          sketchStyleOverride: opts.sketchStyle,
          signal: controller.signal,
          onProgress: ({
            currentFrame,
            totalFrames,
            renderedFrames,
            totalRenderFrames,
            percent,
            stage,
            encoder,
          }) => {
            if (controller.signal.aborted) return;
            setExportState((prev) =>
              prev.phase === 'exporting'
                ? {
                    ...prev,
                    currentFrame,
                    totalFrames,
                    renderedFrames,
                    totalRenderFrames,
                    percent,
                    stage,
                    encoder,
                  }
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
          stage: 'finalizing',
          currentFrame: result.keyframeCount,
          totalFrames: result.keyframeCount,
          renderedFrames: result.renderedFrameCount,
          totalRenderFrames: result.renderedFrameCount,
          percent: 100,
          encoder: result.encoder,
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
    },
    [
      artifactId,
      widgetId,
      title,
      speed,
      widgetState,
      loadAllStepSnapshots,
      onBeforeStart,
      resolvedLocale,
      clearBannerTimer,
      ve,
    ],
  );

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
  }, [exportState.savedPath, ve]);

  return {
    exportState,
    startExport,
    cancelExport,
    revealSavedFile,
    dismissFeedback,
  };
}
