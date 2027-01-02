import { invokeTransport } from '../runtime';
import type {
  DesktopSettings,
  DesktopStateDto,
  EdgeDirection,
  EdgeDrawerResizeDto,
  RuntimeInfo,
  StorageCompactOptionsDto,
  StorageCompactResultDto,
  StorageStatsDto,
} from '@contracts';
import { TAURI_COMMANDS } from './commands';

export function getRuntimeInfo(): Promise<RuntimeInfo> {
  return invokeTransport(TAURI_COMMANDS.getRuntimeInfo);
}

export function getDesktopState(): Promise<DesktopStateDto> {
  return invokeTransport(TAURI_COMMANDS.getDesktopState);
}

export function updateDesktopSettings(settings: DesktopSettings): Promise<DesktopSettings> {
  return invokeTransport(TAURI_COMMANDS.updateDesktopSettings, { settings });
}

export function setHotkeyRecordingMode(active: boolean): Promise<boolean> {
  return invokeTransport(TAURI_COMMANDS.setHotkeyRecordingMode, { active });
}

export function toggleWindowVisibility(): Promise<void> {
  return invokeTransport(TAURI_COMMANDS.toggleWindowVisibility);
}

export function summonEdge(edge?: EdgeDirection | null): Promise<void> {
  return invokeTransport(TAURI_COMMANDS.summonEdge, { edge: edge ?? null });
}

export function resizeEdgeDrawer(args: {
  edge: EdgeDirection;
  sizePx?: number | null;
  sizePercent?: number | null;
  persist?: boolean | null;
}): Promise<EdgeDrawerResizeDto> {
  return invokeTransport(TAURI_COMMANDS.resizeEdgeDrawer, args);
}

export function setWindowHidden(hidden: boolean): Promise<void> {
  return invokeTransport(TAURI_COMMANDS.setWindowHidden, { hidden });
}

export function openExternalUrlCommand(url: string): Promise<void> {
  return invokeTransport(TAURI_COMMANDS.openExternalUrl, { url });
}

export function getStorageStats(): Promise<StorageStatsDto> {
  return invokeTransport(TAURI_COMMANDS.getStorageStats);
}

export function compactToolHistory(
  options?: StorageCompactOptionsDto,
): Promise<StorageCompactResultDto> {
  return invokeTransport(
    TAURI_COMMANDS.compactToolHistory,
    options ? { options } : undefined,
  );
}
