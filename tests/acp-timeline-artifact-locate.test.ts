import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AcpSessionRuntimeState, ResolvedTimelineArtifact } from '@features/agent';
import { buildAutoDeliverArtifactsGuidance } from '@features/agent/model/agentConfig';
import { AcpTimelineView } from '@features/agent/timeline/components/AcpTimelineView';
import { hydrateRuntimeFromSnapshot } from '@features/agent/timeline/model/acp-timeline/hydration';
import type { AcpRuntimeTimelineItem } from '@features/agent/timeline/model/acp-timeline/types';
import {
  collectToolGroupArtifactRefs,
  extractTimelineArtifactRef,
  resolveTimelineArtifact,
  sanitizeArtifactSlug,
} from '@features/agent/timeline/model/acpTimelineArtifactLink';
import type { CanvasInfo, CanvasLayoutItem, WidgetBundle } from '@contracts';
import { I18nProvider } from '@shared/i18n';

function makeArtifactBundle(opts: {
  id: string;
  artifactId: string;
  name: string;
  canvasId?: string;
  visible?: boolean;
  archivedAt?: number | null;
  x?: number;
  y?: number;
}): WidgetBundle {
  const layout: CanvasLayoutItem | null =
    opts.canvasId !== undefined
      ? {
          canvasId: opts.canvasId,
          widgetId: opts.id,
          x: opts.x ?? 860,
          y: opts.y ?? 240,
          w: 420,
          h: 320,
          visible: opts.visible ?? true,
          zIndex: 2,
          pinned: false,
        }
      : null;

  return {
    package: {
      manifest: {
        schemaVersion: '1.0',
        id: opts.id,
        name: opts.name,
        version: '0.1.0',
        author: 'acp:canvas_deliver',
        renderer: 'schema',
        defaultSize: { w: 420, h: 320 },
        topics: [],
        sources: [],
        permissions: { network: [], commands: [] },
        configSchema: {},
        actions: [],
        allowAiRead: true,
        artifact: {
          kind: 'rich',
          sourceSessionId: 'acp-247',
          artifactId: opts.artifactId,
          version: 1,
          archivedAt: opts.archivedAt ?? null,
          archivedFromCanvasId: opts.archivedAt ? 'default' : null,
        },
      },
      logicJs: 'export function toContext(state) { return state; }',
      viewJs: 'export function render() { return false; }',
      viewHtml: null,
    },
    state: null,
    layout,
    config: null,
    allowAiRead: true,
  };
}

describe('Issue #247: Canvas-vs-Brief Role Division & Timeline Artifact Locate (Tier 1)', () => {
  it('documents positive canvas-vs-brief role division within 1100-char budget in zh-CN and en-US', () => {
    const zh = buildAutoDeliverArtifactsGuidance('acp-247', 'zh-CN');
    const en = buildAutoDeliverArtifactsGuidance('acp-247', 'en-US');

    expect(zh.length).toBeLessThanOrEqual(1100);
    expect(en.length).toBeLessThanOrEqual(1100);

    expect(zh).toContain('职责分工');
    expect(zh).toContain('画布卡片完整呈现');
    expect(zh).toContain('极简导读');
    expect(zh).toContain('1–3 句');

    expect(en).toContain('Canvas holds full reports');
    expect(en).toContain('1-3 sentence brief');
    expect(en).toContain('card title');
    expect(en).toContain('decisions/next steps');
    expect(/[\u4e00-\u9fff]/.test(en)).toBe(false);
  });

  it('matches Rust sanitize_artifact_slug deterministically for ASCII, non-ASCII, and long IDs', () => {
    expect(sanitizeArtifactSlug('perf-report-247')).toBe('perf-report-247');
    expect(sanitizeArtifactSlug('  My Report / v2  ')).toBe('my-report-v2');
    const cjkSlug = sanitizeArtifactSlug('性能分析报告');
    expect(cjkSlug).toMatch(/^a-[0-9a-f]{16}$/);
    const longSlug = sanitizeArtifactSlug('a'.repeat(90));
    expect(longSlug).not.toBeNull();
    expect(longSlug!.length).toBeLessThanOrEqual(65);
    expect(sanitizeArtifactSlug('')).toBeNull();
  });

  it('extracts artifact refs from canvas_deliver and canvas_graph_patch across payload shapes', () => {
    // 1. Direct JSON rawOutput from canvas_deliver
    const direct = extractTimelineArtifactRef({
      title: 'mcp__pulse-hub__canvas_deliver',
      status: 'completed',
      rawInput: { artifactId: 'q4-perf', title: 'Q4 Perf Report', kind: 'rich' },
      rawOutput: {
        ok: true,
        widgetId: 'com.pulsehub.artifact.q4-perf',
        artifactId: 'q4-perf',
        canvasId: 'default',
        version: 1,
        layout: { canvasId: 'default', widgetId: 'com.pulsehub.artifact.q4-perf', x: 960, y: 200, w: 420, h: 320, visible: true, zIndex: 2, pinned: false },
      },
    });
    expect(direct).toMatchObject({
      toolKind: 'canvas_deliver',
      widgetId: 'com.pulsehub.artifact.q4-perf',
      artifactId: 'q4-perf',
      canvasId: 'default',
      title: 'Q4 Perf Report',
      artifactKind: 'rich',
      version: 1,
    });
    expect(direct?.fallbackLayout?.x).toBe(960);

    // 2. MCP CallToolResult content[].text JSON wrapper
    const wrapped = extractTimelineArtifactRef({
      title: 'pulse-hub:canvas_deliver',
      status: 'done',
      rawOutput: {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              ok: true,
              widgetId: 'com.pulsehub.artifact.release-plan',
              artifactId: 'release-plan',
              title: '发布清单',
              canvasId: 'ops',
              kind: 'markdown',
            }),
          },
        ],
      },
    });
    expect(wrapped).toMatchObject({
      toolKind: 'canvas_deliver',
      widgetId: 'com.pulsehub.artifact.release-plan',
      title: '发布清单',
      canvasId: 'ops',
      artifactKind: 'markdown',
    });

    // 3. canvas_graph_patch tool step
    const graphPatch = extractTimelineArtifactRef({
      title: 'canvas_graph_patch',
      status: 'completed',
      rawInput: { artifactId: 'root-cause-map', ops: [{ op: 'add_node', id: 'n1', title: 'Bug' }] },
      rawOutput: {
        ok: true,
        widgetId: 'com.pulsehub.artifact.root-cause-map',
        artifactId: 'root-cause-map',
        branchId: 'main',
        endSeq: 4,
      },
    });
    expect(graphPatch).toMatchObject({
      toolKind: 'canvas_graph_patch',
      widgetId: 'com.pulsehub.artifact.root-cause-map',
      artifactId: 'root-cause-map',
      artifactKind: 'graph',
    });

    // 4. detail-only fallback (e.g. legacy hydrated record without rawOutput)
    const detailOnly = extractTimelineArtifactRef({
      title: 'canvas_deliver',
      status: 'completed',
      detail: '{"artifactId":"legacy-card","title":"Legacy Summary"}\n---\n{"ok":true,"widgetId":"com.pulsehub.artifact.legacy-card","canvasId":"default"}',
    });
    expect(detailOnly).toMatchObject({
      widgetId: 'com.pulsehub.artifact.legacy-card',
      title: 'Legacy Summary',
      canvasId: 'default',
    });

    // 5. Ignores running, failed, cancelled, canvas_graph_read, and ok:false calls
    expect(
      extractTimelineArtifactRef({
        title: 'canvas_deliver',
        status: 'running',
        rawInput: { artifactId: 'wip', title: 'WIP', kind: 'rich' },
      }),
    ).toBeNull();
    expect(
      extractTimelineArtifactRef({
        title: 'canvas_deliver',
        status: 'failed',
        rawOutput: { ok: false, widgetId: 'com.pulsehub.artifact.broken' },
      }),
    ).toBeNull();
    expect(
      extractTimelineArtifactRef({
        title: 'canvas_graph_read',
        status: 'completed',
        rawOutput: {
          ok: true,
          widgetId: 'com.pulsehub.artifact.root-cause-map',
          projection: { nodes: [] },
        },
      }),
    ).toBeNull();
  });

  it('deduplicates repeated canvas_deliver and canvas_graph_patch calls in a tool group', () => {
    const steps: Array<Extract<AcpRuntimeTimelineItem, { kind: 'tool' }>> = [
      {
        id: 't1',
        kind: 'tool',
        title: 'canvas_deliver',
        status: 'completed',
        rawInput: { artifactId: 'bug-graph', title: '内存排查图谱', kind: 'graph' },
        rawOutput: {
          ok: true,
          widgetId: 'com.pulsehub.artifact.bug-graph',
          artifactId: 'bug-graph',
          canvasId: 'default',
          version: 1,
        },
        ts: 100,
      },
      {
        id: 't2',
        kind: 'tool',
        title: 'canvas_graph_patch',
        status: 'completed',
        rawOutput: {
          ok: true,
          widgetId: 'com.pulsehub.artifact.bug-graph',
          artifactId: 'bug-graph',
          branchId: 'main',
          endSeq: 3,
        },
        ts: 101,
      },
      {
        id: 't3',
        kind: 'tool',
        title: 'canvas_graph_patch',
        status: 'completed',
        rawOutput: {
          ok: true,
          widgetId: 'com.pulsehub.artifact.bug-graph',
          artifactId: 'bug-graph',
          branchId: 'main',
          endSeq: 6,
        },
        ts: 102,
      },
    ];

    const refs = collectToolGroupArtifactRefs(steps);
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({
      toolKind: 'canvas_deliver',
      widgetId: 'com.pulsehub.artifact.bug-graph',
      title: '内存排查图谱',
      canvasId: 'default',
    });
  });

  it('resolves same-canvas, cross-canvas, archived, and removed artifact states accurately', () => {
    const canvases: CanvasInfo[] = [
      { id: 'default', name: '默认画布', sortOrder: 0 },
      { id: 'ops', name: 'Ops Board', sortOrder: 1 },
    ];
    const sameBundle = makeArtifactBundle({
      id: 'com.pulsehub.artifact.same',
      artifactId: 'same',
      name: 'Same Canvas Card',
      canvasId: 'default',
    });
    const crossBundle = makeArtifactBundle({
      id: 'com.pulsehub.artifact.cross',
      artifactId: 'cross',
      name: 'Ops Report',
    });
    const archivedBundle = makeArtifactBundle({
      id: 'com.pulsehub.artifact.arch',
      artifactId: 'arch',
      name: 'Archived RFC',
      archivedAt: 1700000000000,
    });
    const bundles = [sameBundle, crossBundle, archivedBundle];
    const previewLayoutsByCanvas: Record<string, CanvasLayoutItem[]> = {
      default: [sameBundle.layout!],
      ops: [
        {
          canvasId: 'ops',
          widgetId: 'com.pulsehub.artifact.cross',
          x: 640,
          y: 120,
          w: 420,
          h: 320,
          visible: true,
          zIndex: 1,
          pinned: false,
        },
      ],
    };

    const sameResolved = resolveTimelineArtifact(
      {
        toolKind: 'canvas_deliver',
        widgetId: 'com.pulsehub.artifact.same',
        artifactId: 'same',
        canvasId: 'default',
        title: 'Fallback Same',
        artifactKind: 'rich',
        version: 1,
        fallbackLayout: null,
      },
      { bundles, canvases, activeCanvasId: 'default', previewLayoutsByCanvas, locale: 'en-US' },
    );
    expect(sameResolved).toMatchObject({
      status: 'same-canvas',
      clickable: true,
      title: 'Same Canvas Card',
      canvasId: 'default',
    });

    const crossResolved = resolveTimelineArtifact(
      {
        toolKind: 'canvas_deliver',
        widgetId: 'com.pulsehub.artifact.cross',
        artifactId: 'cross',
        canvasId: 'ops',
        title: 'Ops Report',
        artifactKind: 'rich',
        version: 1,
        fallbackLayout: null,
      },
      { bundles, canvases, activeCanvasId: 'default', previewLayoutsByCanvas, locale: 'en-US' },
    );
    expect(crossResolved).toMatchObject({
      status: 'cross-canvas',
      clickable: true,
      canvasId: 'ops',
      canvasName: 'Ops Board',
    });

    const archivedResolved = resolveTimelineArtifact(
      {
        toolKind: 'canvas_deliver',
        widgetId: 'com.pulsehub.artifact.arch',
        artifactId: 'arch',
        canvasId: 'default',
        title: 'Archived RFC',
        artifactKind: 'markdown',
        version: 1,
        fallbackLayout: null,
      },
      { bundles, canvases, activeCanvasId: 'default', previewLayoutsByCanvas, locale: 'en-US' },
    );
    expect(archivedResolved).toMatchObject({
      status: 'archived',
      clickable: false,
      title: 'Archived RFC',
    });

    const removedResolved = resolveTimelineArtifact(
      {
        toolKind: 'canvas_deliver',
        widgetId: 'com.pulsehub.artifact.deleted',
        artifactId: 'deleted',
        canvasId: 'default',
        title: 'Removed Card',
        artifactKind: 'pr',
        version: 1,
        fallbackLayout: null,
      },
      { bundles, canvases, activeCanvasId: 'default', previewLayoutsByCanvas, locale: 'en-US' },
    );
    expect(removedResolved).toMatchObject({
      status: 'removed',
      clickable: false,
      title: 'Removed Card',
    });
  });

  it('hydrates rawInput and rawOutput on tool items from snapshot records', () => {
    const state = hydrateRuntimeFromSnapshot({
      sessionId: 'acp-247',
      status: 'done',
      items: [
        {
          id: 'tc-1',
          kind: 'tool',
          title: 'canvas_deliver',
          status: 'completed',
          rawInput: { artifactId: 'perf', title: 'Perf Summary' },
          rawOutput: { ok: true, widgetId: 'com.pulsehub.artifact.perf', canvasId: 'default' },
          ts: 1000,
        },
      ],
      queuedPrompts: [],
      lastSeq: 1,
    });
    const tool = state.items[0];
    expect(tool.kind).toBe('tool');
    if (tool.kind === 'tool') {
      const ref = extractTimelineArtifactRef(tool);
      expect(ref?.widgetId).toBe('com.pulsehub.artifact.perf');
      expect(ref?.title).toBe('Perf Summary');
    }
  });

  it('renders localized focus pills without internal jargon in zh-CN and en-US', () => {
    const runtime: AcpSessionRuntimeState = {
      status: 'done',
      lastError: null,
      queuedPrompts: [],
      nextSeq: 6,
      items: [
        {
          id: 'th1',
          kind: 'thought',
          text: '整理版本发布数据并生成画布卡片',
          ts: 99,
        },
        {
          id: 't1',
          kind: 'tool',
          title: 'canvas_deliver',
          status: 'completed',
          rawOutput: {
            ok: true,
            widgetId: 'com.pulsehub.artifact.live-card',
            artifactId: 'live-card',
            title: '版本发布概览',
            canvasId: 'default',
          },
          ts: 100,
        },
        {
          id: 't2',
          kind: 'tool',
          title: 'canvas_deliver',
          status: 'completed',
          rawOutput: {
            ok: true,
            widgetId: 'com.pulsehub.artifact.old-card',
            artifactId: 'old-card',
            title: '历史基线',
            canvasId: 'default',
          },
          ts: 101,
        },
      ],
    };

    const resolver = (ref: { widgetId: string; title: string | null }): ResolvedTimelineArtifact =>
      ref.widgetId === 'com.pulsehub.artifact.live-card'
        ? {
            ref: {
              toolKind: 'canvas_deliver',
              widgetId: ref.widgetId,
              artifactId: 'live-card',
              canvasId: 'default',
              title: ref.title,
              artifactKind: 'rich',
              version: 1,
              fallbackLayout: null,
            },
            widgetId: ref.widgetId,
            title: '版本发布概览',
            status: 'same-canvas',
            canvasId: 'default',
            canvasName: '默认画布',
            clickable: true,
            fallbackLayout: null,
          }
        : {
            ref: {
              toolKind: 'canvas_deliver',
              widgetId: ref.widgetId,
              artifactId: 'old-card',
              canvasId: 'default',
              title: ref.title,
              artifactKind: 'rich',
              version: 1,
              fallbackLayout: null,
            },
            widgetId: ref.widgetId,
            title: '历史基线',
            status: 'archived',
            canvasId: 'default',
            canvasName: null,
            clickable: false,
            fallbackLayout: null,
          };

    const zhHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AcpTimelineView, {
          sessionId: 'acp-247',
          engine: 'claude',
          cwd: '/tmp/repo',
          runtime,
          mode: 'card',
          onSendPrompt: () => {},
          onCancelTurn: () => {},
          onRespondPermission: () => {},
          onRemoveQueuedPrompt: () => {},
          resolveTimelineArtifact: resolver,
          onLocateTimelineArtifact: () => {},
        }),
      ),
    );
    expect(zhHtml).toContain('data-block-kind="process_group"');
    expect(zhHtml).toContain('data-testid="acp-process-trigger"');
    expect(zhHtml).toContain('aria-expanded="false"');
    expect(zhHtml).toContain('版本发布概览');
    expect(zhHtml).toContain('定位卡片');
    expect(zhHtml).toContain('已归档');
    expect(zhHtml).toContain('aria-disabled="true"');

    const enHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(AcpTimelineView, {
          sessionId: 'acp-247',
          engine: 'claude',
          cwd: '/tmp/repo',
          runtime,
          mode: 'card',
          onSendPrompt: () => {},
          onCancelTurn: () => {},
          onRespondPermission: () => {},
          onRemoveQueuedPrompt: () => {},
          resolveTimelineArtifact: resolver,
          onLocateTimelineArtifact: () => {},
        }),
      ),
    );
    expect(enHtml).toContain('Focus card');
    expect(enHtml).toContain('Archived');
  });
});
