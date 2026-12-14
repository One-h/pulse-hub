import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  deriveAcpLineageGraph,
  resolveHighlightedLineage,
} from '@features/agent/lineage/model/acpLineage';
import { buildLineageLayoutPlan } from '@features/agent/lineage/model/acpLineageGeometry';
import { buildDefaultAcpContextPrompt } from '@features/agent/model/agentConfig';
import { ARTIFACT_FRAME_EXTENSION_ID } from '@features/artifacts/frame/artifactFrameExtension';
import {
  extractArtifactCopyText,
  formatArtifactSourceCopy,
  isSafeArtifactUrl,
  resolveArtifactSourceInfo,
} from '@features/artifacts/model/artifactDeliverables';
import { resolveLineageEdgeStyle } from '../src/features/agent/lineage/model/acpLineageOverlay';
import { ArtifactFocusModal } from '@features/artifacts';
import { WidgetCardFrame } from '../src/features/widgets/frame/WidgetCardFrame';
import { registerWorkspaceExtensions } from '../src/app/workspace/registerWorkspaceExtensions';

registerWorkspaceExtensions();
import type { AcpSessionCardRecord, CanvasInfo, CanvasLayoutItem, WidgetBundle } from '@contracts';
import { toPlainRecord } from '@shared/lib/plainRecord';
import { I18nProvider } from '@shared/i18n';
import { THEMES } from '@shared/theme/tokens';

const CANVASES: CanvasInfo[] = [
  { id: 'default', name: 'Workspace', sortOrder: 0 },
  { id: 'ops', name: 'Ops Board', sortOrder: 1 },
];

function makeSession(overrides: Partial<AcpSessionCardRecord>): AcpSessionCardRecord {
  return {
    sessionId: 'acp-root',
    canvasId: 'default',
    title: 'Lead Architect',
    engine: 'claude',
    cwd: '/tmp/repo',
    parentSessionId: null,
    archived: false,
    x: 60,
    y: 80,
    w: 360,
    h: 240,
    visible: true,
    zIndex: 1,
    pinned: false,
    status: 'done',
    archivedAt: null,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function makeArtifactBundle(
  overrides: Partial<WidgetBundle> & {
    id?: string;
    name?: string;
    renderer?: 'schema' | 'html-sandbox';
    artifact?: WidgetBundle['package']['manifest']['artifact'];
    viewHtml?: string | null;
    stateData?: Record<string, unknown>;
    layoutOverrides?: Partial<CanvasLayoutItem>;
  } = {},
): WidgetBundle & { layout: CanvasLayoutItem } {
  const id = overrides.id ?? 'com.pulsehub.artifact.spec-doc';
  const layout: CanvasLayoutItem = {
    canvasId: 'default',
    widgetId: id,
    x: 500,
    y: 80,
    w: 420,
    h: 320,
    visible: true,
    zIndex: 3,
    pinned: false,
    ...overrides.layoutOverrides,
  };
  return {
    package: {
      manifest: {
        schemaVersion: '1.0',
        id,
        name: overrides.name ?? 'Architecture RFC',
        version: '0.1.0',
        author: 'acp:canvas_deliver',
        renderer: overrides.renderer ?? 'schema',
        defaultSize: { w: 420, h: 320 },
        topics: [],
        sources: [],
        permissions: { network: [], commands: [] },
        configSchema: {},
        actions: [],
        allowAiRead: true,
        artifact:
          overrides.artifact !== undefined
            ? overrides.artifact
            : {
                kind: 'markdown',
                sourceSessionId: 'acp-worker',
                artifactId: 'spec-doc',
                version: 2,
                sourceUrl: 'https://github.com/One-h/pulse-hub/issues/174',
                sourcePath: '/tmp/docs/rfc.md',
              },
      },
      logicJs: 'export function toContext(state) { return state; }',
      viewJs: overrides.renderer === 'html-sandbox' ? '' : 'export function render() { return false; }',
      viewHtml: overrides.viewHtml ?? null,
    },
    state: {
      widgetId: id,
      state: overrides.stateData ?? {
        title: 'Architecture RFC',
        blocks: [{ type: 'markdown', content: '# RFC\n\nModular design.' }],
      },
      updatedAt: 2000,
    },
    config: null,
    layout,
    allowAiRead: true,
  };
}

describe('L1: Artifact Deliverables Contract, Lineage Graph, Copy & UI Hygiene (Issue #174)', () => {
  it('strictly validates safe http/https artifact URLs and blocks dangerous schemes', () => {
    expect(isSafeArtifactUrl('https://github.com/One-h/pulse-hub/pull/174')).toBe(
      'https://github.com/One-h/pulse-hub/pull/174',
    );
    expect(isSafeArtifactUrl('http://127.0.0.1:4820/report')).toBe(
      'http://127.0.0.1:4820/report',
    );
    for (const bad of [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'http://169.254.169.254/latest/meta-data/',
      'https://example.com/\nnewline',
      '',
      null,
      undefined,
    ]) {
      expect(isSafeArtifactUrl(bad)).toBeNull();
    }
  });

  it('extracts clean copyable content across markdown, html, pr, and rich artifacts', () => {
    const mdBundle = makeArtifactBundle();
    expect(extractArtifactCopyText(mdBundle, toPlainRecord(mdBundle.state!.state))).toBe('# RFC\n\nModular design.');

    const htmlBundle = makeArtifactBundle({
      id: 'com.pulsehub.artifact.proto',
      renderer: 'html-sandbox',
      viewHtml: '<!doctype html><html><body><h1>Demo</h1></body></html>',
      artifact: { kind: 'html', artifactId: 'proto', version: 1 },
      stateData: { title: 'Demo' },
    });
    expect(extractArtifactCopyText(htmlBundle, toPlainRecord(htmlBundle.state!.state))).toContain('<h1>Demo</h1>');

    const prBundle = makeArtifactBundle({
      id: 'com.pulsehub.artifact.pr-174',
      artifact: {
        kind: 'pr',
        artifactId: 'pr-174',
        version: 1,
        sourceUrl: 'https://github.com/One-h/pulse-hub/pull/174',
      },
      stateData: {
        title: 'Deliverable Cards',
        subtitle: '#174 · feat/174 → main',
        pr: {
          number: 174,
          title: 'Deliverable Cards',
          url: 'https://github.com/One-h/pulse-hub/pull/174',
          summary: 'Adds canvas_deliver support.',
        },
      },
    });
    const prText = extractArtifactCopyText(prBundle, toPlainRecord(prBundle.state!.state));
    expect(prText).toContain('#174 Deliverable Cards');
    expect(prText).toContain('https://github.com/One-h/pulse-hub/pull/174');
    expect(prText).toContain('Adds canvas_deliver support.');
  });

  it('unifies root ACP -> child ACP -> delivered artifact lineage family and gracefully degrades archived sources', () => {
    const root = makeSession({ sessionId: 'acp-root', title: 'Orchestrator' });
    const worker = makeSession({
      sessionId: 'acp-worker',
      title: 'Spec Worker',
      parentSessionId: 'acp-root',
      x: 480,
      y: 80,
    });
    const artifact = makeArtifactBundle({
      id: 'com.pulsehub.artifact.spec-doc',
      layoutOverrides: { x: 900, y: 80 },
    });

    const graph = deriveAcpLineageGraph([root, worker], 'default', [artifact]);
    expect(graph.edges).toHaveLength(2);
    expect(graph.edges.some((e) => e.edgeKind === 'session' && e.childSessionId === 'acp-worker')).toBe(
      true,
    );
    expect(
      graph.edges.some(
        (e) =>
          e.edgeKind === 'artifact' &&
          e.parentSessionId === 'acp-worker' &&
          e.childSessionId === 'com.pulsehub.artifact.spec-doc',
      ),
    ).toBe(true);

    // Hovering the artifact card spotlights the entire chain: root -> worker -> artifact
    const hi = resolveHighlightedLineage(graph, 'com.pulsehub.artifact.spec-doc');
    expect(hi.highlightedSessionIds.has('acp-root')).toBe(true);
    expect(hi.highlightedSessionIds.has('acp-worker')).toBe(true);
    expect(hi.highlightedSessionIds.has('com.pulsehub.artifact.spec-doc')).toBe(true);
    expect(hi.highlightedEdgeKeys.size).toBe(2);

    // Archiving the worker drops the delivery edge cleanly and degrades source info
    const archivedWorker = makeSession({
      sessionId: 'acp-worker',
      title: 'Spec Worker',
      archived: true,
      visible: false,
      archivedAt: 5000,
    });
    const degradedGraph = deriveAcpLineageGraph([root, archivedWorker], 'default', [artifact]);
    expect(degradedGraph.edges).toHaveLength(0);

    const archivedInfo = resolveArtifactSourceInfo(
      artifact.package.manifest.artifact,
      [root, archivedWorker],
      CANVASES,
      'default',
      'en-US',
    );
    expect(archivedInfo?.status).toBe('archived');
    expect(archivedInfo?.clickable).toBe(false);
    const archivedCopyEn = formatArtifactSourceCopy(archivedInfo!, 'en-US');
    expect(archivedCopyEn.label).not.toMatch(/[\u4e00-\u9fff]/);
    expect(archivedCopyEn.tooltip).not.toMatch(/[\u4e00-\u9fff]/);

    const missingInfo = resolveArtifactSourceInfo(
      artifact.package.manifest.artifact,
      [],
      CANVASES,
      'default',
      'zh-CN',
    );
    expect(missingInfo?.status).toBe('missing');
    expect(missingInfo?.clickable).toBe(false);
    expect(formatArtifactSourceCopy(missingInfo!, 'zh-CN').label).toContain('已移除');
  });

  it('distinguishes artifact delivery connectors (dashed + diamond port) and offsets mixed sibling ports', () => {
    const tokens = THEMES.obsidian;
    const sessionStyle = resolveLineageEdgeStyle('done', tokens, 0, false, 'session');
    const artifactStyle = resolveLineageEdgeStyle('done', tokens, 0, false, 'artifact');

    expect(sessionStyle.lineDash).toEqual([]);
    expect(sessionStyle.portShape).toBe('circle');
    expect(artifactStyle.lineDash).toEqual([6, 4]);
    expect(artifactStyle.portShape).toBe('diamond');

    const plan = buildLineageLayoutPlan([
      {
        key: 'lineage:p->c',
        parentSessionId: 'p',
        childSessionId: 'c',
        edgeKind: 'session',
        parentBox: { x: 60, y: 80, width: 360, height: 240 },
        childBox: { x: 480, y: 80, width: 340, height: 200 },
        childStatus: 'done',
        highlightIntensity: 0,
        revealProgress: 1,
      },
      {
        key: 'artifact:p->a',
        parentSessionId: 'p',
        childSessionId: 'a',
        edgeKind: 'artifact',
        parentBox: { x: 60, y: 80, width: 360, height: 240 },
        childBox: { x: 480, y: 320, width: 420, height: 260 },
        childStatus: 'done',
        highlightIntensity: 0,
        revealProgress: 1,
      },
    ]);

    expect(plan.busGroups).toHaveLength(2);
    const sessGroup = plan.busGroups.find((g) => g.edgeKind === 'session')!;
    const artGroup = plan.busGroups.find((g) => g.edgeKind === 'artifact')!;
    expect(Math.abs(sessGroup.parentPort.y - artGroup.parentPort.y)).toBeGreaterThanOrEqual(14);
  });

  it('renders clean artifact source bar and focus modal without jargon in default mode or CJK leakage in en-US', () => {
    const tokens = THEMES.paper;
    const worker = makeSession({ sessionId: 'acp-worker', title: 'Spec Worker' });
    const artifactBundle = makeArtifactBundle();
    const sourceInfo = resolveArtifactSourceInfo(
      artifactBundle.package.manifest.artifact,
      [worker],
      CANVASES,
      'default',
      'en-US',
    );

    const noop = () => undefined;
    const frameHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        {
          localePreference: 'en-US',
          resolvedLocale: 'en-US',
          onChangeLocalePreference: noop,
        },
        React.createElement(WidgetCardFrame, {
          bundle: artifactBundle,
          widgetState: toPlainRecord(artifactBundle.state!.state),
          widgetConfig: null,
          secretKeySet: new Set<string>(),
          tokens,
          windowHidden: false,
          lowPower: false,
          cardPointerEventsEnabled: true,
          isSelected: false,
          extensionData: {
            [ARTIFACT_FRAME_EXTENSION_ID]: {
              sourceInfo,
              onFocusSourceSession: noop,
              onOpenArtifactFocus: noop,
            },
          },
          dragPreview: null,
          resizingPreview: null,
          runningActionKey: null,
          lastActionOutcome: null,
          registerFrameRef: noop,
          onHoverWidget: noop,
          onShiftSelectPointerDown: noop,
          onDragStart: noop,
          onResizeStart: noop,
          onOpenConfig: noop,
          onTriggerAction: noop,
          onTriggerActionById: () => ({ ok: true }),
          onSandboxStateUpdate: noop,
          onRemixWidget: noop,
          onRemoveFromCanvas: noop,
          onExportWidget: noop,
          onDeleteWidget: noop,
          developerMode: false,
        }),
      ),
    );

    expect(frameHtml).toContain('data-artifact-card="true"');
    expect(frameHtml).toContain('data-testid="artifact-source-bar"');
    expect(frameHtml).toContain('data-testid="artifact-version-pill"');
    expect(frameHtml).toContain('v2');
    expect(frameHtml).toContain('data-testid="artifact-focus-btn"');
    expect(frameHtml).toContain('data-testid="artifact-copy-btn"');
    expect(frameHtml).toContain('data-testid="artifact-open-url-btn"');
    expect(frameHtml).not.toContain('com.pulsehub.artifact.spec-doc (');
    expect(frameHtml).not.toContain('html-sandbox');
    expect(frameHtml).not.toMatch(/[\u4e00-\u9fff]/);

    // Non-artifact widget must NOT render artifact source bar
    const plainBundle = makeArtifactBundle({
      id: 'com.pulsehub.plain',
      artifact: null,
    });
    const plainHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        {
          localePreference: 'en-US',
          resolvedLocale: 'en-US',
          onChangeLocalePreference: noop,
        },
        React.createElement(WidgetCardFrame, {
          bundle: plainBundle,
          widgetState: toPlainRecord(plainBundle.state!.state),
          widgetConfig: null,
          secretKeySet: new Set<string>(),
          tokens,
          windowHidden: false,
          lowPower: false,
          cardPointerEventsEnabled: true,
          isSelected: false,
          dragPreview: null,
          resizingPreview: null,
          runningActionKey: null,
          lastActionOutcome: null,
          registerFrameRef: noop,
          onHoverWidget: noop,
          onShiftSelectPointerDown: noop,
          onDragStart: noop,
          onResizeStart: noop,
          onOpenConfig: noop,
          onTriggerAction: noop,
          onTriggerActionById: () => ({ ok: true }),
          onSandboxStateUpdate: noop,
          onRemixWidget: noop,
          onRemoveFromCanvas: noop,
          onExportWidget: noop,
          onDeleteWidget: noop,
          developerMode: false,
        }),
      ),
    );
    expect(plainHtml).not.toContain('data-testid="artifact-source-bar"');
    expect(plainHtml).not.toContain('data-testid="artifact-focus-btn"');

    // Focus modal hides dev meta when developerMode=false and shows it when developerMode=true
    const modalDefault = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        {
          localePreference: 'en-US',
          resolvedLocale: 'en-US',
          onChangeLocalePreference: noop,
        },
        React.createElement(ArtifactFocusModal, {
          bundle: artifactBundle,
          widgetState: toPlainRecord(artifactBundle.state!.state),
          sourceInfo,
          tokens,
          windowHidden: false,
          lowPower: false,
          lastActionOutcome: null,
          developerMode: false,
          onClose: noop,
          onFocusSourceSession: noop,
          onSandboxStateUpdate: noop,
          onTriggerActionById: () => ({ ok: true }),
        }),
      ),
    );
    expect(modalDefault).toContain('data-testid="artifact-focus-modal"');
    expect(modalDefault).not.toContain('data-testid="artifact-focus-dev-meta"');
    expect(modalDefault).not.toMatch(/[\u4e00-\u9fff]/);

    const modalDev = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        {
          localePreference: 'en-US',
          resolvedLocale: 'en-US',
          onChangeLocalePreference: noop,
        },
        React.createElement(ArtifactFocusModal, {
          bundle: artifactBundle,
          widgetState: toPlainRecord(artifactBundle.state!.state),
          sourceInfo,
          tokens,
          windowHidden: false,
          lowPower: false,
          lastActionOutcome: null,
          developerMode: true,
          onClose: noop,
          onFocusSourceSession: noop,
          onSandboxStateUpdate: noop,
          onTriggerActionById: () => ({ ok: true }),
        }),
      ),
    );
    expect(modalDev).toContain('data-testid="artifact-focus-dev-meta"');

    // Default ACP context prompt remains <= 3 lines and includes canvas_deliver
    const prompt = buildDefaultAcpContextPrompt({
      canvasId: 'default',
      activeCanvasId: 'default',
      sessionId: 'acp-1',
    });
    expect(prompt.split('\n').length).toBeLessThanOrEqual(3);
    expect(prompt).toContain('canvas_deliver');
  });
});
