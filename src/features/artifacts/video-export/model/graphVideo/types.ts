import type { GraphMilestone, GraphProjection } from '@contracts';
import type { ResolvedLocale } from '@shared/i18n';
import type {
  GraphLayoutDirection,
  GraphLayoutDirectionPreference,
  GraphSceneLayout,
  GraphViewportTransform,
} from '../../../graph/model/artifactGraph';

export type GraphVideoSpeed = 1 | 1.5 | 2;
export type GraphVideoExtension = 'mp4' | 'webm';
export type GraphVideoEncoderMode = 'webcodecs' | 'mediarecorder';
export type GraphVideoEncoderPreference = 'auto' | GraphVideoEncoderMode;
export type GraphVideoExportStage = 'rendering' | 'finalizing';

export interface SupportedVideoFormat {
  mimeType: string;
  extension: GraphVideoExtension;
}

export interface GraphVideoThemePalette {
  mode: 'dark' | 'light';
  canvasBg: string;
  surface: string;
  surfaceElevated: string;
  border: string;
  borderStrong: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  accent: string;
  accentSoft: string;
  success: string;
  warning: string;
  danger: string;
  exploring: string;
  evolves: string;
  decidedAmber: string;
  fontSans: string;
  fontMono: string;
}

export interface GraphVideoWorldBounds {
  width: number;
  height: number;
  direction: GraphLayoutDirection;
}

export interface GraphVideoKeyframe {
  index: number;
  stepSeq: number;
  startSeq: number;
  endSeq: number;
  totalSteps: number;
  projection: GraphProjection;
  prevProjection: GraphProjection | null;
  layout: GraphSceneLayout;
  prevLayout: GraphSceneLayout | null;
  changedNodeIds: string[];
  changedEdgeIds: string[];
  changedGroupIds: string[];
  newNodeIds: string[];
  newEdgeIds: string[];
  newGroupIds: string[];
  statusChangedNodeIds: string[];
  hasStatusTransition: boolean;
  milestone: GraphMilestone | null;
  caption: string;
  holdMs: number;
  transitionMs: number;
}

export interface GraphVideoPlan {
  artifactId: string;
  branchId: string;
  branchLabel: string;
  title: string;
  totalSteps: number;
  speed: GraphVideoSpeed;
  worldBounds: GraphVideoWorldBounds;
  keyframes: GraphVideoKeyframe[];
  totalDurationMs: number;
}

export interface PlanGraphVideoOptions {
  branchId?: string;
  branchLabel?: string;
  title?: string;
  speed?: GraphVideoSpeed;
  hideRejected?: boolean;
  direction?: GraphLayoutDirectionPreference;
  locale?: ResolvedLocale;
  stageWidth?: number;
  stageHeight?: number;
  batchWindowMs?: number;
  maxBatchSize?: number;
  endFreezeMs?: number;
}

export interface RenderGraphVideoFrameOptions {
  logicalWidth?: number;
  logicalHeight?: number;
  pixelRatio?: number;
  /** 0..1 animation progress inside the current keyframe (layout morph / edge draw / pop-in / ripple). */
  transitionProgress?: number;
  /** 0..1 dwell progress after transition completes (drives final panoramic Zoom-Out Reveal). */
  holdProgress?: number;
  /** Progress ratio (0..1) of the previous keyframe for smooth timeline bar interpolation. */
  prevProgressRatio?: number;
  /** Optional explicit previous camera transform for smooth inter-keyframe camera interpolation. */
  prevCamera?: GraphViewportTransform | null;
  /** Optional explicit target camera transform for this keyframe. */
  targetCamera?: GraphViewportTransform | null;
  /** Optional direct camera override (bypasses auto smart camera interpolation). */
  cameraOverride?: GraphViewportTransform | null;
  /** Whether to treat this frame as the final panoramic reveal keyframe (auto-detected if omitted). */
  isFinalKeyframe?: boolean;
  locale?: ResolvedLocale;
}

export interface ExportGraphVideoProgress {
  /** Keyframe index (1-based) for backwards compatibility. */
  currentFrame: number;
  /** Total keyframes for backwards compatibility. */
  totalFrames: number;
  stepSeq: number;
  totalSteps: number;
  /** Fine-grained rendered video frame counter (1-based). */
  renderedFrames: number;
  /** Total scheduled 30 FPS video frames. */
  totalRenderFrames: number;
  /** Integer percentage 0..100. */
  percent: number;
  /** Export stage distinguishing frame encoding from final container muxing/flush. */
  stage: GraphVideoExportStage;
  /** Active encoder backend. */
  encoder: GraphVideoEncoderMode;
}

export interface WebCodecsProbeResult {
  supported: boolean;
  codec?: string;
  width?: number;
  height?: number;
  framerate?: number;
  bitrate?: number;
  avcFormat?: 'avc' | 'annexb';
  hardwareAcceleration?: 'no-preference' | 'prefer-hardware' | 'prefer-software';
  reason?: string;
}

export interface VideoScheduleFrameBase {
  frameIndex: number;
  totalFrames: number;
  keyframeIndex: number;
  stepSeq: number;
  timestampUs: number;
  durationUs: number;
}

export interface GraphVideoScheduledFrame extends VideoScheduleFrameBase {
  transitionProgress: number;
  holdProgress: number;
  prevProgressRatio: number;
  isFinalKeyframe: boolean;
}

export interface CustomGraphVideoEncoderContext {
  plan: GraphVideoPlan;
  palette: GraphVideoThemePalette;
  schedule: readonly GraphVideoScheduledFrame[];
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  logicalWidth: number;
  logicalHeight: number;
  pixelRatio: number;
  fps: number;
  videoBitsPerSecond: number;
  locale: ResolvedLocale;
  signal?: AbortSignal;
  renderFrame: (frame: GraphVideoScheduledFrame) => void;
  reportProgress: (progress: ExportGraphVideoProgress) => void;
}

export interface CustomGraphVideoEncoderResult {
  blob: Blob;
  mimeType: string;
  extension: GraphVideoExtension;
  encoder: GraphVideoEncoderMode;
}

export type CustomGraphVideoEncoderFn = (
  context: CustomGraphVideoEncoderContext,
) => Promise<CustomGraphVideoEncoderResult>;

export interface ExportGraphReplayVideoOptions {
  plan: GraphVideoPlan;
  palette: GraphVideoThemePalette;
  locale?: ResolvedLocale;
  logicalWidth?: number;
  logicalHeight?: number;
  pixelRatio?: number;
  fps?: number;
  videoBitsPerSecond?: number;
  signal?: AbortSignal;
  onProgress?: (progress: ExportGraphVideoProgress) => void;
  /** Preferred encoder strategy: defaults to `'auto'` (WebCodecs MP4 first, MediaRecorder fallback). */
  encoderPreference?: GraphVideoEncoderPreference;
  /** Test seam for deterministic format selection on the MediaRecorder path. */
  formatOverride?: SupportedVideoFormat;
  /** Test seam to inject a custom WebCodecs capability probe. */
  webCodecsProbeOverride?: () => Promise<WebCodecsProbeResult>;
  /** Test seam to inject a custom encoder implementation (unit/integration testing). */
  encoderOverride?: CustomGraphVideoEncoderFn;
  /** Optional scale factor for frame timing (defaults to 1). */
  timingScale?: number;
}

export interface ExportGraphReplayVideoResult {
  blob: Blob;
  mimeType: string;
  extension: GraphVideoExtension;
  filename: string;
  width: number;
  height: number;
  keyframeCount: number;
  renderedFrameCount: number;
  durationMs: number;
  elapsedMs: number;
  encoder: GraphVideoEncoderMode;
}

export class GraphVideoExportCancelledError extends Error {
  constructor() {
    super('Graph video export cancelled');
    this.name = 'GraphVideoExportCancelledError';
  }
}

export class GraphVideoUnsupportedFormatError extends Error {
  constructor() {
    super('No supported video MIME type found');
    this.name = 'GraphVideoUnsupportedFormatError';
  }
}

/**
 * Default 16:9 HD logical canvas geometry rendered at 2x DPR (1920x1080 physical pixels) at 30 FPS.
 */
export const DEFAULT_VIDEO_LOGICAL_WIDTH = 960;
export const DEFAULT_VIDEO_LOGICAL_HEIGHT = 540;
export const DEFAULT_VIDEO_PIXEL_RATIO = 2;
export const DEFAULT_VIDEO_HEADER_HEIGHT = 48;
export const DEFAULT_VIDEO_FOOTER_HEIGHT = 60;
export const DEFAULT_VIDEO_FPS = 30;
export const DEFAULT_VIDEO_END_FREEZE_MS = 1400;
