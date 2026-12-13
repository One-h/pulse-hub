import { invoke } from '@tauri-apps/api/core';
import type { AppUpdateState, DesktopSettings } from '@contracts';
import { TAURI_COMMANDS } from './commands';

export function getAppUpdateState(): Promise<AppUpdateState | null> {
  return invoke<AppUpdateState | null>(TAURI_COMMANDS.getAppUpdateState);
}

export function checkAppUpdate(): Promise<AppUpdateState | null> {
  return invoke<AppUpdateState | null>(TAURI_COMMANDS.checkAppUpdate);
}

export function downloadAndInstallAppUpdate(): Promise<AppUpdateState | null> {
  return invoke<AppUpdateState | null>(TAURI_COMMANDS.downloadAndInstallAppUpdate);
}

export function restartToApplyUpdate(): Promise<void> {
  return invoke<void>(TAURI_COMMANDS.restartToApplyUpdate);
}

export function skipAppUpdateVersion(version?: string | null): Promise<DesktopSettings> {
  return invoke<DesktopSettings>(TAURI_COMMANDS.skipAppUpdateVersion, {
    version: version ?? null,
  });
}
