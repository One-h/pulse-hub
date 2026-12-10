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

const SIZE_KEY_ACP_SINGLE = 'pulse-hub:focus-modal:size:acp-single';
const SIZE_KEY_ACP_SPLIT = 'pulse-hub:focus-modal:size:acp-split';
const SIZE_KEY_ARTIFACT = 'pulse-hub:focus-modal:size:artifact';

const CAPTURE_SCREENSHOTS = process.env.CAPTURE_ISSUE_322_SCREENSHOTS === '1';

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

function buildIssue322Fixture() {
  const canvases = [{ id: 'default', name: '默认画布', sortOrder: 0 }];

  const customWidgets = [
    {
      manifest: {
        schemaVersion: '1.0',
        id: 'com.pulsehub.artifact.proto-322',
        name: '可缩放交互原型',
        version: '0.1.0',
        author: 'acp:canvas_deliver',
        renderer: 'html-sandbox',
        defaultSize: { w: 460, h: 320 },
        topics: [],
        sources: [],
        permissions: { network: [], commands: [] },
        configSchema: {},
        actions: [],
        allowAiRead: true,
        artifact: {
          kind: 'html',
          artifactId: 'proto-322',
          sourceSessionId: 'acp-322-session',
          version: 1,
          archivedAt: null,
        },
      },
      logicJs: 'export function toContext(state) { return state; }',
      viewJs: '',
      viewHtml:
        '<!doctype html><html><body style="margin:0;padding:18px;font-family:system-ui;background:var(--ph-surface);color:var(--ph-text-primary);"><h2 style="margin:0 0 8px;">自适应原型工作台</h2><p style="margin:0 0 12px;opacity:0.8;">支持边缘自由拖拽放大与铺满窗口预览。</p><button id="demo-ping" style="padding:8px 14px;border-radius:8px;cursor:pointer;">点击计数：<span id="cnt">0</span></button><script>let n=0;document.getElementById("demo-ping").addEventListener("click",()=>{n+=1;document.getElementById("cnt").textContent=String(n);});</script></body></html>',
    },
    {
      manifest: {
        schemaVersion: '1.0',
        id: 'com.pulsehub.artifact.brief-322',
        name: '性能与布局对比简报',
        version: '0.2.0',
        author: 'acp:canvas_deliver',
        renderer: 'schema',
        defaultSize: { w: 460, h: 300 },
        topics: [],
        sources: [],
        permissions: { network: [], commands: [] },
        configSchema: {},
        actions: [],
        allowAiRead: true,
        artifact: {
          kind: 'rich',
          artifactId: 'brief-322',
          sourceSessionId: 'acp-322-session',
          version: 2,
          archivedAt: null,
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
        widgetId: 'com.pulsehub.artifact.proto-322',
        x: 520,
        y: 80,
        w: 440,
        h: 300,
        visible: true,
        zIndex: 2,
        pinned: false,
      },
      {
        canvasId: 'default',
        widgetId: 'com.pulsehub.artifact.brief-322',
        x: 520,
        y: 410,
        w: 440,
        h: 280,
        visible: true,
        zIndex: 3,
        pinned: false,
      },
    ],
  };

  const states = {
    'com.pulsehub.artifact.proto-322': {
      title: '可缩放交互原型',
      artifactId: 'proto-322',
      version: 1,
    },
    'com.pulsehub.artifact.brief-322': {
      title: '性能与布局对比简报',
      subtitle: '多栏数据矩阵 · 大屏专注阅读验证',
      badge: 'v2',
      badgeTone: 'accent',
      blocks: [
        {
          type: 'metrics',
          columns: 3,
          items: [
            { label: '单栏默认', value: '840×720', tone: 'neutral' },
            { label: '分屏默认', value: '1440×840', tone: 'accent' },
            { label: '静止功耗', value: '0 FPS', tone: 'success' },
          ],
        },
        {
          type: 'markdown',
          content:
            '### 自适应专注空间\n\n支持 **8 方向自由拖拽** 突破默认尺寸上限，也可双击顶栏空白处或点击 `⤢` 一键铺满窗口。',
        },
      ],
    },
  };

  const sessions = [
    {
      sessionId: 'acp-322-session',
      canvasId: 'default',
      title: '大屏专注阅读助手',
      engine: 'claude',
      cwd: '/workspace/pulse-hub',
      x: 40,
      y: 80,
      w: 430,
      h: 480,
      visible: true,
      archived: false,
      zIndex: 1,
      status: 'done',
      permissionMode: 'ask',
      archivedAt: null,
      createdAt: 1000,
      updatedAt: 2000,
      timeline: [
        {
          id: 'u-1',
          kind: 'user',
          text: '请交付一个可交互的 HTML 原型和性能对比简报，方便我在大屏专注模式下并排查看。',
          ts: 2001,
        },
        {
          id: 't-1',
          kind: 'tool',
          toolCallId: 'tc-1',
          title: '交付原型：可缩放交互原型',
          status: 'completed',
          resultSummary: '已交付至画布并与当前会话关联。',
          artifactRef: {
            ok: true,
            widgetId: 'com.pulsehub.artifact.proto-322',
            artifactId: 'proto-322',
            title: '可缩放交互原型',
            kind: 'html',
            canvasId: 'default',
            version: 1,
          },
          ts: 2002,
        },
        {
          id: 't-2',
          kind: 'tool',
          toolCallId: 'tc-2',
          title: '交付简报：性能与布局对比简报',
          status: 'completed',
          resultSummary: '已更新至 v2。',
          artifactRef: {
            ok: true,
            widgetId: 'com.pulsehub.artifact.brief-322',
            artifactId: 'brief-322',
            title: '性能与布局对比简报',
            kind: 'rich',
            canvasId: 'default',
            version: 2,
          },
          ts: 2003,
        },
        {
          id: 'a-1',
          kind: 'assistant',
          text: '已生成 **「可缩放交互原型」** 与 **「性能与布局对比简报」**。你可以在专注模式下拖拽弹窗边缘自由放大，或点击顶栏最大化按钮铺满当前窗口。',
          ts: 2004,
        },
      ],
    },
  ];

  return { canvases, customWidgets, layoutsByCanvas, states, sessions };
}

describe('L3: Focus Modal 8-Direction Resize, Persistent Size & Maximize Toggle (#322)', () => {
  browserIt(
    'supports 8-direction drag beyond default limits, independent persistence across modes, iframe pointer safety, and maximize/restore via button & header dblclick',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 350 });
            const fixture = buildIssue322Fixture();

            await page.evalJson(`(() => {
              localStorage.removeItem(${JSON.stringify(SPLIT_OPEN_KEY)});
              localStorage.removeItem(${JSON.stringify(SPLIT_RATIO_KEY)});
              localStorage.removeItem(${JSON.stringify(SIZE_KEY_ACP_SINGLE)});
              localStorage.removeItem(${JSON.stringify(SIZE_KEY_ACP_SPLIT)});
              localStorage.removeItem(${JSON.stringify(SIZE_KEY_ARTIFACT)});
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

            const getHandlePoint = async (modalTestId: string, dir: string) =>
              page.evalJson<{
                x: number;
                y: number;
                cursor: string;
                hitMatches: boolean;
                topInfo: string;
              }>(`(() => {
                const modal = document.querySelector('[data-testid="${modalTestId}"]');
                const handle = modal.querySelector('[data-testid="focus-modal-resize-handle-${dir}"]');
                const r = handle.getBoundingClientRect();
                const x = r.left + r.width / 2;
                const y = r.top + r.height / 2;
                const top = document.elementFromPoint(x, y);
                return {
                  x,
                  y,
                  cursor: getComputedStyle(handle).cursor,
                  hitMatches: top === handle,
                  topInfo: top ? (top.tagName + '.' + top.className + '#' + (top.getAttribute('data-testid') || '')) + '@' + JSON.stringify(r) : 'null',
                };
              })()`);

            const dragHandle = async (
              modalTestId: string,
              dir: string,
              dx: number,
              dy: number,
              sweepOverCenterFirst = false,
            ) => {
              const pt = await getHandlePoint(modalTestId, dir);
              expect(pt.hitMatches, `handle ${dir} on ${modalTestId} blocked by ${pt.topInfo}`).toBe(true);
              await page.cdp.send('Input.dispatchMouseEvent', {
                type: 'mousePressed',
                x: pt.x,
                y: pt.y,
                button: 'left',
                buttons: 1,
                clickCount: 1,
              });
              if (sweepOverCenterFirst) {
                const center = await page.evalJson<{ x: number; y: number; iframePointerNone: boolean }>(`(() => {
                  const modal = document.querySelector('[data-testid="${modalTestId}"]');
                  const r = modal.getBoundingClientRect();
                  const iframe = modal.querySelector('iframe');
                  return {
                    x: r.left + r.width / 2,
                    y: r.top + r.height / 2,
                    iframePointerNone: iframe ? getComputedStyle(iframe).pointerEvents === 'none' : true,
                  };
                })()`);
                expect(center.iframePointerNone).toBe(true);
                await page.cdp.send('Input.dispatchMouseEvent', {
                  type: 'mouseMoved',
                  x: center.x,
                  y: center.y,
                  button: 'left',
                  buttons: 1,
                });
              }
              await page.cdp.send('Input.dispatchMouseEvent', {
                type: 'mouseMoved',
                x: pt.x + dx / 2,
                y: pt.y + dy / 2,
                button: 'left',
                buttons: 1,
              });
              await page.cdp.send('Input.dispatchMouseEvent', {
                type: 'mouseMoved',
                x: pt.x + dx,
                y: pt.y + dy,
                button: 'left',
                buttons: 1,
              });
              await sleep(40);
              const duringDrag = await page.evalJson<{
                resizingAttr: string | null;
                transitionNone: boolean;
              }>(`(() => {
                const modal = document.querySelector('[data-testid="${modalTestId}"]');
                return {
                  resizingAttr: modal.getAttribute('data-resizing-modal'),
                  transitionNone: getComputedStyle(modal).transitionProperty === 'none' || getComputedStyle(modal).transitionDuration === '0s',
                };
              })()`);
              expect(duringDrag.resizingAttr).toBe('true');
              expect(duringDrag.transitionNone).toBe(true);

              await page.cdp.send('Input.dispatchMouseEvent', {
                type: 'mouseReleased',
                x: pt.x + dx,
                y: pt.y + dy,
                button: 'left',
                buttons: 0,
              });
              await sleep(80);
            };

            const getModalBox = async (modalTestId: string) =>
              page.evalJson<{
                width: number;
                height: number;
                maximized: string | null;
                customSize: string | null;
              }>(`(() => {
                const modal = document.querySelector('[data-testid="${modalTestId}"]');
                const r = modal.getBoundingClientRect();
                return {
                  width: Math.round(r.width),
                  height: Math.round(r.height),
                  maximized: modal.getAttribute('data-maximized'),
                  customSize: modal.getAttribute('data-custom-size'),
                };
              })()`);

            // 1. Open AcpFocusModal (single column) -> verify default ~840x720 and drag SE beyond 840x720
            await page.evalJson(`(async () => {
              const waitFor = async (fn, ms = 8000) => {
                const end = Date.now() + ms;
                while (Date.now() < end) {
                  const v = fn();
                  if (v) return v;
                  await new Promise((r) => setTimeout(r, 40));
                }
                throw new Error('Timed out waiting for session focus button');
              };
              const btn = await waitFor(() => document.querySelector('[data-session-id="acp-322-session"] .acp-focus-btn'));
              btn.click();
              await waitFor(() => document.querySelector('[data-testid="acp-focus-modal"]'));
              await new Promise((r) => setTimeout(r, 120));
              return true;
            })()`);

            const singleInitial = await getModalBox('acp-focus-modal');
            expect(singleInitial.width).toBe(840);
            expect(singleInitial.height).toBe(720);
            expect(singleInitial.customSize).toBe('false');

            // Verify all 8 handles exist with crisp resize cursors & don't block close button
            const handlesCheck = await page.evalJson<{
              dirs: string[];
              cursors: Record<string, string>;
              closeBtnClickable: boolean;
            }>(`(() => {
              const modal = document.querySelector('[data-testid="acp-focus-modal"]');
              const dirs = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
              const cursors = {};
              for (const d of dirs) {
                const h = modal.querySelector('[data-testid="focus-modal-resize-handle-' + d + '"]');
                cursors[d] = getComputedStyle(h).cursor;
              }
              const closeBtn = Array.from(modal.querySelectorAll('.acp-focus-header button')).pop();
              const cr = closeBtn.getBoundingClientRect();
              const hitClose = document.elementFromPoint(cr.left + cr.width / 2, cr.top + cr.height / 2);
              return {
                dirs: dirs.filter((d) => Boolean(modal.querySelector('[data-testid="focus-modal-resize-handle-' + d + '"]'))),
                cursors,
                closeBtnClickable: hitClose === closeBtn || closeBtn.contains(hitClose),
              };
            })()`);
            expect(handlesCheck.dirs).toHaveLength(8);
            expect(handlesCheck.cursors.n).toBe('ns-resize');
            expect(handlesCheck.cursors.e).toBe('ew-resize');
            expect(handlesCheck.cursors.se).toBe('nwse-resize');
            expect(handlesCheck.cursors.ne).toBe('nesw-resize');
            expect(handlesCheck.closeBtnClickable).toBe(true);

            // Drag SE handle (+140, +100) -> symmetric +280w, +200h -> ~1120x920 (breaks 840x720 limit!)
            await dragHandle('acp-focus-modal', 'se', 140, 100);
            const singleAfterDrag = await getModalBox('acp-focus-modal');
            expect(singleAfterDrag.width).toBeGreaterThan(1050);
            expect(singleAfterDrag.height).toBeGreaterThan(860);
            expect(singleAfterDrag.customSize).toBe('true');

            // Close and reopen -> remembers custom acp-single size
            await page.evalJson(`(async () => {
              const modal = document.querySelector('[data-testid="acp-focus-modal"]');
              modal.querySelector('[data-testid="acp-focus-close-btn"]').click();
              await new Promise((r) => setTimeout(r, 120));
              if (document.querySelector('[data-testid="acp-focus-modal"]')) {
                throw new Error('ACP focus modal did not close');
              }
              document.querySelector('[data-session-id="acp-322-session"] .acp-focus-btn').click();
              await new Promise((r) => setTimeout(r, 220));
              return true;
            })()`);
            const singleReopened = await getModalBox('acp-focus-modal');
            expect(singleReopened.width).toBe(singleAfterDrag.width);
            expect(singleReopened.height).toBe(singleAfterDrag.height);

            // 2. Toggle Split open -> switches to acp-split default (1440x840) independently!
            await page.evalJson(`(async () => {
              const modal = document.querySelector('[data-testid="acp-focus-modal"]');
              modal.querySelector('[data-testid="acp-focus-split-toggle-btn"]').click();
              await new Promise((r) => setTimeout(r, 260));
              return true;
            })()`);
            const splitInitial = await getModalBox('acp-focus-modal');
            expect(splitInitial.width).toBe(1440);
            expect(splitInitial.height).toBe(840);

            // Drag E and S (or NE) handle to enlarge split beyond 1440x840 (sweep over HTML iframe!)
            await dragHandle('acp-focus-modal', 'se', 160, 80, true);
            const splitAfterDrag = await getModalBox('acp-focus-modal');
            expect(splitAfterDrag.width).toBeGreaterThan(1650);
            expect(splitAfterDrag.height).toBeGreaterThan(940);
            await maybeCaptureScreenshot(page.cdp, 'issue-322-acp-split-resized.png');

            // Verify double-clicking title does NOT toggle maximize
            await page.evalJson(`(async () => {
              const titleEl = document.querySelector('[data-testid="acp-focus-modal"] [data-testid="acp-card-title"]');
              titleEl.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
              await new Promise((r) => setTimeout(r, 100));
              return true;
            })()`);
            expect((await getModalBox('acp-focus-modal')).maximized).toBe('false');

            // Click Maximize button -> fills calc(100vw - 24px) x calc(100vh - 24px) = 1896 x 1056
            await page.evalJson(`(async () => {
              document.querySelector('[data-testid="acp-focus-maximize-btn"]').click();
              await new Promise((r) => setTimeout(r, 260));
              return true;
            })()`);
            const splitMaximized = await getModalBox('acp-focus-modal');
            expect(splitMaximized.maximized).toBe('true');
            expect(splitMaximized.width).toBe(1896);
            expect(splitMaximized.height).toBe(1056);
            await maybeCaptureScreenshot(page.cdp, 'issue-322-acp-split-maximized.png');

            // Handles hidden while maximized
            const handlesHidden = await page.evalJson<boolean>(
              `!document.querySelector('[data-testid="acp-focus-modal"] [data-testid="focus-modal-resize-handle-se"]')`,
            );
            expect(handlesHidden).toBe(true);

            // Double-click blank header area -> restores to user's custom split size (not overwritten!)
            await page.evalJson(`(async () => {
              const headerTop = document.querySelector('[data-testid="acp-focus-modal"] .acp-focus-header-top');
              headerTop.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
              await new Promise((r) => setTimeout(r, 260));
              return true;
            })()`);
            const splitRestored = await getModalBox('acp-focus-modal');
            expect(splitRestored.maximized).toBe('false');
            expect(splitRestored.width).toBe(splitAfterDrag.width);
            expect(splitRestored.height).toBe(splitAfterDrag.height);

            // Close ACP Focus Modal
            await page.evalJson(`(async () => {
              const modal = document.querySelector('[data-testid="acp-focus-modal"]');
              modal.querySelector('[data-testid="acp-focus-close-btn"]').click();
              await new Promise((r) => setTimeout(r, 120));
              if (document.querySelector('[data-testid="acp-focus-modal"]')) {
                throw new Error('ACP focus modal did not close before opening artifact focus');
              }
              return true;
            })()`);

            // 3. Open ArtifactFocusModal (HTML prototype) -> verify default 1060x840, drag NW beyond limit across iframe
            await page.evalJson(`(async () => {
              const btn = document.querySelector('.widget-frame[data-widget-id="com.pulsehub.artifact.proto-322"] [data-testid="artifact-focus-btn"]');
              if (!btn) throw new Error('Missing artifact focus button');
              btn.click();
              await new Promise((r) => setTimeout(r, 220));
              return true;
            })()`);
            const artifactInitial = await getModalBox('artifact-focus-modal');
            expect(artifactInitial.width).toBe(1060);
            expect(artifactInitial.height).toBe(840);

            // Drag NW handle (-160, -80) -> symmetric enlargement + sweep over HTML iframe
            await dragHandle('artifact-focus-modal', 'nw', -160, -80, true);
            const artifactAfterDrag = await getModalBox('artifact-focus-modal');
            expect(artifactAfterDrag.width).toBeGreaterThan(1300);
            expect(artifactAfterDrag.height).toBeGreaterThan(940);
            await maybeCaptureScreenshot(page.cdp, 'issue-322-artifact-resized.png');

            // Verify iframe pointer-events restored after drag
            const iframeInteractive = await page.evalJson<boolean>(`(() => {
              const iframe = document.querySelector('[data-testid="artifact-focus-modal"] iframe');
              return Boolean(iframe && getComputedStyle(iframe).pointerEvents !== 'none');
            })()`);
            expect(iframeInteractive).toBe(true);

            // Close and reopen ArtifactFocusModal -> remembers custom artifact size
            await page.evalJson(`(async () => {
              document.querySelector('[data-testid="artifact-focus-close-btn"]').click();
              await new Promise((r) => setTimeout(r, 120));
              document.querySelector('.widget-frame[data-widget-id="com.pulsehub.artifact.proto-322"] [data-testid="artifact-focus-btn"]').click();
              await new Promise((r) => setTimeout(r, 200));
              return true;
            })()`);
            const artifactReopened = await getModalBox('artifact-focus-modal');
            expect(artifactReopened.width).toBe(artifactAfterDrag.width);
            expect(artifactReopened.height).toBe(artifactAfterDrag.height);

            // Click Maximize on ArtifactFocusModal -> 1896 x 1056
            await page.evalJson(`(async () => {
              document.querySelector('[data-testid="artifact-focus-maximize-btn"]').click();
              await new Promise((r) => setTimeout(r, 260));
              return true;
            })()`);
            const artifactMax = await getModalBox('artifact-focus-modal');
            expect(artifactMax.maximized).toBe('true');
            expect(artifactMax.width).toBe(1896);
            expect(artifactMax.height).toBe(1056);
            await maybeCaptureScreenshot(page.cdp, 'issue-322-artifact-maximized.png');

            // Restore via button -> back to custom size
            await page.evalJson(`(async () => {
              document.querySelector('[data-testid="artifact-focus-maximize-btn"]').click();
              await new Promise((r) => setTimeout(r, 260));
              return true;
            })()`);
            const artifactRestored = await getModalBox('artifact-focus-modal');
            expect(artifactRestored.maximized).toBe('false');
            expect(artifactRestored.width).toBe(artifactAfterDrag.width);
            expect(artifactRestored.height).toBe(artifactAfterDrag.height);

            // 4. Shrink viewport to 1280x720 -> custom size clamps cleanly without overflowing screen
            await page.cdp.send('Emulation.setDeviceMetricsOverride', {
              width: 1280,
              height: 720,
              deviceScaleFactor: 1,
              mobile: false,
            });
            await page.evalJson(`(() => {
              window.dispatchEvent(new Event('resize'));
              return true;
            })()`);
            await sleep(240);
            const artifactClamped = await getModalBox('artifact-focus-modal');
            expect(artifactClamped.width).toBeLessThanOrEqual(1256);
            expect(artifactClamped.height).toBeLessThanOrEqual(696);

            // Verify 3 independent storage keys exist and zero console/page errors occurred
            const storedKeys = await page.evalJson<{
              acpSingle: string | null;
              acpSplit: string | null;
              artifact: string | null;
            }>(`(() => ({
              acpSingle: localStorage.getItem(${JSON.stringify(SIZE_KEY_ACP_SINGLE)}),
              acpSplit: localStorage.getItem(${JSON.stringify(SIZE_KEY_ACP_SPLIT)}),
              artifact: localStorage.getItem(${JSON.stringify(SIZE_KEY_ARTIFACT)}),
            }))()`);
            expect(storedKeys.acpSingle).not.toBeNull();
            expect(storedKeys.acpSplit).not.toBeNull();
            expect(storedKeys.artifact).not.toBeNull();
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1920, height: 1080, deviceScaleFactor: 1 } },
        );
      });
    },
    60_000,
  );
});
