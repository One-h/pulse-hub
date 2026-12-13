import type { SchemaBlock } from '../../../../../components/schemaBlocks'; // TODO(#378)
import type { ResolvedLocale } from '@shared/i18n';
import type {
  GraphVideoEncoderMode,
  GraphVideoEncoderPreference,
  GraphVideoExportStage,
  GraphVideoExtension,
  GraphVideoSpeed,
  GraphVideoThemePalette,
  SupportedVideoFormat,
  VideoScheduleFrameBase,
  WebCodecsProbeResult,
} from '../graphVideo/types';

export interface RichFocusBounds {
  minY: number;
  maxY: number;
}

export interface RichCameraState {
  scale: number;
  scrollY: number;
}

export interface RichShapeWorldBounds {
  shapeId: string;
  minY: number;
  maxY: number;
}

export interface RichLayoutBlockBox {
  id: string | null;
  type: string;
  x: number;
  y: number;
  w: number;
  h: number;
  block: SchemaBlock;
  /** Child boxes for row/grid/tabs or sketch shape bounds. */
  children?: RichLayoutBlockBox[];
  sketchShapes?: RichShapeWorldBounds[];
}

export interface RichDocumentLayout {
  docWidth: number;
  headerHeight: number;
  footerHeight: number;
  totalHeight: number;
  blocks: RichLayoutBlockBox[];
  blockBoundsById: Record<string, RichFocusBounds>;
  shapeBoundsById: Record<string, RichFocusBounds>;
}

export interface RichVideoKeyframe {
  index: number;
  stepSeq: number;
  totalSteps: number;
  ts: number;
  caption: string;
  state: Record<string, unknown>;
  addedBlockIds: string[];
  addedShapeIds: string[];
  layout: RichDocumentLayout;
  focusBounds: RichFocusBounds;
  holdMs: number;
  transitionMs: number;
}

export interface RichVideoPlan {
  artifactId: string;
  title: string;
  totalSteps: number;
  speed: GraphVideoSpeed;
  docWidth: number;
  keyframes: RichVideoKeyframe[];
  totalDurationMs: number;
}

export interface RichVideoScheduledFrame extends VideoScheduleFrameBase {
  transitionProgress: number;
  holdProgress: number;
  prevProgressRatio: number;
  isFinalKeyframe: boolean;
}

export interface PlanRichVideoOptions {
  artifactId?: string;
  title?: string;
  speed?: GraphVideoSpeed;
  locale?: ResolvedLocale;
  docWidth?: number;
  endFreezeMs?: number;
  sketchStyleOverride?: 'clean' | 'hand';
}

export interface RenderRichVideoFrameOptions {
  logicalWidth?: number;
  logicalHeight?: number;
  pixelRatio?: number;
  transitionProgress?: number;
  holdProgress?: number;
  prevProgressRatio?: number;
  prevCamera?: RichCameraState | null;
  targetCamera?: RichCameraState | null;
  cameraOverride?: RichCameraState | null;
  locale?: ResolvedLocale;
  sketchStyleOverride?: 'clean' | 'hand';
}

export interface ExportRichVideoProgress {
  currentFrame: number;
  totalFrames: number;
  stepSeq: number;
  totalSteps: number;
  renderedFrames: number;
  totalRenderFrames: number;
  percent: number;
  stage: GraphVideoExportStage;
  encoder: GraphVideoEncoderMode;
}

export interface ExportRichReplayVideoOptions {
  plan: RichVideoPlan;
  palette: GraphVideoThemePalette;
  locale?: ResolvedLocale;
  logicalWidth?: number;
  logicalHeight?: number;
  pixelRatio?: number;
  fps?: number;
  videoBitsPerSecond?: number;
  timingScale?: number;
  sketchStyleOverride?: 'clean' | 'hand';
  signal?: AbortSignal;
  onProgress?: (progress: ExportRichVideoProgress) => void;
  encoderPreference?: GraphVideoEncoderPreference;
  formatOverride?: SupportedVideoFormat;
  webCodecsProbeOverride?: () => Promise<WebCodecsProbeResult>;
}

export interface ExportRichReplayVideoResult {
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

export const DEFAULT_RICH_DOC_WIDTH = 760;
export const DEFAULT_RICH_VIDEO_END_FREEZE_MS = 1400;
