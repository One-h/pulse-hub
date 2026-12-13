import { useCallback, useEffect, useRef, useState } from 'react';
import {
  activateArtifactLive,
  pauseArtifactLive,
  promoteArtifact,
  refreshArtifactLive,
  setArtifactFeedbackEnabled,
} from '@platform/api/artifacts';
import { upsertPreviewCustomPackage } from '@platform/preview/browserPreview';
import { isTauriRuntime } from '@platform/runtime';
import {
  applyPreviewArtifactLiveActivation,
  applyPreviewArtifactLivePause,
  applyPreviewArtifactPromote,
  buildPreviewArtifactLiveEvent,
} from '../../model/artifactDeliverables';
import type { BusEvent, WidgetPackage } from '@contracts';
import { toPlainRecord, type WidgetBundleDto } from '../../../../canvas-runtime/canvasSync'; // TODO(#378)
import { getDictionary, resolveWidgetName } from '@shared/i18n';
import type { WidgetRuntimeStore } from '../../../../state/widgetRuntimeStore'; // TODO(#378)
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
    targetBundles: WidgetBundleDto[],
    persistInTauri: boolean,
  ) => Promise<void>;
  evaluatePreviewNotificationEvents: (events: readonly BusEvent[]) => void;
}

export interface UseArtifactLiveParams {
  bundles: WidgetBundleDto[];
  bundlesRef: React.MutableRefObject<WidgetBundleDto[]>;
  widgetRuntimeStore: WidgetRuntimeStore;
  applyBundles: (
    nextOrUpdater: WidgetBundleDto[] | ((prev: WidgetBundleDto[]) => WidgetBundleDto[]),
  ) => WidgetBundleDto[];
  loadWidgets: (canvasId?: string) => Promise<void>;
  coordinator: ArtifactLiveCoordinator;
  showToast: ShowToastFn;
}

export function useArtifactLive({
  bundles,
  bundlesRef,
  widgetRuntimeStore,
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
  const previewRefreshSeqRef = useRef<Record<string, number>>({});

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
      if (!isTauriRuntime()) {
        upsertPreviewCustomPackage(updatedPkg);
      }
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
        if (isTauriRuntime()) {
          const updatedPkg = await activateArtifactLive({
            widgetId,
            enableFeedback,
          });
          replaceBundlePackage(widgetId, updatedPkg);
          await loadWidgets();
          await coordinator.refreshNotificationData();
        } else {
          const updatedPkg = applyPreviewArtifactLiveActivation(target.package);
          const nextBundles = replaceBundlePackage(widgetId, updatedPkg);
          await coordinator.syncArtifactFeedbackRules('sync', updatedPkg, enableFeedback);
          const nextBundle = nextBundles.find((b) => b.package.manifest.id === widgetId);
          if (nextBundle && (updatedPkg.manifest.sources?.length ?? 0) > 0) {
            const seq = (previewRefreshSeqRef.current[widgetId] ?? 0) + 1;
            previewRefreshSeqRef.current[widgetId] = seq;
            const currentState = widgetRuntimeStore.getState(widgetId) ?? toPlainRecord(target.state?.state);
            const sampleEvent = buildPreviewArtifactLiveEvent(nextBundle, currentState, seq);
            await coordinator.dispatchEventsToWidgets([sampleEvent], [nextBundle], false);
            coordinator.evaluatePreviewNotificationEvents([sampleEvent]);
          }
        }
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
      widgetRuntimeStore,
    ],
  );

  const handleToggleArtifactFeedback = useCallback(
    async (widgetId: string, enabled: boolean) => {
      const target = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      if (!target) return;
      const name = resolveWidgetName(target.package.manifest);
      setLiveBusyWidgetId(widgetId);
      try {
        if (isTauriRuntime()) {
          await setArtifactFeedbackEnabled({
            widgetId,
            enabled,
          });
          await coordinator.refreshNotificationData();
        } else {
          await coordinator.syncArtifactFeedbackRules(
            enabled ? 'sync' : 'disable',
            target.package,
            enabled,
          );
        }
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
        if (isTauriRuntime()) {
          const updatedPkg = await pauseArtifactLive(widgetId);
          replaceBundlePackage(widgetId, updatedPkg);
          await loadWidgets();
          await coordinator.refreshNotificationData();
        } else {
          const updatedPkg = applyPreviewArtifactLivePause(target.package);
          replaceBundlePackage(widgetId, updatedPkg);
          await coordinator.syncArtifactFeedbackRules('disable', widgetId);
        }
        showToast(getDictionary().toasts.artifactLivePaused(name), 'info');
      } catch (err) {
        showToast(getDictionary().toasts.artifactLivePauseFailed, 'error', { details: err });
      } finally {
        setLiveBusyWidgetId((cur) => (cur === widgetId ? null : cur));
      }
    },
    [bundlesRef, loadWidgets, replaceBundlePackage, showToast],
  );

  const handleRefreshArtifactLive = useCallback(
    async (widgetId: string) => {
      const target = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      if (!target) return;
      const name = resolveWidgetName(target.package.manifest);
      setLiveBusyWidgetId(widgetId);
      try {
        if (isTauriRuntime()) {
          await refreshArtifactLive(widgetId);
        } else {
          const seq = (previewRefreshSeqRef.current[widgetId] ?? 0) + 1;
          previewRefreshSeqRef.current[widgetId] = seq;
          const currentState = widgetRuntimeStore.getState(widgetId) ?? toPlainRecord(target.state?.state);
          const sampleEvent = buildPreviewArtifactLiveEvent(target, currentState, seq);
          await coordinator.dispatchEventsToWidgets([sampleEvent], [target], false);
          coordinator.evaluatePreviewNotificationEvents([sampleEvent]);
        }
        triggerLivePulse(widgetId);
        showToast(getDictionary().toasts.artifactLiveRefreshed(name), 'success');
      } catch (err) {
        showToast(getDictionary().toasts.artifactLiveRefreshFailed, 'error', { details: err });
      } finally {
        setLiveBusyWidgetId((cur) => (cur === widgetId ? null : cur));
      }
    },
    [bundlesRef, coordinator, showToast, triggerLivePulse, widgetRuntimeStore],
  );

  const handlePromoteArtifact = useCallback(
    async (widgetId: string) => {
      const target = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      if (!target) return;
      const name = resolveWidgetName(target.package.manifest);
      setLiveBusyWidgetId(widgetId);
      try {
        if (isTauriRuntime()) {
          const updatedPkg = await promoteArtifact(widgetId);
          replaceBundlePackage(widgetId, updatedPkg);
          await loadWidgets();
        } else {
          const updatedPkg = applyPreviewArtifactPromote(target.package);
          replaceBundlePackage(widgetId, updatedPkg);
        }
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
