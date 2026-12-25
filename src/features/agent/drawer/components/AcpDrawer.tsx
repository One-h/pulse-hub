import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ACP_DRAWER_SESSION_ID,
  DEFAULT_ACP_CARD_HEIGHT,
  DEFAULT_ACP_CARD_WIDTH,
  type AcpPermissionDecision,
  type AcpPermissionMode,
  type AcpPromptAttachment,
  type AcpSessionCardRecord,
  type DefaultAcpPermissionMode,
  type DetectedAcpAgent,
} from '@contracts';
import type { AgentRuntimeInfo } from '../../session/hooks/useAgentSession';
import {
  ACP_ENGINE_IDS,
  createInitialAcpRuntimeState,
  deriveDefaultAcpCardTitle,
  getAcpEngineMeta,
  getAcpStatusMeta,
  getPendingPermissions,
  normalizeAcpEngineId,
  type AcpSessionRuntimeState,
} from '../../timeline/model/acpSessionTimeline';
import type {
  RunQueuedPromptOptions,
  SendAcpPromptOptions,
  UpdateAcpSessionConfigPatch,
} from '../../session/model/acpTypes';
import { useI18n } from '@shared/i18n';
import { useAcpSessionRuntime } from '../../session/model/acpRuntimeStore';
import {
  buildTargetedAgentPrompt,
  resolveActiveAgentSpec,
  type TargetWidgetContext,
} from '../../model/agentConfig';
import { buildCanvasContextWirePrompt } from '../../composer/model/canvasContextPacker';
import {
  defaultAcpContextChipsStore,
  useCanvasContextFeed,
} from '../../composer/model/acpContextChipsStore';
import {
  defaultToAcpPermissionMode,
  type AgentPreference,
} from '@shared/config/desktopSettings';
import { useDeveloperMode } from '@shared/lib/developerMode';
import { AcpCwdBadge } from '../../session/components/AcpCwdBadge';
import { AcpSessionControls } from '../../session/components/AcpSessionControls';
import { AcpTimelineView } from '../../timeline/components/AcpTimelineView';
import type {
  ResolvedTimelineArtifact,
  ResolveTimelineArtifactFn,
} from '../../timeline/model/acpTimelineArtifactLink';
import { InfoTip } from '@shared/ui/InfoTip';
import '../../session/components/acp-session-card.css';
import '../../timeline/components/acp-drawer-timeline.css';
import './agent-drawer.css';

interface AcpDrawerProps {
  open: boolean;
  runtime: AgentRuntimeInfo | null;
  agents: DetectedAcpAgent[];
  agentPref: AgentPreference;
  defaultPermissionMode?: DefaultAcpPermissionMode;
  defaultAutoDeliverArtifacts?: boolean;
  drawerSession?: AcpSessionCardRecord | null;
  drawerRuntime?: AcpSessionRuntimeState | null;
  defaultCwd?: string;
  recentCwds?: readonly string[];
  targetWidget: TargetWidgetContext | null;
  activeCanvasId?: string;
  activeCanvasName?: string;
  acpSessions?: readonly AcpSessionCardRecord[];
  onClearTarget: () => void;
  onChangeAgentPref: (pref: AgentPreference) => void;
  onSendPrompt?: (
    sessionId: string,
    text: string,
    options?: string | SendAcpPromptOptions,
  ) => void | Promise<void>;
  onCancelTurn?: (sessionId: string) => void | Promise<void>;
  onRespondPermission?: (
    sessionId: string,
    requestId: string,
    decision: AcpPermissionDecision,
  ) => void | Promise<void>;
  onChangeModel?: (sessionId: string, modelId: string) => void | Promise<void>;
  onChangeThoughtLevel?: (sessionId: string, thoughtLevel: string) => void | Promise<void>;
  onChangePermissionMode?: (sessionId: string, mode: AcpPermissionMode) => void | Promise<void>;
  onToggleAutoDeliverArtifacts?: (sessionId: string, enabled: boolean) => void | Promise<void>;
  onUpdateConfig?: (
    sessionId: string,
    patch: UpdateAcpSessionConfigPatch,
  ) => Promise<AcpSessionCardRecord | null>;
  onPickDirectory?: (defaultPath?: string) => Promise<string | null>;
  onRemoveRecentCwd?: (cwd: string) => void | Promise<void>;
  onRunQueuedPrompt?: (
    sessionId: string,
    index: number,
    options?: RunQueuedPromptOptions,
  ) => void | Promise<void>;
  onRemoveQueuedPrompt?: (sessionId: string, index: number) => void;
  onLoadEarlierHistory?: (sessionId: string) => void | Promise<void>;
  resolveTimelineArtifact?: ResolveTimelineArtifactFn;
  onLocateTimelineArtifact?: (resolved: ResolvedTimelineArtifact) => void | Promise<void>;
  onResetSession?: (sessionId: string) => void | Promise<void>;
  onOpenSettings: () => void;
  onClose: () => void;
}

export const AcpDrawer: React.FC<AcpDrawerProps> = ({
  open,
  agents,
  agentPref,
  defaultPermissionMode = 'ask',
  defaultAutoDeliverArtifacts = false,
  drawerSession,
  drawerRuntime,
  defaultCwd = '',
  recentCwds = [],
  targetWidget,
  activeCanvasId = 'default',
  activeCanvasName,
  acpSessions = [],
  onClearTarget,
  onChangeAgentPref,
  onSendPrompt,
  onCancelTurn,
  onRespondPermission,
  onChangeModel,
  onChangeThoughtLevel,
  onChangePermissionMode,
  onToggleAutoDeliverArtifacts,
  onUpdateConfig,
  onPickDirectory,
  onRemoveRecentCwd,
  onRunQueuedPrompt,
  onRemoveQueuedPrompt,
  onLoadEarlierHistory,
  resolveTimelineArtifact,
  onLocateTimelineArtifact,
  onResetSession,
  onOpenSettings,
  onClose,
}) => {
  const { resolvedLocale, t } = useI18n();
  const acp = t.acpDrawer;
  const sessionLabels = t.acpSession;
  const isDevMode = useDeveloperMode();
  const contextFeed = useCanvasContextFeed();
  const globalDefaultPerm = defaultToAcpPermissionMode(defaultPermissionMode);

  const [fallbackPermMode, setFallbackPermMode] = useState<AcpPermissionMode>(() => globalDefaultPerm);
  const [fallbackPermOverridden, setFallbackPermOverridden] = useState(false);
  const [fallbackAutoDeliver, setFallbackAutoDeliver] = useState<boolean>(() =>
    Boolean(defaultAutoDeliverArtifacts),
  );
  const [fallbackAutoDeliverOverridden, setFallbackAutoDeliverOverridden] = useState(false);
  const [draft, setDraft] = useState('');
  const [focusInputNonce, setFocusInputNonce] = useState(0);
  const [editingCwd, setEditingCwd] = useState(false);
  const [cwdDraft, setCwdDraft] = useState('');
  const [showRecentCwds, setShowRecentCwds] = useState(false);
  const [resetting, setResetting] = useState(false);

  useEffect(() => {
    if (!drawerSession && !fallbackPermOverridden) {
      setFallbackPermMode(globalDefaultPerm);
    }
  }, [drawerSession, fallbackPermOverridden, globalDefaultPerm]);

  useEffect(() => {
    if (!drawerSession && !fallbackAutoDeliverOverridden) {
      setFallbackAutoDeliver(Boolean(defaultAutoDeliverArtifacts));
    }
  }, [defaultAutoDeliverArtifacts, drawerSession, fallbackAutoDeliverOverridden]);

  const effectiveCanvasId = activeCanvasId.trim() || 'default';
  const resolvedCanvasName = activeCanvasName?.trim() || effectiveCanvasId;
  const activeSpec = resolveActiveAgentSpec(agents, agentPref);
  const installedAgents = agents.filter((a) => a.installed);

  const effectiveSession: AcpSessionCardRecord = useMemo(() => {
    if (drawerSession) return drawerSession;
    const engine = activeSpec?.id || agentPref.selectedId || 'claude';
    const cwd = defaultCwd || '~/workspace/pulse-hub';
    return {
      sessionId: ACP_DRAWER_SESSION_ID,
      canvasId: effectiveCanvasId,
      title: deriveDefaultAcpCardTitle(engine, cwd),
      engine,
      command: null,
      args: [],
      cwd,
      remoteSessionId: null,
      model: null,
      systemPrompt: null,
      parentSessionId: null,
      archived: false,
      x: 0,
      y: 0,
      w: DEFAULT_ACP_CARD_WIDTH,
      h: DEFAULT_ACP_CARD_HEIGHT,
      visible: false,
      zIndex: 0,
      pinned: false,
      status: 'idle',
      lastError: null,
      modelId: null,
      availableModels: [],
      modelSwitchSupported: true,
      thoughtLevel: null,
      availableThoughtLevels: [],
      thoughtLevelSwitchSupported: false,
      permissionMode: fallbackPermMode,
      autoDeliverArtifacts: fallbackAutoDeliver,
      timeline: [],
      archivedAt: null,
      createdAt: 0,
      updatedAt: 0,
    };
  }, [
    activeSpec?.id,
    agentPref.selectedId,
    defaultCwd,
    drawerSession,
    effectiveCanvasId,
    fallbackAutoDeliver,
    fallbackPermMode,
  ]);

  const subscribedDrawerRuntime = useAcpSessionRuntime(
    drawerRuntime === undefined && open ? ACP_DRAWER_SESSION_ID : null,
  );
  const resolvedDrawerRuntime = drawerRuntime ?? subscribedDrawerRuntime;

  const effectiveRuntime: AcpSessionRuntimeState = useMemo(
    () => resolvedDrawerRuntime ?? createInitialAcpRuntimeState('idle'),
    [resolvedDrawerRuntime],
  );

  const engineOptions = useMemo(() => {
    if (installedAgents.length > 0) {
      return installedAgents.map((a) => ({ id: a.id, label: a.label }));
    }
    if (agents.length === 0) {
      return ACP_ENGINE_IDS.map((id) => ({
        id,
        label: getAcpEngineMeta(id, resolvedLocale).label,
      }));
    }
    return [];
  }, [agents.length, installedAgents, resolvedLocale]);

  const selectedEngineId = useMemo(() => {
    const normalized = normalizeAcpEngineId(effectiveSession.engine);
    if (engineOptions.some((opt) => normalizeAcpEngineId(opt.id) === normalized)) {
      return engineOptions.find((opt) => normalizeAcpEngineId(opt.id) === normalized)!.id;
    }
    return activeSpec?.id ?? engineOptions[0]?.id ?? effectiveSession.engine;
  }, [activeSpec?.id, effectiveSession.engine, engineOptions]);

  const isRunning = effectiveRuntime.status === 'running';
  const hasPendingPermission = getPendingPermissions(effectiveRuntime).length > 0;
  const statusMeta = getAcpStatusMeta(
    effectiveRuntime.status,
    hasPendingPermission,
    resolvedLocale,
  );
  const statusDotClass =
    effectiveRuntime.status === 'running'
      ? 'connecting'
      : effectiveRuntime.status === 'error'
        ? 'offline'
        : 'online';

  const handleEngineChange = useCallback(
    (nextEngineId: string) => {
      onChangeAgentPref({ ...agentPref, selectedId: nextEngineId });
      setEditingCwd(false);
    },
    [agentPref, onChangeAgentPref],
  );

  const handleChangeModel = useCallback(
    (sessionId: string, modelId: string) => {
      if (onChangeModel) {
        void onChangeModel(sessionId, modelId);
      }
    },
    [onChangeModel],
  );

  const handleChangeThoughtLevel = useCallback(
    (sessionId: string, thoughtLevel: string) => {
      if (onChangeThoughtLevel) {
        void onChangeThoughtLevel(sessionId, thoughtLevel);
      }
    },
    [onChangeThoughtLevel],
  );

  const handleChangePermissionMode = useCallback(
    (sessionId: string, mode: AcpPermissionMode) => {
      setFallbackPermMode(mode);
      setFallbackPermOverridden(true);
      if (onChangePermissionMode) {
        void onChangePermissionMode(sessionId, mode);
      }
    },
    [onChangePermissionMode],
  );

  const handleToggleAutoDeliverArtifacts = useCallback(
    (sessionId: string, enabled: boolean) => {
      setFallbackAutoDeliver(enabled);
      setFallbackAutoDeliverOverridden(true);
      if (onToggleAutoDeliverArtifacts) {
        void onToggleAutoDeliverArtifacts(sessionId, enabled);
      }
    },
    [onToggleAutoDeliverArtifacts],
  );

  const handleOpenCwdEditor = useCallback(() => {
    setCwdDraft(effectiveSession.cwd);
    setShowRecentCwds(false);
    setEditingCwd((prev) => !prev);
  }, [effectiveSession.cwd]);

  const handleApplyCwd = useCallback(
    async (e?: React.FormEvent) => {
      e?.preventDefault();
      const next = cwdDraft.trim();
      if (!next) return;
      if (onUpdateConfig) {
        const res = await onUpdateConfig(ACP_DRAWER_SESSION_ID, { cwd: next });
        if (res) {
          setEditingCwd(false);
          setShowRecentCwds(false);
        }
      } else {
        setEditingCwd(false);
      }
    },
    [cwdDraft, onUpdateConfig],
  );

  const handleBrowseCwd = useCallback(async () => {
    if (!onPickDirectory) return;
    const picked = await onPickDirectory(cwdDraft.trim() || effectiveSession.cwd);
    if (!picked) return;
    setCwdDraft(picked);
    setShowRecentCwds(false);
    if (onUpdateConfig) {
      const res = await onUpdateConfig(ACP_DRAWER_SESSION_ID, { cwd: picked });
      if (res) {
        setEditingCwd(false);
      }
    }
  }, [cwdDraft, effectiveSession.cwd, onPickDirectory, onUpdateConfig]);

  const handleReset = useCallback(async () => {
    if (!onResetSession || resetting) return;
    setResetting(true);
    try {
      await onResetSession(ACP_DRAWER_SESSION_ID);
      (contextFeed?.chipsStore ?? defaultAcpContextChipsStore).clearChips(ACP_DRAWER_SESSION_ID);
      setDraft('');
      setFocusInputNonce((n) => n + 1);
    } finally {
      setResetting(false);
    }
  }, [contextFeed, onResetSession, resetting]);

  const handleSendPrompt = useCallback(
    async (
      sessionId: string,
      text: string,
      attachments?: AcpPromptAttachment[],
      contextBlock?: string,
    ) => {
      const clean = text.trim();
      const validAttachments = attachments && attachments.length > 0 ? attachments : undefined;
      if ((!clean && !validAttachments) || !onSendPrompt) return;
      setDraft('');
      const displayText =
        targetWidget && clean ? `[@${targetWidget.name}] ${clean}` : clean;
      const acpCtx = {
        activeCanvasId: effectiveCanvasId,
        canvasId: effectiveCanvasId,
        activeCanvasName: resolvedCanvasName,
        sessionId: ACP_DRAWER_SESSION_ID,
        autoDeliverArtifacts: Boolean(effectiveSession.autoDeliverArtifacts),
        locale: resolvedLocale,
      };
      let wireText: string | undefined;
      if (targetWidget && clean) {
        const baseTargeted = buildTargetedAgentPrompt(clean, targetWidget, acpCtx);
        wireText = contextBlock?.trim()
          ? baseTargeted.replace(
              '\n\nUser request:',
              `\n\n${contextBlock.trim()}\n\nUser request:`,
            )
          : baseTargeted;
      } else if (contextBlock?.trim() && clean) {
        wireText = buildCanvasContextWirePrompt({
          instruction: clean,
          contextBlock,
          acpContext: acpCtx,
          includeBaseHeader: true,
        });
      }
      await onSendPrompt(
        sessionId,
        displayText,
        wireText || validAttachments
          ? { ...(wireText ? { wireText } : {}), ...(validAttachments ? { attachments: validAttachments } : {}) }
          : undefined,
      );
    },
    [
      effectiveCanvasId,
      effectiveSession.autoDeliverArtifacts,
      onSendPrompt,
      resolvedCanvasName,
      resolvedLocale,
      targetWidget,
    ],
  );

  const handleCancelTurn = useCallback(
    async (sessionId: string) => {
      if (onCancelTurn) {
        await onCancelTurn(sessionId);
      }
    },
    [onCancelTurn],
  );

  const handleRespondPermission = useCallback(
    async (sessionId: string, requestId: string, decision: AcpPermissionDecision) => {
      if (onRespondPermission) {
        await onRespondPermission(sessionId, requestId, decision);
      }
    },
    [onRespondPermission],
  );

  const handleRemoveQueued = useCallback(
    (sessionId: string, index: number) => {
      onRemoveQueuedPrompt?.(sessionId, index);
    },
    [onRemoveQueuedPrompt],
  );

  if (!open) return null;

  const activeCardSessionsCount = acpSessions.filter((s) => !s.archived).length;
  const suggestions = targetWidget
    ? targetWidget.renderer === 'canvas-worker'
      ? acp.targetedSuggestions.canvas
      : targetWidget.renderer === 'svg'
        ? acp.targetedSuggestions.svg
        : targetWidget.renderer === 'html-sandbox'
          ? acp.targetedSuggestions.html
          : acp.targetedSuggestions.schema
    : [...acp.generalSuggestions, acp.crossSessionSuggestion];

  const drawerPlaceholder =
    effectiveRuntime.status === 'idle' ||
    effectiveRuntime.status === 'done' ||
    effectiveRuntime.status === 'error'
      ? targetWidget
        ? acp.targetPlaceholder(targetWidget.name)
        : acp.defaultPlaceholder
      : undefined;

  const emptyStateContent = (
    <div className="acp-empty-state">
      <div className="acp-empty-title">
        {targetWidget ? acp.editingTargetHeading(targetWidget.name) : acp.defaultHeading}
      </div>
      <div className="acp-empty-hint">
        {targetWidget ? acp.editingTargetSubheading : acp.defaultSubheading}
      </div>
      <div className="acp-suggestions">
        {suggestions.map((suggestion) => (
          <button
            key={suggestion}
            type="button"
            className="chip-btn"
            onClick={() => {
              setDraft(suggestion);
              setFocusInputNonce((n) => n + 1);
            }}
          >
            {suggestion}
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <aside
      className="acp-drawer"
      data-active-canvas-id={effectiveCanvasId}
      data-session-id={ACP_DRAWER_SESSION_ID}
      data-permission-mode={effectiveSession.permissionMode}
    >
      <div className="drawer-header">
        <div className="acp-header-left">
          <span className={`status-dot ${statusDotClass}`} />
          {engineOptions.length > 0 ? (
            <select
              className="agent-select"
              aria-label={acp.engineSelectAria}
              value={selectedEngineId}
              onChange={(e) => handleEngineChange(e.target.value)}
              disabled={isRunning || resetting}
            >
              {engineOptions.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </select>
          ) : (
            <strong>Agent</strong>
          )}
          <span
            className={`acp-status-badge status-${statusMeta.status}${statusMeta.isAttention ? ' is-attention' : ''}`}
            data-testid="acp-drawer-status-badge"
          >
            {resetting ? acp.resettingTag : statusMeta.label}
          </span>
        </div>
        <div className="acp-header-right">
          {onResetSession && (
            <button
              type="button"
              className="acp-drawer-new-chat-btn"
              data-testid="acp-drawer-new-chat-btn"
              title={acp.newChatTitle}
              aria-label={acp.newChatAria}
              disabled={resetting}
              onClick={() => void handleReset()}
            >
              {acp.newChatBtn}
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            title={acp.agentSettingsTitle}
            onClick={onOpenSettings}
          >
            ⚙
          </button>
          <button type="button" className="icon-btn" onClick={onClose}>
            ✕
          </button>
        </div>
      </div>

      <div className="acp-drawer-cwd-row" data-testid="acp-drawer-cwd-row">
        <AcpCwdBadge cwd={effectiveSession.cwd} variant="drawer" />
        {onUpdateConfig && (
          <button
            type="button"
            className={`acp-drawer-cwd-toggle ${editingCwd ? 'is-active' : ''}`}
            data-testid="acp-drawer-cwd-edit-btn"
            title={acp.cwdChangeTitle}
            disabled={isRunning}
            onClick={handleOpenCwdEditor}
          >
            {editingCwd ? acp.cwdCancelBtn : acp.cwdChangeBtn}
          </button>
        )}
      </div>

      {editingCwd && onUpdateConfig && (
        <form
          className="acp-drawer-cwd-editor"
          data-testid="acp-drawer-cwd-editor"
          onSubmit={(e) => void handleApplyCwd(e)}
        >
          <div className="acp-drawer-cwd-editor-row">
            <input
              className="acp-drawer-cwd-input"
              data-testid="acp-drawer-cwd-input"
              aria-label={sessionLabels.cwdAria}
              placeholder={sessionLabels.cwdPlaceholder}
              value={cwdDraft}
              onChange={(e) => setCwdDraft(e.target.value)}
            />
            {onPickDirectory && (
              <button
                type="button"
                className="acp-drawer-cwd-tool-btn"
                data-testid="acp-drawer-cwd-browse-btn"
                title={sessionLabels.browseCwdTitle}
                onClick={() => void handleBrowseCwd()}
              >
                {sessionLabels.browseCwdBtn}
              </button>
            )}
            {recentCwds.length > 0 && (
              <button
                type="button"
                className={`acp-drawer-cwd-tool-btn ${showRecentCwds ? 'is-active' : ''}`}
                aria-label={sessionLabels.recentCwdsToggleAria}
                aria-expanded={showRecentCwds}
                onClick={() => setShowRecentCwds((prev) => !prev)}
              >
                {sessionLabels.recentCwdsToggleBtn}
              </button>
            )}
            <button
              type="submit"
              className="acp-drawer-cwd-apply-btn"
              data-testid="acp-drawer-cwd-apply-btn"
              disabled={!cwdDraft.trim()}
            >
              {acp.cwdApplyBtn}
            </button>
          </div>
          {showRecentCwds && recentCwds.length > 0 && (
            <div className="acp-recent-cwd-list">
              {recentCwds.map((dir) => (
                <div key={dir} className="acp-recent-cwd-item">
                  <button
                    type="button"
                    className="acp-recent-cwd-pick"
                    title={dir}
                    onClick={() => {
                      setCwdDraft(dir);
                      setShowRecentCwds(false);
                    }}
                  >
                    {dir}
                  </button>
                  {onRemoveRecentCwd && (
                    <button
                      type="button"
                      className="acp-recent-cwd-remove"
                      aria-label={sessionLabels.recentCwdRemoveAria(dir)}
                      title={sessionLabels.recentCwdRemoveTitle}
                      onClick={() => void onRemoveRecentCwd(dir)}
                    >
                      ×
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </form>
      )}

      <AcpSessionControls
        session={effectiveSession}
        variant="drawer"
        permissionGroupTestId="drawer-acp-perm-segmented"
        permissionTestIdPrefix="drawer-acp-perm-mode"
        autoDeliverTestId="drawer-acp-auto-deliver-toggle"
        onChangeModel={handleChangeModel}
        onChangeThoughtLevel={handleChangeThoughtLevel}
        onChangePermissionMode={handleChangePermissionMode}
        onToggleAutoDeliverArtifacts={handleToggleAutoDeliverArtifacts}
      />

      <div className="acp-context-strip" data-testid="acp-drawer-context-strip">
        <div className="acp-context-primary">
          <span className="acp-context-pill">
            {acp.contextCanvasLabel}: <strong>{resolvedCanvasName}</strong>
          </span>
          <span className="acp-context-count">
            {acp.contextSessionsCount(activeCardSessionsCount)}
          </span>
          <InfoTip
            text={isDevMode ? acp.contextDevTip : acp.contextSimpleTip}
            label={acp.contextCanvasLabel}
            align="right"
          />
        </div>
        {isDevMode && (
          <div className="acp-context-dev" data-testid="acp-drawer-dev-coords">
            <code>activeCanvasId: {effectiveCanvasId}</code>
            <span>·</span>
            <code>sessionId: {ACP_DRAWER_SESSION_ID}</code>
            <span>·</span>
            <code>acp_list / acp_read</code>
          </div>
        )}
      </div>

      {targetWidget && (
        <div className="acp-target-banner" data-testid="acp-target-banner">
          <div className="acp-target-meta">
            <span className="acp-target-badge">{acp.targetedBadge}</span>
            <strong className="acp-target-name">{targetWidget.name}</strong>
            {isDevMode && <span className="widget-kind-tag">{targetWidget.renderer}</span>}
          </div>
          <div className="acp-target-row">
            {isDevMode && <code className="acp-target-id">{targetWidget.widgetId}</code>}
            <button
              type="button"
              className="icon-btn"
              title={acp.clearTargetTitle}
              aria-label={acp.clearTargetAria}
              onClick={onClearTarget}
            >
              ×
            </button>
          </div>
        </div>
      )}

      <AcpTimelineView
        sessionId={ACP_DRAWER_SESSION_ID}
        canvasId={effectiveSession.canvasId}
        activeCanvasId={effectiveCanvasId}
        activeCanvasName={resolvedCanvasName}
        engine={effectiveSession.engine}
        cwd={effectiveSession.cwd}
        promptCapabilities={effectiveSession.promptCapabilities}
        parentSessionId={effectiveSession.parentSessionId}
        autoDeliverArtifacts={Boolean(effectiveSession.autoDeliverArtifacts)}
        runtime={effectiveRuntime}
        mode="drawer"
        autoFocusInput={open}
        scrollTestId="acp-drawer-messages"
        scrollClassName="acp-messages"
        inputPlaceholderOverride={drawerPlaceholder}
        sendBtnLabelOverride={acp.sendBtn}
        emptyStateContent={emptyStateContent}
        draftValue={draft}
        onDraftChange={setDraft}
        focusInputNonce={focusInputNonce}
        onSendPrompt={handleSendPrompt}
        onCancelTurn={handleCancelTurn}
        onRespondPermission={handleRespondPermission}
        onRunQueuedPrompt={onRunQueuedPrompt}
        onRemoveQueuedPrompt={handleRemoveQueued}
        onLoadEarlierHistory={onLoadEarlierHistory}
        resolveTimelineArtifact={resolveTimelineArtifact}
        onLocateTimelineArtifact={onLocateTimelineArtifact}
      />
    </aside>
  );
};
