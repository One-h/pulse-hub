import { createContext, useCallback, useContext, useSyncExternalStore } from 'react';
import type { AcpSessionRuntimeState } from '../../timeline/model/acpSessionTimeline';
import { KeyedExternalStore, useKeyedStoreValue } from '@shared/lib/keyedExternalStore';

export type AcpRuntimeMap = Record<string, AcpSessionRuntimeState>;

const NOOP_SUBSCRIBE = () => () => {};
const ZERO_VERSION = () => 0;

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
