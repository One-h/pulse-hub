export const MAX_ACTIVE_CANVAS_WORKERS = 5;

export interface PooledWorkerHandle {
  terminate: () => void;
  requestFreeze?: () => void;
}

interface PoolEntry {
  widgetId: string;
  handle: PooledWorkerHandle;
  lastUsedAt: number;
  onEvict: () => void;
}

/**
 * Global Canvas Worker Pool enforcing MAX_ACTIVE_CANVAS_WORKERS (default 5).
 * When capacity is exceeded, evicts the least-recently-used active worker,
 * triggers snapshot freeze, and terminates it so memory & GPU stay bounded.
 */
export class CanvasWorkerPool {
  private readonly maxActive: number;
  private readonly active = new Map<string, PoolEntry>();
  private tick = 0;

  constructor(maxActive = MAX_ACTIVE_CANVAS_WORKERS) {
    this.maxActive = Math.max(1, maxActive);
  }

  public register(
    widgetId: string,
    handle: PooledWorkerHandle,
    onEvict: () => void,
  ): string[] {
    const evicted: string[] = [];

    if (this.active.has(widgetId)) {
      this.release(widgetId);
    }

    while (this.active.size >= this.maxActive) {
      const victim = this.findLeastRecentlyUsed();
      if (!victim) break;
      this.evictEntry(victim);
      evicted.push(victim.widgetId);
    }

    this.tick += 1;
    this.active.set(widgetId, {
      widgetId,
      handle,
      lastUsedAt: this.tick,
      onEvict,
    });
    return evicted;
  }

  public touch(widgetId: string): void {
    const entry = this.active.get(widgetId);
    if (!entry) return;
    this.tick += 1;
    entry.lastUsedAt = this.tick;
  }

  public freeze(widgetId: string): boolean {
    const entry = this.active.get(widgetId);
    if (!entry) return false;
    this.evictEntry(entry);
    return true;
  }

  public release(widgetId: string): void {
    const entry = this.active.get(widgetId);
    if (!entry) return;
    this.active.delete(widgetId);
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

  public isActive(widgetId: string): boolean {
    return this.active.has(widgetId);
  }

  public getActiveIds(): string[] {
    return Array.from(this.active.keys());
  }

  private findLeastRecentlyUsed(): PoolEntry | null {
    let oldest: PoolEntry | null = null;
    for (const entry of this.active.values()) {
      if (!oldest || entry.lastUsedAt < oldest.lastUsedAt) {
        oldest = entry;
      }
    }
    return oldest;
  }

  private evictEntry(entry: PoolEntry): void {
    this.active.delete(entry.widgetId);
    entry.handle.requestFreeze?.();
    entry.handle.terminate();
    entry.onEvict();
  }
}

export const globalCanvasWorkerPool = new CanvasWorkerPool(MAX_ACTIVE_CANVAS_WORKERS);
