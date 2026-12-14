import { readRichArtifactHistoryMeta, readRichArtifactStep } from '@platform/api/rich';
import type { RichArtifactHistoryMeta, RichArtifactStepSnapshot } from '@contracts';

/**
 * Fetch step metadata (`totalSteps`, `steps[]` without heavy snapshots) for a `kind: "rich"` artifact.
 */
export async function fetchRichArtifactHistoryMeta(
  artifactId: string,
): Promise<RichArtifactHistoryMeta | null> {
  const cleanId = artifactId.trim();
  if (!cleanId) return null;

  try {
    return await readRichArtifactHistoryMeta({ artifactId: cleanId });
  } catch {
    return null;
  }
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

  try {
    return await readRichArtifactStep({
      artifactId: cleanId,
      upToSeq: typeof upToSeq === 'number' ? upToSeq : null,
    });
  } catch {
    return null;
  }
}
