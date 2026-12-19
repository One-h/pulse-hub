import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AcpSessionCardRecord, WidgetBundle } from '@contracts';
import { agentHelpers, BatchArchiveSessionsModal } from '@features/agent';
import { I18nProvider } from '@shared/i18n';

const BANNED_INTERNAL_JARGON = [
  'zone-task-',
  'cascadeArtifacts',
  'sourceSessionId',
  'com.pulsehub.',
  'SQLite',
  'HubEvent',
];

function makeSession(
  id: string,
  title: string,
  status: AcpSessionCardRecord['status'],
  overrides: Partial<AcpSessionCardRecord> = {},
): AcpSessionCardRecord {
  return {
    sessionId: id,
    canvasId: 'default',
    title,
    engine: 'codex',
    cwd: '/tmp/repo',
    archived: false,
    x: 60,
    y: 80,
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
    updatedAt: 1000,
    ...overrides,
  };
}

function makeLinkedArtifact(
  widgetId: string,
  sessionId: string,
  archivedAt: number | null = null,
): WidgetBundle {
  return {
    package: {
      manifest: {
        schemaVersion: '1.0',
        id: widgetId,
        name: widgetId,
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
          artifactId: widgetId,
          sourceSessionId: sessionId,
          version: 1,
          archivedAt,
          archivedFromCanvasId: null,
        },
      },
      viewJs: 'export function render() { return false; }',
    },
    layout: {
      canvasId: 'default',
      widgetId,
      x: 480,
      y: 80,
      w: 380,
      h: 260,
      visible: archivedAt === null,
      zIndex: 1,
      pinned: false,
    },
    state: null,
    config: null,
    allowAiRead: true,
  };
}

describe('batch archive selector & confirmation modal', () => {
  it('selects only done/idle active non-drawer sessions on the current canvas with accurate linked counts', () => {
    const sessions: AcpSessionCardRecord[] = [
      makeSession('acp-drawer', '侧边抽屉', 'done'),
      makeSession('acp-observer-acp-1', '观察者', 'done'),
      makeSession('acp-running', '正在运行', 'running', { updatedAt: 5000 }),
      makeSession('acp-waiting', '等待审批', 'waiting', { updatedAt: 4500 }),
      makeSession('acp-done-with-perm', '未决审批', 'done', {
        updatedAt: 4200,
        timeline: [
          {
            kind: 'permission',
            id: 'p1',
            requestId: 'req-1',
            title: 'Run shell',
            options: [],
            resolution: null,
            ts: 4200,
          },
        ],
      }),
      makeSession('acp-done-1', '需求评审完成', 'done', { updatedAt: 4000 }),
      makeSession('acp-idle-1', '旧空闲对话', 'idle', { updatedAt: 2000 }),
      makeSession('acp-done-other-canvas', '其他画布完成', 'done', {
        canvasId: 'ops',
        updatedAt: 9000,
      }),
      makeSession('acp-already-archived', '已归档', 'done', { archived: true, archivedAt: 1000 }),
    ];

    const bundles: WidgetBundle[] = [
      makeLinkedArtifact('com.pulsehub.artifact.a1', 'acp-done-1'),
      makeLinkedArtifact('com.pulsehub.artifact.a2', 'acp-done-1'),
      makeLinkedArtifact('com.pulsehub.artifact.a3-archived', 'acp-done-1', 1234),
      makeLinkedArtifact('com.pulsehub.artifact.b1', 'acp-idle-1'),
    ];

    const candidates = agentHelpers.selectArchivableCompletedSessions({
      sessions,
      bundles,
      activeCanvasId: 'default',
      locale: 'zh-CN',
    });

    expect(candidates.map((c) => c.sessionId)).toEqual(['acp-done-1', 'acp-idle-1']);
    expect(candidates[0].linkedArtifactCount).toBe(2);
    expect(candidates[0].effectiveStatus).toBe('done');
    expect(candidates[1].linkedArtifactCount).toBe(1);
    expect(candidates[1].effectiveStatus).toBe('idle');
  });

  it('renders clean user-facing copy in zh-CN and en-US with linked artifact badges and zero internal jargon', () => {
    const candidates = agentHelpers.selectArchivableCompletedSessions({
      sessions: [
        makeSession('acp-done-1', '代码审查任务', 'done', { updatedAt: 4000 }),
        makeSession('acp-idle-2', '临时调研对话', 'idle', { updatedAt: 2000 }),
      ],
      bundles: [
        makeLinkedArtifact('com.pulsehub.artifact.a1', 'acp-done-1'),
        makeLinkedArtifact('com.pulsehub.artifact.a2', 'acp-done-1'),
      ],
      activeCanvasId: 'default',
      locale: 'zh-CN',
    });

    const zhHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(BatchArchiveSessionsModal, {
          open: true,
          canvasName: '默认画布',
          candidates,
          onConfirm: vi.fn(),
          onCancel: vi.fn(),
        }),
      ),
    );
    expect(zhHtml).toContain('结案已完成会话');
    expect(zhHtml).toContain('2 / 2');
    expect(zhHtml).toContain('代码审查任务');
    expect(zhHtml).toContain('2 张关联产物');
    expect(zhHtml).toContain('同时归档关联产物');
    expect(zhHtml).toContain('结案后自动按任务簇重排剩余卡片');
    for (const term of BANNED_INTERNAL_JARGON) {
      expect(zhHtml).not.toContain(term);
    }

    const enHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(BatchArchiveSessionsModal, {
          open: true,
          canvasName: 'Default Canvas',
          candidates,
          onConfirm: vi.fn(),
          onCancel: vi.fn(),
        }),
      ),
    );
    expect(enHtml).toContain('Archive Completed Sessions');
    expect(enHtml).toContain('2 of 2 selected');
    expect(enHtml).toContain('Also archive linked deliverables');
    expect(enHtml).toContain('Auto-cluster remaining cards after archiving');
    for (const term of BANNED_INTERNAL_JARGON) {
      expect(enHtml).not.toContain(term);
    }
  });
});
