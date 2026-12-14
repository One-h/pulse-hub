import { invoke } from '@tauri-apps/api/core';
import type {
  DesktopSettings,
  DesktopStateDto,
  EdgeDirection,
  EdgeDrawerResizeDto,
  RuntimeInfo,
} from '@contracts';
import { TAURI_COMMANDS } from './commands';

export function getRuntimeInfo(): Promise<RuntimeInfo> {
  return invoke<RuntimeInfo>(TAURI_COMMANDS.getRuntimeInfo);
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
