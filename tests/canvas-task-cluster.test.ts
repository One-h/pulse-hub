import { describe, expect, it } from 'vitest';
import type { AcpSessionCardRecord, CanvasZone, WidgetBundle } from '@contracts';
import { canvasGeometry } from '@features/canvas';
import { computeZoneMemberships } from '../src/features/canvas/engine/canvasZones';
import {
  computePreviewClusterLayout,
  computePreviewGatherSessionArtifacts,
} from '../src/platform/preview/previewClusterLayout';

function makeSession(
  id: string,
  title: string,
  status: AcpSessionCardRecord['status'],
  updatedAt: number,
  x = 0,
  y = 0,
): AcpSessionCardRecord {
  return {
    sessionId: id,
    canvasId: 'default',
    title,
    engine: 'codex',
    cwd: '/tmp/workspace',
    archived: false,
    x,
    y,
    w: 360,
    h: 440,
    visible: true,
    zIndex: 1,
    pinned: false,
    status,
    permissionMode: 'ask',
    autoDeliverArtifacts: true,
    observerPaused: false,
    timeline: [],
    createdAt: 100,
    updatedAt,
  };
}

function makeArtifactBundle(
  widgetId: string,
  artifactId: string,
  sourceSessionId: string | null,
  version = 1,
  sourceMtimeMs = 1000,
  x = 0,
  y = 0,
): WidgetBundle {
  return {
    package: {
      manifest: {
        schemaVersion: '1.0',
        id: widgetId,
        name: artifactId,
        version: '0.1.0',
        author: 'test',
        renderer: 'schema',
        defaultSize: { w: 380, h: 260 },
        topics: [],
        sources: [],
        permissions: { network: [] },
        configSchema: {},
        actions: [],
        allowAiRead: true,
        artifact: {
          kind: 'rich',
          artifactId,
          sourceSessionId,
          version,
          sourceMtimeMs,
          archivedAt: null,
          archivedFromCanvasId: null,
        },
      },
      viewJs: 'export function render() { return false; }',
    },
    layout: {
      canvasId: 'default',
      widgetId,
      x,
      y,
      w: 380,
      h: 260,
      visible: true,
      zIndex: 1,
      pinned: false,
    },
    state: null,
    config: null,
    allowAiRead: true,
  };
}

describe('canvas task cluster auto-zones & collapse', () => {
  it('reconciles auto-managed zone-task-* frames without overwriting manual zones and preserves collapsed state', () => {
    const manualZone: CanvasZone = {
      id: 'zone-manual-1',
      canvasId: 'default',
      title: '我的手动分区',
      color: 'violet',
      x: 40,
      y: 40,
      w: 500,
      h: 360,
      zIndex: 2,
      collapsed: false,
      updatedAt: 100,
    };
    const existingTaskZone: CanvasZone = {
      id: 'zone-task-acp-1',
      canvasId: 'default',
      title: '旧任务名',
      color: 'gray',
      x: 60,
      y: 80,
      w: 600,
      h: 400,
      zIndex: 3,
      collapsed: true,
      updatedAt: 100,
    };
    const staleTaskZone: CanvasZone = {
      id: 'zone-task-acp-stale',
      canvasId: 'default',
      title: '已归档任务',
      color: 'green',
      x: 900,
      y: 900,
      w: 400,
      h: 300,
      zIndex: 4,
      collapsed: false,
      updatedAt: 100,
    };

    const next = canvasGeometry.reconcileAutoTaskZones({
      canvasId: 'default',
      existingZones: [manualZone, existingTaskZone, staleTaskZone],
      specs: [
        {
          id: 'zone-task-acp-1',
          title: '运行中任务一',
          color: 'blue',
          boxes: [
            { x: 100, y: 140, width: 362, height: 472 },
            { x: 500, y: 140, width: 382, height: 318 },
          ],
        },
        {
          id: 'zone-task-acp-2',
          title: '已完成任务二',
          color: 'green',
          boxes: [
            { x: 100, y: 740, width: 362, height: 472 },
            { x: 500, y: 740, width: 382, height: 318 },
          ],
        },
      ],
      nowMs: 2000,
    });

    expect(canvasGeometry.isTaskZoneId('zone-task-acp-1')).toBe(true);
    expect(canvasGeometry.isTaskZoneId('zone-manual-1')).toBe(false);

    // Manual zone untouched, stale auto zone dropped, new auto zone created, collapsed preserved
    expect(next.map((z) => z.id)).toEqual(['zone-manual-1', 'zone-task-acp-1', 'zone-task-acp-2']);
    expect(next[0]).toEqual(manualZone);
    expect(next[1].title).toBe('运行中任务一');
    expect(next[1].color).toBe('blue');
    expect(next[1].collapsed).toBe(true);
    expect(next[1].zIndex).toBe(3);
    expect(next[2].title).toBe('已完成任务二');
    expect(next[2].color).toBe('green');
    expect(next[2].collapsed).toBe(false);

    // Verify collapsed task zone hides all cards whose centers fall inside it
    const memberships = computeZoneMemberships(
      [next[1], next[2]],
      [
        {
          id: 'acp-1',
          kind: 'acp',
          layout: { canvasId: 'default', widgetId: 'acp-1', x: 100, y: 140, w: 360, h: 440, visible: true, zIndex: 1, pinned: false },
          box: { x: 100, y: 140, width: 362, height: 472 },
          pinned: false,
        },
        {
          id: 'art-1',
          kind: 'widget',
          layout: { canvasId: 'default', widgetId: 'art-1', x: 500, y: 140, w: 380, h: 260, visible: true, zIndex: 2, pinned: false },
          box: { x: 500, y: 140, width: 382, height: 318 },
          pinned: false,
        },
        {
          id: 'acp-2',
          kind: 'acp',
          layout: { canvasId: 'default', widgetId: 'acp-2', x: 100, y: 740, w: 360, h: 440, visible: true, zIndex: 3, pinned: false },
          box: { x: 100, y: 740, width: 362, height: 472 },
          pinned: false,
        },
      ],
    );
    expect(memberships.collapsedCardIds.has('acp-1')).toBe(true);
    expect(memberships.collapsedCardIds.has('art-1')).toBe(true);
    expect(memberships.collapsedCardIds.has('acp-2')).toBe(false);
  });

  it('clusters preview sessions with observer priority, active status first, and gathers scattered artifacts', () => {
    const sRun = makeSession('acp-run', '活跃任务', 'running', 1000, 2600, 1400);
    const sDone = makeSession('acp-done', '已完成任务', 'done', 9000, -400, 200);
    const obsArt = makeArtifactBundle(
      'com.pulsehub.artifact.observer-acp-run',
      'observer-acp-run',
      'acp-run',
      1,
      1000,
      3200,
      -500,
    );
    const reportArt = makeArtifactBundle(
      'com.pulsehub.artifact.run-report',
      'run-report',
      'acp-run',
      2,
      2000,
      -900,
      1900,
    );
    const doneArt = makeArtifactBundle(
      'com.pulsehub.artifact.done-doc',
      'done-doc',
      'acp-done',
      1,
      5000,
      1800,
      2400,
    );

    const outcome = computePreviewClusterLayout({
      canvasId: 'default',
      bundles: [reportArt, obsArt, doneArt],
      sessions: [sDone, sRun],
      syncZones: true,
    });

    const runLayout = outcome.acpSessions.find((s) => s.widgetId === 'acp-run')!;
    const doneLayout = outcome.acpSessions.find((s) => s.widgetId === 'acp-done')!;
    const obsLayout = outcome.widgets.find((w) => w.widgetId === 'com.pulsehub.artifact.observer-acp-run')!;
    const reportLayout = outcome.widgets.find((w) => w.widgetId === 'com.pulsehub.artifact.run-report')!;

    expect(runLayout.y).toBeLessThan(doneLayout.y);
    expect(obsLayout.y).toBe(runLayout.y);
    expect(reportLayout.y).toBe(runLayout.y);
    expect(runLayout.x).toBeLessThan(obsLayout.x);
    expect(obsLayout.x).toBeLessThan(reportLayout.x);
    expect(outcome.taskZones.map((z) => ({ id: z.id, color: z.color }))).toEqual([
      { id: 'zone-task-acp-run', color: 'blue' },
      { id: 'zone-task-acp-done', color: 'green' },
    ]);

    // Scatter reportArt far away and gather around sRun
    const gathered = computePreviewGatherSessionArtifacts({
      canvasId: 'default',
      session: { ...sRun, x: 100, y: 140 },
      bundles: [
        { ...obsArt, layout: { ...obsArt.layout!, x: 2500, y: 1600 } },
        { ...reportArt, layout: { ...reportArt.layout!, x: -1200, y: 2200 } },
        doneArt,
      ],
      sessions: [{ ...sRun, x: 100, y: 140 }, { ...sDone, x: 100, y: 900 }],
    });
    expect(gathered.movedWidgets).toHaveLength(2);
    expect(gathered.movedWidgets[0].widgetId).toBe('com.pulsehub.artifact.observer-acp-run');
    expect(gathered.movedWidgets[0].x).toBeGreaterThan(100 + 360);
    expect(gathered.movedWidgets[1].x).toBeGreaterThan(gathered.movedWidgets[0].x);
  });
});
