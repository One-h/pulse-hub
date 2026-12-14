import { invokeTransport } from '../runtime';
import type {
  ActionExecutionResult,
  AdoptWidgetAiActionArgs,
  AiActionBackfillOutcome,
  BusEvent,
  ExportedMediaFileResult,
  StartWidgetAiActionArgs,
  StartWidgetAiActionOutcome,
  WidgetBundle,
  WidgetConfigRecord,
  WidgetPackage,
} from '@contracts';
import { TAURI_COMMANDS } from './commands';

export function listWidgetsWithState(canvasId?: string | null): Promise<WidgetBundle[]> {
  return invokeTransport(TAURI_COMMANDS.listWidgetsWithState, {
    canvasId: canvasId ?? null,
  });
}

export function saveWidgetState(args: { widgetId: string; state: unknown }): Promise<void> {
  return invokeTransport(TAURI_COMMANDS.saveWidgetState, args);
}

export function saveWidgetConfig(args: {
  widgetId: string;
  config: unknown;
}): Promise<WidgetConfigRecord> {
  return invokeTransport(TAURI_COMMANDS.saveWidgetConfig, args);
}

export function setWidgetAiReadable(args: {
  widgetId: string;
  allowAiRead: boolean;
}): Promise<boolean> {
  return invokeTransport(TAURI_COMMANDS.setWidgetAiReadable, args);
}

export function executeWidgetAction(args: {
  widgetId: string;
  actionId: string;
  confirmed: boolean;
  payload?: unknown;
}): Promise<ActionExecutionResult> {
  return invokeTransport(TAURI_COMMANDS.executeWidgetAction, args);
}

export function installWidgetPackage(pkg: WidgetPackage): Promise<void> {
  return invokeTransport(TAURI_COMMANDS.installWidgetPackage, { package: pkg });
}

export function getRecentTopicEvents(topics: string[]): Promise<BusEvent[]> {
  return invokeTransport(TAURI_COMMANDS.getRecentTopicEvents, { topics });
}

export function exportWidgetPackage(widgetId: string): Promise<string> {
  return invokeTransport(TAURI_COMMANDS.exportWidgetPackage, { widgetId });
}

export function saveExportedMediaFile(args: {
  filename: string;
  base64Data: string;
}): Promise<ExportedMediaFileResult> {
  return invokeTransport(TAURI_COMMANDS.saveExportedMediaFile, args);
}

export function revealExportedMediaFile(path: string): Promise<void> {
  return invokeTransport(TAURI_COMMANDS.revealExportedMediaFile, { path });
}

export function setSecret(args: { key: string; value: string }): Promise<void> {
  return invokeTransport(TAURI_COMMANDS.setSecret, args);
}

export function deleteSecret(key: string): Promise<boolean> {
  return invokeTransport(TAURI_COMMANDS.deleteSecret, { key });
}

export function listSecretKeys(): Promise<string[]> {
  return invokeTransport(TAURI_COMMANDS.listSecretKeys);
}

export function previewWidgetZip(bytes: number[]): Promise<WidgetPackage> {
  return invokeTransport(TAURI_COMMANDS.previewWidgetZip, { bytes });
}

export function importWidgetZip(args: {
  bytes: number[];
  canvasId?: string | null;
}): Promise<WidgetPackage> {
  return invokeTransport(TAURI_COMMANDS.importWidgetZip, args);
}

export function deleteWidget(args: { widgetId: string; confirmed: boolean }): Promise<boolean> {
  return invokeTransport(TAURI_COMMANDS.deleteWidget, args);
}

export function startWidgetAiAction(
  args: StartWidgetAiActionArgs,
): Promise<StartWidgetAiActionOutcome> {
  return invokeTransport(TAURI_COMMANDS.startWidgetAiAction, { args });
}

export function cancelWidgetAiAction(runId: string): Promise<boolean> {
  return invokeTransport(TAURI_COMMANDS.cancelWidgetAiAction, { runId });
}

export function adoptWidgetAiAction(
  args: AdoptWidgetAiActionArgs,
): Promise<AiActionBackfillOutcome> {
  return invokeTransport(TAURI_COMMANDS.adoptWidgetAiAction, { args });
}
