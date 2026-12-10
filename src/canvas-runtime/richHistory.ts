import { invoke } from '@tauri-apps/api/core';
import type {
  RichArtifactHistoryMeta,
  RichArtifactStepSnapshot,
} from '../generated/protocol';
import { isTauriRuntime } from '../hooks/useDesktopSettings';
import {
  getPreviewRichHistoryMeta,
  readPreviewRichStepSnapshot,
} from './browserPreview';

/**
 * Fetch step metadata (`totalSteps`, `steps[]` without heavy snapshots) for a `kind: "rich"` artifact.
 * Uses Tauri IPC in desktop mode and local preview storage in browser preview mode.
 */
export async function fetchRichArtifactHistoryMeta(
  artifactId: string,
): Promise<RichArtifactHistoryMeta | null> {
  const cleanId = artifactId.trim();
  if (!cleanId) return null;

  if (isTauriRuntime()) {
    try {
      return await invoke<RichArtifactHistoryMeta>('artifact_rich_history_meta', {
        args: { artifactId: cleanId },
      });
    } catch {
      return null;
    }
  }

  return getPreviewRichHistoryMeta(cleanId);
}

/**
 * Fetch a specific historical step snapshot (`seq <= upToSeq`) for a `kind: "rich"` artifact.
 */
export async function fetchRichArtifactStepSnapshot(
  artifactId: string,
  upToSeq?: number | null,
): Promise<RichArtifactStepSnapshot | null> {
  const cleanId = artifactId.trim();
  if (!cleanId) return null;

  if (isTauriRuntime()) {
    try {
      return await invoke<RichArtifactStepSnapshot>('artifact_rich_step_read', {
        args: {
          artifactId: cleanId,
          upToSeq: typeof upToSeq === 'number' ? upToSeq : null,
        },
      });
    } catch {
      return null;
    }
  }

  return readPreviewRichStepSnapshot(cleanId, upToSeq);
}
