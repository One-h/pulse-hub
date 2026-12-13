import type {
  AcpSessionCardRecord,
  CanvasInfo,
  CanvasLayoutItem,
  RenderedBox,
  WidgetArtifactKind,
} from '@contracts';
import type { WidgetBundleDto } from '../../../../canvas-runtime/canvasSync'; // TODO(#378)
import { getCurrentLocale, getDictionary, resolveCanvasDisplayName, type ResolvedLocale } from '@shared/i18n';
import { deriveDefaultAcpCardTitle } from '../../timeline/model/acpSessionTimeline';
import { isLayoutVisibleOnCanvas } from '../../../../canvas-runtime/canvasSync'; // TODO(#378)

export type LineageEdgeKind = 'session' | 'artifact';

export interface AcpLineageEdge {
  key: string;
  parentSessionId: string;
  childSessionId: string;
  edgeKind?: LineageEdgeKind;
  artifactKind?: WidgetArtifactKind;
}

export interface AcpLineageGraph {
  edges: AcpLineageEdge[];
  parentByChild: ReadonlyMap<string, string>;
  childrenByParent: ReadonlyMap<string, string[]>;
  familyMembersBySessionId: ReadonlyMap<string, ReadonlySet<string>>;
}

export type ParentCardStatus = 'same-canvas' | 'cross-canvas' | 'archived' | 'missing';

export interface ParentCardResolution {
  parentSessionId: string;
  status: ParentCardStatus;
  title: string;
  canvasId: string | null;
  canvasName: string | null;
  clickable: boolean;
  parentSession: AcpSessionCardRecord | null;
}

export function isActiveVisibleAcpSession(
  session: Pick<AcpSessionCardRecord, 'visible' | 'archived' | 'archivedAt'>,
): boolean {
  return Boolean(session.visible) && !session.archived && session.archivedAt == null;
}

/**
 * Derive same-canvas ACP parent-child lineage edges, optional artifact delivery edges
 * (`manifest.artifact.sourceSessionId -> widgetId`), and unified connected family sets
 * from visible, non-archived sessions and visible artifact bundles on `activeCanvasId`.
 */
export function deriveAcpLineageGraph(
  sessions: readonly AcpSessionCardRecord[],
  activeCanvasId: string,
  visibleBundles?: readonly (WidgetBundleDto & { layout?: CanvasLayoutItem | null })[],
): AcpLineageGraph {
  const byId = new Map<string, AcpSessionCardRecord>();
  for (const session of sessions) {
    if (!isActiveVisibleAcpSession(session)) continue;
    if ((session.canvasId || 'default') !== activeCanvasId) continue;
    byId.set(session.sessionId, session);
  }

  const edges: AcpLineageEdge[] = [];
  const parentByChild = new Map<string, string>();
  const childrenByParent = new Map<string, string[]>();
  const undirectedAdj = new Map<string, Set<string>>();

  const addNeighbor = (a: string, b: string) => {
    let set = undirectedAdj.get(a);
    if (!set) {
      set = new Set<string>();
      undirectedAdj.set(a, set);
    }
    set.add(b);
  };

  for (const session of byId.values()) {
    const parentId = session.parentSessionId?.trim();
    if (!parentId || parentId === session.sessionId || !byId.has(parentId)) {
      continue;
    }
    edges.push({
      key: `lineage:${parentId}->${session.sessionId}`,
      parentSessionId: parentId,
      childSessionId: session.sessionId,
      edgeKind: 'session',
    });
    parentByChild.set(session.sessionId, parentId);
    const siblings = childrenByParent.get(parentId) ?? [];
    siblings.push(session.sessionId);
    childrenByParent.set(parentId, siblings);
    addNeighbor(parentId, session.sessionId);
    addNeighbor(session.sessionId, parentId);
  }

  if (visibleBundles && visibleBundles.length > 0) {
    for (const bundle of visibleBundles) {
      if (!isLayoutVisibleOnCanvas(bundle.layout, activeCanvasId)) continue;
      const artifact = bundle.package.manifest.artifact;
      const sourceId = artifact?.sourceSessionId?.trim();
      const widgetId = bundle.package.manifest.id;
      if (!artifact || !sourceId || sourceId === widgetId || !byId.has(sourceId)) {
        continue;
      }
      edges.push({
        key: `artifact:${sourceId}->${widgetId}`,
        parentSessionId: sourceId,
        childSessionId: widgetId,
        edgeKind: 'artifact',
        artifactKind: artifact.kind,
      });
      parentByChild.set(widgetId, sourceId);
      const siblings = childrenByParent.get(sourceId) ?? [];
      siblings.push(widgetId);
      childrenByParent.set(sourceId, siblings);
      addNeighbor(sourceId, widgetId);
      addNeighbor(widgetId, sourceId);
    }
  }

  const familyMembersBySessionId = new Map<string, ReadonlySet<string>>();
  for (const startId of undirectedAdj.keys()) {
    if (familyMembersBySessionId.has(startId)) continue;
    const component = new Set<string>();
    const queue = [startId];
    component.add(startId);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      const neighbors = undirectedAdj.get(cur);
      if (!neighbors) continue;
      for (const nxt of neighbors) {
        if (!component.has(nxt)) {
          component.add(nxt);
          queue.push(nxt);
        }
      }
    }
    for (const memberId of component) {
      familyMembersBySessionId.set(memberId, component);
    }
  }

  return {
    edges,
    parentByChild,
    childrenByParent,
    familyMembersBySessionId,
  };
}

/**
 * Resolve all session IDs and edge keys belonging to the connected lineage family of any
 * hovered or selected session card.
 */
export function resolveHighlightedLineage(
  graph: AcpLineageGraph,
  activeSessionIds: string | Iterable<string> | null | undefined,
): { highlightedSessionIds: Set<string>; highlightedEdgeKeys: Set<string> } {
  const highlightedSessionIds = new Set<string>();
  const highlightedEdgeKeys = new Set<string>();

  if (!activeSessionIds) {
    return { highlightedSessionIds, highlightedEdgeKeys };
  }

  const ids = typeof activeSessionIds === 'string' ? [activeSessionIds] : activeSessionIds;

  for (const sessionId of ids) {
    const family = graph.familyMembersBySessionId.get(sessionId);
    if (!family) continue;
    for (const memberId of family) {
      highlightedSessionIds.add(memberId);
    }
  }

  if (highlightedSessionIds.size > 0) {
    for (const edge of graph.edges) {
      if (
        highlightedSessionIds.has(edge.parentSessionId) ||
        highlightedSessionIds.has(edge.childSessionId)
      ) {
        highlightedEdgeKeys.add(edge.key);
      }
    }
  }

  return { highlightedSessionIds, highlightedEdgeKeys };
}

/**
 * Count active (visible, non-archived) child sessions per `parentSessionId`.
 */
export function countActiveChildSessions(
  allSessions: readonly AcpSessionCardRecord[],
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const session of allSessions) {
    if (!isActiveVisibleAcpSession(session)) continue;
    const parentId = session.parentSessionId?.trim();
    if (!parentId || parentId === session.sessionId) continue;
    counts.set(parentId, (counts.get(parentId) ?? 0) + 1);
  }
  return counts;
}

/**
 * Resolve parent card metadata and navigation availability (same-canvas, cross-canvas, archived, or missing).
 */
export function resolveParentCardInfo(
  session: Pick<AcpSessionCardRecord, 'parentSessionId'>,
  allSessions: readonly AcpSessionCardRecord[],
  canvases: readonly CanvasInfo[],
  activeCanvasId: string,
  locale: ResolvedLocale = getCurrentLocale(),
): ParentCardResolution | null {
  const parentId = session.parentSessionId?.trim();
  if (!parentId) return null;

  const s = getDictionary(locale).acpSession;
  const parent = allSessions.find((item) => item.sessionId === parentId) ?? null;
  if (!parent) {
    return {
      parentSessionId: parentId,
      status: 'missing',
      title: s.parentUnknownTitle,
      canvasId: null,
      canvasName: null,
      clickable: false,
      parentSession: null,
    };
  }

  const title =
    parent.title?.trim() || deriveDefaultAcpCardTitle(parent.engine, parent.cwd, locale);
  const parentCanvasId = parent.canvasId || 'default';
  const canvasInfo = canvases.find((c) => c.id === parentCanvasId);
  const canvasName = canvasInfo
    ? resolveCanvasDisplayName(canvasInfo, locale)
    : parentCanvasId;

  if (!isActiveVisibleAcpSession(parent)) {
    return {
      parentSessionId: parentId,
      status: 'archived',
      title,
      canvasId: parentCanvasId,
      canvasName,
      clickable: false,
      parentSession: parent,
    };
  }

  if (parentCanvasId !== activeCanvasId) {
    return {
      parentSessionId: parentId,
      status: 'cross-canvas',
      title,
      canvasId: parentCanvasId,
      canvasName,
      clickable: true,
      parentSession: parent,
    };
  }

  return {
    parentSessionId: parentId,
    status: 'same-canvas',
    title,
    canvasId: parentCanvasId,
    canvasName,
    clickable: true,
    parentSession: parent,
  };
}

export function formatParentLineageBadgeCopy(
  info: ParentCardResolution,
  locale: ResolvedLocale = getCurrentLocale(),
): { label: string; tooltip: string } {
  const s = getDictionary(locale).acpSession;
  switch (info.status) {
    case 'same-canvas':
      return {
        label: s.parentFromLabel(info.title),
        tooltip: s.focusParentTitle(info.title),
      };
    case 'cross-canvas': {
      const canvasName = info.canvasName ?? info.canvasId ?? '';
      return {
        label: s.parentFromCrossCanvas(info.title, canvasName),
        tooltip: s.jumpParentCanvasTitle(info.title, canvasName),
      };
    }
    case 'archived':
      return {
        label: s.parentFromArchived(info.title),
        tooltip: s.archivedParentTitle(info.title),
      };
    case 'missing':
      return {
        label: s.parentFromMissing(info.title),
        tooltip: s.missingParentTitle,
      };
  }
}

export function collectFamilyRenderedBoxes(
  parentSessionId: string,
  visibleSessions: readonly AcpSessionCardRecord[],
  activeCanvasId: string,
  computeBox: (session: AcpSessionCardRecord) => RenderedBox,
): RenderedBox[] {
  const boxes: RenderedBox[] = [];
  for (const session of visibleSessions) {
    if (!isActiveVisibleAcpSession(session)) continue;
    if ((session.canvasId || 'default') !== activeCanvasId) continue;
    if (session.sessionId === parentSessionId || session.parentSessionId === parentSessionId) {
      boxes.push(computeBox(session));
    }
  }
  return boxes;
}
