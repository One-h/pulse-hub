import { createContext, useCallback, useContext, useSyncExternalStore } from 'react';
import type { AcpSessionCardRecord, AcpTimelineItem } from '@contracts';
import type {
  AcpRuntimeTimelineItem,
  AcpSessionRuntimeState,
} from '../../timeline/model/acpSessionTimeline';
import { KeyedExternalStore, useKeyedStoreValue } from '@shared/lib/keyedExternalStore';

export type AcpRuntimeMap = Record<string, AcpSessionRuntimeState>;

/**
 * Maximum number of recent timeline items kept in memory for visible sessions
 * belonging to non-active canvases (unresolved permissions are always preserved).
 */
export const ACP_INACTIVE_TIMELINE_KEEP_ITEMS = 8;

const NOOP_SUBSCRIBE = () => () => {};
const ZERO_VERSION = () => 0;

/**
 * Trim timeline items for inactive (non-active-canvas) sessions while retaining
 * all unresolved permission prompts plus the trailing `maxItems` entries in order
 * so HUD attention badges and last-message previews stay accurate.
 */
export function trimTimelineItemsForInactive<
  T extends AcpRuntimeTimelineItem | AcpTimelineItem,
>(items: T[], maxItems = ACP_INACTIVE_TIMELINE_KEEP_ITEMS): T[] {
  const safeMax = Math.max(0, Math.floor(maxItems));
  if (items.length <= safeMax) {
    return items;
  }
  const keepIndices = new Set<number>();
  const tailStart = Math.max(0, items.length - safeMax);
  for (let i = tailStart; i < items.length; i += 1) {
    keepIndices.add(i);
  }
  for (let i = 0; i < tailStart; i += 1) {
    const item = items[i];
    if (item && item.kind === 'permission' && !item.resolution) {
      keepIndices.add(i);
    }
  }
  if (keepIndices.size === items.length) {
    return items;
  }
  const kept: T[] = [];
  for (let i = 0; i < items.length; i += 1) {
    if (keepIndices.has(i)) {
      kept.push(items[i] as T);
    }
  }
  return kept;
}

/**
 * Trim an ACP session's in-memory runtime timeline for an inactive canvas.
 * Preserves status, unread flag, error summary, queued prompts, pending permissions,
 * and trailing preview items while releasing older entries (re-hydrated from storage
 * when the user switches back to that canvas).
 */
export function trimAcpRuntimeForInactive(
  runtime: AcpSessionRuntimeState,
  maxItems = ACP_INACTIVE_TIMELINE_KEEP_ITEMS,
): AcpSessionRuntimeState {
  const trimmed = trimTimelineItemsForInactive(runtime.items, maxItems);
  if (trimmed === runtime.items) {
    return runtime;
  }
  return {
    ...runtime,
    items: trimmed,
    hydratedSeq: undefined,
    totalTimelineCount: Math.max(runtime.totalTimelineCount ?? 0, runtime.items.length),
    hasMoreHistory: true,
    oldestTimelineSeq: null,
    loadingEarlierHistory: false,
  };
}

/**
 * Drop the full timeline array from an archived session record held in React state
 * while preserving `totalTimelineCount` so message counts stay accurate.
 */
export function compactArchivedSessionRecord(
  record: AcpSessionCardRecord,
  fallbackTimelineLength = 0,
): AcpSessionCardRecord {
  const existingLen = record.timeline?.length ?? 0;
  const totalCount = Math.max(record.totalTimelineCount ?? 0, existingLen, fallbackTimelineLength);
  if (existingLen === 0 && record.totalTimelineCount === totalCount) {
    return record;
  }
  return {
    ...record,
    timeline: [],
    totalTimelineCount: totalCount,
    ...(totalCount > 0 ? { hasMoreHistory: true } : {}),
    oldestTimelineSeq: null,
  };
}

/**
 * Trim timeline items stored on non-active-canvas `AcpSessionCardRecord` snapshots
 * while preserving pending permissions, tail previews, and `totalTimelineCount`.
 */
export function compactInactiveSessionRecord(
  record: AcpSessionCardRecord,
  maxItems = ACP_INACTIVE_TIMELINE_KEEP_ITEMS,
): AcpSessionCardRecord {
  const items = record.timeline;
  if (!items || items.length <= maxItems) {
    return record;
  }
  const trimmed = trimTimelineItemsForInactive(items, maxItems);
  if (trimmed === items) {
    return record;
  }
  const totalCount = Math.max(record.totalTimelineCount ?? 0, items.length);
  return {
    ...record,
    timeline: trimmed,
    totalTimelineCount: totalCount,
    hasMoreHistory: true,
    oldestTimelineSeq: null,
  };
}

/**
 * External per-session ACP runtime store.
 *
 * - Per-session subscribers (`subscribeSession(sessionId, listener)`) only fire
 *   when that specific session's runtime changes.
 * - Status-only subscribers (`subscribeStatus(listener)`) only fire when any
 *   session's `status` transitions (never during streaming `textChunk` /
 *   `thoughtChunk` / `toolCall` deltas), keeping `PulseOverlayCanvas` and
 *   `AppUpdateModal` completely unaffected by high-frequency streaming.
 */
export class AcpRuntimeStore {
  private readonly store: KeyedExternalStore<AcpSessionRuntimeState>;
  private readonly statusListeners = new Set<() => void>();
  private statusVersion = 0;

  constructor(initial?: Readonly<AcpRuntimeMap>) {
    this.store = new KeyedExternalStore<AcpSessionRuntimeState>(initial);
  }

  get(sessionId: string): AcpSessionRuntimeState | undefined {
    return this.store.get(sessionId);
  }

  getOrFallback(
    sessionId: string,
    fallback: AcpSessionRuntimeState,
  ): AcpSessionRuntimeState {
    return this.store.get(sessionId) ?? fallback;
  }

  /**
   * Read-only snapshot of all ACP session runtimes (for updater checks,
   * lineage canvas drawing, tests, and debugging).
   */
  getSnapshot(): Readonly<AcpRuntimeMap> {
    return this.store.getSnapshot();
  }

  getStatusVersion(): number {
    return this.statusVersion;
  }

  set(sessionId: string, next: AcpSessionRuntimeState): boolean {
    const prev = this.store.get(sessionId);
    const changed = this.store.set(sessionId, next);
    if (
      changed &&
      (prev?.status !== next.status || Boolean(prev?.hasUnreadReply) !== Boolean(next.hasUnreadReply))
    ) {
      this.bumpStatusVersion();
    }
    return changed;
  }

  batchSet(entries: Iterable<readonly [string, AcpSessionRuntimeState]>): string[] {
    const entryList = Array.isArray(entries)
      ? (entries as ReadonlyArray<readonly [string, AcpSessionRuntimeState]>)
      : Array.from(entries);
    let statusChanged = false;
    for (const [sid, next] of entryList) {
      const prev = this.store.get(sid);
      if (
        prev?.status !== next.status ||
        Boolean(prev?.hasUnreadReply) !== Boolean(next.hasUnreadReply)
      ) {
        statusChanged = true;
      }
    }
    const changedKeys = this.store.batchSet(entryList);
    if (changedKeys.length > 0 && statusChanged) {
      this.bumpStatusVersion();
    }
    return changedKeys;
  }

  delete(sessionId: string): boolean {
    const prevStatus = this.store.get(sessionId)?.status;
    const removed = this.store.delete(sessionId);
    if (removed && prevStatus !== undefined) {
      this.bumpStatusVersion();
    }
    return removed;
  }

  deleteMany(sessionIds: Iterable<string>): string[] {
    const removed = this.store.deleteMany(sessionIds);
    if (removed.length > 0) {
      this.bumpStatusVersion();
    }
    return removed;
  }

  /**
   * Remove any session runtime whose ID is no longer present in `validSessionIds`
   * (e.g. archived, hidden, or deleted sessions).
   */
  pruneNotIn(validSessionIds: ReadonlySet<string>): string[] {
    const snapshot = this.store.getSnapshot();
    const staleIds: string[] = [];
    for (const sid of Object.keys(snapshot)) {
      if (!validSessionIds.has(sid)) {
        staleIds.push(sid);
      }
    }
    return staleIds.length > 0 ? this.deleteMany(staleIds) : [];
  }

  /**
   * Trim in-memory timelines for sessions not in `activeSessionIds` while keeping
   * lightweight status, unread state, queued prompts, pending permissions, and tail items.
   * Returns the IDs that were trimmed so callers can invalidate hydration flags.
   */
  trimInactiveSessions(
    activeSessionIds: ReadonlySet<string>,
    maxItems = ACP_INACTIVE_TIMELINE_KEEP_ITEMS,
  ): string[] {
    const snapshot = this.store.getSnapshot();
    const trimmedEntries: Array<[string, AcpSessionRuntimeState]> = [];
    for (const [sid, runtime] of Object.entries(snapshot)) {
      if (activeSessionIds.has(sid)) continue;
      const next = trimAcpRuntimeForInactive(runtime, maxItems);
      if (next !== runtime) {
        trimmedEntries.push([sid, next]);
      }
    }
    if (trimmedEntries.length === 0) {
      return [];
    }
    this.store.batchSet(trimmedEntries);
    return trimmedEntries.map(([sid]) => sid);
  }

  replaceAll(next: Readonly<AcpRuntimeMap>): string[] {
    const prevSnapshot = this.store.getSnapshot();
    const changedKeys = this.store.replaceAll(next);
    if (changedKeys.length > 0) {
      const statusChanged = changedKeys.some(
        (key) =>
          prevSnapshot[key]?.status !== next[key]?.status ||
          Boolean(prevSnapshot[key]?.hasUnreadReply) !== Boolean(next[key]?.hasUnreadReply),
      );
      if (statusChanged) {
        this.bumpStatusVersion();
      }
    }
    return changedKeys;
  }

  subscribeSession(sessionId: string, listener: () => void): () => void {
    return this.store.subscribeKey(sessionId, listener);
  }

  subscribeStatus(listener: () => void): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  subscribe(listener: () => void): () => void {
    return this.store.subscribe(listener);
  }

  /** @internal */
  getInternalStore(): KeyedExternalStore<AcpSessionRuntimeState> {
    return this.store;
  }

  private bumpStatusVersion(): void {
    this.statusVersion += 1;
    for (const listener of Array.from(this.statusListeners)) {
      listener();
    }
  }
}

export function createAcpRuntimeStore(initial?: Readonly<AcpRuntimeMap>): AcpRuntimeStore {
  return new AcpRuntimeStore(initial);
}

export const AcpRuntimeStoreContext = createContext<AcpRuntimeStore | null>(null);

export function useAcpRuntimeStore(): AcpRuntimeStore | null {
  return useContext(AcpRuntimeStoreContext);
}

/**
 * Subscribe only to a single `sessionId`'s runtime state.
 * Pass `null` for `sessionId` to disable subscription.
 */
export function useAcpSessionRuntime(
  sessionId: string | null | undefined,
  storeOverride?: AcpRuntimeStore | null,
): AcpSessionRuntimeState | undefined {
  const ctxStore = useAcpRuntimeStore();
  const activeStore = storeOverride ?? ctxStore;
  return useKeyedStoreValue(activeStore?.getInternalStore(), sessionId);
}

/**
 * Subscribe ONLY to ACP session status transitions (`idle`/`running`/`waiting`/`done`/`error`).
 * Streaming text/thought/tool deltas do NOT trigger re-renders.
 */
export function useAcpStatusVersion(
  enabled = true,
  storeOverride?: AcpRuntimeStore | null,
): number {
  const ctxStore = useAcpRuntimeStore();
  const activeStore = enabled ? (storeOverride ?? ctxStore) : null;

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!activeStore) return NOOP_SUBSCRIBE();
      return activeStore.subscribeStatus(onStoreChange);
    },
    [activeStore],
  );

  const getSnapshot = useCallback(
    () => (activeStore ? activeStore.getStatusVersion() : ZERO_VERSION()),
    [activeStore],
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
