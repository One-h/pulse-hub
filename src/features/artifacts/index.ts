/**
 * Public entrypoint for the `artifacts` feature.
 * Cross-feature and app-level consumers MUST import from `@features/artifacts`
 * rather than reaching into internal subpaths (`components/`, `hooks/`, `model/`).
 */
import './components/artifact-card.css';
import './components/artifact-locate-highlight.css';
import './archive/components/archived-artifacts.css';

// Root artifacts
export * from './components/ArtifactFocusModal';
export * from './components/ArtifactPreviewBody';
export * from './hooks/useOffscreenArtifactLocate';
export * from './model/artifactDeliverables';
export * from './model/artifactFeedback';
export * from './model/artifactSemantic';
export * from './model/offscreenArtifactLocate';
export * from './model/sessionPort';
export * from './frame/artifactFrameExtension';
export * from './registerArtifactsCardKinds';
export * from './registerArtifactsExtensions';
export * from './busHandlers';

// Graph
export * from './graph/components/ArtifactGraphCard';
export * from './graph/components/ArtifactGraphForkModal';
export * from './graph/hooks/useArtifactGraphFork';
export * from './graph/hooks/useGraphLiveMotion';
export * from './graph/hooks/useGraphStageGestures';
export * from './graph/model/artifactGraph';

// Rich
export * from './rich/components/RichArtifactView';
export * from './rich/components/RichReplayBar';
export * from './rich/hooks/useRichArtifactReplay';
export * from './rich/model/richHistory';
export * from './rich/model/richReplay';

// Live
export * from './live/components/ArtifactLiveControls';
export * from './live/components/ArtifactLiveApprovalModal';
export * from './live/hooks/useArtifactLive';

// Source files
export * from './source-files/components/ArtifactSourceFileControls';
export * from './source-files/hooks/useArtifactSourceFiles';
export * from './source-files/model/artifactSourceFiles';

// Archive
export * from './archive/components/ArchivedArtifactsSection';
export * from './archive/hooks/useArtifactArchive';

// Video export
export * from './video-export/hooks/useGraphVideoExport';
export * from './video-export/hooks/useRichVideoExport';
export * from './video-export/model/graphVideoExport';
export * from './video-export/model/richVideoExport';
export { drawRichNodeBlocksPreview } from './video-export/model/graphVideo/richNodeRenderer';
