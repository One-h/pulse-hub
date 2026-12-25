import { getRecentTopicEvents } from '@platform/api/widgets';
import {
  HUB_SYNTHETIC_TOPICS,
  HUB_TOPICS,
  isHubTopic,
  type BusEvent,
  type CanvasLayoutItem,
  type HubBusEvent,
  type WidgetBundle,
} from '@contracts';
import type { ResolvedLocale } from '@shared/i18n';
import { toPlainRecord } from '@shared/lib/plainRecord';
import { resolveWidgetConfig } from './catalog/configSchema';
import type { PersistWidgetStateFn } from './hooks/useWidgetStore';
import type { WidgetRuntimeStore } from './model/widgetRuntimeStore';
import { runLogicInSandbox } from './sandbox/WorkerHost';

function isValidLayoutItem(raw: unknown): raw is CanvasLayoutItem {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const item = raw as Record<string, unknown>;
  return (
    typeof item.widgetId === 'string' &&
    item.widgetId.length > 0 &&
    typeof item.x === 'number' &&
    Number.isFinite(item.x) &&
    typeof item.y === 'number' &&
    Number.isFinite(item.y) &&
    typeof item.w === 'number' &&
    Number.isFinite(item.w) &&
    typeof item.h === 'number' &&
    Number.isFinite(item.h)
  );
}

export interface WidgetsSystemBusHandlerDeps {
  applyGraphPatch?: (widgetId: string, nextState: Record<string, unknown>) => boolean;
  applyWidgetPatch?: (
    widgetId: string,
    nextState: Record<string, unknown>,
    meta?: { version?: number; updatedAt?: number },
  ) => boolean;
  applyLayoutPatch?: (items: readonly CanvasLayoutItem[], canvasId?: string) => boolean;
  applyLayoutRemoval?: (widgetId: string, canvasId?: string) => boolean;
  applyAcpLayoutPatch?: (items: readonly CanvasLayoutItem[], canvasId?: string) => boolean;
  cancelPendingWidgetState?: (widgetId: string) => boolean;
  loadWidgets: (canvasId?: string) => Promise<void>;
  loadAcpSessions?: (canvasId?: string) => Promise<void>;
}

export interface WidgetsTopicBusHandlerDeps {
  getBundles: () => readonly WidgetBundle[];
  getConfigs: () => Record<string, Record<string, unknown>>;
  getLocale: () => ResolvedLocale;
  widgetRuntimeStore: WidgetRuntimeStore;
  persistWidgetState: PersistWidgetStateFn;
  emitPulseEvents: (events: readonly BusEvent[]) => void;
  setLastWidgetEvent: (widgetId: string, event: BusEvent) => void;
  setRecentTopicEvent?: (topic: string, event: BusEvent) => void;
}

export const widgetsBusHandlers = {
  [HUB_TOPICS.layoutUpdated]: async (
    event: HubBusEvent<typeof HUB_TOPICS.layoutUpdated>,
    deps: WidgetsSystemBusHandlerDeps,
  ): Promise<boolean> => {
    const payload = event.payload;
    const payloadCanvasId =
      typeof payload?.canvasId === 'string' && payload.canvasId.trim().length > 0
        ? payload.canvasId.trim()
        : undefined;

    if (payload?.removed === true) {
      const removedId = typeof payload.widgetId === 'string' ? payload.widgetId : '';
      const patchedRemoval =
        Boolean(removedId) && Boolean(deps.applyLayoutRemoval?.(removedId, payloadCanvasId));
      if (!patchedRemoval) {
        await deps.loadWidgets();
      }
      return true;
    }

    const hasItemsField = Array.isArray(payload?.items);
    const hasAcpItemsField = Array.isArray(payload?.acpItems);

    let widgetsHandled = false;
    if (hasItemsField && deps.applyLayoutPatch) {
      const rawItems = payload.items as unknown[];
      if (rawItems.every(isValidLayoutItem)) {
        widgetsHandled =
          rawItems.length === 0 ? true : deps.applyLayoutPatch(rawItems, payloadCanvasId);
      }
    } else if (!hasItemsField && hasAcpItemsField && deps.applyLayoutPatch) {
      widgetsHandled = true;
    }

    if (!widgetsHandled) {
      await deps.loadWidgets();
    }

    if (hasAcpItemsField && (payload.acpItems as unknown[]).length > 0) {
      const rawAcpItems = payload.acpItems as unknown[];
      const acpHandled =
        rawAcpItems.every(isValidLayoutItem) && deps.applyAcpLayoutPatch
          ? deps.applyAcpLayoutPatch(rawAcpItems, payloadCanvasId)
          : false;
      if (!acpHandled) {
        await deps.loadAcpSessions?.();
      }
    }
    return true;
  },
  [HUB_TOPICS.widgetDeleted]: async (
    event: HubBusEvent<typeof HUB_TOPICS.widgetDeleted>,
    deps: WidgetsSystemBusHandlerDeps,
  ): Promise<boolean> => {
    const payload = event.payload;
    const deletedId =
      typeof payload?.widgetId === 'string'
        ? payload.widgetId
        : typeof payload?.id === 'string'
          ? payload.id
          : '';
    if (deletedId) {
      deps.cancelPendingWidgetState?.(deletedId);
    }
    await deps.loadWidgets();
    return true;
  },
  [HUB_TOPICS.widgetUpdated]: async (
    event: HubBusEvent<typeof HUB_TOPICS.widgetUpdated>,
    deps: WidgetsSystemBusHandlerDeps,
  ): Promise<boolean> => {
    const payload = event.payload;
    const wid = typeof payload?.widgetId === 'string' ? payload.widgetId : '';
    const nextState =
      payload?.state && typeof payload.state === 'object' && !Array.isArray(payload.state)
        ? (payload.state as Record<string, unknown>)
        : null;
    if (payload?.patched === true && wid && nextState !== null) {
      const version =
        typeof payload.version === 'number' && Number.isFinite(payload.version)
          ? payload.version
          : undefined;
      const updatedAt =
        typeof payload.updatedAt === 'number' && Number.isFinite(payload.updatedAt)
          ? payload.updatedAt
          : undefined;
      const appliedInPlace = deps.applyWidgetPatch
        ? deps.applyWidgetPatch(wid, nextState, { version, updatedAt })
        : Boolean(deps.applyGraphPatch?.(wid, nextState));
      if (appliedInPlace) {
        return true;
      }
    }
    await deps.loadWidgets();
    return true;
  },
  recordRecentNonHubTopic: (event: BusEvent, deps: WidgetsTopicBusHandlerDeps): boolean => {
    if (!isHubTopic(event.topic)) {
      deps.setRecentTopicEvent?.(event.topic, event);
    }
    return false;
  },
  '*': (event: BusEvent, deps: WidgetsTopicBusHandlerDeps): boolean => {
    deps.emitPulseEvents([event]);

    const configs = deps.getConfigs();
    const locale = deps.getLocale();
    for (const b of deps.getBundles()) {
      const id = b.package.manifest.id;
      if (!(b.package.manifest.topics ?? []).includes(event.topic)) continue;
      if (b.layout?.visible === false) continue;
      deps.setLastWidgetEvent(id, event);

      const logicCode = b.package.logicJs;
      if (!logicCode) continue;

      const prevState = deps.widgetRuntimeStore.getState(id) ?? toPlainRecord(b.state?.state);
      const resolvedConfig = resolveWidgetConfig(b.package.manifest.configSchema, configs[id]);

      void runLogicInSandbox(logicCode, event, prevState, resolvedConfig, { locale })
        .then((nextState) => {
          deps.widgetRuntimeStore.setState(id, nextState);
          deps.persistWidgetState(id, nextState);
        })
        .catch(() => {
          // Isolated logic failure does not affect other widgets
        });
    }
    return true;
  },
} as const;

export async function replayLatestEventsForWidgets(params: {
  bundles: readonly WidgetBundle[];
  configs: Record<string, Record<string, unknown>>;
  locale: ResolvedLocale;
  widgetRuntimeStore: WidgetRuntimeStore;
  persistWidgetState?: PersistWidgetStateFn;
  setLastWidgetEvent: (widgetId: string, event: BusEvent) => void;
  setRecentTopicEvent?: (topic: string, event: BusEvent) => void;
}): Promise<void> {
  const {
    bundles,
    configs,
    locale,
    widgetRuntimeStore,
    persistWidgetState,
    setLastWidgetEvent,
    setRecentTopicEvent,
  } = params;
  const topicSet = new Set<string>();
  const targets = bundles.filter((b) => {
    const topics = b.package.manifest.topics ?? [];
    if (!b.package.logicJs || topics.length === 0) return false;
    for (const topic of topics) {
      topicSet.add(topic);
    }
    return true;
  });
  if (targets.length === 0 || topicSet.size === 0) return;

  let recentEvents: BusEvent[] = [];
  try {
    recentEvents = await getRecentTopicEvents(Array.from(topicSet));
  } catch {
    return;
  }
  if (recentEvents.length === 0) return;

  const latestByTopic = new Map<string, BusEvent>();
  for (const evt of recentEvents) {
    setRecentTopicEvent?.(evt.topic, evt);
    const prev = latestByTopic.get(evt.topic);
    if (!prev || evt.ts >= prev.ts) {
      latestByTopic.set(evt.topic, evt);
    }
  }

  await Promise.all(
    targets.map(async (b) => {
      const id = b.package.manifest.id;
      const logicCode = b.package.logicJs;
      if (!logicCode) return;
      const matchedEvents = (b.package.manifest.topics ?? [])
        .map((topic) => latestByTopic.get(topic))
        .filter((evt): evt is BusEvent => evt !== undefined)
        .sort((a, evtB) => a.ts - evtB.ts);
      if (matchedEvents.length === 0) return;

      const resolvedConfig = resolveWidgetConfig(
        b.package.manifest.configSchema,
        configs[id] ?? b.config?.config ?? null,
      );
      for (const event of matchedEvents) {
        setLastWidgetEvent(id, event);
        const prevState = widgetRuntimeStore.getState(id) ?? toPlainRecord(b.state?.state);
        try {
          const nextState = await runLogicInSandbox(logicCode, event, prevState, resolvedConfig, {
            locale,
          });
          widgetRuntimeStore.setState(id, nextState);
          persistWidgetState?.(id, nextState);
        } catch {
          // Isolated logic failure does not affect other widgets
        }
      }
    }),
  );
}

export async function refreshWidgetsForLocale(params: {
  bundles: readonly WidgetBundle[];
  configs: Record<string, Record<string, unknown>>;
  locale: ResolvedLocale;
  widgetRuntimeStore: WidgetRuntimeStore;
  persistWidgetState: PersistWidgetStateFn;
  getLastWidgetEvent: (widgetId: string) => BusEvent | undefined;
}): Promise<void> {
  const {
    bundles,
    configs,
    locale,
    widgetRuntimeStore,
    persistWidgetState,
    getLastWidgetEvent,
  } = params;
  if (bundles.length === 0) return;
  const now = Date.now();
  await Promise.all(
    bundles.map(async (b) => {
      const id = b.package.manifest.id;
      const logicCode = b.package.logicJs;
      if (!logicCode) return;
      if (
        b.package.manifest.artifact &&
        (b.package.manifest.topics?.length ?? 0) === 0 &&
        (b.package.manifest.sources?.length ?? 0) === 0
      ) {
        return;
      }
      const prevState = widgetRuntimeStore.getState(id) ?? toPlainRecord(b.state?.state);
      const resolvedConfig = resolveWidgetConfig(
        b.package.manifest.configSchema,
        configs[id] ?? b.config?.config ?? null,
      );
      const prevEvent = getLastWidgetEvent(id);
      let fallbackEvent: BusEvent | undefined;
      if (!prevEvent && (b.package.manifest.topics?.length ?? 0) > 0) {
        try {
          const recent = await getRecentTopicEvents(b.package.manifest.topics ?? []);
          fallbackEvent = recent[0];
        } catch {
          // Ignore replay unavailability
        }
      }
      const eventToRun: BusEvent = prevEvent
        ? { ...prevEvent, ts: now, source: 'ui:locale' }
        : fallbackEvent
          ? { ...fallbackEvent, ts: now, source: 'ui:locale' }
          : {
              topic: (b.package.manifest.topics ?? [])[0] ?? HUB_SYNTHETIC_TOPICS.localeChanged,
              payload: prevState,
              ts: now,
              source: 'ui:locale',
            };
      try {
        const nextState = await runLogicInSandbox(
          logicCode,
          eventToRun,
          prevState,
          resolvedConfig,
          { locale },
        );
        widgetRuntimeStore.setState(id, nextState);
        persistWidgetState(id, nextState);
      } catch {
        // Localized refresh errors are non-fatal
      }
    }),
  );
}
