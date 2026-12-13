import { invoke } from '@tauri-apps/api/core';
import type {
  CanvasInfo,
  CanvasLayoutItem,
  CanvasViewport,
  CanvasZone,
  DesktopSettings,
} from '@contracts';
import { TAURI_COMMANDS } from './commands';
import type { AutoLayoutCanvasResult } from './types';

export function listCanvases(): Promise<CanvasInfo[]> {
  return invoke<CanvasInfo[]>(TAURI_COMMANDS.listCanvases);
}

export function createCanvas(args: { name: string; id?: string | null }): Promise<CanvasInfo> {
  return invoke<CanvasInfo>(TAURI_COMMANDS.createCanvas, args);
}

export function renameCanvas(args: { id: string; name: string }): Promise<boolean> {
  return invoke<boolean>(TAURI_COMMANDS.renameCanvas, args);
}

export function deleteCanvas(id: string): Promise<boolean> {
  return invoke<boolean>(TAURI_COMMANDS.deleteCanvas, { id });
}

export function switchCanvas(canvasId: string): Promise<DesktopSettings> {
  return invoke<DesktopSettings>(TAURI_COMMANDS.switchCanvas, { canvasId });
}

export function listCanvasViewports(): Promise<Record<string, CanvasViewport>> {
  return invoke<Record<string, CanvasViewport>>(TAURI_COMMANDS.listCanvasViewports);
}

export function saveCanvasViewport(args: {
  canvasId: string;
  viewport: CanvasViewport;
}): Promise<CanvasViewport> {
  return invoke<CanvasViewport>(TAURI_COMMANDS.saveCanvasViewport, args);
}

export function listCanvasZones(canvasId?: string | null): Promise<CanvasZone[]> {
  return invoke<CanvasZone[]>(TAURI_COMMANDS.listCanvasZones, { canvasId: canvasId ?? null });
}

export function upsertCanvasZone(zone: CanvasZone): Promise<CanvasZone> {
  return invoke<CanvasZone>(TAURI_COMMANDS.upsertCanvasZone, { zone });
}

export function deleteCanvasZone(id: string): Promise<boolean> {
  return invoke<boolean>(TAURI_COMMANDS.deleteCanvasZone, { id });
}

export function removeWidgetFromCanvas(args: {
  canvasId: string;
  widgetId: string;
}): Promise<boolean> {
  return invoke<boolean>(TAURI_COMMANDS.removeWidgetFromCanvas, args);
}

export function saveLayout(item: CanvasLayoutItem): Promise<void> {
  return invoke<void>(TAURI_COMMANDS.saveLayout, { item });
}

export function autoLayoutCanvas(args: {
  strategy: string;
  columns?: number | null;
  canvasId?: string | null;
}): Promise<AutoLayoutCanvasResult> {
  return invoke<AutoLayoutCanvasResult>(TAURI_COMMANDS.autoLayoutCanvas, args);
}
