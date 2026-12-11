import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const CAPTURE_SCREENSHOTS = process.env.CAPTURE_ISSUE_350_SCREENSHOTS === '1';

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

function buildDiagnosticExpression(widgetId: string): string {
  return `(() => {
    const card = document.querySelector('[data-widget-id="${widgetId}"]');
    const rich = card?.querySelector('[data-testid="rich-artifact-view"]');
    const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
    const modalRich = modal?.querySelector('[data-testid="rich-artifact-view"]');
    const activeRoot = modal ?? card;
    const fadedEls = Array.from(activeRoot?.querySelectorAll('[data-block-faded="true"]') ?? []);
    const activeEl = Array.from(activeRoot?.querySelectorAll('.schema-block-item') ?? []).find(
      (el) => el.getAttribute('data-block-faded') !== 'true',
    );
    const anims = activeRoot
      ? Array.from(activeRoot.querySelectorAll('svg *')).flatMap((el) =>
          typeof el.getAnimations === 'function'
            ? el.getAnimations().filter((a) => a.playState === 'running')
            : [],
        )
      : [];
    const scroller = modal?.querySelector('.rich-artifact-card-body');
    return {
      theme: document.documentElement.dataset.theme ?? null,
      navigatorLanguage: navigator.language,
      observerCards: document.querySelectorAll('[data-widget-id="${widgetId}"]').length,
      cardTitle: card?.querySelector('.schema-card-title')?.textContent?.trim() ?? '',
      cardHeaderTitle: card?.querySelector('.widget-bar-title')?.textContent?.trim() ?? '',
      surface: rich?.getAttribute('data-rich-surface') ?? null,
      fadedCount: fadedEls.length,
      activeFound: Boolean(activeEl),
      animsCount: anims.length,
      modalOpen: Boolean(modal),
      modalTitle: modal?.querySelector('.artifact-focus-title')?.textContent?.trim() ?? '',
      modalSurface: modalRich?.getAttribute('data-rich-surface') ?? null,
      totalSteps: modalRich?.getAttribute('data-rich-total-steps') ?? rich?.getAttribute('data-rich-total-steps') ?? null,
      currentStep: modalRich?.getAttribute('data-rich-step') ?? rich?.getAttribute('data-rich-step') ?? null,
      scrollerTop: scroller ? scroller.scrollTop : null,
      richHtmlSnippet: (modalRich ?? rich)?.outerHTML?.slice(0, 420) ?? null,
      invokeLog: Array.isArray(window.__TEST_INVOKE_LOG__) ? window.__TEST_INVOKE_LOG__.slice(-30) : [],
    };
  })()`;
}

async function waitForWithDiagnostics<T>(
  page: {
    errors: string[];
    waitFor<R>(expression: string, timeoutMs?: number, intervalMs?: number): Promise<R>;
    evalJson<R>(expression: string): Promise<R>;
  },
  label: string,
  widgetId: string,
  expression: string,
  timeoutMs = 15_000,
  intervalMs = 80,
): Promise<T> {
  try {
    return await page.waitFor<T>(expression, timeoutMs, intervalMs);
  } catch (err) {
    let domDiag: Record<string, unknown> = {};
    try {
      domDiag = await page.evalJson<Record<string, unknown>>(buildDiagnosticExpression(widgetId));
    } catch (diagErr) {
      domDiag = {
        diagEvalError: diagErr instanceof Error ? diagErr.message : String(diagErr),
      };
    }
    const payload = {
      ...domDiag,
      pageErrors: page.errors,
    };
    const baseMsg = err instanceof Error ? err.message : String(err);
    throw new Error(`[observer-single-whiteboard] ${label} failed: ${baseMsg}\nDiagnostics: ${JSON.stringify(payload)}`);
  }
}

function buildObserverSingleWhiteboardStates() {
  const sessionId = 'acp-350';
  const artifactId = `observer-${sessionId}`;
  const widgetId = `com.pulsehub.artifact.${artifactId}`;

  const round1Callout = (faded: boolean) => ({
    id: 'round1-callout',
    type: 'callout',
    tone: faded ? 'muted' : 'accent',
    ...(faded ? { faded: true } : {}),
    title: 'Round 1 · 初始排查假设',
    detail: '排查连接超时与高频重建 HTTP Client 的问题根源。',
  });

  const round1Sketch = (faded: boolean) => ({
    id: 'sketch-round1',
    type: 'sketch',
    title: '阶段一：请求超时链路定位',
    layout: 'stack',
    width: 600,
    ...(faded ? { faded: true } : {}),
    shapes: [
      {
        id: 'r1-req',
        kind: 'rect',
        text: '每次请求新建 Client（未复用连接池）',
        color: faded ? 'gray' : 'orange',
        fill: !faded,
        dashed: faded,
      },
      {
        id: 'r1-root',
        kind: 'ellipse',
        text: '根因：TCP 握手耗时占比 74%',
        color: faded ? 'gray' : 'blue',
        fill: !faded,
        dashed: faded,
      },
      {
        id: 'r1-arr',
        kind: 'arrow',
        from: 'r1-req',
        to: 'r1-root',
        label: '定位',
        color: faded ? 'gray' : 'blue',
      },
    ],
  });

  const round2Callout = (faded: boolean) => ({
    id: 'round2-callout',
    type: 'callout',
    tone: faded ? 'muted' : 'accent',
    ...(faded ? { faded: true } : {}),
    title: 'Round 2 · 连接池复用改造',
    detail: '收拢为单实例共享连接池（max_idle=16），P95 延迟从 210ms 降至 18ms。',
  });

  const round2Sketch = (withVerify: boolean, faded = false) => ({
    id: 'sketch-round2',
    type: 'sketch',
    title: '阶段二/三：连接池优化与终态验收',
    layout: 'stack',
    width: 600,
    ...(faded ? { faded: true } : {}),
    shapes: [
      {
        id: 'r2-old',
        kind: 'rect',
        columns: 2,
        text: '旧方案：每请求新建连接 (210ms)',
        color: 'gray',
        dashed: true,
      },
      {
        id: 'r2-new',
        kind: 'rect',
        columns: 2,
        text: '新方案：共享连接池复用 (18ms)',
        color: 'teal',
        fill: true,
      },
      ...(withVerify
        ? [
            {
              id: 'r3-final',
              kind: 'ellipse',
              text: '终态结论：并发压测 0 超时 · 单白板全程连续演进',
              color: 'green',
              fill: true,
              size: 13,
            },
            {
              id: 'r3-arr',
              kind: 'arrow',
              from: 'r2-new',
              to: 'r3-final',
              label: '验证通过',
              color: 'green',
            },
          ]
        : []),
    ],
  });

  const round3Checklist = {
    id: 'round3-checklist',
    type: 'checklist',
    label: 'Round 3 · 交付核对清单',
    items: [
      { id: 'c1', label: '唯一主白板 observer-acp-350 锁定（0 碎片卡）', checked: true, tone: 'success' },
      { id: 'c2', label: '旧轮次 faded: true 灰化留存 + 下方高亮最新段', checked: true, tone: 'success' },
    ],
  };

  const step1State = {
    title: 'Round 1：请求超时根因定位',
    subtitle: '一会话一主白板 · Turn 1',
    badge: '排查中',
    badgeTone: 'warning',
    surface: 'whiteboard',
    inkStyle: 'clean',
    blocks: [round1Callout(false), round1Sketch(false)],
  };

  const step2State = {
    title: 'Round 2：连接池复用与并发修复',
    subtitle: '一会话一主白板 · 旧段已灰化',
    badge: '修复中',
    badgeTone: 'accent',
    surface: 'whiteboard',
    inkStyle: 'clean',
    blocks: [round1Callout(true), round1Sketch(true), round2Callout(false), round2Sketch(false)],
  };

  const step3State = {
    title: 'Round 3：压测闭环与终态验收',
    subtitle: '一会话一主白板 · 跨轮分段演进',
    badge: '已闭环',
    badgeTone: 'success',
    surface: 'whiteboard',
    inkStyle: 'clean',
    blocks: [
      round1Callout(true),
      round1Sketch(true),
      round2Callout(true),
      round2Sketch(true),
      round3Checklist,
    ],
  };

  const step4State = {
    title: 'Round 4：灰度观察与指标确认',
    subtitle: '一会话一主白板 · 实时追加分段',
    badge: '稳定运行',
    badgeTone: 'success',
    surface: 'whiteboard',
    inkStyle: 'clean',
    blocks: [
      round1Callout(true),
      round1Sketch(true),
      round2Callout(true),
      round2Sketch(true, true),
      { ...round3Checklist, faded: true },
      {
        id: 'round4-callout',
        type: 'callout',
        tone: 'success',
        title: 'Round 4 · 灰度 100% 放量通过',
        detail: '连续 30 分钟 P95 保持 18ms，无新增错误。',
      },
    ],
  };

  return {
    sessionId,
    artifactId,
    widgetId,
    step1State,
    step2State,
    step3State,
    step4State,
  };
}

function buildMockTauriInitScript(themeId: 'obsidian' | 'paper') {
  const data = buildObserverSingleWhiteboardStates();
  const formalWidgetId = 'com.pulsehub.artifact.formal-arch-doc';

  const historySteps = [
    {
      seq: 1,
      ts: 1000,
      note: 'Round 1: 初始排查',
      addedBlockIds: ['round1-callout', 'sketch-round1'],
      addedShapeIds: ['r1-req', 'r1-root'],
      state: data.step1State,
    },
    {
      seq: 2,
      ts: 2000,
      note: 'Round 2: 灰化旧段并追加连接池方案',
      addedBlockIds: ['round2-callout', 'sketch-round2'],
      addedShapeIds: ['r2-old', 'r2-new'],
      state: data.step2State,
    },
    {
      seq: 3,
      ts: 3000,
      note: 'Round 3: 压测闭环与清单完成',
      addedBlockIds: ['round3-checklist'],
      addedShapeIds: ['r3-final'],
      state: data.step3State,
    },
  ];

  const initialDb = {
    settings: {
      alwaysOnTop: false,
      clickThrough: false,
      framelessGlass: false,
      closeToTray: true,
      activeCanvasId: 'default',
      locale: 'zh-CN',
      themeId,
      developerMode: false,
      autoDeliverCanvasArtifacts: true,
      defaultAcpPermissionMode: 'ask',
      maxConcurrentAcpSessions: 4,
      maxActiveHtmlSandboxes: 4,
    },
    canvases: [{ id: 'default', name: '默认画布', sortOrder: 0 }],
    viewports: { default: { x: 0, y: 0, zoom: 1 } },
    layoutsByCanvas: {
      default: [
        {
          canvasId: 'default',
          widgetId: data.widgetId,
          x: 60,
          y: 48,
          w: 660,
          h: 640,
          visible: true,
          zIndex: 3,
          pinned: false,
        },
        {
          canvasId: 'default',
          widgetId: formalWidgetId,
          x: 750,
          y: 48,
          w: 380,
          h: 320,
          visible: true,
          zIndex: 2,
          pinned: false,
        },
      ],
    },
    widgets: [
      {
        package: {
          manifest: {
            schemaVersion: '1.0',
            id: data.widgetId,
            name: data.step3State.title,
            version: '0.3.0',
            author: 'acp:canvas_deliver:observer',
            renderer: 'schema',
            defaultSize: { w: 660, h: 640 },
            topics: [],
            sources: [],
            resolvers: [],
            permissions: { network: [], commands: [] },
            configSchema: {},
            actions: [],
            notificationPresets: [],
            allowAiRead: true,
            defaultPinned: false,
            artifact: {
              kind: 'rich',
              sourceSessionId: data.sessionId,
              artifactId: data.artifactId,
              version: 3,
              liveStatus: 'static',
            },
          },
          logicJs: 'export function onEvent(_event, state) { return state; }',
          viewJs: 'export function render() { return false; }',
          viewHtml: null,
        },
        state: {
          widgetId: data.widgetId,
          state: data.step3State,
          updatedAt: 3000,
        },
        config: null,
        layout: null,
        allowAiRead: true,
      },
      {
        package: {
          manifest: {
            schemaVersion: '1.0',
            id: formalWidgetId,
            name: '正式架构文档',
            version: '0.1.0',
            author: 'acp:canvas_deliver',
            renderer: 'schema',
            defaultSize: { w: 380, h: 320 },
            topics: [],
            sources: [],
            resolvers: [],
            permissions: { network: [], commands: [] },
            configSchema: {},
            actions: [],
            notificationPresets: [],
            allowAiRead: true,
            defaultPinned: false,
            artifact: {
              kind: 'markdown',
              sourceSessionId: data.sessionId,
              artifactId: 'formal-arch-doc',
              version: 1,
              liveStatus: 'static',
            },
          },
          logicJs: 'export function onEvent(_event, state) { return state; }',
          viewJs: 'export function render() { return false; }',
          viewHtml: null,
        },
        state: {
          widgetId: formalWidgetId,
          state: {
            title: '正式架构文档',
            blocks: [{ type: 'markdown', content: '# 独立正式文档\n\n主会话独立交付产物不受限制。' }],
          },
          updatedAt: 2500,
        },
        config: null,
        layout: null,
        allowAiRead: true,
      },
    ],
    acpSessions: [
      {
        sessionId: data.sessionId,
        canvasId: 'default',
        title: 'Claude · Issue 350',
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
        y: 720,
        w: 420,
        h: 360,
        visible: true,
        zIndex: 1,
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
        createdAt: 1000,
        updatedAt: 3000,
      },
    ],
    historySteps,
  };

  return `
    (() => {
      try {
        localStorage.setItem('pulse-hub:theme-id', ${JSON.stringify(themeId)});
      } catch {}
      const db = ${JSON.stringify(initialDb)};
      window.__TEST_DB__ = db;
      window.__TEST_INVOKE_LOG__ = [];
      window.__TEST_WS_INSTANCES__ = [];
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
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
      window.__TAURI_INTERNALS__ = {
        transformCallback: (cb) => {
          const id = Math.floor(Math.random() * 1e9);
          window['__cb_' + id] = cb;
          return id;
        },
        invoke: async (cmd, payload) => {
          window.__TEST_INVOKE_LOG__.push(cmd);
          switch (cmd) {
            case 'get_runtime_info':
              return {
                baseUrl: 'http://127.0.0.1:4820',
                wsUrl: 'ws://127.0.0.1:4820/api/v1/ws',
                token: 'mock-token',
                mcpUrl: 'http://127.0.0.1:4820/mcp',
              };
            case 'list_secret_keys':
            case 'list_shared_resolvers':
            case 'get_recent_topic_events':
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
              const cid = payload?.canvasId ?? db.settings.activeCanvasId;
              const layouts = db.layoutsByCanvas[cid] ?? [];
              return db.widgets.map((w) => ({
                ...w,
                layout: layouts.find((l) => l.widgetId === w.package.manifest.id) ?? null,
              }));
            }
            case 'artifact_rich_history_meta': {
              const aid = payload?.args?.artifactId;
              if (aid !== ${JSON.stringify(data.artifactId)}) return null;
              return {
                artifactId: aid,
                widgetId: ${JSON.stringify(data.widgetId)},
                totalSteps: db.historySteps.length,
                latestSeq: db.historySteps[db.historySteps.length - 1]?.seq ?? 0,
                steps: db.historySteps.map(({ state: _s, ...meta }) => meta),
              };
            }
            case 'artifact_rich_step_read': {
              const aid = payload?.args?.artifactId;
              const upToSeq = payload?.args?.upToSeq;
              if (aid !== ${JSON.stringify(data.artifactId)}) return null;
              const found = typeof upToSeq === 'number'
                ? db.historySteps.find((s) => s.seq === upToSeq) ?? db.historySteps[db.historySteps.length - 1]
                : db.historySteps[db.historySteps.length - 1];
              return found ? { artifactId: aid, widgetId: ${JSON.stringify(data.widgetId)}, ...found } : null;
            }
            case 'acp_list_sessions':
              return db.acpSessions;
            case 'acp_default_cwd':
              return '/tmp/workspace/pulse-hub';
            case 'acp_get_drawer_session':
              return { ...db.acpSessions[0], sessionId: 'acp-drawer', visible: false };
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
              return [{ id: 'claude', label: 'Claude Code', command: 'claude-agent-acp', args: [], installed: true }];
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

describe('L3: Issue #350 Observer Single Whiteboard Cross-Turn Fade, Title Update, Scroll Stability & Replay', () => {
  browserIt(
    'renders cross-turn faded old blocks above active blocks in dark & paper themes, preserves scroll on live patch with title update, replays across turns, and stays 0 FPS idle',
    async () => {
      const fixture = buildObserverSingleWhiteboardStates();

      await withViteTestServer(async (baseUrl) => {
        // Part A: Dark (obsidian) theme + Focus Modal + Screenshot + Live Patch Scroll Stability + Replay
        await withHeadlessPage(
          async (page) => {
            await page.cdp.send('Page.addScriptToEvaluateOnNewDocument', {
              source: buildMockTauriInitScript('obsidian'),
            });
            await page.navigate(baseUrl, { waitAfterLoadMs: 250 });

            // Poll until theme, widgetState hydration, faded blocks, and settled 0-FPS animations are ready
            const canvasCheck = await waitForWithDiagnostics<{
              theme: string | null;
              observerCards: number;
              cardTitle: string;
              surface: string | null;
              fadedCount: number;
              activeBlockOpacity: number;
              fadedOpacity: number;
              runningAnimations: number;
            }>(
              page,
              'Part A initial canvas hydration',
              fixture.widgetId,
              `(() => {
              const observerCards = document.querySelectorAll('[data-widget-id="${fixture.widgetId}"]').length;
              const card = document.querySelector('[data-widget-id="${fixture.widgetId}"]');
              const rich = card?.querySelector('[data-testid="rich-artifact-view"]');
              const surface = rich?.getAttribute('data-rich-surface') ?? null;
              const fadedEls = Array.from(card?.querySelectorAll('[data-block-faded="true"]') ?? []);
              const activeEl = Array.from(card?.querySelectorAll('.schema-block-item') ?? []).find(
                (el) => el.getAttribute('data-block-faded') !== 'true',
              );
              const anims = card
                ? Array.from(card.querySelectorAll('svg *')).flatMap((el) =>
                    typeof el.getAnimations === 'function'
                      ? el.getAnimations().filter((a) => a.playState === 'running')
                      : [],
                  )
                : [];
              if (
                document.documentElement.dataset.theme !== 'obsidian' ||
                observerCards !== 1 ||
                surface !== 'whiteboard' ||
                fadedEls.length !== 3 ||
                !activeEl ||
                anims.length > 0
              ) {
                return null;
              }
              return {
                theme: document.documentElement.dataset.theme ?? null,
                observerCards,
                cardTitle: card?.querySelector('.schema-card-title')?.textContent?.trim() ?? '',
                surface,
                fadedCount: fadedEls.length,
                activeBlockOpacity: Number.parseFloat(getComputedStyle(activeEl).opacity),
                fadedOpacity: Number.parseFloat(getComputedStyle(fadedEls[0]).opacity),
                runningAnimations: anims.length,
              };
            })()`,
              15_000,
              80,
            );

            expect(canvasCheck.theme).toBe('obsidian');
            expect(canvasCheck.observerCards).toBe(1);
            expect(canvasCheck.cardTitle).toBe('Round 3：压测闭环与终态验收');
            expect(canvasCheck.surface).toBe('whiteboard');
            expect(canvasCheck.fadedCount).toBe(3);
            expect(canvasCheck.fadedOpacity).toBeLessThan(0.7);
            expect(canvasCheck.activeBlockOpacity).toBe(1);
            expect(canvasCheck.runningAnimations).toBe(0);

            // Open Focus Modal and poll until history metadata & draw-in animations settle
            await page.evalJson(`(() => {
              const card = document.querySelector('[data-widget-id="${fixture.widgetId}"]');
              card?.querySelector('[data-testid="artifact-focus-btn"]')?.click();
              return true;
            })()`);

            const focusOpen = await waitForWithDiagnostics<{
              modalOpen: boolean;
              modalTitle: string;
              schemaTitle: string;
              fadedCount: number;
              totalSteps: string | null;
              runningAnimations: number;
            }>(
              page,
              'Part A focus modal open',
              fixture.widgetId,
              `(() => {
              const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
              if (!modal) return null;
              const rich = modal.querySelector('[data-testid="rich-artifact-view"]');
              const fadedCount = modal.querySelectorAll('[data-block-faded="true"]').length;
              const totalSteps = rich?.getAttribute('data-rich-total-steps') ?? null;
              const anims = Array.from(modal.querySelectorAll('svg *')).flatMap((el) =>
                typeof el.getAnimations === 'function'
                  ? el.getAnimations().filter((a) => a.playState === 'running')
                  : [],
              );
              if (totalSteps !== '3' || fadedCount !== 3 || anims.length > 0) {
                return null;
              }
              return {
                modalOpen: true,
                modalTitle: modal.querySelector('.artifact-focus-title')?.textContent?.trim() ?? '',
                schemaTitle: modal.querySelector('.schema-card-title')?.textContent?.trim() ?? '',
                fadedCount,
                totalSteps,
                runningAnimations: anims.length,
              };
            })()`,
              12_000,
              80,
            );

            expect(focusOpen.modalOpen).toBe(true);
            expect(focusOpen.modalTitle).toBe('Round 3：压测闭环与终态验收');
            expect(focusOpen.schemaTitle).toBe('Round 3：压测闭环与终态验收');
            expect(focusOpen.fadedCount).toBe(3);
            expect(focusOpen.totalSteps).toBe('3');
            expect(focusOpen.runningAnimations).toBe(0);

            // Scroll slightly so both faded Round 2 above and bright Round 3 active blocks below are visible together
            await page.waitFor<boolean>(`(() => {
              const scroller = document.querySelector('[data-testid="artifact-focus-modal"] .rich-artifact-card-body');
              if (!scroller) return false;
              const target = Math.min(270, Math.max(0, scroller.scrollHeight - scroller.clientHeight));
              if (target > 0 && Math.abs(scroller.scrollTop - target) > 2) {
                scroller.scrollTop = target;
                scroller.dispatchEvent(new Event('scroll'));
              }
              return Math.abs(scroller.scrollTop - target) <= 2;
            })()`, 5_000, 50);
            await maybeCaptureScreenshot(page.cdp, 'issue-350-dark-focus-multiturn.png');

            // Scroll down inside Focus Modal to read mid-board history, then emit live Round 4 patch
            // updating `title`, fading Round 3, and appending Round 4 below; scrollTop must stay stable!
            const beforeTop = await page.evalJson<number>(`(() => {
              const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
              const scroller = modal?.querySelector('.rich-artifact-card-body');
              if (scroller) {
                scroller.scrollTop = Math.min(140, Math.max(40, Math.floor((scroller.scrollHeight - scroller.clientHeight) * 0.45)));
                scroller.dispatchEvent(new Event('scroll'));
              }
              const top = scroller ? scroller.scrollTop : -1;

              window.__TEST_DB__.historySteps.push({
                seq: 4,
                ts: 4000,
                note: 'Round 4: 灰度放量通过',
                addedBlockIds: ['round4-callout'],
                addedShapeIds: [],
                state: ${JSON.stringify(fixture.step4State)},
              });
              window.__TEST_EMIT_BUS__({
                topic: 'hub.widget.updated',
                source: 'mcp:canvas_rich_patch',
                ts: 4000,
                payload: {
                  widgetId: ${JSON.stringify(fixture.widgetId)},
                  artifactId: ${JSON.stringify(fixture.artifactId)},
                  kind: 'rich',
                  title: ${JSON.stringify(fixture.step4State.title)},
                  version: 4,
                  updatedAt: 4000,
                  updated: true,
                  patched: true,
                  appliedOps: 3,
                  blockCount: 6,
                  state: ${JSON.stringify(fixture.step4State)},
                },
              });
              return top;
            })()`);

            const scrollStability = await waitForWithDiagnostics<{
              afterTop: number;
              modalTitleAfter: string;
              schemaTitleAfter: string;
              cardHeaderTitleAfter: string;
              fadedCountAfter: number;
              hasRound4: boolean;
              runningAnimationsAfter: number;
            }>(
              page,
              'Part A Round 4 live patch scroll stability',
              fixture.widgetId,
              `(() => {
              const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
              const scroller = modal?.querySelector('.rich-artifact-card-body');
              const card = document.querySelector('[data-widget-id="${fixture.widgetId}"]');
              const modalTitleAfter = modal?.querySelector('.artifact-focus-title')?.textContent?.trim() ?? '';
              const schemaTitleAfter = modal?.querySelector('.schema-card-title')?.textContent?.trim() ?? '';
              const cardHeaderTitleAfter = card?.querySelector('.widget-bar-title')?.textContent?.trim() ?? '';
              const fadedCountAfter = modal ? modal.querySelectorAll('[data-block-faded="true"]').length : 0;
              const hasRound4 = (modal?.textContent ?? '').includes('Round 4 · 灰度 100% 放量通过');
              const anims = modal
                ? Array.from(modal.querySelectorAll('svg *')).flatMap((el) =>
                    typeof el.getAnimations === 'function'
                      ? el.getAnimations().filter((a) => a.playState === 'running')
                      : [],
                  )
                : [];
              if (
                modalTitleAfter !== 'Round 4：灰度观察与指标确认' ||
                schemaTitleAfter !== 'Round 4：灰度观察与指标确认' ||
                cardHeaderTitleAfter !== 'Round 4：灰度观察与指标确认' ||
                fadedCountAfter !== 5 ||
                !hasRound4 ||
                anims.length > 0
              ) {
                return null;
              }
              return {
                afterTop: scroller ? scroller.scrollTop : -1,
                modalTitleAfter,
                schemaTitleAfter,
                cardHeaderTitleAfter,
                fadedCountAfter,
                hasRound4,
                runningAnimationsAfter: anims.length,
              };
            })()`,
              12_000,
              80,
            );

            expect(beforeTop).toBeGreaterThan(20);
            expect(Math.abs(scrollStability.afterTop - beforeTop)).toBeLessThanOrEqual(2);
            expect(scrollStability.modalTitleAfter).toBe('Round 4：灰度观察与指标确认');
            expect(scrollStability.schemaTitleAfter).toBe('Round 4：灰度观察与指标确认');
            expect(scrollStability.cardHeaderTitleAfter).toBe('Round 4：灰度观察与指标确认');
            expect(scrollStability.fadedCountAfter).toBe(5);
            expect(scrollStability.hasRound4).toBe(true);
            expect(scrollStability.runningAnimationsAfter).toBe(0);

            // Scrub replay slider across all turns (Step 1 -> Step 2 -> Step 4) continuously
            const setReplayStep = async (stepNumber: number) => {
              await page.evalJson(`(() => {
                const slider = document.querySelector('[data-testid="artifact-focus-modal"] [data-testid="rich-replay-slider"]');
                if (!slider) return false;
                const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
                setter?.call(slider, ${JSON.stringify(String(stepNumber))});
                slider.dispatchEvent(new Event('input', { bubbles: true }));
                slider.dispatchEvent(new Event('change', { bubbles: true }));
                return true;
              })()`);
            };

            await setReplayStep(1);
            const step1Check = await waitForWithDiagnostics<{ title: string; faded: number }>(
              page,
              'Part A replay Step 1',
              fixture.widgetId,
              `(() => {
              const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
              const title = modal?.querySelector('.schema-card-title')?.textContent?.trim() ?? '';
              const faded = modal ? modal.querySelectorAll('[data-block-faded="true"]').length : -1;
              if (title !== 'Round 1：请求超时根因定位' || faded !== 0) return null;
              return { title, faded };
            })()`,
              10_000,
              60,
            );

            await setReplayStep(2);
            const step2Check = await waitForWithDiagnostics<{ title: string; faded: number }>(
              page,
              'Part A replay Step 2',
              fixture.widgetId,
              `(() => {
              const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
              const title = modal?.querySelector('.schema-card-title')?.textContent?.trim() ?? '';
              const faded = modal ? modal.querySelectorAll('[data-block-faded="true"]').length : -1;
              if (title !== 'Round 2：连接池复用与并发修复' || faded !== 2) return null;
              return { title, faded };
            })()`,
              10_000,
              60,
            );

            await setReplayStep(4);
            const step4Check = await waitForWithDiagnostics<{ title: string; finalAnimations: number }>(
              page,
              'Part A replay Step 4',
              fixture.widgetId,
              `(() => {
              const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
              const title = modal?.querySelector('.schema-card-title')?.textContent?.trim() ?? '';
              const faded = modal ? modal.querySelectorAll('[data-block-faded="true"]').length : -1;
              const anims = modal
                ? Array.from(modal.querySelectorAll('svg *')).flatMap((el) =>
                    typeof el.getAnimations === 'function'
                      ? el.getAnimations().filter((a) => a.playState === 'running')
                      : [],
                  )
                : [];
              if (title !== 'Round 4：灰度观察与指标确认' || faded !== 5 || anims.length > 0) {
                return null;
              }
              return { title, finalAnimations: anims.length };
            })()`,
              12_000,
              80,
            );

            expect(step1Check.title).toBe('Round 1：请求超时根因定位');
            expect(step1Check.faded).toBe(0);
            expect(step2Check.title).toBe('Round 2：连接池复用与并发修复');
            expect(step2Check.faded).toBe(2);
            expect(step4Check.title).toBe('Round 4：灰度观察与指标确认');
            expect(step4Check.finalAnimations).toBe(0);
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1360, height: 880, deviceScaleFactor: 2 } },
        );

        // Part B: Light (paper) theme Focus Modal visual hierarchy & 0 FPS verification
        await withHeadlessPage(
          async (page) => {
            await page.cdp.send('Page.addScriptToEvaluateOnNewDocument', {
              source: buildMockTauriInitScript('paper'),
            });
            await page.navigate(baseUrl, { waitAfterLoadMs: 250 });

            await waitForWithDiagnostics<boolean>(
              page,
              'Part B paper initial canvas hydration',
              fixture.widgetId,
              `(() => {
              const card = document.querySelector('[data-widget-id="${fixture.widgetId}"]');
              const rich = card?.querySelector('[data-testid="rich-artifact-view"]');
              return (
                document.documentElement.dataset.theme === 'paper' &&
                rich?.getAttribute('data-rich-surface') === 'whiteboard' &&
                Boolean(card?.querySelector('[data-testid="artifact-focus-btn"]'))
              );
            })()`,
              15_000,
              80,
            );

            await page.evalJson(`(() => {
              const card = document.querySelector('[data-widget-id="${fixture.widgetId}"]');
              card?.querySelector('[data-testid="artifact-focus-btn"]')?.click();
              return true;
            })()`);

            const paperFocus = await waitForWithDiagnostics<{
              theme: string | null;
              modalOpen: boolean;
              boardBg: string;
              titleColor: string;
              fadedCount: number;
              fadedOpacity: number;
              activeBlockOpacity: number;
              runningAnimations: number;
            }>(
              page,
              'Part B paper focus modal open',
              fixture.widgetId,
              `(() => {
              const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
              if (!modal) return null;
              const schemaCard = modal.querySelector('.schema-card');
              const titleEl = modal.querySelector('.schema-card-title');
              const fadedEls = Array.from(modal.querySelectorAll('[data-block-faded="true"]'));
              const activeEl = Array.from(modal.querySelectorAll('.schema-block-item')).find(
                (el) => el.getAttribute('data-block-faded') !== 'true',
              );
              const boardBg = schemaCard ? getComputedStyle(schemaCard).backgroundColor : '';
              const titleColor = titleEl ? getComputedStyle(titleEl).color : '';
              const anims = Array.from(modal.querySelectorAll('svg *')).flatMap((el) =>
                typeof el.getAnimations === 'function'
                  ? el.getAnimations().filter((a) => a.playState === 'running')
                  : [],
              );
              if (
                document.documentElement.dataset.theme !== 'paper' ||
                boardBg !== 'rgb(252, 251, 248)' ||
                fadedEls.length !== 3 ||
                !activeEl ||
                anims.length > 0
              ) {
                return null;
              }
              return {
                theme: document.documentElement.dataset.theme ?? null,
                modalOpen: true,
                boardBg,
                titleColor,
                fadedCount: fadedEls.length,
                fadedOpacity: Number.parseFloat(getComputedStyle(fadedEls[0]).opacity),
                activeBlockOpacity: Number.parseFloat(getComputedStyle(activeEl).opacity),
                runningAnimations: anims.length,
              };
            })()`,
              15_000,
              80,
            );

            expect(paperFocus.theme).toBe('paper');
            expect(paperFocus.modalOpen).toBe(true);
            expect(paperFocus.boardBg).toBe('rgb(252, 251, 248)');
            expect(paperFocus.titleColor).toBe('rgb(24, 24, 27)');
            expect(paperFocus.fadedCount).toBe(3);
            expect(paperFocus.fadedOpacity).toBeLessThan(0.7);
            expect(paperFocus.activeBlockOpacity).toBe(1);
            expect(paperFocus.runningAnimations).toBe(0);

            await page.waitFor<boolean>(`(() => {
              const scroller = document.querySelector('[data-testid="artifact-focus-modal"] .rich-artifact-card-body');
              if (!scroller) return false;
              const target = Math.min(270, Math.max(0, scroller.scrollHeight - scroller.clientHeight));
              if (target > 0 && Math.abs(scroller.scrollTop - target) > 2) {
                scroller.scrollTop = target;
                scroller.dispatchEvent(new Event('scroll'));
              }
              return Math.abs(scroller.scrollTop - target) <= 2;
            })()`, 5_000, 50);
            await maybeCaptureScreenshot(page.cdp, 'issue-350-paper-focus-multiturn.png');

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1360, height: 880, deviceScaleFactor: 2 } },
        );
      });
    },
    90_000,
  );
});
