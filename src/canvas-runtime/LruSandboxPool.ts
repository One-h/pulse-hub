export interface PooledResourceHandle {
  terminate: () => void;
  requestFreeze?: () => void;
}

interface PoolEntry<THandle extends PooledResourceHandle> {
  id: string;
  handle: THandle;
  lastUsedAt: number;
  onEvict: () => void;
}

/**
 * Bounded LRU resource pool shared by CanvasWorkerPool and HtmlSandboxPool.
 * Evicts and freezes least-recently-used entries when capacity is exceeded or lowered.
 */
export class LruSandboxPool<THandle extends PooledResourceHandle = PooledResourceHandle> {
  private maxActive: number;
  private readonly active = new Map<string, PoolEntry<THandle>>();
  private tick = 0;

  constructor(maxActive: number) {
    this.maxActive = Math.max(1, Math.round(maxActive));
  }

  public getMaxActive(): number {
    return this.maxActive;
  }

  public setMaxActive(nextMax: number): string[] {
    this.maxActive = Math.max(1, Math.round(nextMax));
    const evicted: string[] = [];
    while (this.active.size > this.maxActive) {
      const victim = this.findLeastRecentlyUsed();
      if (!victim) break;
      this.evictEntry(victim);
      evicted.push(victim.id);
    }
    return evicted;
  }

  public register(id: string, handle: THandle, onEvict: () => void): string[] {
    const evicted: string[] = [];

    if (this.active.has(id)) {
      this.release(id);
    }

    while (this.active.size >= this.maxActive) {
      const victim = this.findLeastRecentlyUsed();
      if (!victim) break;
      this.evictEntry(victim);
      evicted.push(victim.id);
    }

    this.tick += 1;
    this.active.set(id, {
      id,
      handle,
      lastUsedAt: this.tick,
      onEvict,
    });
    return evicted;
  }

  public touch(id: string): void {
    const entry = this.active.get(id);
    if (!entry) return;
    this.tick += 1;
    entry.lastUsedAt = this.tick;
  }

  public freeze(id: string): boolean {
    const entry = this.active.get(id);
    if (!entry) return false;
    this.evictEntry(entry);
    return true;
  }

  public release(id: string): void {
    const entry = this.active.get(id);
    if (!entry) return;
    this.active.delete(id);
    entry.handle.terminate();
  }

  public freezeAll(): string[] {
    const ids = Array.from(this.active.keys());
    for (const id of ids) {
      this.freeze(id);
    }
    return ids;
  }

  public activeCount(): number {
    return this.active.size;
  }

  public isActive(id: string): boolean {
    return this.active.has(id);
  }

  public getActiveIds(): string[] {
    return Array.from(this.active.keys());
  }

  private findLeastRecentlyUsed(): PoolEntry<THandle> | null {
    let oldest: PoolEntry<THandle> | null = null;
    for (const entry of this.active.values()) {
      if (!oldest || entry.lastUsedAt < oldest.lastUsedAt) {
        oldest = entry;
      }
    }
    return oldest;
  }

  private evictEntry(entry: PoolEntry<THandle>): void {
    this.active.delete(entry.id);
    entry.handle.requestFreeze?.();
    entry.handle.terminate();
    entry.onEvict();
  }
}
