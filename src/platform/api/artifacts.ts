import { invoke } from '@tauri-apps/api/core';
import type {
  AffectedArtifactsSummary,
  ArtifactFileExportResult,
  ArtifactSourceReloadResult,
  NotificationRule,
  WidgetPackage,
} from '@contracts';
import { TAURI_COMMANDS } from './commands';
import type { WidgetBundleDto } from './types';

export function activateArtifactLive(args: {
  widgetId: string;
  enableFeedback?: boolean | null;
}): Promise<WidgetPackage> {
  return invoke<WidgetPackage>(TAURI_COMMANDS.widgetActivateArtifactLive, args);
}

export function setArtifactFeedbackEnabled(args: {
  widgetId: string;
  enabled: boolean;
}): Promise<NotificationRule[]> {
  return invoke<NotificationRule[]>(TAURI_COMMANDS.widgetSetArtifactFeedbackEnabled, args);
}

export function pauseArtifactLive(widgetId: string): Promise<WidgetPackage> {
  return invoke<WidgetPackage>(TAURI_COMMANDS.widgetPauseArtifactLive, { widgetId });
}

export function refreshArtifactLive(widgetId: string): Promise<boolean> {
  return invoke<boolean>(TAURI_COMMANDS.widgetRefreshArtifactLive, { widgetId });
}

export function promoteArtifact(widgetId: string): Promise<WidgetPackage> {
  return invoke<WidgetPackage>(TAURI_COMMANDS.widgetPromoteArtifact, { widgetId });
}

export function archiveArtifact(widgetId: string): Promise<WidgetPackage> {
  return invoke<WidgetPackage>(TAURI_COMMANDS.widgetArchiveArtifact, { widgetId });
}

export function restoreArtifact(args: {
  widgetId: string;
  fallbackCanvasId?: string | null;
}): Promise<WidgetBundleDto> {
  return invoke<WidgetBundleDto>(TAURI_COMMANDS.widgetRestoreArtifact, args);
}

export function listArchivedArtifacts(): Promise<WidgetBundleDto[]> {
  return invoke<WidgetBundleDto[]>(TAURI_COMMANDS.widgetListArchivedArtifacts);
}

export function clearArchivedArtifacts(
  confirmed: boolean,
): Promise<AffectedArtifactsSummary | string[]> {
  return invoke<AffectedArtifactsSummary | string[]>(
    TAURI_COMMANDS.widgetClearArchivedArtifacts,
    { confirmed },
  );
}

export function reloadArtifactFromSource(widgetId: string): Promise<ArtifactSourceReloadResult> {
  return invoke<ArtifactSourceReloadResult>(TAURI_COMMANDS.reloadArtifactFromSource, {
    widgetId,
  });
}

export function syncArtifactSources(widgetIds: string[]): Promise<ArtifactSourceReloadResult[]> {
  return invoke<ArtifactSourceReloadResult[]>(TAURI_COMMANDS.syncArtifactSources, { widgetIds });
}

export function revealArtifactSourceFile(widgetId: string): Promise<void> {
  return invoke<void>(TAURI_COMMANDS.revealArtifactSourceFile, { widgetId });
}

export function exportArtifactFile(args: {
  widgetId: string;
  targetPath?: string | null;
}): Promise<ArtifactFileExportResult> {
  return invoke<ArtifactFileExportResult>(TAURI_COMMANDS.exportArtifactFile, args);
}
