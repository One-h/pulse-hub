import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  ACP_FOCUS_DEFAULT_SPLIT_RATIO,
  ACP_FOCUS_MIN_LEFT_PX,
  ACP_FOCUS_MIN_RIGHT_PX,
  ACP_FOCUS_SPLIT_BREAKPOINT_PX,
  clampAcpFocusSplitRatio,
  collectLinkedArtifactsForFocus,
  computeAcpFocusSplitRatioFromPointer,
  detectNewLinkedArtifactIds,
  findLinkedArtifactByRef,
  getArtifactPillLiveBadge,
  getArtifactUpdatedAt,
  reconcileSelectedArtifactId,
  resolveAcpFocusLayoutMode,
} from '../src/canvas-runtime/acpFocusLinkedArtifacts';
import type { AcpSessionRuntimeState } from '../src/canvas-runtime/acpSessionTimeline';
import { AcpFocusModal } from '../src/components/AcpFocusModal';
import type { AcpSessionCardRecord } from '@contracts';
import type { WidgetBundleDto } from '../src/canvas-runtime/canvasSync';
import { getDictionary, I18nProvider } from '@shared/i18n';

function makeArtifactBundle(opts: {
  id: string;
  name: string;
  sourceSessionId: string;
  kind?: 'graph' | 'rich' | 'markdown' | 'pr' | 'html';
  version?: number;
  updatedAt?: number;
  state?: Record<string, unknown>;
  archivedAt?: number | null;
  liveStatus?: 'static' | 'pending_approval' | 'active';
}): WidgetBundleDto {
  const kind = opts.kind ?? 'rich';
  return {
    package: {
      manifest: {
        schemaVersion: '1.0',
        id: opts.id,
        name: opts.name,
        version: '0.1.0',
        author: 'acp:canvas_deliver',
        renderer: kind === 'html' ? 'html-sandbox' : 'schema',
        defaultSize: { w: 460, h: 320 },
        topics: [],
        sources: [],
        permissions: { network: [], commands: [] },
        configSchema: {},
        actions: [],
        allowAiRead: true,
        artifact: {
          kind,
          artifactId: opts.id.replace(/^com\.pulsehub\.artifact\./, ''),
          sourceSessionId: opts.sourceSessionId,
          version: opts.version ?? 1,
          archivedAt: opts.archivedAt ?? null,
          liveStatus: opts.liveStatus,
        },
      },
      logicJs: 'export function toContext(state) { return state; }',
      viewJs: 'export function render() { return false; }',
      viewHtml: kind === 'html' ? '<html><body>Hello</body></html>' : null,
    },
    state:
      opts.updatedAt !== undefined || opts.state !== undefined
        ? {
            widgetId: opts.id,
            state: opts.state ?? { title: opts.name, blocks: [] },
            updatedAt: opts.updatedAt ?? 0,
          }
        : null,
    layout: {
      canvasId: 'default',
      widgetId: opts.id,
      x: 120,
      y: 120,
      w: 460,
      h: 320,
      visible: true,
      zIndex: 2,
      pinned: false,
    },
  };
}

function makeSession(sessionId: string): AcpSessionCardRecord {
  return {
    sessionId,
    canvasId: 'default',
    title: '架构排查助手',
    engine: 'claude',
    cwd: '/workspace/pulse-hub',
    x: 40,
    y: 40,
    w: 420,
    h: 460,
    visible: true,
    archived: false,
    zIndex: 1,
    status: 'done',
    permissionMode: 'ask',
    timeline: [],
    archivedAt: null,
    createdAt: 1000,
    updatedAt: 2000,
  };
}

function makeRuntime(): AcpSessionRuntimeState {
  return {
    status: 'done',
    lastError: null,
    items: [],
    queuedPrompts: [],
    nextSeq: 1,
  };
}

describe('ACP Focus linked artifacts pure logic', () => {
  it('collects only non-archived linked artifacts for the target session and sorts by most recent update descending', () => {
    const older = makeArtifactBundle({
      id: 'com.pulsehub.artifact.older',
      name: 'Older Doc',
      sourceSessionId: 'acp-1',
      kind: 'markdown',
      version: 1,
      updatedAt: 1_700_000_001_000,
    });
    const newerGraph = makeArtifactBundle({
      id: 'com.pulsehub.artifact.graph',
      name: 'Root Cause Graph',
      sourceSessionId: 'acp-1',
      kind: 'graph',
      version: 2,
      state: {
        graph: {
          projection: {
            lastStep: { ts: 1_700_000_009_000 },
          },
        },
      },
      updatedAt: 1_700_000_002_000,
    });
    const midBrief = makeArtifactBundle({
      id: 'com.pulsehub.artifact.brief',
      name: 'Perf Brief',
      sourceSessionId: 'acp-1',
      kind: 'rich',
      version: 3,
      updatedAt: 1_700_000_005_000,
    });
    const archived = makeArtifactBundle({
      id: 'com.pulsehub.artifact.archived',
      name: 'Archived Spec',
      sourceSessionId: 'acp-1',
      kind: 'markdown',
      updatedAt: 1_700_000_099_000,
      archivedAt: 1_700_000_100_000,
    });
    const otherSession = makeArtifactBundle({
      id: 'com.pulsehub.artifact.other',
      name: 'Other Session Card',
      sourceSessionId: 'acp-2',
      kind: 'rich',
      updatedAt: 1_700_000_099_000,
    });

    const sorted = collectLinkedArtifactsForFocus(
      [older, archived, otherSession, midBrief, newerGraph],
      'acp-1',
    );

    expect(sorted.map((b) => b.package.manifest.id)).toEqual([
      'com.pulsehub.artifact.graph',
      'com.pulsehub.artifact.brief',
      'com.pulsehub.artifact.older',
    ]);
    expect(getArtifactUpdatedAt(newerGraph)).toBe(1_700_000_009_000);
  });

  it('breaks equal timestamp ties by higher artifact version first', () => {
    const v1 = makeArtifactBundle({
      id: 'com.pulsehub.artifact.a',
      name: 'Draft A',
      sourceSessionId: 'acp-1',
      version: 1,
      updatedAt: 5000,
    });
    const v4 = makeArtifactBundle({
      id: 'com.pulsehub.artifact.b',
      name: 'Draft B',
      sourceSessionId: 'acp-1',
      version: 4,
      updatedAt: 5000,
    });

    const sorted = collectLinkedArtifactsForFocus([v1, v4], 'acp-1');
    expect(sorted.map((b) => b.package.manifest.id)).toEqual([
      'com.pulsehub.artifact.b',
      'com.pulsehub.artifact.a',
    ]);
  });

  it('derives live status micro-badges accurately', () => {
    expect(
      getArtifactPillLiveBadge({
        kind: 'rich',
        artifactId: 'a',
        version: 1,
        liveStatus: 'active',
      }),
    ).toBe('live');
    expect(
      getArtifactPillLiveBadge({
        kind: 'rich',
        artifactId: 'a',
        version: 1,
        liveStatus: 'pending_approval',
      }),
    ).toBe('pending');
    expect(
      getArtifactPillLiveBadge({
        kind: 'rich',
        artifactId: 'a',
        version: 1,
        liveStatus: 'static',
      }),
    ).toBeNull();
    expect(getArtifactPillLiveBadge(null)).toBeNull();
  });

  it('preserves active selection on new deliveries and falls back when selected artifact is archived or deleted', () => {
    const a = makeArtifactBundle({
      id: 'com.pulsehub.artifact.a',
      name: 'A',
      sourceSessionId: 'acp-1',
      updatedAt: 1000,
    });
    const b = makeArtifactBundle({
      id: 'com.pulsehub.artifact.b',
      name: 'B',
      sourceSessionId: 'acp-1',
      updatedAt: 2000,
    });
    const c = makeArtifactBundle({
      id: 'com.pulsehub.artifact.c',
      name: 'C',
      sourceSessionId: 'acp-1',
      updatedAt: 3000,
    });

    // When a brand new artifact C arrives at the front, active selection A stays untouched
    expect(reconcileSelectedArtifactId(a.package.manifest.id, [c, b, a])).toBe(
      a.package.manifest.id,
    );
    expect(
      detectNewLinkedArtifactIds(new Set([a.package.manifest.id, b.package.manifest.id]), [
        c,
        b,
        a,
      ]),
    ).toEqual([c.package.manifest.id]);

    // When selected artifact A is archived/removed, fall back to next most recent (C)
    expect(reconcileSelectedArtifactId(a.package.manifest.id, [c, b])).toBe(c.package.manifest.id);

    // When all linked artifacts are gone, return null
    expect(reconcileSelectedArtifactId(c.package.manifest.id, [])).toBeNull();
  });

  it('resolves wide split vs. narrow tabs layout mode around the 1080px breakpoint', () => {
    expect(resolveAcpFocusLayoutMode(ACP_FOCUS_SPLIT_BREAKPOINT_PX)).toBe('split');
    expect(resolveAcpFocusLayoutMode(1440)).toBe('split');
    expect(resolveAcpFocusLayoutMode(ACP_FOCUS_SPLIT_BREAKPOINT_PX - 1)).toBe('tabs');
    expect(resolveAcpFocusLayoutMode(920)).toBe('tabs');
  });

  it('clamps split ratio to enforce left >= 360px and right >= 380px safe widths', () => {
    const containerWidth = 1208; // usableWidth = 1200 after 8px divider
    const minRatio = clampAcpFocusSplitRatio(0.05, containerWidth);
    const maxRatio = clampAcpFocusSplitRatio(0.95, containerWidth);

    expect(minRatio * 1200).toBeCloseTo(ACP_FOCUS_MIN_LEFT_PX, 2);
    expect((1 - maxRatio) * 1200).toBeCloseTo(ACP_FOCUS_MIN_RIGHT_PX, 2);

    // Midpoint stays untouched
    expect(clampAcpFocusSplitRatio(0.5, containerWidth)).toBeCloseTo(0.5, 4);

    // Non-finite falls back safely
    expect(clampAcpFocusSplitRatio(Number.NaN, containerWidth)).toBeCloseTo(
      ACP_FOCUS_DEFAULT_SPLIT_RATIO,
      4,
    );

    // Pointer calculation respects container offset and min widths
    const dragLeft = computeAcpFocusSplitRatioFromPointer(100, 100, containerWidth);
    expect(dragLeft * 1200).toBeCloseTo(ACP_FOCUS_MIN_LEFT_PX, 2);

    const dragMid = computeAcpFocusSplitRatioFromPointer(704, 100, containerWidth);
    expect(dragMid).toBeCloseTo(0.5, 2);
  });

  it('matches timeline artifact refs by widgetId or artifactId', () => {
    const graph = makeArtifactBundle({
      id: 'com.pulsehub.artifact.trace-graph',
      name: 'Trace Graph',
      sourceSessionId: 'acp-1',
      kind: 'graph',
    });

    expect(findLinkedArtifactByRef([graph], 'com.pulsehub.artifact.trace-graph')).toBe(graph);
    expect(findLinkedArtifactByRef([graph], 'unknown-id', 'trace-graph')).toBe(graph);
    expect(findLinkedArtifactByRef([graph], 'com.pulsehub.artifact.missing', 'missing')).toBeNull();
  });

  it('keeps single-column focus modal completely clean with zero pill bar when session has no linked artifacts', () => {
    const session = makeSession('acp-empty');
    const runtime = makeRuntime();
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AcpFocusModal, {
          session,
          runtime,
          bundles: [],
          developerMode: false,
          onClose: () => undefined,
          onSendPrompt: () => undefined,
          onCancelTurn: () => undefined,
          onRespondPermission: () => undefined,
          onRemoveQueuedPrompt: () => undefined,
        }),
      ),
    );

    expect(html).toContain('data-layout-mode="single"');
    expect(html).toContain('data-linked-artifact-count="0"');
    expect(html).not.toContain('acp-focus-linked-artifacts-bar');
    expect(html).not.toContain('acp-focus-split-toggle-btn');
  });

  it('renders linked artifacts pill bar and hides internal identifiers in non-developer mode', () => {
    const session = makeSession('acp-with-cards');
    const runtime = makeRuntime();
    const bundles = [
      makeArtifactBundle({
        id: 'com.pulsehub.artifact.perf-report',
        name: '性能简报',
        sourceSessionId: 'acp-with-cards',
        kind: 'rich',
        version: 2,
        updatedAt: 2000,
        liveStatus: 'pending_approval',
      }),
    ];

    const htmlDefault = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AcpFocusModal, {
          session,
          runtime,
          bundles,
          developerMode: false,
          onClose: () => undefined,
          onSendPrompt: () => undefined,
          onCancelTurn: () => undefined,
          onRespondPermission: () => undefined,
          onRemoveQueuedPrompt: () => undefined,
        }),
      ),
    );

    expect(htmlDefault).toContain('data-testid="acp-focus-linked-artifacts-bar"');
    expect(htmlDefault).toContain('data-testid="acp-focus-split-toggle-btn"');
    expect(htmlDefault).toContain('产物分屏 (1)');
    expect(htmlDefault).toContain('性能简报');
    expect(htmlDefault).toContain('v2');
    expect(htmlDefault).toContain('待审批');
    expect(htmlDefault).not.toContain('acp-focus-dev-coords');
    expect(htmlDefault).not.toContain('acp-focus-artifact-dev-meta');

    // Bilingual dictionary sanity check
    const zh = getDictionary('zh-CN').acpSession.focusArtifacts;
    const en = getDictionary('en-US').acpSession.focusArtifacts;
    expect(zh.kindLabels.graph).toBe('图谱');
    expect(zh.kindLabels.rich).toBe('简报');
    expect(zh.kindLabels.markdown).toBe('文档');
    expect(zh.kindLabels.html).toBe('原型');
    expect(en.kindLabels.graph).toBe('Graph');
    expect(en.kindLabels.rich).toBe('Brief');
    expect(en.tabChat).toBe('Chat');
    expect(en.tabArtifact).toBe('Artifact Preview');
  });
});
