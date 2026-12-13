import { invoke } from '@tauri-apps/api/core';
import type { DesktopSettings, EdgeDirection } from '@contracts';
import { TAURI_COMMANDS } from './commands';
import type { DesktopStateDto, EdgeDrawerResizeDto, RuntimeInfoDto } from './types';

export function getRuntimeInfo(): Promise<RuntimeInfoDto> {
  return invoke<RuntimeInfoDto>(TAURI_COMMANDS.getRuntimeInfo);
}

export function getDesktopState(): Promise<DesktopStateDto> {
  return invoke<DesktopStateDto>(TAURI_COMMANDS.getDesktopState);
}

export function updateDesktopSettings(settings: DesktopSettings): Promise<DesktopSettings> {
  return invoke<DesktopSettings>(TAURI_COMMANDS.updateDesktopSettings, { settings });
}

export function setHotkeyRecordingMode(active: boolean): Promise<boolean> {
  return invoke<boolean>(TAURI_COMMANDS.setHotkeyRecordingMode, { active });
}

export function toggleWindowVisibility(): Promise<void> {
  return invoke<void>(TAURI_COMMANDS.toggleWindowVisibility);
}

export function summonEdge(edge?: EdgeDirection | null): Promise<void> {
  return invoke<void>(TAURI_COMMANDS.summonEdge, { edge: edge ?? null });
}

export function resizeEdgeDrawer(args: {
  edge: EdgeDirection;
  sizePx?: number | null;
  sizePercent?: number | null;
  persist?: boolean | null;
}): Promise<EdgeDrawerResizeDto> {
  return invoke<EdgeDrawerResizeDto>(TAURI_COMMANDS.resizeEdgeDrawer, args);
}

export function setWindowHidden(hidden: boolean): Promise<void> {
  return invoke<void>(TAURI_COMMANDS.setWindowHidden, { hidden });
}

export function openExternalUrlCommand(url: string): Promise<void> {
  return invoke<void>(TAURI_COMMANDS.openExternalUrl, { url });
}
