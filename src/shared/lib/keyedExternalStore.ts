import { useCallback, useSyncExternalStore } from 'react';

const NOOP_SUBSCRIBE = () => () => {};
const RETURN_UNDEFINED = () => undefined;

/**
 * Lightweight, dependency-free external keyed store designed for React 19's
 * `useSyncExternalStore`.
 *
 * - Per-key subscribers (`subscribeKey(id, listener)`) are ONLY notified when
 *   the value stored at `id` changes by `Object.is`.
 * - Whole-map snapshots (`getSnapshot()`) remain referentially stable when no
 *   key changes.
 */
export class KeyedExternalStore<V> {
  private map: Record<string, V>;
  private readonly keyListeners = new Map<string, Set<() => void>>();
  private readonly globalListeners = new Set<() => void>();

  constructor(initial?: Readonly<Record<string, V>>) {
    this.map = initial ? { ...initial } : {};
  }

  get(id: string): V | undefined {
    return this.map[id];
  }

  has(id: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.map, id);
  }

  getSnapshot(): Readonly<Record<string, V>> {
    return this.map;
  }

  set(id: string, value: V): boolean {
    if (this.has(id) && Object.is(this.map[id], value)) {
      return false;
    }
    this.map = { ...this.map, [id]: value };
    this.notifyKeys([id]);
    return true;
  }

  update(id: string, updater: (prev: V | undefined) => V): boolean {
    return this.set(id, updater(this.map[id]));
  }

  batchSet(entries: Iterable<readonly [string, V]>): string[] {
    let nextMap: Record<string, V> | null = null;
    const changedKeys: string[] = [];
    for (const [id, value] of entries) {
      const currentMap = nextMap ?? this.map;
      if (Object.prototype.hasOwnProperty.call(currentMap, id) && Object.is(currentMap[id], value)) {
        continue;
      }
      if (!nextMap) {
        nextMap = { ...this.map };
      }
      nextMap[id] = value;
      changedKeys.push(id);
    }
    if (!nextMap || changedKeys.length === 0) {
      return [];
    }
    this.map = nextMap;
    this.notifyKeys(changedKeys);
    return changedKeys;
  }

  /**
   * Populate keys that are not yet present in the store without clobbering
   * existing live entries (equivalent to `prev => ({ ...defaults, ...prev })`).
   */
  seedMissing(defaults: Readonly<Record<string, V>>): string[] {
    let nextMap: Record<string, V> | null = null;
    const addedKeys: string[] = [];
    for (const key of Object.keys(defaults)) {
      if (this.has(key)) continue;
      if (!nextMap) {
        nextMap = { ...this.map };
      }
      nextMap[key] = defaults[key] as V;
      addedKeys.push(key);
    }
    if (!nextMap || addedKeys.length === 0) {
      return [];
    }
    this.map = nextMap;
    this.notifyKeys(addedKeys);
    return addedKeys;
  }

  delete(id: string): boolean {
    if (!this.has(id)) {
      return false;
    }
    const nextMap = { ...this.map };
    delete nextMap[id];
    this.map = nextMap;
    this.notifyKeys([id]);
    return true;
  }

  deleteMany(ids: Iterable<string>): string[] {
    let nextMap: Record<string, V> | null = null;
    const removedKeys: string[] = [];
    for (const id of ids) {
      const currentMap = nextMap ?? this.map;
      if (!Object.prototype.hasOwnProperty.call(currentMap, id)) continue;
      if (!nextMap) {
        nextMap = { ...this.map };
      }
      delete nextMap[id];
      removedKeys.push(id);
    }
    if (!nextMap || removedKeys.length === 0) {
      return [];
    }
    this.map = nextMap;
    this.notifyKeys(removedKeys);
    return removedKeys;
  }

  replaceAll(next: Readonly<Record<string, V>>): string[] {
    const prev = this.map;
    const changedSet = new Set<string>();
    for (const key of Object.keys(prev)) {
      if (!Object.prototype.hasOwnProperty.call(next, key) || !Object.is(prev[key], next[key])) {
        changedSet.add(key);
      }
    }
    for (const key of Object.keys(next)) {
      if (!Object.prototype.hasOwnProperty.call(prev, key) || !Object.is(prev[key], next[key])) {
        changedSet.add(key);
      }
    }
    if (changedSet.size === 0) {
      return [];
    }
    this.map = { ...next };
    const changedKeys = Array.from(changedSet);
    this.notifyKeys(changedKeys);
    return changedKeys;
  }

  subscribeKey(id: string, listener: () => void): () => void {
    let bucket = this.keyListeners.get(id);
    if (!bucket) {
      bucket = new Set();
      this.keyListeners.set(id, bucket);
    }
    bucket.add(listener);
    return () => {
      const current = this.keyListeners.get(id);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.keyListeners.delete(id);
      }
    };
  }

  subscribe(listener: () => void): () => void {
    this.globalListeners.add(listener);
    return () => {
      this.globalListeners.delete(listener);
    };
  }

  protected notifyKeys(changedKeys: readonly string[]): void {
    const notified = new Set<() => void>();
    for (const key of changedKeys) {
      const bucket = this.keyListeners.get(key);
      if (!bucket) continue;
      for (const listener of Array.from(bucket)) {
        if (!notified.has(listener)) {
          notified.add(listener);
          listener();
        }
      }
    }
    for (const listener of Array.from(this.globalListeners)) {
      if (!notified.has(listener)) {
        notified.add(listener);
        listener();
      }
    }
  }
}

/**
 * Subscribe to a single key inside a `KeyedExternalStore` via React 19
 * `useSyncExternalStore`. Passing `null` or `undefined` for `store` or `id`
 * registers no subscription and returns `undefined`.
 */
export function useKeyedStoreValue<V>(
  store: KeyedExternalStore<V> | null | undefined,
  id: string | null | undefined,
): V | undefined {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!store || !id) {
        return NOOP_SUBSCRIBE();
      }
      return store.subscribeKey(id, onStoreChange);
    },
    [id, store],
  );

  const getSnapshot = useCallback(
    () => (store && id ? store.get(id) : RETURN_UNDEFINED()),
    [id, store],
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
