import { useCallback, useEffect, useRef, useState } from 'react';
import {
  activateArtifactLive,
  pauseArtifactLive,
  promoteArtifact,
  refreshArtifactLive,
  setArtifactFeedbackEnabled,
} from '@platform/api/artifacts';
import type { BusEvent, WidgetBundle, WidgetPackage } from '@contracts';
import { getDictionary, resolveWidgetName } from '@shared/i18n';
import type { WidgetRuntimeStore } from '@features/widgets';
import type { ShowToastFn } from '@shared/hooks/useToast';

const LIVE_PULSE_DURATION_MS = 700;

export interface ArtifactLiveCoordinator {
  refreshNotificationData: () => Promise<void>;
  syncArtifactFeedbackRules: (
    action: 'sync' | 'disable' | 'cleanup',
    pkgOrWidgetId: WidgetPackage | string,
    enabled?: boolean,
  ) => Promise<void>;
  dispatchEventsToWidgets: (
    events: BusEvent[],
    targetBundles: WidgetBundle[],
    persistInTauri: boolean,
  ) => Promise<void>;
  evaluatePreviewNotificationEvents: (events: readonly BusEvent[]) => void;
}

export interface UseArtifactLiveParams {
  bundles: WidgetBundle[];
  bundlesRef: React.MutableRefObject<WidgetBundle[]>;
  widgetRuntimeStore: WidgetRuntimeStore;
  applyBundles: (
    nextOrUpdater: WidgetBundle[] | ((prev: WidgetBundle[]) => WidgetBundle[]),
  ) => WidgetBundle[];
  loadWidgets: (canvasId?: string) => Promise<void>;
  coordinator: ArtifactLiveCoordinator;
  showToast: ShowToastFn;
}

export function useArtifactLive({
  bundles,
  bundlesRef,
  applyBundles,
  loadWidgets,
  coordinator,
  showToast,
}: UseArtifactLiveParams) {
  const [liveApprovalTargetId, setLiveApprovalTargetId] = useState<string | null>(null);
  const [liveBusyWidgetId, setLiveBusyWidgetId] = useState<string | null>(null);
  const [livePulseByWidget, setLivePulseByWidget] = useState<Record<string, number>>({});
  const pulseSeqRef = useRef(0);
  const pulseTimersRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    const timers = pulseTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const triggerLivePulse = useCallback((widgetId: string) => {
    pulseSeqRef.current += 1;
    const seq = pulseSeqRef.current;
    setLivePulseByWidget((prev) => ({ ...prev, [widgetId]: seq }));
    const existing = pulseTimersRef.current.get(widgetId);
    if (existing !== undefined) {
      window.clearTimeout(existing);
    }
    const timer = window.setTimeout(() => {
      pulseTimersRef.current.delete(widgetId);
      setLivePulseByWidget((prev) => {
        if (prev[widgetId] !== seq) return prev;
        const next = { ...prev };
        delete next[widgetId];
        return next;
      });
    }, LIVE_PULSE_DURATION_MS);
    pulseTimersRef.current.set(widgetId, timer);
  }, []);

  const replaceBundlePackage = useCallback(
    (widgetId: string, updatedPkg: WidgetPackage) => {
      return applyBundles((prev) =>
        prev.map((item) =>
          item.package.manifest.id === widgetId ? { ...item, package: updatedPkg } : item,
        ),
      );
    },
    [applyBundles],
  );

  const handleRequestActivateArtifactLive = useCallback((widgetId: string) => {
    setLiveApprovalTargetId(widgetId);
  }, []);

  const handleCloseArtifactLiveApproval = useCallback(() => {
    setLiveApprovalTargetId(null);
  }, []);

  const handleConfirmActivateArtifactLive = useCallback(
    async (widgetId: string, options?: { enableFeedback?: boolean }) => {
      const target = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      if (!target) {
        setLiveApprovalTargetId(null);
        return;
      }
      const enableFeedback = options?.enableFeedback ?? true;
      const name = resolveWidgetName(target.package.manifest);
      setLiveBusyWidgetId(widgetId);
      try {
        const updatedPkg = await activateArtifactLive({
          widgetId,
          enableFeedback,
        });
        replaceBundlePackage(widgetId, updatedPkg);
        await loadWidgets();
        await coordinator.refreshNotificationData();
        triggerLivePulse(widgetId);
        setLiveApprovalTargetId(null);
        showToast(getDictionary().toasts.artifactLiveActivated(name), 'success');
      } catch (err) {
        showToast(getDictionary().toasts.artifactLiveActivateFailed, 'error', { details: err });
      } finally {
        setLiveBusyWidgetId((cur) => (cur === widgetId ? null : cur));
      }
    },
    [
      bundlesRef,
      coordinator,
      loadWidgets,
      replaceBundlePackage,
      showToast,
      triggerLivePulse,
    ],
  );

  const handleToggleArtifactFeedback = useCallback(
    async (widgetId: string, enabled: boolean) => {
      const target = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      if (!target) return;
      const name = resolveWidgetName(target.package.manifest);
      setLiveBusyWidgetId(widgetId);
      try {
        await setArtifactFeedbackEnabled({
          widgetId,
          enabled,
        });
        await coordinator.refreshNotificationData();
        showToast(
          enabled
            ? getDictionary().toasts.artifactFeedbackEnabled(name)
            : getDictionary().toasts.artifactFeedbackPaused(name),
          enabled ? 'success' : 'info',
        );
      } catch (err) {
        showToast(getDictionary().toasts.artifactFeedbackToggleFailed, 'error', { details: err });
      } finally {
        setLiveBusyWidgetId((cur) => (cur === widgetId ? null : cur));
      }
    },
    [bundlesRef, coordinator, showToast],
  );

  const handlePauseArtifactLive = useCallback(
    async (widgetId: string) => {
      const target = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      if (!target) return;
      const name = resolveWidgetName(target.package.manifest);
      setLiveBusyWidgetId(widgetId);
      try {
        const updatedPkg = await pauseArtifactLive(widgetId);
        replaceBundlePackage(widgetId, updatedPkg);
        await loadWidgets();
        await coordinator.refreshNotificationData();
        showToast(getDictionary().toasts.artifactLivePaused(name), 'info');
      } catch (err) {
        showToast(getDictionary().toasts.artifactLivePauseFailed, 'error', { details: err });
      } finally {
        setLiveBusyWidgetId((cur) => (cur === widgetId ? null : cur));
      }
    },
    [bundlesRef, coordinator, loadWidgets, replaceBundlePackage, showToast],
  );

  const handleRefreshArtifactLive = useCallback(
    async (widgetId: string) => {
      const target = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      if (!target) return;
      const name = resolveWidgetName(target.package.manifest);
      setLiveBusyWidgetId(widgetId);
      try {
        await refreshArtifactLive(widgetId);
        triggerLivePulse(widgetId);
        showToast(getDictionary().toasts.artifactLiveRefreshed(name), 'success');
      } catch (err) {
        showToast(getDictionary().toasts.artifactLiveRefreshFailed, 'error', { details: err });
      } finally {
        setLiveBusyWidgetId((cur) => (cur === widgetId ? null : cur));
      }
    },
    [bundlesRef, showToast, triggerLivePulse],
  );

  const handlePromoteArtifact = useCallback(
    async (widgetId: string) => {
      const target = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      if (!target) return;
      const name = resolveWidgetName(target.package.manifest);
      setLiveBusyWidgetId(widgetId);
      try {
        const updatedPkg = await promoteArtifact(widgetId);
        replaceBundlePackage(widgetId, updatedPkg);
        await loadWidgets();
        setLiveApprovalTargetId((cur) => (cur === widgetId ? null : cur));
        showToast(getDictionary().toasts.artifactPromoted(name), 'success');
      } catch (err) {
        showToast(getDictionary().toasts.artifactPromoteFailed, 'error', { details: err });
      } finally {
        setLiveBusyWidgetId((cur) => (cur === widgetId ? null : cur));
      }
    },
    [bundlesRef, loadWidgets, replaceBundlePackage, showToast],
  );

  const liveApprovalBundle =
    liveApprovalTargetId !== null
      ? bundles.find(
          (b) =>
            b.package.manifest.id === liveApprovalTargetId &&
            Boolean(b.package.manifest.artifact?.liveProposal),
        ) ?? null
      : null;

  return {
    liveApprovalTargetId,
    liveApprovalBundle,
    liveBusyWidgetId,
    livePulseByWidget,
    triggerLivePulse,
    handleRequestActivateArtifactLive,
    handleCloseArtifactLiveApproval,
    handleConfirmActivateArtifactLive,
    handleToggleArtifactFeedback,
    handlePauseArtifactLive,
    handleRefreshArtifactLive,
    handlePromoteArtifact,
  };
}
