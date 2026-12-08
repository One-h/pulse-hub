import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import {
  sleep,
  withHeadlessPage,
  withViteTestServer,
  type HeadlessPageSession,
} from '../helpers/headlessChrome';

const EVIDENCE_DIR = resolve(process.cwd(), 'test-results');
const CAPTURE_EVIDENCE = process.env.CAPTURE_ISSUE_259_EVIDENCE === '1';

async function maybeCaptureScreenshot(page: HeadlessPageSession, filename: string): Promise<void> {
  if (!CAPTURE_EVIDENCE) return;
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  const result = (await page.cdp.send('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
  })) as { data: string };
  const target = resolve(EVIDENCE_DIR, filename);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, Buffer.from(result.data, 'base64'));
}

const RICH_WIDGET_ID = 'com.pulsehub.artifact.rollout-brief-259';

const INITIAL_RICH_STATE = {
  title: '结账接口延迟排查简报',
  subtitle: '首批 10% 灰度监控中',
  badge: '排查中',
  badgeTone: 'warning',
  footer: '由 canvas_deliver 创建 · 等待增量更新',
  blocks: [
    {
      type: 'row',
      id: 'kpi-row',
      gap: 'sm',
      children: [
        {
          type: 'kpi',
          id: 'kpi-p95',
          label: 'P95 延迟',
          value: '420ms',
          delta: '+180%',
          deltaTone: 'danger',
          tone: 'danger',
        },
        {
          type: 'progress',
          id: 'prog-rollout',
          label: '灰度进度',
          value: 10,
          max: 100,
          detail: '10% 流量',
        },
      ],
    },
    {
      type: 'timeline',
      id: 'tl-steps',
      label: '排查进展',
      items: [
        {
          title: '捕获 eu-west 集群 P95 尖峰',
          status: 'done',
          time: '10:02',
          detail: 'checkout_p99 = 4210ms',
        },
      ],
    },
    {
      type: 'checklist',
      id: 'chk-qa',
      label: '核查清单',
      items: [
        { id: 'c1', label: '核对 Redis 锁等待指标', checked: true, meta: '< 2ms' },
      ],
    },
    {
      type: 'tabs',
      id: 'main-tabs',
      defaultTab: 'overview',
      tabs: [
        {
          id: 'overview',
          label: '概览',
          blocks: [
            {
              type: 'markdown',
              id: 'md-summary',
              content: '正在排查数据库连接池与下游超时。',
            },
          ],
        },
        {
          id: 'logs',
          label: '实时日志',
          badge: '1',
          blocks: [
            {
              type: 'log',
              id: 'log-stream',
              label: '诊断输出',
              entries: [
                { time: '10:03', level: 'warn', message: 'pg pool active=32/32 waiting=48' },
              ],
            },
          ],
        },
      ],
    },
  ],
};

const PATCHED_RICH_STATE = {
  title: '结账接口延迟排查简报',
  subtitle: '连接池扩容至 64 后 P95 已回落至 48ms',
  badge: '根因已定位',
  badgeTone: 'success',
  footer: '由 canvas_rich_patch 增量更新 (v2)',
  blocks: [
    {
      type: 'row',
      id: 'kpi-row',
      gap: 'sm',
      children: [
        {
          type: 'kpi',
          id: 'kpi-p95',
          label: 'P95 延迟',
          value: '48ms',
          delta: '-88%',
          deltaTone: 'success',
          tone: 'success',
        },
        {
          type: 'progress',
          id: 'prog-rollout',
          label: '灰度进度',
          value: 60,
          max: 100,
          detail: '60% 稳定',
        },
      ],
    },
    {
      type: 'timeline',
      id: 'tl-steps',
      label: '排查进展',
      items: [
        {
          title: '捕获 eu-west 集群 P95 尖峰',
          status: 'done',
          time: '10:02',
          detail: 'checkout_p99 = 4210ms',
        },
        {
          title: '定位 DB 连接池打满并扩容至 64',
          status: 'done',
          time: '10:09',
          detail: 'pg_stat_activity waiting: 48 -> 0',
        },
        {
          title: '推进 60% 灰度持续观察',
          status: 'active',
          time: '10:15',
          detail: 'P95 稳定 48ms',
        },
      ],
    },
    {
      type: 'checklist',
      id: 'chk-qa',
      label: '核查清单',
      items: [
        { id: 'c1', label: '核对 Redis 锁等待指标', checked: true, meta: '< 2ms' },
        { id: 'c2', label: '回放压测 P95 < 60ms', checked: true, meta: '48ms' },
      ],
    },
    {
      type: 'tabs',
      id: 'main-tabs',
      defaultTab: 'overview',
      tabs: [
        {
          id: 'overview',
          label: '概览',
          blocks: [
            {
              type: 'markdown',
              id: 'md-summary',
              content: '**根因确认**：连接池上限 32 在高峰打满，扩容至 64 后延迟恢复正常。',
            },
          ],
        },
        {
          id: 'logs',
          label: '实时日志',
          badge: '2',
          blocks: [
            {
              type: 'log',
              id: 'log-stream',
              label: '诊断输出',
              entries: [
                { time: '10:03', level: 'warn', message: 'pg pool active=32/32 waiting=48' },
                { time: '10:12', level: 'info', message: 'pool expanded to 64 · p95=48ms' },
              ],
            },
          ],
        },
        {
          id: 'evidence',
          label: '证据链',
          badge: 'NEW',
          blocks: [
            {
              type: 'markdown',
              content: '已通过 `services/checkout/db.ts:56` 连接池压测复验。',
            },
          ],
        },
      ],
    },
  ],
};

function buildMockTauriInitScript(locale: 'zh-CN' | 'en-US'): string {
  const initialDb = {
    canvases: [{ id: 'default', name: '默认画布', sortOrder: 0 }],
    viewports: { default: { x: 0, y: 0, zoom: 1 } },
    settings: {
      alwaysOnTop: false,
      clickThrough: false,
      activeCanvasId: 'default',
      locale,
      themeId: 'obsidian',
      developerMode: false,
      autoDeliverCanvasArtifacts: true,
      defaultAcpPermissionMode: 'ask',
      maxConcurrentAcpSessions: 4,
    },
    widgets: [
      {
        package: {
          manifest: {
            schemaVersion: '1.0',
            id: RICH_WIDGET_ID,
            name: '结账接口延迟排查简报',
            version: '0.1.0',
            author: 'acp:canvas_deliver',
            renderer: 'schema',
            defaultSize: { w: 520, h: 600 },
            topics: [],
            sources: [],
            permissions: { network: [], commands: [] },
            configSchema: {},
            actions: [],
            allowAiRead: true,
            artifact: {
              kind: 'rich',
              sourceSessionId: 'acp-259-worker',
              artifactId: 'rollout-brief-259',
              version: 1,
            },
          },
          logicJs: 'export function toContext(state) { return state; }',
          viewJs: 'export function render() { return false; }',
          viewHtml: null,
        },
        state: {
          widgetId: RICH_WIDGET_ID,
          state: INITIAL_RICH_STATE,
          updatedAt: 1700000001000,
        },
        config: null,
        layout: null,
        allowAiRead: true,
      },
    ],
    layoutsByCanvas: {
      default: [
        {
          canvasId: 'default',
          widgetId: RICH_WIDGET_ID,
          x: 520,
          y: 80,
          w: 520,
          h: 600,
          visible: true,
          zIndex: 5,
          pinned: false,
        },
      ],
    },
    acpSessions: [
      {
        sessionId: 'acp-259-worker',
        canvasId: 'default',
        title: 'Claude · checkout-triage',
        engine: 'claude',
        command: null,
        args: [],
        cwd: '/tmp/workspace/pulse-hub',
        remoteSessionId: null,
        model: 'claude-sonnet-4-5',
        systemPrompt: null,
        parentSessionId: null,
        archived: false,
        x: 60,
        y: 80,
        w: 420,
        h: 520,
        visible: true,
        zIndex: 4,
        pinned: false,
        status: 'done',
        lastError: null,
        modelId: 'claude-sonnet-4-5',
        availableModels: [],
        modelSwitchSupported: true,
        thoughtLevel: null,
        availableThoughtLevels: [],
        thoughtLevelSwitchSupported: false,
        permissionMode: 'ask',
        autoDeliverArtifacts: true,
        timeline: [],
        archivedAt: null,
        createdAt: 1700000000000,
        updatedAt: 1700000001000,
      },
    ],
  };

  return `
    (() => {
      const db = ${JSON.stringify(initialDb)};
      window.__TEST_DB__ = db;
      window.__TEST_WS_INSTANCES__ = [];
      window.__LIST_WIDGETS_CALLS__ = 0;
      window.__TEST_EMIT_BUS__ = (eventObj) => {
        const data = JSON.stringify(eventObj);
        for (const ws of window.__TEST_WS_INSTANCES__) {
          if (ws.readyState === 1 && typeof ws.onmessage === 'function') {
            ws.onmessage({ data });
          }
        }
      };

      window.WebSocket = class MockWebSocket {
        readyState = 1;
        onmessage = null;
        constructor() {
          window.__TEST_WS_INSTANCES__.push(this);
        }
        close() {
          this.readyState = 3;
        }
        send() {}
      };
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
        unregisterListener: () => {},
      };
      window.__TAURI_INTERNALS__ = {
        transformCallback: (cb) => {
          const id = Math.floor(Math.random() * 1e9);
          window['__cb_' + id] = cb;
          return id;
        },
        invoke: async (cmd, payload) => {
          switch (cmd) {
            case 'get_runtime_info':
              return {
                baseUrl: 'http://127.0.0.1:4820',
                wsUrl: 'ws://127.0.0.1:4820/api/v1/ws',
                token: 'mock-token',
                mcpUrl: 'http://127.0.0.1:4820/mcp',
              };
            case 'list_secret_keys':
            case 'list_notification_rules':
            case 'list_notification_history':
            case 'list_acp_routing_history':
            case 'list_bus_topics':
            case 'acp_list_recent_cwds':
              return [];
            case 'list_canvases':
              return db.canvases;
            case 'list_canvas_viewports':
              return db.viewports;
            case 'save_canvas_viewport':
              db.viewports[payload.canvasId] = payload.viewport;
              return payload.viewport;
            case 'get_desktop_state':
              return {
                settings: db.settings,
                hotkeyRegistered: true,
                hotkeyError: null,
                edgeHotkeys: null,
                activeEdge: null,
                windowHidden: false,
              };
            case 'list_widgets_with_state': {
              window.__LIST_WIDGETS_CALLS__ += 1;
              const cid = payload?.canvasId ?? db.settings.activeCanvasId;
              const layouts = db.layoutsByCanvas[cid] ?? [];
              return db.widgets.map((w) => ({
                ...w,
                layout: layouts.find((l) => l.widgetId === w.package.manifest.id) ?? null,
              }));
            }
            case 'acp_list_sessions':
              return db.acpSessions;
            case 'acp_default_cwd':
              return '/tmp/workspace/pulse-hub';
            case 'acp_get_drawer_session':
              return {
                ...db.acpSessions[0],
                sessionId: 'acp-drawer',
                visible: false,
              };
            case 'acp_get_session_snapshot':
              return {
                sessionId: payload.sessionId,
                status: 'done',
                lastError: null,
                items: [],
                queuedPrompts: [],
                hydratedSeq: 0,
              };
            case 'acp_take_auto_resume_notice':
              return null;
            case 'get_notification_settings':
              return {
                muted: false,
                autoRoutingPaused: false,
                quietHoursEnabled: false,
                quietHoursStart: '22:00',
                quietHoursEnd: '08:00',
              };
            case 'list_hitl_cards':
              return { pendingAsks: [], ephemeralCards: [], pendingAskCount: 0, totalCount: 0 };
            case 'acp_detect_agents':
              return [
                { id: 'claude', label: 'Claude Code', command: 'claude-agent-acp', args: [], installed: true },
              ];
            case 'set_window_hidden':
              return null;
            default:
              return null;
          }
        },
      };
    })();
  `;
}

describe('L3: canvas_rich_patch Flicker-Free In-Place Refresh & Artifacts Toggle Copy (Issue #259)', () => {
  browserIt(
    'refreshes rich brief card in place with zero DOM remount/IPC reload and displays 「产物交付」 / Artifacts toggle labels',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        // Part A: zh-CN locale — verify 「产物交付」 copy and live flicker-free canvas_rich_patch
        await withHeadlessPage(
          async (page) => {
            await page.cdp.send('Page.addScriptToEvaluateOnNewDocument', {
              source: buildMockTauriInitScript('zh-CN'),
            });
            await page.navigate(baseUrl, { waitAfterLoadMs: 850 });

            // 1. Verify ACP card toggle displays 「产物交付」 (not 「图谱交付」) & initial rich card v1 renders
            const before = await page.evalJson<{
              acpToggleText: string;
              cardVersion: string;
              cardText: string;
              hasCard: boolean;
            }>(`(() => {
              const acpToggle = document.querySelector('[data-session-id="acp-259-worker"] [data-testid="acp-auto-deliver-toggle"]');
              const card = document.querySelector('[data-widget-id="${RICH_WIDGET_ID}"]');
              window.__RICH_CARD_EL__ = card;
              return {
                acpToggleText: acpToggle?.textContent?.trim() ?? '',
                cardVersion: card?.getAttribute('data-artifact-version') ?? '',
                cardText: card?.textContent ?? '',
                hasCard: Boolean(card),
              };
            })()`);

            expect(before.hasCard).toBe(true);
            expect(before.acpToggleText).toBe('产物交付');
            expect(before.acpToggleText).not.toContain('图谱交付');
            expect(before.cardVersion).toBe('1');
            expect(before.cardText).toContain('排查中');
            expect(before.cardText).toContain('420ms');

            await maybeCaptureScreenshot(page, 'issue-259-rich-patch-before.png');

            // 2. Switch rich card tab to tab #2 ("实时日志") and reset list_widgets_with_state counter
            const tabSwitched = await page.evalJson<{ selectedTab: string }>(`(() => {
              const card = document.querySelector('[data-widget-id="${RICH_WIDGET_ID}"]');
              const tabs = Array.from(card?.querySelectorAll('[role="tab"]') ?? []);
              const logsTab = tabs.find((el) => el.textContent?.includes('实时日志'));
              logsTab?.click();
              window.__LIST_WIDGETS_CALLS__ = 0;
              return {
                selectedTab: logsTab?.textContent?.trim() ?? '',
              };
            })()`);
            expect(tabSwitched.selectedTab).toContain('实时日志');
            await sleep(80);

            // 3. Emit hub.widget.updated from mcp:canvas_rich_patch and verify flicker-free in-place patch
            const after = await page.evalJson<{
              sameDomNode: boolean;
              listWidgetsCalls: number;
              cardVersion: string;
              cardText: string;
              activeTabLabel: string;
              tabCount: number;
              hasOffscreenToast: boolean;
            }>(`(() => {
              window.__TEST_EMIT_BUS__({
                topic: 'hub.widget.updated',
                source: 'mcp:canvas_rich_patch',
                ts: 1700000009000,
                payload: {
                  widgetId: ${JSON.stringify(RICH_WIDGET_ID)},
                  artifactId: 'rollout-brief-259',
                  kind: 'rich',
                  version: 2,
                  updatedAt: 1700000009000,
                  updated: true,
                  patched: true,
                  appliedOps: 6,
                  blockCount: 4,
                  state: ${JSON.stringify(PATCHED_RICH_STATE)},
                },
              });
              return new Promise((resolve) => {
                setTimeout(() => {
                  const card = document.querySelector('[data-widget-id="${RICH_WIDGET_ID}"]');
                  const tabs = Array.from(card?.querySelectorAll('[role="tab"]') ?? []);
                  const activeTab = tabs.find((el) => el.getAttribute('aria-selected') === 'true');
                  resolve({
                    sameDomNode: card === window.__RICH_CARD_EL__,
                    listWidgetsCalls: window.__LIST_WIDGETS_CALLS__,
                    cardVersion: card?.getAttribute('data-artifact-version') ?? '',
                    cardText: card?.textContent ?? '',
                    activeTabLabel: activeTab?.textContent?.trim() ?? '',
                    tabCount: tabs.length,
                    hasOffscreenToast: Boolean(document.querySelector('[data-testid="offscreen-artifact-toast"]')),
                  });
                }, 160);
              });
            })()`);

            expect(after.sameDomNode).toBe(true);
            expect(after.listWidgetsCalls).toBe(0);
            expect(after.cardVersion).toBe('2');
            expect(after.cardText).toContain('根因已定位');
            expect(after.cardText).toContain('48ms');
            expect(after.cardText).toContain('定位 DB 连接池打满并扩容至 64');
            expect(after.cardText).toContain('回放压测 P95 < 60ms');
            expect(after.cardText).toContain('pool expanded to 64');
            expect(after.cardText).toContain('证据链');
            expect(after.tabCount).toBe(3);
            expect(after.activeTabLabel).toContain('实时日志');
            expect(after.hasOffscreenToast).toBe(false);

            await maybeCaptureScreenshot(page, 'issue-259-rich-patch-after.png');

            // 4. Open Add Card modal to verify zh-CN form labels (「产物交付」 / 「自动产物交付」)
            const zhForm = await page.evalJson<{ formLabel: string; toggleText: string }>(`(() => {
              document.querySelector('.canvas-add-card-btn')?.click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  const row = document.querySelector('[data-testid="add-acp-auto-deliver-row"]');
                  const label = row?.querySelector('.add-card-acp-perm-label')?.textContent?.trim() ?? '';
                  const toggle = row?.querySelector('[data-testid="add-acp-auto-deliver-toggle"]')?.textContent?.trim() ?? '';
                  resolve({ formLabel: label, toggleText: toggle });
                }, 140);
              });
            })()`);
            expect(zhForm.formLabel).toBe('产物交付');
            expect(zhForm.toggleText).toContain('自动产物交付');
            expect(zhForm.formLabel).not.toContain('图谱交付');

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 900 } },
        );

        // Part B: en-US locale — verify concise Artifacts / Auto-Deliver Artifacts copy
        await withHeadlessPage(
          async (page) => {
            await page.cdp.send('Page.addScriptToEvaluateOnNewDocument', {
              source: buildMockTauriInitScript('en-US'),
            });
            await page.navigate(baseUrl, { waitAfterLoadMs: 850 });

            const enCopy = await page.evalJson<{
              cardToggle: string;
              formLabel: string;
              formToggle: string;
            }>(`(() => {
              const cardToggle =
                document
                  .querySelector('[data-session-id="acp-259-worker"] [data-testid="acp-auto-deliver-toggle"]')
                  ?.textContent?.trim() ?? '';
              document.querySelector('.canvas-add-card-btn')?.click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  const row = document.querySelector('[data-testid="add-acp-auto-deliver-row"]');
                  resolve({
                    cardToggle,
                    formLabel: row?.querySelector('.add-card-acp-perm-label')?.textContent?.trim() ?? '',
                    formToggle:
                      row?.querySelector('[data-testid="add-acp-auto-deliver-toggle"]')?.textContent?.trim() ?? '',
                  });
                }, 140);
              });
            })()`);

            expect(enCopy.cardToggle).toBe('Artifacts');
            expect(enCopy.formLabel).toBe('Artifacts');
            expect(enCopy.formToggle).toContain('Auto-Deliver Artifacts');

            await maybeCaptureScreenshot(page, 'issue-259-artifacts-en-us.png');

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 900 } },
        );
      });
    },
    45000,
  );
});
