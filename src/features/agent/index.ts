/**
 * Public entrypoint for the `agent` feature (L3).
 * Cross-feature and app-level consumers MUST import from `@features/agent`
 * rather than reaching into internal subpaths (`components/`, `hooks/`, `model/`).
 * Keep named exports strictly <= 40 symbols.
 */
import './lineage/components/acp-lineage.css';
import './drawer/components/agent-drawer.css';

import { resolveActiveAgentSpec } from './model/agentConfig';
import {
  getNewAcpSessionShortcutHint,
  isNewAcpSessionShortcut,
} from './session/model/acpShortcuts';
import {
  loadAcpCreateDefaults,
  resolveInitialAcpCreateFormValues,
} from './session/model/acpCreateDefaults';
import { isActiveVisibleAcpSession } from './lineage/model/acpLineage';
import { acpRecordToCanvasLayoutItem } from './timeline/model/acp-timeline/layout';
import {
  deriveDefaultAcpCardTitle,
  extractCwdName,
  getAcpEngineMeta,
} from './timeline/model/acp-timeline/metadata';
import { isAcpObserverSessionId } from './timeline/model/acp-timeline/types';
import { resolveTimelineArtifact } from './timeline/model/acpTimelineArtifactLink';
import { selectArchivableCompletedSessions } from './session/model/batchArchive';
import {
  bundleToContextChip,
  buildInlineCommentContextChip,
  CANVAS_CONTEXT_DRAG_MIME,
  MAX_CONTEXT_CHIPS_PER_SESSION,
  resolveZoneFeedMembers,
  writeContextDragData,
} from './composer/model/canvasContextChips';
import { defaultAcpContextChipsStore } from './composer/model/acpContextChipsStore';
import {
  buildCanvasContextWirePrompt,
  packCanvasContextForPrompt,
} from './composer/model/canvasContextPacker';

// 1-7: Components
export { AcpDrawer } from './drawer/components/AcpDrawer';
export { AcpFocusModal } from './focus/components/AcpFocusModal';
export { AddAcpSessionSection } from './session/components/AddAcpSessionSection';
export { AgentTab } from './settings/components/AgentTab';
export { ArchivedAcpSessionsSection } from './session/components/ArchivedAcpSessionsSection';
export {
  BatchArchiveSessionsModal,
  type BatchArchiveConfirmOptions,
} from './session/components/BatchArchiveSessionsModal';
export {
  CanvasContextFeedProvider,
  type CanvasContextFeedSource,
} from './composer/model/acpContextChipsStore';
export {
  ZoneFeedAgentMenu,
  type ZoneFeedMenuRequest,
} from './composer/components/ZoneFeedAgentMenu';
export { HudAcpStatusMenu } from './hud/components/HudAcpStatusMenu';
export { SessionCascadeModal } from './session/components/SessionCascadeModal';

// 8-17: Stores & Hooks
export {
  AcpRuntimeStoreContext,
  createAcpRuntimeStore,
  useAcpRuntimeStore,
  useAcpStatusVersion,
  type AcpRuntimeStore,
} from './session/model/acpRuntimeStore';
export { useAcpFocusNavigation } from './focus/hooks/useAcpFocusNavigation';
export { useAcpLineageEffects } from './lineage/hooks/useAcpLineageEffects';
export { useAcpSessions } from './session/hooks/useAcpSessions';
export { useAgentSession } from './session/hooks/useAgentSession';
export { useSessionCascadeDialog } from './session/hooks/useSessionCascadeDialog';
export { useTimelineArtifactLocate } from './timeline/hooks/useTimelineArtifactLocate';

// 18-20: Registration & Bus
export { registerAgentCardKinds } from './registerAgentCardKinds';
export { registerAgentExtensions } from './registerAgentExtensions';
export { agentBusHandlers } from './busHandlers';

// 21: Grouped Helpers
export const agentHelpers = {
  acpContextChipsStore: defaultAcpContextChipsStore,
  acpRecordToCanvasLayoutItem,
  buildCanvasContextWirePrompt,
  buildInlineCommentContextChip,
  bundleToContextChip,
  CANVAS_CONTEXT_DRAG_MIME,
  deriveDefaultAcpCardTitle,
  extractCwdName,
  getAcpEngineMeta,
  getNewAcpSessionShortcutHint,
  isAcpObserverSessionId,
  isActiveVisibleAcpSession,
  isNewAcpSessionShortcut,
  loadAcpCreateDefaults,
  MAX_CONTEXT_CHIPS_PER_SESSION,
  packCanvasContextForPrompt,
  resolveActiveAgentSpec,
  resolveInitialAcpCreateFormValues,
  resolveTimelineArtifact,
  resolveZoneFeedMembers,
  selectArchivableCompletedSessions,
  writeContextDragData,
} as const;

// 22-31: Public Types
export type { AcpCardRuntimeContext } from './registerAgentCardKinds';
export type {
  AcpComposerFocusRequest,
  LocateAcpSessionOptions,
} from './focus/hooks/useAcpFocusNavigation';
export type { AcpSessionRuntimeState } from './timeline/model/acp-timeline/types';
export type {
  CreateAcpSessionCardInput,
  RunQueuedPromptOptions,
} from './session/model/acpTypes';
export type {
  ResolveTimelineArtifactFn,
  ResolvedTimelineArtifact,
  TimelineArtifactRef,
} from './timeline/model/acpTimelineArtifactLink';
