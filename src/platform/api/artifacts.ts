import { invokeTransport } from '../runtime';
import type {
  AffectedArtifactsSummary,
  ArtifactFileExportResult,
  ArtifactSourceReloadResult,
  NotificationRule,
  WidgetBundle,
  WidgetPackage,
} from '@contracts';
import { TAURI_COMMANDS } from './commands';

export function activateArtifactLive(args: {
  widgetId: string;
  enableFeedback?: boolean | null;
}): Promise<WidgetPackage> {
  return invokeTransport(TAURI_COMMANDS.widgetActivateArtifactLive, args);
}

export function setArtifactFeedbackEnabled(args: {
  widgetId: string;
  enabled: boolean;
}): Promise<NotificationRule[]> {
  return invokeTransport(TAURI_COMMANDS.widgetSetArtifactFeedbackEnabled, args);
}

export function pauseArtifactLive(widgetId: string): Promise<WidgetPackage> {
  return invokeTransport(TAURI_COMMANDS.widgetPauseArtifactLive, { widgetId });
}

export function refreshArtifactLive(widgetId: string): Promise<boolean> {
  return invokeTransport(TAURI_COMMANDS.widgetRefreshArtifactLive, { widgetId });
}

export function promoteArtifact(widgetId: string): Promise<WidgetPackage> {
  return invokeTransport(TAURI_COMMANDS.widgetPromoteArtifact, { widgetId });
}

export function archiveArtifact(widgetId: string): Promise<WidgetPackage> {
  return invokeTransport(TAURI_COMMANDS.widgetArchiveArtifact, { widgetId });
}

export function restoreArtifact(args: {
  widgetId: string;
  fallbackCanvasId?: string | null;
}): Promise<WidgetBundle> {
  return invokeTransport(TAURI_COMMANDS.widgetRestoreArtifact, args);
}

export function listArchivedArtifacts(): Promise<WidgetBundle[]> {
  return invokeTransport(TAURI_COMMANDS.widgetListArchivedArtifacts);
}

export function clearArchivedArtifacts(
  confirmed: boolean,
): Promise<AffectedArtifactsSummary | string[]> {
  return invokeTransport(
    TAURI_COMMANDS.widgetClearArchivedArtifacts,
    { confirmed },
  );
}

export function reloadArtifactFromSource(widgetId: string): Promise<ArtifactSourceReloadResult> {
  return invokeTransport(TAURI_COMMANDS.reloadArtifactFromSource, {
    widgetId,
  });
}

export function syncArtifactSources(widgetIds: string[]): Promise<ArtifactSourceReloadResult[]> {
  return invokeTransport(TAURI_COMMANDS.syncArtifactSources, { widgetIds });
}

export function revealArtifactSourceFile(widgetId: string): Promise<void> {
  return invokeTransport(TAURI_COMMANDS.revealArtifactSourceFile, { widgetId });
}

export function exportArtifactFile(args: {
  widgetId: string;
  targetPath?: string | null;
}): Promise<ArtifactFileExportResult> {
  return invokeTransport(TAURI_COMMANDS.exportArtifactFile, args);
}
