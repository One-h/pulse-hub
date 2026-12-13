import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  reconcileSelectedArtifactId,
  resolveFocusSplitAfterArtifactsChange,
} from '../src/canvas-runtime/acpFocusLinkedArtifacts';
import type { AcpSessionRuntimeState } from '../src/canvas-runtime/acpSessionTimeline';
import { AcpFocusArtifactPane } from '../src/components/AcpFocusArtifactPane';
import {
  AcpFocusLinkedArtifactsBar,
  triggerArtifactPillDelete,
} from '../src/components/AcpFocusLinkedArtifactsBar';
import { AcpFocusModal } from '../src/components/AcpFocusModal';
import type { AcpSessionCardRecord } from '@contracts';
import type { WidgetBundleDto } from '../src/canvas-runtime/canvasSync';
import { getDictionary, I18nProvider } from '@shared/i18n';
import { THEMES } from '@shared/theme/tokens';

const BANNED_DEFAULT_JARGON = [
  'com.pulsehub.',
  'sourceSessionId',
  'artifactId',
  '0 FPS',
  '--ph-',
  'canvas-worker',
  'html-sandbox',
];

function makeArtifactBundle(opts: {
  id: string;
  name: string;
  sourceSessionId: string;
  kind?: 'graph' | 'rich' | 'markdown' | 'pr' | 'html';
  version?: number;
  updatedAt?: number;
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
          archivedAt: null,
        },
      },
      logicJs: 'export function toContext(state) { return state; }',
      viewJs: 'export function render() { return false; }',
      viewHtml: kind === 'html' ? '<html><body>Hello</body></html>' : null,
    },
    state: {
      widgetId: opts.id,
      state: { title: opts.name, blocks: [] },
      updatedAt: opts.updatedAt ?? 2000,
    },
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

function extractVisibleText(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function assertNoNestedButtons(html: string): void {
  const tokenRegex = /<\/?button\b/gi;
  let depth = 0;
  let match: RegExpExecArray | null;
  let buttonCount = 0;
  while ((match = tokenRegex.exec(html)) !== null) {
    const token = match[0].toLowerCase();
    if (token === '<button') {
      depth += 1;
      buttonCount += 1;
      expect(depth, `Detected nested <button> in HTML: ${html}`).toBe(1);
    } else {
      depth -= 1;
      expect(depth).toBeGreaterThanOrEqual(0);
    }
  }
  expect(depth).toBe(0);
  expect(buttonCount).toBeGreaterThan(0);
}

describe('Issue #342: ACP Focus Linked Artifact Deletion (L1)', () => {
  it('renders pill bar with non-nested sibling <button> elements and omits delete button when callback is absent', () => {
    const bundles = [
      makeArtifactBundle({
        id: 'com.pulsehub.artifact.graph-1',
        name: '根因图谱',
        sourceSessionId: 'acp-342',
        kind: 'graph',
        version: 3,
      }),
      makeArtifactBundle({
        id: 'com.pulsehub.artifact.brief-2',
        name: '回归简报',
        sourceSessionId: 'acp-342',
        kind: 'rich',
        version: 2,
      }),
    ];

    const htmlWithDelete = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AcpFocusLinkedArtifactsBar, {
          artifacts: bundles,
          selectedWidgetId: 'com.pulsehub.artifact.graph-1',
          isPreviewActive: true,
          newlyDeliveredIds: new Set<string>(),
          onSelectArtifact: vi.fn(),
          onDeleteArtifact: vi.fn(),
        }),
      ),
    );

    assertNoNestedButtons(htmlWithDelete);
    expect(htmlWithDelete).toContain('<div class="acp-focus-artifact-pill is-selected  has-delete-action"');
    expect(htmlWithDelete).toContain('data-testid="acp-focus-artifact-pill-select"');
    expect(htmlWithDelete).toContain('data-testid="acp-focus-artifact-pill-delete"');
    expect(htmlWithDelete).toContain('aria-label="删除产物 根因图谱"');
    expect(htmlWithDelete).toContain('title="删除产物「回归简报」"');
    const visibleWithDelete = extractVisibleText(htmlWithDelete);
    for (const term of BANNED_DEFAULT_JARGON) {
      expect(visibleWithDelete).not.toContain(term);
    }

    const htmlWithoutDelete = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(AcpFocusLinkedArtifactsBar, {
          artifacts: bundles,
          selectedWidgetId: 'com.pulsehub.artifact.graph-1',
          isPreviewActive: true,
          newlyDeliveredIds: new Set<string>(),
          onSelectArtifact: vi.fn(),
        }),
      ),
    );

    assertNoNestedButtons(htmlWithoutDelete);
    expect(htmlWithoutDelete).not.toContain('acp-focus-artifact-pill-delete');
  });

  it('calls stopPropagation and onDeleteArtifact without invoking onSelectArtifact when pill delete is triggered', () => {
    const onSelectArtifact = vi.fn();
    const onDeleteArtifact = vi.fn();
    const stopPropagation = vi.fn();

    triggerArtifactPillDelete(
      { stopPropagation },
      'com.pulsehub.artifact.brief-2',
      onDeleteArtifact,
    );

    expect(stopPropagation).toHaveBeenCalledTimes(1);
    expect(onDeleteArtifact).toHaveBeenCalledTimes(1);
    expect(onDeleteArtifact).toHaveBeenCalledWith('com.pulsehub.artifact.brief-2');
    expect(onSelectArtifact).not.toHaveBeenCalled();
  });

  it('renders delete button in AcpFocusArtifactPane header with localized copy and no jargon in default mode', () => {
    const bundle = makeArtifactBundle({
      id: 'com.pulsehub.artifact.doc-1',
      name: '回滚手册',
      sourceSessionId: 'acp-342',
      kind: 'markdown',
      version: 1,
    });

    const zhHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AcpFocusArtifactPane, {
          bundle,
          tokens: THEMES.obsidian,
          windowHidden: false,
          lowPower: false,
          lastActionOutcome: null,
          developerMode: false,
          onDeleteArtifact: vi.fn(),
          onCollapseSplit: vi.fn(),
          onSandboxStateUpdate: vi.fn(),
          onTriggerActionById: () => ({ ok: true }),
        }),
      ),
    );

    assertNoNestedButtons(zhHtml);
    expect(zhHtml).toContain('data-testid="acp-focus-artifact-delete-btn"');
    expect(zhHtml).toContain('acp-focus-pane-btn-danger');
    expect(zhHtml).toContain('>删除</button>');
    expect(zhHtml).toContain('aria-label="删除产物 回滚手册"');
    expect(zhHtml).not.toContain('acp-focus-artifact-dev-meta');
    const zhVisible = extractVisibleText(zhHtml);
    for (const term of BANNED_DEFAULT_JARGON) {
      expect(zhVisible).not.toContain(term);
    }

    const enHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(AcpFocusArtifactPane, {
          bundle,
          tokens: THEMES.obsidian,
          windowHidden: false,
          lowPower: false,
          lastActionOutcome: null,
          developerMode: false,
          onDeleteArtifact: vi.fn(),
          onCollapseSplit: vi.fn(),
          onSandboxStateUpdate: vi.fn(),
          onTriggerActionById: () => ({ ok: true }),
        }),
      ),
    );

    expect(enHtml).toContain('>Delete</button>');
    expect(enHtml).toContain('aria-label="Delete deliverable 回滚手册"');

    const withoutDeleteHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AcpFocusArtifactPane, {
          bundle,
          tokens: THEMES.obsidian,
          windowHidden: false,
          lowPower: false,
          lastActionOutcome: null,
          developerMode: false,
          onCollapseSplit: vi.fn(),
          onSandboxStateUpdate: vi.fn(),
          onTriggerActionById: () => ({ ok: true }),
        }),
      ),
    );
    expect(withoutDeleteHtml).not.toContain('acp-focus-artifact-delete-btn');
  });

  it('wires onDeleteArtifact through AcpFocusModal to the pill bar', () => {
    const session = makeSession('acp-342');
    const runtime = makeRuntime();
    const bundles = [
      makeArtifactBundle({
        id: 'com.pulsehub.artifact.a',
        name: '产物 A',
        sourceSessionId: 'acp-342',
      }),
    ];

    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AcpFocusModal, {
          session,
          runtime,
          bundles,
          developerMode: false,
          onDeleteArtifact: vi.fn(),
          onClose: vi.fn(),
          onSendPrompt: vi.fn(),
          onCancelTurn: vi.fn(),
          onRespondPermission: vi.fn(),
          onRemoveQueuedPrompt: vi.fn(),
        }),
      ),
    );

    assertNoNestedButtons(html);
    expect(html).toContain('data-testid="acp-focus-artifact-pill-delete"');
    const zh = getDictionary('zh-CN').acpSession.focusArtifacts;
    const en = getDictionary('en-US').acpSession.focusArtifacts;
    expect(zh.deleteArtifactBtn).toBe('删除');
    expect(en.deleteArtifactBtn).toBe('Delete');
  });

  it('handles all three post-deletion state transitions smoothly', () => {
    const a = makeArtifactBundle({
      id: 'com.pulsehub.artifact.a',
      name: 'A',
      sourceSessionId: 'acp-342',
      updatedAt: 4000,
    });
    const b = makeArtifactBundle({
      id: 'com.pulsehub.artifact.b',
      name: 'B',
      sourceSessionId: 'acp-342',
      updatedAt: 3000,
    });
    const c = makeArtifactBundle({
      id: 'com.pulsehub.artifact.c',
      name: 'C',
      sourceSessionId: 'acp-342',
      updatedAt: 2000,
    });
    const d = makeArtifactBundle({
      id: 'com.pulsehub.artifact.d',
      name: 'D',
      sourceSessionId: 'acp-342',
      updatedAt: 1000,
    });

    const initialOrder = [
      a.package.manifest.id,
      b.package.manifest.id,
      c.package.manifest.id,
      d.package.manifest.id,
    ];

    // 1. Delete non-currently-previewed item (delete c while b is selected) -> keep b & splitOpen=true
    const afterDeleteNonCurrent = resolveFocusSplitAfterArtifactsChange({
      prevCount: 4,
      nextArtifacts: [a, b, d],
      currentSelectedId: b.package.manifest.id,
      previousOrderedIds: initialOrder,
      splitOpen: true,
      narrowActiveTab: 'artifact',
    });
    expect(afterDeleteNonCurrent).toEqual({
      selectedWidgetId: b.package.manifest.id,
      splitOpen: true,
      narrowActiveTab: 'artifact',
    });

    // 2a. Delete currently-previewed middle item (delete b while b is selected) -> step forward to d (same index)
    const afterDeleteMiddle = resolveFocusSplitAfterArtifactsChange({
      prevCount: 3,
      nextArtifacts: [a, d],
      currentSelectedId: b.package.manifest.id,
      previousOrderedIds: [a.package.manifest.id, b.package.manifest.id, d.package.manifest.id],
      splitOpen: true,
      narrowActiveTab: 'artifact',
    });
    expect(afterDeleteMiddle).toEqual({
      selectedWidgetId: d.package.manifest.id,
      splitOpen: true,
      narrowActiveTab: 'artifact',
    });

    // 2b. Delete currently-previewed tail item (delete d while d is selected) -> fall back to previous item (a)
    const afterDeleteTail = resolveFocusSplitAfterArtifactsChange({
      prevCount: 2,
      nextArtifacts: [a],
      currentSelectedId: d.package.manifest.id,
      previousOrderedIds: [a.package.manifest.id, d.package.manifest.id],
      splitOpen: true,
      narrowActiveTab: 'artifact',
    });
    expect(afterDeleteTail).toEqual({
      selectedWidgetId: a.package.manifest.id,
      splitOpen: true,
      narrowActiveTab: 'artifact',
    });

    // Also verify reconcileSelectedArtifactId directly for deleting first item (a) -> next item (b)
    expect(
      reconcileSelectedArtifactId(a.package.manifest.id, [b, c], [
        a.package.manifest.id,
        b.package.manifest.id,
        c.package.manifest.id,
      ]),
    ).toBe(b.package.manifest.id);

    // 3. Delete the last remaining artifact -> collapse split & reset narrow tab to chat
    const afterDeleteLast = resolveFocusSplitAfterArtifactsChange({
      prevCount: 1,
      nextArtifacts: [],
      currentSelectedId: a.package.manifest.id,
      previousOrderedIds: [a.package.manifest.id],
      splitOpen: true,
      narrowActiveTab: 'artifact',
    });
    expect(afterDeleteLast).toEqual({
      selectedWidgetId: null,
      splitOpen: false,
      narrowActiveTab: 'chat',
    });
  });
});
