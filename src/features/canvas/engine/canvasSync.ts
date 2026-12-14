import type {
  CanvasInfo,
  CanvasLayoutItem,
  DesktopSettings,
  WidgetBundle,
} from '@contracts';

/**
 * Normalizes a dynamic JSON value (e.g. widget state or config record from Rust contracts)
 * into a plain key-value object, returning `{}` for non-object payloads.
 */
export function toPlainRecord(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

/**
 * Projects `bundles` onto `targetCanvasId` using the given per-canvas layout map.
 */
export function projectBundlesForCanvas(
  bundles: WidgetBundle[],
  layoutsByCanvas: Record<string, CanvasLayoutItem[]>,
  targetCanvasId: string,
): WidgetBundle[] {
  const canvasLayouts = layoutsByCanvas[targetCanvasId] ?? [];
  return bundles.map((bundle) => {
    const widgetId = bundle.package.manifest.id;
    const layout =
      canvasLayouts.find(
        (item) => item.widgetId === widgetId && item.canvasId === targetCanvasId,
      ) ?? null;
    return { ...bundle, layout };
  });
}

/**
 * Inserts or updates a layout item inside its target canvas bucket.
 */
export function upsertCanvasLayoutMap(
  layoutsByCanvas: Record<string, CanvasLayoutItem[]>,
  item: CanvasLayoutItem,
): Record<string, CanvasLayoutItem[]> {
  const cid = item.canvasId ?? 'default';
  const existing = layoutsByCanvas[cid] ?? [];
  const replaced = existing.some((entry) => entry.widgetId === item.widgetId);
  return {
    ...layoutsByCanvas,
    [cid]: replaced
      ? existing.map((entry) => (entry.widgetId === item.widgetId ? item : entry))
      : [...existing, item],
  };
}

/**
 * Returns true only when a widget layout belongs to `activeCanvasId` and is marked visible.
 * Used as a rendering and action guard so stale layouts from another canvas never leak across tabs.
 */
export function isLayoutVisibleOnCanvas(
  layout: CanvasLayoutItem | null | undefined,
  activeCanvasId: string,
): layout is CanvasLayoutItem {
  return Boolean(layout && layout.visible && layout.canvasId === activeCanvasId);
}

/**
 * Clears any layout entries that do not belong to `targetCanvasId` so switching or creating
 * a canvas immediately hides cards from the previous canvas before async loading finishes.
 */
export function clearStaleCanvasLayouts(
  bundles: WidgetBundle[],
  targetCanvasId: string,
): WidgetBundle[] {
  let changed = false;
  const next = bundles.map((bundle) => {
    if (!bundle.layout || bundle.layout.canvasId === targetCanvasId) {
      return bundle;
    }
    changed = true;
    return { ...bundle, layout: null };
  });
  return changed ? next : bundles;
}



/**
 * Resets `activeCanvasId` and matching `edgeSummon` canvas bindings to `'default'` when
 * deleting a canvas.
 */
export function cleanupDeletedCanvasSettings(
  prev: DesktopSettings,
  canvasId: string,
): DesktopSettings {
  const nextActiveCanvasId = prev.activeCanvasId === canvasId ? 'default' : prev.activeCanvasId;
  const es = prev.edgeSummon;
  const edgeChanged =
    es?.left?.canvasId === canvasId ||
    es?.right?.canvasId === canvasId ||
    es?.top?.canvasId === canvasId ||
    es?.bottom?.canvasId === canvasId;
  if (nextActiveCanvasId === prev.activeCanvasId && !edgeChanged) {
    return prev;
  }
  return {
    ...prev,
    activeCanvasId: nextActiveCanvasId,
    edgeSummon: es
      ? {
          left: es.left?.canvasId === canvasId ? { ...es.left, canvasId: 'default' } : es.left,
          right: es.right?.canvasId === canvasId ? { ...es.right, canvasId: 'default' } : es.right,
          top: es.top?.canvasId === canvasId ? { ...es.top, canvasId: 'default' } : es.top,
          bottom: es.bottom?.canvasId === canvasId ? { ...es.bottom, canvasId: 'default' } : es.bottom,
        }
      : prev.edgeSummon,
  };
}

/**
 * Removes a single widget layout from `canvasId`.
 */
export function removeWidgetFromCanvasLayoutMap(
  layoutsByCanvas: Record<string, CanvasLayoutItem[]>,
  canvasId: string,
  widgetId: string,
): Record<string, CanvasLayoutItem[]> {
  const existing = layoutsByCanvas[canvasId];
  if (!existing) return layoutsByCanvas;
  return {
    ...layoutsByCanvas,
    [canvasId]: existing.filter((entry) => entry.widgetId !== widgetId),
  };
}

/**
 * Removes all layout references to `widgetId` across every canvas.
 */
export function removeWidgetFromAllCanvases(
  layoutsByCanvas: Record<string, CanvasLayoutItem[]>,
  widgetId: string,
): Record<string, CanvasLayoutItem[]> {
  const next: Record<string, CanvasLayoutItem[]> = {};
  for (const [cid, items] of Object.entries(layoutsByCanvas)) {
    next[cid] = items.filter((entry) => entry.widgetId !== widgetId);
  }
  return next;
}

/**
 * Generates a collision-free preview canvas ID from the current canvas list.
 */
export function createUniquePreviewCanvasId(
  existingCanvases: CanvasInfo[],
  now = Date.now(),
): string {
  const existingIds = new Set(existingCanvases.map((c) => c.id));
  const base = `canvas-${now.toString(36)}`;
  if (!existingIds.has(base)) {
    return base;
  }
  let suffix = 1;
  while (existingIds.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  return `${base}-${suffix}`;
}

/**
 * Coordinates synchronous active-canvas state and monotonic sequence guards for async
 * canvas switching, creation, deletion, WebSocket reloads, and Tauri events.
 */
export class CanvasSyncCoordinator {
  private activeCanvasId: string;
  private pendingSwitch: { seq: number; canvasId: string } | null = null;
  private switchSeq = 0;
  private createSeq = 0;
  private loadWidgetsSeq = 0;
  private loadCanvasesSeq = 0;
  private settingsSeq = 0;
  private switchTail: Promise<void> = Promise.resolve();

  constructor(initialCanvasId = 'default') {
    this.activeCanvasId = initialCanvasId;
  }

  public getActiveCanvasId(): string {
    return this.activeCanvasId;
  }

  public getPendingSwitchCanvasId(): string | null {
    return this.pendingSwitch?.canvasId ?? null;
  }

  /**
   * Synchronizes the active canvas ID immediately whenever local desktop settings change.
   */
  public syncActiveCanvasId(canvasId: string): number {
    this.activeCanvasId = canvasId;
    this.settingsSeq += 1;
    return this.settingsSeq;
  }

  public nextSettingsSeq(): number {
    this.settingsSeq += 1;
    return this.settingsSeq;
  }

  public isLatestSettingsSeq(seq: number): boolean {
    return seq === this.settingsSeq;
  }

  public beginCreateCanvas(): { createSeq: number; switchSeqAtStart: number } {
    this.createSeq += 1;
    return {
      createSeq: this.createSeq,
      switchSeqAtStart: this.switchSeq,
    };
  }

  public shouldSwitchToCreatedCanvas(createSeq: number, switchSeqAtStart: number): boolean {
    return createSeq === this.createSeq && this.switchSeq === switchSeqAtStart;
  }

  /**
   * Marks a canvas switch intent synchronously and invalidates older widget loads.
   */
  public beginSwitchCanvas(canvasId: string): number {
    this.switchSeq += 1;
    this.pendingSwitch = { seq: this.switchSeq, canvasId };
    this.activeCanvasId = canvasId;
    this.loadWidgetsSeq += 1;
    this.settingsSeq += 1;
    return this.switchSeq;
  }

  public isLatestSwitchSeq(switchSeq: number): boolean {
    return switchSeq === this.switchSeq;
  }

  public commitSwitchCanvas(switchSeq: number, confirmedCanvasId: string): boolean {
    if (switchSeq !== this.switchSeq) {
      return false;
    }
    this.pendingSwitch = null;
    this.activeCanvasId = confirmedCanvasId;
    this.settingsSeq += 1;
    return true;
  }

  public rollbackSwitchCanvas(switchSeq: number, fallbackCanvasId: string): boolean {
    if (switchSeq !== this.switchSeq) {
      return false;
    }
    this.pendingSwitch = null;
    this.activeCanvasId = fallbackCanvasId;
    this.loadWidgetsSeq += 1;
    this.settingsSeq += 1;
    return true;
  }

  /**
   * Serializes Tauri `switch_canvas` IPC calls so backend persisted state always settles
   * on the latest user-requested canvas even under rapid multi-tab clicks.
   */
  public enqueueSwitch<T>(switchSeq: number, task: () => Promise<T>): Promise<T | null> {
    const run = this.switchTail.then(async () => {
      if (switchSeq !== this.switchSeq) {
        return null;
      }
      return task();
    });
    this.switchTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /**
   * Filters external Tauri events (`canvas-switched`) so echoes of superseded switches
   * do not flash or reload cards from an older canvas.
   */
  public shouldAcceptExternalCanvasSwitch(eventCanvasId: string): boolean {
    if (this.pendingSwitch && eventCanvasId !== this.pendingSwitch.canvasId) {
      return false;
    }
    return true;
  }

  /**
   * Preserves an in-flight local switch target if an older `desktop-settings-changed`
   * event arrives before the newest switch completes.
   */
  public resolveEffectiveDesktopSettings(incoming: DesktopSettings): DesktopSettings {
    if (this.pendingSwitch && incoming.activeCanvasId !== this.pendingSwitch.canvasId) {
      return { ...incoming, activeCanvasId: this.pendingSwitch.canvasId };
    }
    this.activeCanvasId = incoming.activeCanvasId ?? 'default';
    return incoming;
  }

  public beginLoadWidgets(explicitCanvasId?: string): { seq: number; targetCanvasId: string } {
    const targetCanvasId = explicitCanvasId ?? this.activeCanvasId;
    this.loadWidgetsSeq += 1;
    return {
      seq: this.loadWidgetsSeq,
      targetCanvasId,
    };
  }

  public shouldApplyWidgetsResult(seq: number, targetCanvasId: string): boolean {
    return seq === this.loadWidgetsSeq && targetCanvasId === this.activeCanvasId;
  }

  public beginLoadCanvases(): number {
    this.loadCanvasesSeq += 1;
    return this.loadCanvasesSeq;
  }

  public shouldApplyCanvasesResult(seq: number): boolean {
    return seq === this.loadCanvasesSeq;
  }

  public resolveMissingCanvasFallback(seq: number, canvases: CanvasInfo[]): string | null {
    if (seq !== this.loadCanvasesSeq || this.pendingSwitch !== null) {
      return null;
    }
    if (canvases.some((c) => c.id === this.activeCanvasId)) {
      return null;
    }
    return canvases[0]?.id ?? 'default';
  }
}
