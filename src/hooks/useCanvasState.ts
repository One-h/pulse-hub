import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  computeUnifiedAutoLayout,
  type AutoLayoutStrategy,
  isEligibleAcpAutoLayoutCard,
} from '../canvas-runtime/AutoLayout';
import {
  buildPreviewSeedEvents,
  buildPreviewSeedInitialStates,
  executePreviewAction,
  loadPreviewAiReadOverrides,
  loadPreviewBundles,
  loadPreviewLayoutsByCanvas,
  loadPreviewSecretKeys,
  loadPreviewViewportsByCanvas,
  removePreviewViewport,
  savePreviewCanvases,
  savePreviewConfig,
  savePreviewLayout,
  savePreviewLayoutsByCanvas,
  savePreviewSecretKeyName,
  savePreviewState,
  savePreviewViewport,
  savePreviewWidgetAiRead,
} from '../canvas-runtime/browserPreview';
import {
  type CanvasSyncCoordinator,
  clearStaleCanvasLayouts,
  createUniquePreviewCanvasId,
  isLayoutVisibleOnCanvas,
  projectBundlesForCanvas,
  removeWidgetFromAllCanvases,
  removeWidgetFromCanvasLayoutMap,
  upsertCanvasLayoutMap,
} from '../canvas-runtime/canvasSync';
import {
  computeAcpCardRenderedBox,
  computeRenderedBox,
  getVisibleBarActions,
} from '../canvas-runtime/cardGeometry';
import {
  actionRequiresConfirm,
  resolveActionKind,
} from '../canvas-runtime/aiActionRuntime';
import {
  evaluateWidgetConfigReadiness,
  resolveWidgetConfig,
} from '../canvas-runtime/configSchema';
import {
  computeCenterOnBoxViewport,
  computeFitToViewViewport,
  DEFAULT_FIT_BOTTOM_INSET_PX,
  DEFAULT_FIT_TOP_INSET_PX,
  DEFAULT_VIEWPORT,
  sanitizeViewportState,
  type ViewportState,
} from '../canvas-runtime/Viewport';
import { runLogicInSandbox } from '../canvas-runtime/WorkerHost';
import {
  getCurrentLocale,
  getDictionary,
  resolveCanvasDisplayName,
  resolveWidgetActionLabel,
  resolveWidgetName,
} from '../i18n';
import type { PendingActionConfirm } from '../components/ActionConfirmModal';
import type {
  AcpSessionCardRecord,
  ActionExecutionOutcome,
  ActionExecutionResult,
  ActionSpec,
  AutoLayoutCanvasResult,
  BusEvent,
  CanvasInfo,
  CanvasLayoutItem,
  CanvasViewport,
  DesktopSettings,
  RenderedBox,
  WidgetBundleDto,
  WidgetPackage,
} from '../generated/protocol';
import type { DesktopStateDto } from '../theme/desktopConfig';
import { computeNextWidgetLayout } from '../widgets/builtinCatalog';
import { buildSampleEventsForWidget } from '../widgets/previewRuntime';
import type { ShowToastFn } from './useToast';
import type { RequestConfirmFn } from './useConfirmDialog';
import { isTauriRuntime } from './useDesktopSettings';

function formatActionResponseSummary(response: unknown): string {
  if (response == null || response === '') return '';
  if (typeof response === 'string') {
    const trimmed = response.trim();
    return trimmed ? ` · ${trimmed.slice(0, 60)}` : '';
  }
  if (typeof response === 'object' && !Array.isArray(response)) {
    const rec = response as Record<string, unknown>;
    if (typeof rec.message === 'string' && rec.message.trim()) {
      return ` · ${rec.message.trim().slice(0, 60)}`;
    }
    if (typeof rec.status === 'string' && rec.status.trim()) {
      return ` · ${rec.status.trim()}`;
    }
  }
  return '';
}

export interface UseCanvasStateParams {
  initialCanvases: CanvasInfo[];
  desktopSettingsRef: React.MutableRefObject<DesktopSettings>;
  canvasSyncRef: React.MutableRefObject<CanvasSyncCoordinator | null>;
  applyDesktopSettings: (
    nextOrUpdater: DesktopSettings | ((prev: DesktopSettings) => DesktopSettings),
  ) => DesktopSettings;
  commitDesktopSettingsState: (next: DesktopSettings, prevCanvasId: string) => void;
  refreshDesktopState: () => Promise<DesktopStateDto | undefined>;
  onActiveCanvasChangeRef: React.MutableRefObject<((nextCanvasId: string) => void) | null>;
  dispatchEventsRef: React.MutableRefObject<
    (events: BusEvent[], targetBundles: WidgetBundleDto[], persistInTauri: boolean) => Promise<void>
  >;
  lastEventsRef: React.MutableRefObject<Record<string, BusEvent>>;
  recentTopicEventsRef: React.MutableRefObject<Record<string, BusEvent>>;
  onExecuteAiActionRef?: React.MutableRefObject<
    (
      bundle: WidgetBundleDto,
      action: ActionSpec,
      confirmed: boolean,
      payload?: Record<string, unknown>,
    ) => Promise<void>
  >;
  acpSessionsRef?: React.MutableRefObject<readonly AcpSessionCardRecord[]>;
  onApplyAcpLayoutsRef?: React.MutableRefObject<
    ((items: CanvasLayoutItem[], persist: boolean) => void) | null
  >;
  onCanvasDeletedRef?: React.MutableRefObject<((canvasId: string) => void) | null>;
  requestConfirm: RequestConfirmFn;
  showToast: ShowToastFn;
}

export function useCanvasState({
  initialCanvases,
  desktopSettingsRef,
  canvasSyncRef,
  applyDesktopSettings,
  commitDesktopSettingsState,
  refreshDesktopState,
  onActiveCanvasChangeRef,
  dispatchEventsRef,
  lastEventsRef,
  recentTopicEventsRef,
  onExecuteAiActionRef,
  acpSessionsRef,
  onApplyAcpLayoutsRef,
  onCanvasDeletedRef,
  requestConfirm,
  showToast,
}: UseCanvasStateParams) {
  const [canvases, setCanvases] = useState<CanvasInfo[]>(initialCanvases);
  const canvasesRef = useRef<CanvasInfo[]>(canvases);

  const demoLayoutsByCanvasRef = useRef<Record<string, CanvasLayoutItem[]>>(
    isTauriRuntime() ? {} : loadPreviewLayoutsByCanvas(),
  );
  const viewportsByCanvasRef = useRef<Record<string, ViewportState>>(
    isTauriRuntime() ? {} : loadPreviewViewportsByCanvas(),
  );
  const [viewport, setViewportState] = useState<ViewportState>(() => {
    const initialCid = desktopSettingsRef.current.activeCanvasId;
    return viewportsByCanvasRef.current[initialCid]
      ? { ...viewportsByCanvasRef.current[initialCid] }
      : { ...DEFAULT_VIEWPORT };
  });
  const viewportRef = useRef<ViewportState>(viewport);
  const [viewportAnimating, setViewportAnimating] = useState(false);
  const viewportAnimTimerRef = useRef<number | null>(null);
  const viewportPersistTimerRef = useRef<number | null>(null);
  const pendingTauriViewportRef = useRef<{ canvasId: string; viewport: ViewportState } | null>(null);

  const clearViewportAnimation = useCallback(() => {
    if (viewportAnimTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(viewportAnimTimerRef.current);
      viewportAnimTimerRef.current = null;
    }
    setViewportAnimating(false);
  }, []);

  const triggerViewportAnimation = useCallback(() => {
    if (typeof window === 'undefined') return;
    if (viewportAnimTimerRef.current !== null) {
      window.clearTimeout(viewportAnimTimerRef.current);
    }
    setViewportAnimating(true);
    viewportAnimTimerRef.current = window.setTimeout(() => {
      viewportAnimTimerRef.current = null;
      setViewportAnimating(false);
    }, 250);
  }, []);

  const flushPendingViewportSave = useCallback(() => {
    if (viewportPersistTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(viewportPersistTimerRef.current);
      viewportPersistTimerRef.current = null;
    }
    const pending = pendingTauriViewportRef.current;
    if (pending && isTauriRuntime()) {
      pendingTauriViewportRef.current = null;
      void invoke<CanvasViewport>('save_canvas_viewport', {
        canvasId: pending.canvasId,
        viewport: pending.viewport,
      }).catch(() => undefined);
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleUnload = () => {
      flushPendingViewportSave();
    };
    window.addEventListener('beforeunload', handleUnload);
    window.addEventListener('pagehide', handleUnload);
    return () => {
      window.removeEventListener('beforeunload', handleUnload);
      window.removeEventListener('pagehide', handleUnload);
      if (viewportAnimTimerRef.current !== null) {
        window.clearTimeout(viewportAnimTimerRef.current);
        viewportAnimTimerRef.current = null;
      }
      flushPendingViewportSave();
    };
  }, [flushPendingViewportSave]);

  const persistViewportForCanvas = useCallback(
    (cid: string, nextViewport: ViewportState, immediate = false) => {
      const sanitized = sanitizeViewportState(nextViewport);
      viewportsByCanvasRef.current = {
        ...viewportsByCanvasRef.current,
        [cid]: sanitized,
      };
      if (!isTauriRuntime()) {
        savePreviewViewport(cid, sanitized);
        return;
      }
      if (viewportPersistTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(viewportPersistTimerRef.current);
        viewportPersistTimerRef.current = null;
      }
      if (immediate || typeof window === 'undefined') {
        pendingTauriViewportRef.current = null;
        void invoke<CanvasViewport>('save_canvas_viewport', {
          canvasId: cid,
          viewport: sanitized,
        }).catch(() => undefined);
        return;
      }
      pendingTauriViewportRef.current = { canvasId: cid, viewport: sanitized };
      viewportPersistTimerRef.current = window.setTimeout(() => {
        viewportPersistTimerRef.current = null;
        flushPendingViewportSave();
      }, 180);
    },
    [flushPendingViewportSave],
  );

  const setViewport = useCallback(
    (nextOrUpdater: React.SetStateAction<ViewportState>) => {
      clearViewportAnimation();
      const rawNext =
        typeof nextOrUpdater === 'function' ? nextOrUpdater(viewportRef.current) : nextOrUpdater;
      const sanitized = sanitizeViewportState(rawNext);
      viewportRef.current = sanitized;
      setViewportState(sanitized);
      persistViewportForCanvas(desktopSettingsRef.current.activeCanvasId, sanitized, false);
    },
    [clearViewportAnimation, desktopSettingsRef, persistViewportForCanvas],
  );

  const hydrateCanvasViewports = useCallback(
    (saved: Record<string, CanvasViewport>, targetCanvasId?: string) => {
      const normalized: Record<string, ViewportState> = {};
      for (const [cid, vp] of Object.entries(saved)) {
        const cleanId = cid.trim();
        if (!cleanId) continue;
        normalized[cleanId] = sanitizeViewportState(vp);
      }
      viewportsByCanvasRef.current = normalized;
      const cid = targetCanvasId ?? desktopSettingsRef.current.activeCanvasId;
      const next = normalized[cid] ? { ...normalized[cid] } : { ...DEFAULT_VIEWPORT };
      viewportRef.current = next;
      setViewportState(next);
    },
    [desktopSettingsRef],
  );

  const handleEdgeAdaptViewportSync = useCallback(
    (isEdgeAdapted: boolean) => {
      clearViewportAnimation();
      if (isEdgeAdapted) {
        const zero = { ...DEFAULT_VIEWPORT };
        viewportRef.current = zero;
        setViewportState(zero);
        return;
      }
      const cid = desktopSettingsRef.current.activeCanvasId;
      const restored = viewportsByCanvasRef.current[cid]
        ? { ...viewportsByCanvasRef.current[cid] }
        : { ...DEFAULT_VIEWPORT };
      viewportRef.current = restored;
      setViewportState(restored);
    },
    [clearViewportAnimation, desktopSettingsRef],
  );

  const handleResetViewport = useCallback(() => {
    triggerViewportAnimation();
    const zero = { ...DEFAULT_VIEWPORT };
    viewportRef.current = zero;
    setViewportState(zero);
    persistViewportForCanvas(desktopSettingsRef.current.activeCanvasId, zero, true);
  }, [desktopSettingsRef, persistViewportForCanvas, triggerViewportAnimation]);

  const measureViewportSafeMetrics = useCallback(
    (container?: {
      width?: number;
      height?: number;
      topInset?: number;
      bottomInset?: number;
    }) => {
      const rootRect =
        typeof document !== 'undefined'
          ? document.querySelector('.hybrid-canvas-root')?.getBoundingClientRect()
          : undefined;
      const measuredW =
        container?.width ??
        (rootRect && rootRect.width > 0
          ? rootRect.width
          : typeof window !== 'undefined'
            ? window.innerWidth
            : 1280);
      const measuredH =
        container?.height ??
        (rootRect && rootRect.height > 0
          ? rootRect.height
          : typeof window !== 'undefined'
            ? window.innerHeight
            : 800);

      let topInset = container?.topInset ?? DEFAULT_FIT_TOP_INSET_PX;
      let bottomInset = container?.bottomInset ?? DEFAULT_FIT_BOTTOM_INSET_PX;
      if (typeof document !== 'undefined') {
        if (container?.topInset === undefined) {
          const hudRect = document.querySelector('.hud-dock')?.getBoundingClientRect();
          if (hudRect && hudRect.height > 0) {
            topInset = Math.max(DEFAULT_FIT_TOP_INSET_PX, Math.ceil(hudRect.bottom + 8));
          }
        }
        if (container?.bottomInset === undefined) {
          const bottomRect = document.querySelector('.bottom-dock')?.getBoundingClientRect();
          if (bottomRect && bottomRect.height > 0) {
            bottomInset = Math.max(
              DEFAULT_FIT_BOTTOM_INSET_PX,
              Math.ceil(measuredH - bottomRect.top + 8),
            );
          }
        }
      }
      return { width: measuredW, height: measuredH, topInset, bottomInset };
    },
    [],
  );

  const applyAnimatedViewport = useCallback(
    (next: ViewportState, canvasId?: string) => {
      const cid = canvasId ?? desktopSettingsRef.current.activeCanvasId;
      triggerViewportAnimation();
      viewportRef.current = next;
      setViewportState(next);
      persistViewportForCanvas(cid, next, true);
    },
    [desktopSettingsRef, persistViewportForCanvas, triggerViewportAnimation],
  );

  const handleFitToView = useCallback(
    (container?: {
      width?: number;
      height?: number;
      topInset?: number;
      bottomInset?: number;
    }) => {
      const cid = desktopSettingsRef.current.activeCanvasId;
      const boxes: RenderedBox[] = [];
      for (const b of bundlesRef.current) {
        if (b.layout && isLayoutVisibleOnCanvas(b.layout, cid) && !b.layout.pinned) {
          boxes.push(computeRenderedBox(b.layout, b.package));
        }
      }
      for (const session of acpSessionsRef?.current ?? []) {
        if (isEligibleAcpAutoLayoutCard(session, cid)) {
          boxes.push(computeAcpCardRenderedBox(session));
        }
      }

      const { width, height, topInset, bottomInset } = measureViewportSafeMetrics(container);
      const next =
        computeFitToViewViewport(boxes, { width, height }, { topInset, bottomInset }) ?? {
          ...DEFAULT_VIEWPORT,
        };
      applyAnimatedViewport(next, cid);
    },
    [acpSessionsRef, applyAnimatedViewport, desktopSettingsRef, measureViewportSafeMetrics],
  );

  const handleCenterOnBox = useCallback(
    (
      box: RenderedBox,
      container?: {
        width?: number;
        height?: number;
        topInset?: number;
        bottomInset?: number;
      },
      canvasId?: string,
    ) => {
      const cid = canvasId ?? desktopSettingsRef.current.activeCanvasId;
      const { width, height, topInset, bottomInset } = measureViewportSafeMetrics(container);
      const baseViewport =
        viewportsByCanvasRef.current[cid] ?? viewportRef.current ?? DEFAULT_VIEWPORT;
      const next = computeCenterOnBoxViewport(
        box,
        { width, height },
        baseViewport,
        { topInset, bottomInset },
      );
      applyAnimatedViewport(next, cid);
    },
    [applyAnimatedViewport, desktopSettingsRef, measureViewportSafeMetrics],
  );

  const handleFitBoxesToView = useCallback(
    (
      boxes: readonly RenderedBox[],
      container?: {
        width?: number;
        height?: number;
        topInset?: number;
        bottomInset?: number;
      },
      canvasId?: string,
    ) => {
      if (boxes.length === 0) return;
      const cid = canvasId ?? desktopSettingsRef.current.activeCanvasId;
      const { width, height, topInset, bottomInset } = measureViewportSafeMetrics(container);
      const next =
        computeFitToViewViewport([...boxes], { width, height }, { topInset, bottomInset }) ??
        computeCenterOnBoxViewport(boxes[0], { width, height }, viewportRef.current, {
          topInset,
          bottomInset,
        });
      applyAnimatedViewport(next, cid);
    },
    [applyAnimatedViewport, desktopSettingsRef, measureViewportSafeMetrics],
  );
  const [marqueeMode, setMarqueeMode] = useState(false);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [selectedCount, setSelectedCount] = useState(0);

  const [bundles, setBundles] = useState<WidgetBundleDto[]>([]);
  const bundlesRef = useRef<WidgetBundleDto[]>([]);
  bundlesRef.current = bundles;

  const [states, setStates] = useState<Record<string, Record<string, unknown>>>({});
  const statesRef = useRef<Record<string, Record<string, unknown>>>({});
  statesRef.current = states;

  const [configs, setConfigs] = useState<Record<string, Record<string, unknown>>>({});
  const configsRef = useRef<Record<string, Record<string, unknown>>>({});
  configsRef.current = configs;

  const [secretKeys, setSecretKeys] = useState<string[]>(() =>
    isTauriRuntime() ? [] : loadPreviewSecretKeys(),
  );
  const secretKeySet = useMemo(() => new Set(secretKeys), [secretKeys]);
  const secretKeySetRef = useRef<Set<string>>(secretKeySet);
  secretKeySetRef.current = secretKeySet;

  const [galleryBusyId, setGalleryBusyId] = useState<string | null>(null);
  const installedWidgetIds = useMemo(
    () => new Set(bundles.map((b) => b.package.manifest.id)),
    [bundles],
  );

  const [configTargetId, setConfigTargetId] = useState<string | null>(null);
  const [savingConfig, setSavingConfig] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingActionConfirm | null>(null);
  const [runningActionKey, setRunningActionKey] = useState<string | null>(null);
  const [lastActionOutcome, setLastActionOutcome] = useState<ActionExecutionOutcome | null>(null);
  const actionOutcomeSeqRef = useRef(0);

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

  onActiveCanvasChangeRef.current = (nextCanvasId: string) => {
    clearViewportAnimation();
    flushPendingViewportSave();
    applyBundles((cur) =>
      isTauriRuntime()
        ? clearStaleCanvasLayouts(cur, nextCanvasId)
        : projectBundlesForCanvas(cur, demoLayoutsByCanvasRef.current, nextCanvasId),
    );
    const saved = viewportsByCanvasRef.current[nextCanvasId];
    const nextViewport = saved ? { ...saved } : { ...DEFAULT_VIEWPORT };
    viewportRef.current = nextViewport;
    setViewportState(nextViewport);
  };

  const applyCanvases = useCallback(
    (nextOrUpdater: CanvasInfo[] | ((prev: CanvasInfo[]) => CanvasInfo[])) => {
      const next =
        typeof nextOrUpdater === 'function' ? nextOrUpdater(canvasesRef.current) : nextOrUpdater;
      canvasesRef.current = next;
      setCanvases(next);
      if (!isTauriRuntime()) {
        savePreviewCanvases(next);
      }
      return next;
    },
    [],
  );

  const applyLayoutsByCanvas = useCallback(
    (
      nextOrUpdater:
        | Record<string, CanvasLayoutItem[]>
        | ((prev: Record<string, CanvasLayoutItem[]>) => Record<string, CanvasLayoutItem[]>),
    ) => {
      const next =
        typeof nextOrUpdater === 'function'
          ? nextOrUpdater(demoLayoutsByCanvasRef.current)
          : nextOrUpdater;
      demoLayoutsByCanvasRef.current = next;
      if (!isTauriRuntime()) {
        savePreviewLayoutsByCanvas(next);
      }
      return next;
    },
    [],
  );

  const persistWidgetState = useCallback(
    (widgetId: string, nextState: Record<string, unknown>) => {
      if (isTauriRuntime()) {
        void invoke('save_widget_state', { widgetId, state: nextState }).catch(() => {});
      } else {
        savePreviewState(widgetId, nextState);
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

  const refreshSecretKeys = useCallback(async () => {
    if (!isTauriRuntime()) {
      const keys = loadPreviewSecretKeys();
      setSecretKeys(keys);
      return keys;
    }
    try {
      const list = await invoke<string[]>('list_secret_keys');
      setSecretKeys(list);
      return list;
    } catch {
      return [];
    }
  }, []);

  const handleCreateSecret = useCallback(
    async (key: string, plaintext: string) => {
      const cleanKey = key.trim();
      if (!cleanKey || !plaintext.trim()) {
        throw new Error(getDictionary().toasts.secretNameValueRequired);
      }
      if (!isTauriRuntime()) {
        const next = savePreviewSecretKeyName(cleanKey);
        setSecretKeys(next);
        showToast(getDictionary().toasts.secretPreviewSaved(cleanKey), 'success');
        return;
      }
      await invoke('set_secret', { key: cleanKey, value: plaintext });
      await refreshSecretKeys();
      showToast(getDictionary().toasts.secretSaved(cleanKey), 'success');
    },
    [refreshSecretKeys, showToast],
  );

  const loadCanvases = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const sync = canvasSyncRef.current;
    const reqSeq = sync?.beginLoadCanvases() ?? 0;
    try {
      const list = await invoke<CanvasInfo[]>('list_canvases');
      if (sync && !sync.shouldApplyCanvasesResult(reqSeq)) {
        return;
      }
      applyCanvases(list);
      const fallback = sync?.resolveMissingCanvasFallback(reqSeq, list) ?? null;
      if (fallback) {
        applyDesktopSettings((prev) => ({ ...prev, activeCanvasId: fallback }));
      }
    } catch (err) {
      showToast(getDictionary().toasts.loadCanvasFailed, 'error', { details: err });
    }
  }, [applyCanvases, applyDesktopSettings, canvasSyncRef, showToast]);

  const loadWidgets = useCallback(
    async (canvasId?: string) => {
      const sync = canvasSyncRef.current;
      const { seq: reqSeq, targetCanvasId } = sync
        ? sync.beginLoadWidgets(canvasId)
        : { seq: 0, targetCanvasId: canvasId ?? desktopSettingsRef.current.activeCanvasId };

      if (!isTauriRuntime()) {
        const basePreview = loadPreviewBundles();
        const aiReadOverrides = loadPreviewAiReadOverrides();
        const baseIds = new Set(basePreview.map((b) => b.package.manifest.id));
        const extraInstalled = bundlesRef.current
          .filter((b) => !baseIds.has(b.package.manifest.id))
          .map((b) => {
            const id = b.package.manifest.id;
            const allowAiRead =
              typeof aiReadOverrides[id] === 'boolean'
                ? aiReadOverrides[id]
                : (b.allowAiRead ?? b.package.manifest.allowAiRead ?? true);
            return { ...b, allowAiRead };
          });
        const previewList = projectBundlesForCanvas(
          [...basePreview, ...extraInstalled],
          demoLayoutsByCanvasRef.current,
          targetCanvasId,
        );
        if (sync && !sync.shouldApplyWidgetsResult(reqSeq, targetCanvasId)) {
          return;
        }
        const nextStates: Record<string, Record<string, unknown>> = {};
        const nextConfigs: Record<string, Record<string, unknown>> = {};
        for (const b of previewList) {
          const id = b.package.manifest.id;
          if (b.state?.state) {
            nextStates[id] = b.state.state;
          }
          nextConfigs[id] = resolveWidgetConfig(
            b.package.manifest.configSchema,
            b.config?.config ?? null,
          );
        }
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
                savePreviewState(id, nextState);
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
        const nextStates: Record<string, Record<string, unknown>> = {};
        const nextConfigs: Record<string, Record<string, unknown>> = {};
        for (const b of list) {
          const id = b.package.manifest.id;
          if (b.state?.state) {
            nextStates[id] = b.state.state;
          }
          nextConfigs[id] = resolveWidgetConfig(
            b.package.manifest.configSchema,
            b.config?.config ?? null,
          );
        }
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
      desktopSettingsRef,
      dispatchEventsRef,
      lastEventsRef,
      recentTopicEventsRef,
      showToast,
    ],
  );

  const handleSwitchCanvas = useCallback(
    async (canvasId: string) => {
      if (!isTauriRuntime()) {
        applyDesktopSettings((prev) => ({ ...prev, activeCanvasId: canvasId }));
        const target = canvasesRef.current.find((c) => c.id === canvasId);
        const targetName = target ? resolveCanvasDisplayName(target) : canvasId;
        showToast(getDictionary().toasts.switchedCanvas(targetName));
        return;
      }

      const sync = canvasSyncRef.current;
      const prevSettings = desktopSettingsRef.current;
      const switchSeq = sync?.beginSwitchCanvas(canvasId) ?? 0;
      const optimistic: DesktopSettings = { ...prevSettings, activeCanvasId: canvasId };
      commitDesktopSettingsState(optimistic, prevSettings.activeCanvasId);

      try {
        const saved = sync
          ? await sync.enqueueSwitch(switchSeq, () =>
              invoke<DesktopSettings>('switch_canvas', { canvasId }),
            )
          : await invoke<DesktopSettings>('switch_canvas', { canvasId });

        if (!saved || (sync && !sync.commitSwitchCanvas(switchSeq, saved.activeCanvasId))) {
          return;
        }
        commitDesktopSettingsState(saved, desktopSettingsRef.current.activeCanvasId);
        await loadWidgets(saved.activeCanvasId);
        const target = canvasesRef.current.find((c) => c.id === saved.activeCanvasId);
        const targetName = target ? resolveCanvasDisplayName(target) : saved.activeCanvasId;
        showToast(getDictionary().toasts.switchedCanvas(targetName));
      } catch (err) {
        if (!sync || sync.rollbackSwitchCanvas(switchSeq, prevSettings.activeCanvasId)) {
          commitDesktopSettingsState(prevSettings, desktopSettingsRef.current.activeCanvasId);
          void loadWidgets(prevSettings.activeCanvasId);
          showToast(getDictionary().toasts.switchCanvasFailed, 'error', { details: err });
        }
      }
    },
    [
      applyDesktopSettings,
      canvasSyncRef,
      commitDesktopSettingsState,
      desktopSettingsRef,
      loadWidgets,
      showToast,
    ],
  );

  const handleCreateCanvas = useCallback(
    async (name: string) => {
      const clean = name.trim();
      if (!clean) return;
      if (!isTauriRuntime()) {
        const id = createUniquePreviewCanvasId(canvasesRef.current);
        const nextOrder =
          canvasesRef.current.reduce((max, c) => Math.max(max, c.sortOrder), 0) + 1;
        const created: CanvasInfo = { id, name: clean, sortOrder: nextOrder };
        applyCanvases((prev) => [...prev, created]);
        applyLayoutsByCanvas((prev) => ({ ...prev, [id]: [] }));
        applyDesktopSettings((prev) => ({ ...prev, activeCanvasId: id }));
        showToast(getDictionary().toasts.createdCanvas(clean), 'success');
        return;
      }

      const sync = canvasSyncRef.current;
      const createGuard = sync?.beginCreateCanvas();
      try {
        const created = await invoke<CanvasInfo>('create_canvas', { name: clean });
        applyCanvases((prev) =>
          prev.some((c) => c.id === created.id) ? prev : [...prev, created],
        );
        void loadCanvases();
        if (
          !sync ||
          !createGuard ||
          sync.shouldSwitchToCreatedCanvas(createGuard.createSeq, createGuard.switchSeqAtStart)
        ) {
          await handleSwitchCanvas(created.id);
        }
      } catch (err) {
        showToast(getDictionary().toasts.createCanvasFailed, 'error', { details: err });
      }
    },
    [
      applyCanvases,
      applyDesktopSettings,
      applyLayoutsByCanvas,
      canvasSyncRef,
      handleSwitchCanvas,
      loadCanvases,
      showToast,
    ],
  );

  const handleRenameCanvas = useCallback(
    async (canvasId: string, name: string) => {
      const clean = name.trim();
      if (!clean) return;
      if (!isTauriRuntime()) {
        applyCanvases((prev) => prev.map((c) => (c.id === canvasId ? { ...c, name: clean } : c)));
        showToast(getDictionary().toasts.renamedCanvas(clean), 'success');
        return;
      }
      try {
        await invoke('rename_canvas', { id: canvasId, name: clean });
        await loadCanvases();
        showToast(getDictionary().toasts.renamedCanvas(clean), 'success');
      } catch (err) {
        showToast(getDictionary().toasts.renameCanvasFailed, 'error', { details: err });
      }
    },
    [applyCanvases, loadCanvases, showToast],
  );

  const handleDeleteCanvas = useCallback(
    async (canvasId: string) => {
      if (canvasId === 'default') return;
      const target = canvasesRef.current.find((c) => c.id === canvasId);
      const targetName = target ? resolveCanvasDisplayName(target) : canvasId;
      const cm = getDictionary().confirmModal;

      await requestConfirm({
        title: cm.deleteCanvasTitle,
        message: cm.deleteCanvasMessage(targetName),
        detail: cm.deleteCanvasDetail,
        confirmLabel: cm.deleteCanvasConfirmBtn,
        busyLabel: cm.deleting,
        tone: 'danger',
        onConfirm: async () => {
          if (!isTauriRuntime()) {
            applyCanvases((prev) => prev.filter((c) => c.id !== canvasId));
            applyLayoutsByCanvas((prev) => {
              const next = { ...prev };
              delete next[canvasId];
              return next;
            });
            const nextViewports = { ...viewportsByCanvasRef.current };
            delete nextViewports[canvasId];
            viewportsByCanvasRef.current = nextViewports;
            removePreviewViewport(canvasId);
            onCanvasDeletedRef?.current?.(canvasId);
            applyDesktopSettings((prev) => {
              const nextActiveCanvasId =
                prev.activeCanvasId === canvasId ? 'default' : prev.activeCanvasId;
              const es = prev.edgeSummon;
              const edgeChanged =
                es.left.canvasId === canvasId ||
                es.right.canvasId === canvasId ||
                es.top.canvasId === canvasId ||
                es.bottom.canvasId === canvasId;
              if (nextActiveCanvasId === prev.activeCanvasId && !edgeChanged) {
                return prev;
              }
              return {
                ...prev,
                activeCanvasId: nextActiveCanvasId,
                edgeSummon: {
                  left:
                    es.left.canvasId === canvasId ? { ...es.left, canvasId: 'default' } : es.left,
                  right:
                    es.right.canvasId === canvasId
                      ? { ...es.right, canvasId: 'default' }
                      : es.right,
                  top: es.top.canvasId === canvasId ? { ...es.top, canvasId: 'default' } : es.top,
                  bottom:
                    es.bottom.canvasId === canvasId
                      ? { ...es.bottom, canvasId: 'default' }
                      : es.bottom,
                },
              };
            });
            showToast(getDictionary().toasts.deletedCanvas(targetName), 'success');
            return;
          }

          try {
            const deleted = await invoke<boolean>('delete_canvas', { id: canvasId });
            if (deleted) {
              const nextViewports = { ...viewportsByCanvasRef.current };
              delete nextViewports[canvasId];
              viewportsByCanvasRef.current = nextViewports;
              onCanvasDeletedRef?.current?.(canvasId);
              if (desktopSettingsRef.current.activeCanvasId === canvasId) {
                applyDesktopSettings((prev) => ({ ...prev, activeCanvasId: 'default' }));
              }
            }
            await loadCanvases();
            const dto = await refreshDesktopState();
            await loadWidgets(
              dto?.settings.activeCanvasId ?? canvasSyncRef.current?.getActiveCanvasId() ?? 'default',
            );
            if (deleted) {
              showToast(getDictionary().toasts.deletedCanvas(targetName), 'success');
            }
          } catch (err) {
            showToast(getDictionary().toasts.deleteCanvasFailed, 'error', { details: err });
          }
        },
      });
    },
    [
      applyCanvases,
      applyDesktopSettings,
      applyLayoutsByCanvas,
      canvasSyncRef,
      desktopSettingsRef,
      loadCanvases,
      loadWidgets,
      onCanvasDeletedRef,
      refreshDesktopState,
      requestConfirm,
      showToast,
    ],
  );

  const handleAddWidgetToCanvas = useCallback(
    async (widgetId: string) => {
      const cid = desktopSettingsRef.current.activeCanvasId;
      const bundle = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      if (!bundle) return;
      const placedOnCanvas = bundlesRef.current.filter((b) =>
        isLayoutVisibleOnCanvas(b.layout, cid),
      );
      const item = computeNextWidgetLayout(
        placedOnCanvas,
        widgetId,
        bundle.package.manifest.defaultSize,
        cid,
        getVisibleBarActions(bundle.package.manifest).length > 0,
        Boolean(bundle.layout?.pinned ?? bundle.package.manifest.defaultPinned),
      );
      if (!isTauriRuntime()) {
        applyLayoutsByCanvas((prev) => upsertCanvasLayoutMap(prev, item));
        applyBundles((prev) =>
          prev.map((b) => (b.package.manifest.id === widgetId ? { ...b, layout: item } : b)),
        );
        return;
      }
      applyBundles((prev) =>
        prev.map((b) => (b.package.manifest.id === widgetId ? { ...b, layout: item } : b)),
      );
      try {
        await invoke('save_layout', { item });
      } catch (err) {
        showToast(getDictionary().toasts.addCardFailed, 'error', { details: err });
      }
    },
    [applyBundles, applyLayoutsByCanvas, desktopSettingsRef, showToast],
  );

  const handleRemoveFromCanvas = useCallback(
    async (widgetId: string) => {
      const cid = desktopSettingsRef.current.activeCanvasId;
      if (!isTauriRuntime()) {
        applyLayoutsByCanvas((prev) => removeWidgetFromCanvasLayoutMap(prev, cid, widgetId));
        applyBundles((prev) =>
          prev.map((b) => (b.package.manifest.id === widgetId ? { ...b, layout: null } : b)),
        );
        showToast(getDictionary().toasts.removedCardFromCanvas);
        return;
      }
      applyBundles((prev) =>
        prev.map((b) => (b.package.manifest.id === widgetId ? { ...b, layout: null } : b)),
      );
      try {
        await invoke('remove_widget_from_canvas', { canvasId: cid, widgetId });
        showToast(getDictionary().toasts.removedCardFromCanvas);
      } catch (err) {
        showToast(getDictionary().toasts.removeCardFailed, 'error', { details: err });
      }
    },
    [applyBundles, applyLayoutsByCanvas, desktopSettingsRef, showToast],
  );

  const handleBatchLayoutChange = useCallback(
    (items: CanvasLayoutItem[], options?: { persist?: boolean }) => {
      if (items.length === 0) return;
      const currentCanvasId = desktopSettingsRef.current.activeCanvasId;
      const normalizedItems = items.map((item) => ({
        ...item,
        canvasId: item.canvasId || currentCanvasId,
      }));
      const activeItemsByWidget = new Map(
        normalizedItems
          .filter((item) => item.canvasId === currentCanvasId)
          .map((item) => [item.widgetId, item]),
      );
      if (activeItemsByWidget.size > 0) {
        applyBundles((prev) =>
          prev.map((b) => {
            const nextLayout = activeItemsByWidget.get(b.package.manifest.id);
            return nextLayout ? { ...b, layout: nextLayout } : b;
          }),
        );
      }
      if (options?.persist === false) return;
      if (!isTauriRuntime()) {
        for (const item of normalizedItems) {
          savePreviewLayout(item);
        }
        applyLayoutsByCanvas((prev) => {
          let next = prev;
          for (const item of normalizedItems) {
            next = upsertCanvasLayoutMap(next, item);
          }
          return next;
        });
        return;
      }
      void Promise.all(
        normalizedItems.map((item) => invoke('save_layout', { item }).catch(() => {})),
      );
    },
    [applyBundles, applyLayoutsByCanvas, desktopSettingsRef],
  );

  const handleLayoutChange = useCallback(
    (item: CanvasLayoutItem, options?: { persist?: boolean }) => {
      handleBatchLayoutChange([item], options);
    },
    [handleBatchLayoutChange],
  );

  const handleInstallBuiltinWidget = useCallback(
    async (pkg: WidgetPackage) => {
      const id = pkg.manifest.id;
      const cid = desktopSettingsRef.current.activeCanvasId;
      setGalleryBusyId(id);
      try {
        const placedOnCanvas = bundlesRef.current.filter((b) =>
          isLayoutVisibleOnCanvas(b.layout, cid),
        );
        const layout = computeNextWidgetLayout(
          placedOnCanvas,
          id,
          pkg.manifest.defaultSize,
          cid,
          getVisibleBarActions(pkg.manifest).length > 0,
          Boolean(pkg.manifest.defaultPinned),
        );
        if (isTauriRuntime()) {
          await invoke('install_widget_package', { package: pkg });
          await invoke('save_layout', { item: layout });
          await loadWidgets();
        } else {
          const nextBundle: WidgetBundleDto = { package: pkg, state: null, layout };
          applyBundles((prev) => [...prev.filter((b) => b.package.manifest.id !== id), nextBundle]);
          applyLayoutsByCanvas((prev) => upsertCanvasLayoutMap(prev, layout));
          const readiness = evaluateWidgetConfigReadiness(
            pkg.manifest.configSchema,
            configsRef.current[id] ?? null,
            secretKeySetRef.current,
          );
          if (readiness.ready) {
            const samples = buildSampleEventsForWidget(id, Date.now(), getCurrentLocale());
            await dispatchEventsRef.current(samples, [nextBundle], false);
          }
        }
        showToast(
          getDictionary().toasts.installedExampleCard(resolveWidgetName(pkg.manifest)),
        );
      } catch (err) {
        showToast(getDictionary().toasts.installFailed, 'error', { details: err });
      } finally {
        setGalleryBusyId(null);
      }
    },
    [applyBundles, applyLayoutsByCanvas, desktopSettingsRef, dispatchEventsRef, loadWidgets, showToast],
  );

  const handleInstallAllBuiltinWidgets = useCallback(
    async (pkgs: WidgetPackage[]) => {
      if (pkgs.length === 0) return;
      const cid = desktopSettingsRef.current.activeCanvasId;
      setGalleryBusyId('__all__');
      try {
        let workingBundles = [...bundlesRef.current];
        const addedBundles: WidgetBundleDto[] = [];

        for (const pkg of pkgs) {
          const id = pkg.manifest.id;
          const placedOnCanvas = workingBundles.filter((b) =>
            isLayoutVisibleOnCanvas(b.layout, cid),
          );
          const layout = computeNextWidgetLayout(
            placedOnCanvas,
            id,
            pkg.manifest.defaultSize,
            cid,
            getVisibleBarActions(pkg.manifest).length > 0,
            Boolean(pkg.manifest.defaultPinned),
          );
          if (isTauriRuntime()) {
            await invoke('install_widget_package', { package: pkg });
            await invoke('save_layout', { item: layout });
          }
          const bundle: WidgetBundleDto = { package: pkg, state: null, layout };
          workingBundles = [...workingBundles.filter((b) => b.package.manifest.id !== id), bundle];
          addedBundles.push(bundle);
        }

        if (isTauriRuntime()) {
          await loadWidgets();
        } else {
          applyBundles(workingBundles);
          applyLayoutsByCanvas((prev) => {
            let next = prev;
            for (const b of addedBundles) {
              if (b.layout) {
                next = upsertCanvasLayoutMap(next, b.layout);
              }
            }
            return next;
          });
          const readyBundles = addedBundles.filter((b) =>
            evaluateWidgetConfigReadiness(
              b.package.manifest.configSchema,
              configsRef.current[b.package.manifest.id] ?? null,
              secretKeySetRef.current,
            ).ready,
          );
          const samples = readyBundles.flatMap((b) =>
            buildSampleEventsForWidget(b.package.manifest.id, Date.now(), getCurrentLocale()),
          );
          await dispatchEventsRef.current(samples, readyBundles, false);
        }
        showToast(getDictionary().toasts.installedBatchCards(pkgs.length));
      } catch (err) {
        showToast(getDictionary().toasts.batchInstallFailed, 'error', { details: err });
      } finally {
        setGalleryBusyId(null);
      }
    },
    [applyBundles, applyLayoutsByCanvas, desktopSettingsRef, dispatchEventsRef, loadWidgets, showToast],
  );

  const removeWidgetCore = useCallback(
    async (widgetId: string) => {
      if (isTauriRuntime()) {
        await invoke('delete_widget', { widgetId, confirmed: true });
        await loadWidgets();
      } else {
        applyBundles((prev) => prev.filter((b) => b.package.manifest.id !== widgetId));
        applyLayoutsByCanvas((prev) => removeWidgetFromAllCanvases(prev, widgetId));
        setStates((prev) => {
          const next = { ...prev };
          delete next[widgetId];
          return next;
        });
      }
    },
    [applyBundles, applyLayoutsByCanvas, loadWidgets],
  );

  const handleAutoLayout = useCallback(
    async (strategy: AutoLayoutStrategy) => {
      const cid = desktopSettingsRef.current.activeCanvasId;
      if (isTauriRuntime()) {
        try {
          const result = await invoke<AutoLayoutCanvasResult>('auto_layout_canvas', {
            strategy,
            canvasId: cid,
          });
          if (cid === canvasSyncRef.current?.getActiveCanvasId()) {
            applyBundles((prev) =>
              prev.map((b) => {
                const match = result.widgets.find((i) => i.widgetId === b.package.manifest.id);
                return match ? { ...b, layout: match } : b;
              }),
            );
            if (result.acpSessions.length > 0) {
              onApplyAcpLayoutsRef?.current?.(result.acpSessions, false);
            }
          }
          showToast(getDictionary().toasts.arrangedLayout(strategy), 'success');
        } catch (err) {
          showToast(getDictionary().toasts.arrangeLayoutFailed, 'error', { details: err });
        }
        return;
      }

      const activeBundles = bundlesRef.current.filter((b) =>
        cid === 'default'
          ? !b.layout || isLayoutVisibleOnCanvas(b.layout, cid)
          : isLayoutVisibleOnCanvas(b.layout, cid),
      );
      const pinnedItems = activeBundles
        .map((b) => b.layout)
        .filter((l): l is CanvasLayoutItem => Boolean(l && l.pinned));
      const outcome = computeUnifiedAutoLayout(
        activeBundles,
        acpSessionsRef?.current ?? [],
        strategy,
        undefined,
        cid,
      );
      applyLayoutsByCanvas((prev) => ({ ...prev, [cid]: [...pinnedItems, ...outcome.widgets] }));
      applyBundles((prev) =>
        prev.map((b) => {
          const match = outcome.widgets.find((i) => i.widgetId === b.package.manifest.id);
          return match ? { ...b, layout: match } : b;
        }),
      );
      if (outcome.acpSessions.length > 0) {
        onApplyAcpLayoutsRef?.current?.(outcome.acpSessions, true);
      }
      showToast(getDictionary().toasts.arrangedLayout(strategy), 'success');
    },
    [
      acpSessionsRef,
      applyBundles,
      applyLayoutsByCanvas,
      canvasSyncRef,
      desktopSettingsRef,
      onApplyAcpLayoutsRef,
      showToast,
    ],
  );

  const handleSaveWidgetConfig = useCallback(
    async (widgetId: string, nextConfig: Record<string, unknown>) => {
      setSavingConfig(true);
      try {
        let updatedAt = Date.now();
        if (isTauriRuntime()) {
          const saved = await invoke<{ updatedAt: number }>('save_widget_config', {
            widgetId,
            config: nextConfig,
          });
          updatedAt = saved.updatedAt;
        } else {
          savePreviewConfig(widgetId, nextConfig);
        }

        setConfigs((prev) => {
          const next = { ...prev, [widgetId]: nextConfig };
          configsRef.current = next;
          return next;
        });
        applyBundles((prev) =>
          prev.map((b) =>
            b.package.manifest.id === widgetId
              ? { ...b, config: { widgetId, config: nextConfig, updatedAt } }
              : b,
          ),
        );

        const bundle = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
        if (bundle?.package.logicJs) {
          const currentState = statesRef.current[widgetId] ?? bundle.state?.state ?? {};
          const prevEvent = lastEventsRef.current[widgetId];
          const previewFallbackEvent = !isTauriRuntime()
            ? buildSampleEventsForWidget(widgetId, Date.now(), getCurrentLocale())[0]
            : undefined;
          const eventToRun: BusEvent = prevEvent
            ? { ...prevEvent, ts: Date.now(), source: 'ui:config' }
            : previewFallbackEvent
              ? { ...previewFallbackEvent, ts: Date.now(), source: 'ui:config' }
              : {
                  topic: bundle.package.manifest.topics[0] ?? 'hub.config.updated',
                  payload: currentState,
                  ts: Date.now(),
                  source: 'ui:config',
                };

          if (previewFallbackEvent && !prevEvent) {
            lastEventsRef.current[widgetId] = previewFallbackEvent;
          }

          const nextState = await runLogicInSandbox(
            bundle.package.logicJs,
            eventToRun,
            currentState,
            nextConfig,
            { locale: getCurrentLocale() },
          );
          statesRef.current = { ...statesRef.current, [widgetId]: nextState };
          setStates((prev) => ({ ...prev, [widgetId]: nextState }));
          persistWidgetState(widgetId, nextState);
        }

        setConfigTargetId(null);
        const widgetTitle = bundle ? resolveWidgetName(bundle.package.manifest) : widgetId;
        showToast(getDictionary().toasts.savedWidgetConfig(widgetTitle), 'success');
      } catch (err) {
        showToast(getDictionary().toasts.saveConfigFailed, 'error', { details: err });
      } finally {
        setSavingConfig(false);
      }
    },
    [applyBundles, lastEventsRef, persistWidgetState, showToast],
  );

  const handleToggleWidgetAiRead = useCallback(
    async (widgetId: string, allowAiRead: boolean) => {
      try {
        let resolved = allowAiRead;
        if (isTauriRuntime()) {
          resolved = await invoke<boolean>('set_widget_ai_readable', {
            widgetId,
            allowAiRead,
          });
        } else {
          savePreviewWidgetAiRead(widgetId, allowAiRead);
        }
        applyBundles((prev) =>
          prev.map((item) =>
            item.package.manifest.id === widgetId
              ? { ...item, allowAiRead: resolved }
              : item,
          ),
        );
        const targetBundle = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
        const name = targetBundle
          ? resolveWidgetName(targetBundle.package.manifest)
          : widgetId;
        const toasts = getDictionary().toasts;
        showToast(
          resolved ? toasts.aiReadAllowed(name) : toasts.aiReadBlocked(name),
          'success',
        );
      } catch (err) {
        showToast(
          `${getDictionary().toasts.aiReadUpdateFailed}：${err instanceof Error ? err.message : String(err)}`,
          'error',
        );
      }
    },
    [applyBundles, showToast],
  );

  const executeWidgetAction = useCallback(
    async (
      bundle: WidgetBundleDto,
      action: ActionSpec,
      confirmed: boolean,
      payload?: Record<string, unknown>,
    ) => {
      const kind = resolveActionKind(action);
      if (kind === 'ai_prompt') {
        if (onExecuteAiActionRef?.current) {
          await onExecuteAiActionRef.current(bundle, action, confirmed, payload);
        } else {
          showToast(getDictionary().toasts.aiRunnerNotReady, 'error');
        }
        return;
      }

      const widgetId = bundle.package.manifest.id;
      const actionKey = `${widgetId}:${action.id}`;
      setRunningActionKey(actionKey);
      try {
        const result: ActionExecutionResult = isTauriRuntime()
          ? await invoke<ActionExecutionResult>('execute_widget_action', {
              widgetId,
              actionId: action.id,
              confirmed,
              payload: payload ?? null,
            })
          : await executePreviewAction(bundle, action.id, confirmed, payload);

        if (!isTauriRuntime() && kind === 'bus_publish' && result.response) {
          const respRec = result.response as { event?: BusEvent };
          if (respRec.event && typeof respRec.event.topic === 'string') {
            recentTopicEventsRef.current[respRec.event.topic] = respRec.event;
            void dispatchEventsRef.current([respRec.event], bundlesRef.current, false);
          }
        }

        if (!isTauriRuntime() && kind === 'http_webhook' && action.url) {
          try {
            const parsedUrl = new URL(action.url);
            const pushMatch = /^\/api\/v1\/push\/([^/]+)$/.exec(parsedUrl.pathname);
            if (
              pushMatch &&
              (parsedUrl.hostname === '127.0.0.1' || parsedUrl.hostname === 'localhost')
            ) {
              const topic = decodeURIComponent(pushMatch[1]);
              await dispatchEventsRef.current(
                [
                  {
                    topic,
                    payload: action.body ?? result.response ?? {},
                    ts: Date.now(),
                    source: `widget:${widgetId}`,
                  },
                ],
                bundlesRef.current,
                false,
              );
            }
          } catch {
            // Ignore malformed action URLs
          }
        }

        const summary = formatActionResponseSummary(result.response);
        actionOutcomeSeqRef.current += 1;
        setLastActionOutcome({
          seq: actionOutcomeSeqRef.current,
          widgetId,
          actionId: action.id,
          ok: true,
          status: result.status,
          response: result.response,
        });
        const actionLabel = resolveWidgetActionLabel(bundle.package.manifest, action);
        if (kind === 'bus_publish') {
          showToast(getDictionary().toasts.publishedToBus(actionLabel), 'success');
        } else {
          showToast(getDictionary().toasts.actionSucceeded(actionLabel, summary), 'success');
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        const actionLabel = resolveWidgetActionLabel(bundle.package.manifest, action);
        actionOutcomeSeqRef.current += 1;
        setLastActionOutcome({
          seq: actionOutcomeSeqRef.current,
          widgetId,
          actionId: action.id,
          ok: false,
          error: errMsg,
        });
        showToast(getDictionary().toasts.actionFailed(actionLabel), 'error', { details: errMsg });
      } finally {
        setRunningActionKey((cur) => (cur === actionKey ? null : cur));
        setPendingAction(null);
      }
    },
    [dispatchEventsRef, onExecuteAiActionRef, recentTopicEventsRef, showToast],
  );

  const handleTriggerAction = useCallback(
    (bundle: WidgetBundleDto, action: ActionSpec, payload?: Record<string, unknown>) => {
      if (actionRequiresConfirm(action)) {
        setPendingAction({ bundle, action, payload });
        return;
      }
      void executeWidgetAction(bundle, action, false, payload);
    },
    [executeWidgetAction],
  );

  const handleTriggerActionById = useCallback(
    (
      widgetId: string,
      actionId: string,
      payload?: Record<string, unknown>,
    ): { ok: boolean; error?: string } => {
      const bundle = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      if (!bundle) {
        return { ok: false, error: `widget '${widgetId}' not found` };
      }
      const action = bundle.package.manifest.actions.find((a) => a.id === actionId);
      if (!action) {
        return { ok: false, error: `action '${actionId}' is not declared in manifest.actions` };
      }
      handleTriggerAction(bundle, action, payload);
      return { ok: true };
    },
    [handleTriggerAction],
  );

  const handleSandboxStateUpdate = useCallback(
    (widgetId: string, incomingState: Record<string, unknown>, merge: boolean) => {
      const bundle = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      const prev = statesRef.current[widgetId] ?? bundle?.state?.state ?? {};
      const nextState = merge ? { ...prev, ...incomingState } : incomingState;
      statesRef.current = { ...statesRef.current, [widgetId]: nextState };
      setStates((s) => ({ ...s, [widgetId]: nextState }));
      persistWidgetState(widgetId, nextState);
    },
    [persistWidgetState],
  );

  const handleExportWidget = useCallback(
    async (widgetId: string) => {
      if (!isTauriRuntime()) {
        showToast(getDictionary().toasts.exportPreviewUnsupported);
        return;
      }
      try {
        const exportedPath = await invoke<string>('export_widget_package', { widgetId });
        showToast(getDictionary().toasts.exportedPackage(exportedPath), 'success');
      } catch (err) {
        showToast(getDictionary().toasts.exportFailed, 'error', { details: err });
      }
    },
    [showToast],
  );

  const handleDeleteWidget = useCallback(
    async (widgetId: string) => {
      const targetBundle = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      const targetName = targetBundle ? resolveWidgetName(targetBundle.package.manifest) : widgetId;
      const cm = getDictionary().confirmModal;

      await requestConfirm({
        title: cm.deleteWidgetTitle,
        message: cm.deleteWidgetMessage(targetName),
        detail: cm.deleteWidgetDetail,
        confirmLabel: cm.deleteWidgetConfirmBtn,
        busyLabel: cm.deleting,
        tone: 'danger',
        onConfirm: async () => {
          const toasts = getDictionary().toasts;
          try {
            await removeWidgetCore(widgetId);
            showToast(
              isTauriRuntime()
                ? toasts.deletedWidget(targetName)
                : toasts.removedPreviewWidget(targetName),
              'success',
            );
          } catch (err) {
            showToast(toasts.deleteFailed, 'error', { details: err });
          }
        },
      });
    },
    [removeWidgetCore, requestConfirm, showToast],
  );

  const handleRemoveBuiltinWidget = useCallback(
    async (widgetId: string) => {
      setGalleryBusyId(widgetId);
      const targetBundle = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      const targetName = targetBundle ? resolveWidgetName(targetBundle.package.manifest) : widgetId;
      try {
        await removeWidgetCore(widgetId);
        showToast(getDictionary().toasts.removedWidgetFromCanvas(targetName));
      } catch (err) {
        showToast(getDictionary().toasts.removeCardFailed, 'error', { details: err });
      } finally {
        setGalleryBusyId(null);
      }
    },
    [removeWidgetCore, showToast],
  );

  const configBundle =
    configTargetId !== null
      ? bundles.find((b) => b.package.manifest.id === configTargetId) ?? null
      : null;

  return {
    canvases,
    canvasesRef,
    viewport,
    viewportAnimating,
    setViewport,
    hydrateCanvasViewports,
    handleResetViewport,
    handleFitToView,
    handleCenterOnBox,
    handleFitBoxesToView,
    handleEdgeAdaptViewportSync,
    marqueeMode,
    setMarqueeMode,
    spaceHeld,
    setSpaceHeld,
    selectedCount,
    setSelectedCount,
    bundles,
    bundlesRef,
    states,
    statesRef,
    setStates,
    configs,
    configsRef,
    secretKeys,
    secretKeySet,
    galleryBusyId,
    installedWidgetIds,
    configTargetId,
    setConfigTargetId,
    configBundle,
    savingConfig,
    pendingAction,
    setPendingAction,
    runningActionKey,
    lastActionOutcome,
    setLastActionOutcome,
    actionOutcomeSeqRef,
    persistWidgetState,
    handleUpdateWidgetState,
    refreshSecretKeys,
    handleCreateSecret,
    loadCanvases,
    loadWidgets,
    handleSwitchCanvas,
    handleCreateCanvas,
    handleRenameCanvas,
    handleDeleteCanvas,
    handleAddWidgetToCanvas,
    handleRemoveFromCanvas,
    handleBatchLayoutChange,
    handleLayoutChange,
    handleInstallBuiltinWidget,
    handleInstallAllBuiltinWidgets,
    handleAutoLayout,
    handleSaveWidgetConfig,
    handleToggleWidgetAiRead,
    executeWidgetAction,
    handleTriggerAction,
    handleTriggerActionById,
    handleSandboxStateUpdate,
    handleExportWidget,
    handleDeleteWidget,
    handleRemoveBuiltinWidget,
  };
}
