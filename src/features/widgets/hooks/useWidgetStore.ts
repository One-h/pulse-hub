import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getRecentTopicEvents,
  listWidgetsWithState,
  saveWidgetState,
} from '@platform/api/widgets';
import {
  buildPreviewSeedEvents,
  buildPreviewSeedInitialStates,
  extractBundleStatesAndConfigs,
  persistPreviewWidgetState,
  resolvePreviewBundlesForCanvas,
} from '@platform/preview/canvasPreviewStorage';
import { isTauriRuntime } from '@platform/runtime';
import type { CanvasSyncCoordinator } from '../../../canvas-runtime/canvasSync';
import { runLogicInSandbox } from '../sandbox/WorkerHost';
import type { BusEvent, CanvasLayoutItem, DesktopSettings } from '@contracts';
import type { WidgetBundleDto } from '../../../canvas-runtime/canvasSync';
import { getCurrentLocale, getDictionary } from '@shared/i18n';
import type { WidgetRuntimeStore } from '../model/widgetRuntimeStore';
import type { ShowToastFn } from '@shared/hooks/useToast';

export interface WidgetStoreCoordinatorPort {
  emit(event: 'widgetsLoaded', payload: { canvasId: string }): void;
  getLastWidgetEvent(widgetId: string): BusEvent | undefined;
  setLastWidgetEvent(widgetId: string, event: BusEvent): void;
  getRecentTopicEvent(topic: string): BusEvent | undefined;
  setRecentTopicEvent(topic: string, event: BusEvent): void;
  dispatchEventsToWidgets(
    events: BusEvent[],
    targetBundles: WidgetBundleDto[],
    persistInTauri: boolean,
  ): Promise<void>;
}

export const DEFAULT_WIDGET_STATE_PERSIST_DEBOUNCE_MS = 2500;
export const DEFAULT_WIDGET_STATE_PERSIST_MAX_WAIT_MS = 10_000;

export interface PersistWidgetStateOptions {
  immediate?: boolean;
}

export type PersistWidgetStateFn = (
  widgetId: string,
  nextState: Record<string, unknown>,
  options?: PersistWidgetStateOptions,
) => void;

export interface WidgetStatePersistenceQueueOptions {
  debounceMs?: number;
  maxWaitMs?: number;
  now?: () => number;
}

type TimerHandle = ReturnType<typeof globalThis.setTimeout>;

interface PendingWidgetStateEntry {
  state: Record<string, unknown>;
  firstScheduledAt: number;
  timer: TimerHandle | null;
}

/**
 * Per-widgetId debounced state persistence queue.
 * - Coalesces rapid `onEvent` state updates per widget within `debounceMs` (default 2500ms),
 *   retaining only the latest state snapshot.
 * - Enforces an upper `maxWaitMs` bound so continuous high-frequency streams (e.g. 2s ticks)
 *   still checkpoint periodically rather than starving indefinitely.
 * - Supports `{ immediate: true }` for explicit user actions, `flush()` for lifecycle
 *   boundaries (unmount / visibilitychange hidden / beforeunload / canvas switch), and
 *   `cancel(widgetId)` when deleting a widget so stale writes can never resurrect it.
 */
export class WidgetStatePersistenceQueue {
  private readonly writeFn: (widgetId: string, state: Record<string, unknown>) => void;
  private readonly debounceMs: number;
  private readonly maxWaitMs: number;
  private readonly now: () => number;
  private readonly pending = new Map<string, PendingWidgetStateEntry>();

  constructor(
    writeFn: (widgetId: string, state: Record<string, unknown>) => void,
    options: WidgetStatePersistenceQueueOptions = {},
  ) {
    this.writeFn = writeFn;
    this.debounceMs = Math.max(
      0,
      Math.floor(options.debounceMs ?? DEFAULT_WIDGET_STATE_PERSIST_DEBOUNCE_MS),
    );
    this.maxWaitMs = Math.max(
      0,
      Math.floor(options.maxWaitMs ?? DEFAULT_WIDGET_STATE_PERSIST_MAX_WAIT_MS),
    );
    this.now = options.now ?? (() => Date.now());
  }

  schedule(
    widgetId: string,
    nextState: Record<string, unknown>,
    options?: PersistWidgetStateOptions,
  ): void {
    if (options?.immediate || this.debounceMs <= 0) {
      this.cancel(widgetId);
      this.writeFn(widgetId, nextState);
      return;
    }

    const currentNow = this.now();
    const existing = this.pending.get(widgetId);
    const firstScheduledAt = existing ? existing.firstScheduledAt : currentNow;
    if (existing?.timer !== null && existing?.timer !== undefined) {
      globalThis.clearTimeout(existing.timer);
    }

    const delayMs =
      this.maxWaitMs > 0
        ? Math.min(this.debounceMs, Math.max(0, firstScheduledAt + this.maxWaitMs - currentNow))
        : this.debounceMs;

    if (delayMs === 0) {
      this.pending.delete(widgetId);
      this.writeFn(widgetId, nextState);
      return;
    }

    const entry: PendingWidgetStateEntry = {
      state: nextState,
      firstScheduledAt,
      timer: null,
    };
    entry.timer = globalThis.setTimeout(() => {
      this.flush(widgetId);
    }, delayMs);
    this.pending.set(widgetId, entry);
  }

  cancel(widgetId: string): boolean {
    const existing = this.pending.get(widgetId);
    if (!existing) return false;
    if (existing.timer !== null) {
      globalThis.clearTimeout(existing.timer);
    }
    this.pending.delete(widgetId);
    return true;
  }

  pruneNotIn(validWidgetIds: ReadonlySet<string>): number {
    let cancelled = 0;
    for (const widgetId of Array.from(this.pending.keys())) {
      if (!validWidgetIds.has(widgetId)) {
        if (this.cancel(widgetId)) {
          cancelled += 1;
        }
      }
    }
    return cancelled;
  }

  flush(widgetId?: string): number {
    if (widgetId !== undefined) {
      const existing = this.pending.get(widgetId);
      if (!existing) return 0;
      if (existing.timer !== null) {
        globalThis.clearTimeout(existing.timer);
      }
      this.pending.delete(widgetId);
      this.writeFn(widgetId, existing.state);
      return 1;
    }

    if (this.pending.size === 0) return 0;
    const entries = Array.from(this.pending.entries());
    this.pending.clear();
    for (const [, entry] of entries) {
      if (entry.timer !== null) {
        globalThis.clearTimeout(entry.timer);
      }
    }
    for (const [id, entry] of entries) {
      this.writeFn(id, entry.state);
    }
    return entries.length;
  }

  hasPending(widgetId: string): boolean {
    return this.pending.has(widgetId);
  }

  pendingCount(): number {
    return this.pending.size;
  }
}

export interface FlushLifecycleDocumentLike {
  visibilityState?: string;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
}

export interface FlushLifecycleWindowLike {
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
}

/**
 * Bind automatic flush triggers (`visibilitychange` -> hidden, `beforeunload`, `pagehide`)
 * and return an unmount cleanup that detaches listeners and flushes remaining pending writes.
 */
export function bindWidgetStateFlushLifecycle(
  flush: () => void,
  targets?: {
    doc?: FlushLifecycleDocumentLike | null;
    win?: FlushLifecycleWindowLike | null;
  },
): () => void {
  const doc =
    targets && 'doc' in targets
      ? targets.doc
      : typeof document !== 'undefined'
        ? document
        : null;
  const win =
    targets && 'win' in targets
      ? targets.win
      : typeof window !== 'undefined'
        ? window
        : null;

  const handleVisibilityChange = () => {
    if (doc && doc.visibilityState === 'hidden') {
      flush();
    }
  };
  const handlePageExit = () => {
    flush();
  };

  doc?.addEventListener('visibilitychange', handleVisibilityChange);
  win?.addEventListener('beforeunload', handlePageExit);
  win?.addEventListener('pagehide', handlePageExit);

  return () => {
    doc?.removeEventListener('visibilitychange', handleVisibilityChange);
    win?.removeEventListener('beforeunload', handlePageExit);
    win?.removeEventListener('pagehide', handlePageExit);
    flush();
  };
}

export interface UseWidgetStoreParams {
  desktopSettingsRef: React.MutableRefObject<DesktopSettings>;
  canvasSyncRef: React.MutableRefObject<CanvasSyncCoordinator | null>;
  demoLayoutsByCanvasRef: React.MutableRefObject<Record<string, CanvasLayoutItem[]>>;
  widgetRuntimeStore: WidgetRuntimeStore;
  coordinator: WidgetStoreCoordinatorPort;
  showToast: ShowToastFn;
}

export function useWidgetStore({
  desktopSettingsRef,
  canvasSyncRef,
  demoLayoutsByCanvasRef,
  widgetRuntimeStore,
  coordinator,
  showToast,
}: UseWidgetStoreParams) {
  const [bundles, setBundles] = useState<WidgetBundleDto[]>([]);
  const bundlesRef = useRef<WidgetBundleDto[]>([]);
  bundlesRef.current = bundles;

  const [configs, setConfigs] = useState<Record<string, Record<string, unknown>>>({});
  const configsRef = useRef<Record<string, Record<string, unknown>>>({});
  configsRef.current = configs;

  const installedWidgetIds = useMemo(
    () => new Set(bundles.map((b) => b.package.manifest.id)),
    [bundles],
  );

  const applyBundles = useCallback(
    (nextOrUpdater: WidgetBundleDto[] | ((prev: WidgetBundleDto[]) => WidgetBundleDto[])) => {
      const next =
        typeof nextOrUpdater === 'function' ? nextOrUpdater(bundlesRef.current) : nextOrUpdater;
      bundlesRef.current = next;
      setBundles(next);
      return next;
    },
    [],
  );

  const writeWidgetStateNow = useCallback(
    (widgetId: string, nextState: Record<string, unknown>) => {
      if (isTauriRuntime()) {
        void saveWidgetState({ widgetId, state: nextState }).catch(() => {});
      } else {
        persistPreviewWidgetState(widgetId, nextState);
      }
    },
    [],
  );

  const persisterRef = useRef<WidgetStatePersistenceQueue | null>(null);
  const getPersister = useCallback(() => {
    if (!persisterRef.current) {
      persisterRef.current = new WidgetStatePersistenceQueue(writeWidgetStateNow);
    }
    return persisterRef.current;
  }, [writeWidgetStateNow]);

  const persistWidgetState = useCallback<PersistWidgetStateFn>(
    (widgetId, nextState, options) => {
      getPersister().schedule(widgetId, nextState, options);
    },
    [getPersister],
  );

  const flushPendingWidgetStates = useCallback(
    (widgetId?: string) => getPersister().flush(widgetId),
    [getPersister],
  );

  const cancelPendingWidgetState = useCallback(
    (widgetId: string) => getPersister().cancel(widgetId),
    [getPersister],
  );

  useEffect(() => bindWidgetStateFlushLifecycle(flushPendingWidgetStates), [
    flushPendingWidgetStates,
  ]);

  const handleUpdateWidgetState = useCallback(
    (
      widgetId: string,
      nextState: Record<string, unknown>,
      options?: PersistWidgetStateOptions,
    ) => {
      widgetRuntimeStore.setState(widgetId, nextState);
      applyBundles((prev) =>
        prev.map((b) =>
          b.package.manifest.id === widgetId
            ? {
                ...b,
                state: { widgetId, state: nextState, updatedAt: Date.now() },
              }
            : b,
        ),
      );
      persistWidgetState(widgetId, nextState, { immediate: true, ...options });
    },
    [applyBundles, persistWidgetState, widgetRuntimeStore],
  );

  const applyHubWidgetPatch = useCallback(
    (
      widgetId: string,
      nextState: Record<string, unknown>,
      meta?: { version?: number; updatedAt?: number; title?: string },
    ): boolean => {
      const exists = bundlesRef.current.some((b) => b.package.manifest.id === widgetId);
      if (!exists) return false;
      widgetRuntimeStore.setState(widgetId, nextState);
      const nextTitle =
        typeof meta?.title === 'string' && meta.title.trim().length > 0
          ? meta.title.trim()
          : typeof nextState.title === 'string' && nextState.title.trim().length > 0
            ? nextState.title.trim()
            : undefined;
      applyBundles((prev) =>
        prev.map((b) => {
          if (b.package.manifest.id !== widgetId) return b;
          const prevArtifact = b.package.manifest.artifact;
          const nextVersion =
            typeof meta?.version === 'number' && Number.isFinite(meta.version) && meta.version > 0
              ? meta.version
              : prevArtifact?.version;
          const versionChanged =
            Boolean(prevArtifact) && nextVersion !== undefined && nextVersion !== prevArtifact?.version;
          const titleChanged = Boolean(nextTitle) && nextTitle !== b.package.manifest.name;
          const nextManifest =
            versionChanged || titleChanged
              ? {
                  ...b.package.manifest,
                  name: nextTitle ?? b.package.manifest.name,
                  version:
                    nextVersion !== undefined ? `0.${nextVersion}.0` : b.package.manifest.version,
                  artifact:
                    prevArtifact && nextVersion !== undefined
                      ? { ...prevArtifact, version: nextVersion }
                      : prevArtifact,
                }
              : b.package.manifest;
          return {
            ...b,
            package:
              nextManifest === b.package.manifest
                ? b.package
                : { ...b.package, manifest: nextManifest },
            state: {
              widgetId,
              state: nextState,
              updatedAt:
                typeof meta?.updatedAt === 'number' && Number.isFinite(meta.updatedAt)
                  ? meta.updatedAt
                  : Date.now(),
            },
          };
        }),
      );
      return true;
    },
    [applyBundles, widgetRuntimeStore],
  );

  const loadWidgets = useCallback(
    async (canvasId?: string) => {
      const sync = canvasSyncRef.current;
      const { seq: reqSeq, targetCanvasId } = sync
        ? sync.beginLoadWidgets(canvasId)
        : { seq: 0, targetCanvasId: canvasId ?? desktopSettingsRef.current.activeCanvasId ?? 'default' };

      if (!isTauriRuntime()) {
        const previewList = resolvePreviewBundlesForCanvas(
          bundlesRef.current,
          demoLayoutsByCanvasRef.current,
          targetCanvasId,
        );
        if (sync && !sync.shouldApplyWidgetsResult(reqSeq, targetCanvasId)) {
          return;
        }
        const { states: nextStates, configs: nextConfigs } =
          extractBundleStatesAndConfigs(previewList);
        applyBundles(previewList);
        setConfigs(nextConfigs);
        configsRef.current = nextConfigs;
        widgetRuntimeStore.mergeStates(nextStates);
        coordinator.emit('widgetsLoaded', { canvasId: targetCanvasId });

        const seeds = buildPreviewSeedEvents();
        const seedInitialStates = buildPreviewSeedInitialStates();
        for (const b of previewList) {
          const id = b.package.manifest.id;
          const seedEvent = seeds[id];
          if (!seedEvent) continue;
          if (!coordinator.getLastWidgetEvent(id)) {
            coordinator.setLastWidgetEvent(id, seedEvent);
          }
          if (!b.state?.state && b.package.logicJs) {
            const resolvedCfg = nextConfigs[id] ?? {};
            const initialState = seedInitialStates[id] ?? {};
            void runLogicInSandbox(b.package.logicJs, seedEvent, initialState, resolvedCfg, {
              locale: getCurrentLocale(),
            })
              .then((nextState) => {
                widgetRuntimeStore.setState(id, nextState);
                persistPreviewWidgetState(id, nextState);
              })
              .catch(() => {});
          }
        }
        return;
      }

      try {
        const list = await listWidgetsWithState(targetCanvasId);
        if (sync && !sync.shouldApplyWidgetsResult(reqSeq, targetCanvasId)) {
          return;
        }
        getPersister().pruneNotIn(new Set(list.map((b) => b.package.manifest.id)));
        applyBundles(list);
        const { states: nextStates, configs: nextConfigs } = extractBundleStatesAndConfigs(list);
        setConfigs(nextConfigs);
        configsRef.current = nextConfigs;
        widgetRuntimeStore.mergeStates(nextStates);
        coordinator.emit('widgetsLoaded', { canvasId: targetCanvasId });

        const missingStateBundles = list.filter((b) => {
          const id = b.package.manifest.id;
          return (
            !nextStates[id] &&
            !widgetRuntimeStore.getState(id) &&
            (b.package.manifest.topics?.length ?? 0) > 0
          );
        });
        if (missingStateBundles.length > 0) {
          const replayMap = new Map<string, BusEvent>();
          const missingTopics = new Set<string>();
          for (const b of missingStateBundles) {
            for (const topic of b.package.manifest.topics ?? []) {
              const cached = coordinator.getRecentTopicEvent(topic);
              if (cached) {
                replayMap.set(topic, cached);
              } else {
                missingTopics.add(topic);
              }
            }
          }
          if (missingTopics.size > 0) {
            try {
              const fetched = await getRecentTopicEvents(Array.from(missingTopics));
              for (const evt of fetched) {
                coordinator.setRecentTopicEvent(evt.topic, evt);
                const prev = replayMap.get(evt.topic);
                if (!prev || evt.ts >= prev.ts) {
                  replayMap.set(evt.topic, evt);
                }
              }
            } catch {
              // Ignore if backend sample replay is unavailable
            }
          }
          if (sync && !sync.shouldApplyWidgetsResult(reqSeq, targetCanvasId)) {
            return;
          }
          const freshBundles = missingStateBundles.filter(
            (b) => !widgetRuntimeStore.getState(b.package.manifest.id),
          );
          if (replayMap.size > 0 && freshBundles.length > 0) {
            await coordinator.dispatchEventsToWidgets(
              Array.from(replayMap.values()),
              freshBundles,
              true,
            );
          }
        }
      } catch (err) {
        if (!sync || sync.shouldApplyWidgetsResult(reqSeq, targetCanvasId)) {
          showToast(getDictionary().toasts.loadCardsFailed, 'error', { details: err });
        }
      }
    },
    [
      applyBundles,
      canvasSyncRef,
      coordinator,
      demoLayoutsByCanvasRef,
      desktopSettingsRef,
      getPersister,
      showToast,
      widgetRuntimeStore,
    ],
  );

  return {
    bundles,
    bundlesRef,
    applyBundles,
    installedWidgetIds,
    widgetRuntimeStore,
    configs,
    configsRef,
    setConfigs,
    persistWidgetState,
    flushPendingWidgetStates,
    cancelPendingWidgetState,
    handleUpdateWidgetState,
    applyHubWidgetPatch,
    loadWidgets,
  };
}
