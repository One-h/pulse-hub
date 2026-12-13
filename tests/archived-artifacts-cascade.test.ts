import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  applyPreviewArtifactArchive,
  applyPreviewArtifactRestore,
  formatArchivedRelativeTime,
  formatArtifactSourceCopy,
  getLinkedArtifactsForSession,
  isArchivedArtifact,
} from '../src/canvas-runtime/artifactDeliverables';
import {
  buildCommandPaletteItems,
  searchCommandPalette,
} from '../src/canvas-runtime/commandPalette';
import { ArchivedArtifactsSection } from '../src/components/ArchivedArtifactsSection';
import { SessionCascadeModal } from '../src/components/SessionCascadeModal';
import type { AcpSessionCardRecord, CanvasInfo, WidgetArtifactKind } from '@contracts';
import type { WidgetBundleDto } from '../src/canvas-runtime/canvasSync';
import { I18nProvider } from '@shared/i18n';

const CANVASES: CanvasInfo[] = [
  { id: 'default', name: '默认画布', sortOrder: 0 },
  { id: 'ops', name: '发布值班室', sortOrder: 1 },
];

function makeArtifactBundle(opts: {
  id: string;
  artifactId: string;
  name: string;
  kind?: WidgetArtifactKind;
  sourceSessionId?: string | null;
  archivedAt?: number | null;
  archivedFromCanvasId?: string | null;
  liveStatus?: 'static' | 'pending_approval' | 'active';
}): WidgetBundleDto {
  return {
    package: {
      manifest: {
        schemaVersion: '1.0.0',
        id: opts.id,
        name: opts.name,
        version: '1.0.0',
        author: 'Pulse Hub',
        renderer: 'schema',
        topics: opts.liveStatus === 'active' ? ['artifact.live'] : [],
        defaultSize: { w: 420, h: 280 },
        permissions: { network: opts.liveStatus === 'active' ? ['127.0.0.1:8080'] : [] },
        sources: [],
        actions: [],
        configSchema: {},
        artifact: {
          kind: opts.kind ?? 'markdown',
          artifactId: opts.artifactId,
          sourceSessionId: opts.sourceSessionId ?? null,
          version: 1,
          liveStatus: opts.liveStatus ?? 'static',
          archivedAt: opts.archivedAt ?? null,
          archivedFromCanvasId: opts.archivedFromCanvasId ?? null,
        },
      },
      logicJs: 'export function onEvent(e, s) { return s; }',
    },
    state: {
      widgetId: opts.id,
      state: { title: opts.name, summary: 'Structured summary' },
      updatedAt: 1700000000000,
    },
    config: null,
    layout:
      opts.archivedAt != null
        ? null
        : {
            canvasId: 'default',
            widgetId: opts.id,
            x: 80,
            y: 120,
            w: 420,
            h: 280,
            visible: true,
            zIndex: 2,
          },
  };
}

function makeSession(sessionId: string, title: string): AcpSessionCardRecord {
  return {
    sessionId,
    canvasId: 'default',
    title,
    engine: 'claude',
    command: null,
    args: [],
    cwd: '/tmp/repo',
    remoteSessionId: null,
    model: null,
    systemPrompt: null,
    parentSessionId: null,
    archived: false,
    x: 60,
    y: 80,
    w: 420,
    h: 340,
    visible: true,
    zIndex: 1,
    pinned: false,
    status: 'done',
    lastError: null,
    modelId: null,
    availableModels: [],
    modelSwitchSupported: true,
    permissionMode: 'ask',
    timeline: [],
    archivedAt: null,
    createdAt: 1000,
    updatedAt: 1000,
  };
}

describe('L1: Archived Deliverables & Session Cascade Policy (Issue #239)', () => {
  it('identifies archived artifacts, filters linked session artifacts, and transitions preview archive/restore state', () => {
    const activeGraph = makeArtifactBundle({
      id: 'com.pulsehub.artifact.g1',
      artifactId: 'g1',
      name: 'Auth Refactor Graph',
      kind: 'graph',
      sourceSessionId: 'acp-1',
    });
    const archivedPr = makeArtifactBundle({
      id: 'com.pulsehub.artifact.pr1',
      artifactId: 'pr1',
      name: 'PR #239 Cascade',
      kind: 'pr',
      sourceSessionId: 'acp-1',
      archivedAt: 1700000100000,
      archivedFromCanvasId: 'ops',
    });
    const otherDoc = makeArtifactBundle({
      id: 'com.pulsehub.artifact.doc2',
      artifactId: 'doc2',
      name: 'Other Doc',
      sourceSessionId: 'acp-2',
    });

    expect(isArchivedArtifact(activeGraph)).toBe(false);
    expect(isArchivedArtifact(archivedPr)).toBe(true);

    const activeLinked = getLinkedArtifactsForSession(
      [activeGraph, archivedPr, otherDoc],
      'acp-1',
      { includeArchived: false },
    );
    expect(activeLinked.map((b) => b.package.manifest.id)).toEqual(['com.pulsehub.artifact.g1']);

    const allLinked = getLinkedArtifactsForSession(
      [activeGraph, archivedPr, otherDoc],
      'acp-1',
      { includeArchived: true },
    );
    expect(allLinked.map((b) => b.package.manifest.id)).toEqual([
      'com.pulsehub.artifact.g1',
      'com.pulsehub.artifact.pr1',
    ]);

    const liveCard = makeArtifactBundle({
      id: 'com.pulsehub.artifact.live1',
      artifactId: 'live1',
      name: 'Live Monitor',
      sourceSessionId: 'acp-1',
      liveStatus: 'active',
    });
    const archivedPkg = applyPreviewArtifactArchive(liveCard.package, 'ops', 1700000200000);
    expect(archivedPkg.manifest.artifact?.archivedAt).toBe(1700000200000);
    expect(archivedPkg.manifest.artifact?.archivedFromCanvasId).toBe('ops');
    expect(archivedPkg.manifest.artifact?.liveStatus).toBe('static');
    expect(archivedPkg.manifest.permissions?.network).toEqual([]);

    const restoredPkg = applyPreviewArtifactRestore(archivedPkg);
    expect(restoredPkg.manifest.artifact?.archivedAt).toBeNull();
    expect(restoredPkg.manifest.artifact?.archivedFromCanvasId).toBe('ops');
  });

  it('distinguishes archived vs removed (orphan) source session copy in zh-CN and en-US', () => {
    const baseResolution = {
      parentSessionId: 'acp-1',
      title: 'S1',
      canvasId: null,
      canvasName: null,
      parentSession: null,
      clickable: false,
    };
    const archivedCopyZh = formatArtifactSourceCopy(
      { ...baseResolution, status: 'archived' },
      'zh-CN',
    );
    const missingCopyZh = formatArtifactSourceCopy(
      { ...baseResolution, status: 'missing' },
      'zh-CN',
    );
    expect(archivedCopyZh.label).not.toBe(missingCopyZh.label);
    expect(missingCopyZh.label).toContain('已移除');

    const archivedCopyEn = formatArtifactSourceCopy(
      { ...baseResolution, status: 'archived' },
      'en-US',
    );
    const missingCopyEn = formatArtifactSourceCopy(
      { ...baseResolution, status: 'missing' },
      'en-US',
    );
    expect(archivedCopyEn.label).not.toBe(missingCopyEn.label);
    expect(missingCopyEn.label.toLowerCase()).toContain('removed');

    const now = 1700000000000;
    expect(formatArchivedRelativeTime(now - 20_000, now, 'en-US')).toContain('just now');
    expect(formatArchivedRelativeTime(now - 5 * 60_000, now, 'en-US')).toContain('5m');
    expect(formatArchivedRelativeTime(now - 3 * 3600_000, now, 'zh-CN')).toContain('3 小时前');
  });

  it('indexes archived deliverables in Cmd+K Command Palette with restore primary & focus secondary actions', () => {
    const archivedGraph = makeArtifactBundle({
      id: 'com.pulsehub.artifact.archived-graph',
      artifactId: 'archived-graph',
      name: 'Release Postmortem Graph',
      kind: 'graph',
      sourceSessionId: 'acp-1',
      archivedAt: 1700000500000,
      archivedFromCanvasId: 'ops',
    });

    const items = buildCommandPaletteItems({
      canvases: CANVASES,
      activeCanvasId: 'default',
      bundles: [archivedGraph],
      sessions: [],
      activeThemeId: 'obsidian',
      acpDrawerOpen: false,
      unreadNotificationCount: 0,
      pendingHitlCount: 0,
      developerMode: false,
      locale: 'zh-CN',
    });

    const archivedItem = items.find((i) => i.id === 'artifact:com.pulsehub.artifact.archived-graph:archived');
    expect(archivedItem).toBeDefined();
    expect(archivedItem?.group).toBe('artifacts');
    expect(archivedItem?.featuredOnEmpty).toBe(false);
    expect(archivedItem?.supportsSecondaryAction).toBe(true);
    expect(archivedItem?.badge).toBe('已归档');
    expect(archivedItem?.secondaryBadge).toBe('图谱');
    expect(archivedItem?.payload).toMatchObject({
      kind: 'artifact',
      widgetId: 'com.pulsehub.artifact.archived-graph',
      canvasId: 'ops',
      archived: true,
    });

    const searchByKeyword = searchCommandPalette(items, '归档 Postmortem');
    expect(searchByKeyword.flatItems.some((i) => i.id === archivedItem?.id)).toBe(true);
  });

  it('renders ArchivedArtifactsSection and SessionCascadeModal without internal jargon', () => {
    const linked = [
      makeArtifactBundle({
        id: 'com.pulsehub.artifact.g1',
        artifactId: 'g1',
        name: 'Auth Graph',
        kind: 'graph',
        sourceSessionId: 'acp-1',
        archivedAt: Date.now() - 120_000,
        archivedFromCanvasId: 'ops',
      }),
    ];

    const drawerHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(ArchivedArtifactsSection, {
          archivedArtifacts: linked,
          canvases: CANVASES,
          onPreviewArtifact: () => {},
          onRestoreArtifact: () => {},
          onDeleteArchivedArtifact: () => {},
          onClearArchivedArtifacts: () => {},
        }),
      ),
    );
    expect(drawerHtml).toContain('data-testid="archived-artifacts-section"');
    expect(drawerHtml).toContain('data-testid="archived-artifacts-clear-all-btn"');
    expect(drawerHtml).toContain('data-testid="archived-artifact-preview-btn"');
    expect(drawerHtml).toContain('data-testid="archived-artifact-restore-btn"');
    expect(drawerHtml).toContain('Auth Graph');
    expect(drawerHtml).toContain('发布值班室');

    const deleteModalHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(SessionCascadeModal, {
          dialog: {
            mode: 'delete',
            session: makeSession('acp-1', 'Claude · Auth'),
            linkedArtifacts: linked,
          },
          onConfirm: () => {},
          onCancel: () => {},
        }),
      ),
    );
    expect(deleteModalHtml).toContain('data-testid="session-cascade-modal"');
    expect(deleteModalHtml).toContain('data-cascade-mode="delete"');
    expect(deleteModalHtml).toContain('data-testid="cascade-option-keep"');
    expect(deleteModalHtml).toContain('data-testid="cascade-option-archive"');
    expect(deleteModalHtml).toContain('data-testid="cascade-option-delete"');

    // UI copy hygiene: no raw internal jargon in visible user-facing copy
    const stripTags = (html: string) => html.replace(/<[^>]+>/g, ' ');
    const drawerText = stripTags(drawerHtml);
    const deleteModalText = stripTags(deleteModalHtml);
    for (const forbidden of ['ACP', 'MCP', 'SQLite', 'Event Bus', 'com.pulsehub.']) {
      expect(drawerText).not.toContain(forbidden);
      expect(deleteModalText).not.toContain(forbidden);
    }
  });
});
