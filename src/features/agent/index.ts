/**
 * Public entrypoint for the `agent` feature.
 * Cross-feature and app-level consumers MUST import from `@features/agent`
 * rather than reaching into internal subpaths (`components/`, `hooks/`, `model/`).
 */
import './lineage/components/acp-lineage.css';
import './drawer/components/agent-drawer.css';

export * from './model/agentConfig';

// Session
export * from './session/components/AcpSessionCard';
export * from './session/components/AcpSessionControls';
export * from './session/components/AcpInlineTitle';
export * from './session/components/AcpCwdBadge';
export * from './session/components/AcpPermissionModeSegmented';
export * from './session/components/AddAcpSessionSection';
export * from './session/components/ArchivedAcpSessionsSection';
export * from './session/components/SessionCascadeModal';
export * from './session/hooks/useAcpSessions';
export * from './session/hooks/useAgentSession';
export * from './session/hooks/useAcpEngineCapabilitiesProbe';
export * from './session/hooks/useSessionCascadeDialog';
export * from './session/hooks/useAcpSessionActions';
export * from './session/hooks/useAcpSessionLoader';
export * from './session/hooks/useAcpTurnActions';
export * from './session/hooks/useAcpEventStream';
export * from './session/model/acpCardGeometry';
export * from './session/model/acpSemantic';
export * from './session/model/acpShortcuts';
export * from './session/model/acpCreateDefaults';
export * from './session/model/acpTypes';
export * from './session/model/acpRuntimeStore';
export * from './registerAgentCardKinds';
export * from './registerAgentExtensions';
export * from './busHandlers';

// Timeline
export * from './timeline/components/AcpTimelineView';
export {
  AcpAssistantMessageBlock,
  AcpErrorBlock,
  AcpPermissionBlock,
  AcpProcessGroupBlock as AcpProcessGroupBlockView,
  AcpTimelineBlock,
  AcpTimelineHistoryList,
  AcpUserMessageBlock,
  type AcpTimelineBlockProps,
  type AcpTimelineHistoryListProps,
} from './timeline/components/AcpTimelineBlock';
export * from './timeline/components/AcpTimelineAttachments';
export * from './timeline/hooks/useAcpTimelineScroll';
export * from './timeline/hooks/useTimelineArtifactLocate';
export * from './timeline/model/acpSessionTimeline';
export * from './timeline/model/acpTimelineWindow';
export * from './timeline/model/acpTimelineArtifactLink';

// Composer
export * from './composer/components/AcpAttachmentPreviewBar';
export * from './composer/hooks/useAcpComposerAttachments';
export * from './composer/model/acpComposer';
export * from './composer/model/acpAttachments';

// Lineage
export * from './lineage/hooks/useAcpLineageEffects';
export * from './lineage/model/acpLineage';
export * from './lineage/model/acpLineageGeometry';
export * from './lineage/model/acpLineageOverlay';

// Focus
export * from './focus/components/AcpFocusModal';
export * from './focus/components/AcpFocusArtifactPane';
export * from './focus/components/AcpFocusLinkedArtifactsBar';
export * from './focus/hooks/useAcpFocusLinkedArtifacts';
export * from './focus/hooks/useAcpFocusNavigation';
export * from './focus/model/acpFocusLinkedArtifacts';

// Drawer
export * from './drawer/components/AcpDrawer';

// HUD
export * from './hud/components/HudAcpStatusMenu';
export * from './hud/model/hudAcpStatus';

// Settings
export * from './settings/components/AgentTab';
export * from './settings/components/CanvasObserverSection';
export * from './settings/components/defaultCwdPicker';
