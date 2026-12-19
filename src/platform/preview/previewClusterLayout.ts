import {
  ACP_CARD_MIN_CONTENT_HEIGHT,
  ARTIFACT_SOURCE_BAR_CHROME_HEIGHT,
  CANVAS_RECOMMENDED_GAP,
  CANVAS_SAFE_ORIGIN_X,
  CANVAS_SAFE_ORIGIN_Y,
  TASK_ZONE_ID_PREFIX,
  WIDGET_ACTION_BAR_HEIGHT,
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
  type AcpSessionCardRecord,
  type AcpSessionStatus,
  type CanvasLayoutItem,
  type CanvasZoneColor,
  type RenderedBox,
  type WidgetBundle,
} from '@contracts';
import {
  isPreviewAcpObserverSessionId,
  PREVIEW_ACP_DRAWER_SESSION_ID,
} from './previewHelpers';

const GRID_SNAP = 20;
const ZONE_HEADER_HEIGHT = 38;
const ZONE_PADDING_X = 24;
const ZONE_PADDING_TOP = 16;
const ZONE_PADDING_BOTTOM = 24;
const ZONE_MIN_WIDTH = 280;
const ZONE_MIN_HEIGHT = 180;

function snap(v: number): number {
  const s = Math.round(v / GRID_SNAP) * GRID_SNAP;
  return s === 0 ? 0 : s;
}

function snapAfter(raw: number, minPos: number): number {
  const s = snap(raw);
  if (s < minPos) {
    const c = Math.ceil(minPos / GRID_SNAP) * GRID_SNAP;
    return c === 0 ? 0 : c;
  }
  return s;
}

function floorToGrid(v: number): number {
  const f = Math.floor(v / GRID_SNAP) * GRID_SNAP;
  return f === 0 ? 0 : f;
}

function ceilToGrid(v: number): number {
  const c = Math.ceil(v / GRID_SNAP) * GRID_SNAP;
  return c === 0 ? 0 : c;
}

export function previewTaskZoneIdForSession(sessionId: string): string {
  return `${TASK_ZONE_ID_PREFIX}${sessionId.trim()}`;
}

export function isPreviewTaskZoneId(zoneId: string): boolean {
  return zoneId.trim().startsWith(TASK_ZONE_ID_PREFIX);
}

export function previewStatusToZoneColor(status: AcpSessionStatus): CanvasZoneColor {
  switch (status) {
    case 'running':
      return 'blue';
    case 'waiting':
    case 'error':
      return 'orange';
    case 'done':
      return 'green';
    case 'idle':
    default:
      return 'gray';
  }
}

function isObserverBundle(bundle: WidgetBundle): boolean {
  const aid = bundle.package.manifest.artifact?.artifactId?.trim() ?? '';
  if (aid.startsWith('observer-')) return true;
  return bundle.package.manifest.id.trim().startsWith('com.pulsehub.artifact.observer-');
}

function computeWidgetOuterSize(bundle: WidgetBundle, w: number, h: number): { ow: number; oh: number } {
  const hasActions = (bundle.package.manifest.actions ?? []).length > 0;
  const isArtifact = Boolean(bundle.package.manifest.artifact);
  const chromeH =
    WIDGET_HEADER_HEIGHT +
    WIDGET_FRAME_BORDER_PX +
    (hasActions ? WIDGET_ACTION_BAR_HEIGHT : 0) +
    (isArtifact ? ARTIFACT_SOURCE_BAR_CHROME_HEIGHT : 0);
  return {
    ow: w + WIDGET_FRAME_BORDER_PX,
    oh: h + chromeH,
  };
}

function computeAcpOuterBox(s: AcpSessionCardRecord): RenderedBox {
  return {
    x: s.x,
    y: s.y,
    width: s.w + WIDGET_FRAME_BORDER_PX,
    height: Math.max(ACP_CARD_MIN_CONTENT_HEIGHT, s.h) + WIDGET_HEADER_HEIGHT + WIDGET_FRAME_BORDER_PX,
  };
}

export function previewZoneBoundsFromBoxes(
  boxes: readonly RenderedBox[],
): { x: number; y: number; w: number; h: number } | null {
  if (boxes.length === 0) return null;
  let minX = boxes[0].x;
  let minY = boxes[0].y;
  let maxR = boxes[0].x + boxes[0].width;
  let maxB = boxes[0].y + boxes[0].height;
  for (let i = 1; i < boxes.length; i += 1) {
    const b = boxes[i];
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxR = Math.max(maxR, b.x + b.width);
    maxB = Math.max(maxB, b.y + b.height);
  }
  const x = floorToGrid(minX - ZONE_PADDING_X);
  const y = floorToGrid(minY - ZONE_HEADER_HEIGHT - ZONE_PADDING_TOP);
  const right = ceilToGrid(maxR + ZONE_PADDING_X);
  const bottom = ceilToGrid(maxB + ZONE_PADDING_BOTTOM);
  return {
    x,
    y,
    w: Math.max(ZONE_MIN_WIDTH, right - x),
    h: Math.max(ZONE_MIN_HEIGHT, bottom - y),
  };
}

interface PreviewWidgetCand {
  bundle: WidgetBundle;
  id: string;
  w: number;
  h: number;
  ow: number;
  oh: number;
  isArtifact: boolean;
  isObserver: boolean;
  sourceSessionId: string | null;
  version: number;
  updatedAt: number;
}

function priorityTier(status: AcpSessionStatus): number {
  if (status === 'running' || status === 'waiting') return 0;
  if (status === 'error') return 1;
  return 2;
}

function sortClusterArtifacts(list: PreviewWidgetCand[]): void {
  list.sort((a, b) => {
    if (a.isObserver !== b.isObserver) return a.isObserver ? -1 : 1;
    if (a.isObserver && b.isObserver) {
      const aAid = a.bundle.package.manifest.artifact?.artifactId ?? a.id;
      const bAid = b.bundle.package.manifest.artifact?.artifactId ?? b.id;
      return aAid.localeCompare(bAid) || a.id.localeCompare(b.id);
    }
    if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
    if (b.version !== a.version) return b.version - a.version;
    return a.id.localeCompare(b.id);
  });
}

function isEligibleSession(s: AcpSessionCardRecord, cid: string): boolean {
  if (s.sessionId === PREVIEW_ACP_DRAWER_SESSION_ID || isPreviewAcpObserverSessionId(s.sessionId)) {
    return false;
  }
  if (!s.visible || s.archived || s.archivedAt != null || s.pinned) return false;
  return (s.canvasId || 'default') === cid;
}

export interface PreviewTaskZonePlan {
  id: string;
  sessionId: string;
  title: string;
  color: CanvasZoneColor;
  x: number;
  y: number;
  w: number;
  h: number;
}

export function computePreviewClusterLayout(params: {
  canvasId: string;
  bundles: readonly WidgetBundle[];
  sessions: readonly AcpSessionCardRecord[];
  columns?: number | null;
  syncZones: boolean;
}): {
  widgets: CanvasLayoutItem[];
  acpSessions: CanvasLayoutItem[];
  taskZones: PreviewTaskZonePlan[];
} {
  const { canvasId: cid, bundles, sessions, syncZones } = params;
  const gap = CANVAS_RECOMMENDED_GAP;
  const eligibleSessions = sessions.filter((s) => isEligibleSession(s, cid));
  const eligibleSessionIds = new Set(eligibleSessions.map((s) => s.sessionId));

  const artifactsBySession = new Map<string, PreviewWidgetCand[]>();
  const standaloneWidgets: PreviewWidgetCand[] = [];
  const orphanArtifacts: PreviewWidgetCand[] = [];

  for (const b of bundles) {
    const art = b.package.manifest.artifact;
    if (art?.archivedAt != null) continue;
    if (!b.layout || !b.layout.visible || (b.layout.canvasId ?? cid) !== cid || b.layout.pinned) {
      continue;
    }
    const w = b.layout.w > 0 ? b.layout.w : b.package.manifest.defaultSize.w;
    const h = b.layout.h > 0 ? b.layout.h : b.package.manifest.defaultSize.h;
    const { ow, oh } = computeWidgetOuterSize(b, w, h);
    const sid = art?.sourceSessionId?.trim() || null;
    const cand: PreviewWidgetCand = {
      bundle: b,
      id: b.package.manifest.id,
      w,
      h,
      ow,
      oh,
      isArtifact: Boolean(art),
      isObserver: isObserverBundle(b),
      sourceSessionId: sid,
      version: art?.version ?? 0,
      updatedAt: art?.sourceMtimeMs ?? 0,
    };
    if (sid && eligibleSessionIds.has(sid)) {
      const list = artifactsBySession.get(sid) ?? [];
      list.push(cand);
      artifactsBySession.set(sid, list);
    } else if (cand.isArtifact) {
      orphanArtifacts.push(cand);
    } else {
      standaloneWidgets.push(cand);
    }
  }

  const clusters = eligibleSessions.map((session) => {
    const linked = artifactsBySession.get(session.sessionId) ?? [];
    sortClusterArtifacts(linked);
    const latestArtTs = linked.reduce((m, a) => Math.max(m, a.updatedAt), 0);
    return {
      session,
      artifacts: linked,
      tier: priorityTier(session.status ?? 'idle'),
      latestActivity: Math.max(session.updatedAt ?? 0, latestArtTs),
    };
  });

  clusters.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (b.latestActivity !== a.latestActivity) return b.latestActivity - a.latestActivity;
    return a.session.sessionId.localeCompare(b.session.sessionId);
  });
  standaloneWidgets.sort((a, b) => a.id.localeCompare(b.id));
  sortClusterArtifacts(orphanArtifacts);

  const widgets: CanvasLayoutItem[] = [];
  const acpSessions: CanvasLayoutItem[] = [];
  const taskZones: PreviewTaskZonePlan[] = [];
  let zCounter = 0;

  const zoneTopOverhead = ceilToGrid(ZONE_HEADER_HEIGHT + ZONE_PADDING_TOP);
  const zonedOriginX = snapAfter(
    CANVAS_SAFE_ORIGIN_X + ZONE_PADDING_X,
    CANVAS_SAFE_ORIGIN_X + ZONE_PADDING_X,
  );
  const baseOriginX = syncZones ? zonedOriginX : CANVAS_SAFE_ORIGIN_X;
  const clusterRowCols = Math.max(2, params.columns ?? 4);
  const gridCols = Math.max(1, params.columns ?? 3);

  let cursorY = CANVAS_SAFE_ORIGIN_Y;
  let minY = CANVAS_SAFE_ORIGIN_Y;
  let hasPlaced = false;

  const placeWidgetGrid = (list: PreviewWidgetCand[], startY: number): number => {
    if (list.length === 0) return startY;
    const rows = Math.ceil(list.length / gridCols);
    const colWidths = new Array<number>(gridCols).fill(0);
    const rowHeights = new Array<number>(rows).fill(0);
    list.forEach((c, i) => {
      const col = i % gridCols;
      const row = Math.floor(i / gridCols);
      colWidths[col] = Math.max(colWidths[col], c.ow);
      rowHeights[row] = Math.max(rowHeights[row], c.oh);
    });
    const colX = new Array<number>(gridCols).fill(CANVAS_SAFE_ORIGIN_X);
    for (let c = 1; c < gridCols; c += 1) {
      const prevEnd = colX[c - 1] + colWidths[c - 1];
      colX[c] = snapAfter(prevEnd + gap, prevEnd);
    }
    const rowY = new Array<number>(rows).fill(startY);
    for (let r = 1; r < rows; r += 1) {
      const prevEnd = rowY[r - 1] + rowHeights[r - 1];
      rowY[r] = snapAfter(prevEnd + gap, prevEnd);
    }
    let maxBottom = startY;
    list.forEach((c, i) => {
      const col = i % gridCols;
      const row = Math.floor(i / gridCols);
      zCounter += 1;
      widgets.push({
        canvasId: cid,
        widgetId: c.id,
        x: colX[col],
        y: rowY[row],
        w: c.w,
        h: c.h,
        visible: true,
        zIndex: zCounter,
        pinned: false,
      });
      maxBottom = Math.max(maxBottom, rowY[row] + c.oh);
    });
    return maxBottom;
  };

  let idx = 0;
  while (idx < clusters.length) {
    const cluster = clusters[idx];
    if (cluster.artifacts.length === 0) {
      let runEnd = idx + 1;
      while (
        runEnd < clusters.length &&
        clusters[runEnd].artifacts.length === 0 &&
        clusters[runEnd].tier === cluster.tier
      ) {
        runEnd += 1;
      }
      const solo = clusters.slice(idx, runEnd);
      const rowStartY = snapAfter(cursorY, minY);
      const rows = Math.ceil(solo.length / gridCols);
      const colWidths = new Array<number>(gridCols).fill(0);
      const rowHeights = new Array<number>(rows).fill(0);
      solo.forEach((item, sIdx) => {
        const col = sIdx % gridCols;
        const row = Math.floor(sIdx / gridCols);
        const box = computeAcpOuterBox(item.session);
        colWidths[col] = Math.max(colWidths[col], box.width);
        rowHeights[row] = Math.max(rowHeights[row], box.height);
      });
      const colX = new Array<number>(gridCols).fill(baseOriginX);
      for (let c = 1; c < gridCols; c += 1) {
        const prevEnd = colX[c - 1] + colWidths[c - 1];
        colX[c] = snapAfter(prevEnd + gap, prevEnd);
      }
      const rowY = new Array<number>(rows).fill(rowStartY);
      for (let r = 1; r < rows; r += 1) {
        const prevEnd = rowY[r - 1] + rowHeights[r - 1];
        rowY[r] = snapAfter(prevEnd + gap, prevEnd);
      }
      let sectionBottom = rowStartY;
      solo.forEach((item, sIdx) => {
        const col = sIdx % gridCols;
        const row = Math.floor(sIdx / gridCols);
        zCounter += 1;
        const s = item.session;
        const box = computeAcpOuterBox(s);
        acpSessions.push({
          canvasId: cid,
          widgetId: s.sessionId,
          x: colX[col],
          y: rowY[row],
          w: s.w,
          h: s.h,
          visible: true,
          zIndex: zCounter,
          pinned: false,
        });
        sectionBottom = Math.max(sectionBottom, rowY[row] + box.height);
      });
      hasPlaced = true;
      minY = sectionBottom;
      cursorY = sectionBottom + gap;
      idx = runEnd;
      continue;
    }

    const desiredCardY = syncZones
      ? snapAfter(cursorY + zoneTopOverhead, minY + zoneTopOverhead)
      : snapAfter(cursorY, minY);
    const s = cluster.session;
    const sBox = computeAcpOuterBox(s);
    zCounter += 1;
    acpSessions.push({
      canvasId: cid,
      widgetId: s.sessionId,
      x: baseOriginX,
      y: desiredCardY,
      w: s.w,
      h: s.h,
      visible: true,
      zIndex: zCounter,
      pinned: false,
    });
    const clusterBoxes: RenderedBox[] = [
      { x: baseOriginX, y: desiredCardY, width: sBox.width, height: sBox.height },
    ];

    const artCols = Math.max(1, clusterRowCols - 1);
    const artOriginX = snapAfter(baseOriginX + sBox.width + gap, baseOriginX + sBox.width);
    const artRows = Math.ceil(cluster.artifacts.length / artCols);
    const artColWidths = new Array<number>(artCols).fill(0);
    const artRowHeights = new Array<number>(artRows).fill(0);
    cluster.artifacts.forEach((a, aIdx) => {
      const col = aIdx % artCols;
      const row = Math.floor(aIdx / artCols);
      artColWidths[col] = Math.max(artColWidths[col], a.ow);
      artRowHeights[row] = Math.max(artRowHeights[row], a.oh);
    });
    const artColX = new Array<number>(artCols).fill(artOriginX);
    for (let c = 1; c < artCols; c += 1) {
      const prevEnd = artColX[c - 1] + artColWidths[c - 1];
      artColX[c] = snapAfter(prevEnd + gap, prevEnd);
    }
    const artRowY = new Array<number>(artRows).fill(desiredCardY);
    for (let r = 1; r < artRows; r += 1) {
      const prevEnd = artRowY[r - 1] + artRowHeights[r - 1];
      artRowY[r] = snapAfter(prevEnd + gap, prevEnd);
    }

    let clusterBottom = desiredCardY + sBox.height;
    cluster.artifacts.forEach((a, aIdx) => {
      const col = aIdx % artCols;
      const row = Math.floor(aIdx / artCols);
      const x = artColX[col];
      const y = artRowY[row];
      zCounter += 1;
      widgets.push({
        canvasId: cid,
        widgetId: a.id,
        x,
        y,
        w: a.w,
        h: a.h,
        visible: true,
        zIndex: zCounter,
        pinned: false,
      });
      clusterBoxes.push({ x, y, width: a.ow, height: a.oh });
      clusterBottom = Math.max(clusterBottom, y + a.oh);
    });

    if (syncZones) {
      const bounds = previewZoneBoundsFromBoxes(clusterBoxes);
      if (bounds) {
        taskZones.push({
          id: previewTaskZoneIdForSession(s.sessionId),
          sessionId: s.sessionId,
          title: s.title?.trim() || s.sessionId,
          color: previewStatusToZoneColor(s.status ?? 'idle'),
          ...bounds,
        });
        const zoneBandGap = Math.max(gap * 2, 140);
        minY = bounds.y + bounds.h + zoneBandGap;
        cursorY = minY;
      } else {
        minY = clusterBottom;
        cursorY = clusterBottom + gap;
      }
    } else {
      minY = clusterBottom;
      cursorY = clusterBottom + gap;
    }

    hasPlaced = true;
    idx += 1;
  }

  const sectionGap = Math.max(36, gap * 1.5);
  if (standaloneWidgets.length > 0) {
    const startY = hasPlaced ? snapAfter(minY + sectionGap, minY + gap) : CANVAS_SAFE_ORIGIN_Y;
    minY = placeWidgetGrid(standaloneWidgets, startY);
    hasPlaced = true;
  }
  if (orphanArtifacts.length > 0) {
    const startY = hasPlaced ? snapAfter(minY + sectionGap, minY + gap) : CANVAS_SAFE_ORIGIN_Y;
    placeWidgetGrid(orphanArtifacts, startY);
  }

  return { widgets, acpSessions, taskZones };
}

function overlapsWithGap(
  x: number,
  y: number,
  w: number,
  h: number,
  occupied: readonly RenderedBox[],
  gap: number,
): boolean {
  for (const b of occupied) {
    const ox = x < b.x + b.width + gap && x + w + gap > b.x;
    const oy = y < b.y + b.height + gap && y + h + gap > b.y;
    if (ox && oy) return true;
  }
  return false;
}

export function computePreviewGatherSessionArtifacts(params: {
  canvasId: string;
  session: AcpSessionCardRecord;
  bundles: readonly WidgetBundle[];
  sessions: readonly AcpSessionCardRecord[];
}): {
  movedWidgets: CanvasLayoutItem[];
  clusterBoxes: RenderedBox[];
} {
  const { canvasId: cid, session, bundles, sessions } = params;
  const gap = CANVAS_RECOMMENDED_GAP;
  const linked: PreviewWidgetCand[] = [];
  const linkedIds = new Set<string>();
  const occupied: RenderedBox[] = [computeAcpOuterBox(session)];

  for (const b of bundles) {
    const art = b.package.manifest.artifact;
    if (art?.archivedAt != null) continue;
    if (!b.layout || !b.layout.visible || (b.layout.canvasId ?? cid) !== cid || b.layout.pinned) {
      continue;
    }
    const w = b.layout.w > 0 ? b.layout.w : b.package.manifest.defaultSize.w;
    const h = b.layout.h > 0 ? b.layout.h : b.package.manifest.defaultSize.h;
    const { ow, oh } = computeWidgetOuterSize(b, w, h);
    if (art?.sourceSessionId?.trim() === session.sessionId) {
      linkedIds.add(b.package.manifest.id);
      linked.push({
        bundle: b,
        id: b.package.manifest.id,
        w,
        h,
        ow,
        oh,
        isArtifact: true,
        isObserver: isObserverBundle(b),
        sourceSessionId: session.sessionId,
        version: art.version ?? 0,
        updatedAt: art.sourceMtimeMs ?? 0,
      });
    } else {
      occupied.push({ x: b.layout.x, y: b.layout.y, width: ow, height: oh });
    }
  }

  if (linked.length === 0) {
    return { movedWidgets: [], clusterBoxes: [] };
  }
  sortClusterArtifacts(linked);

  for (const other of sessions) {
    if (other.sessionId === session.sessionId || !isEligibleSession(other, cid)) continue;
    occupied.push(computeAcpOuterBox(other));
  }

  const sessionBox = computeAcpOuterBox(session);
  const baseX = snapAfter(sessionBox.x + sessionBox.width + gap, sessionBox.x + sessionBox.width);
  const baseY = snap(sessionBox.y);
  let curX = baseX;
  let curY = baseY;
  let rowMaxH = 0;
  let rowCount = 0;
  let maxZ = bundles.reduce((m, b) => Math.max(m, b.layout?.zIndex ?? 0), session.zIndex ?? 0);

  const movedWidgets: CanvasLayoutItem[] = [];
  const clusterBoxes: RenderedBox[] = [sessionBox];

  for (const cand of linked) {
    if (rowCount >= 3) {
      curY = snapAfter(curY + rowMaxH + gap, curY + rowMaxH);
      curX = baseX;
      rowMaxH = 0;
      rowCount = 0;
    }
    let chosenX = curX;
    let chosenY = curY;
    if (overlapsWithGap(chosenX, chosenY, cand.ow, cand.oh, occupied, gap * 0.5)) {
      let found = false;
      for (let rStep = 0; rStep < 40 && !found; rStep += 1) {
        const tryY = snap(baseY + rStep * 60);
        for (let cStep = 0; cStep < 12; cStep += 1) {
          const tryX = snap(baseX + cStep * (Math.max(cand.ow, 320) + gap));
          if (!overlapsWithGap(tryX, tryY, cand.ow, cand.oh, occupied, gap * 0.5)) {
            chosenX = tryX;
            chosenY = tryY;
            found = true;
            break;
          }
        }
      }
    }
    const placedBox: RenderedBox = { x: chosenX, y: chosenY, width: cand.ow, height: cand.oh };
    occupied.push(placedBox);
    clusterBoxes.push(placedBox);
    maxZ += 1;
    movedWidgets.push({
      canvasId: cid,
      widgetId: cand.id,
      x: chosenX,
      y: chosenY,
      w: cand.w,
      h: cand.h,
      visible: true,
      zIndex: maxZ,
      pinned: false,
    });
    rowMaxH = Math.max(rowMaxH, cand.oh);
    curX = snapAfter(chosenX + cand.ow + gap, chosenX + cand.ow);
    rowCount += 1;
  }

  return { movedWidgets, clusterBoxes };
}
