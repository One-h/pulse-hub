import { useEffect, useMemo, useState } from 'react';
import {
  canvasGeometry,
  resolveCardDescriptors,
} from '@features/canvas';
import type { AcpSessionCardRecord, CanvasLayoutItem, EdgeDirection, WidgetBundle } from '@contracts';

const ACP_DRAWER_WIDTH_PX = 410;
const ACP_DRAWER_RIGHT_OFFSET_PX = 16;

function computeFallbackDrawerRightReserve(viewportWidth: number): number {
  const safeW = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1280;
  const effectiveDrawerW = Math.min(ACP_DRAWER_WIDTH_PX, Math.max(0, safeW - 32));
  return Math.min(safeW, effectiveDrawerW + ACP_DRAWER_RIGHT_OFFSET_PX);
}

export interface UseEdgeAdaptedCanvasParams {
  activeEdge: EdgeDirection | null;
  edgeAutoAdapt: boolean;
  acpDrawerOpen: boolean;
  activeCanvasId: string;
  viewportSize: { width: number; height: number };
  rawVisibleBundles: Array<WidgetBundle & { layout: CanvasLayoutItem }>;
  rawVisibleAcpSessions: AcpSessionCardRecord[];
}

export interface UseEdgeAdaptedCanvasResult {
  isEdgeAdapted: boolean;
  edgeRightReservedWidth: number;
  visibleBundles: Array<WidgetBundle & { layout: CanvasLayoutItem }>;
  visibleAcpSessions: AcpSessionCardRecord[];
  originallyPinnedIds: ReadonlySet<string>;
}

/**
 * Orchestrates unified edge-adapted single-column / horizontal-strip placement for both
 * widget cards (promoting pinned cards to the front without floating overlap) and ACP
 * session cards, while deducting the open right-side Agent drawer footprint.
 */
export function useEdgeAdaptedCanvas({
  activeEdge,
  edgeAutoAdapt,
  acpDrawerOpen,
  activeCanvasId,
  viewportSize,
  rawVisibleBundles,
  rawVisibleAcpSessions,
}: UseEdgeAdaptedCanvasParams): UseEdgeAdaptedCanvasResult {
  const [measuredDrawerReserve, setMeasuredDrawerReserve] = useState(0);

  const isEdgeAdapted = Boolean(activeEdge && edgeAutoAdapt);

  useEffect(() => {
    if (!isEdgeAdapted || !acpDrawerOpen || typeof document === 'undefined') {
      setMeasuredDrawerReserve(0);
      return;
    }
    const drawerRect = document.querySelector('.acp-drawer')?.getBoundingClientRect();
    const nextReserve =
      drawerRect && drawerRect.width > 0
        ? Math.max(0, Math.ceil(viewportSize.width - drawerRect.left))
        : computeFallbackDrawerRightReserve(viewportSize.width);
    setMeasuredDrawerReserve((prev) => (prev === nextReserve ? prev : nextReserve));
  }, [acpDrawerOpen, activeEdge, isEdgeAdapted, viewportSize.height, viewportSize.width]);

  const edgeRightReservedWidth = useMemo(() => {
    if (!isEdgeAdapted || !acpDrawerOpen) return 0;
    return measuredDrawerReserve > 0
      ? measuredDrawerReserve
      : computeFallbackDrawerRightReserve(viewportSize.width);
  }, [acpDrawerOpen, isEdgeAdapted, measuredDrawerReserve, viewportSize.width]);

  const originallyPinnedIds = useMemo(() => {
    const ids = new Set<string>();
    for (const b of rawVisibleBundles) {
      if (b.layout.pinned) ids.add(b.package.manifest.id);
    }
    for (const s of rawVisibleAcpSessions) {
      if (s.pinned) ids.add(s.sessionId);
    }
    return ids;
  }, [rawVisibleAcpSessions, rawVisibleBundles]);

  const { visibleBundles, visibleAcpSessions } = useMemo(() => {
    if (!activeEdge || !edgeAutoAdapt) {
      return {
        visibleBundles: rawVisibleBundles,
        visibleAcpSessions: rawVisibleAcpSessions,
      };
    }

    const descriptors = resolveCardDescriptors(
      [...rawVisibleBundles, ...rawVisibleAcpSessions],
      { canvasId: activeCanvasId },
    );
    const adapted = canvasGeometry.computeEdgeAdaptedDescriptorLayout(
      descriptors,
      activeEdge,
      viewportSize.width,
      viewportSize.height,
      activeCanvasId,
      {
        rightReservedWidth: edgeRightReservedWidth,
      },
    );
    const byId = new Map(adapted.map((item) => [item.widgetId, item]));

    return {
      visibleBundles: rawVisibleBundles.map((b) => ({
        ...b,
        layout: byId.get(b.package.manifest.id) ?? b.layout,
      })),
      visibleAcpSessions: rawVisibleAcpSessions.map((s) => {
        const adaptedItem = byId.get(s.sessionId);
        if (!adaptedItem) return s;
        return {
          ...s,
          x: adaptedItem.x,
          y: adaptedItem.y,
          w: adaptedItem.w,
          h: adaptedItem.h,
          zIndex: adaptedItem.zIndex,
          pinned: false,
        };
      }),
    };
  }, [
    activeCanvasId,
    activeEdge,
    edgeAutoAdapt,
    edgeRightReservedWidth,
    rawVisibleAcpSessions,
    rawVisibleBundles,
    viewportSize.height,
    viewportSize.width,
  ]);

  return {
    isEdgeAdapted,
    edgeRightReservedWidth,
    visibleBundles,
    visibleAcpSessions,
    originallyPinnedIds,
  };
}
