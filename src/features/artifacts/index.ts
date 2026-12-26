/**
 * Public entrypoint for the `artifacts` feature (L2).
 * Cross-feature and app-level consumers MUST import from `@features/artifacts`
 * rather than reaching into internal subpaths (`components/`, `hooks/`, `model/`).
 * Keep named exports strictly <= 40 symbols.
 */
import './components/artifact-card.css';
import './components/artifact-locate-highlight.css';
import './archive/components/archived-artifacts.css';

import {
  ARTIFACT_FRAME_EXTENSION_ID,
} from './frame/artifactFrameExtension';
import {
  ARTIFACT_SOURCE_BAR_HEIGHT,
  buildSessionArtifactsVisibilityPatch,
  deriveSessionArtifactsCollapseMap,
  extractArtifactCopyText,
  getArtifactKindBadgeLabel,
  getArtifactLiveStatus,
  getLinkedArtifactsForSession,
  hasArtifactLiveProposal,
  isArchivedArtifact,
  resolveArtifactSourceInfo,
} from './model/artifactDeliverables';
import {
  DEFAULT_ACP_FEEDBACK_COOLDOWN_SEC,
  artifactFeedbackRuleId,
  isArtifactFeedbackRuleForWidget,
  normalizeAcpFeedbackList,
  resolvePrimaryFeedbackTopic,
} from './model/artifactFeedback';
import {
  ARTIFACT_WIDGET_ID_PREFIX,
  isArtifactWidgetId,
  resolveArtifactDisplayTitle,
} from './model/offscreenArtifactLocate';
import { extractGraphSnapshotFromState } from './graph/model/artifactGraph';
import { isFileBackedArtifact } from './source-files/model/artifactSourceFiles';
import {
  buildBlockInlineAnchor,
  buildGraphNodeInlineAnchor,
  buildInlineCommentChipKey,
  buildInlineCommentDisplayPrefix,
  buildInlineCommentWireBlock,
  buildSelectionInlineAnchor,
  formatInlineCommentDisplayText,
  redactSensitiveInlineText,
  resolveInlineCommentSourceState,
  validateInlineCommentSubmission,
} from './inline-comment/model/artifactInlineComment';
import {
  defaultArtifactVersionHistoryStore,
  summarizeArtifactStateDiff,
} from './inline-comment/model/artifactVersionHistory';

// 1-8: Components
export { ArchivedArtifactsSection } from './archive/components/ArchivedArtifactsSection';
export { ArtifactFocusModal } from './components/ArtifactFocusModal';
export { ArtifactGraphForkModal } from './graph/components/ArtifactGraphForkModal';
export { ArtifactLiveApprovalModal } from './live/components/ArtifactLiveApprovalModal';
export { ArtifactLiveControls } from './live/components/ArtifactLiveControls';
export { ArtifactPreviewBody } from './components/ArtifactPreviewBody';
export {
  ArtifactSourceFileControls,
  ArtifactSourceMissingBanner,
} from './source-files/components/ArtifactSourceFileControls';

// 9-13: Hooks
export { useArtifactArchive } from './archive/hooks/useArtifactArchive';
export { useArtifactGraphFork } from './graph/hooks/useArtifactGraphFork';
export { useArtifactLive } from './live/hooks/useArtifactLive';
export { useArtifactSourceFiles } from './source-files/hooks/useArtifactSourceFiles';
export { useOffscreenArtifactLocate } from './hooks/useOffscreenArtifactLocate';

// 14-19: Registration, Bus & Direct Feedback Helpers
export { registerArtifactsCardKinds } from './registerArtifactsCardKinds';
export { registerArtifactsExtensions } from './registerArtifactsExtensions';
export { registerArtifactSessionPort } from './model/sessionPort';
export { artifactsBusHandlers } from './busHandlers';
export {
  describeArtifactFeedbackProposal,
  isArtifactFeedbackRuleId,
} from './model/artifactFeedback';

// 20: Grouped Helpers
export const artifactHelpers = {
  ARTIFACT_FRAME_EXTENSION_ID,
  ARTIFACT_SOURCE_BAR_HEIGHT,
  ARTIFACT_WIDGET_ID_PREFIX,
  DEFAULT_ACP_FEEDBACK_COOLDOWN_SEC,
  artifactFeedbackRuleId,
  artifactVersionHistoryStore: defaultArtifactVersionHistoryStore,
  buildBlockInlineAnchor,
  buildGraphNodeInlineAnchor,
  buildInlineCommentChipKey,
  buildInlineCommentDisplayPrefix,
  buildInlineCommentWireBlock,
  buildSelectionInlineAnchor,
  buildSessionArtifactsVisibilityPatch,
  deriveSessionArtifactsCollapseMap,
  extractArtifactCopyText,
  extractGraphSnapshotFromState,
  formatInlineCommentDisplayText,
  getArtifactKindBadgeLabel,
  getArtifactLiveStatus,
  getLinkedArtifactsForSession,
  hasArtifactLiveProposal,
  isArchivedArtifact,
  isArtifactFeedbackRuleForWidget,
  isArtifactWidgetId,
  isFileBackedArtifact,
  normalizeAcpFeedbackList,
  redactSensitiveInlineText,
  resolveArtifactDisplayTitle,
  resolveArtifactSourceInfo,
  resolveInlineCommentSourceState,
  resolvePrimaryFeedbackTopic,
  summarizeArtifactStateDiff,
  validateInlineCommentSubmission,
} as const;

// 21-35: Public Types
export type { ArtifactFrameExtensionData } from './frame/artifactFrameExtension';
export type {
  ArtifactInlineAnchor,
  ArtifactInlineAnchorType,
  ArtifactInlineCommentRequest,
  ArtifactInlineCommentSubmitHandler,
  ArtifactInlineCommentSubmitMode,
  ArtifactInlineCommentSubmitResult,
} from './inline-comment/model/artifactInlineComment';
export type { ArtifactLiveCoordinator } from './live/hooks/useArtifactLive';
export type { ArtifactLocateTarget } from './hooks/useOffscreenArtifactLocate';
export type { ArtifactSourceUiState } from './source-files/model/artifactSourceFiles';
export type { BusArtifactSignalKind } from './busHandlers';
export type { GraphForkRequestPayload } from './graph/model/artifactGraph';
export type {
  ParentCardResolution,
  ParentCardStatus,
} from './model/sessionPort';
export type { RestoredArtifactResult } from './archive/hooks/useArtifactArchive';
