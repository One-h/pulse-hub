import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AcpSessionCard } from '@features/agent/session/components/AcpSessionCard';
import { createInitialAcpRuntimeState } from '@features/agent/timeline/model/acp-timeline/hydration';
import { parseViewportZoomShortcut } from '../src/features/canvas/engine/canvasShortcuts';
import {
  computeDiveInViewport,
  computeSemanticZoomCompensation,
  resolveSemanticZoomLod,
} from '../src/features/canvas/engine/semanticZoom';
import { extractAcpSemanticModel } from '../src/features/agent/session/model/acpSemantic';
import { extractArtifactSemanticModel } from '../src/features/artifacts/model/artifactSemantic';
import { extractWidgetSemanticModel } from '../src/features/widgets/frame/widgetSemantic';
import {
  applyCanvasWheelToViewport,
  clampScale,
  MIN_SCALE,
  zoomViewportAt,
  type ViewportState,
} from '../src/features/canvas/engine/Viewport';
import { HybridCanvas } from '../src/app/workspace/HybridCanvas';
import type { AcpSessionCardRecord, WidgetBundle } from '@contracts';
import { toPlainRecord } from '@shared/lib/plainRecord';
import { I18nProvider } from '@shared/i18n';
import { THEMES } from '@shared/theme/tokens';

function makeWidgetBundle(
  overrides: Partial<WidgetBundle['package']['manifest']> & {
    state?: Record<string, unknown>;
    x?: number;
    y?: number;
    w?: number;
    h?: number;
    pinned?: boolean;
  } = {},
): WidgetBundle {
  const id = overrides.id ?? 'com.pulsehub.demo-monitor';
  return {
    package: {
      manifest: {
        schemaVersion: '1.0',
        id,
        name: overrides.name ?? 'System Health',
        version: '1.0.0',
        author: 'test',
        renderer: overrides.renderer ?? 'schema',
        defaultSize: { w: overrides.w ?? 320, h: overrides.h ?? 200 },
        topics: overrides.topics ?? [],
        sources: overrides.sources ?? [],
        permissions: overrides.permissions ?? { network: [] },
        configSchema: overrides.configSchema ?? {},
        actions: overrides.actions ?? [],
        artifact: overrides.artifact ?? null,
        i18n: overrides.i18n,
      },
    },
    state: overrides.state
      ? { widgetId: id, state: overrides.state, updatedAt: 1000 }
      : null,
    layout: {
      canvasId: 'default',
      widgetId: id,
      x: overrides.x ?? 80,
      y: overrides.y ?? 100,
      w: overrides.w ?? 320,
      h: overrides.h ?? 200,
      visible: true,
      zIndex: 1,
      pinned: overrides.pinned ?? false,
    },
    allowAiRead: true,
  };
}

function makeAcpSession(overrides: Partial<AcpSessionCardRecord> = {}): AcpSessionCardRecord {
  return {
    sessionId: overrides.sessionId ?? 'acp-1',
    canvasId: overrides.canvasId ?? 'default',
    title: overrides.title ?? 'Refactor Zoom',
    engine: overrides.engine ?? 'codex',
    cwd: overrides.cwd ?? '/Users/dev/pulse-hub',
    x: overrides.x ?? 480,
    y: overrides.y ?? 100,
    w: overrides.w ?? 360,
    h: overrides.h ?? 280,
    visible: true,
    zIndex: 2,
    pinned: overrides.pinned ?? false,
    status: overrides.status ?? 'idle',
    timeline: overrides.timeline ?? [],
    archivedAt: null,
    createdAt: 1000,
    updatedAt: 1000,
  };
}

describe('L1: Viewport MIN_SCALE (10%) & Semantic Zoom LOD', () => {
  it('relaxes MIN_SCALE to 0.1 and smoothly zooms down to 10% without drifting below', () => {
    expect(MIN_SCALE).toBe(0.1);
    expect(clampScale(0.05)).toBe(0.1);
    expect(clampScale(0.1)).toBe(0.1);

    let vp: ViewportState = { offsetX: 0, offsetY: 0, scale: 1 };
    for (let i = 0; i < 40; i += 1) {
      vp = applyCanvasWheelToViewport(vp, {
        deltaX: 0,
        deltaY: 24,
        ctrlKey: true,
        cursorX: 640,
        cursorY: 400,
      });
    }
    expect(vp.scale).toBe(0.1);
    expect(zoomViewportAt(vp, 0.88, 640, 400)).toBe(vp);
  });

  it('parses Cmd/Ctrl + -, =/+, and 0 zoom keyboard shortcuts cleanly', () => {
    expect(
      parseViewportZoomShortcut({
        key: '-',
        code: 'Minus',
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toBe('out');
    expect(
      parseViewportZoomShortcut({
        key: '+',
        code: 'Equal',
        metaKey: false,
        ctrlKey: true,
        altKey: false,
        shiftKey: true,
      }),
    ).toBe('in');
    expect(
      parseViewportZoomShortcut({
        key: '0',
        code: 'Digit0',
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toBe('reset');
    expect(
      parseViewportZoomShortcut({
        key: '-',
        code: 'Minus',
        metaKey: true,
        ctrlKey: false,
        altKey: true,
        shiftKey: false,
      }),
    ).toBeNull();
  });

  it('resolves three LOD levels with hysteresis around 52%-56% and 26%-30%', () => {
    // Initial classification without previousLod
    expect(resolveSemanticZoomLod(1.0)).toBe('detail');
    expect(resolveSemanticZoomLod(0.55)).toBe('detail');
    expect(resolveSemanticZoomLod(0.54)).toBe('summary');
    expect(resolveSemanticZoomLod(0.28)).toBe('summary');
    expect(resolveSemanticZoomLod(0.27)).toBe('overview');
    expect(resolveSemanticZoomLod(0.1)).toBe('overview');

    // Hysteresis between detail and summary (< 0.52 out, > 0.56 in)
    expect(resolveSemanticZoomLod(0.54, 'detail')).toBe('detail');
    expect(resolveSemanticZoomLod(0.52, 'detail')).toBe('detail');
    expect(resolveSemanticZoomLod(0.519, 'detail')).toBe('summary');
    expect(resolveSemanticZoomLod(0.53, 'summary')).toBe('summary');
    expect(resolveSemanticZoomLod(0.56, 'summary')).toBe('summary');
    expect(resolveSemanticZoomLod(0.561, 'summary')).toBe('detail');

    // Hysteresis between summary and overview (< 0.26 out, > 0.30 in)
    expect(resolveSemanticZoomLod(0.27, 'summary')).toBe('summary');
    expect(resolveSemanticZoomLod(0.26, 'summary')).toBe('summary');
    expect(resolveSemanticZoomLod(0.259, 'summary')).toBe('overview');
    expect(resolveSemanticZoomLod(0.27, 'overview')).toBe('overview');
    expect(resolveSemanticZoomLod(0.3, 'overview')).toBe('overview');
    expect(resolveSemanticZoomLod(0.301, 'overview')).toBe('summary');

    // Rapid direct jumps
    expect(resolveSemanticZoomLod(0.18, 'detail')).toBe('overview');
    expect(resolveSemanticZoomLod(1.0, 'overview')).toBe('detail');

    // Non-finite fallback
    expect(resolveSemanticZoomLod(Number.NaN, 'summary')).toBe('summary');
    expect(resolveSemanticZoomLod(-1)).toBe('detail');
  });

  it('computes monotonic clamped inverse-scale font compensation and dive-in viewports', () => {
    const sum40 = computeSemanticZoomCompensation(0.4, 'summary');
    const sum30 = computeSemanticZoomCompensation(0.3, 'summary');
    expect(sum40.titleFontPx).toBeGreaterThanOrEqual(18);
    expect(sum30.titleFontPx).toBeGreaterThanOrEqual(sum40.titleFontPx);
    expect(sum30.titleFontPx * 0.3).toBeGreaterThanOrEqual(10);

    const ov24 = computeSemanticZoomCompensation(0.24, 'overview');
    const ov18 = computeSemanticZoomCompensation(0.18, 'overview');
    const ov10 = computeSemanticZoomCompensation(0.1, 'overview');
    expect(ov18.titleFontPx).toBeGreaterThan(ov24.titleFontPx);
    expect(ov18.titleFontPx * 0.18).toBeGreaterThanOrEqual(10);
    expect(ov10.titleFontPx).toBeLessThanOrEqual(74);

    // Compact height guard
    const compactOv = computeSemanticZoomCompensation(0.14, 'overview', { width: 240, height: 150 });
    expect(compactOv.titleFontPx).toBeLessThanOrEqual(60);

    // Dive-in zooms to 1.0x centered for normal cards, and fits oversized cards safely
    const normalDive = computeDiveInViewport(
      { x: 1000, y: 800, width: 360, height: 280 },
      { width: 1280, height: 800 },
    );
    expect(normalDive.scale).toBe(1);

    const hugeDive = computeDiveInViewport(
      { x: 0, y: 0, width: 1800, height: 1200 },
      { width: 1280, height: 800 },
    );
    expect(hugeDive.scale).toBeLessThan(1);
    expect(hugeDive.scale).toBeGreaterThanOrEqual(0.4);
  });

  it('extracts safe semantic summary models for ACP, artifact, and monitor cards across empty and rich states', () => {
    const runningRuntime = {
      ...createInitialAcpRuntimeState('running', null, [
        { id: '1', kind: 'user', text: 'Check logs', ts: 10 },
        { id: '2', kind: 'assistant', text: 'Found root cause in wheel handler. Preparing patch.', ts: 20 },
      ]),
    };
    const runningModel = extractAcpSemanticModel({
      session: makeAcpSession({ status: 'running' }),
      runtime: runningRuntime,
      linkedArtifactsTotal: 2,
      locale: 'zh-CN',
    });
    expect(runningModel.tone).toBe('accent');
    expect(runningModel.summaryText).toContain('Found root cause');
    expect(runningModel.secondaryBadgeLabel).toContain('2');

    const unreadModel = extractAcpSemanticModel({
      session: makeAcpSession({ status: 'done' }),
      runtime: { ...createInitialAcpRuntimeState('done'), hasUnreadReply: true },
      locale: 'en-US',
    });
    expect(unreadModel.tone).toBe('success');

    const emptyAcp = extractAcpSemanticModel({
      session: makeAcpSession({ title: '', status: 'idle' }),
      runtime: createInitialAcpRuntimeState('idle'),
      locale: 'en-US',
    });
    expect(emptyAcp.summaryText).toBeTruthy();

    // Artifact kinds
    const graphBundle = makeWidgetBundle({
      id: 'com.pulsehub.artifact.graph-1',
      name: 'Root Cause Graph',
      artifact: { kind: 'graph', artifactId: 'graph-1', version: 1 },
      state: {
        graph: {
          artifactId: 'graph-1',
          activeBranchId: 'main',
          projection: {
            artifactId: 'graph-1',
            branchId: 'main',
            stepSeq: 4,
            totalSteps: 4,
            groups: [],
            nodes: [
              { id: 'n1', title: 'Hypothesis A', status: 'verified', tags: [], createdSeq: 1, updatedSeq: 2, history: [] },
              { id: 'n2', title: 'Fix Verified', status: 'decided', tags: [], createdSeq: 2, updatedSeq: 4, history: [] },
            ],
            edges: [],
            milestones: [],
            changedNodeIds: [],
            changedEdgeIds: [],
            changedGroupIds: [],
          },
        },
      },
    });
    const graphModel = extractArtifactSemanticModel({
      bundle: graphBundle,
      widgetState: toPlainRecord(graphBundle.state?.state),
      locale: 'en-US',
    });
    expect(graphModel.tone).toBe('artifact');
    expect(graphModel.primaryMetricValue).toBe('2');
    expect(graphModel.primaryMetricLabel).toContain('2 nodes');

    const prBundle = makeWidgetBundle({
      id: 'com.pulsehub.artifact.pr-1',
      name: 'PR #311',
      artifact: { kind: 'pr', artifactId: 'pr-1', version: 1, liveStatus: 'active' },
      state: {
        pr: {
          status: 'open',
          branch: 'feat/issue-311',
          filesChanged: 5,
          additions: 120,
          deletions: 18,
          summary: 'Adds 3-tier LOD zoom.',
        },
      },
    });
    const prModel = extractArtifactSemanticModel({
      bundle: prBundle,
      widgetState: toPlainRecord(prBundle.state?.state),
      locale: 'zh-CN',
    });
    expect(prModel.tone).toBe('accent');
    expect(prModel.primaryMetricValue).toBe('+120 -18');
    expect(prModel.summaryText).toContain('Adds 3-tier LOD zoom');

    const emptyMdBundle = makeWidgetBundle({
      id: 'com.pulsehub.artifact.md-1',
      name: 'Empty Doc',
      artifact: { kind: 'markdown', artifactId: 'md-1', version: 1 },
    });
    const emptyMdModel = extractArtifactSemanticModel({
      bundle: emptyMdBundle,
      widgetState: {},
      locale: 'en-US',
    });
    expect(emptyMdModel.summaryText).toBeTruthy();

    // Monitor widgets
    const cpuBundle = makeWidgetBundle({
      id: 'com.pulsehub.pulse-radar',
      name: 'CPU Pulse',
      renderer: 'canvas-worker',
      state: { value: 64, status: 'ok' },
    });
    const cpuModel = extractWidgetSemanticModel({
      bundle: cpuBundle,
      widgetState: toPlainRecord(cpuBundle.state?.state),
      locale: 'en-US',
    });
    expect(cpuModel.tone).toBe('success');
    expect(cpuModel.primaryMetricValue).toBe('64%');

    const alertModel = extractWidgetSemanticModel({
      bundle: makeWidgetBundle({ id: 'com.pulsehub.disk-power', name: 'Disk' }),
      widgetState: {},
      hasAlert: true,
      locale: 'zh-CN',
    });
    expect(alertModel.tone).toBe('danger');
    expect(alertModel.title).not.toContain('com.pulsehub.');
    expect(alertModel.summaryText).not.toMatch(/LOD|semanticZoom|canvas-worker/i);
  });

  it('unmounts heavy subtrees in summary/overview LOD while keeping pinned cards at detail LOD', () => {
    const stageBundle = makeWidgetBundle({
      id: 'com.pulsehub.demo-rich',
      name: 'Release Report',
      x: 60,
      y: 80,
      state: {
        subtitle: 'All checks passed',
        blocks: [{ type: 'kpi', label: 'Pass Rate', value: '100%' }],
      },
      artifact: { kind: 'rich', artifactId: 'rel-1', version: 1 },
    });
    const pinnedBundle = makeWidgetBundle({
      id: 'com.pulsehub.pinned-widget',
      name: 'Pinned Monitor',
      x: 20,
      y: 80,
      pinned: true,
      state: { subtitle: 'Pinned stays detail' },
    });
    const acp = makeAcpSession({ sessionId: 'acp-lod-test', title: 'Agent Session', status: 'waiting' });

    const renderAtScale = (scale: number) =>
      renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { locale: 'en-US' },
          React.createElement(HybridCanvas, {
            activeCanvasId: 'default',
            bundles: [stageBundle, pinnedBundle],
            acpSessions: [acp],
            tokens: THEMES.obsidian,
            viewport: { offsetX: 0, offsetY: 0, scale },
            spaceHeld: false,
            windowHidden: false,
            lowPower: false,
            runningActionKey: null,
            lastActionOutcome: null,
            onViewportChange: vi.fn(),
            onChangeMarqueeMode: vi.fn(),
            onSpaceHeldChange: vi.fn(),
            onLayoutChange: vi.fn(),
            onOpenConfig: vi.fn(),
            onTriggerAction: vi.fn(),
            onTriggerActionById: vi.fn(() => ({ ok: true })),
            onSandboxStateUpdate: vi.fn(),
            onRemixWidget: vi.fn(),
            onRemoveFromCanvas: vi.fn(),
            onExportWidget: vi.fn(),
            onDeleteWidget: vi.fn(),
          }),
        ),
      );

    const detailHtml = renderAtScale(1.0);
    expect(detailHtml).toContain('data-zoom-lod="detail"');
    expect(detailHtml).toContain('acp-timeline-viewport');
    expect(detailHtml).toContain('schema-card');

    const summaryHtml = renderAtScale(0.4);
    expect(summaryHtml).toContain('data-zoom-lod="summary"');
    expect(summaryHtml).toContain('semantic-card-shell--summary');
    expect(summaryHtml).toContain('All checks passed');
    expect(summaryHtml).not.toContain('acp-timeline-viewport');
    // Pinned widget still renders SchemaCard at detail LOD
    expect(summaryHtml).toContain('Pinned Monitor');
    expect(summaryHtml).toContain('Pinned stays detail');

    const overviewHtml = renderAtScale(0.18);
    expect(overviewHtml).toContain('data-zoom-lod="overview"');
    expect(overviewHtml).toContain('semantic-card-shell--overview');
    expect(overviewHtml).not.toContain('acp-timeline-viewport');
    expect(overviewHtml).not.toContain('All checks passed');
  });

  it('keeps ACP Card safe at detail/summary/overview', () => {
    const acp = makeAcpSession({ sessionId: 'acp-card-check', title: 'QA Check', status: 'running' });
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AcpSessionCard, {
          session: acp,
          runtime: createInitialAcpRuntimeState('running'),
          isSelected: false,
          dragPreview: null,
          resizingPreview: null,
          zoomLod: 'overview',
          onShiftSelectPointerDown: vi.fn(),
          onDragStart: vi.fn(),
          onResizeStart: vi.fn(),
          onOpenFocus: vi.fn(),
          onDelete: vi.fn(),
          onSendPrompt: vi.fn(),
          onCancelTurn: vi.fn(),
          onRespondPermission: vi.fn(),
          onRemoveQueuedPrompt: vi.fn(),
        }),
      ),
    );
    expect(html).toContain('data-zoom-lod="overview"');
    expect(html).toContain('data-semantic-tone="accent"');
    expect(html).toContain('QA Check');
  });
});
