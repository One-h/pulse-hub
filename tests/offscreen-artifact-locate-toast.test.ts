import { describe, expect, it } from 'vitest';
import {
  ARTIFACT_WIDGET_ID_PREFIX,
  computeArtifactCardRenderedBox,
  evaluateNewArtifactVisibility,
  extractDeletedWidgetIdFromBusEvent,
  extractLayoutItemsFromBusEvent,
  formatOffscreenArtifactToastCopy,
  isArtifactWidgetId,
  parseNewArtifactDeliveryEvent,
  resolveArtifactDisplayTitle,
} from '../src/canvas-runtime/offscreenArtifactLocate';
import { ARTIFACT_SOURCE_BAR_HEIGHT } from '../src/canvas-runtime/artifactDeliverables';
import { WIDGET_FRAME_BORDER_PX, WIDGET_HEADER_HEIGHT } from '../src/canvas-runtime/cardGeometry';
import type { BusEvent, CanvasInfo, CanvasLayoutItem } from '@contracts';
import type { WidgetBundleDto } from '../src/canvas-runtime/canvasSync';
import {
  DEFAULT_ACTION_TOAST_DURATION_MS,
  DEFAULT_ERROR_TOAST_DURATION_MS,
  DEFAULT_TOAST_DURATION_MS,
  resolveToastDurationMs,
} from '@shared/hooks/useToast';

function makeArtifactLayout(overrides: Partial<CanvasLayoutItem> = {}): CanvasLayoutItem {
  return {
    canvasId: 'default',
    widgetId: `${ARTIFACT_WIDGET_ID_PREFIX}plan`,
    x: 1660,
    y: 80,
    w: 560,
    h: 420,
    visible: true,
    zIndex: 4,
    pinned: false,
    ...overrides,
  };
}

function makeArtifactBundle(overrides: Partial<{ id: string; name: string; version: number }> = {}): WidgetBundleDto {
  const id = overrides.id ?? `${ARTIFACT_WIDGET_ID_PREFIX}plan`;
  const name = overrides.name ?? '实施计划';
  const version = overrides.version ?? 1;
  return {
    package: {
      manifest: {
        schemaVersion: '1.0',
        id,
        name,
        version: `0.${version}.0`,
        author: 'acp:canvas_deliver',
        renderer: 'schema',
        defaultSize: { w: 560, h: 420 },
        topics: [],
        sources: [],
        permissions: { network: [], commands: [] },
        configSchema: {},
        actions: [],
        allowAiRead: true,
        artifact: {
          kind: 'graph',
          artifactId: id.replace(ARTIFACT_WIDGET_ID_PREFIX, ''),
          version,
          sourceSessionId: 'acp-parent-1',
        },
      },
      logicJs: 'export function toContext(s) { return s; }',
      viewJs: 'export function render() { return false; }',
      viewHtml: null,
    },
    state: null,
    config: null,
    layout: makeArtifactLayout({ widgetId: id }),
    allowAiRead: true,
  };
}

describe('L1: Issue #223 offscreen artifact locate logic & toast options', () => {
  it('identifies artifact widget IDs strictly by com.pulsehub.artifact. prefix', () => {
    expect(isArtifactWidgetId('com.pulsehub.artifact.design-doc')).toBe(true);
    expect(isArtifactWidgetId('com.pulsehub.system-pulse')).toBe(false);
    expect(isArtifactWidgetId('')).toBe(false);
    expect(isArtifactWidgetId(null)).toBe(false);
    expect(isArtifactWidgetId(undefined)).toBe(false);
  });

  it('parses only brand-new artifact deliveries and excludes graph patches, v2/v3 upgrades, and live toggles', () => {
    const freshEvent: BusEvent = {
      topic: 'hub.widget.updated',
      source: 'mcp:canvas_deliver',
      ts: 1700000001000,
      payload: {
        widgetId: 'com.pulsehub.artifact.arch-graph',
        artifactId: 'arch-graph',
        kind: 'graph',
        version: 1,
        sourceSessionId: 'acp-123',
        canvasId: 'github-dev-flow',
        updated: false,
      },
    };
    expect(parseNewArtifactDeliveryEvent(freshEvent)).toEqual({
      widgetId: 'com.pulsehub.artifact.arch-graph',
      artifactId: 'arch-graph',
      canvasId: 'github-dev-flow',
      sourceSessionId: 'acp-123',
      titleHint: null,
      deliveredAt: 1700000001000,
    });

    // Exclude canvas_graph_patch incremental events
    expect(
      parseNewArtifactDeliveryEvent({
        topic: 'hub.graph.patched',
        source: 'mcp:canvas_graph_patch',
        ts: 1700000002000,
        payload: { widgetId: 'com.pulsehub.artifact.arch-graph', action: 'patched' },
      }),
    ).toBeNull();

    // Exclude in-place v2/v3 version updates
    expect(
      parseNewArtifactDeliveryEvent({
        topic: 'hub.widget.updated',
        source: 'mcp:canvas_deliver',
        ts: 1700000003000,
        payload: {
          widgetId: 'com.pulsehub.artifact.arch-graph',
          artifactId: 'arch-graph',
          version: 2,
          updated: true,
          canvasId: 'github-dev-flow',
        },
      }),
    ).toBeNull();

    // Exclude version > 1 even if updated flag omitted
    expect(
      parseNewArtifactDeliveryEvent({
        topic: 'hub.widget.updated',
        source: 'mcp:canvas_deliver',
        ts: 1700000003500,
        payload: {
          widgetId: 'com.pulsehub.artifact.arch-graph',
          version: 3,
        },
      }),
    ).toBeNull();

    // Exclude UI live activation / pause / promotion
    expect(
      parseNewArtifactDeliveryEvent({
        topic: 'hub.widget.updated',
        source: 'ui:artifact.activate_live',
        ts: 1700000004000,
        payload: {
          widgetId: 'com.pulsehub.artifact.arch-graph',
          activated: true,
        },
      }),
    ).toBeNull();

    // Exclude regular non-artifact widgets
    expect(
      parseNewArtifactDeliveryEvent({
        topic: 'hub.widget.updated',
        source: 'mcp:widget_write',
        ts: 1700000005000,
        payload: {
          widgetId: 'com.pulsehub.cpu-pulse',
          updated: false,
          version: 1,
        },
      }),
    ).toBeNull();
  });

  it('extracts layout items and deleted widget IDs from hub bus events', () => {
    const layoutEvt: BusEvent = {
      topic: 'hub.layout.updated',
      source: 'mcp:canvas_deliver',
      ts: 1700000001000,
      payload: {
        canvasId: 'github-dev-flow',
        items: [
          {
            canvasId: 'github-dev-flow',
            widgetId: 'com.pulsehub.artifact.arch-graph',
            x: 1660,
            y: 80,
            w: 560,
            h: 420,
            visible: true,
            zIndex: 7,
            pinned: false,
          },
          { widgetId: '', x: 0, y: 0, w: 100, h: 100 },
        ],
      },
    };
    const items = extractLayoutItemsFromBusEvent(layoutEvt);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      canvasId: 'github-dev-flow',
      widgetId: 'com.pulsehub.artifact.arch-graph',
      x: 1660,
      y: 80,
      w: 560,
      h: 420,
      visible: true,
      pinned: false,
    });

    expect(
      extractDeletedWidgetIdFromBusEvent({
        topic: 'hub.widget.deleted',
        source: 'ui',
        ts: 1700000002000,
        payload: { widgetId: 'com.pulsehub.artifact.arch-graph' },
      }),
    ).toBe('com.pulsehub.artifact.arch-graph');
    expect(extractDeletedWidgetIdFromBusEvent(layoutEvt)).toBeNull();
  });

  it('computes artifact card outer RenderedBox including the artifact source bar chrome', () => {
    const bundle = makeArtifactBundle();
    const box = computeArtifactCardRenderedBox(bundle.layout!, bundle.package);
    expect(box).toEqual({
      x: 1660,
      y: 80,
      width: 560 + WIDGET_FRAME_BORDER_PX,
      height: 420 + WIDGET_HEADER_HEIGHT + ARTIFACT_SOURCE_BAR_HEIGHT + WIDGET_FRAME_BORDER_PX,
    });
  });

  it('evaluates viewport visibility accurately for offscreen, in-viewport, cross-canvas, pinned, and hidden window cases', () => {
    const bundle = makeArtifactBundle();
    const containerSize = { width: 1180, height: 760 };
    const defaultViewport = { offsetX: 0, offsetY: 0, scale: 1 };

    // 1. Offscreen right on active canvas -> prompts
    const offscreen = evaluateNewArtifactVisibility({
      targetCanvasId: 'default',
      activeCanvasId: 'default',
      layout: makeArtifactLayout({ x: 1660, y: 80 }),
      pkg: bundle.package,
      viewport: defaultViewport,
      containerSize,
      windowHidden: false,
    });
    expect(offscreen.shouldPrompt).toBe(true);
    expect(offscreen.reason).toBe('offscreen');
    expect(offscreen.isCrossCanvas).toBe(false);

    // 2. Clearly inside current viewport -> silent
    const inView = evaluateNewArtifactVisibility({
      targetCanvasId: 'default',
      activeCanvasId: 'default',
      layout: makeArtifactLayout({ x: 120, y: 100, w: 420, h: 280 }),
      pkg: bundle.package,
      viewport: defaultViewport,
      containerSize,
      windowHidden: false,
    });
    expect(inView.shouldPrompt).toBe(false);
    expect(inView.reason).toBe('in_viewport');

    // 3. Delivered to a different non-active canvas -> prompts as cross-canvas
    const crossCanvas = evaluateNewArtifactVisibility({
      targetCanvasId: 'github-dev-flow',
      activeCanvasId: 'default',
      layout: makeArtifactLayout({ canvasId: 'github-dev-flow', x: 60, y: 80 }),
      pkg: bundle.package,
      viewport: defaultViewport,
      containerSize,
      windowHidden: false,
    });
    expect(crossCanvas.shouldPrompt).toBe(true);
    expect(crossCanvas.reason).toBe('cross_canvas');
    expect(crossCanvas.isCrossCanvas).toBe(true);
    expect(crossCanvas.targetCanvasId).toBe('github-dev-flow');

    // 4. Window hidden -> suppressed even when offscreen or cross-canvas
    const hidden = evaluateNewArtifactVisibility({
      targetCanvasId: 'github-dev-flow',
      activeCanvasId: 'default',
      layout: makeArtifactLayout({ canvasId: 'github-dev-flow', x: 1660, y: 80 }),
      pkg: bundle.package,
      viewport: defaultViewport,
      containerSize,
      windowHidden: true,
    });
    expect(hidden.shouldPrompt).toBe(false);
    expect(hidden.reason).toBe('window_hidden');

    // 5. Pinned card on active canvas -> silent
    const pinned = evaluateNewArtifactVisibility({
      targetCanvasId: 'default',
      activeCanvasId: 'default',
      layout: makeArtifactLayout({ x: 1660, y: 80, pinned: true }),
      pkg: bundle.package,
      viewport: defaultViewport,
      containerSize,
      windowHidden: false,
    });
    expect(pinned.shouldPrompt).toBe(false);
    expect(pinned.reason).toBe('pinned');
  });

  it('formats concise bilingual zh-CN / en-US locate copy without internal technical jargon', () => {
    const canvases: CanvasInfo[] = [
      { id: 'default', name: '默认画布', sortOrder: 0 },
      { id: 'github-dev-flow', name: 'GitHub 研发流', sortOrder: 1 },
    ];

    const zhSame = formatOffscreenArtifactToastCopy({
      title: '架构改造过程图谱',
      isCrossCanvas: false,
      targetCanvasId: 'default',
      canvases,
      burstCount: 1,
      locale: 'zh-CN',
    });
    expect(zhSame.message).toBe('已产出《架构改造过程图谱》');
    expect(zhSame.actionLabel).toBe('定位');

    const zhCross = formatOffscreenArtifactToastCopy({
      title: '发布检查报告',
      isCrossCanvas: true,
      targetCanvasId: 'github-dev-flow',
      canvases,
      burstCount: 1,
      locale: 'zh-CN',
    });
    expect(zhCross.message).toBe('已在「GitHub 研发流」产出《发布检查报告》');
    expect(zhCross.actionLabel).toBe('定位');

    const zhBurst = formatOffscreenArtifactToastCopy({
      title: '发布检查报告',
      isCrossCanvas: false,
      targetCanvasId: 'default',
      canvases,
      burstCount: 3,
      locale: 'zh-CN',
    });
    expect(zhBurst.message).toBe('已产出《发布检查报告》等 3 张卡片');

    const enSame = formatOffscreenArtifactToastCopy({
      title: 'Architecture Plan',
      isCrossCanvas: false,
      targetCanvasId: 'default',
      canvases,
      burstCount: 1,
      locale: 'en-US',
    });
    expect(enSame.message).toBe('Delivered "Architecture Plan"');
    expect(enSame.actionLabel).toBe('Locate');

    const enCross = formatOffscreenArtifactToastCopy({
      title: 'Architecture Plan',
      isCrossCanvas: true,
      targetCanvasId: 'github-dev-flow',
      canvases,
      burstCount: 1,
      locale: 'en-US',
    });
    expect(enCross.message).toBe('Delivered "Architecture Plan" on "GitHub 研发流"');

    const enBurst = formatOffscreenArtifactToastCopy({
      title: 'Architecture Plan',
      isCrossCanvas: false,
      targetCanvasId: 'default',
      canvases,
      burstCount: 2,
      locale: 'en-US',
    });
    expect(enBurst.message).toBe('Delivered "Architecture Plan" (+1 more)');

    // Guardrail: zero internal technical jargon in default user-facing copy
    const allSamples = [
      zhSame.message,
      zhCross.message,
      zhBurst.message,
      enSame.message,
      enCross.message,
      enBurst.message,
    ].join('\n');
    expect(allSamples).not.toMatch(/com\.pulsehub\.|canvas_deliver|MCP|ACP|html-sandbox|0 FPS/);
  });

  it('resolves display title from bundle manifest with graceful fallbacks and extends action toast duration', () => {
    const bundle = makeArtifactBundle({ name: '需求拆解图谱' });
    expect(
      resolveArtifactDisplayTitle(bundle, {
        titleHint: 'fallback',
        artifactId: 'plan',
        widgetId: 'com.pulsehub.artifact.plan',
      }),
    ).toBe('需求拆解图谱');

    expect(
      resolveArtifactDisplayTitle(null, {
        titleHint: null,
        artifactId: 'release-notes',
        widgetId: 'com.pulsehub.artifact.release-notes',
      }),
    ).toBe('release-notes');

    expect(resolveToastDurationMs({ tone: 'info' })).toBe(DEFAULT_TOAST_DURATION_MS);
    expect(resolveToastDurationMs({ tone: 'error' })).toBe(DEFAULT_ERROR_TOAST_DURATION_MS);
    expect(
      resolveToastDurationMs({
        tone: 'info',
        action: { label: 'Locate', onClick: () => {} },
      }),
    ).toBe(DEFAULT_ACTION_TOAST_DURATION_MS);
    expect(resolveToastDurationMs({ tone: 'info', durationMs: 9000 })).toBe(9000);
  });
});
