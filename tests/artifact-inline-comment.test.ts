import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { GraphEdge, GraphNode, WidgetBundle } from '@contracts';
import {
  buildBlockInlineAnchor,
  buildGraphNodeInlineAnchor,
  buildInlineCommentChipKey,
  buildInlineCommentWireBlock,
  buildSelectionInlineAnchor,
  formatInlineCommentDisplayText,
  MAX_INLINE_EXCERPT_CHARS,
  MAX_INLINE_NEIGHBORS_PER_SIDE,
  redactSensitiveInlineText,
  resolveInlineCommentSourceState,
  validateInlineCommentSubmission,
} from '@features/artifacts/inline-comment/model/artifactInlineComment';
import {
  ArtifactVersionHistoryStore,
  MAX_CACHED_ARTIFACT_VERSIONS,
  summarizeArtifactStateDiff,
} from '@features/artifacts/inline-comment/model/artifactVersionHistory';
import {
  buildInlineCommentContextChip,
  formatContextChipsDisplayPrefix,
} from '@features/agent/composer/model/canvasContextChips';
import { packCanvasContextForPrompt } from '@features/agent/composer/model/canvasContextPacker';
import { AcpContextChipsBar } from '@features/agent/composer/components/AcpContextChipsBar';
import { stripInjectedAcpPromptContext } from '@features/agent/model/agentConfig';
import { SchemaCard } from '@features/widgets';
import { I18nProvider, getDictionary } from '@shared/i18n';
import { ArtifactPreviewBody } from '@features/artifacts';
import { THEMES } from '@shared/theme/tokens';

function makeArtifactBundle(overrides: {
  id: string;
  artifactId: string;
  title: string;
  kind: 'markdown' | 'rich' | 'pr' | 'graph' | 'html';
  version?: number;
  allowAiRead?: boolean;
  manifestAllowAiRead?: boolean;
  sourceSessionId?: string | null;
  state?: Record<string, unknown>;
  renderer?: 'schema' | 'html-sandbox';
}): WidgetBundle {
  return {
    allowAiRead: overrides.allowAiRead ?? true,
    package: {
      manifest: {
        schemaVersion: '1.0',
        id: overrides.id,
        name: overrides.title,
        version: `0.${overrides.version ?? 1}.0`,
        author: 'Pulse Hub',
        renderer: overrides.renderer ?? (overrides.kind === 'html' ? 'html-sandbox' : 'schema'),
        topics: [],
        defaultSize: { w: 420, h: 300 },
        permissions: { network: [] },
        sources: [],
        actions: [],
        ...(overrides.manifestAllowAiRead !== undefined
          ? { allowAiRead: overrides.manifestAllowAiRead }
          : {}),
        artifact: {
          artifactId: overrides.artifactId,
          kind: overrides.kind,
          version: overrides.version ?? 1,
          liveStatus: 'static',
          sourceSessionId: overrides.sourceSessionId ?? 'acp-source-1',
        },
      },
      logicJs: '',
      viewJs: '',
      ...(overrides.kind === 'html' ? { viewHtml: '<html><body>Safe sandbox</body></html>' } : {}),
    },
    layout: {
      canvasId: 'default',
      widgetId: overrides.id,
      x: 100,
      y: 100,
      w: 420,
      h: 300,
      zIndex: 1,
      visible: true,
      pinned: false,
    },
    state: {
      widgetId: overrides.id,
      state: overrides.state ?? {},
      updatedAt: 1700000000000,
    },
    config: null,
  };
}

describe('artifact inline comment model (Issue #474)', () => {
  it('redacts sensitive secrets and truncates oversized selection excerpts', () => {
    const rawSecret =
      'Use Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.supersecret and api_key=abc123456789 with token sk-proj1234567890abcdef and ghp_1234567890abcdef1234';
    const redacted = redactSensitiveInlineText(rawSecret);
    expect(redacted).not.toContain('supersecret');
    expect(redacted).not.toContain('abc123456789');
    expect(redacted).not.toContain('sk-proj1234567890abcdef');
    expect(redacted).not.toContain('ghp_1234567890abcdef1234');
    expect(redacted).toContain('[REDACTED]');

    const longText = 'A'.repeat(MAX_INLINE_EXCERPT_CHARS + 400);
    const anchor = buildSelectionInlineAnchor({
      selectedText: longText,
      surroundingText: 'Context line before ' + longText,
      locale: 'zh-CN',
    });
    expect(anchor).not.toBeNull();
    expect(anchor!.type).toBe('selection');
    expect(anchor!.anchorId).toMatch(/^sel-[a-z0-9]+$/);
    expect(anchor!.excerpt.length).toBeLessThanOrEqual(MAX_INLINE_EXCERPT_CHARS);
    expect(anchor!.excerpt.endsWith('…[truncated]')).toBe(true);
    expect(anchor!.label).toContain('划词');
  });

  it('produces deterministic selection anchor IDs and rejects blank selections', () => {
    expect(buildSelectionInlineAnchor({ selectedText: '   \n\t ' })).toBeNull();
    const a1 = buildSelectionInlineAnchor({ selectedText: 'Key takeaway', locale: 'en-US' });
    const a2 = buildSelectionInlineAnchor({ selectedText: 'Key takeaway', locale: 'en-US' });
    expect(a1?.anchorId).toBe(a2?.anchorId);
    expect(a1?.label).toContain('Selection');
  });

  it('builds structured block anchors for table_row, checklist_item, callout, and kpi', () => {
    const rowAnchor = buildBlockInlineAnchor({
      locale: 'zh-CN',
      target: {
        kind: 'table_row',
        anchorId: 'table:0:row:1',
        blockType: 'table',
        path: '0',
        rowIndex: 1,
        label: '指标明细',
        excerpt: '模块: auth | 耗时: 42ms',
        context: 'Table: 指标明细 · Columns: 模块, 耗时 · Row 2 of 3',
      },
    });
    expect(rowAnchor?.label).toBe('指标明细 · 表格第 2 行');
    expect(rowAnchor?.blockKind).toBe('table_row');

    const checklistAnchor = buildBlockInlineAnchor({
      locale: 'zh-CN',
      target: {
        kind: 'checklist_item',
        anchorId: 'checklist:1:item:0',
        blockType: 'checklist',
        path: '1',
        itemIndex: 0,
        label: '上线检查',
        excerpt: '[ ] 补充回滚预案',
        context: 'Checklist: 上线检查 · Item 1 of 2 · Checked: no',
      },
    });
    expect(checklistAnchor?.label).toBe('上线检查 · 清单项 1');

    const calloutAnchor = buildBlockInlineAnchor({
      locale: 'zh-CN',
      target: {
        kind: 'callout',
        anchorId: 'callout:2',
        blockType: 'callout',
        path: '2',
        label: '风险提示',
        excerpt: '风险提示 — 未覆盖超时降级',
      },
    });
    expect(calloutAnchor?.label).toContain('提示块');

    const kpiAnchor = buildBlockInlineAnchor({
      locale: 'en-US',
      target: {
        kind: 'kpi',
        anchorId: 'kpi:3:item:0',
        blockType: 'kpi',
        path: '3',
        itemIndex: 0,
        label: 'P95 Latency',
        excerpt: 'P95 Latency: 120 ms (+15%)',
      },
    });
    expect(kpiAnchor?.label).toContain('Metric');
  });

  it('builds graph node anchors with bounded upstream/downstream neighbor summaries', () => {
    const nodes: GraphNode[] = [
      { id: 'target', title: '缓存穿透分析', status: 'active', summary: '热点 key 失效导致回源放大', createdSeq: 1, updatedSeq: 2 },
      ...Array.from({ length: 8 }, (_, idx): GraphNode => ({
        id: `up-${idx}`,
        title: `上游线索 ${idx}`,
        status: 'verified',
        createdSeq: 1,
        updatedSeq: 1,
      })),
      ...Array.from({ length: 8 }, (_, idx): GraphNode => ({
        id: `down-${idx}`,
        title: `下游方案 ${idx}`,
        status: 'exploring',
        createdSeq: 2,
        updatedSeq: 2,
      })),
    ];
    const edges: GraphEdge[] = [
      ...Array.from({ length: 8 }, (_, idx): GraphEdge => ({
        id: `e-up-${idx}`,
        from: `up-${idx}`,
        to: 'target',
        kind: 'supports',
        createdSeq: 1,
      })),
      ...Array.from({ length: 8 }, (_, idx): GraphEdge => ({
        id: `e-down-${idx}`,
        from: 'target',
        to: `down-${idx}`,
        kind: 'leads_to',
        createdSeq: 2,
      })),
    ];

    const anchor = buildGraphNodeInlineAnchor({
      node: nodes[0],
      nodes,
      edges,
      branchId: 'main',
      stepSeq: 3,
      locale: 'zh-CN',
    });

    expect(anchor.type).toBe('node');
    expect(anchor.anchorId).toBe('target');
    expect(anchor.upstreamNeighbors?.length).toBe(MAX_INLINE_NEIGHBORS_PER_SIDE);
    expect(anchor.downstreamNeighbors?.length).toBe(MAX_INLINE_NEIGHBORS_PER_SIDE);
    expect(anchor.context).toContain('上游');
    expect(anchor.context).toContain('下游');
    expect(anchor.context).toContain('上游线索 0');
    expect(anchor.context).toContain('下游方案 0');
    expect(anchor.context).toContain('branch: main · step: 3');
  });

  it('strictly blocks submission when allowAiRead is false or input is empty', () => {
    const anchor = buildSelectionInlineAnchor({ selectedText: 'Secret plan', locale: 'zh-CN' })!;
    expect(
      validateInlineCommentSubmission({ allowAiRead: false, anchor, comment: 'Revise this' }),
    ).toEqual({ ok: false, reason: 'ai_read_disabled' });
    expect(
      validateInlineCommentSubmission({ allowAiRead: true, anchor, comment: '   ' }),
    ).toEqual({ ok: false, reason: 'empty_comment' });
    expect(
      validateInlineCommentSubmission({
        allowAiRead: true,
        anchor: { type: 'selection', anchorId: '', label: '', excerpt: '' },
        comment: 'Revise',
      }),
    ).toEqual({ ok: false, reason: 'empty_anchor' });
    expect(
      validateInlineCommentSubmission({ allowAiRead: true, anchor, comment: '  补充示例  ' }),
    ).toEqual({ ok: true, comment: '补充示例' });
  });

  it('resolves source session states for active, archived, and missing sessions', () => {
    expect(
      resolveInlineCommentSourceState({
        parentSessionId: 's1',
        status: 'same-canvas',
        title: 'S1',
        canvasId: 'default',
        canvasName: 'Default',
        clickable: true,
        parentSession: null,
      }),
    ).toBe('active');
    expect(
      resolveInlineCommentSourceState({
        parentSessionId: 's1',
        status: 'cross-canvas',
        title: 'S1',
        canvasId: 'c2',
        canvasName: 'C2',
        clickable: true,
        parentSession: null,
      }),
    ).toBe('active');
    expect(
      resolveInlineCommentSourceState({
        parentSessionId: 's1',
        status: 'archived',
        title: 'S1',
        canvasId: null,
        canvasName: null,
        clickable: false,
        parentSession: null,
      }),
    ).toBe('archived');
    expect(resolveInlineCommentSourceState(null)).toBe('missing');
  });

  it('guides agents to update in-place via canvas_deliver or canvas_graph_patch with same artifactId', () => {
    const mdWire = buildInlineCommentWireBlock({
      widgetId: 'com.pulsehub.artifact.arch-doc',
      artifactId: 'arch-doc',
      artifactKind: 'markdown',
      title: '架构文档',
      version: 2,
      anchor: buildSelectionInlineAnchor({ selectedText: '重试退避策略', locale: 'zh-CN' })!,
      comment: '补上最大退避上限',
    });
    expect(mdWire).toContain('artifactId: arch-doc');
    expect(mdWire).toContain('version: v2');
    expect(mdWire).toContain('canvas_deliver');
    expect(mdWire).toContain('v2 to v3');

    const graphWire = buildInlineCommentWireBlock({
      widgetId: 'com.pulsehub.artifact.rca-graph',
      artifactId: 'rca-graph',
      artifactKind: 'graph',
      title: '根因图谱',
      version: 1,
      anchor: {
        type: 'node',
        anchorId: 'node-db',
        label: '节点「连接池耗尽」',
        excerpt: '连接池耗尽 [进行中]',
      },
      comment: '补充连接池指标证据',
    });
    expect(graphWire).toContain('canvas_graph_patch');
    expect(graphWire).toContain('artifactId: "rca-graph"');
    expect(graphWire).toContain('node-db');
  });
});

describe('context chip integration & permission enforcement', () => {
  it('supports multiple distinct inline anchors on the same artifact and enforces live allowAiRead', async () => {
    const bundle = makeArtifactBundle({
      id: 'com.pulsehub.artifact.report',
      artifactId: 'report-1',
      title: '性能报告',
      kind: 'rich',
      version: 1,
      allowAiRead: true,
      state: { title: '性能报告', blocks: [{ type: 'markdown', content: 'body' }] },
    });

    const anchorA = buildBlockInlineAnchor({
      locale: 'zh-CN',
      target: {
        kind: 'table_row',
        anchorId: 'table:0:row:0',
        blockType: 'table',
        path: '0',
        rowIndex: 0,
        excerpt: 'API: /login | P95: 320ms',
      },
    })!;
    const anchorB = buildBlockInlineAnchor({
      locale: 'zh-CN',
      target: {
        kind: 'callout',
        anchorId: 'callout:1',
        blockType: 'callout',
        path: '1',
        label: '瓶颈',
        excerpt: '瓶颈 — 缺少连接池预热',
      },
    })!;

    expect(buildInlineCommentChipKey(bundle.package.manifest.id, anchorA)).not.toBe(
      buildInlineCommentChipKey(bundle.package.manifest.id, anchorB),
    );

    const chipA = buildInlineCommentContextChip({
      widgetId: bundle.package.manifest.id,
      artifactId: 'report-1',
      artifactTitle: '性能报告',
      artifactKind: 'rich',
      version: 1,
      sourceSessionId: 'acp-source-1',
      allowAiRead: true,
      anchor: anchorA,
      comment: '拆出缓存命中率',
    });
    const chipB = buildInlineCommentContextChip({
      widgetId: bundle.package.manifest.id,
      artifactId: 'report-1',
      artifactTitle: '性能报告',
      artifactKind: 'rich',
      version: 1,
      sourceSessionId: 'acp-source-1',
      allowAiRead: true,
      anchor: anchorB,
      comment: '补充预热方案',
    });

    const displayText = formatInlineCommentDisplayText({
      title: '性能报告',
      version: 1,
      anchor: anchorA,
      comment: '拆出缓存命中率',
    });
    expect(displayText).toBe('[@性能报告 v1 · 表格第 1 行] 拆出缓存命中率');
    expect(stripInjectedAcpPromptContext(displayText)).toBe(displayText);
    expect(formatContextChipsDisplayPrefix([chipA, chipB])).toContain('表格第 1 行');
    expect(formatContextChipsDisplayPrefix([chipA, chipB])).toContain('提示块');

    // Both distinct anchors are packed independently
    const packed = await packCanvasContextForPrompt({
      chips: [chipA, chipB],
      canvasId: 'default',
      bundles: [bundle],
      zones: [],
      locale: 'zh-CN',
    });
    expect(packed.cards).toHaveLength(2);
    expect(packed.skippedBlocked).toHaveLength(0);
    expect(packed.blockText).toContain('[Pulse Hub Inline Artifact Comment]');
    expect(packed.blockText).toContain('拆出缓存命中率');
    expect(packed.blockText).toContain('补充预热方案');

    // Flipping allowAiRead to false blocks live packing at send time!
    const blockedBundle: WidgetBundle = { ...bundle, allowAiRead: false };
    const packedBlocked = await packCanvasContextForPrompt({
      chips: [chipA],
      canvasId: 'default',
      bundles: [blockedBundle],
      zones: [],
      locale: 'zh-CN',
    });
    expect(packedBlocked.cards).toHaveLength(0);
    expect(packedBlocked.skippedBlocked).toHaveLength(1);
    expect(packedBlocked.blockText).not.toContain('/login');

    // AcpContextChipsBar SSR renders clean Chinese anchor badges without internal jargon
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AcpContextChipsBar, {
          chips: [chipA],
          onRemoveChip: () => {},
        }),
      ),
    );
    expect(html).toContain('区块');
    expect(html).toContain('性能报告');
    expect(html).toContain('表格第 1 行');
    expect(html).not.toContain('allowAiRead');
    expect(html).not.toContain('canvas_deliver');
  });
});

describe('artifact version history store & evolution notices', () => {
  it('tracks version upgrades, pending inline comment closure, graph patches, and bounded ring buffer', () => {
    const store = new ArtifactVersionHistoryStore();
    store.observe({
      artifactId: 'doc-1',
      version: 1,
      title: '设计文档',
      state: { blocks: [{ type: 'markdown', content: 'v1 text' }] },
      locale: 'zh-CN',
      now: 1000,
    });
    store.markRevisionRequested('doc-1', 1);
    expect(store.hasPendingRevision('doc-1')).toBe(true);

    const v2 = store.observe({
      artifactId: 'doc-1',
      version: 2,
      title: '设计文档',
      state: {
        blocks: [
          { type: 'markdown', content: 'v1 text updated' },
          { type: 'callout', title: '补充说明' },
        ],
      },
      locale: 'zh-CN',
      now: 2000,
    });
    expect(store.hasPendingRevision('doc-1')).toBe(false);
    expect(v2.notice?.fromPendingComment).toBe(true);
    expect(v2.notice?.prevVersion).toBe(1);
    expect(v2.notice?.nextVersion).toBe(2);
    expect(v2.notice?.summary).toContain('新增 1 段');
    expect(v2.notice?.summary).toContain('调整 1 处');

    store.setViewingVersion('doc-1', 1);
    expect(store.getRecord('doc-1').viewingVersion).toBe(1);

    // Push past MAX_CACHED_ARTIFACT_VERSIONS
    for (let ver = 3; ver <= MAX_CACHED_ARTIFACT_VERSIONS + 4; ver += 1) {
      store.observe({
        artifactId: 'doc-1',
        version: ver,
        title: '设计文档',
        state: { blocks: [{ type: 'markdown', content: `v${ver}` }] },
        locale: 'zh-CN',
        now: ver * 1000,
      });
    }
    const latest = store.getRecord('doc-1');
    expect(latest.versions).toHaveLength(MAX_CACHED_ARTIFACT_VERSIONS);
    expect(latest.viewingVersion).toBeNull();

    // Graph patch-only evolution notice after inline comment
    store.observe({
      artifactId: 'g-1',
      version: 1,
      title: '排查图',
      state: { graph: { activeBranchId: 'main', projection: { totalSteps: 2 } } },
      locale: 'zh-CN',
    });
    store.markRevisionRequested('g-1', 1);
    const gUpdated = store.observe({
      artifactId: 'g-1',
      version: 1,
      title: '排查图',
      state: { graph: { activeBranchId: 'main', projection: { totalSteps: 4 } } },
      locale: 'zh-CN',
    });
    expect(gUpdated.notice?.isGraphPatchOnly).toBe(true);
    expect(gUpdated.notice?.fromPendingComment).toBe(true);
    expect(gUpdated.notice?.summary).toContain('2');

    // Diff summary helper
    expect(
      summarizeArtifactStateDiff(
        { blocks: [{ type: 'markdown', content: 'a' }] },
        { blocks: [{ type: 'markdown', content: 'b' }] },
        'en-US',
      ),
    ).toContain('1 updated');
  });
});

describe('renderer opt-in & html-sandbox isolation & UI copy purity', () => {
  it('renders block comment buttons only when opt-in handler is passed', () => {
    const state = {
      title: '测试报告',
      blocks: [
        { type: 'callout', title: '注意', detail: '内容' },
        {
          type: 'table',
          columns: [{ key: 'name', label: '名称' }],
          rows: [{ name: '服务 A' }],
        },
        {
          type: 'checklist',
          items: [{ label: '核对指标', checked: false }],
        },
      ],
    };

    const withoutHandler = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(SchemaCard, { title: '测试报告', state }),
      ),
    );
    expect(withoutHandler).not.toContain('schema-block-comment-btn');
    expect(withoutHandler).not.toContain('schema-table-row-comment-btn');
    expect(withoutHandler).not.toContain('schema-checklist-item-comment-btn');

    const withHandler = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(SchemaCard, {
          title: '测试报告',
          state,
          onRequestBlockComment: () => {},
          blockCommentLabel: '批注此区块',
        }),
      ),
    );
    expect(withHandler).toContain('schema-block-comment-btn');
    expect(withHandler).toContain('schema-table-row-comment-btn');
    expect(withHandler).toContain('schema-checklist-item-comment-btn');
  });

  it('never wraps html-sandbox artifacts in inline comment surface', () => {
    const htmlBundle = makeArtifactBundle({
      id: 'com.pulsehub.artifact.proto',
      artifactId: 'proto-1',
      title: '交互原型',
      kind: 'html',
      renderer: 'html-sandbox',
    });

    const markup = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(ArtifactPreviewBody, {
          bundle: htmlBundle,
          tokens: THEMES.obsidian,
          windowHidden: false,
          lowPower: false,
          lastActionOutcome: null,
          onSubmitInlineComment: () => ({
            ok: true as const,
            mode: 'send' as const,
            sessionId: 'acp-1',
            createdNewSession: false,
          }),
          onSandboxStateUpdate: () => {},
          onTriggerActionById: () => ({ ok: true }),
        }),
      ),
    );
    expect(markup).not.toContain('artifact-inline-comment-surface');
    expect(markup).not.toContain('data-artifact-inline-comment-enabled="true"');
  });

  it('keeps default zh-CN and en-US inlineComment UI copy free of internal jargon', () => {
    const bannedTerms = [
      'allowAiRead',
      'artifactId',
      'canvas_deliver',
      'canvas_graph_patch',
      'MCP',
      'ACP',
    ];
    for (const locale of ['zh-CN', 'en-US'] as const) {
      const ic = getDictionary(locale).artifactCard.inlineComment;
      const samples = [
        ic.selectionBtnLabel,
        ic.selectionBtnTitle,
        ic.selectionBlockedLabel,
        ic.blockBtnTitle,
        ic.popoverAria,
        ic.placeholder,
        ic.attachBtn,
        ic.sendBtn,
        ic.sendNewSessionBtn,
        ic.blockedTitle,
        ic.blockedHint,
        ic.targetActiveLabel('助手'),
        ic.targetArchivedLabel('pulse-hub'),
        ic.targetMissingLabel('pulse-hub'),
      ];
      for (const text of samples) {
        for (const banned of bannedTerms) {
          expect(text).not.toContain(banned);
        }
      }
      // Developer-only hint explicitly keeps the key for developer mode
      expect(ic.blockedDevHint).toContain('allowAiRead');
    }
  });
});
