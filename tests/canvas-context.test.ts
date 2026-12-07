import fs from 'node:fs';
import path from 'node:path';
import { Worker as NodeWorker } from 'node:worker_threads';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { compileLogicModule, transformLogicSource } from '../src/canvas-runtime/logicCompiler';
import { WidgetCardFrame } from '../src/components/WidgetCardFrame';
import { WidgetConfigModal } from '../src/components/WidgetConfigModal';
import type { WidgetBundleDto, WidgetManifest } from '../src/generated/protocol';
import { I18nProvider } from '../src/i18n';
import { THEME_LIST } from '../src/theme/tokens';

function runToContextInNodeWorker(
  logicCode: string,
  state: Record<string, unknown>,
  config: Record<string, unknown>,
): Promise<{ hasToContext: boolean; context?: unknown }> {
  return new Promise((resolve, reject) => {
    const transformed = transformLogicSource(logicCode);
    const script = `
      const { parentPort } = require('node:worker_threads');
      Object.freeze(Object.prototype);
      Object.freeze(Array.prototype);
      try {
        const factory = new Function(
          'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'self', 'globalThis',
          '"use strict";\\n' + ${JSON.stringify(transformed)} + '\\nreturn typeof toContext === "function" ? toContext : null;'
        );
        const fn = factory(undefined, undefined, undefined, undefined, undefined, undefined, undefined);
        if (!fn) {
          parentPort.postMessage({ ok: true, hasToContext: false });
        } else {
          const raw = fn(${JSON.stringify(state)}, ${JSON.stringify(config)});
          parentPort.postMessage({ ok: true, hasToContext: true, context: raw === undefined ? null : JSON.parse(JSON.stringify(raw)) });
        }
      } catch (err) {
        parentPort.postMessage({ ok: false, error: err && err.message ? err.message : String(err) });
      }
    `;
    const worker = new NodeWorker(script, { eval: true });
    worker.on('message', (msg: { ok: boolean; hasToContext?: boolean; context?: unknown; error?: string }) => {
      void worker.terminate();
      if (msg.ok) {
        resolve({ hasToContext: Boolean(msg.hasToContext), context: msg.context });
      } else {
        reject(new Error(msg.error ?? 'toContext worker error'));
      }
    });
    worker.on('error', reject);
  });
}

function readBuiltinWidget(id: string): { manifest: WidgetManifest; logicJs: string } {
  const dir = path.join(process.cwd(), 'widgets', id);
  return {
    manifest: JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as WidgetManifest,
    logicJs: fs.readFileSync(path.join(dir, 'logic.js'), 'utf8'),
  };
}

describe('canvas_context toContext hooks & AI sharing UI', () => {
  it('runs toContext(state, config) in isolated Worker for mini-kanban, quick-scratchpad, sprint-planner, git-status, and agent-radar', async () => {
    const kanban = readBuiltinWidget('com.pulsehub.mini-kanban');
    const kanbanRes = await runToContextInNodeWorker(
      kanban.logicJs,
      {
        boardTitle: 'Release Sprint',
        overrideBg: '#111111',
        busNote: 'kb-4 updated',
        tasks: [
          { id: '1', title: 'Ship #84', stage: 'doing', priority: 'P0', tag: 'MCP' },
          { id: '2', title: 'Docs', stage: 'done', priority: 'P1', tag: 'QA' },
        ],
      },
      {},
    );
    expect(kanbanRes.hasToContext).toBe(true);
    expect(kanbanRes.context).toEqual({
      boardTitle: 'Release Sprint',
      counts: { total: 2, todo: 0, doing: 1, done: 1 },
      doing: [{ id: '1', title: 'Ship #84', priority: 'P0', tag: 'MCP' }],
      todo: [],
      done: [{ id: '2', title: 'Docs', priority: 'P1', tag: 'QA' }],
      busNote: 'kb-4 updated',
    });

    const scratchpad = readBuiltinWidget('com.pulsehub.quick-scratchpad');
    const scratchRes = await runToContextInNodeWorker(
      scratchpad.logicJs,
      {
        badgeLabel: 'IDEAS',
        viewMode: 'write',
        activeNoteId: 'n2',
        notes: [
          { id: 'n1', tag: '架构', pinned: true, title: 'Note 1', content: 'Body 1' },
          { id: 'n2', tag: '待办', pinned: false, title: 'Note 2', content: 'Finish PR' },
        ],
        overrideBg: '#000',
      },
      {},
    );
    expect(scratchRes.hasToContext).toBe(true);
    expect((scratchRes.context as { activeNote: { title: string } }).activeNote.title).toBe('Note 2');
    expect((scratchRes.context as Record<string, unknown>).overrideBg).toBeUndefined();

    const planner = readBuiltinWidget('com.pulsehub.sprint-planner');
    const plannerRes = await runToContextInNodeWorker(
      planner.logicJs,
      {
        sprintLabel: 'SPRINT W50',
        selectedDay: 6,
        focusLabel: 'Deep Work',
        pulseStatus: 'cpu 28%',
        tasksByDay: {
          '6': [
            { id: 'a', text: 'Done task', done: true },
            { id: 'b', text: 'Open task', done: false },
          ],
        },
      },
      {},
    );
    expect(plannerRes.hasToContext).toBe(true);
    expect(plannerRes.context).toMatchObject({
      sprintLabel: 'SPRINT W50',
      selectedDay: 6,
      progress: { total: 2, done: 1, remaining: 1 },
      selectedDayTasks: [
        { id: 'a', text: 'Done task', done: true },
        { id: 'b', text: 'Open task', done: false },
      ],
    });

    const git = readBuiltinWidget('com.pulsehub.git-status');
    const gitRes = await runToContextInNodeWorker(
      git.logicJs,
      {
        title: 'pulse-hub',
        subtitle: 'origin/main · ↑1 ↓0',
        badge: '2 dirty',
        metrics: [
          { label: 'Branch', value: 'feat/issue-84-mcp-canvas-context' },
          { label: 'Changes', value: '2 mod' },
        ],
        items: [
          { title: 'crates/core-protocol/src/mcp.rs', detail: 'modified', level: 'warning' },
          { title: 'src/App.tsx', detail: 'modified', level: 'warning' },
        ],
      },
      { repoPath: '/workspace/pulse-hub', statusFilter: 'all' },
    );
    expect(gitRes.hasToContext).toBe(true);
    expect(gitRes.context).toEqual({
      repo: 'pulse-hub',
      repoPath: '/workspace/pulse-hub',
      statusFilter: 'all',
      branch: 'feat/issue-84-mcp-canvas-context',
      upstreamInfo: 'origin/main · ↑1 ↓0',
      status: '2 dirty',
      changesSummary: '2 mod',
      dirtyCount: 2,
      files: [
        { path: 'crates/core-protocol/src/mcp.rs', status: 'modified' },
        { path: 'src/App.tsx', status: 'modified' },
      ],
    });

    const radar = readBuiltinWidget('com.pulsehub.agent-radar');
    const radarRes = await runToContextInNodeWorker(
      radar.logicJs,
      {
        badge: '1 running · 1 waiting',
        totalRunning: 1,
        totalWaiting: 1,
        activeEngines: 2,
        installedEngines: 3,
        engines: [
          { id: 'claude', name: 'Claude Code', installed: true, running: 1, waiting: 0, activeProcesses: 1, status: 'running', source: 'hybrid', lastUpdated: 100 },
          { id: 'opencode', name: 'OpenCode', installed: false, running: 0, waiting: 0, activeProcesses: 0, status: 'offline', source: 'none', lastUpdated: 0 },
        ],
        waitingItems: [{ engine: 'codex', sessionId: 's1', title: 'Review', prompt: 'Approve?', sinceMs: 90 }],
        blocks: [{ type: 'tabs', tabs: [{ id: 'hooks', blocks: [{ content: 'verbose UI markdown' }] }] }],
      },
      { showAllEngines: false },
    );
    expect(radarRes.hasToContext).toBe(true);
    const radarCtx = radarRes.context as { engines: Array<{ id: string }>; blocks?: unknown };
    expect(radarCtx.blocks).toBeUndefined();
    expect(radarCtx.engines.map((e) => e.id)).toEqual(['claude']);
  });

  it('keeps legacy logic.js without toContext compiling cleanly', () => {
    const legacy = compileLogicModule(
      'export function onEvent(event, state) { return { ...state, lastTopic: event.topic }; }',
    );
    expect(typeof legacy.onEvent).toBe('function');
    expect(legacy.toContext).toBeUndefined();
  });

  it('renders the external AI read switch in WidgetConfigModal for both empty and populated config schemas', () => {
    const scratchpad = readBuiltinWidget('com.pulsehub.quick-scratchpad');
    const bundle: WidgetBundleDto = {
      package: {
        manifest: scratchpad.manifest,
        logicJs: scratchpad.logicJs,
        viewJs: 'export default function render() { return {}; }',
      },
      allowAiRead: false,
      layout: {
        canvasId: 'default',
        widgetId: scratchpad.manifest.id,
        x: 40,
        y: 80,
        w: 360,
        h: 220,
        visible: true,
        zIndex: 1,
      },
      config: null,
      state: null,
    };

    const htmlBlocked = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(WidgetConfigModal, {
          bundle,
          currentConfig: {},
          allowAiRead: false,
          secretKeys: [],
          saving: false,
          onCreateSecret: async () => {},
          onSave: () => {},
          onToggleAiRead: () => {},
          onClose: () => {},
        }),
      ),
    );
    expect(htmlBlocked).toContain('允许外部 AI 读取');
    expect(htmlBlocked).toContain('已屏蔽');

    const enHtmlBlocked = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(WidgetConfigModal, {
          bundle,
          currentConfig: {},
          allowAiRead: false,
          secretKeys: [],
          saving: false,
          onCreateSecret: async () => {},
          onSave: () => {},
          onToggleAiRead: () => {},
          onClose: () => {},
        }),
      ),
    );
    expect(enHtmlBlocked).toContain('Allow External AI Read');
    expect(enHtmlBlocked).not.toMatch(/[\u4e00-\u9fff]/);

    const git = readBuiltinWidget('com.pulsehub.git-status');
    const gitBundle: WidgetBundleDto = {
      ...bundle,
      package: {
        manifest: git.manifest,
        logicJs: git.logicJs,
        viewJs: 'export default function render() { return {}; }',
      },
      allowAiRead: true,
    };
    const htmlShared = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(WidgetConfigModal, {
          bundle: gitBundle,
          currentConfig: { repoPath: '.' },
          allowAiRead: true,
          secretKeys: [],
          saving: false,
          onCreateSecret: async () => {},
          onSave: () => {},
          onToggleAiRead: () => {},
          onClose: () => {},
        }),
      ),
    );
    expect(htmlShared).toContain('允许外部 AI 读取');
    expect(htmlShared).toContain('已共享');
    expect(htmlShared).not.toContain('config-empty-fields-note');
  });

  it('shows ⚙ settings button on zero-config cards and displays AI 屏蔽 tag when sharing is off', () => {
    const scratchpad = readBuiltinWidget('com.pulsehub.quick-scratchpad');
    scratchpad.manifest.configSchema = {};
    const layout = {
      canvasId: 'default',
      widgetId: scratchpad.manifest.id,
      x: 40,
      y: 80,
      w: 360,
      h: 220,
      visible: true,
      zIndex: 1,
    };
    const commonProps = {
      widgetState: {},
      widgetConfig: null,
      secretKeySet: new Set<string>(),
      tokens: THEME_LIST[0],
      windowHidden: false,
      lowPower: false,
      cardPointerEventsEnabled: true,
      isSelected: false,
      dragPreview: null,
      resizingPreview: null,
      runningActionKey: null,
      lastActionOutcome: null,
      registerFrameRef: () => {},
      onHoverWidget: () => {},
      onShiftSelectPointerDown: () => {},
      onDragStart: () => {},
      onResizeStart: () => {},
      onOpenConfig: () => {},
      onTriggerAction: () => {},
      onTriggerActionById: () => ({ ok: true }),
      onSandboxStateUpdate: () => {},
      onRemixWidget: () => {},
      onRemoveFromCanvas: () => {},
      onExportWidget: () => {},
      onDeleteWidget: () => {},
    };

    const blockedHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(WidgetCardFrame, {
          ...commonProps,
          bundle: {
            package: {
              manifest: scratchpad.manifest,
              logicJs: scratchpad.logicJs,
              viewJs: 'export default function render() { return {}; }',
              viewHtml: '<div>scratch</div>',
            },
            layout,
            allowAiRead: false,
          },
        }),
      ),
    );
    expect(blockedHtml).toContain('mini-btn-config');
    expect(blockedHtml).toContain('AI 屏蔽');

    const sharedHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(WidgetCardFrame, {
          ...commonProps,
          bundle: {
            package: {
              manifest: scratchpad.manifest,
              logicJs: scratchpad.logicJs,
              viewJs: 'export default function render() { return {}; }',
              viewHtml: '<div>scratch</div>',
            },
            layout,
            allowAiRead: true,
          },
        }),
      ),
    );
    expect(sharedHtml).toContain('mini-btn-config');
    expect(sharedHtml).not.toContain('AI 屏蔽');
  });
});
