import { getCurrentLocale } from '@shared/i18n';
import { encodeScheduleToVideoBlob } from '../graphVideo/encoder';
import {
  DEFAULT_VIDEO_FOOTER_HEIGHT,
  DEFAULT_VIDEO_FPS,
  DEFAULT_VIDEO_HEADER_HEIGHT,
  DEFAULT_VIDEO_LOGICAL_HEIGHT,
  DEFAULT_VIDEO_LOGICAL_WIDTH,
  DEFAULT_VIDEO_PIXEL_RATIO,
  GraphVideoExportCancelledError,
} from '../graphVideo/types';
import {
  buildRichVideoFilename,
  buildRichVideoFrameSchedule,
  computeRichCameraTarget,
} from './planner';
import { renderRichVideoFrame } from './renderer';
import type {
  ExportRichReplayVideoOptions,
  ExportRichReplayVideoResult,
  RichCameraState,
} from './types';

const DEFAULT_VIDEO_BITRATE = 5_000_000;

/**
 * Export a `RichVideoPlan` (`Step 1 -> N`) into a 30 FPS HD MP4/WebM Blob using the shared
 * WebCodecs MP4 + MediaRecorder WebM fallback pipeline.
 */
export async function exportRichReplayVideo(
  options: ExportRichReplayVideoOptions,
): Promise<ExportRichReplayVideoResult> {
  const { plan, palette, signal, onProgress } = options;
  if (signal?.aborted) {
    throw new GraphVideoExportCancelledError();
  }
  if (plan.keyframes.length === 0) {
    throw new Error('Cannot export video for an empty rich replay plan');
  }

  const startMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const logicalW = options.logicalWidth ?? DEFAULT_VIDEO_LOGICAL_WIDTH;
  const logicalH = options.logicalHeight ?? DEFAULT_VIDEO_LOGICAL_HEIGHT;
  const pixelRatio = options.pixelRatio ?? DEFAULT_VIDEO_PIXEL_RATIO;
  const fps = Math.max(12, Math.min(60, Math.round(options.fps ?? DEFAULT_VIDEO_FPS)));
  const videoBitsPerSecond = options.videoBitsPerSecond ?? DEFAULT_VIDEO_BITRATE;
  const timingScale =
    typeof options.timingScale === 'number' && options.timingScale > 0
      ? options.timingScale
      : 1;
  const locale = options.locale ?? getCurrentLocale();

  const schedule = buildRichVideoFrameSchedule(plan, fps, timingScale);
  const stageH = Math.max(120, logicalH - DEFAULT_VIDEO_HEADER_HEIGHT - DEFAULT_VIDEO_FOOTER_HEIGHT);
  const camerasByKeyframe: RichCameraState[] = plan.keyframes.map((kf) =>
    computeRichCameraTarget(kf.layout, kf.focusBounds, logicalW, stageH),
  );

  const encoded = await encodeScheduleToVideoBlob({
    schedule,
    totalKeyframes: plan.keyframes.length,
    totalSteps: plan.totalSteps,
    logicalWidth: logicalW,
    logicalHeight: logicalH,
    pixelRatio,
    fps,
    videoBitsPerSecond,
    signal,
    encoderPreference: options.encoderPreference,
    formatOverride: options.formatOverride,
    webCodecsProbeOverride: options.webCodecsProbeOverride,
    onProgress,
    renderFrame: (ctx, frame, effectivePixelRatio) => {
      const kf = plan.keyframes[frame.keyframeIndex];
      const targetCamera = camerasByKeyframe[frame.keyframeIndex];
      const prevCamera =
        frame.keyframeIndex > 0 ? camerasByKeyframe[frame.keyframeIndex - 1] : targetCamera;
      renderRichVideoFrame(ctx, plan, kf, palette, {
        logicalWidth: logicalW,
        logicalHeight: logicalH,
        pixelRatio: effectivePixelRatio,
        transitionProgress: frame.transitionProgress,
        holdProgress: frame.holdProgress,
        prevProgressRatio: frame.prevProgressRatio,
        prevCamera,
        targetCamera,
        locale,
        sketchStyleOverride: options.sketchStyleOverride,
      });
    },
  });

  const filename = buildRichVideoFilename(plan.artifactId, encoded.extension);
  const endMs = typeof performance !== 'undefined' ? performance.now() : Date.now();

  return {
    blob: encoded.blob,
    mimeType: encoded.mimeType,
    extension: encoded.extension,
    filename,
    width: encoded.width,
    height: encoded.height,
    keyframeCount: plan.keyframes.length,
    renderedFrameCount: schedule.length,
    durationMs: plan.totalDurationMs,
    elapsedMs: Math.max(0, Math.round(endMs - startMs)),
    encoder: encoded.encoder,
  };
}
