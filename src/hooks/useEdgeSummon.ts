import { useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { CanvasInfo, DesktopSettings, EdgeDirection } from '../generated/protocol';
import { getDictionary, resolveCanvasDisplayName } from '../i18n';
import { getEdgeDirectionMeta, type DesktopStateDto } from '../theme/desktopConfig';
import type { ToastTone } from './useAgentSession';
import { isTauriRuntime } from './useDesktopSettings';

interface EdgeDrawerResizeDto {
  edge: EdgeDirection;
  sizePercent: number;
  innerWidth: number;
  innerHeight: number;
}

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
  showToast: (message: string, tone?: ToastTone) => void;
}

export function useEdgeSummon({
  activeEdge,
  desktopSettings,
  desktopSettingsRef,
  canvasesRef,
  applyDesktopSettings,
  refreshDesktopState,
  setActiveEdge,
  setSettingsOpen,
  showToast,
}: UseEdgeSummonParams) {
  const handleSummonEdge = useCallback(
    async (edge: EdgeDirection | null) => {
      if (!isTauriRuntime()) {
        if (edge === null) {
          setActiveEdge(null);
          showToast(getDictionary().toasts.restoredCenterWindow);
          return;
        }
        const slot = desktopSettingsRef.current.edgeSummon[edge];
        const targetCanvasId = canvasesRef.current.some((c) => c.id === slot.canvasId)
          ? slot.canvasId
          : 'default';
        const targetCanvas = canvasesRef.current.find((c) => c.id === targetCanvasId);
        const targetName = targetCanvas
          ? resolveCanvasDisplayName(targetCanvas)
          : targetCanvasId;
        setActiveEdge(edge);
        applyDesktopSettings((prev) => ({ ...prev, activeCanvasId: targetCanvasId }));
        setSettingsOpen(false);
        showToast(
          getDictionary().toasts.previewedEdgeDrawer(
            getEdgeDirectionMeta(edge).label,
            slot.sizePercent,
            targetName,
          ),
          'success',
        );
        return;
      }

      try {
        await invoke('summon_edge', { edge });
        setSettingsOpen(false);
        await refreshDesktopState();
      } catch (err) {
        showToast(
          getDictionary().toasts.edgeSummonFailed(err instanceof Error ? err.message : String(err)),
          'error',
        );
      }
    },
    [
      applyDesktopSettings,
      canvasesRef,
      desktopSettingsRef,
      refreshDesktopState,
      setActiveEdge,
      setSettingsOpen,
      showToast,
    ],
  );

  const commitEdgeSizePercentState = useCallback(
    (edge: EdgeDirection, sizePercent: number) => {
      applyDesktopSettings((prev) => ({
        ...prev,
        edgeSummon: {
          ...prev.edgeSummon,
          [edge]: {
            ...prev.edgeSummon[edge],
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
      previewPercent: number,
    ): Promise<number | null> => {
      if (!isTauriRuntime()) {
        return previewPercent;
      }
      try {
        const res = await invoke<EdgeDrawerResizeDto>('resize_edge_drawer', {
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
    async (edge: EdgeDirection, sizePx: number, previewPercent: number): Promise<void> => {
      if (!isTauriRuntime()) {
        commitEdgeSizePercentState(edge, previewPercent);
        return;
      }
      try {
        const res = await invoke<EdgeDrawerResizeDto>('resize_edge_drawer', {
          edge,
          sizePx,
          persist: true,
        });
        commitEdgeSizePercentState(edge, res.sizePercent);
      } catch (err) {
        showToast(
          getDictionary().toasts.edgeResizeFailed(err instanceof Error ? err.message : String(err)),
          'error',
        );
      }
    },
    [commitEdgeSizePercentState, showToast],
  );

  const handleEdgeResizePercentStep = useCallback(
    async (edge: EdgeDirection, nextPercent: number): Promise<void> => {
      if (!isTauriRuntime()) {
        commitEdgeSizePercentState(edge, nextPercent);
        return;
      }
      try {
        const res = await invoke<EdgeDrawerResizeDto>('resize_edge_drawer', {
          edge,
          sizePercent: nextPercent,
          persist: true,
        });
        commitEdgeSizePercentState(edge, res.sizePercent);
      } catch (err) {
        showToast(
          getDictionary().toasts.edgeResizeFailed(err instanceof Error ? err.message : String(err)),
          'error',
        );
      }
    },
    [commitEdgeSizePercentState, showToast],
  );

  const activeEdgeAutoAdapt = activeEdge
    ? desktopSettings.edgeSummon[activeEdge].autoAdaptLayout
    : false;
  const activeEdgeSizePercent = activeEdge
    ? desktopSettings.edgeSummon[activeEdge].sizePercent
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
