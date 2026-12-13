import { useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  resolveTimelineArtifact,
  type ResolvedTimelineArtifact,
  type ResolveTimelineArtifactFn,
  type TimelineArtifactRef,
} from '../../canvas-runtime/acpTimelineArtifactLink';
import { isLayoutVisibleOnCanvas } from '../../canvas-runtime/canvasSync';
import type { CanvasInfo, CanvasLayoutItem, ResolvedLocale } from '@contracts';
import type { WidgetBundleDto } from '../../canvas-runtime/canvasSync';
import { getDictionary } from '../../i18n';
import type { ArtifactLocateTarget } from '../canvas/useOffscreenArtifactLocate';
import { isTauriRuntime } from '../useDesktopSettings';
import type { ShowToastFn } from '../useToast';

export interface UseTimelineArtifactLocateParams {
  bundles: readonly WidgetBundleDto[];
  bundlesRef: React.MutableRefObject<WidgetBundleDto[]>;
  canvases: readonly CanvasInfo[];
  canvasesRef: React.MutableRefObject<CanvasInfo[]>;
  activeCanvasId: string;
  previewLayoutsByCanvasRef: React.MutableRefObject<Record<string, CanvasLayoutItem[]>>;
  resolvedLocale: ResolvedLocale;
  focusSessionId: string | null;
  setFocusSessionId: React.Dispatch<React.SetStateAction<string | null>>;
  locateWidget: (target: ArtifactLocateTarget) => Promise<void>;
  showToast: ShowToastFn;
}

export function useTimelineArtifactLocate({
  bundles,
  bundlesRef,
  canvases,
  canvasesRef,
  activeCanvasId,
  previewLayoutsByCanvasRef,
  resolvedLocale,
  focusSessionId,
  setFocusSessionId,
  locateWidget,
  showToast,
}: UseTimelineArtifactLocateParams) {
  const resolveArtifact = useCallback<ResolveTimelineArtifactFn>(
    (ref: TimelineArtifactRef) =>
      resolveTimelineArtifact(ref, {
        bundles,
        canvases,
        activeCanvasId,
        previewLayoutsByCanvas: isTauriRuntime() ? undefined : previewLayoutsByCanvasRef.current,
        locale: resolvedLocale,
      }),
    [activeCanvasId, bundles, canvases, previewLayoutsByCanvasRef, resolvedLocale],
  );

  const handleLocateTimelineArtifact = useCallback(
    async (resolved: ResolvedTimelineArtifact) => {
      const labels = getDictionary(resolvedLocale).acpSession;
      if (resolved.status === 'archived') {
        showToast(labels.artifactArchivedToast(resolved.title), 'info');
        return;
      }
      if (!resolved.clickable || resolved.status === 'removed') {
        showToast(labels.artifactRemovedToast(resolved.title), 'info');
        return;
      }

      let targetCanvasId = resolved.canvasId;
      let fallbackLayout = resolved.fallbackLayout;

      if (resolved.status === 'cross-canvas' && isTauriRuntime()) {
        const candidateCanvases = targetCanvasId
          ? [targetCanvasId]
          : canvasesRef.current
              .filter((c) => c.id !== activeCanvasId)
              .map((c) => c.id);

        let matchedCanvasId: string | null = null;
        let matchedLayout: CanvasLayoutItem | null = null;

        for (const cid of candidateCanvases) {
          try {
            const list = await invoke<WidgetBundleDto[]>('list_widgets_with_state', {
              canvasId: cid,
            });
            const found = list.find((b) => b.package.manifest.id === resolved.widgetId);
            if (found?.layout && isLayoutVisibleOnCanvas(found.layout, cid)) {
              matchedCanvasId = cid;
              matchedLayout = found.layout;
              break;
            }
          } catch {
            // Try next canvas or fall back below
          }
        }

        if (!matchedCanvasId) {
          showToast(labels.artifactRemovedToast(resolved.title), 'info');
          return;
        }
        targetCanvasId = matchedCanvasId;
        fallbackLayout = matchedLayout ?? fallbackLayout;
      }

      const finalCanvasId = targetCanvasId || activeCanvasId || 'default';
      if (finalCanvasId === activeCanvasId) {
        const liveBundle = bundlesRef.current.find(
          (b) => b.package.manifest.id === resolved.widgetId,
        );
        if (!liveBundle?.layout || !isLayoutVisibleOnCanvas(liveBundle.layout, activeCanvasId)) {
          showToast(labels.artifactRemovedToast(resolved.title), 'info');
          return;
        }
        fallbackLayout = liveBundle.layout;
      }

      if (focusSessionId) {
        setFocusSessionId(null);
      }

      await locateWidget({
        widgetId: resolved.widgetId,
        canvasId: finalCanvasId,
        title: resolved.title,
        isCrossCanvas: finalCanvasId !== activeCanvasId,
        fallbackLayout,
      });
    },
    [
      activeCanvasId,
      bundlesRef,
      canvasesRef,
      focusSessionId,
      locateWidget,
      resolvedLocale,
      setFocusSessionId,
      showToast,
    ],
  );

  return {
    resolveArtifact,
    handleLocateTimelineArtifact,
  };
}
