/**
 * Living Graph Video Export 2.0 public facade.
 * Re-exports modular planner, deterministic motion engine, HD vector renderer,
 * pure-JS ISO-BMFF MP4 muxer, and WebCodecs/MediaRecorder encoder pipeline.
 */

export {
  DEFAULT_VIDEO_END_FREEZE_MS,
  DEFAULT_VIDEO_FOOTER_HEIGHT,
  DEFAULT_VIDEO_FPS,
  DEFAULT_VIDEO_HEADER_HEIGHT,
  DEFAULT_VIDEO_LOGICAL_HEIGHT,
  DEFAULT_VIDEO_LOGICAL_WIDTH,
  DEFAULT_VIDEO_PIXEL_RATIO,
  GraphVideoExportCancelledError,
  GraphVideoUnsupportedFormatError,
  type CustomGraphVideoEncoderContext,
  type CustomGraphVideoEncoderFn,
  type CustomGraphVideoEncoderResult,
  type ExportGraphReplayVideoOptions,
  type ExportGraphReplayVideoResult,
  type ExportGraphVideoProgress,
  type GraphVideoEncoderMode,
  type GraphVideoEncoderPreference,
  type GraphVideoExportStage,
  type GraphVideoExtension,
  type GraphVideoKeyframe,
  type GraphVideoPlan,
  type GraphVideoScheduledFrame,
  type GraphVideoSpeed,
  type GraphVideoThemePalette,
  type GraphVideoWorldBounds,
  type PlanGraphVideoOptions,
  type RenderGraphVideoFrameOptions,
  type SupportedVideoFormat,
  type WebCodecsProbeResult,
} from './graphVideo/types';

export {
  buildGraphVideoFilename,
  planGraphVideoKeyframes,
  projectGraphBranch,
  resolveGraphVideoPalette,
} from './graphVideo/planner';

export {
  clamp01,
  computeGlobalGraphCamera,
  computeKeyframeFocusBounds,
  computeSmartCameraTarget,
  easeInOutCubic,
  easeOutBack,
  easeOutCubic,
  easeOutQuart,
  evaluateSampledPathAt,
  interpolateCameraTransform,
  interpolateGraphSceneLayout,
  interpolateSampledPaths,
  lerp,
  parseSvgPathData,
  resolveFrameCameraTransform,
  sampleSvgPath,
  sliceSampledPath,
  type AnimatedEdgeFrame,
  type AnimatedGroupFrame,
  type AnimatedNodeFrame,
  type BoundingBox2D,
  type InterpolatedGraphSceneFrame,
  type ParsedSvgPath,
  type ParsedSvgSegment,
  type SampledSvgPath,
  type SlicedSvgPath,
} from './graphVideo/motion';
export type { Point2D } from '@shared/lib/math';

export { renderGraphVideoFrame } from './graphVideo/renderer';

export {
  buildAvcDecoderConfigurationRecord,
  convertAnnexBToAvcc,
  MinimalMp4Muxer,
  splitAnnexBNalUnits,
  type Mp4MuxerOptions,
  type Mp4VideoChunkInput,
} from './graphVideo/mp4Muxer';

export {
  blobToBase64,
  buildGraphVideoFrameSchedule,
  checkGraphVideoExportCapability,
  exportGraphReplayVideo,
  pickSupportedVideoMimeType,
  probeWebCodecsMp4Support,
  resolveGraphVideoEncoderStrategy,
  triggerBrowserBlobDownload,
  WEBCODECS_H264_CODECS_HD,
  WEBCODECS_H264_CODECS_SD,
  type EncoderSelectionResult,
  type ProbeWebCodecsMp4Options,
  type WebCodecsProbeEnv,
} from './graphVideo/encoder';
