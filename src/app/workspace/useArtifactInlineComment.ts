import { useCallback } from 'react';
import {
  agentHelpers,
  type useAcpFocusNavigation,
  type useAcpSessions,
  type useAgentSession,
} from '@features/agent';
import {
  artifactHelpers,
  type ArtifactInlineCommentRequest,
  type ArtifactInlineCommentSubmitMode,
  type ArtifactInlineCommentSubmitResult,
} from '@features/artifacts';
import type { CanvasZone, DesktopSettings, WidgetBundle } from '@contracts';
import type { WidgetRuntimeStore } from '@features/widgets';
import { defaultToAcpPermissionMode } from '@shared/config/desktopSettings';
import type { ShowToastFn } from '@shared/hooks/useToast';
import { getDictionary, type ResolvedLocale } from '@shared/i18n';

export interface UseArtifactInlineCommentParams {
  activeCanvasId: string;
  activeCanvasName: string;
  resolvedLocale: ResolvedLocale;
  bundlesRef: React.MutableRefObject<WidgetBundle[]>;
  zonesRef: React.MutableRefObject<CanvasZone[]>;
  configsRef: React.MutableRefObject<Record<string, Record<string, unknown>>>;
  widgetRuntimeStore: WidgetRuntimeStore;
  acpSessions: ReturnType<typeof useAcpSessions>;
  acpFocus: ReturnType<typeof useAcpFocusNavigation>;
  agent: ReturnType<typeof useAgentSession>;
  desktopSettingsRef: React.MutableRefObject<DesktopSettings>;
  closeArtifactFocus?: () => void;
  showToast: ShowToastFn;
}

export function useArtifactInlineComment({
  activeCanvasId,
  activeCanvasName,
  resolvedLocale,
  bundlesRef,
  zonesRef,
  configsRef,
  widgetRuntimeStore,
  acpSessions,
  acpFocus,
  agent,
  desktopSettingsRef,
  closeArtifactFocus,
  showToast,
}: UseArtifactInlineCommentParams) {
  const submitInlineComment = useCallback(
    async (
      request: ArtifactInlineCommentRequest,
      mode: ArtifactInlineCommentSubmitMode,
    ): Promise<ArtifactInlineCommentSubmitResult> => {
      const ic = getDictionary(resolvedLocale).artifactCard.inlineComment;

      // Live permission check against current bundle snapshot (defense in depth)
      const liveBundle = bundlesRef.current.find((b) => b.package.manifest.id === request.widgetId);
      const liveAllowAiRead = liveBundle
        ? (liveBundle.allowAiRead ?? liveBundle.package.manifest.allowAiRead ?? true)
        : request.allowAiRead;

      const validation = artifactHelpers.validateInlineCommentSubmission({
        allowAiRead: liveAllowAiRead,
        anchor: request.anchor,
        comment: request.comment,
      });
      if (!validation.ok) {
        if (validation.reason === 'ai_read_disabled') {
          showToast(ic.blockedTitle, 'info', { suggestion: ic.blockedHint });
        }
        return { ok: false, reason: validation.reason };
      }

      const safeRequest: ArtifactInlineCommentRequest = {
        ...request,
        allowAiRead: liveAllowAiRead,
        comment: validation.comment,
      };
      const chip = agentHelpers.buildInlineCommentContextChip(safeRequest);

      // Route to active source session if present; otherwise spawn a follow-up session in the same cwd
      const sourceSid = safeRequest.sourceSessionId?.trim() || '';
      const activeSource = sourceSid
        ? acpSessions.sessions.find((s) => s.sessionId === sourceSid && s.archivedAt == null)
        : undefined;
      const archivedSource =
        !activeSource && sourceSid
          ? acpSessions.sessions.find((s) => s.sessionId === sourceSid && s.archivedAt != null)
          : undefined;

      let targetSession = activeSource ?? null;
      let createdNewSession = false;

      if (!targetSession) {
        const activeSpec = agentHelpers.resolveActiveAgentSpec(agent.agents, agent.agentPref);
        const preferredEngine =
          archivedSource?.engine?.trim() || activeSpec?.id || agent.agentPref.selectedId || 'claude';
        const targetCwd = archivedSource?.cwd?.trim() || acpSessions.defaultCwd || '.';
        const created = await acpSessions.createSessionCard({
          engine: preferredEngine,
          cwd: targetCwd,
          canvasId: activeCanvasId,
          parentSessionId: archivedSource?.sessionId ?? null,
          permissionMode: defaultToAcpPermissionMode(
            desktopSettingsRef.current.defaultAcpPermissionMode,
          ),
          autoDeliverArtifacts: Boolean(desktopSettingsRef.current.autoDeliverCanvasArtifacts),
        });
        if (!created) {
          showToast(ic.sendFailedSummary, 'error', { suggestion: ic.sendFailedSuggestion });
          return { ok: false, reason: 'session_unavailable', message: ic.sendFailedSummary };
        }
        targetSession = created;
        createdNewSession = true;
      }

      const targetSessionId = targetSession.sessionId;
      const targetSessionTitle = targetSession.title || targetSessionId;

      if (mode === 'attach') {
        agentHelpers.acpContextChipsStore.addChips(
          targetSessionId,
          [chip],
          agentHelpers.MAX_CONTEXT_CHIPS_PER_SESSION,
        );
        closeArtifactFocus?.();
        await acpFocus.handleLocateAcpSession(targetSession, {
          openFocus: false,
          onlyPanIfOutsideViewport: true,
          focusComposer: true,
        });
        showToast(ic.attachedToast(targetSessionTitle), 'success');
        return { ok: true, mode, sessionId: targetSessionId, createdNewSession };
      }

      try {
        const packed = await agentHelpers.packCanvasContextForPrompt({
          chips: [chip],
          canvasId: activeCanvasId,
          canvasName: activeCanvasName,
          bundles: bundlesRef.current,
          zones: zonesRef.current,
          states: widgetRuntimeStore.getSnapshot(),
          configs: configsRef.current,
          locale: resolvedLocale,
        });

        if (packed.skippedBlocked.length > 0 || packed.cards.length === 0) {
          showToast(ic.blockedTitle, 'info', { suggestion: ic.blockedHint });
          return { ok: false, reason: 'ai_read_disabled' };
        }

        const displayText = artifactHelpers.formatInlineCommentDisplayText({
          title: safeRequest.artifactTitle,
          version: safeRequest.version,
          anchor: safeRequest.anchor,
          comment: safeRequest.comment,
        });
        const existingRuntime = acpSessions.getRuntimeSnapshot()[targetSessionId];
        const hasPriorUserTurn = Boolean(
          existingRuntime?.items?.some((item) => item.kind === 'user'),
        );
        const wireText = agentHelpers.buildCanvasContextWirePrompt({
          instruction: safeRequest.comment,
          contextBlock: packed.blockText,
          acpContext: {
            activeCanvasId,
            canvasId: targetSession.canvasId || activeCanvasId,
            activeCanvasName,
            sessionId: targetSessionId,
            systemPrompt: hasPriorUserTurn ? null : targetSession.systemPrompt,
            autoDeliverArtifacts: hasPriorUserTurn
              ? false
              : Boolean(targetSession.autoDeliverArtifacts),
            locale: resolvedLocale,
          },
          includeBaseHeader: true,
        });

        await acpSessions.sendPrompt(targetSessionId, displayText, { wireText });
        artifactHelpers.artifactVersionHistoryStore.markRevisionRequested(
          safeRequest.artifactId,
          safeRequest.version,
        );
        showToast(
          createdNewSession
            ? ic.sentNewSessionToast(targetSessionTitle)
            : ic.sentToast(targetSessionTitle),
          'success',
        );
        closeArtifactFocus?.();
        void acpFocus.handleLocateAcpSession(targetSession, {
          openFocus: false,
          onlyPanIfOutsideViewport: true,
          focusComposer: false,
        });
        return { ok: true, mode, sessionId: targetSessionId, createdNewSession };
      } catch (err) {
        showToast(ic.sendFailedSummary, 'error', {
          suggestion: ic.sendFailedSuggestion,
          details: err,
        });
        return { ok: false, reason: 'failed', message: ic.sendFailedSummary };
      }
    },
    [
      acpFocus,
      acpSessions,
      activeCanvasId,
      activeCanvasName,
      agent.agentPref,
      agent.agents,
      bundlesRef,
      closeArtifactFocus,
      configsRef,
      desktopSettingsRef,
      resolvedLocale,
      showToast,
      widgetRuntimeStore,
      zonesRef,
    ],
  );

  return { submitInlineComment };
}
