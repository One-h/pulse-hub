import { invoke } from '@tauri-apps/api/core';
import type { GraphArtifactSnapshot, GraphForkResult } from '@contracts';
import { TAURI_COMMANDS } from './commands';
import type { ArtifactGraphForkArgs, ArtifactGraphReadArgs } from './types';

export function readArtifactGraph(args: ArtifactGraphReadArgs): Promise<GraphArtifactSnapshot> {
  return invoke<GraphArtifactSnapshot>(TAURI_COMMANDS.artifactGraphRead, { args });
}

export function forkArtifactGraph(args: ArtifactGraphForkArgs): Promise<GraphForkResult> {
  return invoke<GraphForkResult>(TAURI_COMMANDS.artifactGraphFork, { args });
}
