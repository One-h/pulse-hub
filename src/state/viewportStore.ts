import {
  areViewportsEqual,
  DEFAULT_VIEWPORT,
  sanitizeViewportState,
  type ViewportState,
} from '../canvas-runtime/Viewport';

export type ViewportLiveListener = (viewport: ViewportState) => void;

/**
 * Lightweight external store for canvas viewport transform state.
 *
 * Separates high-frequency live pan/zoom frames (`setLive` -> `liveListeners`)
 * from React-committed state (`commit` -> `commitListeners`) so active
 * pan/zoom updates DOM, Minimap, and PulseOverlayCanvas directly without
 * triggering `AppWorkspaceContext` or unrelated shell/card re-renders.
 */
export class ViewportStore {
  private committedViewport: ViewportState;
  private liveViewport: ViewportState;
  private animating = false;
  private readonly commitListeners = new Set<() => void>();
  private readonly liveListeners = new Set<ViewportLiveListener>();

  constructor(initialViewport: ViewportState = DEFAULT_VIEWPORT) {
    const sanitized = sanitizeViewportState(initialViewport);
    this.committedViewport = sanitized;
    this.liveViewport = sanitized;
  }

  getSnapshot(): ViewportState {
    return this.committedViewport;
  }

  getLiveViewport(): ViewportState {
    return this.liveViewport;
  }

  isViewportAnimating(): boolean {
    return this.animating;
  }

  getZoomPercent(): number {
    return Math.round(this.committedViewport.scale * 100);
  }

  setLive(next: ViewportState): void {
    const sanitized = sanitizeViewportState(next);
    if (areViewportsEqual(this.liveViewport, sanitized, 1e-6) && !this.animating) {
      return;
    }
    this.liveViewport = sanitized;
    if (this.animating) {
      this.animating = false;
      this.notifyCommit();
    }
    this.notifyLive();
  }

  commit(next: ViewportState, options?: { animating?: boolean }): void {
    const sanitized = sanitizeViewportState(next);
    const nextAnimating = options?.animating ?? false;
    const committedChanged = !areViewportsEqual(this.committedViewport, sanitized, 1e-6);
    const liveChanged = !areViewportsEqual(this.liveViewport, sanitized, 1e-6);
    const animatingChanged = this.animating !== nextAnimating;

    this.committedViewport = sanitized;
    this.liveViewport = sanitized;
    this.animating = nextAnimating;

    if (liveChanged || committedChanged) {
      this.notifyLive();
    }
    if (committedChanged || animatingChanged) {
      this.notifyCommit();
    }
  }

  setAnimating(nextAnimating: boolean): void {
    if (this.animating === nextAnimating) {
      return;
    }
    this.animating = nextAnimating;
    this.notifyCommit();
  }

  subscribe(listener: () => void): () => void {
    this.commitListeners.add(listener);
    return () => {
      this.commitListeners.delete(listener);
    };
  }

  subscribeLive(listener: ViewportLiveListener): () => void {
    this.liveListeners.add(listener);
    return () => {
      this.liveListeners.delete(listener);
    };
  }

  private notifyCommit(): void {
    for (const listener of Array.from(this.commitListeners)) {
      listener();
    }
  }

  private notifyLive(): void {
    for (const listener of Array.from(this.liveListeners)) {
      listener(this.liveViewport);
    }
  }
}

export function createViewportStore(initialViewport?: ViewportState): ViewportStore {
  return new ViewportStore(initialViewport);
}
