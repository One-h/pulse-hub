import { invoke } from '@tauri-apps/api/core';
import type { WorkspaceSearchHit, WorkspaceSearchQuery } from '@contracts';
import { TAURI_COMMANDS } from './commands';

export function searchWorkspaceContent(
  args: WorkspaceSearchQuery,
): Promise<WorkspaceSearchHit[]> {
  return invoke<WorkspaceSearchHit[]>(TAURI_COMMANDS.searchWorkspaceContent, { args });
}
