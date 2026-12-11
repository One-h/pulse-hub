import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const PREVIEW_CANVASES_KEY = 'pulse-hub:preview:canvases';
const PREVIEW_ACP_SESSIONS_KEY = 'pulse-hub:preview:acp-sessions';
const PREVIEW_CUSTOM_WIDGETS_KEY = 'pulse-hub:preview:custom-widgets';
const PREVIEW_LAYOUTS_BY_CANVAS_KEY = 'pulse-hub:preview:layouts-by-canvas';
const PREVIEW_STATES_KEY = 'pulse-hub:preview:states';
const DESKTOP_SETTINGS_KEY = 'pulse-hub:desktop-settings-preview';
const THEME_ID_KEY = 'pulse-hub:theme-id';
const SPLIT_OPEN_KEY = 'pulse-hub:acp-focus:split-open';
const SPLIT_RATIO_KEY = 'pulse-hub:acp-focus:split-ratio';

const CAPTURE_SCREENSHOTS = process.env.CAPTURE_ISSUE_306_SCREENSHOTS === '1';

async function maybeCaptureScreenshot(
  cdp: { send<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> },
  filename: string,
): Promise<void> {
  if (!CAPTURE_SCREENSHOTS) return;
  const outDir = path.resolve(process.cwd(), 'test-results');
  fs.mkdirSync(outDir, { recursive: true });
  const res = await cdp.send<{ data?: string }>('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
  });
  if (res?.data) {
    fs.writeFileSync(path.join(outDir, filename), Buffer.from(res.data, 'base64'));
  }
}

function buildIssue306Fixture() {
  const graphOps = [
    {
      seq: 1,
      branchId: 'main',
      ts: 1700001001000,
      actor: 'Claude Code',
      note: '初始化故障排查阶段',
      op: { op: 'upsert_group', id: 'g-symptom', title: '现象定位', tone: 'warning' },
    },
    {
      seq: 2,
      branchId: 'main',
      ts: 1700001002000,
      actor: 'Claude Code',
      note: '建立根因假设与决策分组',
      op: { op: 'upsert_group', id: 'g-analysis', title: '假设推演', tone: 'info' },
    },
    {
      seq: 3,
      branchId: 'main',
      ts: 1700001003000,
      actor: 'Claude Code',
      note: '建立修复结论分组',
      op: { op: 'upsert_group', id: 'g-decision', title: '已定方案', tone: 'success' },
    },
    {
      seq: 4,
      branchId: 'main',
      ts: 1700001004000,
      actor: 'Claude Code',
      note: '捕获下单接口 P99 飙升',
      op: {
        op: 'add_node',
        id: 'n-p99',
        title: '下单 P99 飙升至 3.8s',
        summary: '灰度发版后高峰期出现慢查询堆积',
        status: 'blocked',
        groupId: 'g-symptom',
        evidence: 'checkout_latency_p99 = 3820ms',
        fileRef: 'services/checkout/handler.ts:118',
      },
    },
    {
      seq: 5,
      branchId: 'main',
      ts: 1700001005000,
      actor: 'Claude Code',
      note: '排查 Redis 锁竞争假说',
      op: {
        op: 'add_node',
        id: 'n-redis',
        title: '假说 A：Redis 锁竞争',
        summary: '抽检热点 SKU 锁等待耗时',
        status: 'rejected',
        groupId: 'g-analysis',
        evidence: 'lock_wait_p95 < 1.8ms，已证伪排除',
      },
    },
    {
      seq: 6,
      branchId: 'main',
      ts: 1700001006000,
      actor: 'Claude Code',
      op: { op: 'add_edge', from: 'n-p99', to: 'n-redis', kind: 'leads_to', label: '排查' },
    },
    {
      seq: 7,
      branchId: 'main',
      ts: 1700001007000,
      actor: 'Claude Code',
      note: '确认数据库连接池耗尽',
      op: {
        op: 'add_node',
        id: 'n-db-pool',
        title: '根因：DB 连接池打满',
        summary: '峰值活跃连接固定在 32/32，等待队列积压',
        status: 'verified',
        groupId: 'g-analysis',
        evidence: 'pg_stat_activity waiting=42',
        fileRef: 'services/checkout/db.ts:54',
      },
    },
    {
      seq: 8,
      branchId: 'main',
      ts: 1700001008000,
      actor: 'Claude Code',
      op: { op: 'add_edge', from: 'n-redis', to: 'n-db-pool', kind: 'refutes', label: '转向排查' },
    },
    {
      seq: 9,
      branchId: 'main',
      ts: 1700001009000,
      actor: 'Claude Code',
      note: '敲定扩容与超时兜底方案',
      op: {
        op: 'add_node',
        id: 'n-fix',
        title: '连接池扩容至 64 + 超时兜底',
        summary: '合并索引优化并设置 1500ms 语句超时',
        status: 'decided',
        groupId: 'g-decision',
        evidence: '压测 P99 降至 142ms',
      },
    },
    {
      seq: 10,
      branchId: 'main',
      ts: 1700001010000,
      actor: 'Claude Code',
      op: { op: 'add_edge', from: 'n-db-pool', to: 'n-fix', kind: 'leads_to', label: '修复方案' },
    },
  ];

  const canvases = [{ id: 'default', name: '默认画布', sortOrder: 0 }];

  const customWidgets = [
    {
      manifest: {
        schemaVersion: '1.0',
        id: 'com.pulsehub.artifact.checkout-graph',
        name: '下单延迟根因图谱',
        version: '0.1.0',
        author: 'acp:canvas_deliver',
        renderer: 'schema',
        defaultSize: { w: 560, h: 380 },
        topics: [],
        sources: [],
        permissions: { network: [], commands: [] },
        configSchema: {},
        actions: [],
        allowAiRead: true,
        artifact: {
          kind: 'graph',
          sourceSessionId: 'acp-306-linked',
          artifactId: 'checkout-graph',
          version: 3,
        },
      },
      logicJs: 'export function toContext(state) { return state; }',
      viewJs: 'export function render() { return false; }',
      viewHtml: null,
    },
    {
      manifest: {
        schemaVersion: '1.0',
        id: 'com.pulsehub.artifact.perf-brief',
        name: '灰度回归指标简报',
        version: '0.1.0',
        author: 'acp:canvas_deliver',
        renderer: 'schema',
        defaultSize: { w: 460, h: 340 },
        topics: [],
        sources: [],
        permissions: { network: [], commands: [] },
        configSchema: {},
        actions: [],
        allowAiRead: true,
        artifact: {
          kind: 'rich',
          sourceSessionId: 'acp-306-linked',
          artifactId: 'perf-brief',
          version: 2,
          liveStatus: 'pending_approval',
          liveProposal: {
            summary: '每 30 秒检查本地灰度健康接口并在异常时刷新简报。',
            topics: ['checkout.health'],
            sources: [
              {
                id: 'poll-health',
                type: 'http_poll',
                url: 'http://127.0.0.1:8080/health',
                intervalSec: 30,
                topic: 'checkout.health',
              },
            ],
            permissions: { network: ['127.0.0.1:8080'], commands: [] },
          },
        },
      },
      logicJs: 'export function toContext(state) { return state; }',
      viewJs: 'export function render() { return false; }',
      viewHtml: null,
    },
    {
      manifest: {
        schemaVersion: '1.0',
        id: 'com.pulsehub.artifact.rollout-doc',
        name: '上线回滚操作手册',
        version: '0.1.0',
        author: 'acp:canvas_deliver',
        renderer: 'schema',
        defaultSize: { w: 420, h: 300 },
        topics: [],
        sources: [],
        permissions: { network: [], commands: [] },
        configSchema: {},
        actions: [],
        allowAiRead: true,
        artifact: {
          kind: 'markdown',
          sourceSessionId: 'acp-306-linked',
          artifactId: 'rollout-doc',
          version: 1,
        },
      },
      logicJs: 'export function toContext(state) { return state; }',
      viewJs: 'export function render() { return false; }',
      viewHtml: null,
    },
    {
      manifest: {
        schemaVersion: '1.0',
        id: 'com.pulsehub.artifact.archived-old',
        name: '已归档旧草稿',
        version: '0.1.0',
        author: 'acp:canvas_deliver',
        renderer: 'schema',
        defaultSize: { w: 400, h: 240 },
        topics: [],
        sources: [],
        permissions: { network: [], commands: [] },
        configSchema: {},
        actions: [],
        allowAiRead: true,
        artifact: {
          kind: 'markdown',
          sourceSessionId: 'acp-306-linked',
          artifactId: 'archived-old',
          version: 1,
          archivedAt: 1700000500000,
          archivedFromCanvasId: 'default',
        },
      },
      logicJs: 'export function toContext(state) { return state; }',
      viewJs: 'export function render() { return false; }',
      viewHtml: null,
    },
  ];

  const layoutsByCanvas = {
    default: [
      {
        canvasId: 'default',
        widgetId: 'com.pulsehub.artifact.checkout-graph',
        x: 920,
        y: 80,
        w: 560,
        h: 380,
        visible: true,
        zIndex: 3,
        pinned: false,
      },
      {
        canvasId: 'default',
        widgetId: 'com.pulsehub.artifact.perf-brief',
        x: 920,
        y: 490,
        w: 460,
        h: 340,
        visible: true,
        zIndex: 2,
        pinned: false,
      },
      {
        canvasId: 'default',
        widgetId: 'com.pulsehub.artifact.rollout-doc',
        x: 1420,
        y: 490,
        w: 420,
        h: 300,
        visible: true,
        zIndex: 1,
        pinned: false,
      },
    ],
  };

  const states = {
    'com.pulsehub.artifact.checkout-graph': {
      title: '下单延迟根因图谱',
      subtitle: '故障排查与决策演化路径',
      lastUpdatedAt: 1700001010000,
      graph: {
        artifactId: 'checkout-graph',
        activeBranchId: 'main',
        branches: [
          {
            branchId: 'main',
            title: 'main',
            sourceSessionId: 'acp-306-linked',
            createdAt: 1700001000000,
          },
        ],
        opsByBranch: { main: graphOps },
      },
    },
    'com.pulsehub.artifact.perf-brief': {
      title: '灰度回归指标简报',
      subtitle: '连接池扩容前后压测对照',
      badge: '待审批',
      badgeTone: 'warning',
      lastUpdatedAt: 1700001008000,
      blocks: [
        {
          type: 'row',
          gap: 'sm',
          children: [
            { type: 'kpi', label: '下单 P99', value: '142', unit: 'ms', delta: '-96%', tone: 'success' },
            { type: 'kpi', label: '连接池峰值', value: '41%', unit: '26/64', tone: 'accent' },
            { type: 'kpi', label: '错误率', value: '0.01%', tone: 'success' },
          ],
        },
        {
          type: 'tabs',
          id: 'brief-tabs',
          tabs: [
            {
              id: 'metrics',
              label: '压测对比',
              blocks: [
                {
                  type: 'table',
                  columns: [
                    { key: 'stage', label: '阶段' },
                    { key: 'before', label: '优化前', align: 'right' },
                    { key: 'after', label: '优化后', align: 'right' },
                  ],
                  rows: [
                    { stage: '连接获取', before: '2940ms', after: '18ms' },
                    { stage: '订单落库', before: '680ms', after: '92ms' },
                    { stage: '端到端 P99', before: '3820ms', after: '142ms' },
                  ],
                },
              ],
            },
            {
              id: 'checklist',
              label: '上线核验',
              blocks: [
                {
                  type: 'checklist',
                  label: '发布前检查清单',
                  items: [
                    { id: 'chk-1', label: '数据库连接池上限已提升至 64', checked: true },
                    { id: 'chk-2', label: '慢查询语句超时保护已生效', checked: true },
                    { id: 'chk-3', label: '确认开启 30s 自动健康巡检', checked: false },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
    'com.pulsehub.artifact.rollout-doc': {
      title: '上线回滚操作手册',
      lastUpdatedAt: 1700001005000,
      blocks: [
        {
          type: 'markdown',
          content: [
            '## 灰度发布步骤',
            '',
            '1. 先切 10% 流量观察 15 分钟，重点关注 `checkout_latency_p99` 与连接等待队列。',
            '2. 确认错误率稳定在 **0.05% 以下**后，分两批放量至 50% 与 100%。',
            '',
            '## 快速回滚预案',
            '',
            '- 若 P99 连续 2 分钟超过 500ms，立即回切至上一稳定版本并保留现场连接快照。',
          ].join('\n'),
        },
      ],
    },
  };

  const sessions = [
    {
      sessionId: 'acp-306-empty',
      canvasId: 'default',
      title: '纯对话助手',
      engine: 'codex',
      cwd: '/tmp/workspace/docs',
      x: 40,
      y: 60,
      w: 380,
      h: 360,
      visible: true,
      zIndex: 1,
      pinned: false,
      status: 'idle',
      autoDeliverArtifacts: false,
      createdAt: 1000,
      updatedAt: 1500,
      timeline: [
        { id: 'e-u1', kind: 'user', text: '快速确认一下发布窗口时间', ts: 1001 },
        { id: 'e-a1', kind: 'assistant', text: '今晚 21:00 进行灰度窗口发布，无需额外交付卡片。', ts: 1002 },
      ],
    },
    {
      sessionId: 'acp-306-linked',
      canvasId: 'default',
      title: '下单延迟排查助手',
      engine: 'claude',
      cwd: '/tmp/workspace/checkout-service',
      x: 450,
      y: 60,
      w: 420,
      h: 460,
      visible: true,
      zIndex: 2,
      pinned: false,
      status: 'done',
      autoDeliverArtifacts: true,
      createdAt: 2000,
      updatedAt: 3000,
      timeline: [
        {
          id: 'u-1',
          kind: 'user',
          text: '排查下单接口 P99 飙升根因，并输出根因图谱、压测对比简报和上线回滚手册。',
          ts: 2001,
        },
        {
          id: 'tc-graph',
          kind: 'tool',
          toolCallId: 'call-graph',
          title: 'canvas_deliver',
          status: 'completed',
          rawOutput: {
            ok: true,
            widgetId: 'com.pulsehub.artifact.checkout-graph',
            artifactId: 'checkout-graph',
            title: '下单延迟根因图谱',
            kind: 'graph',
            canvasId: 'default',
            version: 3,
          },
          ts: 2002,
        },
        {
          id: 'tc-brief',
          kind: 'tool',
          toolCallId: 'call-brief',
          title: 'canvas_deliver',
          status: 'completed',
          rawOutput: {
            ok: true,
            widgetId: 'com.pulsehub.artifact.perf-brief',
            artifactId: 'perf-brief',
            title: '灰度回归指标简报',
            kind: 'rich',
            canvasId: 'default',
            version: 2,
          },
          ts: 2003,
        },
        {
          id: 'tc-doc',
          kind: 'tool',
          toolCallId: 'call-doc',
          title: 'canvas_deliver',
          status: 'completed',
          rawOutput: {
            ok: true,
            widgetId: 'com.pulsehub.artifact.rollout-doc',
            artifactId: 'rollout-doc',
            title: '上线回滚操作手册',
            kind: 'markdown',
            canvasId: 'default',
            version: 1,
          },
          ts: 2004,
        },
        {
          id: 'a-1',
          kind: 'assistant',
          text: '已完成排查并交付 **「下单延迟根因图谱」**、**「灰度回归指标简报」** 与 **「上线回滚操作手册」**：已排除 Redis 锁竞争，确认主因为 DB 连接池打满（32/32），扩容至 64 后压测 P99 从 3820ms 降至 142ms。',
          ts: 2005,
        },
      ],
    },
  ];

  return { canvases, customWidgets, layoutsByCanvas, states, sessions };
}

describe('L3: ACP Focus Linked Artifacts Pill Bar, Wide Split & Narrow Tab Switcher (#306)', () => {
  browserIt(
    'keeps zero-artifact focus single-column, supports wide split workbench, divider drag, timeline chip sync, live approval, narrow tab mode, and zero jargon/errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 350 });
            const fixture = buildIssue306Fixture();

            await page.evalJson(`(() => {
              localStorage.removeItem(${JSON.stringify(SPLIT_OPEN_KEY)});
              localStorage.removeItem(${JSON.stringify(SPLIT_RATIO_KEY)});
              localStorage.setItem(${JSON.stringify(THEME_ID_KEY)}, 'obsidian');
              localStorage.setItem(${JSON.stringify(DESKTOP_SETTINGS_KEY)}, JSON.stringify({
                activeCanvasId: 'default',
                locale: 'zh-CN',
                themeId: 'obsidian',
                autoDeliverCanvasArtifacts: true
              }));
              localStorage.setItem(${JSON.stringify(PREVIEW_CANVASES_KEY)}, ${JSON.stringify(JSON.stringify(fixture.canvases))});
              localStorage.setItem(${JSON.stringify(PREVIEW_CUSTOM_WIDGETS_KEY)}, ${JSON.stringify(JSON.stringify(fixture.customWidgets))});
              localStorage.setItem(${JSON.stringify(PREVIEW_LAYOUTS_BY_CANVAS_KEY)}, ${JSON.stringify(JSON.stringify(fixture.layoutsByCanvas))});
              localStorage.setItem(${JSON.stringify(PREVIEW_STATES_KEY)}, ${JSON.stringify(JSON.stringify(fixture.states))});
              localStorage.setItem(${JSON.stringify(PREVIEW_ACP_SESSIONS_KEY)}, ${JSON.stringify(JSON.stringify(fixture.sessions))});
              return true;
            })()`);
            await page.reload({ waitAfterLoadMs: 800 });

            // 1. Open Focus on zero-artifact session -> pure single-column 840px, no pill bar, no toggle button
            const emptyFocusState = await page.evalJson<{
              layoutMode: string | null;
              splitOpen: string | null;
              hasPillBar: boolean;
              hasToggleBtn: boolean;
              modalWidth: number;
            }>(`(async () => {
              const waitFor = async (fn, ms = 8000) => {
                const end = Date.now() + ms;
                while (Date.now() < end) {
                  const v = fn();
                  if (v) return v;
                  await new Promise((r) => setTimeout(r, 40));
                }
                throw new Error('Timed out waiting for empty session card');
              };
              const focusBtn = await waitFor(() =>
                document.querySelector('[data-session-id="acp-306-empty"] .acp-focus-btn'),
              );
              focusBtn.click();
              const modal = await waitFor(() => document.querySelector('[data-testid="acp-focus-modal"]'));
              await new Promise((r) => setTimeout(r, 120));
              const rect = modal.getBoundingClientRect();
              const res = {
                layoutMode: modal.getAttribute('data-layout-mode'),
                splitOpen: modal.getAttribute('data-split-open'),
                hasPillBar: Boolean(modal.querySelector('[data-testid="acp-focus-linked-artifacts-bar"]')),
                hasToggleBtn: Boolean(modal.querySelector('[data-testid="acp-focus-split-toggle-btn"]')),
                modalWidth: Math.round(rect.width),
              };
              const closeBtn = Array.from(modal.querySelectorAll('.acp-focus-header button')).pop();
              closeBtn?.click();
              await new Promise((r) => setTimeout(r, 80));
              return res;
            })()`);

            expect(emptyFocusState.layoutMode).toBe('single');
            expect(emptyFocusState.splitOpen).toBe('false');
            expect(emptyFocusState.hasPillBar).toBe(false);
            expect(emptyFocusState.hasToggleBtn).toBe(false);
            expect(emptyFocusState.modalWidth).toBeLessThanOrEqual(860);

            // 2. Open Focus on linked session -> collapsed by default, shows 3 non-archived pills (archived excluded!)
            const linkedInitial = await page.evalJson<{
              layoutMode: string | null;
              splitOpen: string | null;
              toggleText: string;
              pills: Array<{ widgetId: string | null; kind: string | null; version: string | null; text: string }>;
              visibleText: string;
            }>(`(async () => {
              const waitFor = async (fn, ms = 8000) => {
                const end = Date.now() + ms;
                while (Date.now() < end) {
                  const v = fn();
                  if (v) return v;
                  await new Promise((r) => setTimeout(r, 40));
                }
                throw new Error('Timed out waiting for linked session focus modal');
              };
              const focusBtn = await waitFor(() =>
                document.querySelector('[data-session-id="acp-306-linked"] .acp-focus-btn'),
              );
              focusBtn.click();
              const modal = await waitFor(() => document.querySelector('[data-testid="acp-focus-modal"]'));
              await new Promise((r) => setTimeout(r, 120));
              const pills = Array.from(modal.querySelectorAll('[data-testid="acp-focus-artifact-pill"]')).map(
                (el) => ({
                  widgetId: el.getAttribute('data-widget-id'),
                  kind: el.getAttribute('data-artifact-kind'),
                  version: el.getAttribute('data-artifact-version'),
                  text: (el.textContent || '').trim(),
                }),
              );
              return {
                layoutMode: modal.getAttribute('data-layout-mode'),
                splitOpen: modal.getAttribute('data-split-open'),
                toggleText: (modal.querySelector('[data-testid="acp-focus-split-toggle-btn"]')?.textContent || '').trim(),
                pills,
                visibleText: (modal.innerText || '').trim(),
              };
            })()`);

            expect(linkedInitial.layoutMode).toBe('single');
            expect(linkedInitial.splitOpen).toBe('false');
            expect(linkedInitial.toggleText).toContain('3');
            expect(linkedInitial.pills).toHaveLength(3);
            expect(linkedInitial.pills.map((p) => p.widgetId)).toEqual([
              'com.pulsehub.artifact.checkout-graph',
              'com.pulsehub.artifact.perf-brief',
              'com.pulsehub.artifact.rollout-doc',
            ]);
            expect(linkedInitial.pills[0].text).toContain('图谱');
            expect(linkedInitial.pills[0].text).toContain('v3');
            expect(linkedInitial.pills[1].text).toContain('简报');
            expect(linkedInitial.pills[1].text).toContain('待审批');
            expect(linkedInitial.pills[2].text).toContain('文档');
            // Non-developer mode zero internal jargon
            expect(linkedInitial.visibleText).not.toContain('com.pulsehub.');
            expect(linkedInitial.visibleText).not.toContain('sourceSessionId');
            expect(linkedInitial.visibleText).not.toContain('artifactId');

            // 3. Click Living Graph pill -> expands to wide split (left chat + right Living Graph)
            const graphSplit = await page.evalJson<{
              layoutMode: string | null;
              splitOpen: string | null;
              modalWidth: number;
              chatWidth: number;
              paneWidth: number;
              graphNodeCount: number;
              detailOpened: boolean;
            }>(`(async () => {
              const waitFor = async (fn, ms = 4000) => {
                const end = Date.now() + ms;
                while (Date.now() < end) {
                  const v = fn();
                  if (v) return v;
                  await new Promise((r) => setTimeout(r, 30));
                }
                return null;
              };
              const modal = document.querySelector('[data-testid="acp-focus-modal"]');
              const pill = modal.querySelector('[data-testid="acp-focus-artifact-pill"][data-widget-id="com.pulsehub.artifact.checkout-graph"] [data-testid="acp-focus-artifact-pill-select"]');
              pill.click();
              await waitFor(
                () =>
                  modal.getAttribute('data-layout-mode') === 'split' &&
                  Math.round(modal.getBoundingClientRect().width) > 1100 &&
                  modal.querySelector('.artifact-graph-node'),
              );
              const graphNode = modal.querySelector('.artifact-graph-node');
              if (graphNode) {
                graphNode.click();
                await waitFor(() => modal.querySelector('.artifact-graph-detail-panel'), 2000);
              }
              const modalRect = modal.getBoundingClientRect();
              const chatRect = modal.querySelector('[data-testid="acp-focus-chat-pane"]').getBoundingClientRect();
              const paneRect = modal.querySelector('[data-testid="acp-focus-artifact-pane"]').getBoundingClientRect();
              return {
                layoutMode: modal.getAttribute('data-layout-mode'),
                splitOpen: modal.getAttribute('data-split-open'),
                modalWidth: Math.round(modalRect.width),
                chatWidth: Math.round(chatRect.width),
                paneWidth: Math.round(paneRect.width),
                graphNodeCount: modal.querySelectorAll('.artifact-graph-node').length,
                detailOpened: Boolean(modal.querySelector('.artifact-graph-detail-panel')),
              };
            })()`);

            expect(graphSplit.layoutMode).toBe('split');
            expect(graphSplit.splitOpen).toBe('true');
            expect(graphSplit.modalWidth).toBeGreaterThan(1100);
            expect(graphSplit.chatWidth).toBeGreaterThanOrEqual(360);
            expect(graphSplit.paneWidth).toBeGreaterThanOrEqual(380);
            expect(graphSplit.graphNodeCount).toBeGreaterThanOrEqual(4);
            expect(graphSplit.detailOpened).toBe(true);

            // Capture Dark Theme wide split with Living Graph
            await maybeCaptureScreenshot(page.cdp, 'issue-306-wide-split-graph-dark.png');

            // 4. Drag split divider right and left -> ratio updates cleanly & persists
            const dragResult = await page.evalJson<{
              beforeChatWidth: number;
              afterDragRightWidth: number;
              afterDragFarLeftWidth: number;
              savedRatio: string | null;
            }>(`(async () => {
              const modal = document.querySelector('[data-testid="acp-focus-modal"]');
              const divider = modal.querySelector('[data-testid="acp-focus-split-divider"]');
              const chatPane = modal.querySelector('[data-testid="acp-focus-chat-pane"]');
              const beforeChatWidth = Math.round(chatPane.getBoundingClientRect().width);
              const divRect = divider.getBoundingClientRect();
              const startX = divRect.left + divRect.width / 2;
              const startY = divRect.top + divRect.height / 2;

              divider.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, clientX: startX, clientY: startY }));
              window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: startX + 140, clientY: startY }));
              window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, clientX: startX + 140, clientY: startY }));
              await new Promise((r) => setTimeout(r, 80));
              const afterDragRightWidth = Math.round(chatPane.getBoundingClientRect().width);

              const divRect2 = divider.getBoundingClientRect();
              divider.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 2, clientX: divRect2.left + 4, clientY: startY }));
              window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 2, clientX: 10, clientY: startY }));
              window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 2, clientX: 10, clientY: startY }));
              await new Promise((r) => setTimeout(r, 80));
              const afterDragFarLeftWidth = Math.round(chatPane.getBoundingClientRect().width);

              // Reset to a balanced ratio for subsequent captures
              const workspaceRect = modal.querySelector('[data-testid="acp-focus-workspace"]').getBoundingClientRect();
              const targetX = workspaceRect.left + workspaceRect.width * 0.44;
              const divRect3 = divider.getBoundingClientRect();
              divider.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 3, clientX: divRect3.left + 4, clientY: startY }));
              window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 3, clientX: targetX, clientY: startY }));
              window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 3, clientX: targetX, clientY: startY }));
              await new Promise((r) => setTimeout(r, 80));

              return {
                beforeChatWidth,
                afterDragRightWidth,
                afterDragFarLeftWidth,
                savedRatio: localStorage.getItem(${JSON.stringify(SPLIT_RATIO_KEY)}),
              };
            })()`);

            expect(dragResult.afterDragRightWidth).toBeGreaterThan(dragResult.beforeChatWidth + 80);
            expect(dragResult.afterDragFarLeftWidth).toBeGreaterThanOrEqual(358);
            expect(dragResult.savedRatio).not.toBeNull();

            // 5. Click timeline artifact chip for Rich Brief inside left chat -> switches right pane in place without closing Focus!
            const chipSwitch = await page.evalJson<{
              stillOpen: boolean;
              activePaneWidgetId: string | null;
              pillSelected: string | null;
              tabSwitchedToChecklist: boolean;
              liveApprovalStackedAbove: boolean;
              focusKeptAfterEscape: boolean;
            }>(`(async () => {
              const modal = document.querySelector('[data-testid="acp-focus-modal"]');
              const chip = modal.querySelector('[data-testid="acp-timeline-artifact-link"][data-widget-id="com.pulsehub.artifact.perf-brief"]');
              if (!chip) throw new Error('Missing timeline artifact chip for perf-brief');
              chip.click();
              await new Promise((r) => setTimeout(r, 160));

              const pane = modal.querySelector('[data-testid="acp-focus-artifact-pane"]');
              const pill = modal.querySelector('[data-testid="acp-focus-artifact-pill"][data-widget-id="com.pulsehub.artifact.perf-brief"]');

              // Interactive Tabs inside Rich Brief
              const checklistTab = Array.from(pane.querySelectorAll('[role="tab"]')).find((el) =>
                (el.textContent || '').includes('上线核验'),
              );
              checklistTab?.click();
              await new Promise((r) => setTimeout(r, 80));
              const tabSwitchedToChecklist = (pane.textContent || '').includes('数据库连接池上限已提升至 64');

              // Open Live Approval modal from inside split pane & verify Escape closes only Live Approval modal
              const liveBtn = pane.querySelector('[data-testid="acp-focus-artifact-live-enable-btn"]');
              liveBtn?.click();
              await new Promise((r) => setTimeout(r, 120));
              const approvalModal = document.querySelector('[data-testid="artifact-live-approval-modal"]');
              const liveApprovalStackedAbove = Boolean(approvalModal);
              window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
              await new Promise((r) => setTimeout(r, 100));
              const focusKeptAfterEscape =
                Boolean(document.querySelector('[data-testid="acp-focus-modal"]')) &&
                !document.querySelector('[data-testid="artifact-live-approval-modal"]');

              // Switch back to metrics table tab for crisp screenshot
              const metricsTab = Array.from(pane.querySelectorAll('[role="tab"]')).find((el) =>
                (el.textContent || '').includes('压测对比'),
              );
              metricsTab?.click();
              await new Promise((r) => setTimeout(r, 80));

              return {
                stillOpen: Boolean(document.querySelector('[data-testid="acp-focus-modal"]')),
                activePaneWidgetId: pane?.getAttribute('data-widget-id') ?? null,
                pillSelected: pill?.getAttribute('data-selected') ?? null,
                tabSwitchedToChecklist,
                liveApprovalStackedAbove,
                focusKeptAfterEscape,
              };
            })()`);

            expect(chipSwitch.stillOpen).toBe(true);
            expect(chipSwitch.activePaneWidgetId).toBe('com.pulsehub.artifact.perf-brief');
            expect(chipSwitch.pillSelected).toBe('true');
            expect(chipSwitch.tabSwitchedToChecklist).toBe(true);
            expect(chipSwitch.liveApprovalStackedAbove).toBe(true);
            expect(chipSwitch.focusKeptAfterEscape).toBe(true);

            // Switch to Light theme ('paper') & capture authentic Light-theme wide split Rich Brief screenshot
            if (CAPTURE_SCREENSHOTS) {
              await page.evalJson(`(() => {
                localStorage.setItem(${JSON.stringify(THEME_ID_KEY)}, 'paper');
                const cur = JSON.parse(localStorage.getItem(${JSON.stringify(DESKTOP_SETTINGS_KEY)}) || '{}');
                localStorage.setItem(${JSON.stringify(DESKTOP_SETTINGS_KEY)}, JSON.stringify({ ...cur, themeId: 'paper' }));
                return true;
              })()`);
              await page.reload({ waitAfterLoadMs: 700 });
              await page.evalJson(`(async () => {
                const waitFor = async (fn, ms = 8000) => {
                  const end = Date.now() + ms;
                  while (Date.now() < end) {
                    const v = fn();
                    if (v) return v;
                    await new Promise((r) => setTimeout(r, 40));
                  }
                  throw new Error('Timed out waiting for light-theme focus modal');
                };
                const btn = await waitFor(() =>
                  document.querySelector('[data-session-id="acp-306-linked"] .acp-focus-btn'),
                );
                btn.click();
                const modal = await waitFor(() => document.querySelector('[data-testid="acp-focus-modal"]'));
                const briefPill = await waitFor(() =>
                  modal.querySelector('[data-testid="acp-focus-artifact-pill"][data-widget-id="com.pulsehub.artifact.perf-brief"] [data-testid="acp-focus-artifact-pill-select"]'),
                );
                briefPill.click();
                await new Promise((r) => setTimeout(r, 220));
                return true;
              })()`);
              await maybeCaptureScreenshot(page.cdp, 'issue-306-wide-split-rich-light.png');
              await page.evalJson(`(() => {
                localStorage.setItem(${JSON.stringify(THEME_ID_KEY)}, 'obsidian');
                const cur = JSON.parse(localStorage.getItem(${JSON.stringify(DESKTOP_SETTINGS_KEY)}) || '{}');
                localStorage.setItem(${JSON.stringify(DESKTOP_SETTINGS_KEY)}, JSON.stringify({ ...cur, themeId: 'obsidian' }));
                return true;
              })()`);
              await page.reload({ waitAfterLoadMs: 700 });
              await page.evalJson(`(async () => {
                const waitFor = async (fn, ms = 8000) => {
                  const end = Date.now() + ms;
                  while (Date.now() < end) {
                    const v = fn();
                    if (v) return v;
                    await new Promise((r) => setTimeout(r, 40));
                  }
                  throw new Error('Timed out restoring dark-theme focus modal');
                };
                const btn = await waitFor(() =>
                  document.querySelector('[data-session-id="acp-306-linked"] .acp-focus-btn'),
                );
                btn.click();
                await waitFor(() => document.querySelector('[data-testid="acp-focus-modal"]'));
                await new Promise((r) => setTimeout(r, 160));
                return true;
              })()`);
            }

            // 6. Switch to Markdown Doc pill, then test Collapse -> returns to single column
            const docAndCollapse = await page.evalJson<{
              docRendered: boolean;
              afterCollapseLayout: string | null;
              afterCollapseWidth: number;
            }>(`(async () => {
              const waitFor = async (fn, ms = 4000) => {
                const end = Date.now() + ms;
                while (Date.now() < end) {
                  const v = fn();
                  if (v) return v;
                  await new Promise((r) => setTimeout(r, 30));
                }
                return null;
              };
              const modal = document.querySelector('[data-testid="acp-focus-modal"]');
              const docPill = modal.querySelector('[data-testid="acp-focus-artifact-pill"][data-widget-id="com.pulsehub.artifact.rollout-doc"] [data-testid="acp-focus-artifact-pill-select"]');
              docPill.click();
              await waitFor(() => {
                const pane = modal.querySelector('[data-testid="acp-focus-artifact-pane"]');
                return (pane?.textContent || '').includes('快速回滚预案');
              });
              const pane = modal.querySelector('[data-testid="acp-focus-artifact-pane"]');
              const docRendered = (pane?.textContent || '').includes('快速回滚预案');

              const collapseBtn = modal.querySelector('[data-testid="acp-focus-artifact-collapse-btn"]');
              collapseBtn.click();
              await waitFor(
                () =>
                  modal.getAttribute('data-layout-mode') === 'single' &&
                  Math.round(modal.getBoundingClientRect().width) <= 845,
              );
              return {
                docRendered,
                afterCollapseLayout: modal.getAttribute('data-layout-mode'),
                afterCollapseWidth: Math.round(modal.getBoundingClientRect().width),
              };
            })()`);

            expect(docAndCollapse.docRendered).toBe(true);
            expect(docAndCollapse.afterCollapseLayout).toBe('single');
            expect(docAndCollapse.afterCollapseWidth).toBeLessThanOrEqual(860);

            // 7. Narrow viewport (< 1080px) -> auto-degrades to Chat | Artifact Preview tabs with zero horizontal overflow
            await page.cdp.send('Emulation.setDeviceMetricsOverride', {
              width: 920,
              height: 780,
              deviceScaleFactor: 1,
              mobile: false,
            });
            await page.evalJson(`(() => {
              window.dispatchEvent(new Event('resize'));
              return true;
            })()`);
            await sleep(160);

            const narrowTabArtifact = await page.evalJson<{
              layoutMode: string | null;
              hasTabs: boolean;
              artifactTabSelected: string | null;
              chatHidden: boolean;
              paneVisible: boolean;
              modalOverflowX: number;
              paneOverflowX: number;
            }>(`(async () => {
              const modal = document.querySelector('[data-testid="acp-focus-modal"]');
              const graphPill = modal.querySelector('[data-testid="acp-focus-artifact-pill"][data-widget-id="com.pulsehub.artifact.checkout-graph"] [data-testid="acp-focus-artifact-pill-select"]');
              graphPill.click();
              await new Promise((r) => setTimeout(r, 260));
              const tabArtifact = modal.querySelector('[data-testid="acp-focus-tab-artifact"]');
              const chatPane = modal.querySelector('[data-testid="acp-focus-chat-pane"]');
              const artifactPane = modal.querySelector('[data-testid="acp-focus-artifact-pane"]');
              return {
                layoutMode: modal.getAttribute('data-layout-mode'),
                hasTabs: Boolean(modal.querySelector('[data-testid="acp-focus-narrow-tabs"]')),
                artifactTabSelected: tabArtifact?.getAttribute('aria-selected') ?? null,
                chatHidden: chatPane.classList.contains('is-tab-hidden'),
                paneVisible: Boolean(artifactPane && artifactPane.getBoundingClientRect().width > 300),
                modalOverflowX: Math.max(0, Math.round(modal.scrollWidth - modal.clientWidth)),
                paneOverflowX: artifactPane ? Math.max(0, Math.round(artifactPane.scrollWidth - artifactPane.clientWidth)) : 0,
              };
            })()`);

            expect(narrowTabArtifact.layoutMode).toBe('tabs');
            expect(narrowTabArtifact.hasTabs).toBe(true);
            expect(narrowTabArtifact.artifactTabSelected).toBe('true');
            expect(narrowTabArtifact.chatHidden).toBe(true);
            expect(narrowTabArtifact.paneVisible).toBe(true);
            expect(narrowTabArtifact.modalOverflowX).toBeLessThanOrEqual(2);
            expect(narrowTabArtifact.paneOverflowX).toBeLessThanOrEqual(2);

            await maybeCaptureScreenshot(page.cdp, 'issue-306-narrow-tab-artifact.png');

            // Switch to Chat tab on narrow viewport and verify composer visible & zero overflow
            const narrowTabChat = await page.evalJson<{
              chatTabSelected: string | null;
              chatVisible: boolean;
              composerVisible: boolean;
              modalOverflowX: number;
            }>(`(async () => {
              const modal = document.querySelector('[data-testid="acp-focus-modal"]');
              modal.querySelector('[data-testid="acp-focus-tab-chat"]').click();
              await new Promise((r) => setTimeout(r, 120));
              const chatPane = modal.querySelector('[data-testid="acp-focus-chat-pane"]');
              const composer = chatPane.querySelector('.acp-composer-input');
              return {
                chatTabSelected: modal.querySelector('[data-testid="acp-focus-tab-chat"]')?.getAttribute('aria-selected') ?? null,
                chatVisible: !chatPane.classList.contains('is-tab-hidden') && chatPane.getBoundingClientRect().width > 300,
                composerVisible: Boolean(composer && composer.getBoundingClientRect().height > 20),
                modalOverflowX: Math.max(0, Math.round(modal.scrollWidth - modal.clientWidth)),
              };
            })()`);

            expect(narrowTabChat.chatTabSelected).toBe('true');
            expect(narrowTabChat.chatVisible).toBe(true);
            expect(narrowTabChat.composerVisible).toBe(true);
            expect(narrowTabChat.modalOverflowX).toBeLessThanOrEqual(2);

            // 8. Restore wide viewport & verify "Fullscreen" + "Locate on Canvas" quick actions + en-US locale
            await page.cdp.send('Emulation.setDeviceMetricsOverride', {
              width: 1440,
              height: 900,
              deviceScaleFactor: 1,
              mobile: false,
            });
            await page.evalJson(`(() => {
              window.dispatchEvent(new Event('resize'));
              return true;
            })()`);
            await sleep(160);

            const fullscreenAndLocate = await page.evalJson<{
              openedArtifactFocus: boolean;
              acpClosedOnFullscreen: boolean;
              reopenedStillExpanded: boolean;
              locatedOnCanvas: boolean;
            }>(`(async () => {
              const modal = document.querySelector('[data-testid="acp-focus-modal"]');
              modal.querySelector('[data-testid="acp-focus-artifact-fullscreen-btn"]').click();
              await new Promise((r) => setTimeout(r, 160));
              const openedArtifactFocus = Boolean(document.querySelector('[data-testid="artifact-focus-modal"]'));
              const acpClosedOnFullscreen = !document.querySelector('[data-testid="acp-focus-modal"]');

              // Close ArtifactFocusModal, reopen ACP Focus -> remembers expanded preference!
              document.querySelector('[data-testid="artifact-focus-close-btn"]')?.click();
              await new Promise((r) => setTimeout(r, 120));
              document.querySelector('[data-session-id="acp-306-linked"] .acp-focus-btn')?.click();
              await new Promise((r) => setTimeout(r, 200));
              const reopenedModal = document.querySelector('[data-testid="acp-focus-modal"]');
              const reopenedStillExpanded = reopenedModal?.getAttribute('data-split-open') === 'true';

              // Click "Locate on Canvas" -> closes Focus modal and highlights card on canvas
              reopenedModal?.querySelector('[data-testid="acp-focus-artifact-locate-btn"]')?.click();
              await new Promise((r) => setTimeout(r, 380));
              const card = document.querySelector('.widget-frame[data-widget-id="com.pulsehub.artifact.checkout-graph"]');
              const locatedOnCanvas =
                !document.querySelector('[data-testid="acp-focus-modal"]') &&
                Boolean(card && card.classList.contains('widget-frame-locate-highlight'));

              return {
                openedArtifactFocus,
                acpClosedOnFullscreen,
                reopenedStillExpanded,
                locatedOnCanvas,
              };
            })()`);

            expect(fullscreenAndLocate.openedArtifactFocus).toBe(true);
            expect(fullscreenAndLocate.acpClosedOnFullscreen).toBe(true);
            expect(fullscreenAndLocate.reopenedStillExpanded).toBe(true);
            expect(fullscreenAndLocate.locatedOnCanvas).toBe(true);

            // 9. Verify en-US locale labels render cleanly with zero jargon
            await page.evalJson(`(() => {
              const cur = JSON.parse(localStorage.getItem(${JSON.stringify(DESKTOP_SETTINGS_KEY)}) || '{}');
              localStorage.setItem(${JSON.stringify(DESKTOP_SETTINGS_KEY)}, JSON.stringify({
                ...cur,
                locale: 'en-US'
              }));
              return true;
            })()`);
            await page.reload({ waitAfterLoadMs: 700 });

            const enCheck = await page.evalJson<{
              toggleText: string;
              locateText: string;
              fullscreenText: string;
              visibleText: string;
            }>(`(async () => {
              const waitFor = async (fn, ms = 8000) => {
                const end = Date.now() + ms;
                while (Date.now() < end) {
                  const v = fn();
                  if (v) return v;
                  await new Promise((r) => setTimeout(r, 40));
                }
                throw new Error('Timed out waiting for en-US session');
              };
              const btn = await waitFor(() =>
                document.querySelector('[data-session-id="acp-306-linked"] .acp-focus-btn'),
              );
              btn.click();
              const modal = await waitFor(() => document.querySelector('[data-testid="acp-focus-modal"]'));
              await new Promise((r) => setTimeout(r, 200));
              return {
                toggleText: (modal.querySelector('[data-testid="acp-focus-split-toggle-btn"]')?.textContent || '').trim(),
                locateText: (modal.querySelector('[data-testid="acp-focus-artifact-locate-btn"]')?.textContent || '').trim(),
                fullscreenText: (modal.querySelector('[data-testid="acp-focus-artifact-fullscreen-btn"]')?.textContent || '').trim(),
                visibleText: (modal.innerText || '').trim(),
              };
            })()`);

            expect(enCheck.toggleText).toContain('Artifacts (3)');
            expect(enCheck.locateText).toBe('Locate on Canvas');
            expect(enCheck.fullscreenText).toBe('Fullscreen');
            expect(enCheck.visibleText).not.toContain('com.pulsehub.');

            await sleep(50);
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 900 } },
        );
      });
    },
    40_000,
  );
});
