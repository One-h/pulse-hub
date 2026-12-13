import { invoke } from '@tauri-apps/api/core';
import type { BusEvent, WidgetConfigRecord, WidgetPackage } from '@contracts';
import { TAURI_COMMANDS } from './commands';
import type {
  ActionExecutionResult,
  AdoptWidgetAiActionArgs,
  AiActionBackfillOutcome,
  ExportedMediaFileResult,
  StartWidgetAiActionArgs,
  StartWidgetAiActionResp,
  WidgetBundleDto,
} from './types';

export function listWidgetsWithState(canvasId?: string | null): Promise<WidgetBundleDto[]> {
  return invoke<WidgetBundleDto[]>(TAURI_COMMANDS.listWidgetsWithState, {
    canvasId: canvasId ?? null,
  });
}

export function saveWidgetState(args: { widgetId: string; state: unknown }): Promise<void> {
  return invoke<void>(TAURI_COMMANDS.saveWidgetState, args);
}

export function saveWidgetConfig(args: {
  widgetId: string;
  config: unknown;
}): Promise<WidgetConfigRecord> {
  return invoke<WidgetConfigRecord>(TAURI_COMMANDS.saveWidgetConfig, args);
}

export function setWidgetAiReadable(args: {
  widgetId: string;
  allowAiRead: boolean;
}): Promise<boolean> {
  return invoke<boolean>(TAURI_COMMANDS.setWidgetAiReadable, args);
}

export function executeWidgetAction(args: {
  widgetId: string;
  actionId: string;
  confirmed: boolean;
  payload?: unknown;
}): Promise<ActionExecutionResult> {
  return invoke<ActionExecutionResult>(TAURI_COMMANDS.executeWidgetAction, args);
}

export function installWidgetPackage(pkg: WidgetPackage): Promise<void> {
  return invoke<void>(TAURI_COMMANDS.installWidgetPackage, { package: pkg });
}

export function getRecentTopicEvents(topics: string[]): Promise<BusEvent[]> {
  return invoke<BusEvent[]>(TAURI_COMMANDS.getRecentTopicEvents, { topics });
}

export function exportWidgetPackage(widgetId: string): Promise<string> {
  return invoke<string>(TAURI_COMMANDS.exportWidgetPackage, { widgetId });
}

export function saveExportedMediaFile(args: {
  filename: string;
  base64Data: string;
}): Promise<ExportedMediaFileResult> {
  return invoke<ExportedMediaFileResult>(TAURI_COMMANDS.saveExportedMediaFile, args);
}

export function revealExportedMediaFile(path: string): Promise<void> {
  return invoke<void>(TAURI_COMMANDS.revealExportedMediaFile, { path });
}

export function setSecret(args: { key: string; value: string }): Promise<void> {
  return invoke<void>(TAURI_COMMANDS.setSecret, args);
}

export function deleteSecret(key: string): Promise<boolean> {
  return invoke<boolean>(TAURI_COMMANDS.deleteSecret, { key });
}

export function listSecretKeys(): Promise<string[]> {
  return invoke<string[]>(TAURI_COMMANDS.listSecretKeys);
}

export function previewWidgetZip(bytes: number[]): Promise<WidgetPackage> {
  return invoke<WidgetPackage>(TAURI_COMMANDS.previewWidgetZip, { bytes });
}

export function importWidgetZip(args: {
  bytes: number[];
  canvasId?: string | null;
}): Promise<WidgetPackage> {
  return invoke<WidgetPackage>(TAURI_COMMANDS.importWidgetZip, args);
}

export function deleteWidget(args: { widgetId: string; confirmed: boolean }): Promise<boolean> {
  return invoke<boolean>(TAURI_COMMANDS.deleteWidget, args);
}

export function startWidgetAiAction(
  args: StartWidgetAiActionArgs,
): Promise<StartWidgetAiActionResp> {
  return invoke<StartWidgetAiActionResp>(TAURI_COMMANDS.startWidgetAiAction, { args });
}

export function cancelWidgetAiAction(runId: string): Promise<boolean> {
  return invoke<boolean>(TAURI_COMMANDS.cancelWidgetAiAction, { runId });
}

export function adoptWidgetAiAction(
  args: AdoptWidgetAiActionArgs,
): Promise<AiActionBackfillOutcome> {
  return invoke<AiActionBackfillOutcome>(TAURI_COMMANDS.adoptWidgetAiAction, { args });
}
