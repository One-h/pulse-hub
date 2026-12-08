import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import {
  withHeadlessPage,
  withViteTestServer,
  type HeadlessPageSession,
} from '../helpers/headlessChrome';

const EVIDENCE_DIR = resolve(process.cwd(), 'test-results');
const CAPTURE_EVIDENCE = process.env.CAPTURE_ISSUE_219_EVIDENCE === '1';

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

interface CanvasVisibilitySnapshot {
  stageTransform: string;
  winW: number;
  winH: number;
  activeCanvasName: string;
  stageAcps: Array<{
    id: string;
    x: number;
    y: number;
    left: number;
    top: number;
    right: number;
    bottom: number;
  }>;
  stageWidgets: Array<{
    id: string;
    x: number;
    y: number;
    left: number;
    top: number;
    right: number;
    bottom: number;
  }>;
  pinnedCount: number;
}

function parseTransform(transform: string): { x: number; y: number; scale: number } {
  const m = /translate3d\(([-\d.]+)px,\s*([-\d.]+)px,\s*0px\)\s*scale\(([-\d.]+)\)/.exec(transform);
  if (!m) {
    throw new Error(`Unexpected stage transform: ${transform}`);
  }
  return { x: Number(m[1]), y: Number(m[2]), scale: Number(m[3]) };
}

async function readCanvasSnapshot(page: HeadlessPageSession): Promise<CanvasVisibilitySnapshot> {
  return page.evalJson<CanvasVisibilitySnapshot>(`(() => {
    const stage = document.querySelector('.hybrid-canvas-stage');
    const activeTab = document.querySelector('[role="tab"].canvas-tab-btn[aria-selected="true"]');
    const stageAcps = Array.from(
      document.querySelectorAll('.hybrid-canvas-stage .acp-session-card[data-session-id]'),
    ).map((el) => {
      const r = el.getBoundingClientRect();
      return {
        id: el.getAttribute('data-session-id') || '',
        x: parseFloat(el.style.left || '0'),
        y: parseFloat(el.style.top || '0'),
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
      };
    });
    const stageWidgets = Array.from(
      document.querySelectorAll('.hybrid-canvas-stage .widget-frame[data-widget-id]'),
    ).map((el) => {
      const r = el.getBoundingClientRect();
      return {
        id: el.getAttribute('data-widget-id') || '',
        x: parseFloat(el.style.left || '0'),
        y: parseFloat(el.style.top || '0'),
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
      };
    });
    const pinnedCount = document.querySelectorAll('.pinned-cards-layer .widget-frame, .pinned-cards-layer .acp-session-card').length;
    return {
      stageTransform: stage?.style.transform ?? '',
      winW: window.innerWidth,
      winH: window.innerHeight,
      activeCanvasName: activeTab?.textContent?.trim() ?? '',
      stageAcps,
      stageWidgets,
      pinnedCount,
    };
  })()`);
}

function buildMockTauriScript(options: {
  storageKey: string;
  initialState: Record<string, unknown>;
  viewportDelayMs?: number;
  desktopDelayMs?: number;
  acpDelayMs?: number;
}): string {
  const {
    storageKey,
    initialState,
    viewportDelayMs = 45,
    desktopDelayMs = 10,
    acpDelayMs = 35,
  } = options;
  return `
    (() => {
      const STORAGE_KEY = ${JSON.stringify(storageKey)};
      const SEED = ${JSON.stringify(initialState)};
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const readDb = () => {
        try {
          const raw = window.localStorage.getItem(STORAGE_KEY);
          if (raw) return JSON.parse(raw);
        } catch {}
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(SEED));
        return JSON.parse(JSON.stringify(SEED));
      };
      const writeDb = (db) => {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
      };
      window.__MOCK_TAURI_CALLS__ = [];
      window.WebSocket = class MockWebSocket {
        readyState = 1;
        onmessage = null;
        close() { this.readyState = 3; }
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
          window.__MOCK_TAURI_CALLS__.push({ cmd, payload });
          const db = readDb();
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
              await sleep(${viewportDelayMs});
              return db.viewports;
            case 'save_canvas_viewport': {
              const cid = payload.canvasId;
              db.viewports[cid] = payload.viewport;
              writeDb(db);
              return payload.viewport;
            }
            case 'get_desktop_state':
              await sleep(${desktopDelayMs});
              return {
                settings: db.settings,
                hotkeyRegistered: true,
                hotkeyError: null,
                edgeHotkeys: null,
                activeEdge: null,
                windowHidden: false,
              };
            case 'switch_canvas': {
              db.settings.activeCanvasId = payload.canvasId;
              writeDb(db);
              return db.settings;
            }
            case 'list_widgets_with_state': {
              const cid = payload?.canvasId ?? db.settings.activeCanvasId;
              return (db.widgetsByCanvas[cid] ?? []);
            }
            case 'acp_list_sessions':
              await sleep(${acpDelayMs});
              return db.acpSessions;
            case 'acp_default_cwd':
              return '/tmp/workspace/pulse-hub';
            case 'acp_get_drawer_session':
              return {
                sessionId: 'acp-drawer',
                canvasId: payload?.args?.canvasId ?? db.settings.activeCanvasId,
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
            case 'acp_update_session_layout': {
              const args = payload.args;
              const idx = db.acpSessions.findIndex((s) => s.sessionId === args.sessionId);
              if (idx >= 0) {
                db.acpSessions[idx] = {
                  ...db.acpSessions[idx],
                  canvasId: args.canvasId || db.acpSessions[idx].canvasId,
                  x: args.x,
                  y: args.y,
                  w: args.w,
                  h: args.h,
                  visible: args.visible ?? true,
                  zIndex: args.zIndex ?? db.acpSessions[idx].zIndex,
                  pinned: Boolean(args.pinned),
                  updatedAt: Date.now(),
                };
                writeDb(db);
                return true;
              }
              return false;
            }
            case 'get_notification_settings':
              return { muted: false, autoRoutingPaused: false, quietHoursEnabled: false, quietHoursStart: '22:00', quietHoursEnd: '08:00' };
            case 'list_hitl_cards':
              return { pendingAsks: [], ephemeralCards: [], pendingAskCount: 0, totalCount: 0 };
            case 'acp_detect_agents':
              return [
                { id: 'claude', label: 'Claude Code', command: 'claude-agent-acp', args: [], installed: true },
                { id: 'codex', label: 'Codex', command: 'codex-acp', args: [], installed: true },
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

function makeBaseMockTauriDb(overrides: {
  activeCanvasId?: string;
  viewports?: Record<string, { offsetX: number; offsetY: number; scale: number }>;
  acpSessions: Array<Record<string, unknown>>;
}) {
  const activeCanvasId = overrides.activeCanvasId ?? 'github-dev-flow';
  return {
    canvases: [
      { id: 'default', name: '默认画布', sortOrder: 0 },
      { id: 'github-dev-flow', name: 'GitHub 研发流', sortOrder: 1 },
    ],
    settings: {
      activeCanvasId,
      locale: 'zh-CN',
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
    viewports: overrides.viewports ?? {},
    widgetsByCanvas: {
      default: [],
      'github-dev-flow': [
        {
          package: {
            manifest: {
              schemaVersion: '1.0',
              id: 'com.pulsehub.github-watcher',
              name: 'GitHub 研发流监控',
              version: '1.0.0',
              author: 'test',
              renderer: 'schema',
              topics: ['github.dev'],
              defaultSize: { w: 320, h: 180 },
              permissions: { network: [] },
              sources: [],
              actions: [],
            },
            viewJs: 'export function render() { return { title: "GitHub 研发流", metrics: [{ label: "Open Issues", value: "3" }] }; }',
          },
          state: {
            widgetId: 'com.pulsehub.github-watcher',
            state: {
              title: 'GitHub 研发流',
              subtitle: 'One-h/pulse-hub',
              metrics: [{ label: 'Open PRs', value: '2' }],
            },
            updatedAt: 1000,
          },
          config: null,
          layout: {
            canvasId: 'github-dev-flow',
            widgetId: 'com.pulsehub.github-watcher',
            x: 60,
            y: 80,
            w: 320,
            h: 180,
            visible: true,
            zIndex: 1,
            pinned: false,
          },
          allowAiRead: true,
        },
        {
          package: {
            manifest: {
              schemaVersion: '1.0',
              id: 'com.pulsehub.pinned-note',
              name: '置顶待办',
              version: '1.0.0',
              author: 'test',
              renderer: 'schema',
              topics: [],
              defaultSize: { w: 260, h: 140 },
              permissions: { network: [] },
              sources: [],
              actions: [],
            },
            viewJs: 'export function render() { return { title: "置顶待办" }; }',
          },
          state: {
            widgetId: 'com.pulsehub.pinned-note',
            state: { title: '置顶待办', subtitle: 'Pinned card' },
            updatedAt: 1000,
          },
          config: null,
          layout: {
            canvasId: 'github-dev-flow',
            widgetId: 'com.pulsehub.pinned-note',
            x: 24,
            y: 80,
            w: 260,
            h: 140,
            visible: true,
            zIndex: 10,
            pinned: true,
          },
          allowAiRead: true,
        },
      ],
    },
    acpSessions: overrides.acpSessions,
  };
}

function makeAcpRecordJson(id: string, overrides: Record<string, unknown> = {}) {
  return {
    sessionId: id,
    canvasId: 'github-dev-flow',
    title: `Claude · ${id}`,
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
    y: 100,
    w: 420,
    h: 340,
    visible: true,
    zIndex: 3,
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
    ...overrides,
  };
}

describe('L3: Issue #219 ACP Restart Visibility & Drag Persistence Browser E2E', () => {
  browserIt(
    'restores non-default canvas with offscreen y=1120 ACP cards automatically framed into view on Tauri startup (eliminating viewport/ACP race)',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            const db = makeBaseMockTauriDb({
              activeCanvasId: 'github-dev-flow',
              // Simulate a drifted saved viewport + ACP cards parked at y=1120
              viewports: {
                'github-dev-flow': { offsetX: 0, offsetY: 0, scale: 1 },
              },
              acpSessions: [
                makeAcpRecordJson('acp-worker-deep-1', {
                  title: 'Issue #219 Coordinator',
                  x: 120,
                  y: 1120,
                  w: 420,
                  h: 340,
                }),
                makeAcpRecordJson('acp-worker-deep-2', {
                  title: 'PR Reviewer',
                  engine: 'codex',
                  x: 580,
                  y: 1120,
                  w: 420,
                  h: 340,
                  zIndex: 4,
                }),
              ],
            });

            await page.cdp.send('Page.addScriptToEvaluateOnNewDocument', {
              source: buildMockTauriScript({
                storageKey: 'issue-219-mock-db-offscreen',
                initialState: db,
                viewportDelayMs: 60,
                desktopDelayMs: 10,
                acpDelayMs: 40,
              }),
            });

            await page.navigate(baseUrl, { waitAfterLoadMs: 300 });
            await page.waitFor(
              `(() => {
                const calls = window.__MOCK_TAURI_CALLS__ || [];
                const bootstrapped = calls.some((c) => c.cmd === 'acp_detect_agents');
                const acps = document.querySelectorAll('.hybrid-canvas-stage .acp-session-card[data-session-id]');
                return bootstrapped && acps.length === 2;
              })()`,
              12_000,
            );
            await new Promise((r) => setTimeout(r, 150));

            const snap = await readCanvasSnapshot(page);
            expect(snap.activeCanvasName).toContain('GitHub 研发流');
            expect(snap.stageAcps.map((c) => c.id).sort()).toEqual([
              'acp-worker-deep-1',
              'acp-worker-deep-2',
            ]);
            expect(snap.pinnedCount).toBe(1);

            // Both offscreen y=1120 ACP cards must be visibly framed inside the window without clicking Auto Layout!
            for (const card of snap.stageAcps) {
              expect(card.left).toBeGreaterThanOrEqual(0);
              expect(card.top).toBeGreaterThanOrEqual(40);
              expect(card.right).toBeLessThanOrEqual(snap.winW);
              expect(card.bottom).toBeLessThanOrEqual(snap.winH);
            }

            // Confirm bootstrap ordered list_canvas_viewports before get_desktop_state and synced drawer to github-dev-flow
            const callSummary = await page.evalJson<{
              viewportIdx: number;
              desktopIdx: number;
              drawerCanvasId: string | null;
            }>(`(() => {
              const calls = window.__MOCK_TAURI_CALLS__ || [];
              const viewportIdx = calls.findIndex((c) => c.cmd === 'list_canvas_viewports');
              const desktopIdx = calls.findIndex((c) => c.cmd === 'get_desktop_state');
              const drawerCall = calls.find((c) => c.cmd === 'acp_get_drawer_session');
              return {
                viewportIdx,
                desktopIdx,
                drawerCanvasId: drawerCall?.payload?.args?.canvasId ?? null,
              };
            })()`);

            expect(callSummary.viewportIdx).toBeGreaterThanOrEqual(0);
            expect(callSummary.desktopIdx).toBeGreaterThan(callSummary.viewportIdx);
            expect(callSummary.drawerCanvasId).toBe('github-dev-flow');

            await maybeCaptureScreenshot(page, 'issue-219-offscreen-auto-recovery.png');
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 800, deviceScaleFactor: 1 } },
        );
      });
    },
    45000,
  );

  browserIt(
    'strictly preserves saved viewport when ACP cards are already visible and persists dragged ACP coordinates across reload',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            const savedVp = { offsetX: -80, offsetY: -20, scale: 0.92 };
            const db = makeBaseMockTauriDb({
              activeCanvasId: 'github-dev-flow',
              viewports: {
                'github-dev-flow': savedVp,
              },
              acpSessions: [
                makeAcpRecordJson('acp-in-view', {
                  title: 'Active ACP Session',
                  x: 420,
                  y: 100,
                  w: 420,
                  h: 340,
                }),
              ],
            });

            await page.cdp.send('Page.addScriptToEvaluateOnNewDocument', {
              source: buildMockTauriScript({
                storageKey: 'issue-219-mock-db-preserve-drag',
                initialState: db,
                viewportDelayMs: 50,
                desktopDelayMs: 10,
                acpDelayMs: 30,
              }),
            });

            await page.navigate(baseUrl, { waitAfterLoadMs: 300 });
            await page.waitFor(
              `(() => {
                const calls = window.__MOCK_TAURI_CALLS__ || [];
                const bootstrapped = calls.some((c) => c.cmd === 'acp_detect_agents');
                const acps = document.querySelectorAll('.hybrid-canvas-stage .acp-session-card[data-session-id]');
                return bootstrapped && acps.length === 1;
              })()`,
              12_000,
            );
            await new Promise((r) => setTimeout(r, 150));

            const beforeDrag = await readCanvasSnapshot(page);
            expect(beforeDrag.activeCanvasName).toContain('GitHub 研发流');
            expect(beforeDrag.stageAcps).toHaveLength(1);
            expect(beforeDrag.stageAcps[0].id).toBe('acp-in-view');

            // Saved viewport must be strictly preserved because acp-in-view is already visible!
            const restoredT = parseTransform(beforeDrag.stageTransform);
            expect(restoredT.x).toBeCloseTo(savedVp.offsetX, 1);
            expect(restoredT.y).toBeCloseTo(savedVp.offsetY, 1);
            expect(restoredT.scale).toBeCloseTo(savedVp.scale, 2);

            await maybeCaptureScreenshot(page, 'issue-219-preserved-viewport.png');

            // Drag the ACP card header to a new coordinate and verify acp_update_session_layout IPC persisted it
            const dragHandle = await page.evalJson<{ x: number; y: number }>(`(() => {
              const header = document.querySelector('.acp-session-card[data-session-id="acp-in-view"] .acp-card-header');
              const r = header.getBoundingClientRect();
              return { x: r.left + r.width * 0.4, y: r.top + r.height * 0.5 };
            })()`);

            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mousePressed',
              x: dragHandle.x,
              y: dragHandle.y,
              button: 'left',
              clickCount: 1,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: dragHandle.x + 140,
              y: dragHandle.y + 92,
              button: 'left',
              buttons: 1,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              x: dragHandle.x + 140,
              y: dragHandle.y + 92,
              button: 'left',
              clickCount: 1,
            });

            await new Promise((r) => setTimeout(r, 200));

            const afterDrag = await readCanvasSnapshot(page);
            expect(afterDrag.stageAcps[0].x).toBeGreaterThan(beforeDrag.stageAcps[0].x + 100);
            expect(afterDrag.stageAcps[0].y).toBeGreaterThan(beforeDrag.stageAcps[0].y + 60);

            const layoutUpdateCalls = await page.evalJson<number>(`(() => {
              return (window.__MOCK_TAURI_CALLS__ || []).filter((c) => c.cmd === 'acp_update_session_layout').length;
            })()`);
            expect(layoutUpdateCalls).toBeGreaterThanOrEqual(1);

            // Simulate full app reload (re-navigating keeps persisted mock SQLite state in localStorage)
            await page.navigate(baseUrl, { waitAfterLoadMs: 300 });
            await page.waitFor(
              `(() => {
                const calls = window.__MOCK_TAURI_CALLS__ || [];
                const bootstrapped = calls.some((c) => c.cmd === 'acp_detect_agents');
                const acps = document.querySelectorAll('.hybrid-canvas-stage .acp-session-card[data-session-id]');
                return bootstrapped && acps.length === 1;
              })()`,
              12_000,
            );
            await new Promise((r) => setTimeout(r, 150));

            const afterReload = await readCanvasSnapshot(page);
            expect(afterReload.activeCanvasName).toContain('GitHub 研发流');
            expect(afterReload.stageAcps).toHaveLength(1);
            expect(afterReload.stageAcps[0].x).toBe(afterDrag.stageAcps[0].x);
            expect(afterReload.stageAcps[0].y).toBe(afterDrag.stageAcps[0].y);

            const reloadedT = parseTransform(afterReload.stageTransform);
            expect(reloadedT.x).toBeCloseTo(savedVp.offsetX, 1);
            expect(reloadedT.y).toBeCloseTo(savedVp.offsetY, 1);
            expect(reloadedT.scale).toBeCloseTo(savedVp.scale, 2);

            await maybeCaptureScreenshot(page, 'issue-219-drag-persist-reload.png');
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 800, deviceScaleFactor: 1 } },
        );
      });
    },
    45000,
  );

  browserIt(
    'automatically brings offscreen ACP cards into view when switching to another canvas with a drifted viewport',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            const db = makeBaseMockTauriDb({
              activeCanvasId: 'default',
              viewports: {
                default: { offsetX: 0, offsetY: 0, scale: 1 },
                'github-dev-flow': { offsetX: -3200, offsetY: -2400, scale: 1 },
              },
              acpSessions: [
                makeAcpRecordJson('acp-switch-target', {
                  canvasId: 'github-dev-flow',
                  title: 'Switched Canvas ACP',
                  x: 160,
                  y: 1120,
                  w: 420,
                  h: 340,
                }),
              ],
            });

            await page.cdp.send('Page.addScriptToEvaluateOnNewDocument', {
              source: buildMockTauriScript({
                storageKey: 'issue-219-mock-db-canvas-switch',
                initialState: db,
                viewportDelayMs: 30,
                desktopDelayMs: 10,
                acpDelayMs: 25,
              }),
            });

            await page.navigate(baseUrl, { waitAfterLoadMs: 300 });
            await page.waitFor(
              `(() => {
                const calls = window.__MOCK_TAURI_CALLS__ || [];
                const tabs = document.querySelectorAll('[role="tab"].canvas-tab-btn');
                return calls.some((c) => c.cmd === 'acp_detect_agents') && tabs.length >= 2;
              })()`,
              12_000,
            );

            // Switch to the second canvas tab ('GitHub 研发流')
            await page.evalJson(`(() => {
              const tabs = document.querySelectorAll('[role="tab"].canvas-tab-btn');
              tabs[1].click();
              return true;
            })()`);
            await page.waitFor(
              `document.querySelectorAll('.hybrid-canvas-stage .acp-session-card[data-session-id="acp-switch-target"]').length === 1`,
              10_000,
            );
            await new Promise((r) => setTimeout(r, 150));

            const switched = await readCanvasSnapshot(page);
            expect(switched.activeCanvasName).toContain('GitHub 研发流');
            expect(switched.stageAcps).toHaveLength(1);
            expect(switched.stageAcps[0].id).toBe('acp-switch-target');
            expect(switched.stageAcps[0].left).toBeGreaterThanOrEqual(0);
            expect(switched.stageAcps[0].top).toBeGreaterThanOrEqual(40);
            expect(switched.stageAcps[0].right).toBeLessThanOrEqual(switched.winW);
            expect(switched.stageAcps[0].bottom).toBeLessThanOrEqual(switched.winH);
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 800, deviceScaleFactor: 1 } },
        );
      });
    },
    45000,
  );
});
