import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

async function capturePng(
  cdp: {
    send<T = Record<string, unknown>>(
      method: string,
      params?: Record<string, unknown>,
    ): Promise<T>;
  },
  filePath: string,
): Promise<void> {
  const res = await cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.from(res.data, 'base64'));
}

describe('L2/L3: Sidecar Visual Observer Settings, Card Pill, Pause/Resume & Zero-Jargon UI (Issue #313)', () => {
  browserIt(
    'persists canvasObserver settings, shows active companion pill + pause/resume toggle on main ACP card without leaking observer grid slots or dev jargon',
    async () => {
      const captureEvidence = process.env.PULSE_HUB_CAPTURE_EVIDENCE === '1';

      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 800 });

            // 1. Open Settings -> AI Assistant tab and verify default non-developer mode has zero internal jargon
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="hud-settings-trigger"]')?.click();
              return true;
            })()`);
            await sleep(150);

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="settings-tab-agent"]')?.click();
              return true;
            })()`);
            await sleep(180);

            const initialObserverBox = await page.evalJson<{
              present: boolean;
              checked: boolean;
              boxText: string;
              hasDevInfo: boolean;
            }>(`(() => {
              const box = document.querySelector('[data-testid="canvas-observer-setting"]');
              const toggle = document.querySelector('[data-testid="canvas-observer-toggle"]');
              return {
                present: Boolean(box),
                checked: Boolean(toggle?.checked),
                boxText: box?.textContent ?? '',
                hasDevInfo: Boolean(document.querySelector('[data-testid="canvas-observer-dev-info"]')),
              };
            })()`);

            expect(initialObserverBox.present).toBe(true);
            expect(initialObserverBox.checked).toBe(false);
            expect(initialObserverBox.hasDevInfo).toBe(false);
            for (const jargon of [
              'canvasObserver',
              'lastObservedSeq',
              'X-Pulse-Hub-Role',
              'minToolCalls',
              'throttleSec',
              'maxUpdatesPerTurn',
            ]) {
              expect(initialObserverBox.boxText).not.toContain(jargon);
            }

            // 2. Enable observer, select engine=codex, probe models, pick gpt-5.4-mini & low thought level, adjust threshold
            await page.evalJson(`(() => {
              const setInput = (el, val) => {
                const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
                const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
                if (el.tagName !== 'SELECT') {
                  el.dispatchEvent(new Event('change', { bubbles: true }));
                }
              };

              document.querySelector('[data-testid="canvas-observer-toggle"]')?.click();
              const engineSel = document.querySelector('[data-testid="canvas-observer-engine-select"]');
              setInput(engineSel, 'codex');
              document.querySelector('[data-testid="canvas-observer-detect-models-btn"]')?.click();
              setInput(document.querySelector('[data-testid="canvas-observer-model-input"]'), 'gpt-5.4-mini');
              setInput(document.querySelector('[data-testid="canvas-observer-thought-select"]'), 'low');
              const details = document.querySelector('[data-testid="canvas-observer-setting"] details');
              if (details && !details.open) {
                details.querySelector('summary')?.click();
              }
              setInput(document.querySelector('[data-testid="canvas-observer-min-tool-calls"]'), '4');
              return true;
            })()`);
            await sleep(200);

            if (captureEvidence) {
              // Capture zh-CN Settings screenshot for clean Chinese PR visual evidence, then restore
              await page.evalJson(`(() => {
                document.querySelector('[data-testid="settings-tab-appearance"]')?.click();
                setTimeout(() => {
                  document.querySelector('[data-testid="locale-option-zh-CN"]')?.click();
                  setTimeout(() => {
                    document.querySelector('[data-testid="settings-tab-agent"]')?.click();
                    setTimeout(() => {
                      const box = document.querySelector('[data-testid="canvas-observer-setting"]');
                      box?.scrollIntoView({ block: 'center' });
                    }, 80);
                  }, 100);
                }, 80);
                return true;
              })()`);
              await sleep(420);
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-313-settings-canvas-observer.png'),
              );
            }

            // Close settings and reload to verify settings persistence
            await page.evalJson(`(() => {
              document.querySelector('.settings-modal-close')?.click();
              return true;
            })()`);
            await sleep(120);

            await page.navigate(baseUrl, { waitAfterLoadMs: 800 });

            const persistedSettings = await page.evalJson<{
              enabled: boolean;
              engine: string | null;
              model: string | null;
              thoughtLevel: string | null;
              minToolCalls: number;
            }>(`(() => {
              const raw = window.localStorage.getItem('pulse-hub:desktop-settings-preview');
              const parsed = raw ? JSON.parse(raw) : {};
              return parsed.canvasObserver ?? {};
            })()`);

            expect(persistedSettings.enabled).toBe(true);
            expect(persistedSettings.engine).toBe('codex');
            expect(persistedSettings.model).toBe('gpt-5.4-mini');
            expect(persistedSettings.thoughtLevel).toBe('low');
            expect(persistedSettings.minToolCalls).toBe(4);

            // 3. Inject an illegitimate acp-observer-* record into preview storage + reload -> verify it NEVER renders a card
            await page.evalJson(`(() => {
              const raw = window.localStorage.getItem('pulse-hub:preview:acp-sessions');
              const arr = raw ? JSON.parse(raw) : [];
              arr.push({
                sessionId: 'acp-observer-orphan',
                canvasId: 'default',
                title: 'Should Never Appear',
                engine: 'codex',
                cwd: '/tmp/obs',
                visible: true,
                archived: false,
                x: 80,
                y: 80,
                w: 360,
                h: 440,
                zIndex: 1,
                pinned: false,
                status: 'running',
                permissionMode: 'read_only',
                autoDeliverArtifacts: false,
                observerPaused: false,
                timeline: [],
                createdAt: Date.now(),
                updatedAt: Date.now()
              });
              window.localStorage.setItem('pulse-hub:preview:acp-sessions', JSON.stringify(arr));
              return true;
            })()`);

            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

            const leakedObserverCards = await page.evalJson<number>(`(() => {
              return document.querySelectorAll('[data-session-id^="acp-observer-"]').length;
            })()`);
            expect(leakedObserverCards).toBe(0);

            // 4. Create a main ACP session with autoDeliverArtifacts enabled, trigger active observer state, pause & resume
            const createdMain = await page.evalJson<{
              sessionId: string;
              autoDeliverActive: boolean;
              hasObserverToggle: boolean;
            }>(`(() => {
              const setVal = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
              };
              document.querySelector('.canvas-add-card-btn')?.click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  const cwdInput = document.querySelector('[data-testid="acp-cwd-input"], input[aria-label="会话工作目录"], input[aria-label="Session working directory"]');
                  setVal(cwdInput, '/tmp/projects/observer-demo');
                  const autoDeliverCheck = document.querySelector('.add-card-acp-section input[type="checkbox"]');
                  if (autoDeliverCheck && !autoDeliverCheck.checked) {
                    autoDeliverCheck.click();
                  }
                  document.querySelector('.add-card-acp-section button[type="submit"]')?.click();
                  setTimeout(() => {
                    const card = document.querySelector('.acp-session-card');
                    const sid = card?.getAttribute('data-session-id') ?? '';
                    const adBtn = card?.querySelector('[data-testid="acp-auto-deliver-toggle"]');
                    if (adBtn && adBtn.getAttribute('data-active') !== 'true') {
                      adBtn.click();
                    }
                    setTimeout(() => {
                      resolve({
                        sessionId: sid,
                        autoDeliverActive: card?.querySelector('[data-testid="acp-auto-deliver-toggle"]')?.getAttribute('data-active') === 'true',
                        hasObserverToggle: Boolean(card?.querySelector('[data-testid="acp-observer-toggle"]')),
                      });
                    }, 80);
                  }, 140);
                }, 80);
              });
            })()`);

            expect(createdMain.sessionId).toBeTruthy();
            expect(createdMain.sessionId.startsWith('acp-observer-')).toBe(false);
            expect(createdMain.autoDeliverActive).toBe(true);
            expect(createdMain.hasObserverToggle).toBe(true);

            // Emit observerStatusChanged(observing) event on the main session
            const observingState = await page.evalJson<{
              statusAttr: string | null;
              text: string;
              pausedAttr: string | null;
            }>(`(() => {
              const sid = ${JSON.stringify(createdMain.sessionId)};
              window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
                detail: [
                  {
                    sessionId: sid,
                    kind: 'statusChanged',
                    status: 'running'
                  },
                  {
                    sessionId: sid,
                    kind: 'observerStatusChanged',
                    status: 'observing',
                    paused: false,
                    updateCount: 2,
                    lastObservedSeq: 6,
                    engine: 'codex',
                    model: 'gpt-5.4-mini'
                  }
                ]
              }));
              return new Promise((resolve) => {
                setTimeout(() => {
                  const btn = document.querySelector('[data-session-id="' + sid + '"] [data-testid="acp-observer-toggle"]');
                  resolve({
                    statusAttr: btn?.getAttribute('data-observer-status') ?? null,
                    text: btn?.textContent?.trim() ?? '',
                    pausedAttr: btn?.getAttribute('data-observer-paused') ?? null,
                  });
                }, 120);
              });
            })()`);

            expect(observingState.statusAttr).toBe('observing');
            expect(observingState.pausedAttr).toBe('false');
            expect(['Visualizing…', '伴随绘图中…']).toContain(observingState.text);

            if (captureEvidence) {
              // Seed a real companion-rendered graph artifact linked to the main session and reload cleanly so both cards appear side by side
              await page.evalJson(`(() => {
                const sid = ${JSON.stringify(createdMain.sessionId)};
                const widgetId = 'com.pulsehub.artifact.obs-demo-trace';
                const customKey = 'pulse-hub:preview:custom-widgets';
                const layoutsKey = 'pulse-hub:preview:layouts-by-canvas';
                const statesKey = 'pulse-hub:preview:states';
                const sessKey = 'pulse-hub:preview:acp-sessions';

                const sessions = JSON.parse(window.localStorage.getItem(sessKey) || '[]').map((s) =>
                  s.sessionId === sid ? { ...s, x: 54, y: 110, w: 420, h: 460 } : s,
                );
                window.localStorage.setItem(sessKey, JSON.stringify(sessions));

                const custom = JSON.parse(window.localStorage.getItem(customKey) || '[]').filter(
                  (w) => w?.manifest?.id !== widgetId,
                );
                custom.push({
                  manifest: {
                    schemaVersion: '1.0',
                    id: widgetId,
                    name: '伴随执行图谱 · 认证链路排查',
                    version: '1.0.0',
                    author: 'acp:canvas_deliver',
                    renderer: 'schema',
                    defaultSize: { w: 580, h: 460 },
                    topics: [],
                    sources: [],
                    permissions: { network: [], commands: [] },
                    configSchema: {},
                    actions: [],
                    allowAiRead: true,
                    artifact: {
                      kind: 'graph',
                      sourceSessionId: sid,
                      artifactId: 'obs-demo-trace',
                      version: 2,
                    },
                  },
                  logicJs: 'export function toContext(state) { return state; }',
                  viewJs: 'export function render() { return false; }',
                  viewHtml: null,
                });
                window.localStorage.setItem(customKey, JSON.stringify(custom));

                const layouts = JSON.parse(window.localStorage.getItem(layoutsKey) || '{}');
                const defList = Array.isArray(layouts.default) ? layouts.default : [];
                const nextDef = defList
                  .filter((l) => l.widgetId !== widgetId)
                  .map((l) => ({ ...l, visible: false }));
                nextDef.push({
                  canvasId: 'default',
                  widgetId,
                  x: 504,
                  y: 110,
                  w: 580,
                  h: 460,
                  visible: true,
                  zIndex: 2,
                  pinned: false,
                });
                layouts.default = nextDef;
                window.localStorage.setItem(layoutsKey, JSON.stringify(layouts));

                const states = JSON.parse(window.localStorage.getItem(statesKey) || '{}');
                states[widgetId] = {
                  title: '伴随执行图谱 · 认证链路排查',
                  subtitle: '由后台轻量观察者按增量游标实时同步',
                  badge: '图谱演进',
                  badgeTone: 'info',
                  graph: {
                    artifactId: 'obs-demo-trace',
                    activeBranchId: 'main',
                    branches: [
                      {
                        branchId: 'main',
                        title: 'main',
                        sourceSessionId: sid,
                        createdAt: 1700000000000,
                      },
                    ],
                    opsByBranch: {
                      main: [
                        {
                          seq: 1,
                          branchId: 'main',
                          ts: 1700000001000,
                          op: { op: 'upsert_group', id: 'g-trace', title: '实时排查轨迹', tone: 'info' },
                        },
                        {
                          seq: 2,
                          branchId: 'main',
                          ts: 1700000002000,
                          op: {
                            op: 'add_node',
                            id: 'n1',
                            groupId: 'g-trace',
                            title: '定位 Token 校验中间件',
                            status: 'verified',
                            evidence: 'auth/jwt_verify.rs:88',
                          },
                        },
                        {
                          seq: 3,
                          branchId: 'main',
                          ts: 1700000003000,
                          op: {
                            op: 'add_node',
                            id: 'n2',
                            groupId: 'g-trace',
                            title: '验证刷新锁并发竞争',
                            status: 'active',
                            summary: '已排查 3 处调用点，正在核对单元测试',
                          },
                        },
                        {
                          seq: 4,
                          branchId: 'main',
                          ts: 1700000004000,
                          op: {
                            op: 'add_edge',
                            from: 'n1',
                            to: 'n2',
                            kind: 'leads_to',
                            label: '触发复现',
                          },
                        },
                      ],
                    },
                  },
                };
                window.localStorage.setItem(statesKey, JSON.stringify(states));
                return true;
              })()`);
              await page.navigate(baseUrl, { waitAfterLoadMs: 800 });
              await page.evalJson(`(() => {
                const sid = ${JSON.stringify(createdMain.sessionId)};
                window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
                  detail: [
                    { sessionId: sid, kind: 'userPrompt', text: '排查认证 Token 并发刷新失败原因并补充测试' },
                    { sessionId: sid, kind: 'thoughtChunk', text: '先检查 jwt_verify 中间件与并发锁释放路径…' },
                    { sessionId: sid, kind: 'toolCall', toolCallId: 'tc-1', title: '读取 auth/jwt_verify.rs', status: 'completed' },
                    { sessionId: sid, kind: 'toolCall', toolCallId: 'tc-2', title: '检索 refresh_token 调用点', status: 'completed' },
                    { sessionId: sid, kind: 'toolCall', toolCallId: 'tc-3', title: '运行认证并发单元测试', status: 'in_progress' },
                    { sessionId: sid, kind: 'statusChanged', status: 'running' },
                    {
                      sessionId: sid,
                      kind: 'observerStatusChanged',
                      status: 'observing',
                      paused: false,
                      updateCount: 2,
                      lastObservedSeq: 6,
                      engine: 'codex',
                      model: 'gpt-5.4-mini'
                    }
                  ]
                }));
                return true;
              })()`);
              await sleep(250);
              await capturePng(
                page.cdp,
                path.join(process.cwd(), 'test-results/issue-313-live-companion-canvas.png'),
              );
            }

            // 5. Click pause button -> transitions cleanly to paused state, then click again to resume
            const toggledPaused = await page.evalJson<{
              pausedAfterClick: string | null;
              textAfterPause: string;
              pausedAfterResume: string | null;
              focusHasObserverToggle: boolean;
            }>(`(() => {
              const sid = ${JSON.stringify(createdMain.sessionId)};
              const card = document.querySelector('[data-session-id="' + sid + '"]');
              const btn = card.querySelector('[data-testid="acp-observer-toggle"]');
              btn.click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  const pausedAfterClick = btn.getAttribute('data-observer-paused');
                  const textAfterPause = btn.textContent?.trim() ?? '';
                  btn.click();
                  setTimeout(() => {
                    const pausedAfterResume = btn.getAttribute('data-observer-paused');
                    card.querySelector('.acp-focus-btn')?.click();
                    setTimeout(() => {
                      const focusBtn = document.querySelector('[data-testid="focus-acp-observer-toggle"]');
                      resolve({
                        pausedAfterClick,
                        textAfterPause,
                        pausedAfterResume,
                        focusHasObserverToggle: Boolean(focusBtn),
                      });
                    }, 100);
                  }, 100);
                }, 100);
              });
            })()`);

            expect(toggledPaused.pausedAfterClick).toBe('true');
            expect(['Companion paused', '已暂停伴随']).toContain(toggledPaused.textAfterPause);
            expect(toggledPaused.pausedAfterResume).toBe('false');
            expect(toggledPaused.focusHasObserverToggle).toBe(true);
          },
          { viewport: { width: 1440, height: 900 } },
        );
      });
    },
  );
});
