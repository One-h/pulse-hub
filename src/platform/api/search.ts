import { invokeTransport } from '../runtime';
import type { WorkspaceSearchHit, WorkspaceSearchQuery } from '@contracts';
import { TAURI_COMMANDS } from './commands';

export function searchWorkspaceContent(
  args: WorkspaceSearchQuery,
): Promise<WorkspaceSearchHit[]> {
  return invokeTransport(TAURI_COMMANDS.searchWorkspaceContent, { args });
}
