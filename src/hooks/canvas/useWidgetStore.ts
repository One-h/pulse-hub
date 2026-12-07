import { useCallback, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { CanvasSyncCoordinator } from '../../canvas-runtime/canvasSync';
import { runLogicInSandbox } from '../../canvas-runtime/WorkerHost';
import type {
  BusEvent,
  CanvasLayoutItem,
  DesktopSettings,
  WidgetBundleDto,
} from '../../generated/protocol';
import { getCurrentLocale, getDictionary } from '../../i18n';
import { isTauriRuntime } from '../useDesktopSettings';
import type { ShowToastFn } from '../useToast';
import {
  buildPreviewSeedEvents,
  buildPreviewSeedInitialStates,
  extractBundleStatesAndConfigs,
  persistPreviewWidgetState,
  resolvePreviewBundlesForCanvas,
} from './canvasPreviewStorage';

export interface UseWidgetStoreParams {
  desktopSettingsRef: React.MutableRefObject<DesktopSettings>;
  canvasSyncRef: React.MutableRefObject<CanvasSyncCoordinator | null>;
  demoLayoutsByCanvasRef: React.MutableRefObject<Record<string, CanvasLayoutItem[]>>;
  dispatchEventsRef: React.MutableRefObject<
    (events: BusEvent[], targetBundles: WidgetBundleDto[], persistInTauri: boolean) => Promise<void>
  >;
  lastEventsRef: React.MutableRefObject<Record<string, BusEvent>>;
  recentTopicEventsRef: React.MutableRefObject<Record<string, BusEvent>>;
  showToast: ShowToastFn;
}

export function useWidgetStore({
  desktopSettingsRef,
  canvasSyncRef,
  demoLayoutsByCanvasRef,
  dispatchEventsRef,
  lastEventsRef,
  recentTopicEventsRef,
  showToast,
}: UseWidgetStoreParams) {
  const [bundles, setBundles] = useState<WidgetBundleDto[]>([]);
  const bundlesRef = useRef<WidgetBundleDto[]>([]);
  bundlesRef.current = bundles;

  const [states, setStates] = useState<Record<string, Record<string, unknown>>>({});
  const statesRef = useRef<Record<string, Record<string, unknown>>>({});
  statesRef.current = states;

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

  const persistWidgetState = useCallback(
    (widgetId: string, nextState: Record<string, unknown>) => {
      if (isTauriRuntime()) {
        void invoke('save_widget_state', { widgetId, state: nextState }).catch(() => {});
      } else {
        persistPreviewWidgetState(widgetId, nextState);
      }
    },
    [],
  );

  const handleUpdateWidgetState = useCallback(
    (widgetId: string, nextState: Record<string, unknown>) => {
      statesRef.current = { ...statesRef.current, [widgetId]: nextState };
      setStates((prev) => ({ ...prev, [widgetId]: nextState }));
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
      persistWidgetState(widgetId, nextState);
    },
    [applyBundles, persistWidgetState],
  );

  const loadWidgets = useCallback(
    async (canvasId?: string) => {
      const sync = canvasSyncRef.current;
      const { seq: reqSeq, targetCanvasId } = sync
        ? sync.beginLoadWidgets(canvasId)
        : { seq: 0, targetCanvasId: canvasId ?? desktopSettingsRef.current.activeCanvasId };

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
        setStates((prev) => ({ ...nextStates, ...prev }));

        const seeds = buildPreviewSeedEvents();
        const seedInitialStates = buildPreviewSeedInitialStates();
        for (const b of previewList) {
          const id = b.package.manifest.id;
          const seedEvent = seeds[id];
          if (!seedEvent) continue;
          if (!lastEventsRef.current[id]) {
            lastEventsRef.current[id] = seedEvent;
          }
          if (!b.state?.state && b.package.logicJs) {
            const resolvedCfg = nextConfigs[id] ?? {};
            const initialState = seedInitialStates[id] ?? {};
            void runLogicInSandbox(b.package.logicJs, seedEvent, initialState, resolvedCfg, {
              locale: getCurrentLocale(),
            })
              .then((nextState) => {
                setStates((prev) => ({ ...prev, [id]: nextState }));
                persistPreviewWidgetState(id, nextState);
              })
              .catch(() => {});
          }
        }
        return;
      }

      try {
        const list = await invoke<WidgetBundleDto[]>('list_widgets_with_state', {
          canvasId: targetCanvasId,
        });
        if (sync && !sync.shouldApplyWidgetsResult(reqSeq, targetCanvasId)) {
          return;
        }
        applyBundles(list);
        const { states: nextStates, configs: nextConfigs } = extractBundleStatesAndConfigs(list);
        setConfigs(nextConfigs);
        configsRef.current = nextConfigs;
        setStates((prev) => ({ ...nextStates, ...prev }));

        const missingStateBundles = list.filter((b) => {
          const id = b.package.manifest.id;
          return !nextStates[id] && !statesRef.current[id] && b.package.manifest.topics.length > 0;
        });
        if (missingStateBundles.length > 0) {
          const replayMap = new Map<string, BusEvent>();
          const missingTopics = new Set<string>();
          for (const b of missingStateBundles) {
            for (const topic of b.package.manifest.topics) {
              const cached = recentTopicEventsRef.current[topic];
              if (cached) {
                replayMap.set(topic, cached);
              } else {
                missingTopics.add(topic);
              }
            }
          }
          if (missingTopics.size > 0) {
            try {
              const fetched = await invoke<BusEvent[]>('get_recent_topic_events', {
                topics: Array.from(missingTopics),
              });
              for (const evt of fetched) {
                recentTopicEventsRef.current[evt.topic] = evt;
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
            (b) => !statesRef.current[b.package.manifest.id],
          );
          if (replayMap.size > 0 && freshBundles.length > 0) {
            await dispatchEventsRef.current(Array.from(replayMap.values()), freshBundles, true);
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
      demoLayoutsByCanvasRef,
      desktopSettingsRef,
      dispatchEventsRef,
      lastEventsRef,
      recentTopicEventsRef,
      showToast,
    ],
  );

  return {
    bundles,
    bundlesRef,
    applyBundles,
    installedWidgetIds,
    states,
    statesRef,
    setStates,
    configs,
    configsRef,
    setConfigs,
    persistWidgetState,
    handleUpdateWidgetState,
    loadWidgets,
  };
}
