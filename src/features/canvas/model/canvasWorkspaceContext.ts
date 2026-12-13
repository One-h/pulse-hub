import { createContext, useContext } from 'react';
import type React from 'react';
import type {
  useAcpFocusNavigation,
  useAcpSessions,
  useAgentSession,
  useSessionCascadeDialog,
  useTimelineArtifactLocate,
} from '@features/agent';
import type {
  useArtifactGraphFork,
  useOffscreenArtifactLocate,
} from '@features/artifacts';
import type { useEdgeSummon } from '@features/desktop';
import type { useNotifications } from '@features/notifications';
import type { useDesktopSettings } from '@features/settings';
import type { useCardAiActions } from '@features/widgets';
import type { useCanvasMinimap } from '../hooks/useCanvasMinimap';
import type { useCanvasState } from '../hooks/useCanvasState';
import type { useCanvasZones } from '../hooks/useCanvasZones';

export interface CanvasWorkspaceBusController {
  pulseTopologyEnabled: boolean;
  pulseTopologyEnabledRef: React.MutableRefObject<boolean>;
  handleSetPulseTopologyEnabled: (enabled: boolean) => void;
}

export interface CanvasWorkspaceOverlaysController {
  setFocusArtifactWidgetId: React.Dispatch<React.SetStateAction<string | null>>;
  locatedWidgetId: string | null;
  addCardOpen: boolean;
  addCardFocusSeq: number;
  setAddCardOpen: React.Dispatch<React.SetStateAction<boolean>>;
}

export interface CanvasWorkspaceValue {
  desktop: ReturnType<typeof useDesktopSettings>;
  canvas: ReturnType<typeof useCanvasState>;
  canvasZones: ReturnType<typeof useCanvasZones>;
  onSelectedIdsChange: (ids: ReadonlySet<string>) => void;
  edgeSummon: ReturnType<typeof useEdgeSummon>;
  agent: ReturnType<typeof useAgentSession>;
  notifications: ReturnType<typeof useNotifications>;
  bus: CanvasWorkspaceBusController;
  cardAi: ReturnType<typeof useCardAiActions>;
  acpSessions: ReturnType<typeof useAcpSessions>;
  acpFocus: ReturnType<typeof useAcpFocusNavigation>;
  graphFork: ReturnType<typeof useArtifactGraphFork>;
  sessionCascade: ReturnType<typeof useSessionCascadeDialog>;
  minimap: ReturnType<typeof useCanvasMinimap>;
  locateWidget: ReturnType<typeof useOffscreenArtifactLocate>['locateArtifact'];
  revealWidget: ReturnType<typeof useOffscreenArtifactLocate>['revealWidget'];
  timelineArtifactLocate: ReturnType<typeof useTimelineArtifactLocate>;
  overlays: CanvasWorkspaceOverlaysController;
  activeCanvasDisplayName: string;
}

export const CanvasWorkspaceContext = createContext<CanvasWorkspaceValue | null>(null);

export function useCanvasWorkspace(): CanvasWorkspaceValue {
  const ctx = useContext(CanvasWorkspaceContext);
  if (!ctx) {
    throw new Error('useCanvasWorkspace must be used inside <CanvasWorkspaceContext.Provider>');
  }
  return ctx;
}
