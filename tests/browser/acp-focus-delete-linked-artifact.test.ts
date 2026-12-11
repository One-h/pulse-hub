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

async function captureScreenshot(
  cdp: { send<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> },
  filename: string,
): Promise<void> {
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

async function pressEscape(cdp: {
  send: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
}) {
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27,
  });
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27,
  });
}

function buildIssue342Fixture() {
  const canvases = [{ id: 'default', name: '默认画布', sortOrder: 0 }];

  const customWidgets = [
    {
      manifest: {
        schemaVersion: '1.0',
        id: 'com.pulsehub.artifact.arch-brief',
        name: '架构重构简报',
        version: '0.3.0',
        author: 'acp:canvas_deliver',
        renderer: 'schema',
        defaultSize: { w: 460, h: 320 },
        topics: [],
        sources: [],
        permissions: { network: [], commands: [] },
        configSchema: {},
        actions: [],
        allowAiRead: true,
        artifact: {
          kind: 'rich',
          artifactId: 'arch-brief',
          sourceSessionId: 'acp-342-session',
          version: 3,
          archivedAt: null,
        },
      },
      logicJs: 'export function toContext(state) { return state; }',
      viewJs: 'export function render() { return false; }',
      viewHtml: null,
    },
    {
      manifest: {
        schemaVersion: '1.0',
        id: 'com.pulsehub.artifact.api-pr',
        name: '接口收敛 PR',
        version: '0.2.0',
        author: 'acp:canvas_deliver',
        renderer: 'schema',
        defaultSize: { w: 460, h: 320 },
        topics: [],
        sources: [],
        permissions: { network: [], commands: [] },
        configSchema: {},
        actions: [],
        allowAiRead: true,
        artifact: {
          kind: 'pr',
          artifactId: 'api-pr',
          sourceSessionId: 'acp-342-session',
          version: 2,
          archivedAt: null,
        },
      },
      logicJs: 'export function toContext(state) { return state; }',
      viewJs: 'export function render() { return false; }',
      viewHtml: null,
    },
    {
      manifest: {
        schemaVersion: '1.0',
        id: 'com.pulsehub.artifact.draft-notes',
        name: '中间排查草稿',
        version: '0.1.0',
        author: 'acp:canvas_deliver',
        renderer: 'schema',
        defaultSize: { w: 440, h: 300 },
        topics: [],
        sources: [],
        permissions: { network: [], commands: [] },
        configSchema: {},
        actions: [],
        allowAiRead: true,
        artifact: {
          kind: 'markdown',
          artifactId: 'draft-notes',
          sourceSessionId: 'acp-342-session',
          version: 1,
          archivedAt: null,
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
        name: '发布核验清单',
        version: '0.1.0',
        author: 'acp:canvas_deliver',
        renderer: 'schema',
        defaultSize: { w: 440, h: 300 },
        topics: [],
        sources: [],
        permissions: { network: [], commands: [] },
        configSchema: {},
        actions: [],
        allowAiRead: true,
        artifact: {
          kind: 'markdown',
          artifactId: 'rollout-doc',
          sourceSessionId: 'acp-342-session',
          version: 1,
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
        widgetId: 'com.pulsehub.artifact.arch-brief',
        x: 520,
        y: 60,
        w: 440,
        h: 300,
        visible: true,
        zIndex: 2,
        pinned: false,
      },
      {
        canvasId: 'default',
        widgetId: 'com.pulsehub.artifact.api-pr',
        x: 520,
        y: 380,
        w: 440,
        h: 300,
        visible: true,
        zIndex: 3,
        pinned: false,
      },
      {
        canvasId: 'default',
        widgetId: 'com.pulsehub.artifact.draft-notes',
        x: 990,
        y: 60,
        w: 420,
        h: 280,
        visible: true,
        zIndex: 4,
        pinned: false,
      },
      {
        canvasId: 'default',
        widgetId: 'com.pulsehub.artifact.rollout-doc',
        x: 990,
        y: 360,
        w: 420,
        h: 280,
        visible: true,
        zIndex: 5,
        pinned: false,
      },
    ],
  };

  const states = {
    'com.pulsehub.artifact.arch-brief': {
      title: '架构重构简报',
      subtitle: '核心模块边界与稳定性验收',
      badge: 'v3',
      badgeTone: 'accent',
      updatedAt: 1_700_000_004_000,
      blocks: [
        {
          type: 'metrics',
          columns: 2,
          items: [
            { label: '交付阶段', value: '待合入', tone: 'accent' },
            { label: '静止能耗', value: '0 FPS', tone: 'success' },
          ],
        },
        {
          type: 'markdown',
          content: '### 简报结论\n\n支持直接在专注模式顶栏或分屏右侧清理冗余产物。',
        },
      ],
    },
    'com.pulsehub.artifact.api-pr': {
      title: '接口收敛 PR',
      subtitle: 'feat/issue-342-acp-focus-delete-linked-artifact',
      badge: 'PR #342',
      badgeTone: 'accent',
      updatedAt: 1_700_000_003_000,
      blocks: [
        {
          type: 'markdown',
          content: '### 变更范围\n\n- 胶囊栏无嵌套按钮快捷删除\n- 分屏顶栏删除按钮\n- 确认弹窗层级与 `Esc` 保护',
        },
      ],
    },
    'com.pulsehub.artifact.draft-notes': {
      title: '中间排查草稿',
      updatedAt: 1_700_000_002_000,
      blocks: [
        {
          type: 'markdown',
          content: '### 中间草稿\n\n待清理的过程记录。',
        },
      ],
    },
    'com.pulsehub.artifact.rollout-doc': {
      title: '发布核验清单',
      updatedAt: 1_700_000_001_000,
      blocks: [
        {
          type: 'markdown',
          content: '### 发布前检查\n\n1. 确认关联产物列表实时同步。\n2. 清空后恢复纯对话专注视图。',
        },
      ],
    },
  };

  const sessions = [
    {
      sessionId: 'acp-342-session',
      canvasId: 'default',
      title: '产物清理协作会话',
      engine: 'claude',
      cwd: '/workspace/pulse-hub',
      x: 40,
      y: 60,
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
          text: '请整理架构简报、PR 说明和上线核验清单，中间草稿确认后我会在专注模式直接删掉。',
          ts: 2001,
        },
        {
          id: 'a-1',
          kind: 'assistant',
          text: '已生成 4 张关联产物卡片，你可以在顶栏关联产物胶囊或右侧分屏顶栏直接删除不需要的产物。',
          ts: 2002,
        },
      ],
    },
  ];

  return { canvases, customWidgets, layoutsByCanvas, states, sessions };
}

describe('L3: ACP Focus Linked Artifacts Direct Deletion & Focus Flow (#342)', () => {
  browserIt(
    'deletes linked artifacts from pill bar and split pane header with top-most ConfirmModal, Esc isolation, smooth adjacent switching, and empty collapse',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 350 });
            const fixture = buildIssue342Fixture();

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

            // 1. Open ACP Focus and expand split on first artifact (arch-brief)
            const initial = await page.evalJson<{
              pillCount: number;
              pillIds: (string | null)[];
              nestedButtons: number;
              paneWidgetId: string | null;
              toggleText: string;
            }>(`(async () => {
              const waitFor = async (fn, ms = 8000) => {
                const end = Date.now() + ms;
                while (Date.now() < end) {
                  const v = fn();
                  if (v) return v;
                  await new Promise((r) => setTimeout(r, 40));
                }
                throw new Error('Timed out waiting for focus modal');
              };
              const focusBtn = await waitFor(() =>
                document.querySelector('[data-session-id="acp-342-session"] .acp-focus-btn'),
              );
              focusBtn.click();
              const modal = await waitFor(() => document.querySelector('[data-testid="acp-focus-modal"]'));
              const firstSelectBtn = await waitFor(() =>
                modal.querySelector('[data-testid="acp-focus-artifact-pill"][data-widget-id="com.pulsehub.artifact.arch-brief"] [data-testid="acp-focus-artifact-pill-select"]'),
              );
              firstSelectBtn.click();
              await waitFor(
                () =>
                  modal.getAttribute('data-split-open') === 'true' &&
                  modal.querySelector('[data-testid="acp-focus-artifact-pane"]'),
              );
              await new Promise((r) => setTimeout(r, 180));
              const pills = Array.from(modal.querySelectorAll('[data-testid="acp-focus-artifact-pill"]'));
              return {
                pillCount: pills.length,
                pillIds: pills.map((p) => p.getAttribute('data-widget-id')),
                nestedButtons: modal.querySelectorAll('button button').length,
                paneWidgetId: modal.querySelector('[data-testid="acp-focus-artifact-pane"]')?.getAttribute('data-widget-id') ?? null,
                toggleText: (modal.querySelector('[data-testid="acp-focus-split-toggle-btn"]')?.textContent || '').trim(),
              };
            })()`);

            expect(initial.pillCount).toBe(4);
            expect(initial.pillIds).toEqual([
              'com.pulsehub.artifact.arch-brief',
              'com.pulsehub.artifact.api-pr',
              'com.pulsehub.artifact.draft-notes',
              'com.pulsehub.artifact.rollout-doc',
            ]);
            expect(initial.nestedButtons).toBe(0);
            expect(initial.paneWidgetId).toBe('com.pulsehub.artifact.arch-brief');
            expect(initial.toggleText).toContain('4');

            // 2. Hover non-current pill (draft-notes) -> delete button transitions from opacity 0 to visible; capture screenshot
            const beforeHoverOpacity = await page.evalJson<number>(`(() => {
              const pill = document.querySelector('[data-testid="acp-focus-artifact-pill"][data-widget-id="com.pulsehub.artifact.draft-notes"]');
              pill.scrollIntoView({ block: 'nearest', inline: 'nearest' });
              const delBtn = pill.querySelector('[data-testid="acp-focus-artifact-pill-delete"]');
              return Number.parseFloat(getComputedStyle(delBtn).opacity);
            })()`);
            expect(beforeHoverOpacity).toBe(0);

            const draftPillBox = await page.evalJson<{ x: number; y: number }>(`(() => {
              const delBtn = document.querySelector('[data-testid="acp-focus-artifact-pill"][data-widget-id="com.pulsehub.artifact.draft-notes"] [data-testid="acp-focus-artifact-pill-delete"]');
              const r = delBtn.getBoundingClientRect();
              return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
            })()`);
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: draftPillBox.x,
              y: draftPillBox.y,
            });

            const hoverCheck = await page.evalJson<{ opacity: number; dangerColorOnHover: string }>(`(async () => {
              const delBtn = document.querySelector('[data-testid="acp-focus-artifact-pill"][data-widget-id="com.pulsehub.artifact.draft-notes"] [data-testid="acp-focus-artifact-pill-delete"]');
              const end = Date.now() + 2000;
              let cs = getComputedStyle(delBtn);
              let opacity = Number.parseFloat(cs.opacity);
              while (opacity < 0.78 && Date.now() < end) {
                await new Promise((r) => setTimeout(r, 25));
                cs = getComputedStyle(delBtn);
                opacity = Number.parseFloat(cs.opacity);
              }
              return {
                opacity,
                dangerColorOnHover: cs.color,
              };
            })()`);
            expect(hoverCheck.opacity).toBeGreaterThanOrEqual(0.78);

            await captureScreenshot(page.cdp, 'issue-342-pill-hover-delete.png');

            // 3. Click pill delete on non-current item -> ConfirmModal opens ABOVE AcpFocusModal without switching preview; Esc closes ONLY ConfirmModal
            const normalStackCheck = await page.evalJson<{
              confirmOpen: boolean;
              paneStillArchBrief: boolean;
              confirmZ: number;
              focusZ: number;
              topMostHitsConfirm: boolean;
            }>(`(async () => {
              const delBtn = document.querySelector('[data-testid="acp-focus-artifact-pill"][data-widget-id="com.pulsehub.artifact.draft-notes"] [data-testid="acp-focus-artifact-pill-delete"]');
              delBtn.click();
              await new Promise((r) => setTimeout(r, 140));
              const confirmBackdrop = document.querySelector('[data-testid="confirm-modal-backdrop"]');
              const confirmModal = document.querySelector('[data-testid="confirm-modal"]');
              const focusBackdrop = document.querySelector('[data-testid="acp-focus-modal"]')?.parentElement;
              const cr = confirmModal?.getBoundingClientRect();
              const hitEl = cr ? document.elementFromPoint(cr.left + cr.width / 2, cr.top + cr.height / 2) : null;
              return {
                confirmOpen: Boolean(confirmModal),
                paneStillArchBrief:
                  document.querySelector('[data-testid="acp-focus-artifact-pane"]')?.getAttribute('data-widget-id') ===
                  'com.pulsehub.artifact.arch-brief',
                confirmZ: confirmBackdrop ? Number.parseInt(getComputedStyle(confirmBackdrop).zIndex || '0', 10) : 0,
                focusZ: focusBackdrop ? Number.parseInt(getComputedStyle(focusBackdrop).zIndex || '0', 10) : 0,
                topMostHitsConfirm: Boolean(confirmModal && hitEl && confirmModal.contains(hitEl)),
              };
            })()`);

            expect(normalStackCheck.confirmOpen).toBe(true);
            expect(normalStackCheck.paneStillArchBrief).toBe(true);
            expect(normalStackCheck.confirmZ).toBeGreaterThan(normalStackCheck.focusZ);
            expect(normalStackCheck.topMostHitsConfirm).toBe(true);

            await pressEscape(page.cdp);
            await sleep(140);

            const afterNormalEsc = await page.evalJson<{
              confirmGone: boolean;
              focusStillOpen: boolean;
              pillCount: number;
            }>(`(() => ({
              confirmGone: !document.querySelector('[data-testid="confirm-modal"]'),
              focusStillOpen: Boolean(document.querySelector('[data-testid="acp-focus-modal"]')),
              pillCount: document.querySelectorAll('[data-testid="acp-focus-artifact-pill"]').length,
            }))()`);
            expect(afterNormalEsc).toEqual({
              confirmGone: true,
              focusStillOpen: true,
              pillCount: 4,
            });

            // 4. Maximize AcpFocusModal -> trigger delete -> ConfirmModal stays strictly on top -> screenshot -> Esc closes only ConfirmModal
            const maxStackCheck = await page.evalJson<{
              maximized: string | null;
              confirmOpen: boolean;
              topMostHitsConfirm: boolean;
            }>(`(async () => {
              document.querySelector('[data-testid="acp-focus-maximize-btn"]').click();
              await new Promise((r) => setTimeout(r, 220));
              const delBtn = document.querySelector('[data-testid="acp-focus-artifact-pill"][data-widget-id="com.pulsehub.artifact.draft-notes"] [data-testid="acp-focus-artifact-pill-delete"]');
              delBtn.click();
              await new Promise((r) => setTimeout(r, 180));
              const modal = document.querySelector('[data-testid="acp-focus-modal"]');
              const confirmModal = document.querySelector('[data-testid="confirm-modal"]');
              const cr = confirmModal?.getBoundingClientRect();
              const hitEl = cr ? document.elementFromPoint(cr.left + cr.width / 2, cr.top + cr.height / 2) : null;
              return {
                maximized: modal?.getAttribute('data-maximized') ?? null,
                confirmOpen: Boolean(confirmModal),
                topMostHitsConfirm: Boolean(confirmModal && hitEl && confirmModal.contains(hitEl)),
              };
            })()`);
            expect(maxStackCheck).toEqual({
              maximized: 'true',
              confirmOpen: true,
              topMostHitsConfirm: true,
            });

            await captureScreenshot(page.cdp, 'issue-342-confirm-modal-maximized.png');

            await pressEscape(page.cdp);
            await sleep(140);

            const afterMaxEsc = await page.evalJson<{
              confirmGone: boolean;
              focusStillOpen: boolean;
              stillMaximized: string | null;
            }>(`(() => ({
              confirmGone: !document.querySelector('[data-testid="confirm-modal"]'),
              focusStillOpen: Boolean(document.querySelector('[data-testid="acp-focus-modal"]')),
              stillMaximized: document.querySelector('[data-testid="acp-focus-modal"]')?.getAttribute('data-maximized') ?? null,
            }))()`);
            expect(afterMaxEsc).toEqual({
              confirmGone: true,
              focusStillOpen: true,
              stillMaximized: 'true',
            });

            // Restore from maximized for clean split screenshots
            await page.evalJson(`(async () => {
              document.querySelector('[data-testid="acp-focus-maximize-btn"]').click();
              await new Promise((r) => setTimeout(r, 220));
              return true;
            })()`);

            // 5. Confirm delete of NON-CURRENT item (draft-notes) -> preview stays on arch-brief, count drops 4 -> 3
            const afterDeleteNonCurrent = await page.evalJson<{
              pillIds: (string | null)[];
              paneWidgetId: string | null;
              toggleText: string;
            }>(`(async () => {
              document.querySelector('[data-testid="acp-focus-artifact-pill"][data-widget-id="com.pulsehub.artifact.draft-notes"] [data-testid="acp-focus-artifact-pill-delete"]').click();
              await new Promise((r) => setTimeout(r, 120));
              document.querySelector('[data-testid="confirm-modal-confirm"]').click();
              await new Promise((r) => setTimeout(r, 180));
              const modal = document.querySelector('[data-testid="acp-focus-modal"]');
              return {
                pillIds: Array.from(modal.querySelectorAll('[data-testid="acp-focus-artifact-pill"]')).map((p) => p.getAttribute('data-widget-id')),
                paneWidgetId: modal.querySelector('[data-testid="acp-focus-artifact-pane"]')?.getAttribute('data-widget-id') ?? null,
                toggleText: (modal.querySelector('[data-testid="acp-focus-split-toggle-btn"]')?.textContent || '').trim(),
              };
            })()`);
            expect(afterDeleteNonCurrent.pillIds).toEqual([
              'com.pulsehub.artifact.arch-brief',
              'com.pulsehub.artifact.api-pr',
              'com.pulsehub.artifact.rollout-doc',
            ]);
            expect(afterDeleteNonCurrent.paneWidgetId).toBe('com.pulsehub.artifact.arch-brief');
            expect(afterDeleteNonCurrent.toggleText).toContain('3');

            // 6. Select middle item (api-pr), delete via RIGHT PANE HEADER delete button -> switches forward to rollout-doc (count 3 -> 2)
            const afterDeleteMiddle = await page.evalJson<{
              pillIds: (string | null)[];
              paneWidgetId: string | null;
              selectedPillId: string | null;
              toggleText: string;
            }>(`(async () => {
              const modal = document.querySelector('[data-testid="acp-focus-modal"]');
              modal.querySelector('[data-testid="acp-focus-artifact-pill"][data-widget-id="com.pulsehub.artifact.api-pr"] [data-testid="acp-focus-artifact-pill-select"]').click();
              await new Promise((r) => setTimeout(r, 140));
              modal.querySelector('[data-testid="acp-focus-artifact-delete-btn"]').click();
              await new Promise((r) => setTimeout(r, 120));
              document.querySelector('[data-testid="confirm-modal-confirm"]').click();
              await new Promise((r) => setTimeout(r, 180));
              const selectedPill = modal.querySelector('[data-testid="acp-focus-artifact-pill"][data-selected="true"]');
              return {
                pillIds: Array.from(modal.querySelectorAll('[data-testid="acp-focus-artifact-pill"]')).map((p) => p.getAttribute('data-widget-id')),
                paneWidgetId: modal.querySelector('[data-testid="acp-focus-artifact-pane"]')?.getAttribute('data-widget-id') ?? null,
                selectedPillId: selectedPill?.getAttribute('data-widget-id') ?? null,
                toggleText: (modal.querySelector('[data-testid="acp-focus-split-toggle-btn"]')?.textContent || '').trim(),
              };
            })()`);
            expect(afterDeleteMiddle.pillIds).toEqual([
              'com.pulsehub.artifact.arch-brief',
              'com.pulsehub.artifact.rollout-doc',
            ]);
            expect(afterDeleteMiddle.paneWidgetId).toBe('com.pulsehub.artifact.rollout-doc');
            expect(afterDeleteMiddle.selectedPillId).toBe('com.pulsehub.artifact.rollout-doc');
            expect(afterDeleteMiddle.toggleText).toContain('2');

            await captureScreenshot(page.cdp, 'issue-342-after-delete-switched.png');

            // 7. Delete currently previewed TAIL item (rollout-doc, index 1 of 2) -> falls back to previous item (arch-brief), count 2 -> 1
            const afterDeleteTail = await page.evalJson<{
              pillIds: (string | null)[];
              paneWidgetId: string | null;
              selectedPillId: string | null;
              toggleText: string;
            }>(`(async () => {
              const modal = document.querySelector('[data-testid="acp-focus-modal"]');
              modal.querySelector('[data-testid="acp-focus-artifact-delete-btn"]').click();
              await new Promise((r) => setTimeout(r, 120));
              document.querySelector('[data-testid="confirm-modal-confirm"]').click();
              await new Promise((r) => setTimeout(r, 180));
              const selectedPill = modal.querySelector('[data-testid="acp-focus-artifact-pill"][data-selected="true"]');
              return {
                pillIds: Array.from(modal.querySelectorAll('[data-testid="acp-focus-artifact-pill"]')).map((p) => p.getAttribute('data-widget-id')),
                paneWidgetId: modal.querySelector('[data-testid="acp-focus-artifact-pane"]')?.getAttribute('data-widget-id') ?? null,
                selectedPillId: selectedPill?.getAttribute('data-widget-id') ?? null,
                toggleText: (modal.querySelector('[data-testid="acp-focus-split-toggle-btn"]')?.textContent || '').trim(),
              };
            })()`);
            expect(afterDeleteTail.pillIds).toEqual(['com.pulsehub.artifact.arch-brief']);
            expect(afterDeleteTail.paneWidgetId).toBe('com.pulsehub.artifact.arch-brief');
            expect(afterDeleteTail.selectedPillId).toBe('com.pulsehub.artifact.arch-brief');
            expect(afterDeleteTail.toggleText).toContain('1');

            // 8. Delete the FINAL remaining artifact (arch-brief) -> automatically collapses split and hides pill bar & toggle button
            const afterDeleteLast = await page.evalJson<{
              focusStillOpen: boolean;
              layoutMode: string | null;
              splitOpen: string | null;
              linkedCount: string | null;
              hasPillBar: boolean;
              hasToggleBtn: boolean;
              hasArtifactPane: boolean;
              savedLayoutCount: number;
              canvasWidgetFrameCount: number;
            }>(`(async () => {
              const modal = document.querySelector('[data-testid="acp-focus-modal"]');
              modal.querySelector('[data-testid="acp-focus-artifact-delete-btn"]').click();
              await new Promise((r) => setTimeout(r, 120));
              document.querySelector('[data-testid="confirm-modal-confirm"]').click();
              await new Promise((r) => setTimeout(r, 220));
              const savedLayouts = JSON.parse(localStorage.getItem(${JSON.stringify(PREVIEW_LAYOUTS_BY_CANVAS_KEY)}) || '{}');
              return {
                focusStillOpen: Boolean(document.querySelector('[data-testid="acp-focus-modal"]')),
                layoutMode: modal.getAttribute('data-layout-mode'),
                splitOpen: modal.getAttribute('data-split-open'),
                linkedCount: modal.getAttribute('data-linked-artifact-count'),
                hasPillBar: Boolean(modal.querySelector('[data-testid="acp-focus-linked-artifacts-bar"]')),
                hasToggleBtn: Boolean(modal.querySelector('[data-testid="acp-focus-split-toggle-btn"]')),
                hasArtifactPane: Boolean(modal.querySelector('[data-testid="acp-focus-artifact-pane"]')),
                savedLayoutCount: Array.isArray(savedLayouts.default) ? savedLayouts.default.length : -1,
                canvasWidgetFrameCount: document.querySelectorAll('.widget-frame[data-widget-id^="com.pulsehub.artifact."]').length,
              };
            })()`);
            expect(afterDeleteLast).toEqual({
              focusStillOpen: true,
              layoutMode: 'single',
              splitOpen: 'false',
              linkedCount: '0',
              hasPillBar: false,
              hasToggleBtn: false,
              hasArtifactPane: false,
              savedLayoutCount: 0,
              canvasWidgetFrameCount: 0,
            });

            // 9. Verify stationary 0 FPS (no continuous RAF ticks at rest) and 0 console/page errors
            const idleTicks = await page.evalJson<number>(`(async () => {
              let ticks = 0;
              const orig = window.requestAnimationFrame;
              window.requestAnimationFrame = function(cb) {
                ticks += 1;
                return orig.call(window, cb);
              };
              await new Promise((r) => setTimeout(r, 250));
              window.requestAnimationFrame = orig;
              return ticks;
            })()`);
            expect(idleTicks).toBe(0);
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1560, height: 940, deviceScaleFactor: 1 } },
        );
      });
    },
    60_000,
  );
});
