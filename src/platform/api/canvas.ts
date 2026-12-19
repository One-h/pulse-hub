import { invokeTransport } from '../runtime';
import type {
  AutoLayoutCanvasResult,
  CanvasInfo,
  CanvasLayoutItem,
  CanvasViewport,
  CanvasZone,
  DesktopSettings,
  GatherSessionArtifactsResult,
  PlaceCardArgs,
  PlaceCardResult,
} from '@contracts';
import { TAURI_COMMANDS } from './commands';

export function listCanvases(): Promise<CanvasInfo[]> {
  return invokeTransport(TAURI_COMMANDS.listCanvases);
}

export function createCanvas(args: { name: string; id?: string | null }): Promise<CanvasInfo> {
  return invokeTransport(TAURI_COMMANDS.createCanvas, args);
}

export function renameCanvas(args: { id: string; name: string }): Promise<boolean> {
  return invokeTransport(TAURI_COMMANDS.renameCanvas, args);
}

export function deleteCanvas(id: string): Promise<boolean> {
  return invokeTransport(TAURI_COMMANDS.deleteCanvas, { id });
}

export function switchCanvas(canvasId: string): Promise<DesktopSettings> {
  return invokeTransport(TAURI_COMMANDS.switchCanvas, { canvasId });
}

export function listCanvasViewports(): Promise<Record<string, CanvasViewport>> {
  return invokeTransport(TAURI_COMMANDS.listCanvasViewports);
}

export function saveCanvasViewport(args: {
  canvasId: string;
  viewport: CanvasViewport;
}): Promise<CanvasViewport> {
  return invokeTransport(TAURI_COMMANDS.saveCanvasViewport, args);
}

export function listCanvasZones(canvasId?: string | null): Promise<CanvasZone[]> {
  return invokeTransport(TAURI_COMMANDS.listCanvasZones, { canvasId: canvasId ?? null });
}

export function upsertCanvasZone(zone: CanvasZone): Promise<CanvasZone> {
  return invokeTransport(TAURI_COMMANDS.upsertCanvasZone, { zone });
}

export function deleteCanvasZone(id: string): Promise<boolean> {
  return invokeTransport(TAURI_COMMANDS.deleteCanvasZone, { id });
}

export function removeWidgetFromCanvas(args: {
  canvasId: string;
  widgetId: string;
}): Promise<boolean> {
  return invokeTransport(TAURI_COMMANDS.removeWidgetFromCanvas, args);
}

export function saveLayout(item: CanvasLayoutItem): Promise<void> {
  return invokeTransport(TAURI_COMMANDS.saveLayout, { item });
}

export function placeCard(args: PlaceCardArgs): Promise<PlaceCardResult> {
  return invokeTransport(TAURI_COMMANDS.placeCard, { args });
}

export function autoLayoutCanvas(args: {
  strategy: string;
  columns?: number | null;
  canvasId?: string | null;
  syncZones?: boolean | null;
}): Promise<AutoLayoutCanvasResult> {
  return invokeTransport(TAURI_COMMANDS.autoLayoutCanvas, args);
}

export function gatherSessionArtifacts(args: {
  sessionId: string;
  canvasId?: string | null;
}): Promise<GatherSessionArtifactsResult> {
  return invokeTransport(TAURI_COMMANDS.gatherSessionArtifacts, args);
}
