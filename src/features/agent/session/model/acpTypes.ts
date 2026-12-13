import type React from 'react';
import type {
  AcpPermissionDecision,
  AcpPermissionMode,
  AcpPromptAttachment,
  AcpRouteDispatchEvent,
  AcpSessionCardRecord,
  AcpThoughtLevelSetResult,
  BusEvent,
  CanvasLayoutItem,
  CascadeArtifactsPolicy,
  DefaultAcpPermissionMode,
  RenderedBox,
} from '@contracts';
import type { WidgetBundleDto } from '../../../../canvas-runtime/canvasSync'; // TODO(#378)
import type {
  AcpSessionRuntimeState,
  AcpStreamEventPayload,
} from '../../timeline/model/acpSessionTimeline';
import type { AcpRuntimeStore } from './acpRuntimeStore';
import type { DetectedAcpAgent } from '../../model/agentConfig';

export type { AcpThoughtLevelSetResult };

export interface AcpModelSetResult {
  supported: boolean;
  appliedLive: boolean;
  currentModelId?: string | null;
  message?: string | null;
}

export interface AcpAutoResumeNotice {
  count: number;
  sessionIds: string[];
}

export interface CreateAcpSessionCardInput {
  engine: string;
  cwd: string;
  title?: string;
  canvasId?: string;
  systemPrompt?: string | null;
  modelId?: string;
  thoughtLevel?: string;
  permissionMode?: AcpPermissionMode;
  autoDeliverArtifacts?: boolean;
  parentSessionId?: string | null;
}

export interface SendAcpPromptOptions {
  sourceLabel?: string;
  wireText?: string;
  attachments?: AcpPromptAttachment[];
}

export interface RunQueuedPromptOptions {
  force?: boolean;
}

export interface UpdateAcpSessionConfigPatch {
  title?: string;
  engine?: string;
  cwd?: string;
  autoDeliverArtifacts?: boolean;
  observerPaused?: boolean;
}

export interface AcpSessionsCoordinatorEventMap {
  activeCanvasChanged: { nextCanvasId: string };
  canvasDeleted: { canvasId: string };
}

export interface AcpSessionsCoordinatorCommandMap {
  applyAcpLayouts: (items: readonly CanvasLayoutItem[], persist: boolean) => void;
  loadAcpSessions: (canvasId?: string) => Promise<void>;
  deliverPreviewAcpRoute: (
    dispatch: AcpRouteDispatchEvent,
  ) => Promise<{ ok: boolean; sessionLabel?: string; error?: string }>;
}

export interface AcpSessionsCoordinator {
  on<K extends keyof AcpSessionsCoordinatorEventMap>(
    event: K,
    listener: (payload: AcpSessionsCoordinatorEventMap[K]) => void,
  ): () => void;
  registerHandler<K extends keyof AcpSessionsCoordinatorCommandMap>(
    name: K,
    handler: AcpSessionsCoordinatorCommandMap[K],
  ): () => void;
  registerAcpSessionsReader(reader: () => readonly AcpSessionCardRecord[]): () => void;
  emitPulseEvents(events: readonly BusEvent[]): void;
}

export interface UseAcpSessionsParams {
  activeCanvasId: string;
  activeCanvasName?: string;
  defaultPermissionMode?: DefaultAcpPermissionMode;
  defaultAutoDeliverArtifacts?: boolean;
  defaultEngine?: string;
  bundles: readonly WidgetBundleDto[];
  agents: readonly DetectedAcpAgent[];
  acpRuntimeStore?: AcpRuntimeStore;
  coordinator?: AcpSessionsCoordinator;
  deferInitialTauriLoad?: boolean;
  getViewportWorldRect?: () => RenderedBox | null;
  showToast: (text: string, variant?: 'info' | 'success' | 'error') => void;
  onEmitPulseEvents?: (events: readonly BusEvent[]) => void;
}

export interface UseAcpSessionsResult {
  sessions: AcpSessionCardRecord[];
  drawerSession: AcpSessionCardRecord | null;
  acpRuntimeStore: AcpRuntimeStore;
  getRuntimeSnapshot: () => Readonly<Record<string, AcpSessionRuntimeState>>;
  visibleSessions: AcpSessionCardRecord[];
  archivedSessions: AcpSessionCardRecord[];
  visibleLayoutItems: CanvasLayoutItem[];
  defaultCwd: string;
  recentCwds: string[];
  focusSessionId: string | null;
  setFocusSessionId: React.Dispatch<React.SetStateAction<string | null>>;
  markSessionRead: (sessionId: string) => void;
  creatingSession: boolean;
  loadSessions: (canvasId?: string) => Promise<void>;
  loadEarlierHistory: (sessionId: string) => Promise<boolean>;
  notifyAutoResumed: (sessionIds: readonly string[]) => void;
  createSessionCard: (input: CreateAcpSessionCardInput) => Promise<AcpSessionCardRecord | null>;
  sendPrompt: (
    sessionId: string,
    text: string,
    options?: string | SendAcpPromptOptions,
  ) => Promise<void>;
  sendRoutedPrompt: (
    sessionId: string,
    text: string,
    sourceLabel?: string,
  ) => Promise<{ ok: boolean; sessionLabel?: string; error?: string }>;
  cancelTurn: (sessionId: string) => Promise<void>;
  respondPermission: (
    sessionId: string,
    requestId: string,
    decision: AcpPermissionDecision,
  ) => Promise<void>;
  setSessionModel: (sessionId: string, modelId: string) => Promise<void>;
  setSessionThoughtLevel: (sessionId: string, thoughtLevel: string) => Promise<void>;
  setSessionPermissionMode: (sessionId: string, permissionMode: AcpPermissionMode) => Promise<void>;
  setSessionAutoDeliverArtifacts: (sessionId: string, enabled: boolean) => Promise<void>;
  setSessionObserverPaused: (sessionId: string, paused: boolean) => Promise<void>;
  updateSessionConfig: (
    sessionId: string,
    patch: UpdateAcpSessionConfigPatch,
  ) => Promise<AcpSessionCardRecord | null>;
  resetSession: (sessionId: string) => Promise<void>;
  disconnectSession: (sessionId: string) => Promise<void>;
  pickDirectory: (defaultPath?: string) => Promise<string | null>;
  recordRecentCwd: (cwd: string) => void;
  removeRecentCwd: (cwd: string) => Promise<void>;
  runQueuedPrompt: (
    sessionId: string,
    index: number,
    options?: RunQueuedPromptOptions,
  ) => Promise<void>;
  removeQueuedPrompt: (sessionId: string, index: number) => void;
  archiveSessionCard: (
    sessionId: string,
    cascadeArtifacts?: CascadeArtifactsPolicy,
  ) => Promise<void>;
  restoreSessionCard: (
    sessionId: string,
    availableCanvasIds?: readonly string[],
  ) => Promise<AcpSessionCardRecord | null>;
  deleteArchivedSession: (
    sessionId: string,
    cascadeArtifacts?: CascadeArtifactsPolicy,
  ) => Promise<void>;
  removeSessionCard: (sessionId: string) => Promise<void>;
  updateSessionLayout: (layout: CanvasLayoutItem, persist?: boolean) => void;
  updateSessionLayoutsBatch: (items: readonly CanvasLayoutItem[], persist?: boolean) => void;
  applyHubAcpLayoutPatch: (items: readonly CanvasLayoutItem[], canvasId?: string) => boolean;
  removeSessionsForCanvas: (canvasId: string) => void;
}

export type AcpRecordPatch = Partial<
  Pick<
    AcpSessionCardRecord,
    | 'canvasId'
    | 'title'
    | 'engine'
    | 'cwd'
    | 'status'
    | 'lastError'
    | 'timeline'
    | 'model'
    | 'modelId'
    | 'availableModels'
    | 'modelSwitchSupported'
    | 'thoughtLevel'
    | 'availableThoughtLevels'
    | 'thoughtLevelSwitchSupported'
    | 'permissionMode'
    | 'autoDeliverArtifacts'
    | 'observerPaused'
    | 'promptCapabilities'
    | 'archived'
    | 'remoteSessionId'
    | 'systemPrompt'
  >
>;

export type AcpDispatchBackendPromptFn = (
  sessionId: string,
  wireText: string,
  displayText: string,
  pushEvent: (ev: AcpStreamEventPayload) => void,
  attachments?: AcpPromptAttachment[],
) => Promise<void>;
