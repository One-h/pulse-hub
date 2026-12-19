import { getCurrentLocale } from '@shared/i18n';
import type { GraphViewportTransform } from '../../../graph/model/artifactGraph';
import { computeSmartCameraTarget } from './motion';
import { MinimalMp4Muxer } from './mp4Muxer';
import { buildGraphVideoFilename } from './planner';
import { renderGraphVideoFrame } from './renderer';
import {
  DEFAULT_VIDEO_FOOTER_HEIGHT,
  DEFAULT_VIDEO_FPS,
  DEFAULT_VIDEO_HEADER_HEIGHT,
  DEFAULT_VIDEO_LOGICAL_HEIGHT,
  DEFAULT_VIDEO_LOGICAL_WIDTH,
  DEFAULT_VIDEO_PIXEL_RATIO,
  GraphVideoExportCancelledError,
  GraphVideoUnsupportedFormatError,
  type ExportGraphReplayVideoOptions,
  type ExportGraphReplayVideoResult,
  type ExportGraphVideoProgress,
  type GraphVideoEncoderMode,
  type GraphVideoEncoderPreference,
  type GraphVideoExtension,
  type GraphVideoPlan,
  type GraphVideoScheduledFrame,
  type SupportedVideoFormat,
  type VideoScheduleFrameBase,
  type WebCodecsProbeResult,
} from './types';

const VIDEO_MIME_CANDIDATES: ReadonlyArray<SupportedVideoFormat> = [
  { mimeType: 'video/mp4;codecs=avc1.42E01E', extension: 'mp4' },
  { mimeType: 'video/mp4', extension: 'mp4' },
  { mimeType: 'video/webm;codecs=vp9', extension: 'webm' },
  { mimeType: 'video/webm;codecs=vp8', extension: 'webm' },
  { mimeType: 'video/webm', extension: 'webm' },
];

/**
 * H.264 codec candidates ordered by HD capability (Level 4.0 for 1080p @ 30fps, Level 3.1 for <=720p).
 */
export const WEBCODECS_H264_CODECS_HD: ReadonlyArray<string> = [
  'avc1.640028', // High Profile Level 4.0 (1920x1080 @ 30fps)
  'avc1.4d0028', // Main Profile Level 4.0 (1920x1080 @ 30fps)
  'avc1.420028', // Baseline Profile Level 4.0 (1920x1080 @ 30fps)
  'avc1.42E028', // Constrained Baseline Level 4.0
  'avc1.42001f', // Baseline Level 3.1 (<=720p fallback)
];

export const WEBCODECS_H264_CODECS_SD: ReadonlyArray<string> = [
  'avc1.42001f', // Baseline Level 3.1
  'avc1.640028', // High Profile Level 4.0
  'avc1.4d0028', // Main Profile Level 4.0
  'avc1.420028', // Baseline Level 4.0
];

const WEBCODECS_YIELD_INTERVAL_FRAMES = 4;
const WEBCODECS_MAX_QUEUE_SIZE = 8;
const DEFAULT_VIDEO_BITRATE = 5_000_000;
const WEBCODECS_PROBE_TIMEOUT_MS = 3_000;
const WEBCODECS_QUEUE_STALL_TIMEOUT_MS = 6_000;
const WEBCODECS_FLUSH_TIMEOUT_MS = 10_000;
const MEDIA_RECORDER_STOP_TIMEOUT_MS = 8_000;

interface WebCodecsEncoderConfigLike {
  codec: string;
  width: number;
  height: number;
  bitrate?: number;
  framerate?: number;
  hardwareAcceleration?: 'no-preference' | 'prefer-hardware' | 'prefer-software';
  avc?: { format: 'avc' | 'annexb' };
}

interface WebCodecsSupportResponseLike {
  supported?: boolean;
  config?: WebCodecsEncoderConfigLike;
}

interface WebCodecsEncodedChunkLike {
  type: 'key' | 'delta';
  timestamp: number;
  duration?: number | null;
  byteLength: number;
  copyTo(destination: AllowSharedBufferSource): void;
}

interface WebCodecsChunkMetaLike {
  decoderConfig?: {
    description?: AllowSharedBufferSource;
  };
}

interface WebCodecsEncoderLike {
  readonly state: string;
  readonly encodeQueueSize: number;
  ondequeue: ((ev: Event) => unknown) | null;
  configure(config: WebCodecsEncoderConfigLike): void;
  encode(frame: WebCodecsVideoFrameLike, options?: { keyFrame?: boolean }): void;
  flush(): Promise<void>;
  reset(): void;
  close(): void;
}

interface WebCodecsEncoderConstructorLike {
  new (init: {
    output: (chunk: WebCodecsEncodedChunkLike, metadata?: WebCodecsChunkMetaLike) => void;
    error: (err: unknown) => void;
  }): WebCodecsEncoderLike;
  isConfigSupported(config: WebCodecsEncoderConfigLike): Promise<WebCodecsSupportResponseLike>;
}

interface WebCodecsVideoFrameLike {
  close(): void;
}

interface WebCodecsVideoFrameConstructorLike {
  new (
    source: CanvasImageSource,
    init?: { timestamp?: number; duration?: number },
  ): WebCodecsVideoFrameLike;
}

export interface WebCodecsProbeEnv {
  VideoEncoder?: WebCodecsEncoderConstructorLike | null;
  VideoFrame?: WebCodecsVideoFrameConstructorLike | null;
}

export interface ProbeWebCodecsMp4Options {
  width?: number;
  height?: number;
  fps?: number;
  bitrate?: number;
  hardwareAcceleration?: 'no-preference' | 'prefer-hardware' | 'prefer-software';
  probeTimeoutMs?: number;
  env?: WebCodecsProbeEnv;
}

export interface EncoderSelectionResult {
  mode: GraphVideoEncoderMode;
  webCodecs?: WebCodecsProbeResult;
  mediaRecorderFormat?: SupportedVideoFormat;
}

function getDefaultWebCodecsEnv(): WebCodecsProbeEnv {
  const g = globalThis as unknown as {
    VideoEncoder?: WebCodecsEncoderConstructorLike;
    VideoFrame?: WebCodecsVideoFrameConstructorLike;
  };
  return {
    VideoEncoder: typeof g.VideoEncoder === 'function' ? g.VideoEncoder : null,
    VideoFrame: typeof g.VideoFrame === 'function' ? g.VideoFrame : null,
  };
}

function toEvenDimension(value: number): number {
  return Math.max(2, Math.floor(Math.round(value) / 2) * 2);
}

/**
 * Pure MIME type probe following deterministic MP4-first, WebM-fallback priority for MediaRecorder.
 */
export function pickSupportedVideoMimeType(
  isTypeSupported?: (mimeType: string) => boolean,
): SupportedVideoFormat | null {
  let checker: ((mimeType: string) => boolean) | null = null;
  if (typeof isTypeSupported === 'function') {
    checker = isTypeSupported;
  } else if (
    typeof MediaRecorder !== 'undefined' &&
    typeof MediaRecorder.isTypeSupported === 'function'
  ) {
    checker = (mimeType: string) => {
      try {
        return MediaRecorder.isTypeSupported(mimeType);
      } catch {
        return false;
      }
    };
  }

  if (!checker) {
    return null;
  }

  for (const candidate of VIDEO_MIME_CANDIDATES) {
    if (checker(candidate.mimeType)) {
      return candidate;
    }
  }
  return null;
}

function withBoundedTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = globalThis.setTimeout(() => {
      reject(new Error(timeoutMessage));
    }, Math.max(1, timeoutMs));
    promise.then(
      (value) => {
        globalThis.clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        globalThis.clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * Probe whether the current runtime supports offline WebCodecs H.264 MP4 encoding.
 * Pure & testable via injectable `env` (`VideoEncoder` + `VideoFrame`).
 */
export async function probeWebCodecsMp4Support(
  options: ProbeWebCodecsMp4Options = {},
): Promise<WebCodecsProbeResult> {
  const env = options.env ?? getDefaultWebCodecsEnv();
  const VideoEncoderCtor = env.VideoEncoder;
  const VideoFrameCtor = env.VideoFrame;

  if (
    typeof VideoEncoderCtor !== 'function' ||
    typeof VideoEncoderCtor.isConfigSupported !== 'function' ||
    typeof VideoFrameCtor !== 'function'
  ) {
    return { supported: false, reason: 'webcodecs-unavailable' };
  }

  const width = toEvenDimension(options.width ?? DEFAULT_VIDEO_LOGICAL_WIDTH * DEFAULT_VIDEO_PIXEL_RATIO);
  const height = toEvenDimension(options.height ?? DEFAULT_VIDEO_LOGICAL_HEIGHT * DEFAULT_VIDEO_PIXEL_RATIO);
  const framerate = Math.max(12, Math.min(60, Math.round(options.fps ?? DEFAULT_VIDEO_FPS)));
  const bitrate = options.bitrate ?? DEFAULT_VIDEO_BITRATE;
  const probeTimeoutMs = options.probeTimeoutMs ?? WEBCODECS_PROBE_TIMEOUT_MS;

  const codecs =
    width * height > 1280 * 720 ? WEBCODECS_H264_CODECS_HD : WEBCODECS_H264_CODECS_SD;

  // Prefer AVCC format first (gives ready-to-mux length-prefixed NALUs + avcC description),
  // then fall back to default/Annex-B (our pure JS muxer handles Annex-B cleanly too).
  const formats: ReadonlyArray<'avc' | 'annexb'> = ['avc', 'annexb'];
  const accelCandidates: ReadonlyArray<'no-preference' | 'prefer-hardware' | 'prefer-software' | undefined> =
    options.hardwareAcceleration !== undefined
      ? [options.hardwareAcceleration]
      : [undefined, 'prefer-software'];

  let sawTimeout = false;

  for (const hardwareAcceleration of accelCandidates) {
    let timedOutInPass = false;
    for (const codec of codecs) {
      for (const avcFormat of formats) {
        const config: WebCodecsEncoderConfigLike = {
          codec,
          width,
          height,
          bitrate,
          framerate,
          ...(hardwareAcceleration ? { hardwareAcceleration } : {}),
          avc: { format: avcFormat },
        };
        try {
          const res = await withBoundedTimeout(
            VideoEncoderCtor.isConfigSupported(config),
            probeTimeoutMs,
            `VideoEncoder.isConfigSupported timed out after ${probeTimeoutMs}ms`,
          );
          if (res?.supported) {
            return {
              supported: true,
              codec,
              width,
              height,
              framerate,
              bitrate,
              avcFormat,
              ...(hardwareAcceleration ? { hardwareAcceleration } : {}),
            };
          }
        } catch (err) {
          if (err instanceof Error && err.message.includes('timed out')) {
            sawTimeout = true;
            timedOutInPass = true;
            break;
          }
          // Continue trying next candidate codec/format
        }
      }
      if (timedOutInPass) {
        break;
      }
    }
  }

  return {
    supported: false,
    reason: sawTimeout ? 'webcodecs-probe-timeout' : 'no-supported-h264-config',
  };
}

/**
 * Deterministically resolve which encoding strategy to use:
 * WebCodecs offline MP4 first, automatic seamless MediaRecorder fallback when unavailable.
 */
export async function resolveGraphVideoEncoderStrategy(options: {
  preference?: GraphVideoEncoderPreference;
  formatOverride?: SupportedVideoFormat;
  width?: number;
  height?: number;
  fps?: number;
  bitrate?: number;
  webCodecsProbe?: () => Promise<WebCodecsProbeResult>;
  mediaRecorderProbe?: () => SupportedVideoFormat | null;
} = {}): Promise<EncoderSelectionResult | null> {
  const preference = options.preference ?? 'auto';
  const probeWebCodecs =
    options.webCodecsProbe ??
    (() =>
      probeWebCodecsMp4Support({
        width: options.width,
        height: options.height,
        fps: options.fps,
        bitrate: options.bitrate,
      }));
  const probeMediaRecorder =
    options.mediaRecorderProbe ??
    (() => options.formatOverride ?? pickSupportedVideoMimeType());

  const forceWebm = options.formatOverride?.extension === 'webm';

  if (preference !== 'mediarecorder' && !forceWebm) {
    const wc = await probeWebCodecs();
    if (wc.supported) {
      return { mode: 'webcodecs', webCodecs: wc };
    }
    if (preference === 'webcodecs') {
      return null;
    }
  }

  const mrFormat = probeMediaRecorder();
  if (mrFormat) {
    return { mode: 'mediarecorder', mediaRecorderFormat: mrFormat };
  }

  return null;
}

/**
 * Synchronous/async capability check for UI enablement (true if either WebCodecs or MediaRecorder can encode).
 */
export async function checkGraphVideoExportCapability(
  options: ProbeWebCodecsMp4Options = {},
): Promise<boolean> {
  const strategy = await resolveGraphVideoEncoderStrategy({
    width: options.width,
    height: options.height,
    fps: options.fps,
    bitrate: options.bitrate,
    webCodecsProbe: () => probeWebCodecsMp4Support(options),
  });
  return strategy !== null;
}

/**
 * Build the deterministic list of discrete video frames for a `GraphVideoPlan` at `fps` (default 30 FPS).
 * Both WebCodecs offline encoding and MediaRecorder fallback render this exact same frame sequence.
 */
export function buildGraphVideoFrameSchedule(
  plan: GraphVideoPlan,
  fps: number = DEFAULT_VIDEO_FPS,
  timingScale = 1,
): GraphVideoScheduledFrame[] {
  if (plan.keyframes.length === 0) {
    return [];
  }

  const clampedFps = Math.max(12, Math.min(60, Math.round(fps)));
  const frameIntervalMs = 1000 / clampedFps;
  const durationUs = Math.round(1_000_000 / clampedFps);
  const scale = typeof timingScale === 'number' && timingScale > 0 ? timingScale : 1;

  const draft: Omit<GraphVideoScheduledFrame, 'frameIndex' | 'totalFrames' | 'timestampUs'>[] = [];
  let prevRatio = 0;
  const totalKeyframes = plan.keyframes.length;

  for (let kfIdx = 0; kfIdx < totalKeyframes; kfIdx += 1) {
    const kf = plan.keyframes[kfIdx];
    const isFinalKeyframe = kfIdx === totalKeyframes - 1;
    const scaledHoldMs = Math.max(frameIntervalMs, Math.round(kf.holdMs * scale));
    const scaledTransitionMs = Math.min(
      scaledHoldMs,
      Math.max(frameIntervalMs, Math.round(kf.transitionMs * scale)),
    );

    const transFrames = Math.max(2, Math.round(scaledTransitionMs / frameIntervalMs));
    const totalKfFrames = Math.max(transFrames, Math.round(scaledHoldMs / frameIntervalMs));
    const holdFrames = Math.max(isFinalKeyframe ? Math.max(6, Math.round(clampedFps * 0.5)) : 1, totalKfFrames - transFrames);

    // 1. Transition frames (t: 1/N .. 1.0)
    for (let f = 1; f <= transFrames; f += 1) {
      draft.push({
        keyframeIndex: kfIdx,
        stepSeq: kf.stepSeq,
        durationUs,
        transitionProgress: f / transFrames,
        holdProgress: 0,
        prevProgressRatio: prevRatio,
        isFinalKeyframe,
      });
    }

    // 2. Settled hold frames (holdProgress: 1/M .. 1.0; drives smooth Zoom-Out Reveal on final keyframe)
    for (let h = 1; h <= holdFrames; h += 1) {
      draft.push({
        keyframeIndex: kfIdx,
        stepSeq: kf.stepSeq,
        durationUs,
        transitionProgress: 1,
        holdProgress: h / holdFrames,
        prevProgressRatio: prevRatio,
        isFinalKeyframe,
      });
    }

    prevRatio = plan.totalSteps > 0 ? Math.min(1, kf.stepSeq / plan.totalSteps) : 1;
  }

  const totalFrames = draft.length;
  return draft.map((entry, idx) => ({
    ...entry,
    frameIndex: idx,
    totalFrames,
    timestampUs: idx * durationUs,
  }));
}

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new GraphVideoExportCancelledError());
  }
  return new Promise<void>((resolve, reject) => {
    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    const onAbort = () => {
      globalThis.clearTimeout(timer);
      reject(new GraphVideoExportCancelledError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function yieldToMainThread(signal?: AbortSignal): Promise<void> {
  return abortableDelay(0, signal);
}

function requestCanvasTrackFrame(stream: MediaStream): void {
  const track = stream.getVideoTracks()[0] as (MediaStreamTrack & { requestFrame?: () => void }) | undefined;
  if (track && typeof track.requestFrame === 'function') {
    try {
      track.requestFrame();
    } catch {
      // Ignore environments where requestFrame is unsupported on captureStream
    }
  }
}

function copyDescriptionBytes(
  description?: AllowSharedBufferSource,
): Uint8Array | null {
  if (!description) return null;
  if (description instanceof ArrayBuffer) {
    return new Uint8Array(description.slice(0));
  }
  if (ArrayBuffer.isView(description)) {
    return new Uint8Array(
      description.buffer.slice(description.byteOffset, description.byteOffset + description.byteLength),
    );
  }
  return null;
}

async function waitForEncoderQueueRoom(params: {
  encoder: WebCodecsEncoderLike;
  getFatalError: () => Error | null;
  getLastOutputAt: () => number;
  stallTimeoutMs: number;
  signal?: AbortSignal;
}): Promise<void> {
  const { encoder, getFatalError, getLastOutputAt, stallTimeoutMs, signal } = params;
  let lastProgressAt = Math.max(Date.now(), getLastOutputAt());
  let lastQueueSize = encoder.encodeQueueSize;

  while (encoder.encodeQueueSize >= WEBCODECS_MAX_QUEUE_SIZE) {
    if (signal?.aborted) {
      throw new GraphVideoExportCancelledError();
    }
    const fatal = getFatalError();
    if (fatal) {
      throw fatal;
    }
    if (encoder.state === 'closed') {
      throw new Error('VideoEncoder closed unexpectedly while draining encode queue');
    }

    const now = Date.now();
    const latestOutputAt = getLastOutputAt();
    if (latestOutputAt > lastProgressAt) {
      lastProgressAt = latestOutputAt;
    }
    if (encoder.encodeQueueSize < lastQueueSize) {
      lastQueueSize = encoder.encodeQueueSize;
      lastProgressAt = now;
    }
    if (now - lastProgressAt >= stallTimeoutMs) {
      throw new Error(`VideoEncoder stalled while draining encode queue after ${stallTimeoutMs}ms`);
    }

    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        globalThis.clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        encoder.ondequeue = null;
      };
      const onDone = () => {
        cleanup();
        resolve();
      };
      const onAbort = () => {
        cleanup();
        reject(new GraphVideoExportCancelledError());
      };
      const timer = globalThis.setTimeout(onDone, 16);
      encoder.ondequeue = onDone;
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }
}

async function flushEncoderWithInactivityTimeout(params: {
  encoder: WebCodecsEncoderLike;
  getFatalError: () => Error | null;
  getLastOutputAt: () => number;
  timeoutMs: number;
  signal?: AbortSignal;
}): Promise<void> {
  const { encoder, getFatalError, getLastOutputAt, timeoutMs, signal } = params;
  if (signal?.aborted) {
    throw new GraphVideoExportCancelledError();
  }
  const existingFatal = getFatalError();
  if (existingFatal) {
    throw existingFatal;
  }

  let flushStartedAt = Math.max(Date.now(), getLastOutputAt());
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      globalThis.clearInterval(watchdog);
      signal?.removeEventListener('abort', onAbort);
    };
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn();
    };
    const onAbort = () => {
      finish(() => reject(new GraphVideoExportCancelledError()));
    };
    const pollMs = Math.max(20, Math.min(200, Math.floor(timeoutMs / 4)));
    const watchdog = globalThis.setInterval(() => {
      if (signal?.aborted) {
        finish(() => reject(new GraphVideoExportCancelledError()));
        return;
      }
      const fatal = getFatalError();
      if (fatal) {
        finish(() => reject(fatal));
        return;
      }
      const latestOutputAt = getLastOutputAt();
      if (latestOutputAt > flushStartedAt) {
        flushStartedAt = latestOutputAt;
      }
      if (Date.now() - flushStartedAt >= timeoutMs) {
        finish(() =>
          reject(new Error(`VideoEncoder.flush() stalled without output after ${timeoutMs}ms`)),
        );
      }
    }, pollMs);

    signal?.addEventListener('abort', onAbort, { once: true });

    encoder.flush().then(
      () => finish(resolve),
      (err) => finish(() => reject(err instanceof Error ? err : new Error(String(err)))),
    );
  });
}

export interface EncodeScheduleVideoOptions<TFrame extends VideoScheduleFrameBase> {
  schedule: readonly TFrame[];
  totalKeyframes: number;
  totalSteps: number;
  logicalWidth?: number;
  logicalHeight?: number;
  pixelRatio?: number;
  fps?: number;
  videoBitsPerSecond?: number;
  signal?: AbortSignal;
  encoderPreference?: GraphVideoEncoderPreference;
  formatOverride?: SupportedVideoFormat;
  webCodecsProbeOverride?: () => Promise<WebCodecsProbeResult>;
  webCodecsEnvOverride?: WebCodecsProbeEnv;
  webCodecsQueueStallTimeoutMs?: number;
  webCodecsFlushTimeoutMs?: number;
  mediaRecorderStopTimeoutMs?: number;
  renderFrame: (
    ctx: CanvasRenderingContext2D,
    frame: TFrame,
    effectivePixelRatio: number,
  ) => void;
  onProgress?: (progress: ExportGraphVideoProgress) => void;
}

export interface EncodeScheduleVideoResult {
  blob: Blob;
  mimeType: string;
  extension: GraphVideoExtension;
  encoder: GraphVideoEncoderMode;
  width: number;
  height: number;
}

async function encodeWithWebCodecsMp4<TFrame extends VideoScheduleFrameBase>(params: {
  totalKeyframes: number;
  totalSteps: number;
  schedule: readonly TFrame[];
  canvas: HTMLCanvasElement;
  probe: WebCodecsProbeResult;
  fps: number;
  signal?: AbortSignal;
  env?: WebCodecsProbeEnv;
  queueStallTimeoutMs?: number;
  flushTimeoutMs?: number;
  renderFrame: (frame: TFrame) => void;
  reportProgress: (progress: ExportGraphVideoProgress) => void;
}): Promise<{ blob: Blob; mimeType: string; extension: 'mp4' }> {
  const {
    totalKeyframes,
    totalSteps,
    schedule,
    canvas,
    probe,
    fps,
    signal,
    env: envOverride,
    queueStallTimeoutMs = WEBCODECS_QUEUE_STALL_TIMEOUT_MS,
    flushTimeoutMs = WEBCODECS_FLUSH_TIMEOUT_MS,
    renderFrame,
    reportProgress,
  } = params;
  const env = envOverride ?? getDefaultWebCodecsEnv();
  const VideoEncoderCtor = env.VideoEncoder;
  const VideoFrameCtor = env.VideoFrame;

  if (!VideoEncoderCtor || !VideoFrameCtor || !probe.supported || !probe.codec) {
    throw new GraphVideoUnsupportedFormatError();
  }

  const width = probe.width ?? toEvenDimension(canvas.width);
  const height = probe.height ?? toEvenDimension(canvas.height);
  const muxer = new MinimalMp4Muxer({ width, height });

  let encoderFatalError: Error | null = null;
  let lastOutputAt = Date.now();
  let encoder: WebCodecsEncoderLike | null = null;

  const cleanupEncoder = () => {
    if (!encoder) return;
    const target = encoder;
    encoder = null;
    try {
      target.ondequeue = null;
      if (target.state !== 'closed') {
        target.close();
      }
    } catch {
      // Ignore close race on cancellation/error
    }
  };

  const onAbortSignal = () => {
    cleanupEncoder();
  };
  signal?.addEventListener('abort', onAbortSignal, { once: true });

  try {
    encoder = new VideoEncoderCtor({
      output: (chunk, metadata) => {
        lastOutputAt = Date.now();
        const bytes = new Uint8Array(chunk.byteLength);
        chunk.copyTo(bytes);
        const avcDecoderConfig = copyDescriptionBytes(metadata?.decoderConfig?.description);
        muxer.addVideoChunk({
          data: bytes,
          isKeyFrame: chunk.type === 'key',
          timestampUs: chunk.timestamp,
          durationUs: chunk.duration ?? Math.round(1_000_000 / fps),
          avcDecoderConfig,
        });
      },
      error: (err) => {
        encoderFatalError = err instanceof Error ? err : new Error(String(err));
      },
    });

    encoder.configure({
      codec: probe.codec,
      width,
      height,
      bitrate: probe.bitrate ?? DEFAULT_VIDEO_BITRATE,
      framerate: probe.framerate ?? fps,
      ...(probe.hardwareAcceleration ? { hardwareAcceleration: probe.hardwareAcceleration } : {}),
      avc: { format: probe.avcFormat ?? 'avc' },
    });

    const totalRenderFrames = schedule.length;
    const gopInterval = Math.max(fps, Math.round(fps * 2));

    for (let i = 0; i < totalRenderFrames; i += 1) {
      if (signal?.aborted) {
        throw new GraphVideoExportCancelledError();
      }
      if (encoderFatalError) {
        throw encoderFatalError;
      }

      const frameDesc = schedule[i];
      renderFrame(frameDesc);

      if (!encoder || encoder.state === 'closed') {
        throw signal?.aborted
          ? new GraphVideoExportCancelledError()
          : new Error('VideoEncoder closed unexpectedly');
      }

      await waitForEncoderQueueRoom({
        encoder,
        getFatalError: () => encoderFatalError,
        getLastOutputAt: () => lastOutputAt,
        stallTimeoutMs: queueStallTimeoutMs,
        signal,
      });

      const videoFrame = new VideoFrameCtor(canvas, {
        timestamp: frameDesc.timestampUs,
        duration: frameDesc.durationUs,
      });
      try {
        const isKeyFrame = i === 0 || i === totalRenderFrames - 1 || i % gopInterval === 0;
        encoder.encode(videoFrame, { keyFrame: isKeyFrame });
      } finally {
        videoFrame.close();
      }

      const isProgressTick =
        i === 0 ||
        i === totalRenderFrames - 1 ||
        (i + 1) % WEBCODECS_YIELD_INTERVAL_FRAMES === 0;

      if (isProgressTick) {
        const percent = Math.min(99, Math.max(1, Math.round(((i + 1) / totalRenderFrames) * 100)));
        reportProgress({
          currentFrame: frameDesc.keyframeIndex + 1,
          totalFrames: totalKeyframes,
          stepSeq: frameDesc.stepSeq,
          totalSteps,
          renderedFrames: i + 1,
          totalRenderFrames,
          percent,
          stage: 'rendering',
          encoder: 'webcodecs',
        });
      }

      if ((i + 1) % WEBCODECS_YIELD_INTERVAL_FRAMES === 0) {
        await yieldToMainThread(signal);
      }
    }

    if (signal?.aborted) {
      throw new GraphVideoExportCancelledError();
    }
    if (encoderFatalError) {
      throw encoderFatalError;
    }

    const lastFrame = schedule[totalRenderFrames - 1];
    reportProgress({
      currentFrame: totalKeyframes,
      totalFrames: totalKeyframes,
      stepSeq: lastFrame?.stepSeq ?? totalSteps,
      totalSteps,
      renderedFrames: totalRenderFrames,
      totalRenderFrames,
      percent: 100,
      stage: 'finalizing',
      encoder: 'webcodecs',
    });

    await flushEncoderWithInactivityTimeout({
      encoder,
      getFatalError: () => encoderFatalError,
      getLastOutputAt: () => lastOutputAt,
      timeoutMs: flushTimeoutMs,
      signal,
    });

    if (signal?.aborted) {
      throw new GraphVideoExportCancelledError();
    }
    if (encoderFatalError) {
      throw encoderFatalError;
    }

    const mp4Bytes = muxer.finalize();
    const mp4Copy = new Uint8Array(mp4Bytes.byteLength);
    mp4Copy.set(mp4Bytes);
    return {
      blob: new Blob([mp4Copy.buffer], { type: 'video/mp4' }),
      mimeType: 'video/mp4',
      extension: 'mp4',
    };
  } finally {
    signal?.removeEventListener('abort', onAbortSignal);
    cleanupEncoder();
  }
}

async function encodeWithMediaRecorder<TFrame extends VideoScheduleFrameBase>(params: {
  totalKeyframes: number;
  totalSteps: number;
  schedule: readonly TFrame[];
  canvas: HTMLCanvasElement;
  format: SupportedVideoFormat;
  fps: number;
  videoBitsPerSecond: number;
  signal?: AbortSignal;
  stopTimeoutMs?: number;
  renderFrame: (frame: TFrame) => void;
  reportProgress: (progress: ExportGraphVideoProgress) => void;
}): Promise<{ blob: Blob; mimeType: string; extension: 'mp4' | 'webm' }> {
  const {
    totalKeyframes,
    totalSteps,
    schedule,
    canvas,
    format,
    fps,
    videoBitsPerSecond,
    signal,
    stopTimeoutMs = MEDIA_RECORDER_STOP_TIMEOUT_MS,
    renderFrame,
    reportProgress,
  } = params;

  if (typeof canvas.captureStream !== 'function' || typeof MediaRecorder === 'undefined') {
    throw new GraphVideoUnsupportedFormatError();
  }

  const frameIntervalMs = Math.max(12, Math.round(1000 / fps));
  const stream = canvas.captureStream(fps);
  let recorder: MediaRecorder | null = null;
  const chunks: BlobPart[] = [];

  const cleanupStream = () => {
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // Ignore stop race on abort
      }
    }
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // Ignore already-stopped track errors
      }
    }
  };

  try {
    recorder = new MediaRecorder(stream, {
      mimeType: format.mimeType,
      videoBitsPerSecond,
    });

    const stoppedPromise = new Promise<void>((resolve, reject) => {
      if (!recorder) {
        resolve();
        return;
      }
      recorder.ondataavailable = (evt: BlobEvent) => {
        if (evt.data && evt.data.size > 0) {
          chunks.push(evt.data);
        }
      };
      recorder.onstop = () => resolve();
      recorder.onerror = (evt: Event) => {
        const mediaErr = (evt as Event & { error?: DOMException }).error;
        reject(mediaErr ?? new Error('MediaRecorder encoding failed'));
      };
    });

    const onAbortSignal = () => {
      cleanupStream();
    };
    signal?.addEventListener('abort', onAbortSignal, { once: true });

    try {
      // Paint initial frame immediately so stream track has valid pixels before recording starts
      renderFrame(schedule[0]);
      requestCanvasTrackFrame(stream);

      recorder.start(250);

      const totalRenderFrames = schedule.length;

      for (let i = 0; i < totalRenderFrames; i += 1) {
        if (signal?.aborted) {
          throw new GraphVideoExportCancelledError();
        }
        const frameDesc = schedule[i];
        renderFrame(frameDesc);
        requestCanvasTrackFrame(stream);

        if (i === 0 || i === totalRenderFrames - 1 || (i + 1) % 3 === 0) {
          const percent = Math.min(99, Math.max(1, Math.round(((i + 1) / totalRenderFrames) * 100)));
          reportProgress({
            currentFrame: frameDesc.keyframeIndex + 1,
            totalFrames: totalKeyframes,
            stepSeq: frameDesc.stepSeq,
            totalSteps,
            renderedFrames: i + 1,
            totalRenderFrames,
            percent,
            stage: 'rendering',
            encoder: 'mediarecorder',
          });
        }

        await abortableDelay(frameIntervalMs, signal);
      }

      if (signal?.aborted) {
        throw new GraphVideoExportCancelledError();
      }

      const lastFrame = schedule[totalRenderFrames - 1];
      reportProgress({
        currentFrame: totalKeyframes,
        totalFrames: totalKeyframes,
        stepSeq: lastFrame?.stepSeq ?? totalSteps,
        totalSteps,
        renderedFrames: totalRenderFrames,
        totalRenderFrames,
        percent: 100,
        stage: 'finalizing',
        encoder: 'mediarecorder',
      });

      if (recorder.state === 'recording') {
        try {
          recorder.requestData();
        } catch {
          // requestData is optional on some MediaRecorder implementations
        }
        recorder.stop();
      }

      await withBoundedTimeout(
        stoppedPromise,
        stopTimeoutMs,
        `MediaRecorder.stop() timed out after ${stopTimeoutMs}ms`,
      );

      if (signal?.aborted) {
        throw new GraphVideoExportCancelledError();
      }

      if (chunks.length === 0) {
        throw new Error('MediaRecorder finished without producing video data');
      }

      return {
        blob: new Blob(chunks, { type: format.mimeType }),
        mimeType: format.mimeType,
        extension: format.extension,
      };
    } finally {
      signal?.removeEventListener('abort', onAbortSignal);
    }
  } finally {
    cleanupStream();
  }
}

/**
 * Export an entire Living Graph replay into a crisp 30 FPS HD video Blob:
 * 1. Prefers pure-offline full-speed WebCodecs (`VideoEncoder` + pure-JS ISO-BMFF MP4 muxer)
 *    with zero real-time wait sleeps — encoding typical 15–30 step graphs in seconds.
 * 2. Seamlessly falls back to `MediaRecorder` when WebCodecs is unavailable or unsupported,
 *    preserving all continuous 30 FPS animations (layout morphing, edge draw, pop-in, ripples, camera).
 * 3. Immediately releases `VideoEncoder`, `VideoFrame`, `MediaStream` tracks, and offscreen canvas
 *    backing memory on completion or cancellation (strictly 0 FPS idle).
 */
/**
 * Shared offline video encoding runner (WebCodecs H.264 MP4 first, seamless MediaRecorder fallback).
 * Reused by both Living Graph video export and Rich/Sketch evolution video export.
 */
export async function encodeScheduleToVideoBlob<TFrame extends VideoScheduleFrameBase>(
  options: EncodeScheduleVideoOptions<TFrame>,
): Promise<EncodeScheduleVideoResult> {
  const { schedule, totalKeyframes, totalSteps, signal, onProgress } = options;
  if (signal?.aborted) {
    throw new GraphVideoExportCancelledError();
  }
  if (schedule.length === 0) {
    throw new Error('Cannot export video for an empty frame schedule');
  }

  const logicalW = options.logicalWidth ?? DEFAULT_VIDEO_LOGICAL_WIDTH;
  const logicalH = options.logicalHeight ?? DEFAULT_VIDEO_LOGICAL_HEIGHT;
  const pixelRatio = options.pixelRatio ?? DEFAULT_VIDEO_PIXEL_RATIO;
  const fps = Math.max(12, Math.min(60, Math.round(options.fps ?? DEFAULT_VIDEO_FPS)));
  const videoBitsPerSecond = options.videoBitsPerSecond ?? DEFAULT_VIDEO_BITRATE;

  const physicalW = toEvenDimension(logicalW * pixelRatio);
  const physicalH = toEvenDimension(logicalH * pixelRatio);
  const effectivePixelRatio = physicalW / logicalW;

  const strategy = await resolveGraphVideoEncoderStrategy({
    preference: options.encoderPreference ?? 'auto',
    formatOverride: options.formatOverride,
    width: physicalW,
    height: physicalH,
    fps,
    bitrate: videoBitsPerSecond,
    webCodecsProbe:
      options.webCodecsProbeOverride ??
      (options.webCodecsEnvOverride
        ? () =>
            probeWebCodecsMp4Support({
              width: physicalW,
              height: physicalH,
              fps,
              bitrate: videoBitsPerSecond,
              env: options.webCodecsEnvOverride,
            })
        : undefined),
  });

  if (!strategy) {
    throw new GraphVideoUnsupportedFormatError();
  }
  if (signal?.aborted) {
    throw new GraphVideoExportCancelledError();
  }

  const canvas = document.createElement('canvas');
  canvas.width = physicalW;
  canvas.height = physicalH;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    canvas.width = 0;
    canvas.height = 0;
    throw new Error('Failed to acquire 2D context for offscreen video export');
  }

  const renderFrame = (frame: TFrame) => {
    options.renderFrame(ctx, frame, effectivePixelRatio);
  };
  const reportProgress = (progress: ExportGraphVideoProgress) => {
    if (!signal?.aborted) {
      onProgress?.(progress);
    }
  };

  try {
    let encoded: {
      blob: Blob;
      mimeType: string;
      extension: 'mp4' | 'webm';
      encoder: GraphVideoEncoderMode;
    };

    if (strategy.mode === 'webcodecs' && strategy.webCodecs) {
      try {
        const res = await encodeWithWebCodecsMp4({
          totalKeyframes,
          totalSteps,
          schedule,
          canvas,
          probe: strategy.webCodecs,
          fps,
          signal,
          env: options.webCodecsEnvOverride,
          queueStallTimeoutMs: options.webCodecsQueueStallTimeoutMs,
          flushTimeoutMs: options.webCodecsFlushTimeoutMs,
          renderFrame,
          reportProgress,
        });
        encoded = { ...res, encoder: 'webcodecs' };
      } catch (err) {
        if (err instanceof GraphVideoExportCancelledError || signal?.aborted) {
          throw new GraphVideoExportCancelledError();
        }
        // If hardware/default WebCodecs failed or stalled, attempt a software WebCodecs retry before MediaRecorder fallback.
        let softwareRecovered: { blob: Blob; mimeType: string; extension: 'mp4' } | null = null;
        if (strategy.webCodecs.hardwareAcceleration !== 'prefer-software') {
          const swProbe = await probeWebCodecsMp4Support({
            width: physicalW,
            height: physicalH,
            fps,
            bitrate: videoBitsPerSecond,
            hardwareAcceleration: 'prefer-software',
            env: options.webCodecsEnvOverride,
          });
          if (swProbe.supported && !signal?.aborted) {
            try {
              softwareRecovered = await encodeWithWebCodecsMp4({
                totalKeyframes,
                totalSteps,
                schedule,
                canvas,
                probe: swProbe,
                fps,
                signal,
                env: options.webCodecsEnvOverride,
                queueStallTimeoutMs: options.webCodecsQueueStallTimeoutMs,
                flushTimeoutMs: options.webCodecsFlushTimeoutMs,
                renderFrame,
                reportProgress,
              });
            } catch (swErr) {
              if (swErr instanceof GraphVideoExportCancelledError || signal?.aborted) {
                throw new GraphVideoExportCancelledError();
              }
            }
          }
        }
        if (softwareRecovered) {
          encoded = { ...softwareRecovered, encoder: 'webcodecs' };
        } else {
          if ((options.encoderPreference ?? 'auto') === 'webcodecs') {
            throw err;
          }
          const fallbackFormat = options.formatOverride ?? pickSupportedVideoMimeType();
          if (!fallbackFormat) {
            throw err;
          }
          const res = await encodeWithMediaRecorder({
            totalKeyframes,
            totalSteps,
            schedule,
            canvas,
            format: fallbackFormat,
            fps,
            videoBitsPerSecond,
            signal,
            stopTimeoutMs: options.mediaRecorderStopTimeoutMs,
            renderFrame,
            reportProgress,
          });
          encoded = { ...res, encoder: 'mediarecorder' };
        }
      }
    } else {
      const format = strategy.mediaRecorderFormat ?? options.formatOverride ?? pickSupportedVideoMimeType();
      if (!format) {
        throw new GraphVideoUnsupportedFormatError();
      }
      const res = await encodeWithMediaRecorder({
        totalKeyframes,
        totalSteps,
        schedule,
        canvas,
        format,
        fps,
        videoBitsPerSecond,
        signal,
        stopTimeoutMs: options.mediaRecorderStopTimeoutMs,
        renderFrame,
        reportProgress,
      });
      encoded = { ...res, encoder: 'mediarecorder' };
    }

    if (signal?.aborted) {
      throw new GraphVideoExportCancelledError();
    }

    return {
      ...encoded,
      width: physicalW,
      height: physicalH,
    };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Export an entire Living Graph replay into a crisp 30 FPS HD video Blob:
 * 1. Prefers pure-offline full-speed WebCodecs (`VideoEncoder` + pure-JS ISO-BMFF MP4 muxer)
 *    with zero real-time wait sleeps — encoding typical 15–30 step graphs in seconds.
 * 2. Seamlessly falls back to `MediaRecorder` when WebCodecs is unavailable or unsupported,
 *    preserving all continuous 30 FPS animations (layout morphing, edge draw, pop-in, ripples, camera).
 * 3. Immediately releases `VideoEncoder`, `VideoFrame`, `MediaStream` tracks, and offscreen canvas
 *    backing memory on completion or cancellation (strictly 0 FPS idle).
 */
export async function exportGraphReplayVideo(
  options: ExportGraphReplayVideoOptions,
): Promise<ExportGraphReplayVideoResult> {
  const { plan, palette, signal, onProgress } = options;
  if (signal?.aborted) {
    throw new GraphVideoExportCancelledError();
  }
  if (plan.keyframes.length === 0) {
    throw new Error('Cannot export video for an empty graph plan');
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

  const schedule = buildGraphVideoFrameSchedule(plan, fps, timingScale);
  const stageH = Math.max(120, logicalH - DEFAULT_VIDEO_HEADER_HEIGHT - DEFAULT_VIDEO_FOOTER_HEIGHT);
  const camerasByKeyframe: GraphViewportTransform[] = plan.keyframes.map((kf) =>
    computeSmartCameraTarget(kf, plan.worldBounds, logicalW, stageH),
  );

  if (options.encoderOverride) {
    const physicalW = toEvenDimension(logicalW * pixelRatio);
    const physicalH = toEvenDimension(logicalH * pixelRatio);
    const effectivePixelRatio = physicalW / logicalW;
    const canvas = document.createElement('canvas');
    canvas.width = physicalW;
    canvas.height = physicalH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      canvas.width = 0;
      canvas.height = 0;
      throw new Error('Failed to acquire 2D context for offscreen video export');
    }
    const renderFrame = (frame: GraphVideoScheduledFrame) => {
      const kf = plan.keyframes[frame.keyframeIndex];
      const targetCamera = camerasByKeyframe[frame.keyframeIndex];
      const prevCamera =
        frame.keyframeIndex > 0 ? camerasByKeyframe[frame.keyframeIndex - 1] : targetCamera;
      renderGraphVideoFrame(ctx, plan, kf, palette, {
        logicalWidth: logicalW,
        logicalHeight: logicalH,
        pixelRatio: effectivePixelRatio,
        transitionProgress: frame.transitionProgress,
        holdProgress: frame.holdProgress,
        prevProgressRatio: frame.prevProgressRatio,
        prevCamera,
        targetCamera,
        isFinalKeyframe: frame.isFinalKeyframe,
        locale,
      });
    };
    const reportProgress = (progress: ExportGraphVideoProgress) => {
      if (!signal?.aborted) {
        onProgress?.(progress);
      }
    };
    try {
      const encoded = await options.encoderOverride({
        plan,
        palette,
        schedule,
        canvas,
        ctx,
        logicalWidth: logicalW,
        logicalHeight: logicalH,
        pixelRatio: effectivePixelRatio,
        fps,
        videoBitsPerSecond,
        locale,
        signal,
        renderFrame,
        reportProgress,
      });
      if (signal?.aborted) {
        throw new GraphVideoExportCancelledError();
      }
      const filename = buildGraphVideoFilename(plan.artifactId, plan.branchId, encoded.extension);
      const endMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      return {
        blob: encoded.blob,
        mimeType: encoded.mimeType,
        extension: encoded.extension,
        filename,
        width: physicalW,
        height: physicalH,
        keyframeCount: plan.keyframes.length,
        renderedFrameCount: schedule.length,
        durationMs: plan.totalDurationMs,
        elapsedMs: Math.max(0, Math.round(endMs - startMs)),
        encoder: encoded.encoder,
      };
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  }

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
      renderGraphVideoFrame(ctx, plan, kf, palette, {
        logicalWidth: logicalW,
        logicalHeight: logicalH,
        pixelRatio: effectivePixelRatio,
        transitionProgress: frame.transitionProgress,
        holdProgress: frame.holdProgress,
        prevProgressRatio: frame.prevProgressRatio,
        prevCamera,
        targetCamera,
        isFinalKeyframe: frame.isFinalKeyframe,
        locale,
      });
    },
  });

  const filename = buildGraphVideoFilename(plan.artifactId, plan.branchId, encoded.extension);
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

/**
 * Convert a binary Blob to a pure base64 string (without data-URL prefix) for Tauri IPC.
 */
export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('Failed to encode video blob'));
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.readAsDataURL(blob);
  });
}

/**
 * Trigger a browser local file download via Blob object URL and revoke it cleanly.
 */
export function triggerBrowserBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    window.setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 1000);
  }
}
