import { useCallback } from 'react';
import { resizeEdgeDrawer, summonEdge } from '@platform/api/desktop';
import { getRuntimeMode } from '@platform/runtime';
import type { CanvasInfo, DesktopSettings, DesktopStateDto, EdgeDirection } from '@contracts';
import { getDictionary, resolveCanvasDisplayName } from '@shared/i18n';
import {
  DEFAULT_DESKTOP_SETTINGS,
  getEdgeDirectionMeta,
} from '@shared/config/desktopSettings';
import type { ShowToastFn } from '@shared/hooks/useToast';

export interface UseEdgeSummonParams {
  activeEdge: EdgeDirection | null;
  desktopSettings: DesktopSettings;
  desktopSettingsRef: React.MutableRefObject<DesktopSettings>;
  canvasesRef: React.MutableRefObject<CanvasInfo[]>;
  applyDesktopSettings: (
    nextOrUpdater: DesktopSettings | ((prev: DesktopSettings) => DesktopSettings),
  ) => DesktopSettings;
  refreshDesktopState: () => Promise<DesktopStateDto | undefined>;
  setActiveEdge: React.Dispatch<React.SetStateAction<EdgeDirection | null>>;
  setSettingsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  showToast: ShowToastFn;
}

export function useEdgeSummon({
  activeEdge,
  desktopSettings,
  desktopSettingsRef,
  canvasesRef,
  applyDesktopSettings,
  refreshDesktopState,
  setSettingsOpen,
  showToast,
}: UseEdgeSummonParams) {
  const handleSummonEdge = useCallback(
    async (edge: EdgeDirection | null) => {
      try {
        await summonEdge(edge);
        setSettingsOpen(false);
        await refreshDesktopState();
        if (getRuntimeMode() === 'preview') {
          if (edge === null) {
            showToast(getDictionary().toasts.restoredCenterWindow);
          } else {
            const slot = desktopSettingsRef.current.edgeSummon?.[edge];
            const targetCanvasId =
              slot?.canvasId && canvasesRef.current.some((c) => c.id === slot.canvasId)
                ? slot.canvasId
                : 'default';
            const targetCanvas = canvasesRef.current.find((c) => c.id === targetCanvasId);
            const targetName = targetCanvas
              ? resolveCanvasDisplayName(targetCanvas)
              : targetCanvasId;
            showToast(
              getDictionary().toasts.previewedEdgeDrawer(
                getEdgeDirectionMeta(edge).label,
                slot?.sizePercent ?? 35,
                targetName,
              ),
              'success',
            );
          }
        }
      } catch (err) {
        showToast(getDictionary().toasts.edgeSummonFailed, 'error', { details: err });
      }
    },
    [
      canvasesRef,
      desktopSettingsRef,
      refreshDesktopState,
      setSettingsOpen,
      showToast,
    ],
  );

  const commitEdgeSizePercentState = useCallback(
    (edge: EdgeDirection, sizePercent: number) => {
      applyDesktopSettings((prev) => ({
        ...prev,
        edgeSummon: {
          ...DEFAULT_DESKTOP_SETTINGS.edgeSummon,
          ...prev.edgeSummon,
          [edge]: {
            ...DEFAULT_DESKTOP_SETTINGS.edgeSummon?.[edge],
            ...prev.edgeSummon?.[edge],
            sizePercent,
          },
        },
      }));
    },
    [applyDesktopSettings],
  );

  const handleEdgeResizeFrame = useCallback(
    async (
      edge: EdgeDirection,
      sizePx: number,
    ): Promise<number | null> => {
      try {
        const res = await resizeEdgeDrawer({
          edge,
          sizePx,
          persist: false,
        });
        return res.sizePercent;
      } catch {
        return null;
      }
    },
    [],
  );

  const handleEdgeResizeCommit = useCallback(
    async (edge: EdgeDirection, sizePx: number): Promise<void> => {
      try {
        const res = await resizeEdgeDrawer({
          edge,
          sizePx,
          persist: true,
        });
        commitEdgeSizePercentState(edge, res.sizePercent);
      } catch (err) {
        showToast(getDictionary().toasts.edgeResizeFailed, 'error', { details: err });
      }
    },
    [commitEdgeSizePercentState, showToast],
  );

  const handleEdgeResizePercentStep = useCallback(
    async (edge: EdgeDirection, nextPercent: number): Promise<void> => {
      try {
        const res = await resizeEdgeDrawer({
          edge,
          sizePercent: nextPercent,
          persist: true,
        });
        commitEdgeSizePercentState(edge, res.sizePercent);
      } catch (err) {
        showToast(getDictionary().toasts.edgeResizeFailed, 'error', { details: err });
      }
    },
    [commitEdgeSizePercentState, showToast],
  );

  const activeEdgeAutoAdapt = activeEdge
    ? (desktopSettings.edgeSummon?.[activeEdge]?.autoAdaptLayout ?? false)
    : false;
  const activeEdgeSizePercent = activeEdge
    ? (desktopSettings.edgeSummon?.[activeEdge]?.sizePercent ?? 35)
    : 30;

  return {
    activeEdgeAutoAdapt,
    activeEdgeSizePercent,
    handleSummonEdge,
    handleEdgeResizeFrame,
    handleEdgeResizeCommit,
    handleEdgeResizePercentStep,
  };
}
