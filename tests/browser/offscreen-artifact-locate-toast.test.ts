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
const CAPTURE_EVIDENCE = process.env.CAPTURE_ISSUE_223_EVIDENCE === '1';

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

function makeArtifactBundleJson(params: {
  slug: string;
  title: string;
  canvasId: string;
  x: number;
  y: number;
  w?: number;
  h?: number;
  kind?: 'markdown' | 'graph' | 'rich';
  version?: number;
  sourceSessionId?: string;
}) {
  const widgetId = `com.pulsehub.artifact.${params.slug}`;
  const kind = params.kind ?? 'markdown';
  const version = params.version ?? 1;
  const w = params.w ?? 460;
  const h = params.h ?? 300;
  const statePayload =
    kind === 'graph'
      ? {
          title: params.title,
          summary: '自动追踪任务调查、实现与验收节点',
          graph: {
            artifactId: params.slug,
            activeBranchId: 'main',
            branches: [
              {
                branchId: 'main',
                title: 'main',
                sourceSessionId: params.sourceSessionId ?? 'acp-dev-1',
                createdAt: 1700000000000,
              },
            ],
            opsByBranch: {
              main: [
                {
                  seq: 1,
                  branchId: 'main',
                  ts: 1700000001000,
                  actor: 'Claude Code',
                  op: { op: 'upsert_group', id: 'scope', title: '调研与方案', tone: 'info' },
                },
                {
                  seq: 2,
                  branchId: 'main',
                  ts: 1700000002000,
                  actor: 'Claude Code',
                  op: { op: 'upsert_group', id: 'impl', title: '实现与验证', tone: 'success' },
                },
                {
                  seq: 3,
                  branchId: 'main',
                  ts: 1700000003000,
                  actor: 'Claude Code',
                  note: '复用视口判定工具',
                  op: {
                    op: 'add_node',
                    id: 'n1',
                    title: '视口可见性判定',
                    summary: '复用 isBoxVisibleInViewport',
                    status: 'verified',
                    groupId: 'scope',
                  },
                },
                {
                  seq: 4,
                  branchId: 'main',
                  ts: 1700000004000,
                  actor: 'Claude Code',
                  note: '一键定位并高亮轮廓',
                  op: {
                    op: 'add_node',
                    id: 'n2',
                    title: '居中定位与高亮',
                    summary: '点击 Toast 平滑居中并短暂高亮',
                    status: 'active',
                    groupId: 'impl',
                  },
                },
                {
                  seq: 5,
                  branchId: 'main',
                  ts: 1700000005000,
                  actor: 'Claude Code',
                  op: { op: 'add_edge', from: 'n1', to: 'n2', kind: 'leads_to' },
                },
              ],
            },
          },
        }
      : {
          title: params.title,
          subtitle: 'AI 交付产物卡片',
          badge: kind === 'markdown' ? 'MD' : 'RICH',
          badgeTone: 'accent',
          blocks: [
            {
              type: 'markdown',
              content: `## ${params.title}\n\n- 已通过离屏定位提醒交付\n- 支持一键居中定位与轮廓高亮`,
            },
          ],
        };

  return {
    package: {
      manifest: {
        schemaVersion: '1.0',
        id: widgetId,
        name: params.title,
        version: `0.${version}.0`,
        author: 'acp:canvas_deliver',
        renderer: 'schema',
        defaultSize: { w, h },
        topics: [],
        sources: [],
        permissions: { network: [], commands: [] },
        configSchema: {},
        actions: [],
        allowAiRead: true,
        artifact: {
          kind,
          sourceSessionId: params.sourceSessionId ?? 'acp-dev-1',
          artifactId: params.slug,
          version,
        },
      },
      logicJs: 'export function toContext(state) { return state; }',
      viewJs: 'export function render() { return false; }',
      viewHtml: null,
    },
    state: {
      widgetId,
      state: statePayload,
      updatedAt: Date.now(),
    },
    config: null,
    layout: {
      canvasId: params.canvasId,
      widgetId,
      x: params.x,
      y: params.y,
      w,
      h,
      visible: true,
      zIndex: 8,
      pinned: false,
    },
    allowAiRead: true,
  };
}

function buildMockTauriInitScript(initialDb: Record<string, unknown>): string {
  return `
    (() => {
      const db = ${JSON.stringify(initialDb)};
      window.__TEST_DB__ = db;
      window.__TEST_WS_INSTANCES__ = [];
      window.__TEST_EMIT_BUS__ = (eventObj) => {
        const data = JSON.stringify(eventObj);
        for (const ws of window.__TEST_WS_INSTANCES__) {
          if (ws.readyState === 1 && typeof ws.onmessage === 'function') {
            ws.onmessage({ data });
          }
        }
      };
      window.__TEST_DELIVER_ARTIFACT__ = (bundle, opts = {}) => {
        const widgetId = bundle.package.manifest.id;
        const targetCanvasId = bundle.layout.canvasId;
        const updated = Boolean(opts.updated);
        const version = bundle.package.manifest.artifact?.version ?? 1;
        const idx = db.widgets.findIndex((w) => w.package.manifest.id === widgetId);
        const storedPkg = { ...bundle, layout: null };
        if (idx >= 0) {
          db.widgets[idx] = storedPkg;
        } else {
          db.widgets.push(storedPkg);
        }
        if (!db.layoutsByCanvas[targetCanvasId]) {
          db.layoutsByCanvas[targetCanvasId] = [];
        }
        const layouts = db.layoutsByCanvas[targetCanvasId];
        const lIdx = layouts.findIndex((l) => l.widgetId === widgetId);
        if (lIdx >= 0) {
          layouts[lIdx] = bundle.layout;
        } else {
          layouts.push(bundle.layout);
        }
        window.__TEST_EMIT_BUS__({
          topic: 'hub.widget.updated',
          source: 'mcp:canvas_deliver',
          ts: Date.now(),
          payload: {
            widgetId,
            artifactId: bundle.package.manifest.artifact?.artifactId ?? widgetId,
            kind: bundle.package.manifest.artifact?.kind ?? 'markdown',
            version,
            sourceSessionId: bundle.package.manifest.artifact?.sourceSessionId ?? null,
            canvasId: targetCanvasId,
            updated,
          },
        });
        window.__TEST_EMIT_BUS__({
          topic: 'hub.layout.updated',
          source: 'mcp:canvas_deliver',
          ts: Date.now(),
          payload: {
            canvasId: targetCanvasId,
            items: [bundle.layout],
          },
        });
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
            case 'switch_canvas':
              db.settings.activeCanvasId = payload.canvasId;
              return db.settings;
            case 'list_widgets_with_state': {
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
                sessionId: 'acp-drawer',
                canvasId: db.settings.activeCanvasId,
                title: 'Claude · pulse-hub',
                engine: 'claude',
                command: null,
                args: [],
                cwd: '/tmp/workspace/pulse-hub',
                remoteSessionId: null,
                model: 'claude-sonnet-4-5',
                systemPrompt: null,
                parentSessionId: null,
                archived: false,
                x: 0,
                y: 0,
                w: 420,
                h: 340,
                visible: false,
                zIndex: 0,
                pinned: false,
                status: 'idle',
                lastError: null,
                modelId: 'claude-sonnet-4-5',
                availableModels: [],
                modelSwitchSupported: true,
                permissionMode: 'ask',
                timeline: [],
                archivedAt: null,
                createdAt: 1000,
                updatedAt: 1000,
              };
            case 'acp_get_session_snapshot':
              return {
                sessionId: payload.sessionId,
                status: 'idle',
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

function makeBaseDb(overrides: {
  activeCanvasId?: string;
  locale?: 'zh-CN' | 'en-US';
  preexistingOffscreenArtifact?: boolean;
} = {}) {
  const activeCanvasId = overrides.activeCanvasId ?? 'default';
  const existingArtifact = overrides.preexistingOffscreenArtifact
    ? makeArtifactBundleJson({
        slug: 'preexisting-note',
        title: '历史已有产物',
        canvasId: activeCanvasId,
        x: 2480,
        y: 120,
      })
    : null;

  const widgets: Array<Record<string, unknown>> = [
    {
      package: {
        manifest: {
          schemaVersion: '1.0',
          id: 'com.pulsehub.github-watcher',
          name: '研发流概览',
          version: '1.0.0',
          author: 'test',
          renderer: 'schema',
          topics: ['github.dev'],
          defaultSize: { w: 320, h: 180 },
          permissions: { network: [] },
          sources: [],
          actions: [],
        },
        viewJs: 'export function render() { return false; }',
      },
      state: {
        widgetId: 'com.pulsehub.github-watcher',
        state: {
          title: '研发流概览',
          subtitle: 'One-h/pulse-hub',
          metrics: [
            { label: '进行中 Issue', value: '1' },
            { label: '待评审 PR', value: '2' },
          ],
        },
        updatedAt: 1000,
      },
      config: null,
      layout: null,
      allowAiRead: true,
    },
  ];
  const layoutsByCanvas: Record<string, Array<Record<string, unknown>>> = {
    default: [
      {
        canvasId: 'default',
        widgetId: 'com.pulsehub.github-watcher',
        x: 60,
        y: 90,
        w: 320,
        h: 180,
        visible: true,
        zIndex: 1,
        pinned: false,
      },
    ],
    'github-dev-flow': [],
  };

  if (existingArtifact) {
    widgets.push({ ...existingArtifact, layout: null });
    layoutsByCanvas[activeCanvasId].push(existingArtifact.layout);
  }

  return {
    canvases: [
      { id: 'default', name: '默认画布', sortOrder: 0 },
      { id: 'github-dev-flow', name: 'GitHub 研发流', sortOrder: 1 },
    ],
    settings: {
      activeCanvasId,
      locale: overrides.locale ?? 'zh-CN',
      alwaysOnTop: false,
      framelessGlass: false,
      closeToTray: true,
      globalHotkey: 'CommandOrControl+Shift+Space',
      globalHotkeyEnabled: true,
      defaultAcpPermissionMode: 'ask',
      autoDeliverCanvasArtifacts: true,
      maxConcurrentAcpSessions: 4,
      autoResumeAcpSessionsOnRestart: true,
      maxActiveHtmlSandboxes: 4,
      edgeSummon: {
        left: { enabled: false, hotkey: '', canvasId: 'default', sizePercent: 40, autoHideOnBlur: true, autoAdaptLayout: true },
        right: { enabled: false, hotkey: '', canvasId: 'default', sizePercent: 40, autoHideOnBlur: true, autoAdaptLayout: true },
        top: { enabled: false, hotkey: '', canvasId: 'default', sizePercent: 35, autoHideOnBlur: true, autoAdaptLayout: true },
        bottom: { enabled: false, hotkey: '', canvasId: 'default', sizePercent: 35, autoHideOnBlur: true, autoAdaptLayout: true },
      },
    },
    viewports: {
      default: { offsetX: 0, offsetY: 0, scale: 1 },
      'github-dev-flow': { offsetX: 0, offsetY: 0, scale: 1 },
    },
    widgets,
    layoutsByCanvas,
    acpSessions: [
      {
        sessionId: 'acp-dev-1',
        canvasId: 'default',
        title: 'Claude · pulse-hub',
        engine: 'claude',
        command: null,
        args: [],
        cwd: '/tmp/workspace/pulse-hub',
        remoteSessionId: null,
        model: 'claude-sonnet-4-5',
        systemPrompt: null,
        parentSessionId: null,
        archived: false,
        x: 420,
        y: 90,
        w: 440,
        h: 340,
        visible: true,
        zIndex: 2,
        pinned: false,
        status: 'running',
        lastError: null,
        modelId: 'claude-sonnet-4-5',
        availableModels: [],
        modelSwitchSupported: true,
        permissionMode: 'ask',
        timeline: [],
        archivedAt: null,
        createdAt: 1000,
        updatedAt: 1000,
      },
    ],
  };
}

describe('L3: Issue #223 Offscreen Delivered Artifact Locate Toast Browser E2E', () => {
  browserIt(
    'shows locate toast for offscreen new artifact, ignores bootstrap/graph-patch/v2 updates, and centers + highlights on click',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        const db = makeBaseDb({
          activeCanvasId: 'default',
          locale: 'zh-CN',
          preexistingOffscreenArtifact: true,
        });

        await withHeadlessPage(
          async (page) => {
            await page.cdp.send('Page.addScriptToEvaluateOnNewDocument', {
              source: buildMockTauriInitScript(db),
            });
            await page.navigate(baseUrl);
            // Wait for bootstrap hydration & WebSocket attachment
            await page.waitFor(
              `Boolean(document.querySelector('.widget-frame[data-widget-id="com.pulsehub.github-watcher"]'))`,
              12_000,
            );
            await page.waitFor(
              'Boolean(window.__TEST_WS_INSTANCES__ && window.__TEST_WS_INSTANCES__.length > 0)',
              8_000,
            );
            await sleep(250);

            // 1. Pre-existing offscreen artifact from bootstrap MUST NOT trigger locate toast
            const bootstrapToastCount = await page.evalJson<number>(
              `document.querySelectorAll('[data-testid="offscreen-artifact-toast"]').length`,
            );
            expect(bootstrapToastCount).toBe(0);

            // 2. Deliver a brand-new offscreen Living Graph artifact (x: 1660, y: 80 outside 1180x760 viewport)
            const offscreenGraph = makeArtifactBundleJson({
              slug: 'issue-223-graph',
              title: '架构改造过程图谱',
              canvasId: 'default',
              x: 1660,
              y: 80,
              w: 520,
              h: 360,
              kind: 'graph',
              version: 1,
            });
            await page.evalJson(
              `(() => { window.__TEST_DELIVER_ARTIFACT__(${JSON.stringify(offscreenGraph)}); return true; })()`,
            );

            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="offscreen-artifact-toast"]'))`,
              6_000,
            );
            const toastInfo = await page.evalJson<{ message: string; btnLabel: string; count: number }>(`(() => {
              const toast = document.querySelector('[data-testid="offscreen-artifact-toast"]');
              const msg = toast?.querySelector('.hud-toast-message')?.textContent?.trim() ?? '';
              const btn = toast?.querySelector('[data-testid="offscreen-artifact-locate-btn"]')?.textContent?.trim() ?? '';
              return {
                message: msg,
                btnLabel: btn,
                count: document.querySelectorAll('.hud-toast').length,
              };
            })()`);
            expect(toastInfo.count).toBe(1);
            expect(toastInfo.message).toBe('已产出《架构改造过程图谱》');
            expect(toastInfo.btnLabel).toBe('定位');

            await maybeCaptureScreenshot(page, 'issue-223-offscreen-toast.png');

            // 3. Click "定位" -> toast auto-dismisses, viewport smoothly centers card, card outline highlights
            await page.evalJson(
              `(() => { document.querySelector('[data-testid="offscreen-artifact-locate-btn"]')?.click(); return true; })()`,
            );

            await page.waitFor(
              `document.querySelector('[data-testid="offscreen-artifact-toast"]') === null`,
              3_000,
            );
            // Wait for 250ms viewport transition to settle while 2200ms locate highlight is active
            await sleep(360);

            const locatedCheck = await page.evalJson<{
              highlighted: string | null;
              hasHighlightClass: boolean;
              rect: { left: number; top: number; right: number; bottom: number; width: number; height: number };
              winW: number;
              winH: number;
            }>(`(() => {
              const card = document.querySelector('.widget-frame[data-widget-id="com.pulsehub.artifact.issue-223-graph"]');
              const r = card?.getBoundingClientRect();
              return {
                highlighted: card?.getAttribute('data-locate-highlighted') ?? null,
                hasHighlightClass: Boolean(card?.classList.contains('widget-frame-locate-highlight')),
                rect: r ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height } : { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
                winW: window.innerWidth,
                winH: window.innerHeight,
              };
            })()`);
            expect(locatedCheck.highlighted).toBe('true');
            expect(locatedCheck.hasHighlightClass).toBe(true);
            expect(locatedCheck.rect.width).toBeGreaterThan(200);
            expect(locatedCheck.rect.left).toBeGreaterThan(20);
            expect(locatedCheck.rect.right).toBeLessThan(locatedCheck.winW - 20);
            expect(locatedCheck.rect.top).toBeGreaterThan(40);
            expect(locatedCheck.rect.bottom).toBeLessThan(locatedCheck.winH - 20);

            await maybeCaptureScreenshot(page, 'issue-223-located-centered-highlight.png');

            // 4. Subsequent canvas_graph_patch AND in-place v2 upgrade MUST NOT re-open locate toast
            await page.evalJson(`(() => {
              window.__TEST_EMIT_BUS__({
                topic: 'hub.graph.patched',
                source: 'mcp:canvas_graph_patch',
                ts: Date.now(),
                payload: {
                  action: 'patched',
                  widgetId: 'com.pulsehub.artifact.issue-223-graph',
                  state: { title: '架构改造过程图谱', summary: '已推进至步骤 3' },
                },
              });
              const v2 = ${JSON.stringify({
                ...offscreenGraph,
                package: {
                  ...offscreenGraph.package,
                  manifest: {
                    ...offscreenGraph.package.manifest,
                    version: '0.2.0',
                    artifact: { ...offscreenGraph.package.manifest.artifact, version: 2 },
                  },
                },
              })};
              window.__TEST_DELIVER_ARTIFACT__(v2, { updated: true });
              return true;
            })()`);
            await sleep(300);
            const spamToastCount = await page.evalJson<number>(
              `document.querySelectorAll('[data-testid="offscreen-artifact-toast"]').length`,
            );
            expect(spamToastCount).toBe(0);

            // Highlight clears automatically after ARTIFACT_LOCATE_HIGHLIGHT_MS (~2200ms)
            await page.waitFor(
              `document.querySelector('.widget-frame[data-widget-id="com.pulsehub.artifact.issue-223-graph"]')?.getAttribute('data-locate-highlighted') === null`,
              4_000,
            );

            expect(page.errors).toEqual([]);
          },
          {
            viewport: { width: 1180, height: 760 },
          },
        );
      });
    },
    60_000,
  );

  browserIt(
    'stays silent when new artifact is already visible in viewport, and supports cross-canvas locate + burst coalescing',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        const db = makeBaseDb({
          activeCanvasId: 'default',
          locale: 'zh-CN',
        });

        await withHeadlessPage(
          async (page) => {
            await page.cdp.send('Page.addScriptToEvaluateOnNewDocument', {
              source: buildMockTauriInitScript(db),
            });
            await page.navigate(baseUrl);
            await page.waitFor(
              `Boolean(document.querySelector('.widget-frame[data-widget-id="com.pulsehub.github-watcher"]'))`,
              12_000,
            );
            await page.waitFor(
              'Boolean(window.__TEST_WS_INSTANCES__ && window.__TEST_WS_INSTANCES__.length > 0)',
              8_000,
            );
            await sleep(200);

            // 1. In-viewport new artifact (x: 420, y: 120) -> MUST NOT show locate toast
            const inViewArtifact = makeArtifactBundleJson({
              slug: 'in-view-summary',
              title: '视口内摘要卡',
              canvasId: 'default',
              x: 420,
              y: 120,
              w: 360,
              h: 220,
            });
            await page.evalJson(
              `(() => { window.__TEST_DELIVER_ARTIFACT__(${JSON.stringify(inViewArtifact)}); return true; })()`,
            );
            await page.waitFor(
              `Boolean(document.querySelector('.widget-frame[data-widget-id="com.pulsehub.artifact.in-view-summary"]'))`,
              6_000,
            );
            await sleep(220);
            const inViewToastCount = await page.evalJson<number>(
              `document.querySelectorAll('[data-testid="offscreen-artifact-toast"]').length`,
            );
            expect(inViewToastCount).toBe(0);

            // 2. Deliver a brand-new artifact onto another canvas ("github-dev-flow")
            const crossCanvasFirst = makeArtifactBundleJson({
              slug: 'cross-canvas-plan',
              title: '跨画布实施报告',
              canvasId: 'github-dev-flow',
              x: 1520,
              y: 140,
              w: 480,
              h: 320,
              kind: 'markdown',
            });
            await page.evalJson(
              `(() => { window.__TEST_DELIVER_ARTIFACT__(${JSON.stringify(crossCanvasFirst)}); return true; })()`,
            );
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="offscreen-artifact-toast"]'))`,
              6_000,
            );
            const crossMsg = await page.evalJson<string>(
              `document.querySelector('[data-testid="offscreen-artifact-toast"] .hud-toast-message')?.textContent?.trim() ?? ''`,
            );
            expect(crossMsg).toBe('已在「GitHub 研发流」产出《跨画布实施报告》');

            // 3. Deliver a second offscreen artifact immediately to verify burst coalescing without stacking
            const crossCanvasSecond = makeArtifactBundleJson({
              slug: 'cross-canvas-pr-summary',
              title: '验收清单卡片',
              canvasId: 'github-dev-flow',
              x: 1620,
              y: 520,
              w: 480,
              h: 300,
              kind: 'markdown',
            });
            await page.evalJson(
              `(() => { window.__TEST_DELIVER_ARTIFACT__(${JSON.stringify(crossCanvasSecond)}); return true; })()`,
            );
            await page.waitFor(
              `(document.querySelector('[data-testid="offscreen-artifact-toast"] .hud-toast-message')?.textContent ?? '').includes('等 2 张卡片')`,
              6_000,
            );
            const burstToastCount = await page.evalJson<number>(
              `document.querySelectorAll('.hud-toast').length`,
            );
            expect(burstToastCount).toBe(1);

            // 4. Click "定位" -> switches canvas to github-dev-flow, hydrates, centers on latest artifact, and highlights it
            await page.evalJson(
              `(() => { document.querySelector('[data-testid="offscreen-artifact-locate-btn"]')?.click(); return true; })()`,
            );
            await page.waitFor(
              `Boolean(document.querySelector('.widget-frame[data-widget-id="com.pulsehub.artifact.cross-canvas-pr-summary"]'))`,
              8_000,
            );
            await sleep(360);

            const crossLocated = await page.evalJson<{
              activeCanvasName: string;
              toastCount: number;
              highlighted: string | null;
              rect: { left: number; top: number; right: number; bottom: number; width: number };
              winW: number;
              winH: number;
            }>(`(() => {
              const activeTab = document.querySelector('[role="tab"].canvas-tab-btn[aria-selected="true"]');
              const card = document.querySelector('.widget-frame[data-widget-id="com.pulsehub.artifact.cross-canvas-pr-summary"]');
              const r = card?.getBoundingClientRect();
              return {
                activeCanvasName: activeTab?.textContent?.trim() ?? '',
                toastCount: document.querySelectorAll('.hud-toast').length,
                highlighted: card?.getAttribute('data-locate-highlighted') ?? null,
                rect: r ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width } : { left: 0, top: 0, right: 0, bottom: 0, width: 0 },
                winW: window.innerWidth,
                winH: window.innerHeight,
              };
            })()`);

            expect(crossLocated.activeCanvasName).toContain('GitHub 研发流');
            expect(crossLocated.toastCount).toBe(0);
            expect(crossLocated.highlighted).toBe('true');
            expect(crossLocated.rect.width).toBeGreaterThan(200);
            expect(crossLocated.rect.left).toBeGreaterThan(20);
            expect(crossLocated.rect.right).toBeLessThan(crossLocated.winW - 20);
            expect(crossLocated.rect.top).toBeGreaterThan(40);
            expect(crossLocated.rect.bottom).toBeLessThan(crossLocated.winH - 20);

            await maybeCaptureScreenshot(page, 'issue-223-cross-canvas-located.png');

            expect(page.errors).toEqual([]);
          },
          {
            viewport: { width: 1180, height: 760 },
          },
        );
      });
    },
    60_000,
  );
});
