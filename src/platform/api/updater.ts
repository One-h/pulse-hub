import { invokeTransport } from '../runtime';
import type { AppUpdateState, DesktopSettings } from '@contracts';
import { TAURI_COMMANDS } from './commands';

export function getAppUpdateState(): Promise<AppUpdateState | null> {
  return invokeTransport(TAURI_COMMANDS.getAppUpdateState);
}

export function checkAppUpdate(): Promise<AppUpdateState | null> {
  return invokeTransport(TAURI_COMMANDS.checkAppUpdate);
}

export function downloadAndInstallAppUpdate(): Promise<AppUpdateState | null> {
  return invokeTransport(TAURI_COMMANDS.downloadAndInstallAppUpdate);
}

export function restartToApplyUpdate(): Promise<void> {
  return invokeTransport(TAURI_COMMANDS.restartToApplyUpdate);
}

export function skipAppUpdateVersion(version?: string | null): Promise<DesktopSettings> {
  return invokeTransport(TAURI_COMMANDS.skipAppUpdateVersion, {
    version: version ?? null,
  });
}
