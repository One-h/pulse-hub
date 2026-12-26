import { getCurrentLocale, getDictionary, type ResolvedLocale } from '@shared/i18n';
import { KeyedExternalStore } from '@shared/lib/keyedExternalStore';

export const MAX_CACHED_ARTIFACT_VERSIONS = 5;

export interface ArtifactVersionSnapshot {
  version: number;
  title: string;
  state: Record<string, unknown>;
  savedAt: number;
}

export interface ArtifactVersionEvolutionNotice {
  prevVersion: number;
  nextVersion: number;
  summary: string;
  fromPendingComment: boolean;
  isGraphPatchOnly?: boolean;
  updatedAt: number;
}

export interface ArtifactVersionTrackRecord {
  artifactId: string;
  versions: ArtifactVersionSnapshot[];
  latestVersion: number;
  lastGraphSteps: number | null;
  notice: ArtifactVersionEvolutionNotice | null;
  viewingVersion: number | null;
}

const EMPTY_RECORD: ArtifactVersionTrackRecord = Object.freeze({
  artifactId: '',
  versions: [],
  latestVersion: 1,
  lastGraphSteps: null,
  notice: null,
  viewingVersion: null,
});

function safeCloneState(state: Record<string, unknown>): Record<string, unknown> {
  try {
    if (typeof structuredClone === 'function') {
      return structuredClone(state);
    }
    return JSON.parse(JSON.stringify(state)) as Record<string, unknown>;
  } catch {
    return { ...state };
  }
}

function stableStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return '';
  }
}

function extractGraphTotalSteps(state: Record<string, unknown>): number | null {
  const graph = state.graph;
  if (!graph || typeof graph !== 'object' || Array.isArray(graph)) return null;
  const projection = (graph as Record<string, unknown>).projection;
  if (projection && typeof projection === 'object' && !Array.isArray(projection)) {
    const total = (projection as Record<string, unknown>).totalSteps;
    if (typeof total === 'number' && Number.isFinite(total)) return total;
  }
  const opsByBranch = (graph as Record<string, unknown>).opsByBranch;
  if (opsByBranch && typeof opsByBranch === 'object' && !Array.isArray(opsByBranch)) {
    const activeBranch =
      typeof (graph as Record<string, unknown>).activeBranchId === 'string'
        ? ((graph as Record<string, unknown>).activeBranchId as string)
        : 'main';
    const ops = (opsByBranch as Record<string, unknown>)[activeBranch];
    if (Array.isArray(ops)) return ops.length;
  }
  return null;
}

/**
 * Produce a short, jargon-free human summary describing what changed between
 * two observed artifact states.
 */
export function summarizeArtifactStateDiff(
  prevState: Record<string, unknown>,
  nextState: Record<string, unknown>,
  locale: ResolvedLocale = getCurrentLocale(),
): string {
  const ic = getDictionary(locale).artifactCard.inlineComment;

  const prevGraphSteps = extractGraphTotalSteps(prevState);
  const nextGraphSteps = extractGraphTotalSteps(nextState);
  if (prevGraphSteps !== null && nextGraphSteps !== null && nextGraphSteps > prevGraphSteps) {
    return ic.diffSummaryGraphSteps(nextGraphSteps - prevGraphSteps);
  }

  const prevBlocks = Array.isArray(prevState.blocks) ? prevState.blocks : [];
  const nextBlocks = Array.isArray(nextState.blocks) ? nextState.blocks : [];
  if (prevBlocks.length > 0 || nextBlocks.length > 0) {
    const added = Math.max(0, nextBlocks.length - prevBlocks.length);
    let changed = 0;
    const overlap = Math.min(prevBlocks.length, nextBlocks.length);
    for (let i = 0; i < overlap; i += 1) {
      if (stableStringify(prevBlocks[i]) !== stableStringify(nextBlocks[i])) {
        changed += 1;
      }
    }
    if (added > 0 || changed > 0) {
      return ic.diffSummaryBlocks(added, changed);
    }
  }

  return ic.diffSummaryUpdated;
}

export class ArtifactVersionHistoryStore {
  private readonly store = new KeyedExternalStore<ArtifactVersionTrackRecord>();
  private readonly pendingRevisions = new Map<string, number>();

  getRecord(artifactId: string): ArtifactVersionTrackRecord {
    const cleanId = artifactId.trim();
    if (!cleanId) return EMPTY_RECORD;
    return this.store.get(cleanId) ?? EMPTY_RECORD;
  }

  markRevisionRequested(artifactId: string, fromVersion: number): void {
    const cleanId = artifactId.trim();
    if (!cleanId) return;
    this.pendingRevisions.set(cleanId, Math.max(1, Math.floor(fromVersion)));
  }

  hasPendingRevision(artifactId: string): boolean {
    return this.pendingRevisions.has(artifactId.trim());
  }

  clearPendingRevision(artifactId: string): void {
    this.pendingRevisions.delete(artifactId.trim());
  }

  dismissNotice(artifactId: string): void {
    const cleanId = artifactId.trim();
    if (!cleanId) return;
    const existing = this.store.get(cleanId);
    if (!existing || !existing.notice) return;
    this.store.set(cleanId, { ...existing, notice: null });
  }

  setViewingVersion(artifactId: string, version: number | null): void {
    const cleanId = artifactId.trim();
    if (!cleanId) return;
    const existing = this.store.get(cleanId);
    if (!existing) return;
    const normalized =
      version !== null && version !== existing.latestVersion && existing.versions.some((v) => v.version === version)
        ? version
        : null;
    if (existing.viewingVersion === normalized) return;
    this.store.set(cleanId, { ...existing, viewingVersion: normalized });
  }

  observe(params: {
    artifactId: string;
    version: number;
    title: string;
    state: Record<string, unknown>;
    locale?: ResolvedLocale;
    now?: number;
  }): ArtifactVersionTrackRecord {
    const cleanId = params.artifactId.trim();
    if (!cleanId) return EMPTY_RECORD;
    const safeVersion =
      typeof params.version === 'number' && Number.isFinite(params.version) && params.version > 0
        ? Math.floor(params.version)
        : 1;
    const now = params.now ?? Date.now();
    const graphSteps = extractGraphTotalSteps(params.state);
    const existing = this.store.get(cleanId);

    if (!existing) {
      const initial: ArtifactVersionTrackRecord = {
        artifactId: cleanId,
        versions: [
          {
            version: safeVersion,
            title: params.title,
            state: safeCloneState(params.state),
            savedAt: now,
          },
        ],
        latestVersion: safeVersion,
        lastGraphSteps: graphSteps,
        notice: null,
        viewingVersion: null,
      };
      this.store.set(cleanId, initial);
      return initial;
    }

    const prevLatest = existing.versions.find((v) => v.version === existing.latestVersion) ??
      existing.versions[existing.versions.length - 1];

    // New formal version delivered (`v1 -> v2`, etc.)
    if (safeVersion > existing.latestVersion) {
      const diffSummary = prevLatest
        ? summarizeArtifactStateDiff(prevLatest.state, params.state, params.locale)
        : getDictionary(params.locale ?? getCurrentLocale()).artifactCard.inlineComment
            .diffSummaryUpdated;
      const fromPending = this.pendingRevisions.has(cleanId);
      if (fromPending) {
        this.pendingRevisions.delete(cleanId);
      }

      const nextVersions = [
        ...existing.versions.filter((v) => v.version !== safeVersion),
        {
          version: safeVersion,
          title: params.title,
          state: safeCloneState(params.state),
          savedAt: now,
        },
      ]
        .sort((a, b) => a.version - b.version)
        .slice(-MAX_CACHED_ARTIFACT_VERSIONS);

      const nextRecord: ArtifactVersionTrackRecord = {
        artifactId: cleanId,
        versions: nextVersions,
        latestVersion: safeVersion,
        lastGraphSteps: graphSteps,
        notice: {
          prevVersion: existing.latestVersion,
          nextVersion: safeVersion,
          summary: diffSummary,
          fromPendingComment: fromPending,
          updatedAt: now,
        },
        viewingVersion: null,
      };
      this.store.set(cleanId, nextRecord);
      return nextRecord;
    }

    // Living Graph incremental patch at same formal version after an inline comment
    if (
      safeVersion === existing.latestVersion &&
      graphSteps !== null &&
      existing.lastGraphSteps !== null &&
      graphSteps > existing.lastGraphSteps
    ) {
      const fromPending = this.pendingRevisions.has(cleanId);
      const nextVersions = existing.versions.map((v) =>
        v.version === safeVersion
          ? { ...v, title: params.title, state: safeCloneState(params.state), savedAt: now }
          : v,
      );
      if (fromPending) {
        this.pendingRevisions.delete(cleanId);
      }
      const nextRecord: ArtifactVersionTrackRecord = {
        ...existing,
        versions: nextVersions,
        lastGraphSteps: graphSteps,
        notice: fromPending
          ? {
              prevVersion: safeVersion,
              nextVersion: safeVersion,
              summary: summarizeArtifactStateDiff(
                prevLatest?.state ?? {},
                params.state,
                params.locale,
              ),
              fromPendingComment: true,
              isGraphPatchOnly: true,
              updatedAt: now,
            }
          : existing.notice,
      };
      this.store.set(cleanId, nextRecord);
      return nextRecord;
    }

    // Keep current version snapshot fresh when content updates without version bump
    const currentIdx = existing.versions.findIndex((v) => v.version === safeVersion);
    if (currentIdx >= 0) {
      const currentEntry = existing.versions[currentIdx];
      if (stableStringify(currentEntry.state) !== stableStringify(params.state)) {
        const nextVersions = [...existing.versions];
        nextVersions[currentIdx] = {
          version: safeVersion,
          title: params.title,
          state: safeCloneState(params.state),
          savedAt: now,
        };
        const nextRecord: ArtifactVersionTrackRecord = {
          ...existing,
          versions: nextVersions,
          lastGraphSteps: graphSteps,
        };
        this.store.set(cleanId, nextRecord);
        return nextRecord;
      }
    }

    return existing;
  }

  subscribe(artifactId: string, listener: () => void): () => void {
    const cleanId = artifactId.trim();
    if (!cleanId) return () => {};
    return this.store.subscribeKey(cleanId, listener);
  }

  clearForTests(): void {
    this.pendingRevisions.clear();
    // Recreate isn't needed if we just expose reset helper by clearing known entries?
    // KeyedExternalStore doesn't expose clear, so callers in tests can instantiate new ArtifactVersionHistoryStore.
  }
}

export const defaultArtifactVersionHistoryStore = new ArtifactVersionHistoryStore();
