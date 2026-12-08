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
const CAPTURE_EVIDENCE = process.env.CAPTURE_ISSUE_224_EVIDENCE === '1';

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

async function seedCommandPaletteWorkspace(
  page: HeadlessPageSession,
  locale: 'zh-CN' | 'en-US' = 'zh-CN',
): Promise<void> {
  await page.evalJson(`(() => {
    localStorage.clear();
    localStorage.setItem('pulse-hub:desktop-settings-preview', JSON.stringify({
      activeCanvasId: 'default',
      locale: ${JSON.stringify(locale)},
    }));
    localStorage.setItem('pulse-hub:theme-id', 'obsidian');
    localStorage.setItem('pulse-hub:developer-mode', 'false');

    const canvases = [
      { id: 'default', name: '默认画布', sortOrder: 0 },
      { id: 'focus', name: '专注雷达', sortOrder: 1 },
      { id: 'release-ops', name: '发布值班室', sortOrder: 2 },
    ];
    localStorage.setItem('pulse-hub:preview:canvases', JSON.stringify(canvases));

    const artifactGraph = {
      package: {
        manifest: {
          schemaVersion: '1.0.0',
          id: 'com.pulsehub.artifact.cmd-palette-graph',
          name: '命令面板研发图谱',
          version: '1.0.0',
          author: 'Pulse Hub',
          renderer: 'schema',
          topics: ['hub.graph.patched'],
          defaultSize: { w: 500, h: 320 },
          permissions: { network: [] },
          sources: [],
          actions: [],
          artifact: {
            kind: 'graph',
            artifactId: 'cmd-palette-graph',
            sourceSessionId: 'acp-focus-alpha',
            version: 1,
          },
        },
        logicJs: 'export function onEvent(e, s) { return s; }',
      },
      state: {
        widgetId: 'com.pulsehub.artifact.cmd-palette-graph',
        state: {
          title: '命令面板研发图谱',
          summary: 'Cmd+K 检索、跨画布定位与快捷键闭环',
          graph: {
            artifactId: 'cmd-palette-graph',
            activeBranchId: 'main',
            branches: [
              {
                branchId: 'main',
                title: 'main',
                sourceSessionId: 'acp-focus-alpha',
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
                  op: { op: 'upsert_group', id: 'g1', title: '检索引擎', tone: 'info' },
                },
                {
                  seq: 2,
                  branchId: 'main',
                  ts: 1700000002000,
                  actor: 'Claude Code',
                  op: {
                    op: 'add_node',
                    id: 'n1',
                    title: '模糊打分与 5 组归类',
                    summary: '纯函数零依赖实现',
                    status: 'verified',
                    groupId: 'g1',
                  },
                },
              ],
            },
          },
        },
        updatedAt: 1700000010000,
      },
      config: null,
      layout: null,
    };

    const artifactPr = {
      package: {
        manifest: {
          schemaVersion: '1.0.0',
          id: 'com.pulsehub.artifact.pr-command-palette',
          name: 'PR #224 全局命令面板',
          version: '1.0.0',
          author: 'Pulse Hub',
          renderer: 'schema',
          topics: [],
          defaultSize: { w: 420, h: 260 },
          permissions: { network: [] },
          sources: [],
          actions: [],
          artifact: {
            kind: 'pr',
            artifactId: 'pr-command-palette',
            sourceSessionId: 'acp-main-1',
            version: 1,
          },
        },
        logicJs: 'export function onEvent(e, s) { return s; }',
      },
      state: {
        widgetId: 'com.pulsehub.artifact.pr-command-palette',
        state: {
          title: 'PR #224 全局命令面板',
          summary: '一键搜索跳转画布、卡片、对话与快捷动作',
          number: 224,
          status: 'open',
          branch: 'feat/issue-224-command-palette',
          base: 'main',
        },
        updatedAt: 1700000020000,
      },
      config: null,
      layout: null,
    };

    localStorage.setItem(
      'pulse-hub:preview:custom-widgets',
      JSON.stringify([artifactGraph.package, artifactPr.package]),
    );
    localStorage.setItem(
      'pulse-hub:preview:states',
      JSON.stringify({
        [artifactGraph.state.widgetId]: artifactGraph.state.state,
        [artifactPr.state.widgetId]: artifactPr.state.state,
      }),
    );

    const layoutsByCanvas = {
      default: [
        {
          canvasId: 'default',
          widgetId: 'com.pulsehub.pulse-radar',
          x: 60,
          y: 90,
          w: 360,
          h: 220,
          visible: true,
          zIndex: 1,
        },
        {
          canvasId: 'default',
          widgetId: 'com.pulsehub.artifact.pr-command-palette',
          x: 460,
          y: 90,
          w: 420,
          h: 260,
          visible: true,
          zIndex: 2,
        },
      ],
      focus: [
        {
          canvasId: 'focus',
          widgetId: 'com.pulsehub.service-metrics',
          x: 100,
          y: 100,
          w: 360,
          h: 220,
          visible: true,
          zIndex: 1,
        },
        {
          canvasId: 'focus',
          widgetId: 'com.pulsehub.artifact.cmd-palette-graph',
          x: 1420,
          y: 680,
          w: 500,
          h: 320,
          visible: true,
          zIndex: 2,
        },
      ],
      'release-ops': [],
    };
    localStorage.setItem('pulse-hub:preview:layouts-by-canvas', JSON.stringify(layoutsByCanvas));

    const now = Date.now();
    const acpSessions = [
      {
        sessionId: 'acp-main-1',
        canvasId: 'default',
        title: '命令面板体验打磨',
        engine: 'claude',
        cwd: '~/workspace/pulse-hub',
        x: 60,
        y: 360,
        w: 400,
        h: 300,
        visible: true,
        zIndex: 3,
        status: 'running',
        permissionMode: 'ask',
        timeline: [],
        archivedAt: null,
        createdAt: now - 60000,
        updatedAt: now - 1000,
      },
      {
        sessionId: 'acp-focus-alpha',
        canvasId: 'focus',
        title: '跨画布定位联调',
        engine: 'codex',
        cwd: '~/workspace/canvas-core',
        x: 920,
        y: 120,
        w: 400,
        h: 300,
        visible: true,
        zIndex: 3,
        status: 'waiting',
        permissionMode: 'ask',
        timeline: [],
        archivedAt: null,
        createdAt: now - 120000,
        updatedAt: now - 2000,
      },
      {
        sessionId: 'acp-archived-history',
        canvasId: 'release-ops',
        title: '发版清单归档会话',
        engine: 'claude',
        cwd: '~/workspace/release-scripts',
        x: 120,
        y: 140,
        w: 400,
        h: 300,
        visible: false,
        archived: true,
        zIndex: 2,
        status: 'done',
        permissionMode: 'ask',
        timeline: [],
        archivedAt: now - 50000,
        createdAt: now - 200000,
        updatedAt: now - 50000,
      },
    ];
    localStorage.setItem('pulse-hub:preview:acp-sessions', JSON.stringify(acpSessions));
    return true;
  })()`);
}

async function setInputValue(
  page: HeadlessPageSession,
  selector: string,
  value: string,
): Promise<void> {
  await page.evalJson(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    if (!input) throw new Error('Input not found: ' + ${JSON.stringify(selector)});
    const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    proto.set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return input.value;
  })()`);
}

async function dispatchKey(
  page: HeadlessPageSession,
  key: string,
  opts: {
    code?: string;
    metaKey?: boolean;
    ctrlKey?: boolean;
    targetSelector?: string;
  } = {},
): Promise<void> {
  await page.evalJson(`(() => {
    const target = ${
      opts.targetSelector
        ? `document.querySelector(${JSON.stringify(opts.targetSelector)}) || window`
        : 'window'
    };
    target.dispatchEvent(new KeyboardEvent('keydown', {
      key: ${JSON.stringify(key)},
      code: ${JSON.stringify(opts.code ?? '')},
      metaKey: ${Boolean(opts.metaKey)},
      ctrlKey: ${Boolean(opts.ctrlKey)},
      bubbles: true,
      cancelable: true,
    }));
    return true;
  })()`);
}

describe('Tier 2 Browser E2E: Global Command Palette (Issue #224)', () => {
  browserIt(
    'opens via Cmd+K and HUD trigger, filters 5 groups, navigates via keyboard to locate cross-canvas artifacts/sessions, runs quick actions, and restores focus on Esc',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl);
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="hud-command-palette-trigger"]'))`,
              12_000,
            );
            await seedCommandPaletteWorkspace(page, 'zh-CN');
            await page.reload({ ignoreCache: true });
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="hud-command-palette-trigger"]'))`,
              12_000,
            );
            await sleep(450);

            // 1. Focus top HUD settings trigger, then open Command Palette with Cmd+K
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="hud-settings-trigger"]')?.focus();
              return document.activeElement?.getAttribute('data-testid');
            })()`);

            await dispatchKey(page, 'k', { code: 'KeyK', metaKey: true });
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="command-palette-modal"]'))`,
              5_000,
            );
            await sleep(180);

            const defaultOpenState = await page.evalJson<{
              inputFocused: boolean;
              groups: string[];
              itemCount: number;
              visibleText: string;
            }>(`(() => {
              const modal = document.querySelector('[data-testid="command-palette-modal"]');
              const input = document.querySelector('[data-testid="command-palette-input"]');
              const groups = Array.from(document.querySelectorAll('[data-testid^="command-palette-group-"]'))
                .map((el) => el.getAttribute('data-testid').replace('command-palette-group-', ''));
              const items = document.querySelectorAll('[data-testid="command-palette-item"]');
              return {
                inputFocused: document.activeElement === input,
                groups,
                itemCount: items.length,
                visibleText: modal?.textContent || '',
              };
            })()`);

            expect(defaultOpenState.inputFocused).toBe(true);
            expect(defaultOpenState.groups).toContain('actions');
            expect(defaultOpenState.groups).toContain('canvases');
            expect(defaultOpenState.groups).toContain('sessions');
            expect(defaultOpenState.groups).toContain('artifacts');
            expect(defaultOpenState.groups).toContain('widgets');
            expect(defaultOpenState.itemCount).toBeGreaterThanOrEqual(8);
            // Zero technical jargon in default mode
            expect(defaultOpenState.visibleText).not.toContain('com.pulsehub.');
            expect(defaultOpenState.visibleText).not.toContain('canvas-worker');
            expect(defaultOpenState.visibleText).not.toContain('ACP');
            expect(defaultOpenState.visibleText).not.toContain('HITL');

            await maybeCaptureScreenshot(page, 'issue-224-default-open.png');

            // 2. Press Esc to close and verify focus restoration to previous element
            await dispatchKey(page, 'Escape', {
              code: 'Escape',
              targetSelector: '[data-testid="command-palette-input"]',
            });
            await sleep(160);

            const afterEsc = await page.evalJson<{ open: boolean; focusedTestId: string | null }>(
              `(() => ({
                open: document.querySelector('[data-testid="command-palette-modal"]') !== null,
                focusedTestId: document.activeElement?.getAttribute?.('data-testid') ?? null,
              }))()`,
            );
            expect(afterEsc.open).toBe(false);
            expect(afterEsc.focusedTestId).toBe('hud-settings-trigger');

            // 3. Open via top HUD search trigger button click
            await page.evalJson(
              `document.querySelector('[data-testid="hud-command-palette-trigger"]')?.click()`,
            );
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="command-palette-modal"]'))`,
              5_000,
            );
            await sleep(120);

            // 4. Filter by keyword matching multiple groups ("命令面板")
            await setInputValue(page, '[data-testid="command-palette-input"]', '命令面板');
            await sleep(140);

            // Navigate down with ArrowDown to highlight next result
            await dispatchKey(page, 'ArrowDown', {
              code: 'ArrowDown',
              targetSelector: '[data-testid="command-palette-input"]',
            });
            await sleep(100);

            const filteredState = await page.evalJson<{
              itemIds: string[];
              activeItemId: string | null;
              groups: string[];
            }>(`(() => {
              const items = Array.from(document.querySelectorAll('[data-testid="command-palette-item"]'));
              const active = items.find((el) => el.getAttribute('data-active') === 'true');
              const groups = Array.from(document.querySelectorAll('[data-testid^="command-palette-group-"]'))
                .map((el) => el.getAttribute('data-testid').replace('command-palette-group-', ''));
              return {
                itemIds: items.map((el) => el.getAttribute('data-item-id') || ''),
                activeItemId: active?.getAttribute('data-item-id') || null,
                groups,
              };
            })()`);

            expect(filteredState.itemIds).toContain(
              'artifact:com.pulsehub.artifact.cmd-palette-graph:focus',
            );
            expect(filteredState.itemIds).toContain('session:acp-main-1');
            expect(filteredState.activeItemId).not.toBeNull();

            await maybeCaptureScreenshot(page, 'issue-224-search-grouped.png');

            // 5. Filter specifically for the offscreen cross-canvas Living Graph on "专注雷达" (`focus`) and hit Enter
            await setInputValue(page, '[data-testid="command-palette-input"]', '研发图谱');
            await sleep(120);

            await dispatchKey(page, 'Enter', {
              code: 'Enter',
              targetSelector: '[data-testid="command-palette-input"]',
            });
            await sleep(420);

            const afterCrossCanvasLocate = await page.evalJson<{
              paletteClosed: boolean;
              cardVisibleInViewport: boolean;
              isLocateHighlighted: boolean;
              activeTabText: string;
            }>(`(() => {
              const card = document.querySelector('[data-widget-id="com.pulsehub.artifact.cmd-palette-graph"]');
              const rect = card?.getBoundingClientRect();
              const inView = Boolean(
                rect &&
                rect.width > 50 &&
                rect.right > 0 &&
                rect.left < window.innerWidth &&
                rect.bottom > 0 &&
                rect.top < window.innerHeight,
              );
              const activeTab = document.querySelector('[role="tab"].canvas-tab-btn[aria-selected="true"]');
              return {
                paletteClosed: document.querySelector('[data-testid="command-palette-modal"]') === null,
                cardVisibleInViewport: inView,
                isLocateHighlighted: card?.getAttribute('data-locate-highlighted') === 'true',
                activeTabText: activeTab?.textContent || '',
              };
            })()`);

            expect(afterCrossCanvasLocate.paletteClosed).toBe(true);
            expect(afterCrossCanvasLocate.cardVisibleInViewport).toBe(true);
            expect(afterCrossCanvasLocate.isLocateHighlighted).toBe(true);
            expect(afterCrossCanvasLocate.activeTabText).toContain('专注雷达');

            await maybeCaptureScreenshot(page, 'issue-224-cross-canvas-locate.png');

            // 6. Test quick action: open Command Palette -> search "通知规则" -> Enter opens Settings directly on Notifications tab
            await dispatchKey(page, 'k', { code: 'KeyK', metaKey: true });
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="command-palette-modal"]'))`,
              5_000,
            );
            await setInputValue(page, '[data-testid="command-palette-input"]', '通知规则');
            await sleep(100);
            await dispatchKey(page, 'Enter', {
              code: 'Enter',
              targetSelector: '[data-testid="command-palette-input"]',
            });
            await sleep(220);

            const settingsState = await page.evalJson<{
              settingsOpen: boolean;
              paletteClosed: boolean;
            }>(`(() => ({
              settingsOpen: document.querySelector('.settings-modal, [data-testid="settings-modal"]') !== null ||
                document.querySelector('.modal-backdrop:not(.command-palette-backdrop)') !== null,
              paletteClosed: document.querySelector('[data-testid="command-palette-modal"]') === null,
            }))()`);

            expect(settingsState.paletteClosed).toBe(true);
            expect(settingsState.settingsOpen).toBe(true);

            // Close settings modal
            await page.evalJson(`document.querySelector('.modal-backdrop')?.click()`);
            await sleep(150);

            // 7. Test archived AI conversation restore via Command Palette ("发版清单归档会话" on "release-ops")
            await dispatchKey(page, 'k', { code: 'KeyK', metaKey: true });
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="command-palette-modal"]'))`,
              5_000,
            );
            await setInputValue(page, '[data-testid="command-palette-input"]', '发版清单');
            await sleep(100);
            await dispatchKey(page, 'Enter', {
              code: 'Enter',
              targetSelector: '[data-testid="command-palette-input"]',
            });
            await sleep(320);

            const restoredState = await page.evalJson<{
              restoredCardPresent: boolean;
              canvasLabelText: string;
            }>(`(() => ({
              restoredCardPresent: document.querySelector('[data-session-id="acp-archived-history"]') !== null,
              canvasLabelText: document.querySelector('.bottom-dock')?.textContent || '',
            }))()`);

            expect(restoredState.restoredCardPresent).toBe(true);
            expect(restoredState.canvasLabelText).toContain('发布值班室');

            // 8. Test theme switch quick action ("Paper")
            await dispatchKey(page, 'k', { code: 'KeyK', metaKey: true });
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="command-palette-modal"]'))`,
              5_000,
            );
            await setInputValue(page, '[data-testid="command-palette-input"]', 'Paper');
            await sleep(100);
            await dispatchKey(page, 'Enter', {
              code: 'Enter',
              targetSelector: '[data-testid="command-palette-input"]',
            });
            await sleep(160);

            const themeId = await page.evalJson<string | null>(
              `document.documentElement.dataset.theme ?? null`,
            );
            expect(themeId).toBe('paper');

            // Re-open in Paper light theme to verify light-theme visual tokens & contrast
            await dispatchKey(page, 'k', { code: 'KeyK', metaKey: true });
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="command-palette-modal"]'))`,
              5_000,
            );
            await sleep(160);
            await maybeCaptureScreenshot(page, 'issue-224-light-theme.png');
            await dispatchKey(page, 'Escape', {
              code: 'Escape',
              targetSelector: '[data-testid="command-palette-input"]',
            });

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1360, height: 860, deviceScaleFactor: 2 } },
        );
      });
    },
    30_000,
  );

  browserIt(
    'works deterministically under en-US locale (matching English CI runners) with Focus Radar canvas switch and English quick actions',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl);
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="hud-command-palette-trigger"]'))`,
              12_000,
            );
            await seedCommandPaletteWorkspace(page, 'en-US');
            await page.reload({ ignoreCache: true });
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="hud-command-palette-trigger"]'))`,
              12_000,
            );
            await sleep(400);

            await dispatchKey(page, 'k', { code: 'KeyK', ctrlKey: true });
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="command-palette-modal"]'))`,
              5_000,
            );
            await sleep(120);

            const enText = await page.evalJson<string>(
              `document.querySelector('[data-testid="command-palette-modal"]')?.textContent || ''`,
            );
            expect(enText).toContain('Quick Actions');
            expect(enText).toContain('Focus Radar');
            expect(enText).not.toContain('com.pulsehub.');
            expect(enText).not.toContain('ACP');
            expect(enText).not.toContain('HITL');

            // Search "Focus Radar" and press Enter to switch to the built-in focus canvas
            await setInputValue(page, '[data-testid="command-palette-input"]', 'Focus Radar');
            await sleep(120);
            await dispatchKey(page, 'Enter', {
              code: 'Enter',
              targetSelector: '[data-testid="command-palette-input"]',
            });
            await sleep(320);

            const activeTabText = await page.evalJson<string>(
              `document.querySelector('[role="tab"].canvas-tab-btn[aria-selected="true"]')?.textContent || ''`,
            );
            expect(activeTabText).toContain('Focus Radar');
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 800, deviceScaleFactor: 1 } },
        );
      });
    },
    30_000,
  );
});
