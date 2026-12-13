import { invoke } from '@tauri-apps/api/core';
import type { RichArtifactHistoryMeta, RichArtifactStepSnapshot } from '@contracts';
import { TAURI_COMMANDS } from './commands';
import type { ArtifactRichHistoryMetaArgs, ArtifactRichStepReadArgs } from './types';

export function readRichArtifactHistoryMeta(
  args: ArtifactRichHistoryMetaArgs,
): Promise<RichArtifactHistoryMeta> {
  return invoke<RichArtifactHistoryMeta>(TAURI_COMMANDS.artifactRichHistoryMeta, { args });
}

export function readRichArtifactStep(
  args: ArtifactRichStepReadArgs,
): Promise<RichArtifactStepSnapshot> {
  return invoke<RichArtifactStepSnapshot>(TAURI_COMMANDS.artifactRichStepRead, { args });
}
