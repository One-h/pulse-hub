import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { isLayoutVisibleOnCanvas } from '../../../canvas-runtime/canvasSync'; // TODO(#378)
import { computeRenderedBox } from '../../../canvas-runtime/cardGeometry'; // TODO(#378)
import {
  ARTIFACT_LOCATE_HIGHLIGHT_MS,
  computeArtifactCardRenderedBox,
  evaluateNewArtifactVisibility,
  extractDeletedWidgetIdFromBusEvent,
  extractLayoutItemsFromBusEvent,
  formatOffscreenArtifactToastCopy,
  isArtifactWidgetId,
  OFFSCREEN_ARTIFACT_BURST_WINDOW_MS,
  OFFSCREEN_ARTIFACT_TOAST_KEY,
  parseNewArtifactDeliveryEvent,
  resolveArtifactDisplayTitle,
  type ParsedNewArtifactDeliveryEvent,
} from '../model/offscreenArtifactLocate';
import type { ViewportState } from '../../../canvas-runtime/Viewport'; // TODO(#378)
import { isBoxFullyInViewport } from '../../../canvas-runtime/viewportVisibilityGuard'; // TODO(#378)
import type {
  BusEvent,
  CanvasInfo,
  CanvasLayoutItem,
  DesktopSettings,
  RenderedBox,
  ResolvedLocale,
} from '@contracts';
import type { WidgetBundleDto } from '../../../canvas-runtime/canvasSync'; // TODO(#378)
import type { ShowToastFn } from '@shared/hooks/useToast';
import { measureViewportSafeMetrics } from '../../../hooks/canvas/useCanvasViewport'; // TODO(#378)
import '../components/artifact-locate-highlight.css';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export interface ArtifactLocateCoordinatorEventMap {
  activeCanvasChanged: { nextCanvasId: string };
  canvasHydrated: { canvasId: string; reason: 'bootstrap' | 'switch' };
  widgetsLoaded: { canvasId: string };
  busArtifactSignal: {
    kind: 'widget_updated' | 'layout_updated' | 'widget_deleted';
    event: BusEvent;
  };
}

export interface ArtifactLocateCoordinator {
  on<K extends keyof ArtifactLocateCoordinatorEventMap>(
    event: K,
    listener: (payload: ArtifactLocateCoordinatorEventMap[K]) => void,
  ): () => void;
}

function useLocateCoordinatorEvent<K extends keyof ArtifactLocateCoordinatorEventMap>(
  coordinator: ArtifactLocateCoordinator | null | undefined,
  event: K,
  listener: (payload: ArtifactLocateCoordinatorEventMap[K]) => void,
): void {
  const listenerRef = useRef(listener);
  listenerRef.current = listener;

  useIsomorphicLayoutEffect(() => {
    if (!coordinator) return;
    return coordinator.on(event, (payload) => {
      listenerRef.current(payload);
    });
  }, [coordinator, event]);
}

interface PendingArtifactDelivery extends ParsedNewArtifactDeliveryEvent {
  layoutHint: CanvasLayoutItem | null;
}

export interface ArtifactLocateTarget {
  widgetId: string;
  canvasId: string;
  title: string;
  isCrossCanvas: boolean;
  fallbackLayout: CanvasLayoutItem | null;
}

export interface UseOffscreenArtifactLocateParams {
  coordinator: ArtifactLocateCoordinator;
  desktopSettingsRef: React.MutableRefObject<DesktopSettings>;
  windowHiddenRef: React.MutableRefObject<boolean>;
  bundlesRef: React.MutableRefObject<WidgetBundleDto[]>;
  canvasesRef: React.MutableRefObject<CanvasInfo[]>;
  viewportRef: React.MutableRefObject<ViewportState>;
  resolvedLocale: ResolvedLocale;
  activeToastReplaceKey: string | null;
  onSwitchCanvas: (canvasId: string, options?: { silent?: boolean }) => Promise<void>;
  onCenterOnBox: (box: RenderedBox, container?: undefined, canvasId?: string) => void;
  onRevealBox?: (box: RenderedBox, container?: undefined, canvasId?: string) => void;
  showToast: ShowToastFn;
}

/**
 * Detects newly delivered `com.pulsehub.artifact.*` cards that land outside the current
 * viewport (or on another non-active canvas) and presents a non-blocking actionable toast
 * to smoothly jump to, center, and briefly highlight the card outline.
 *
 * Explicitly excludes startup hydration, canvas switches, `canvas_graph_patch` updates,
 * in-place `v2/v3` upgrades, and hidden-window states.
 */
export function useOffscreenArtifactLocate({
  coordinator,
  desktopSettingsRef,
  windowHiddenRef,
  bundlesRef,
  canvasesRef,
  viewportRef,
  resolvedLocale,
  activeToastReplaceKey,
  onSwitchCanvas,
  onCenterOnBox,
  onRevealBox,
  showToast,
}: UseOffscreenArtifactLocateParams) {
  const [locatedWidgetId, setLocatedWidgetId] = useState<string | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const bootstrappedRef = useRef(false);
  const switchingCanvasRef = useRef(false);
  const knownArtifactIdsRef = useRef<Set<string>>(new Set());
  const pendingDeliveriesRef = useRef<Map<string, PendingArtifactDelivery>>(new Map());
  const burstRef = useRef<{ count: number; lastPromptAt: number }>({ count: 0, lastPromptAt: 0 });
  const resolvedLocaleRef = useRef(resolvedLocale);
  resolvedLocaleRef.current = resolvedLocale;
  const activeToastReplaceKeyRef = useRef(activeToastReplaceKey);
  activeToastReplaceKeyRef.current = activeToastReplaceKey;

  useEffect(() => {
    if (activeToastReplaceKey !== OFFSCREEN_ARTIFACT_TOAST_KEY) {
      burstRef.current = { count: 0, lastPromptAt: 0 };
    }
  }, [activeToastReplaceKey]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
      }
    };
  }, []);

  const triggerLocateHighlight = useCallback((widgetId: string) => {
    setLocatedWidgetId(widgetId);
    if (typeof window === 'undefined') return;
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      highlightTimerRef.current = null;
      setLocatedWidgetId((cur) => (cur === widgetId ? null : cur));
    }, ARTIFACT_LOCATE_HIGHLIGHT_MS);
  }, []);

  const locateArtifact = useCallback(
    async (target: ArtifactLocateTarget) => {
      burstRef.current = { count: 0, lastPromptAt: 0 };
      const targetCanvasId = target.canvasId || 'default';
      if (desktopSettingsRef.current.activeCanvasId !== targetCanvasId) {
        await onSwitchCanvas(targetCanvasId, { silent: true });
      }
      const bundle =
        bundlesRef.current.find((b) => b.package.manifest.id === target.widgetId) ?? null;
      const layout =
        bundle?.layout && isLayoutVisibleOnCanvas(bundle.layout, targetCanvasId)
          ? bundle.layout
          : target.fallbackLayout;
      if (layout) {
        const box = computeArtifactCardRenderedBox(layout, bundle?.package);
        onCenterOnBox(box, undefined, targetCanvasId);
      }
      triggerLocateHighlight(target.widgetId);
    },
    [bundlesRef, desktopSettingsRef, onCenterOnBox, onSwitchCanvas, triggerLocateHighlight],
  );

  const revealWidget = useCallback(
    (widgetId: string, fallbackLayout?: CanvasLayoutItem | null) => {
      const activeCanvasId = desktopSettingsRef.current.activeCanvasId ?? 'default';
      const bundle =
        bundlesRef.current.find((b) => b.package.manifest.id === widgetId) ?? null;
      const layout =
        bundle?.layout && isLayoutVisibleOnCanvas(bundle.layout, activeCanvasId)
          ? bundle.layout
          : fallbackLayout ?? null;
      if (!layout || !layout.visible) return;
      if (!layout.pinned) {
        const box = isArtifactWidgetId(widgetId)
          ? computeArtifactCardRenderedBox(layout, bundle?.package)
          : computeRenderedBox(layout, bundle?.package);
        const { width, height, topInset, bottomInset } = measureViewportSafeMetrics();
        const fullyVisible = isBoxFullyInViewport(
          box,
          viewportRef.current,
          { width, height },
          { topInset, bottomInset },
        );
        if (!fullyVisible) {
          if (onRevealBox) {
            onRevealBox(box, undefined, activeCanvasId);
          } else {
            onCenterOnBox(box, undefined, activeCanvasId);
          }
        }
      }
      triggerLocateHighlight(widgetId);
    },
    [bundlesRef, desktopSettingsRef, onCenterOnBox, onRevealBox, triggerLocateHighlight, viewportRef],
  );

  const presentOffscreenPrompt = useCallback(
    (targets: readonly ArtifactLocateTarget[]) => {
      if (targets.length === 0) return;
      const now = Date.now();
      const withinBurst =
        activeToastReplaceKeyRef.current === OFFSCREEN_ARTIFACT_TOAST_KEY &&
        now - burstRef.current.lastPromptAt <= OFFSCREEN_ARTIFACT_BURST_WINDOW_MS;
      const nextCount = (withinBurst ? burstRef.current.count : 0) + targets.length;
      burstRef.current = { count: nextCount, lastPromptAt: now };

      const primary = targets[targets.length - 1];
      const copy = formatOffscreenArtifactToastCopy({
        title: primary.title,
        isCrossCanvas: primary.isCrossCanvas,
        targetCanvasId: primary.canvasId,
        canvases: canvasesRef.current,
        burstCount: nextCount,
        locale: resolvedLocaleRef.current,
      });

      showToast(copy.message, 'info', {
        replaceKey: OFFSCREEN_ARTIFACT_TOAST_KEY,
        testId: 'offscreen-artifact-toast',
        action: {
          label: copy.actionLabel,
          ariaLabel: copy.actionAriaLabel,
          testId: 'offscreen-artifact-locate-btn',
          onClick: () => locateArtifact(primary),
        },
      });
    },
    [canvasesRef, locateArtifact, showToast],
  );

  const seedKnownArtifacts = useCallback((bundles: readonly WidgetBundleDto[]) => {
    for (const bundle of bundles) {
      const id = bundle.package.manifest.id;
      if (isArtifactWidgetId(id)) {
        knownArtifactIdsRef.current.add(id);
      }
    }
  }, []);

  const isWindowCurrentlyHidden = useCallback(() => {
    if (windowHiddenRef.current) return true;
    return typeof document !== 'undefined' && document.hidden;
  }, [windowHiddenRef]);

  const flushEvaluations = useCallback(() => {
    const activeCanvasId = desktopSettingsRef.current.activeCanvasId ?? 'default';
    const bundles = bundlesRef.current;
    const bundlesById = new Map<string, WidgetBundleDto>();
    for (const bundle of bundles) {
      bundlesById.set(bundle.package.manifest.id, bundle);
    }

    const windowHidden = isWindowCurrentlyHidden();
    const { width, height, topInset, bottomInset } = measureViewportSafeMetrics();
    const viewport = viewportRef.current;
    const promptTargets: ArtifactLocateTarget[] = [];

    // 1. Evaluate explicit pending bus deliveries (supports both same-canvas and cross-canvas)
    if (pendingDeliveriesRef.current.size > 0) {
      const pendingList = Array.from(pendingDeliveriesRef.current.values());
      for (const pending of pendingList) {
        const bundle = bundlesById.get(pending.widgetId) ?? null;
        const targetCanvasId =
          pending.layoutHint?.canvasId ??
          pending.canvasId ??
          bundle?.layout?.canvasId ??
          activeCanvasId;
        const layout =
          targetCanvasId === activeCanvasId
            ? (bundle?.layout ?? pending.layoutHint)
            : (pending.layoutHint ?? bundle?.layout ?? null);

        // Wait until same-canvas delivery has a resolved layout unless bundle is already hydrated
        if (targetCanvasId === activeCanvasId && !layout && !bundle) {
          continue;
        }

        pendingDeliveriesRef.current.delete(pending.widgetId);
        if (knownArtifactIdsRef.current.has(pending.widgetId)) {
          continue;
        }
        knownArtifactIdsRef.current.add(pending.widgetId);

        const evalResult = evaluateNewArtifactVisibility({
          targetCanvasId,
          activeCanvasId,
          layout,
          pkg: bundle?.package,
          viewport,
          containerSize: { width, height },
          windowHidden,
          visibilityOptions: { topInset, bottomInset },
        });

        if (evalResult.shouldPrompt) {
          promptTargets.push({
            widgetId: pending.widgetId,
            canvasId: evalResult.targetCanvasId,
            title: resolveArtifactDisplayTitle(
              bundle,
              {
                titleHint: pending.titleHint,
                artifactId: pending.artifactId,
                widgetId: pending.widgetId,
              },
              resolvedLocaleRef.current,
            ),
            isCrossCanvas: evalResult.isCrossCanvas,
            fallbackLayout: layout ?? null,
          });
        }
      }
    }

    // 2. Secondary post-bootstrap bundle diff for non-bus paths (e.g. preview / direct reload)
    if (bootstrappedRef.current && !switchingCanvasRef.current) {
      for (const bundle of bundles) {
        const id = bundle.package.manifest.id;
        if (!isArtifactWidgetId(id) || knownArtifactIdsRef.current.has(id)) {
          continue;
        }
        knownArtifactIdsRef.current.add(id);

        const version = bundle.package.manifest.artifact?.version ?? 1;
        if (version > 1) {
          continue;
        }
        if (!isLayoutVisibleOnCanvas(bundle.layout, activeCanvasId)) {
          continue;
        }

        const evalResult = evaluateNewArtifactVisibility({
          targetCanvasId: activeCanvasId,
          activeCanvasId,
          layout: bundle.layout,
          pkg: bundle.package,
          viewport,
          containerSize: { width, height },
          windowHidden,
          visibilityOptions: { topInset, bottomInset },
        });

        if (evalResult.shouldPrompt) {
          promptTargets.push({
            widgetId: id,
            canvasId: activeCanvasId,
            title: resolveArtifactDisplayTitle(
              bundle,
              {
                artifactId: bundle.package.manifest.artifact?.artifactId ?? null,
                widgetId: id,
              },
              resolvedLocaleRef.current,
            ),
            isCrossCanvas: false,
            fallbackLayout: bundle.layout ?? null,
          });
        }
      }
    } else {
      seedKnownArtifacts(bundles);
    }

    if (promptTargets.length > 0) {
      presentOffscreenPrompt(promptTargets);
    }
  }, [
    bundlesRef,
    desktopSettingsRef,
    isWindowCurrentlyHidden,
    presentOffscreenPrompt,
    seedKnownArtifacts,
    viewportRef,
  ]);

  useLocateCoordinatorEvent(coordinator, 'activeCanvasChanged', () => {
    switchingCanvasRef.current = true;
  });

  useLocateCoordinatorEvent(coordinator, 'canvasHydrated', ({ reason }) => {
    seedKnownArtifacts(bundlesRef.current);
    if (reason === 'bootstrap') {
      bootstrappedRef.current = true;
    } else if (reason === 'switch') {
      switchingCanvasRef.current = false;
    }
  });

  useLocateCoordinatorEvent(coordinator, 'busArtifactSignal', ({ kind, event }) => {
    if (kind === 'widget_deleted') {
      const deletedId = extractDeletedWidgetIdFromBusEvent(event);
      if (deletedId) {
        knownArtifactIdsRef.current.delete(deletedId);
        pendingDeliveriesRef.current.delete(deletedId);
      }
      return;
    }

    if (kind === 'widget_updated') {
      const parsed = parseNewArtifactDeliveryEvent(event);
      if (!parsed || knownArtifactIdsRef.current.has(parsed.widgetId)) {
        return;
      }
      const existing = pendingDeliveriesRef.current.get(parsed.widgetId);
      pendingDeliveriesRef.current.set(parsed.widgetId, {
        ...parsed,
        layoutHint: existing?.layoutHint ?? null,
      });
      return;
    }

    if (kind === 'layout_updated') {
      const items = extractLayoutItemsFromBusEvent(event);
      for (const item of items) {
        const pending = pendingDeliveriesRef.current.get(item.widgetId);
        if (pending) {
          pending.layoutHint = item;
          if (!pending.canvasId && item.canvasId) {
            pending.canvasId = item.canvasId;
          }
        }
      }
    }
  });

  useLocateCoordinatorEvent(coordinator, 'widgetsLoaded', () => {
    if (!bootstrappedRef.current) {
      seedKnownArtifacts(bundlesRef.current);
      return;
    }
    flushEvaluations();
  });

  return {
    locatedWidgetId,
    locateArtifact,
    revealWidget,
    triggerLocateHighlight,
  };
}
