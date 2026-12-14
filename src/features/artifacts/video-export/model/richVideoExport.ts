/**
 * Rich / Sketch Evolution Video Export public facade.
 */
export {
  DEFAULT_RICH_DOC_WIDTH,
  DEFAULT_RICH_VIDEO_END_FREEZE_MS,
} from './richVideo/types';
export type {
  ExportRichReplayVideoOptions,
  ExportRichReplayVideoResult,
  ExportRichVideoProgress,
  PlanRichVideoOptions,
  RenderRichVideoFrameOptions,
  RichCameraState,
  RichDocumentLayout,
  RichFocusBounds,
  RichLayoutBlockBox,
  RichShapeWorldBounds,
  RichVideoKeyframe,
  RichVideoPlan,
  RichVideoScheduledFrame,
} from './richVideo/types';
export {
  buildRichVideoFilename,
  buildRichVideoFrameSchedule,
  computeRichCameraTarget,
  computeRichFocusBounds,
  interpolateRichCamera,
  layoutRichDocument,
  planRichVideoKeyframes,
  synthesizeFlowVideoSnapshots,
  synthesizeSketchVideoSnapshots,
} from './richVideo/planner';
export {
  drawFlowBlockForVideo,
} from './richVideo/flowRenderer';
export {
  computeStaggeredShapeProgress,
  drawSketchBlockForVideo,
  resolveVideoSketchColorPair,
  sliceSketchSubpaths,
  splitAndSampleSketchSvgPath,
} from './richVideo/sketchRenderer';
export { renderRichVideoFrame } from './richVideo/renderer';
export { exportRichReplayVideo } from './richVideo/encoder';
