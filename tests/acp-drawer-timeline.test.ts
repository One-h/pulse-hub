import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  appendDrawerFriendlyError,
  appendDrawerNotice,
  appendDrawerUserPrompt,
  createInitialAcpDrawerTimelineState,
  groupDrawerDisplayBlocks,
  reduceAcpDrawerEvent,
  stabilizeDrawerDisplayBlocks,
} from '../src/canvas-runtime/acpDrawerTimeline';
import { AcpDrawer } from '../src/components/AcpDrawer';
import { AcpTimelineBlock } from '../src/components/AcpTimelineBlock';
import { I18nProvider, getDictionary } from '../src/i18n';

const CJK_RE = /[\u4e00-\u9fff]/;

describe('L1: AcpDrawer Tool-Call Grouping, Reasoning Collapse, Notices & 0 FPS Safety (Issue #108)', () => {
  it('groups 20+ consecutive toolCall events (with in-place toolCallId updates) and thought chunks into compact collapsible blocks', () => {
    let state = createInitialAcpDrawerTimelineState();
    state = appendDrawerUserPrompt(state, 'Audit repository health', 100);
    state = reduceAcpDrawerEvent(state, {
      sessionId: 'acp-drawer',
      kind: 'thoughtChunk',
      text: 'Scanning files\nChecking configs',
      ts: 101,
    });

    for (let i = 1; i <= 22; i += 1) {
      state = reduceAcpDrawerEvent(state, {
        sessionId: 'acp-drawer',
        kind: 'toolCall',
        toolCallId: `tool-${i}`,
        title: `Inspect file_${i}.ts`,
        status: 'in_progress',
        toolKind: 'read',
        ts: 200 + i * 2,
      });
      state = reduceAcpDrawerEvent(state, {
        sessionId: 'acp-drawer',
        kind: 'toolCall',
        toolCallId: `tool-${i}`,
        title: `Inspect file_${i}.ts`,
        status: 'completed',
        toolKind: 'read',
        ts: 201 + i * 2,
      });
    }

    state = reduceAcpDrawerEvent(state, {
      sessionId: 'acp-drawer',
      kind: 'textChunk',
      text: 'All 22 checks passed with zero regressions.',
      ts: 300,
    });
    state = reduceAcpDrawerEvent(state, {
      sessionId: 'acp-drawer',
      kind: 'turnFinished',
      stopReason: 'end_turn',
      ts: 301,
    });

    const zhBlocks = groupDrawerDisplayBlocks(state, 'zh-CN');
    expect(zhBlocks.map((b) => b.kind)).toEqual([
      'user',
      'thought_group',
      'tool_group',
      'assistant',
    ]);
    const zhTools = zhBlocks[2];
    if (zhTools.kind !== 'tool_group') throw new Error('expected tool_group');
    expect(zhTools.steps).toHaveLength(22);
    expect(zhTools.summaryText).toContain('22');

    const enBlocks = groupDrawerDisplayBlocks(state, 'en-US');
    const enTools = enBlocks[2];
    if (enTools.kind !== 'tool_group') throw new Error('expected tool_group');
    expect(enTools.steps).toHaveLength(22);
    expect(enTools.summaryText).toContain('22 steps');
    expect(enTools.summaryText).not.toMatch(CJK_RE);

    // Collapsed by default -> renders single-line trigger with aria-expanded="false" and 0 step rows
    const enDict = getDictionary('en-US').acpSession;
    const collapsedHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(
          'div',
          null,
          enBlocks.map((block) =>
            block.kind === 'notice'
              ? null
              : React.createElement(AcpTimelineBlock, {
                  key: block.id,
                  block,
                  sessionId: 'acp-drawer',
                  mode: 'focus',
                  expanded: false,
                  labels: enDict,
                  locale: 'en-US',
                  onToggleGroup: vi.fn(),
                  onRespondPermission: vi.fn(),
                }),
          ),
        ),
      ),
    );
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).not.toContain('acp-tool-step-row');
    expect(collapsedHtml).toContain('All 22 checks passed with zero regressions.');
    expect(collapsedHtml).not.toMatch(CJK_RE);

    const expandedHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(AcpTimelineBlock, {
          block: enTools,
          sessionId: 'acp-drawer',
          mode: 'focus',
          expanded: true,
          labels: enDict,
          locale: 'en-US',
          onToggleGroup: vi.fn(),
          onRespondPermission: vi.fn(),
        }),
      ),
    );
    expect(expandedHtml).toContain('aria-expanded="true"');
    expect((expandedHtml.match(/class="acp-tool-step-row"/g) ?? []).length).toBe(22);
  });

  it('preserves chronological notices, friendly errors, and block reference stability during streaming', () => {
    let state = createInitialAcpDrawerTimelineState();
    state = appendDrawerUserPrompt(state, 'First prompt', 10, { keepStatus: true });
    state = appendDrawerNotice(state, 'Desktop required notice', 11);
    state = appendDrawerUserPrompt(state, 'Second prompt', 12);
    state = reduceAcpDrawerEvent(state, {
      sessionId: 'acp-drawer',
      kind: 'toolCall',
      toolCallId: 't1',
      title: 'Read state',
      status: 'completed',
      ts: 13,
    });
    state = reduceAcpDrawerEvent(state, {
      sessionId: 'acp-drawer',
      kind: 'textChunk',
      text: 'Initial',
      ts: 14,
    });

    const blocks1 = stabilizeDrawerDisplayBlocks([], groupDrawerDisplayBlocks(state, 'en-US'));
    expect(blocks1.map((b) => b.kind)).toEqual(['user', 'notice', 'user', 'tool_group', 'assistant']);

    state = reduceAcpDrawerEvent(state, {
      sessionId: 'acp-drawer',
      kind: 'textChunk',
      text: ' stream',
      ts: 15,
    });
    const blocks2 = stabilizeDrawerDisplayBlocks(blocks1, groupDrawerDisplayBlocks(state, 'en-US'));
    expect(blocks2[1]).toBe(blocks1[1]);
    expect(blocks2[3]).toBe(blocks1[3]);

    state = appendDrawerFriendlyError(state, 'Send failed', 'Try again', 'ENOENT detail', 16);
    const blocks3 = groupDrawerDisplayBlocks(state, 'en-US');
    expect(blocks3[blocks3.length - 1]?.kind).toBe('error');
  });

  it('keeps AcpDrawer timeline CSS modular and 0 FPS idle safe without index keys', () => {
    const drawerCss = fs.readFileSync(
      path.join(process.cwd(), 'src/styles/acp-drawer-timeline.css'),
      'utf8',
    );
    expect(drawerCss).not.toMatch(/\banimation\s*:/);

    const mainCss = fs.readFileSync(path.join(process.cwd(), 'src/styles.css'), 'utf8');
    expect(mainCss).not.toContain('acp-drawer-timeline');

    const drawerTsx = fs.readFileSync(
      path.join(process.cwd(), 'src/components/AcpDrawer.tsx'),
      'utf8',
    );
    expect(drawerTsx).toContain('key={block.id}');
    expect(drawerTsx).not.toMatch(/key=\{(?:idx|index|i)\}/);

    const emptyHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(AcpDrawer, {
          open: true,
          runtime: null,
          agents: [],
          agentPref: { selectedId: 'claude', customCommand: '', customArgs: '' },
          targetWidget: null,
          activeCanvasId: 'default',
          activeCanvasName: 'Default',
          acpSessions: [],
          onClearTarget: vi.fn(),
          onChangeAgentPref: vi.fn(),
          onOpenSettings: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    );
    expect(emptyHtml).toContain('data-testid="acp-drawer-messages"');
    expect(emptyHtml).not.toMatch(CJK_RE);
  });
});
