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

async function captureScreenshot(page: HeadlessPageSession, filename: string): Promise<void> {
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  const result = (await page.cdp.send('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
  })) as { data: string };
  const target = resolve(EVIDENCE_DIR, filename);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, Buffer.from(result.data, 'base64'));
}

async function seedIssue406Workspace(page: HeadlessPageSession): Promise<void> {
  await page.evalJson(`(() => {
    localStorage.clear();
    localStorage.setItem('pulse-hub:desktop-settings-preview', JSON.stringify({
      activeCanvasId: 'default',
      locale: 'zh-CN',
    }));
    localStorage.setItem('pulse-hub:theme-id', 'obsidian');
    localStorage.setItem('pulse-hub:developer-mode', 'false');
    localStorage.setItem('pulse-hub:minimap-visible', 'true');
    localStorage.setItem('pulse-hub:minimap-collapsed', 'false');
    localStorage.setItem(
      'pulse-hub:preview:viewports-by-canvas',
      JSON.stringify({ default: { offsetX: 0, offsetY: 0, scale: 1 } }),
    );
    localStorage.setItem(
      'pulse-hub:preview:canvases',
      JSON.stringify([{ id: 'default', name: '默认画布', sortOrder: 0 }]),
    );

    const activeArtifactPkg = {
      manifest: {
        schemaVersion: '1.0',
        id: 'com.pulsehub.artifact.arch-brief',
        name: '架构重构简报',
        version: '1.0.0',
        author: 'Pulse Hub',
        renderer: 'schema',
        topics: [],
        defaultSize: { w: 310, h: 170 },
        permissions: { network: [] },
        sources: [],
        actions: [],
        artifact: {
          kind: 'markdown',
          artifactId: 'arch-brief',
          version: 1,
          liveStatus: 'static',
          sourceSessionId: 'acp-parent-406',
        },
      },
      logicJs: 'export function toContext(state) { return state; }',
      viewJs: 'export function render() { return false; }',
    };

    const now = Date.now();
    const archivedArtifactPkg = {
      manifest: {
        schemaVersion: '1.0',
        id: 'com.pulsehub.artifact.archived-notes',
        name: '已归档方案草稿',
        version: '1.0.0',
        author: 'Pulse Hub',
        renderer: 'schema',
        topics: [],
        defaultSize: { w: 300, h: 160 },
        permissions: { network: [] },
        sources: [],
        actions: [],
        artifact: {
          kind: 'markdown',
          artifactId: 'archived-notes',
          version: 1,
          liveStatus: 'static',
          archivedAt: now - 3600_000,
        },
      },
      logicJs: 'export function toContext(state) { return state; }',
      viewJs: 'export function render() { return false; }',
    };

    localStorage.setItem(
      'pulse-hub:preview:custom-widgets',
      JSON.stringify([activeArtifactPkg, archivedArtifactPkg]),
    );
    localStorage.setItem(
      'pulse-hub:preview:states',
      JSON.stringify({
        'com.pulsehub.artifact.arch-brief': {
          title: '架构重构简报',
          markdown: '卡片注册表 + 工作区装配分离，canvas 不再依赖业务 feature。',
        },
      }),
    );

    localStorage.setItem(
      'pulse-hub:preview:layouts-by-canvas',
      JSON.stringify({
        default: [
          {
            canvasId: 'default',
            widgetId: 'com.pulsehub.pulse-radar',
            x: 80,
            y: 110,
            w: 300,
            h: 170,
            visible: true,
            zIndex: 1,
            pinned: false,
          },
          {
            canvasId: 'default',
            widgetId: 'com.pulsehub.artifact.arch-brief',
            x: 420,
            y: 110,
            w: 310,
            h: 170,
            visible: true,
            zIndex: 2,
            pinned: false,
          },
          {
            canvasId: 'default',
            widgetId: 'com.pulsehub.service-metrics',
            x: 780,
            y: 110,
            w: 280,
            h: 170,
            visible: true,
            zIndex: 3,
            pinned: false,
          },
        ],
      }),
    );

    localStorage.setItem(
      'pulse-hub:preview:zones-by-canvas',
      JSON.stringify({
        default: [
          {
            id: 'zone-arch-406',
            canvasId: 'default',
            title: '核心观测与产物区',
            color: 'teal',
            x: 56,
            y: 78,
            w: 700,
            h: 244,
            collapsed: false,
            zIndex: 1,
            createdAt: now - 10_000,
            updatedAt: now - 1_000,
          },
        ],
      }),
    );

    localStorage.setItem(
      'pulse-hub:preview:acp-sessions',
      JSON.stringify([
        {
          sessionId: 'acp-parent-406',
          canvasId: 'default',
          title: '主控调度会话',
          engine: 'claude',
          cwd: '~/workspace/pulse-hub',
          x: 80,
          y: 356,
          w: 360,
          h: 210,
          visible: true,
          zIndex: 4,
          pinned: false,
          status: 'running',
          permissionMode: 'ask',
          timeline: [
            {
              id: 't1',
              seq: 1,
              kind: 'assistant',
              text: '已完成 CardKindRegistry 抽象并派发子任务校验。',
              ts: now - 4000,
            },
          ],
          archivedAt: null,
          createdAt: now - 20_000,
          updatedAt: now - 2_000,
        },
        {
          sessionId: 'acp-child-406',
          canvasId: 'default',
          title: '子任务验收会话',
          engine: 'codex',
          cwd: '~/workspace/pulse-hub',
          parentSessionId: 'acp-parent-406',
          x: 520,
          y: 356,
          w: 360,
          h: 210,
          visible: true,
          zIndex: 5,
          pinned: false,
          status: 'done',
          permissionMode: 'ask',
          timeline: [
            {
              id: 't2',
              seq: 1,
              kind: 'assistant',
              text: 'L0 canvas 隔离门禁与浏览器冒烟验证通过。',
              ts: now - 1000,
            },
          ],
          archivedAt: null,
          createdAt: now - 15_000,
          updatedAt: now - 1_000,
        },
        {
          sessionId: 'acp-archived-406',
          canvasId: 'default',
          title: '已归档历史会话',
          engine: 'claude',
          cwd: '~/workspace/pulse-hub',
          x: 120,
          y: 120,
          w: 340,
          h: 200,
          visible: false,
          zIndex: 1,
          pinned: false,
          status: 'done',
          permissionMode: 'ask',
          timeline: [],
          archivedAt: now - 5_000,
          createdAt: now - 30_000,
          updatedAt: now - 5_000,
        },
      ]),
    );
    return true;
  })()`);
}

describe('L3: Decoupled Canvas Engine Full App Visual & Registry Smoke (Issue #406)', () => {
  browserIt(
    'renders all 3 registered card kinds, lineage overlay, zone box, minimap, semantic zoom, grid layout, and archive panel with 0 console errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 400 });
            await seedIssue406Workspace(page);
            await page.navigate(baseUrl, { waitAfterLoadMs: 800 });

            const ready = await page.waitFor<boolean>(
              `Boolean(document.querySelector('.hybrid-canvas-stage') && document.querySelectorAll('.widget-frame[data-widget-id]').length >= 3 && document.querySelectorAll('.acp-session-card[data-session-id]').length === 2 && document.querySelector('.canvas-minimap') && document.querySelector('[data-testid="canvas-zone-frame"]'))`,
            );
            expect(ready).toBe(true);
            await sleep(220);

            await captureScreenshot(page, 'issue-406-three-card-kinds-lineage-zone-minimap.png');

            const initialState = await page.evalJson<{
              widgetCount: number;
              acpCount: number;
              minimapCardCount: number;
              zoneCount: number;
              lod: string | null;
            }>(`(() => ({
              widgetCount: document.querySelectorAll('.widget-frame[data-widget-id]').length,
              acpCount: document.querySelectorAll('.acp-session-card[data-session-id]').length,
              minimapCardCount: document.querySelectorAll('.canvas-minimap-card').length,
              zoneCount: document.querySelectorAll('[data-testid="canvas-zone-frame"]').length,
              lod: document.querySelector('.hybrid-canvas-root')?.getAttribute('data-zoom-lod') ?? null,
            }))()`);
            expect(initialState.widgetCount).toBe(3);
            expect(initialState.acpCount).toBe(2);
            expect(initialState.minimapCardCount).toBe(5);
            expect(initialState.zoneCount).toBe(1);
            expect(initialState.lod).toBe('detail');

            // Zoom out via zoom-out button until summary LOD renders semantic cards
            await page.evalJson(`(async () => {
              const btn = document.querySelector('[data-testid="canvas-zoom-out-btn"]');
              for (let i = 0; i < 6; i += 1) {
                btn.click();
                await new Promise((r) => setTimeout(r, 70));
              }
            })()`);
            await sleep(220);

            const semanticLod = await page.evalJson<{
              lod: string | null;
              semanticTitleCount: number;
            }>(`(() => ({
              lod: document.querySelector('.hybrid-canvas-root')?.getAttribute('data-zoom-lod') ?? null,
              semanticTitleCount: document.querySelectorAll('[data-testid="semantic-card-title"]').length,
            }))()`);
            expect(semanticLod.lod).not.toBe('detail');
            expect(semanticLod.semanticTitleCount).toBeGreaterThanOrEqual(4);
            await captureScreenshot(page, 'issue-406-semantic-zoom-summary-badges.png');

            // Reset via layout menu -> select Grid layout, then open Add/Archive popover
            await page.evalJson(`(async () => {
              document.querySelector('.layout-menu-trigger').click();
              await new Promise((r) => setTimeout(r, 80));
              const items = document.querySelectorAll('.layout-menu-item');
              if (items[0]) items[0].click();
              await new Promise((r) => setTimeout(r, 260));
              document.querySelector('[data-testid="dock-add-card-btn"]').click();
              await new Promise((r) => setTimeout(r, 140));
            })()`);
            await sleep(160);

            const archiveCheck = await page.evalJson<{
              hasPopover: boolean;
              popoverText: string;
            }>(`(() => {
              const pop = document.querySelector('.add-card-popover');
              return {
                hasPopover: Boolean(pop),
                popoverText: pop?.textContent ?? '',
              };
            })()`);
            expect(archiveCheck.hasPopover).toBe(true);
            expect(archiveCheck.popoverText).toContain('已归档历史会话');
            expect(archiveCheck.popoverText).toContain('已归档方案草稿');

            await captureScreenshot(page, 'issue-406-grid-layout-archive-panel.png');
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 900 } },
        );
      });
    },
    45_000,
  );
});
