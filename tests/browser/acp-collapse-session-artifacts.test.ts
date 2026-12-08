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
const CAPTURE_EVIDENCE = process.env.CAPTURE_ISSUE_248_EVIDENCE === '1';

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

async function seedCollapseWorkspace(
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
    localStorage.setItem('pulse-hub:minimap-visible', 'true');
    localStorage.setItem('pulse-hub:minimap-collapsed', 'false');

    const canvases = [
      { id: 'default', name: '默认画布', sortOrder: 0 },
    ];
    localStorage.setItem('pulse-hub:preview:canvases', JSON.stringify(canvases));

    const now = Date.now();

    const graphPkg = {
      manifest: {
        schemaVersion: '1.0.0',
        id: 'com.pulsehub.artifact.collapse-graph',
        name: '会话产物收起方案图谱',
        version: '1.0.0',
        author: 'Pulse Hub',
        renderer: 'schema',
        topics: ['hub.graph.patched'],
        defaultSize: { w: 420, h: 270 },
        permissions: { network: [] },
        sources: [],
        actions: [],
        artifact: {
          kind: 'graph',
          artifactId: 'collapse-graph',
          sourceSessionId: 'acp-collapse-main',
          version: 1,
          archivedAt: null,
          archivedFromCanvasId: null,
        },
      },
      logicJs: 'export function onEvent(e, s) { return s; }',
    };

    const prPkg = {
      manifest: {
        schemaVersion: '1.0.0',
        id: 'com.pulsehub.artifact.collapse-pr',
        name: 'PR #248 一键收起产物卡',
        version: '1.0.0',
        author: 'Pulse Hub',
        renderer: 'schema',
        topics: [],
        defaultSize: { w: 380, h: 240 },
        permissions: { network: [] },
        sources: [],
        actions: [],
        artifact: {
          kind: 'pr',
          artifactId: 'collapse-pr',
          sourceSessionId: 'acp-collapse-main',
          sourceUrl: 'https://github.com/One-h/pulse-hub/pull/248',
          version: 1,
          archivedAt: null,
          archivedFromCanvasId: null,
        },
      },
      logicJs: 'export function onEvent(e, s) { return s; }',
    };

    const preArchivedPkg = {
      manifest: {
        schemaVersion: '1.0.0',
        id: 'com.pulsehub.artifact.collapse-archived',
        name: '历史性能基线归档',
        version: '1.0.0',
        author: 'Pulse Hub',
        renderer: 'schema',
        topics: [],
        defaultSize: { w: 360, h: 220 },
        permissions: { network: [] },
        sources: [],
        actions: [],
        artifact: {
          kind: 'rich',
          artifactId: 'collapse-archived',
          sourceSessionId: 'acp-collapse-main',
          version: 1,
          archivedAt: now - 10 * 60_000,
          archivedFromCanvasId: 'default',
        },
      },
      logicJs: 'export function onEvent(e, s) { return s; }',
    };

    localStorage.setItem(
      'pulse-hub:preview:custom-widgets',
      JSON.stringify([graphPkg, prPkg, preArchivedPkg]),
    );

    localStorage.setItem(
      'pulse-hub:preview:states',
      JSON.stringify({
        'com.pulsehub.artifact.collapse-graph': {
          title: '会话产物收起方案图谱',
          summary: '保留原始坐标、尺寸与图谱节点历史',
          graph: {
            artifactId: 'collapse-graph',
            activeBranchId: 'main',
            branches: [
              {
                branchId: 'main',
                title: 'main',
                sourceSessionId: 'acp-collapse-main',
                createdAt: now - 60_000,
              },
            ],
            opsByBranch: {
              main: [
                {
                  seq: 1,
                  branchId: 'main',
                  ts: now - 55_000,
                  actor: 'Claude Code',
                  op: { op: 'upsert_group', id: 'g1', title: '折叠语义边界', tone: 'info' },
                },
                {
                  seq: 2,
                  branchId: 'main',
                  ts: now - 50_000,
                  actor: 'Claude Code',
                  op: {
                    op: 'add_node',
                    id: 'n1',
                    title: '批量切换画布可见性',
                    summary: '不改动归档状态与原坐标',
                    status: 'verified',
                    groupId: 'g1',
                  },
                },
                {
                  seq: 3,
                  branchId: 'main',
                  ts: now - 45_000,
                  actor: 'Claude Code',
                  op: {
                    op: 'add_node',
                    id: 'n2',
                    title: '血缘连线与小地图同步',
                    summary: '收起隐去、展开原位恢复',
                    status: 'decided',
                    groupId: 'g1',
                  },
                },
                {
                  seq: 4,
                  branchId: 'main',
                  ts: now - 42_000,
                  actor: 'Claude Code',
                  op: { op: 'add_edge', from: 'n1', to: 'n2', kind: 'leads_to' },
                },
              ],
            },
          },
        },
        'com.pulsehub.artifact.collapse-pr': {
          title: 'PR #248 一键收起产物卡',
          subtitle: '会话卡片快捷折叠与展开',
          badge: 'READY',
          badgeTone: 'success',
          blocks: [
            {
              type: 'markdown',
              content: '### 核心交付\\n- 一键收起/展开该会话全部未归档产物\\n- 血缘连线、小地图、选中态同步更新\\n- Cmd+K 跳转自动展开并居中定位',
            },
          ],
          pr: {
            number: 248,
            title: 'PR #248 一键收起产物卡',
            url: 'https://github.com/One-h/pulse-hub/pull/248',
            status: 'open',
            branch: 'feat/issue-248-collapse-session-artifacts',
            base: 'main',
          },
        },
        'com.pulsehub.artifact.collapse-archived': {
          title: '历史性能基线归档',
          summary: '已主动归档，不受一键展开影响',
          blocks: [{ type: 'markdown', content: '## 已归档内容\\n保留在已归档抽屉中。' }],
        },
      }),
    );

    const layoutsByCanvas = {
      default: [
        {
          canvasId: 'default',
          widgetId: 'com.pulsehub.artifact.collapse-graph',
          x: 540,
          y: 90,
          w: 420,
          h: 270,
          visible: true,
          zIndex: 2,
          pinned: false,
        },
        {
          canvasId: 'default',
          widgetId: 'com.pulsehub.artifact.collapse-pr',
          x: 1000,
          y: 90,
          w: 380,
          h: 240,
          visible: true,
          zIndex: 3,
          pinned: false,
        },
        {
          canvasId: 'default',
          widgetId: 'com.pulsehub.artifact.collapse-archived',
          x: 540,
          y: 420,
          w: 360,
          h: 220,
          visible: false,
          zIndex: 1,
          pinned: false,
        },
      ],
    };
    localStorage.setItem('pulse-hub:preview:layouts-by-canvas', JSON.stringify(layoutsByCanvas));

    const acpSessions = [
      {
        sessionId: 'acp-collapse-main',
        canvasId: 'default',
        title: 'Issue #248 联调会话',
        engine: 'claude',
        cwd: '~/workspace/pulse-hub',
        x: 60,
        y: 90,
        w: 400,
        h: 320,
        visible: true,
        archived: false,
        zIndex: 1,
        status: 'done',
        permissionMode: 'ask',
        timeline: [
          { id: 'm1', kind: 'user', text: '交付方案图谱与 PR 卡片，并支持一键收起与展开', ts: now - 40_000 },
          { id: 'm2', kind: 'assistant', text: '已生成 2 张关联产物卡片，点击上方胶囊可一键收起或展开。', ts: now - 20_000 },
        ],
        archivedAt: null,
        createdAt: now - 120_000,
        updatedAt: now - 10_000,
      },
      {
        sessionId: 'acp-collapse-empty',
        canvasId: 'default',
        title: '并行排查会话',
        engine: 'codex',
        cwd: '~/workspace/pulse-hub',
        x: 60,
        y: 460,
        w: 400,
        h: 240,
        visible: true,
        archived: false,
        zIndex: 2,
        status: 'idle',
        permissionMode: 'ask',
        timeline: [],
        archivedAt: null,
        createdAt: now - 90_000,
        updatedAt: now - 30_000,
      },
    ];
    localStorage.setItem('pulse-hub:preview:acp-sessions', JSON.stringify(acpSessions));
    return true;
  })()`);
}

async function waitForSelector(
  page: HeadlessPageSession,
  selector: string,
  timeoutMs = 8_000,
): Promise<void> {
  await page.waitFor(`Boolean(document.querySelector(${JSON.stringify(selector)}))`, timeoutMs);
}

async function clickSelector(page: HeadlessPageSession, selector: string): Promise<void> {
  await page.evalJson(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('Element not found for click: ' + ${JSON.stringify(selector)});
    el.click();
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

async function countNonTransparentCanvasPixels(page: HeadlessPageSession): Promise<number> {
  return page.evalJson<number>(`(() => {
    const canvas = document.querySelector('canvas.global-pulse-canvas');
    if (!canvas) return -1;
    const ctx = canvas.getContext('2d');
    if (!ctx || canvas.width === 0 || canvas.height === 0) return 0;
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let count = 0;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] > 10) count += 1;
    }
    return count;
  })()`);
}

describe('Tier 2 Browser: ACP Session One-Click Collapse & Expand Linked Artifacts (Issue #248)', () => {
  browserIt(
    'collapses & expands linked artifacts in place, syncs lineage edges & minimap, preserves archived drawer, persists across reload, and auto-expands on Cmd+K jump',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl);
            await waitForSelector(page, '[data-testid="dock-add-card-btn"]', 12_000);
            await seedCollapseWorkspace(page, 'zh-CN');
            await page.reload({ ignoreCache: true });
            await waitForSelector(page, '[data-session-id="acp-collapse-main"]', 12_000);
            await waitForSelector(
              page,
              '[data-widget-id="com.pulsehub.artifact.collapse-graph"]',
              10_000,
            );
            await waitForSelector(
              page,
              '[data-widget-id="com.pulsehub.artifact.collapse-pr"]',
              10_000,
            );
            await sleep(450);

            // 1. Verify initial state: session with 2 unarchived artifacts shows toggle pill; clean session does not
            const initial = await page.evalJson<{
              mainTogglePresent: boolean;
              mainCollapsed: string | null;
              mainTotal: string | null;
              mainVisible: string | null;
              mainLabel: string;
              emptyTogglePresent: boolean;
              graphBox: string | null;
              prBox: string | null;
              archivedRenderedOnCanvas: boolean;
              minimapGraphPresent: boolean;
              minimapPrPresent: boolean;
            }>(`(() => {
              const btn = document.querySelector('[data-session-id="acp-collapse-main"] [data-testid="acp-artifacts-toggle-btn"]');
              const emptyBtn = document.querySelector('[data-session-id="acp-collapse-empty"] [data-testid="acp-artifacts-toggle-btn"]');
              const graph = document.querySelector('[data-widget-id="com.pulsehub.artifact.collapse-graph"]');
              const pr = document.querySelector('[data-widget-id="com.pulsehub.artifact.collapse-pr"]');
              return {
                mainTogglePresent: Boolean(btn),
                mainCollapsed: btn?.getAttribute('data-artifacts-collapsed') ?? null,
                mainTotal: btn?.getAttribute('data-artifacts-total') ?? null,
                mainVisible: btn?.getAttribute('data-artifacts-visible') ?? null,
                mainLabel: btn?.textContent?.trim() ?? '',
                emptyTogglePresent: Boolean(emptyBtn),
                graphBox: graph?.getAttribute('data-rendered-box') ?? null,
                prBox: pr?.getAttribute('data-rendered-box') ?? null,
                archivedRenderedOnCanvas: Boolean(document.querySelector('[data-widget-id="com.pulsehub.artifact.collapse-archived"]')),
                minimapGraphPresent: Boolean(document.querySelector('[data-testid="canvas-minimap-card"][data-card-id="com.pulsehub.artifact.collapse-graph"]')),
                minimapPrPresent: Boolean(document.querySelector('[data-testid="canvas-minimap-card"][data-card-id="com.pulsehub.artifact.collapse-pr"]')),
              };
            })()`);

            expect(initial.mainTogglePresent).toBe(true);
            expect(initial.mainCollapsed).toBe('false');
            expect(initial.mainTotal).toBe('2');
            expect(initial.mainVisible).toBe('2');
            expect(initial.mainLabel).toContain('2 产物');
            expect(initial.emptyTogglePresent).toBe(false);
            expect(initial.archivedRenderedOnCanvas).toBe(false);
            expect(initial.minimapGraphPresent).toBe(true);
            expect(initial.minimapPrPresent).toBe(true);

            // Verify lineage connector lines are drawn on the global pulse canvas
            const pixelsBeforeCollapse = await countNonTransparentCanvasPixels(page);
            expect(pixelsBeforeCollapse).toBeGreaterThan(200);

            // Capture Evidence #1: Before Collapse (expanded artifacts + lineage edges + minimap)
            await maybeCaptureScreenshot(page, 'issue-248-before-collapse.png');

            // 2. Shift-select an artifact card first, then click one-click collapse -> selection must clear cleanly
            await page.evalJson(`(() => {
              const graph = document.querySelector('[data-widget-id="com.pulsehub.artifact.collapse-graph"]');
              if (!graph) throw new Error('Graph card missing');
              graph.dispatchEvent(new PointerEvent('pointerdown', {
                bubbles: true,
                button: 0,
                shiftKey: true,
                clientX: 600,
                clientY: 160,
              }));
              return true;
            })()`);
            await sleep(80);
            const selectedBeforeCollapse = await page.evalJson<string | null>(
              `document.querySelector('[data-widget-id="com.pulsehub.artifact.collapse-graph"]')?.getAttribute('data-selected') ?? null`,
            );
            expect(selectedBeforeCollapse).toBe('true');

            // Click collapse pill
            await clickSelector(
              page,
              '[data-session-id="acp-collapse-main"] [data-testid="acp-artifacts-toggle-btn"]',
            );
            await sleep(250);

            const afterCollapse = await page.evalJson<{
              mainCollapsed: string | null;
              mainTotal: string | null;
              mainVisible: string | null;
              mainLabel: string;
              graphOnCanvas: boolean;
              prOnCanvas: boolean;
              anySelectedCards: number;
              minimapGraphPresent: boolean;
              minimapPrPresent: boolean;
            }>(`(() => {
              const btn = document.querySelector('[data-session-id="acp-collapse-main"] [data-testid="acp-artifacts-toggle-btn"]');
              return {
                mainCollapsed: btn?.getAttribute('data-artifacts-collapsed') ?? null,
                mainTotal: btn?.getAttribute('data-artifacts-total') ?? null,
                mainVisible: btn?.getAttribute('data-artifacts-visible') ?? null,
                mainLabel: btn?.textContent?.trim() ?? '',
                graphOnCanvas: Boolean(document.querySelector('[data-widget-id="com.pulsehub.artifact.collapse-graph"]')),
                prOnCanvas: Boolean(document.querySelector('[data-widget-id="com.pulsehub.artifact.collapse-pr"]')),
                anySelectedCards: document.querySelectorAll('[data-selected="true"]').length,
                minimapGraphPresent: Boolean(document.querySelector('[data-testid="canvas-minimap-card"][data-card-id="com.pulsehub.artifact.collapse-graph"]')),
                minimapPrPresent: Boolean(document.querySelector('[data-testid="canvas-minimap-card"][data-card-id="com.pulsehub.artifact.collapse-pr"]')),
              };
            })()`);

            expect(afterCollapse.mainCollapsed).toBe('true');
            expect(afterCollapse.mainTotal).toBe('2');
            expect(afterCollapse.mainVisible).toBe('0');
            expect(afterCollapse.mainLabel).toContain('已收起');
            expect(afterCollapse.graphOnCanvas).toBe(false);
            expect(afterCollapse.prOnCanvas).toBe(false);
            expect(afterCollapse.anySelectedCards).toBe(0);
            expect(afterCollapse.minimapGraphPresent).toBe(false);
            expect(afterCollapse.minimapPrPresent).toBe(false);

            // Lineage edges on the overlay canvas must be completely cleared when artifacts are collapsed
            const pixelsAfterCollapse = await countNonTransparentCanvasPixels(page);
            expect(pixelsAfterCollapse).toBe(0);

            // Capture Evidence #2: After Collapse (clean canvas, collapsed accent pill, no dangling lines)
            await maybeCaptureScreenshot(page, 'issue-248-after-collapse.png');

            // 3. Open Archived Deliverables drawer -> verify collapsed cards did NOT pollute archived drawer
            await clickSelector(page, '[data-testid="dock-add-card-btn"]');
            await waitForSelector(page, '[data-testid="archived-artifacts-section"]', 5_000);
            const archivedDrawerIds = await page.evalJson<string[]>(
              `Array.from(document.querySelectorAll('[data-testid="archived-artifact-item"]')).map((el) => el.getAttribute('data-widget-id') || '')`,
            );
            expect(archivedDrawerIds).toEqual(['com.pulsehub.artifact.collapse-archived']);
            // Close popover
            await clickSelector(page, '[data-testid="dock-add-card-btn"]');
            await sleep(120);

            // 4. Reload page -> verify collapsed state is persisted via canvas_layout.visible
            await page.reload({ ignoreCache: true });
            await waitForSelector(page, '[data-session-id="acp-collapse-main"]', 12_000);
            await sleep(300);

            const afterReload = await page.evalJson<{
              mainCollapsed: string | null;
              graphOnCanvas: boolean;
              prOnCanvas: boolean;
            }>(`(() => ({
              mainCollapsed: document.querySelector('[data-session-id="acp-collapse-main"] [data-testid="acp-artifacts-toggle-btn"]')?.getAttribute('data-artifacts-collapsed') ?? null,
              graphOnCanvas: Boolean(document.querySelector('[data-widget-id="com.pulsehub.artifact.collapse-graph"]')),
              prOnCanvas: Boolean(document.querySelector('[data-widget-id="com.pulsehub.artifact.collapse-pr"]')),
            }))()`);
            expect(afterReload.mainCollapsed).toBe('true');
            expect(afterReload.graphOnCanvas).toBe(false);
            expect(afterReload.prOnCanvas).toBe(false);

            // 5. Cmd+K search for a collapsed artifact -> clicking auto-expands it in place & updates pill to 1/2
            await page.evalJson(`(() => {
              window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', metaKey: true, bubbles: true }));
              return true;
            })()`);
            await waitForSelector(page, '[data-testid="command-palette-input"]', 5_000);
            await setInputValue(page, '[data-testid="command-palette-input"]', '会话产物收起方案图谱');
            await sleep(150);

            const cmdkHit = await page.evalJson<{ exists: boolean; text: string }>(`(() => {
              const el = document.querySelector('[data-item-id="artifact:com.pulsehub.artifact.collapse-graph:default"]');
              return { exists: Boolean(el), text: el?.textContent?.trim() ?? '' };
            })()`);
            expect(cmdkHit.exists).toBe(true);
            expect(cmdkHit.text).toContain('已收起');

            await clickSelector(
              page,
              '[data-item-id="artifact:com.pulsehub.artifact.collapse-graph:default"]',
            );
            await waitForSelector(
              page,
              '[data-widget-id="com.pulsehub.artifact.collapse-graph"]',
              5_000,
            );
            await sleep(250);

            const afterCmdkExpand = await page.evalJson<{
              graphBox: string | null;
              prOnCanvas: boolean;
              mainCollapsed: string | null;
              mainVisible: string | null;
              mainTotal: string | null;
              mainLabel: string;
            }>(`(() => {
              const btn = document.querySelector('[data-session-id="acp-collapse-main"] [data-testid="acp-artifacts-toggle-btn"]');
              const graph = document.querySelector('[data-widget-id="com.pulsehub.artifact.collapse-graph"]');
              return {
                graphBox: graph?.getAttribute('data-rendered-box') ?? null,
                prOnCanvas: Boolean(document.querySelector('[data-widget-id="com.pulsehub.artifact.collapse-pr"]')),
                mainCollapsed: btn?.getAttribute('data-artifacts-collapsed') ?? null,
                mainVisible: btn?.getAttribute('data-artifacts-visible') ?? null,
                mainTotal: btn?.getAttribute('data-artifacts-total') ?? null,
                mainLabel: btn?.textContent?.trim() ?? '',
              };
            })()`);
            expect(afterCmdkExpand.graphBox).toBe(initial.graphBox);
            expect(afterCmdkExpand.prOnCanvas).toBe(false);
            expect(afterCmdkExpand.mainCollapsed).toBe('false');
            expect(afterCmdkExpand.mainVisible).toBe('1');
            expect(afterCmdkExpand.mainTotal).toBe('2');
            expect(afterCmdkExpand.mainLabel).toContain('1/2 产物');

            // 6. Click from partial (1/2 -> 0/2), then click again to expand ALL (0/2 -> 2/2) in original positions
            await clickSelector(
              page,
              '[data-session-id="acp-collapse-main"] [data-testid="acp-artifacts-toggle-btn"]',
            );
            await sleep(200);
            expect(
              await page.evalJson<string | null>(
                `document.querySelector('[data-session-id="acp-collapse-main"] [data-testid="acp-artifacts-toggle-btn"]')?.getAttribute('data-artifacts-collapsed') ?? null`,
              ),
            ).toBe('true');

            await clickSelector(
              page,
              '[data-session-id="acp-collapse-main"] [data-testid="acp-artifacts-toggle-btn"]',
            );
            await waitForSelector(
              page,
              '[data-widget-id="com.pulsehub.artifact.collapse-graph"]',
              5_000,
            );
            await waitForSelector(
              page,
              '[data-widget-id="com.pulsehub.artifact.collapse-pr"]',
              5_000,
            );
            await sleep(450);

            const afterFullExpand = await page.evalJson<{
              mainCollapsed: string | null;
              mainVisible: string | null;
              graphBox: string | null;
              prBox: string | null;
              archivedStillHidden: boolean;
              minimapGraphPresent: boolean;
              minimapPrPresent: boolean;
            }>(`(() => {
              const btn = document.querySelector('[data-session-id="acp-collapse-main"] [data-testid="acp-artifacts-toggle-btn"]');
              const graph = document.querySelector('[data-widget-id="com.pulsehub.artifact.collapse-graph"]');
              const pr = document.querySelector('[data-widget-id="com.pulsehub.artifact.collapse-pr"]');
              return {
                mainCollapsed: btn?.getAttribute('data-artifacts-collapsed') ?? null,
                mainVisible: btn?.getAttribute('data-artifacts-visible') ?? null,
                graphBox: graph?.getAttribute('data-rendered-box') ?? null,
                prBox: pr?.getAttribute('data-rendered-box') ?? null,
                archivedStillHidden: !document.querySelector('[data-widget-id="com.pulsehub.artifact.collapse-archived"]'),
                minimapGraphPresent: Boolean(document.querySelector('[data-testid="canvas-minimap-card"][data-card-id="com.pulsehub.artifact.collapse-graph"]')),
                minimapPrPresent: Boolean(document.querySelector('[data-testid="canvas-minimap-card"][data-card-id="com.pulsehub.artifact.collapse-pr"]')),
              };
            })()`);

            expect(afterFullExpand.mainCollapsed).toBe('false');
            expect(afterFullExpand.mainVisible).toBe('2');
            expect(afterFullExpand.graphBox).toBe(initial.graphBox);
            expect(afterFullExpand.prBox).toBe(initial.prBox);
            expect(afterFullExpand.archivedStillHidden).toBe(true);
            expect(afterFullExpand.minimapGraphPresent).toBe(true);
            expect(afterFullExpand.minimapPrPresent).toBe(true);

            // Lineage edges immediately restored on canvas
            const pixelsAfterExpand = await countNonTransparentCanvasPixels(page);
            expect(pixelsAfterExpand).toBeGreaterThan(200);

            // Verify zero runtime/console errors
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 900 } },
        );
      });
    },
    60_000,
  );
});
