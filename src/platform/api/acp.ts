import { invoke } from '@tauri-apps/api/core';
import type {
  AcpArchiveSessionArgs,
  AcpAutoResumeNotice,
  AcpConnectArgs,
  AcpCreateSessionArgs,
  AcpEngineCapabilitiesProbe,
  AcpEnsureDrawerArgs,
  AcpListTimelinePageArgs,
  AcpModelSetResult,
  AcpObserverSessionStatusSnapshot,
  AcpPickAttachmentsArgs,
  AcpPickDirectoryArgs,
  AcpPrepareAttachmentPathsArgs,
  AcpProbeEngineCapabilitiesArgs,
  AcpPromptAttachment,
  AcpRespondPermissionArgs,
  AcpRestoreSessionArgs,
  AcpSaveInlineAttachmentArgs,
  AcpSendOutcome,
  AcpSessionCardRecord,
  AcpSessionTimelineSnapshot,
  AcpSetPermissionModeArgs,
  AcpSetSessionModelArgs,
  AcpSetSessionThoughtLevelArgs,
  AcpStatusDto,
  AcpSyncSessionTimelineArgs,
  AcpThoughtLevelSetResult,
  AcpTimelineEntry,
  AcpTimelinePage,
  AcpUpdateSessionConfigArgs,
  AcpUpdateSessionLayoutArgs,
  CascadeArtifactsPolicy,
  DetectedAcpAgent,
} from '@contracts';
import { TAURI_COMMANDS } from './commands';

export function detectAcpAgents(): Promise<DetectedAcpAgent[]> {
  return invoke<DetectedAcpAgent[]>(TAURI_COMMANDS.acpDetectAgents);
}

export function getDefaultAcpCwd(): Promise<string> {
  return invoke<string>(TAURI_COMMANDS.acpDefaultCwd);
}

export function listAcpSessions(canvasId?: string | null): Promise<AcpSessionCardRecord[]> {
  return canvasId !== undefined
    ? invoke<AcpSessionCardRecord[]>(TAURI_COMMANDS.acpListSessions, { canvasId })
    : invoke<AcpSessionCardRecord[]>(TAURI_COMMANDS.acpListSessions);
}

export function getAcpDrawerSession(
  args?: AcpEnsureDrawerArgs | null,
): Promise<AcpSessionCardRecord | null> {
  return invoke<AcpSessionCardRecord | null>(TAURI_COMMANDS.acpGetDrawerSession, {
    args: args ?? null,
  });
}

export function createAcpSession(args: AcpCreateSessionArgs): Promise<AcpSessionCardRecord> {
  return invoke<AcpSessionCardRecord>(TAURI_COMMANDS.acpCreateSession, { args });
}

export function updateAcpSessionLayout(args: AcpUpdateSessionLayoutArgs): Promise<boolean> {
  return invoke<boolean>(TAURI_COMMANDS.acpUpdateSessionLayout, { args });
}

export function updateAcpSessionConfig(
  args: AcpUpdateSessionConfigArgs,
): Promise<AcpSessionCardRecord> {
  return invoke<AcpSessionCardRecord>(TAURI_COMMANDS.acpUpdateSessionConfig, { args });
}

export function promptAcpSession(args: {
  sessionId: string;
  text: string;
  displayText?: string | null;
  attachments?: AcpPromptAttachment[] | null;
}): Promise<unknown> {
  return invoke<unknown>(TAURI_COMMANDS.acpPromptSession, args);
}

export function sendAcpSessionPrompt(args: {
  sessionId: string;
  text: string;
  displayText?: string | null;
  attachments?: AcpPromptAttachment[];
}): Promise<AcpSendOutcome> {
  return invoke<AcpSendOutcome>(TAURI_COMMANDS.acpSendSessionPrompt, args);
}

export function removeQueuedAcpPrompt(args: {
  sessionId: string;
  index: number;
}): Promise<boolean> {
  return invoke<boolean>(TAURI_COMMANDS.acpRemoveQueuedPrompt, args);
}

export function runQueuedAcpPrompt(args: {
  sessionId: string;
  index: number;
  force?: boolean;
}): Promise<AcpSendOutcome | null> {
  return invoke<AcpSendOutcome | null>(TAURI_COMMANDS.acpRunQueuedPrompt, args);
}

export function getAcpSessionSnapshot(sessionId: string): Promise<AcpSessionTimelineSnapshot> {
  return invoke<AcpSessionTimelineSnapshot>(TAURI_COMMANDS.acpGetSessionSnapshot, { sessionId });
}

export function getAcpSessionTimeline(sessionId: string): Promise<AcpTimelineEntry[]> {
  return invoke<AcpTimelineEntry[]>(TAURI_COMMANDS.acpGetSessionTimeline, { sessionId });
}

export function getAcpSessionTimelinePage(
  args: AcpListTimelinePageArgs,
): Promise<AcpTimelinePage> {
  return invoke<AcpTimelinePage>(TAURI_COMMANDS.acpGetSessionTimelinePage, { args });
}

export function cancelAcpSession(sessionId: string): Promise<boolean> {
  return invoke<boolean>(TAURI_COMMANDS.acpCancelSession, { sessionId });
}

export function respondAcpPermission(args: AcpRespondPermissionArgs): Promise<void> {
  return invoke<void>(TAURI_COMMANDS.acpRespondPermission, { args });
}

export function disconnectAcpSession(sessionId: string): Promise<boolean> {
  return invoke<boolean>(TAURI_COMMANDS.acpDisconnectSession, { sessionId });
}

export function shutdownAllAcpHosts(): Promise<number> {
  return invoke<number>(TAURI_COMMANDS.acpShutdownAllHosts);
}

export function resetAcpSession(sessionId: string): Promise<boolean> {
  return invoke<boolean>(TAURI_COMMANDS.acpResetSession, { sessionId });
}

export function destroyAcpSession(args: {
  sessionId: string;
  cascadeArtifacts?: CascadeArtifactsPolicy | null;
}): Promise<boolean> {
  return invoke<boolean>(TAURI_COMMANDS.acpDestroySession, args);
}

export function setAcpSessionModel(args: AcpSetSessionModelArgs): Promise<AcpModelSetResult> {
  return invoke<AcpModelSetResult>(TAURI_COMMANDS.acpSetSessionModel, { args });
}

export function setAcpSessionThoughtLevel(
  args: AcpSetSessionThoughtLevelArgs,
): Promise<AcpThoughtLevelSetResult> {
  return invoke<AcpThoughtLevelSetResult>(TAURI_COMMANDS.acpSetSessionThoughtLevel, { args });
}

export function setAcpSessionPermissionMode(args: AcpSetPermissionModeArgs): Promise<boolean> {
  return invoke<boolean>(TAURI_COMMANDS.acpSetSessionPermissionMode, { args });
}

export function syncAcpSessionTimeline(args: AcpSyncSessionTimelineArgs): Promise<boolean> {
  return invoke<boolean>(TAURI_COMMANDS.acpSyncSessionTimeline, { args });
}

export function archiveAcpSession(
  args: AcpArchiveSessionArgs,
): Promise<AcpSessionCardRecord | null> {
  return invoke<AcpSessionCardRecord | null>(TAURI_COMMANDS.acpArchiveSession, { args });
}

export function restoreAcpSession(
  args: AcpRestoreSessionArgs,
): Promise<AcpSessionCardRecord | null> {
  return invoke<AcpSessionCardRecord | null>(TAURI_COMMANDS.acpRestoreSession, { args });
}

export function listRecentAcpCwds(): Promise<string[]> {
  return invoke<string[]>(TAURI_COMMANDS.acpListRecentCwds);
}

export function removeRecentAcpCwd(cwd: string): Promise<string[]> {
  return invoke<string[]>(TAURI_COMMANDS.acpRemoveRecentCwd, { args: { cwd } });
}

export function pickAcpDirectory(args?: AcpPickDirectoryArgs | null): Promise<string | null> {
  return invoke<string | null>(TAURI_COMMANDS.acpPickDirectory, { args: args ?? null });
}

export function pickAcpAttachments(
  args: AcpPickAttachmentsArgs,
): Promise<AcpPromptAttachment[]> {
  return invoke<AcpPromptAttachment[]>(TAURI_COMMANDS.acpPickAttachments, { args });
}

export function prepareAcpAttachmentPaths(
  args: AcpPrepareAttachmentPathsArgs,
): Promise<AcpPromptAttachment[]> {
  return invoke<AcpPromptAttachment[]>(TAURI_COMMANDS.acpPrepareAttachmentPaths, { args });
}

export function saveInlineAcpAttachment(
  args: AcpSaveInlineAttachmentArgs,
): Promise<AcpPromptAttachment> {
  return invoke<AcpPromptAttachment>(TAURI_COMMANDS.acpSaveInlineAttachment, { args });
}

export function readAcpAttachmentPreview(path: string): Promise<string> {
  return invoke<string>(TAURI_COMMANDS.acpReadAttachmentPreview, { args: { path } });
}

export function getAcpStatus(sessionId?: string | null): Promise<AcpStatusDto> {
  return invoke<AcpStatusDto>(TAURI_COMMANDS.acpStatus, { sessionId: sessionId ?? null });
}

export function connectAcp(args: AcpConnectArgs): Promise<AcpStatusDto> {
  return invoke<AcpStatusDto>(TAURI_COMMANDS.acpConnect, { args });
}

export function promptAcp(args: {
  text: string;
  sessionId?: string | null;
  displayText?: string | null;
}): Promise<unknown> {
  return invoke<unknown>(TAURI_COMMANDS.acpPrompt, args);
}

export function disconnectAcp(sessionId?: string | null): Promise<void> {
  return invoke<void>(TAURI_COMMANDS.acpDisconnect, { sessionId: sessionId ?? null });
}

export function takeAcpAutoResumeNotice(): Promise<AcpAutoResumeNotice | null> {
  return invoke<AcpAutoResumeNotice | null>(TAURI_COMMANDS.acpTakeAutoResumeNotice);
}

export function probeAcpEngineCapabilities(
  args: AcpProbeEngineCapabilitiesArgs,
): Promise<AcpEngineCapabilitiesProbe> {
  return invoke<AcpEngineCapabilitiesProbe>(TAURI_COMMANDS.acpProbeEngineCapabilities, { args });
}

export function getAcpObserverStatus(
  sessionId: string,
): Promise<AcpObserverSessionStatusSnapshot | null> {
  return invoke<AcpObserverSessionStatusSnapshot | null>(TAURI_COMMANDS.acpGetObserverStatus, {
    sessionId,
  });
}
