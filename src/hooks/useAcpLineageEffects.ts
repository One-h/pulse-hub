import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  countActiveChildSessions,
  deriveAcpLineageGraph,
  resolveHighlightedLineage,
  resolveParentCardInfo,
  type AcpLineageEdge,
  type AcpLineageGraph,
  type ParentCardResolution,
} from '../canvas-runtime/acpLineage';
import { LINEAGE_SPAWN_REVEAL_MS } from '../canvas-runtime/acpLineageGeometry';
import type { AcpSessionCardRecord, CanvasInfo, CanvasLayoutItem } from '@contracts';
import type { WidgetBundleDto } from '../canvas-runtime/canvasSync';
import type { ResolvedLocale } from '@shared/i18n';
import { resolveArtifactSourceInfo } from '../canvas-runtime/artifactDeliverables';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;
const SPAWN_REVEAL_CLEANUP_BUFFER_MS = 40;

export interface UseAcpLineageEffectsParams {
  activeCanvasId: string;
  acpSessions: readonly AcpSessionCardRecord[];
  visibleAcpSessions: readonly AcpSessionCardRecord[];
  visibleBundles?: readonly (WidgetBundleDto & { layout: CanvasLayoutItem })[];
  canvases: readonly CanvasInfo[];
  resolvedLocale: ResolvedLocale;
  hoveredCardId: string | null;
  selectedIds: ReadonlySet<string>;
  windowHidden: boolean;
}

export interface UseAcpLineageEffectsResult {
  acpLineageGraph: AcpLineageGraph;
  childCountByParentId: ReadonlyMap<string, number>;
  parentInfoBySessionId: ReadonlyMap<string, ParentCardResolution>;
  artifactSourceInfoByWidgetId: ReadonlyMap<string, ParentCardResolution>;
  highlightedLineageSessionIds: ReadonlySet<string>;
  isLineageSpotlightActive: boolean;
  spawningChildSessionIds: ReadonlySet<string>;
  lineageSpawnedAtByKey: ReadonlyMap<string, number>;
}

/**
 * Pure detector identifying genuinely newly spawned same-canvas child edges:
 * returns edges whose parent was already visible on the active canvas while the child was not.
 * Prevents false reveal triggers on initial hydration or canvas switching.
 */
export function detectNewlySpawnedLineageEdges(
  prevKnownIds: ReadonlySet<string>,
  edges: readonly AcpLineageEdge[],
): AcpLineageEdge[] {
  const fresh: AcpLineageEdge[] = [];
  for (const edge of edges) {
    if (prevKnownIds.has(edge.parentSessionId) && !prevKnownIds.has(edge.childSessionId)) {
      fresh.push(edge);
    }
  }
  return fresh;
}

function isReducedMotionPreferred(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function useAcpLineageEffects({
  activeCanvasId,
  acpSessions,
  visibleAcpSessions,
  visibleBundles = [],
  canvases,
  resolvedLocale,
  hoveredCardId,
  selectedIds,
  windowHidden,
}: UseAcpLineageEffectsParams): UseAcpLineageEffectsResult {
  const acpLineageGraph = useMemo(
    () => deriveAcpLineageGraph(visibleAcpSessions, activeCanvasId, visibleBundles),
    [visibleAcpSessions, activeCanvasId, visibleBundles],
  );

  const childCountByParentId = useMemo(
    () => countActiveChildSessions(acpSessions),
    [acpSessions],
  );

  const parentInfoBySessionId = useMemo(() => {
    const map = new Map<string, ParentCardResolution>();
    for (const session of visibleAcpSessions) {
      const info = resolveParentCardInfo(
        session,
        acpSessions,
        canvases,
        activeCanvasId,
        resolvedLocale,
      );
      if (info) {
        map.set(session.sessionId, info);
      }
    }
    return map;
  }, [acpSessions, activeCanvasId, canvases, resolvedLocale, visibleAcpSessions]);

  const artifactSourceInfoByWidgetId = useMemo(() => {
    const map = new Map<string, ParentCardResolution>();
    for (const bundle of visibleBundles) {
      const artifact = bundle.package.manifest.artifact;
      if (!artifact?.sourceSessionId) continue;
      const info = resolveArtifactSourceInfo(
        artifact,
        acpSessions,
        canvases,
        activeCanvasId,
        resolvedLocale,
      );
      if (info) {
        map.set(bundle.package.manifest.id, info);
      }
    }
    return map;
  }, [acpSessions, activeCanvasId, canvases, resolvedLocale, visibleBundles]);

  const highlightedLineageSessionIds = useMemo(() => {
    const focusIds: string[] = [];
    if (hoveredCardId) {
      focusIds.push(hoveredCardId);
    }
    for (const selectedId of selectedIds) {
      if (selectedId !== hoveredCardId) {
        focusIds.push(selectedId);
      }
    }
    return resolveHighlightedLineage(acpLineageGraph, focusIds).highlightedSessionIds;
  }, [acpLineageGraph, hoveredCardId, selectedIds]);

  const knownIdsRef = useRef<{
    canvasId: string;
    ids: Set<string>;
    artifactVersions: Map<string, number>;
    hasHydratedBundles: boolean;
  } | null>(null);
  const cleanupTimersRef = useRef<Map<string, number>>(new Map());
  const [spawningChildSessionIds, setSpawningChildSessionIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [lineageSpawnedAtByKey, setLineageSpawnedAtByKey] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );

  useEffect(() => {
    const timers = cleanupTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  useIsomorphicLayoutEffect(() => {
    const currentIds = new Set<string>();
    for (const s of visibleAcpSessions) {
      currentIds.add(s.sessionId);
    }
    const currentArtifactVersions = new Map<string, number>();
    for (const b of visibleBundles) {
      const id = b.package.manifest.id;
      currentIds.add(id);
      const artifact = b.package.manifest.artifact;
      if (artifact && typeof artifact.version === 'number') {
        currentArtifactVersions.set(id, artifact.version);
      }
    }
    const prev = knownIdsRef.current;

    // Initial mount, canvas switch, or first multi-bundle async hydration batch:
    // seed known set without triggering spurious spawn animations
    if (
      !prev ||
      prev.canvasId !== activeCanvasId ||
      (!prev.hasHydratedBundles && visibleBundles.length > 1)
    ) {
      knownIdsRef.current = {
        canvasId: activeCanvasId,
        ids: currentIds,
        artifactVersions: currentArtifactVersions,
        hasHydratedBundles: visibleBundles.length > 0,
      };
      if (cleanupTimersRef.current.size > 0) {
        for (const timer of cleanupTimersRef.current.values()) {
          window.clearTimeout(timer);
        }
        cleanupTimersRef.current.clear();
      }
      setSpawningChildSessionIds((cur) => (cur.size === 0 ? cur : new Set()));
      setLineageSpawnedAtByKey((cur) => (cur.size === 0 ? cur : new Map()));
      return;
    }

    const newlySpawned = detectNewlySpawnedLineageEdges(prev.ids, acpLineageGraph.edges);
    const updatedArtifactEdges: AcpLineageEdge[] = [];
    for (const edge of acpLineageGraph.edges) {
      if (edge.edgeKind !== 'artifact') continue;
      if (newlySpawned.some((e) => e.key === edge.key)) continue;
      const prevVer = prev.artifactVersions.get(edge.childSessionId);
      const nextVer = currentArtifactVersions.get(edge.childSessionId);
      if (prevVer !== undefined && nextVer !== undefined && nextVer > prevVer) {
        updatedArtifactEdges.push(edge);
      }
    }
    const triggeredEdges = [...newlySpawned, ...updatedArtifactEdges];
    knownIdsRef.current = {
      canvasId: activeCanvasId,
      ids: currentIds,
      artifactVersions: currentArtifactVersions,
      hasHydratedBundles: prev.hasHydratedBundles || visibleBundles.length > 0,
    };

    if (triggeredEdges.length === 0 || windowHidden || isReducedMotionPreferred()) {
      return;
    }

    const nowMs = performance.now();
    setSpawningChildSessionIds((cur) => {
      const next = new Set(cur);
      for (const edge of triggeredEdges) {
        next.add(edge.childSessionId);
      }
      return next;
    });
    setLineageSpawnedAtByKey((cur) => {
      const next = new Map(cur);
      for (const edge of triggeredEdges) {
        next.set(edge.key, nowMs);
      }
      return next;
    });

    for (const edge of triggeredEdges) {
      const existingTimer = cleanupTimersRef.current.get(edge.key);
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
      }
      const timer = window.setTimeout(() => {
        cleanupTimersRef.current.delete(edge.key);
        setSpawningChildSessionIds((cur) => {
          if (!cur.has(edge.childSessionId)) return cur;
          const next = new Set(cur);
          next.delete(edge.childSessionId);
          return next;
        });
        setLineageSpawnedAtByKey((cur) => {
          if (!cur.has(edge.key)) return cur;
          const next = new Map(cur);
          next.delete(edge.key);
          return next;
        });
      }, LINEAGE_SPAWN_REVEAL_MS + SPAWN_REVEAL_CLEANUP_BUFFER_MS);
      cleanupTimersRef.current.set(edge.key, timer);
    }
  }, [acpLineageGraph.edges, activeCanvasId, visibleAcpSessions, visibleBundles, windowHidden]);

  return {
    acpLineageGraph,
    childCountByParentId,
    parentInfoBySessionId,
    artifactSourceInfoByWidgetId,
    highlightedLineageSessionIds,
    isLineageSpotlightActive: highlightedLineageSessionIds.size > 0,
    spawningChildSessionIds,
    lineageSpawnedAtByKey,
  };
}
