import { LruSandboxPool, type PooledResourceHandle } from './LruSandboxPool';

export const MAX_ACTIVE_CANVAS_WORKERS = 5;

export type PooledWorkerHandle = PooledResourceHandle;

/**
 * Global Canvas Worker Pool enforcing MAX_ACTIVE_CANVAS_WORKERS (default 5).
 * When capacity is exceeded, evicts the least-recently-used active worker,
 * triggers snapshot freeze, and terminates it so memory & GPU stay bounded.
 */
export class CanvasWorkerPool extends LruSandboxPool<PooledWorkerHandle> {
  constructor(maxActive = MAX_ACTIVE_CANVAS_WORKERS) {
    super(maxActive);
  }
}

export const globalCanvasWorkerPool = new CanvasWorkerPool(MAX_ACTIVE_CANVAS_WORKERS);
