import { invoke } from '@tauri-apps/api/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  collectZoneCardGeometries,
  computeEmptyZoneAtViewportCenter,
  computeZoneAndCardsDragCommit,
  computeZoneCreationFromSelection,
  computeZoneLocalArrange,
  computeZoneMemberships,
  nextCanvasZoneColor,
  normalizeCanvasZone,
  normalizeCanvasZoneColor,
  normalizeCanvasZoneList,
  type ZoneCardGeometry,
} from '../../canvas-runtime/canvasZones';
import { DEFAULT_VIEWPORT, type ViewportState } from '../../canvas-runtime/Viewport';
import type {
  AcpSessionCardRecord,
  CanvasLayoutItem,
  CanvasZone,
  CanvasZoneColor,
  DesktopSettings,
} from '@contracts';
import type { WidgetBundleDto } from '../../canvas-runtime/canvasSync';
import { getDictionary } from '../../i18n';
import { useCoordinatorEvent, type AppCoordinator } from '../../state/appCoordinator';
import { isTauriRuntime } from '../useDesktopSettings';
import type { ShowToastFn } from '../useToast';

export const PREVIEW_ZONES_BY_CANVAS_KEY = 'pulse-hub:preview:zones-by-canvas';

export function loadPreviewZonesByCanvas(): Record<string, CanvasZone[]> {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(PREVIEW_ZONES_BY_CANVAS_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, CanvasZone[]> = {};
    for (const [cid, list] of Object.entries(parsed as Record<string, unknown>)) {
      const valid = normalizeCanvasZoneList(list, cid);
      if (valid.length > 0) {
        out[cid] = valid;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function persistPreviewZonesByCanvas(map: Record<string, CanvasZone[]>): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(PREVIEW_ZONES_BY_CANVAS_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

export interface UseCanvasZonesParams {
  activeCanvasId: string;
  desktopSettingsRef: React.MutableRefObject<DesktopSettings>;
  bundlesRef: React.MutableRefObject<WidgetBundleDto[]>;
  acpSessionsRef: React.MutableRefObject<readonly AcpSessionCardRecord[]>;
  viewportRef: React.MutableRefObject<ViewportState>;
  selectedIdsRef: React.MutableRefObject<ReadonlySet<string>>;
  onBatchWidgetLayouts: (items: CanvasLayoutItem[], options?: { persist?: boolean }) => void;
  onBatchAcpLayouts: (items: CanvasLayoutItem[], persist: boolean) => void;
  coordinator: AppCoordinator;
  showToast: ShowToastFn;
}

export function useCanvasZones({
  activeCanvasId,
  desktopSettingsRef,
  bundlesRef,
  acpSessionsRef,
  viewportRef,
  selectedIdsRef,
  onBatchWidgetLayouts,
  onBatchAcpLayouts,
  coordinator,
  showToast,
}: UseCanvasZonesParams) {
  const previewZonesByCanvasRef = useRef<Record<string, CanvasZone[]>>(
    isTauriRuntime() ? {} : loadPreviewZonesByCanvas(),
  );
  const [zones, setZones] = useState<CanvasZone[]>(() =>
    isTauriRuntime() ? [] : [...(previewZonesByCanvasRef.current[activeCanvasId] ?? [])],
  );
  const zonesRef = useRef<CanvasZone[]>(zones);
  zonesRef.current = zones;
  const loadSeqRef = useRef(0);

  const commitZonesState = useCallback(
    (canvasId: string, updater: CanvasZone[] | ((prev: CanvasZone[]) => CanvasZone[])) => {
      const current = Array.isArray(zonesRef.current) ? zonesRef.current : [];
      const resolved = typeof updater === 'function' ? updater(current) : updater;
      const next = Array.isArray(resolved) ? resolved : [];
      zonesRef.current = next;
      setZones(next);
      if (!isTauriRuntime()) {
        const nextMap = { ...previewZonesByCanvasRef.current, [canvasId]: next };
        previewZonesByCanvasRef.current = nextMap;
        persistPreviewZonesByCanvas(nextMap);
      }
      return next;
    },
    [],
  );

  const loadZones = useCallback(
    async (canvasId?: string) => {
      const cid = (canvasId ?? desktopSettingsRef.current.activeCanvasId ?? 'default').trim() || 'default';
      if (!isTauriRuntime()) {
        const next = normalizeCanvasZoneList(previewZonesByCanvasRef.current[cid], cid);
        zonesRef.current = next;
        setZones(next);
        return;
      }
      const seq = ++loadSeqRef.current;
      try {
        const rawList = await invoke<unknown>('list_canvas_zones', { canvasId: cid });
        if (seq !== loadSeqRef.current) return;
        if (desktopSettingsRef.current.activeCanvasId !== cid) return;
        const list = normalizeCanvasZoneList(rawList, cid);
        zonesRef.current = list;
        setZones(list);
      } catch {
        // Non-fatal: keep current zones on transient failure
      }
    },
    [desktopSettingsRef],
  );

  useEffect(() => {
    void loadZones(activeCanvasId);
  }, [activeCanvasId, loadZones]);

  useCoordinatorEvent(coordinator, 'canvasHydrated', ({ canvasId }) => {
    void loadZones(canvasId);
  });

  useCoordinatorEvent(coordinator, 'canvasDeleted', ({ canvasId }) => {
    if (!isTauriRuntime()) {
      const nextMap = { ...previewZonesByCanvasRef.current };
      delete nextMap[canvasId];
      previewZonesByCanvasRef.current = nextMap;
      persistPreviewZonesByCanvas(nextMap);
      if (desktopSettingsRef.current.activeCanvasId === canvasId) {
        zonesRef.current = [];
        setZones([]);
      }
    }
  });

  const upsertZone = useCallback(
    async (zone: CanvasZone): Promise<CanvasZone | null> => {
      const cid = zone.canvasId || desktopSettingsRef.current.activeCanvasId || 'default';
      const normalized: CanvasZone = {
        ...zone,
        canvasId: cid,
        title: zone.title.trim() || getDictionary().zones.defaultTitle(zonesRef.current.length + 1),
        color: normalizeCanvasZoneColor(zone.color),
        updatedAt: Date.now(),
      };
      commitZonesState(cid, (prev) => {
        const exists = prev.some((z) => z.id === normalized.id);
        return exists
          ? prev.map((z) => (z.id === normalized.id ? normalized : z))
          : [...prev, normalized];
      });
      if (!isTauriRuntime()) {
        return normalized;
      }
      try {
        const rawSaved = await invoke<unknown>('upsert_canvas_zone', { zone: normalized });
        const saved = normalizeCanvasZone(rawSaved, normalized.canvasId ?? 'default');
        if (!saved) {
          return normalized;
        }
        const savedCanvasId = saved.canvasId ?? 'default';
        if ((desktopSettingsRef.current.activeCanvasId ?? 'default') === savedCanvasId) {
          commitZonesState(savedCanvasId, (prev) =>
            prev.map((z) => (z.id === saved.id ? saved : z)),
          );
        }
        return saved;
      } catch {
        return normalized;
      }
    },
    [commitZonesState, desktopSettingsRef],
  );

  const deleteZone = useCallback(
    async (zoneId: string) => {
      const cid = desktopSettingsRef.current.activeCanvasId || 'default';
      const existing = zonesRef.current.find((z) => z.id === zoneId);
      commitZonesState(cid, (prev) => prev.filter((z) => z.id !== zoneId));
      if (existing) {
        showToast(getDictionary().zones.deletedToast(existing.title));
      }
      if (!isTauriRuntime()) {
        return;
      }
      try {
        await invoke<boolean>('delete_canvas_zone', { id: zoneId });
      } catch {
        // Ignore transient delete errors after optimistic removal
      }
    },
    [commitZonesState, desktopSettingsRef, showToast],
  );

  const createZoneFromSelection = useCallback(async () => {
    const cid = desktopSettingsRef.current.activeCanvasId || 'default';
    const cards = collectZoneCardGeometries({
      canvasId: cid,
      bundles: bundlesRef.current,
      acpSessions: acpSessionsRef.current,
    });
    const dict = getDictionary();
    const defaultTitle = dict.zones.defaultTitle(zonesRef.current.length + 1);
    const created = computeZoneCreationFromSelection({
      canvasId: cid,
      selectedIds: selectedIdsRef.current,
      cards,
      existingZones: zonesRef.current,
      title: defaultTitle,
    });
    if (!created) {
      showToast(dict.zones.noEligibleSelectionToast, 'info');
      return null;
    }
    const saved = await upsertZone(created);
    showToast(dict.zones.createdToast(created.title), 'success');
    return saved;
  }, [acpSessionsRef, bundlesRef, desktopSettingsRef, selectedIdsRef, showToast, upsertZone]);

  const createEmptyZone = useCallback(async () => {
    const cid = desktopSettingsRef.current.activeCanvasId || 'default';
    const dict = getDictionary();
    const defaultTitle = dict.zones.defaultTitle(zonesRef.current.length + 1);
    const rootRect =
      typeof document !== 'undefined'
        ? document.querySelector('.hybrid-canvas-root')?.getBoundingClientRect()
        : undefined;
    const containerSize =
      rootRect && rootRect.width > 0 && rootRect.height > 0
        ? { width: rootRect.width, height: rootRect.height }
        : typeof window !== 'undefined'
          ? { width: window.innerWidth, height: window.innerHeight }
          : { width: 1280, height: 800 };

    const created = computeEmptyZoneAtViewportCenter({
      canvasId: cid,
      viewport: viewportRef.current ?? DEFAULT_VIEWPORT,
      containerSize,
      existingZones: zonesRef.current,
      title: defaultTitle,
    });
    const saved = await upsertZone(created);
    showToast(dict.zones.createdToast(created.title), 'success');
    return saved;
  }, [desktopSettingsRef, showToast, upsertZone, viewportRef]);

  const renameZone = useCallback(
    async (zoneId: string, nextTitle: string) => {
      const clean = nextTitle.trim();
      if (!clean) return;
      const target = zonesRef.current.find((z) => z.id === zoneId);
      if (!target || target.title === clean) return;
      await upsertZone({ ...target, title: clean });
    },
    [upsertZone],
  );

  const setZoneColor = useCallback(
    async (zoneId: string, color?: CanvasZoneColor) => {
      const target = zonesRef.current.find((z) => z.id === zoneId);
      if (!target) return;
      const nextColor = color ?? nextCanvasZoneColor(target.color ?? 'blue');
      if (target.color === nextColor) return;
      await upsertZone({ ...target, color: nextColor });
    },
    [upsertZone],
  );

  const toggleZoneCollapsed = useCallback(
    async (zoneId: string) => {
      const target = zonesRef.current.find((z) => z.id === zoneId);
      if (!target) return;
      await upsertZone({ ...target, collapsed: !target.collapsed });
    },
    [upsertZone],
  );

  const commitMixedLayouts = useCallback(
    (layouts: readonly CanvasLayoutItem[], memberCards: readonly ZoneCardGeometry[]) => {
      if (layouts.length === 0) return;
      const kindById = new Map(memberCards.map((c) => [c.id, c.kind]));
      const widgetItems: CanvasLayoutItem[] = [];
      const acpItems: CanvasLayoutItem[] = [];
      for (const item of layouts) {
        if (kindById.get(item.widgetId) === 'acp') {
          acpItems.push(item);
        } else {
          widgetItems.push(item);
        }
      }
      if (widgetItems.length > 0) {
        onBatchWidgetLayouts(widgetItems, { persist: true });
      }
      if (acpItems.length > 0) {
        onBatchAcpLayouts(acpItems, true);
      }
    },
    [onBatchAcpLayouts, onBatchWidgetLayouts],
  );

  const commitZoneDragAndCards = useCallback(
    async (
      zoneId: string,
      memberCards: readonly ZoneCardGeometry[],
      rawDx: number,
      rawDy: number,
    ) => {
      const target = zonesRef.current.find((z) => z.id === zoneId);
      if (!target) return;
      const { nextZone, nextCardLayouts, appliedDx, appliedDy } = computeZoneAndCardsDragCommit({
        zone: target,
        memberCards,
        rawDx,
        rawDy,
      });
      if (appliedDx === 0 && appliedDy === 0) return;
      commitMixedLayouts(nextCardLayouts, memberCards);
      await upsertZone(nextZone);
    },
    [commitMixedLayouts, upsertZone],
  );

  const arrangeZone = useCallback(
    async (zoneId: string) => {
      const cid = desktopSettingsRef.current.activeCanvasId || 'default';
      const target = zonesRef.current.find((z) => z.id === zoneId);
      if (!target) return;
      const cards = collectZoneCardGeometries({
        canvasId: cid,
        bundles: bundlesRef.current,
        acpSessions: acpSessionsRef.current,
      });
      const memberships = computeZoneMemberships(zonesRef.current, cards);
      const memberCards = memberships.cardsByZoneId.get(zoneId) ?? [];
      if (memberCards.length === 0) return;

      const { nextZone, nextCardLayouts } = computeZoneLocalArrange({
        zone: target,
        memberCards,
      });
      commitMixedLayouts(nextCardLayouts, memberCards);
      if (nextZone.w !== target.w || nextZone.h !== target.h) {
        await upsertZone(nextZone);
      }
      showToast(getDictionary().zones.arrangedToast(target.title, memberCards.length), 'success');
    },
    [acpSessionsRef, bundlesRef, commitMixedLayouts, desktopSettingsRef, showToast, upsertZone],
  );

  return {
    zones,
    zonesRef,
    loadZones,
    upsertZone,
    deleteZone,
    createZoneFromSelection,
    createEmptyZone,
    renameZone,
    setZoneColor,
    toggleZoneCollapsed,
    commitZoneDragAndCards,
    arrangeZone,
  };
}
