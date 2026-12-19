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
const CAPTURE_EVIDENCE = process.env.CAPTURE_ISSUE_453_EVIDENCE === '1';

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

async function waitForSelector(
  page: HeadlessPageSession,
  selector: string,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = await page.evalJson<boolean>(
      `Boolean(document.querySelector(${JSON.stringify(selector)}))`,
    );
    if (found) return;
    await sleep(60);
  }
  throw new Error(`Timed out waiting for selector: ${selector}`);
}

async function clickSelector(page: HeadlessPageSession, selector: string): Promise<void> {
  await waitForSelector(page, selector, 8_000);
  const clicked = await page.evalJson<boolean>(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!(el instanceof HTMLElement)) return false;
    el.click();
    return true;
  })()`);
  if (!clicked) {
    throw new Error(`Failed to click selector: ${selector}`);
  }
}

async function seedScatteredTaskClusterWorkspace(
  page: HeadlessPageSession,
  themeId: 'obsidian' | 'paper' = 'obsidian',
): Promise<void> {
  await page.evalJson(`(() => {
    localStorage.clear();
    localStorage.setItem('pulse-hub:desktop-settings-preview', JSON.stringify({
      activeCanvasId: 'default',
      locale: 'zh-CN',
    }));
    localStorage.setItem('pulse-hub:theme-id', ${JSON.stringify(themeId)});
    localStorage.setItem('pulse-hub:developer-mode', 'false');
    localStorage.setItem('pulse-hub:minimap-visible', 'true');
    localStorage.setItem('pulse-hub:minimap-collapsed', 'false');
    localStorage.setItem('pulse-hub:preview:canvases', JSON.stringify([
      { id: 'default', name: '需求工作台', sortOrder: 0 },
    ]));

    const now = Date.now();
    const sessions = [
      { id: 'acp-run-1', title: '架构重构主线', status: 'running', engine: 'codex', x: 1800, y: 1200, updatedAt: now - 10_000 },
      { id: 'acp-run-2', title: '线上性能巡检', status: 'running', engine: 'claude', x: -720, y: 1480, updatedAt: now - 30_000 },
      { id: 'acp-done-1', title: '登录鉴权评审', status: 'done', engine: 'codex', x: 960, y: -380, updatedAt: now - 60_000 },
      { id: 'acp-done-2', title: '数据迁移核对', status: 'done', engine: 'claude', x: 2480, y: 420, updatedAt: now - 120_000 },
      { id: 'acp-done-3', title: '图表导出优化', status: 'done', engine: 'gemini', x: -340, y: 420, updatedAt: now - 180_000 },
      { id: 'acp-done-4', title: '文档链接审计', status: 'done', engine: 'codex', x: 1320, y: 1820, updatedAt: now - 240_000 },
    ];

    const sessionRecords = sessions.map((s, idx) => ({
      sessionId: s.id,
      canvasId: 'default',
      title: s.title,
      engine: s.engine,
      cwd: '/workspace/pulse-hub',
      archived: false,
      x: s.x,
      y: s.y,
      w: 360,
      h: 360,
      visible: true,
      zIndex: idx + 1,
      pinned: false,
      status: s.status,
      permissionMode: 'ask',
      autoDeliverArtifacts: true,
      observerPaused: false,
      timeline: [
        { id: 'u1', kind: 'user', text: '分析并交付「' + s.title + '」相关产物', ts: s.updatedAt - 5000 },
        { id: 'a1', kind: 'assistant', text: s.status === 'running' ? '正在持续推进中，已交付最新进展卡片。' : '已完成全部验证并交付最终报告。', ts: s.updatedAt },
      ],
      createdAt: s.updatedAt - 60_000,
      updatedAt: s.updatedAt,
    }));
    localStorage.setItem('pulse-hub:preview:acp-sessions', JSON.stringify(sessionRecords));

    // 12 scattered artifact cards (2 per session, including observer-* companion boards for active runs)
    const artifactDefs = [
      { wid: 'com.pulsehub.artifact.observer-acp-run-1', aid: 'observer-acp-run-1', sid: 'acp-run-1', name: '重构实时白板', x: -460, y: -220, mtime: now - 5_000 },
      { wid: 'com.pulsehub.artifact.run1-plan', aid: 'run1-plan', sid: 'acp-run-1', name: '分层重构方案书', x: 2680, y: -160, mtime: now - 8_000 },
      { wid: 'com.pulsehub.artifact.observer-acp-run-2', aid: 'observer-acp-run-2', sid: 'acp-run-2', name: '巡检伴随看板', x: 1460, y: 640, mtime: now - 15_000 },
      { wid: 'com.pulsehub.artifact.run2-metrics', aid: 'run2-metrics', sid: 'acp-run-2', name: 'P95 延迟诊断报告', x: 640, y: 1760, mtime: now - 20_000 },
      { wid: 'com.pulsehub.artifact.d1-spec', aid: 'd1-spec', sid: 'acp-done-1', name: '鉴权链路评审结论', x: 240, y: 940, mtime: now - 55_000 },
      { wid: 'com.pulsehub.artifact.d1-pr', aid: 'd1-pr', sid: 'acp-done-1', name: '鉴权修复变更清单', x: 2140, y: 1740, mtime: now - 50_000 },
      { wid: 'com.pulsehub.artifact.d2-diff', aid: 'd2-diff', sid: 'acp-done-2', name: '迁移校验差异表', x: -820, y: 840, mtime: now - 110_000 },
      { wid: 'com.pulsehub.artifact.d2-log', aid: 'd2-log', sid: 'acp-done-2', name: '回放压测摘要', x: 520, y: -420, mtime: now - 105_000 },
      { wid: 'com.pulsehub.artifact.d3-bench', aid: 'd3-bench', sid: 'acp-done-3', name: '渲染帧率对比', x: 1920, y: 680, mtime: now - 170_000 },
      { wid: 'com.pulsehub.artifact.d3-pr', aid: 'd3-pr', sid: 'acp-done-3', name: '导出链路验收记录', x: 860, y: 1180, mtime: now - 165_000 },
      { wid: 'com.pulsehub.artifact.d4-audit', aid: 'd4-audit', sid: 'acp-done-4', name: '死链扫描结果', x: 2820, y: 1120, mtime: now - 230_000 },
      { wid: 'com.pulsehub.artifact.d4-summary', aid: 'd4-summary', sid: 'acp-done-4', name: '文档修补总览', x: -160, y: 1920, mtime: now - 225_000 },
    ];

    const customWidgets = artifactDefs.map((d) => ({
      manifest: {
        schemaVersion: '1.0.0',
        id: d.wid,
        name: d.name,
        version: '1.0.0',
        author: 'Pulse Hub',
        renderer: 'schema',
        topics: [],
        defaultSize: { w: 340, h: 220 },
        permissions: { network: [] },
        sources: [],
        actions: [],
        allowAiRead: true,
        artifact: {
          kind: 'rich',
          artifactId: d.aid,
          sourceSessionId: d.sid,
          version: 1,
          sourceMtimeMs: d.mtime,
          archivedAt: null,
          archivedFromCanvasId: null,
        },
      },
      logicJs: 'export function onEvent(e, s) { return s; }',
      viewJs: 'export function render() { return false; }',
    }));
    localStorage.setItem('pulse-hub:preview:custom-widgets', JSON.stringify(customWidgets));

    const states = {};
    for (const d of artifactDefs) {
      states[d.wid] = {
        title: d.name,
        blocks: [
          {
            type: 'callout',
            tone: d.sid.startsWith('acp-run') ? 'info' : 'success',
            title: d.name,
            body: '关联任务：' + d.sid + ' · 已同步最新摘要结论。',
          },
        ],
      };
    }
    localStorage.setItem('pulse-hub:preview:states', JSON.stringify(states));

    const layouts = artifactDefs.map((d, idx) => ({
      canvasId: 'default',
      widgetId: d.wid,
      x: d.x,
      y: d.y,
      w: 340,
      h: 220,
      visible: true,
      zIndex: idx + 10,
      pinned: false,
    }));
    localStorage.setItem('pulse-hub:preview:layouts-by-canvas', JSON.stringify({ default: layouts }));

    // 1 manual custom zone that must be preserved untouched across cluster sync & batch archive
    localStorage.setItem('pulse-hub:preview:zones-by-canvas', JSON.stringify({
      default: [
        {
          id: 'zone-manual-focus',
          canvasId: 'default',
          title: '手动保留区',
          color: 'violet',
          x: 2400,
          y: 2200,
          w: 440,
          h: 280,
          zIndex: 1,
          collapsed: false,
          updatedAt: now - 500_000,
        },
      ],
    }));
  })()`);
}

describe('ACP task cluster auto-layout, task zones collapse, gather & batch archive (real Chrome)', () => {
  browserIt(
    'organizes 6 sessions + 12 scattered artifacts by cluster, collapses task zones, gathers single session artifacts, and batch archives completed sessions with 0 console errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl);
            await waitForSelector(page, '[data-testid="canvas-arrange-menu-trigger"]', 12_000);
            await seedScatteredTaskClusterWorkspace(page, 'obsidian');
            await page.reload({ ignoreCache: true });

            await waitForSelector(page, '.acp-session-card[data-session-id="acp-run-1"]', 12_000);
            await sleep(450);

            // Fit view to show the wide scattered canvas before clustering
            await clickSelector(page, '[data-testid="canvas-fit-view-btn"]');
            await sleep(450);
            await maybeCaptureScreenshot(page, 'issue-453-before-scattered-dark.png');

            const initialCounts = await page.evalJson<{
              sessions: number;
              artifacts: number;
              zones: number;
            }>(`(() => ({
              sessions: document.querySelectorAll('.acp-session-card').length,
              artifacts: document.querySelectorAll('.widget-frame[data-widget-id^="com.pulsehub.artifact."]').length,
              zones: document.querySelectorAll('[data-testid="canvas-zone-frame"]').length,
            }))()`);
            expect(initialCounts.sessions).toBe(6);
            expect(initialCounts.artifacts).toBe(12);
            expect(initialCounts.zones).toBe(1);

            // 1. Click Arrange -> Task Clusters (with auto-create task zones checked by default)
            await clickSelector(page, '[data-testid="canvas-arrange-menu-trigger"]');
            await waitForSelector(page, '[data-testid="layout-strategy-cluster"]', 5_000);
            const syncChecked = await page.evalJson<boolean>(
              `Boolean(document.querySelector('[data-testid="layout-cluster-sync-zones-checkbox"]')?.checked)`,
            );
            expect(syncChecked).toBe(true);
            await clickSelector(page, '[data-testid="layout-strategy-cluster"]');
            await sleep(500);

            // Verify 6 auto task zones created + 1 manual zone preserved = 7 zones, zero card overlap
            const afterCluster = await page.evalJson<{
              zoneIds: string[];
              run1Y: number;
              run2Y: number;
              done1Y: number;
              run1X: number;
              obs1X: number;
              plan1X: number;
              overlapCount: number;
            }>(`(() => {
              const zones = Array.from(document.querySelectorAll('[data-testid="canvas-zone-frame"]'));
              const zoneIds = zones.map((el) => el.getAttribute('data-zone-id') || '');
              const parseBox = (sel) => {
                const el = document.querySelector(sel);
                if (!el) return null;
                const x = parseFloat(el.style.left || 'NaN');
                const y = parseFloat(el.style.top || 'NaN');
                const width =
                  parseFloat(el.style.getPropertyValue('--ph-card-intrinsic-w')) ||
                  parseFloat(el.style.width || '0') ||
                  el.offsetWidth;
                const height =
                  parseFloat(el.style.getPropertyValue('--ph-card-intrinsic-h')) ||
                  parseFloat(el.style.height || '0') ||
                  el.offsetHeight;
                return { x, y, width, height };
              };
              const r1 = parseBox('.acp-session-card[data-session-id="acp-run-1"]');
              const r2 = parseBox('.acp-session-card[data-session-id="acp-run-2"]');
              const d1 = parseBox('.acp-session-card[data-session-id="acp-done-1"]');
              const obs1 = parseBox('.widget-frame[data-widget-id="com.pulsehub.artifact.observer-acp-run-1"]');
              const plan1 = parseBox('.widget-frame[data-widget-id="com.pulsehub.artifact.run1-plan"]');

              const allCards = Array.from(document.querySelectorAll('.acp-session-card, .widget-frame[data-widget-id^="com.pulsehub.artifact."]'))
                .map((el) => {
                  const x = parseFloat(el.style.left || 'NaN');
                  const y = parseFloat(el.style.top || 'NaN');
                  const width =
                    parseFloat(el.style.getPropertyValue('--ph-card-intrinsic-w')) ||
                    parseFloat(el.style.width || '0') ||
                    el.offsetWidth;
                  const height =
                    parseFloat(el.style.getPropertyValue('--ph-card-intrinsic-h')) ||
                    parseFloat(el.style.height || '0') ||
                    el.offsetHeight;
                  return { x, y, width, height };
                })
                .filter((b) => Number.isFinite(b.x) && b.width > 0);
              let overlapCount = 0;
              for (let i = 0; i < allCards.length; i += 1) {
                for (let j = i + 1; j < allCards.length; j += 1) {
                  const a = allCards[i];
                  const b = allCards[j];
                  if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height) {
                    overlapCount += 1;
                  }
                }
              }
              return {
                zoneIds,
                run1Y: r1?.y ?? -1,
                run2Y: r2?.y ?? -1,
                done1Y: d1?.y ?? -1,
                run1X: r1?.x ?? -1,
                obs1X: obs1?.x ?? -1,
                plan1X: plan1?.x ?? -1,
                overlapCount,
              };
            })()`);

            expect(afterCluster.zoneIds).toContain('zone-manual-focus');
            expect(afterCluster.zoneIds).toContain('zone-task-acp-run-1');
            expect(afterCluster.zoneIds).toContain('zone-task-acp-done-1');
            expect(afterCluster.zoneIds.length).toBe(7);
            expect(afterCluster.run1Y).toBeLessThan(afterCluster.done1Y);
            expect(afterCluster.run2Y).toBeLessThan(afterCluster.done1Y);
            expect(afterCluster.run1X).toBeLessThan(afterCluster.obs1X);
            expect(afterCluster.obs1X).toBeLessThan(afterCluster.plan1X);
            expect(afterCluster.overlapCount).toBe(0);

            // 2. Collapse task zone `zone-task-acp-done-1` -> 42px compact bar & member cards collapsed
            await clickSelector(
              page,
              '[data-zone-id="zone-task-acp-done-1"] [data-testid="zone-collapse-btn"]',
            );
            await sleep(300);
            const collapsedState = await page.evalJson<{
              zoneCollapsed: string | null;
              zoneHeight: number;
              sessionCollapsed: string | null;
              artifactCollapsed: string | null;
            }>(`(() => {
              const z = document.querySelector('[data-zone-id="zone-task-acp-done-1"]');
              const s = document.querySelector('.acp-session-card[data-session-id="acp-done-1"]');
              const a = document.querySelector('.widget-frame[data-widget-id="com.pulsehub.artifact.d1-spec"]');
              return {
                zoneCollapsed: z?.getAttribute('data-collapsed') ?? null,
                zoneHeight: z ? parseFloat(getComputedStyle(z).height) : -1,
                sessionCollapsed: s?.getAttribute('data-zone-collapsed') ?? null,
                artifactCollapsed: a?.getAttribute('data-zone-collapsed') ?? null,
              };
            })()`);
            expect(collapsedState.zoneCollapsed).toBe('true');
            expect(collapsedState.zoneHeight).toBe(42);
            expect(collapsedState.sessionCollapsed).toBe('true');
            expect(collapsedState.artifactCollapsed).toBe('true');

            await clickSelector(page, '[data-testid="canvas-fit-view-btn"]');
            await sleep(400);
            await maybeCaptureScreenshot(page, 'issue-453-after-cluster-zones-dark.png');

            // Expand back
            await clickSelector(
              page,
              '[data-zone-id="zone-task-acp-done-1"] [data-testid="zone-collapse-btn"]',
            );
            await sleep(250);
            const expandedAttr = await page.evalJson<string | null>(
              `document.querySelector('[data-zone-id="zone-task-acp-done-1"]')?.getAttribute('data-collapsed') ?? null`,
            );
            expect(expandedAttr).toBe('false');

            // Reset zoom back to 100% detail LOD so card header action bar is visible
            await clickSelector(page, '.zoom-readout-btn');
            await sleep(300);

            // 3. Test single-session "收拢产物" button on acp-run-1
            await page.evalJson(`(() => {
              const raw = localStorage.getItem('pulse-hub:preview:layouts-by-canvas');
              const map = raw ? JSON.parse(raw) : {};
              map.default = (map.default || []).map((l) =>
                l.widgetId === 'com.pulsehub.artifact.run1-plan' ? { ...l, x: 3800, y: 2400 } : l
              );
              localStorage.setItem('pulse-hub:preview:layouts-by-canvas', JSON.stringify(map));
            })()`);
            await clickSelector(
              page,
              '.acp-session-card[data-session-id="acp-run-1"] [data-testid="acp-gather-artifacts-btn"]',
            );
            await sleep(350);
            const gatheredX = await page.evalJson<number>(`(() => {
              const el = document.querySelector('.widget-frame[data-widget-id="com.pulsehub.artifact.run1-plan"]');
              return el ? parseFloat(el.style.left || 'NaN') : NaN;
            })()`);
            expect(gatheredX).toBeGreaterThan(0);
            expect(gatheredX).toBeLessThan(2000);

            // 4. Open HUD ACP status capsule -> click "结案已完成 (4)" -> confirm batch archive
            await clickSelector(page, '[data-testid="hud-acp-status-trigger"]');
            await waitForSelector(page, '[data-testid="hud-acp-batch-archive-btn"]', 5_000);
            const hudArchiveCount = await page.evalJson<string | null>(
              `document.querySelector('[data-testid="hud-acp-batch-archive-btn"]')?.getAttribute('data-archivable-count') ?? null`,
            );
            expect(hudArchiveCount).toBe('4');

            await clickSelector(page, '[data-testid="hud-acp-batch-archive-btn"]');
            await waitForSelector(page, '[data-testid="batch-archive-modal"]', 5_000);
            await sleep(250);
            await maybeCaptureScreenshot(page, 'issue-453-batch-archive-modal-dark.png');

            await clickSelector(page, '[data-testid="batch-archive-confirm"]');
            await sleep(600);

            // Verify only the 2 running sessions + their 4 artifacts + their 2 task zones + 1 manual zone remain
            const afterArchive = await page.evalJson<{
              sessionIds: string[];
              artifactCount: number;
              zoneIds: string[];
            }>(`(() => ({
              sessionIds: Array.from(document.querySelectorAll('.acp-session-card')).map((el) => el.getAttribute('data-session-id') || ''),
              artifactCount: document.querySelectorAll('.widget-frame[data-widget-id^="com.pulsehub.artifact."]').length,
              zoneIds: Array.from(document.querySelectorAll('[data-testid="canvas-zone-frame"]')).map((el) => el.getAttribute('data-zone-id') || ''),
            }))()`);

            expect(afterArchive.sessionIds.sort()).toEqual(['acp-run-1', 'acp-run-2']);
            expect(afterArchive.artifactCount).toBe(4);
            expect(afterArchive.zoneIds.sort()).toEqual([
              'zone-manual-focus',
              'zone-task-acp-run-1',
              'zone-task-acp-run-2',
            ]);

            await clickSelector(page, '[data-testid="canvas-fit-view-btn"]');
            await sleep(400);
            await maybeCaptureScreenshot(page, 'issue-453-after-batch-archive-dark.png');

            // Also capture a crisp light-theme cluster + collapsed-zone screenshot when capturing evidence
            if (CAPTURE_EVIDENCE) {
              await seedScatteredTaskClusterWorkspace(page, 'paper');
              await page.reload({ ignoreCache: true });
              await waitForSelector(page, '.acp-session-card[data-session-id="acp-run-1"]', 12_000);
              await sleep(300);
              await clickSelector(page, '[data-testid="canvas-arrange-menu-trigger"]');
              await waitForSelector(page, '[data-testid="layout-strategy-cluster"]', 5_000);
              await clickSelector(page, '[data-testid="layout-strategy-cluster"]');
              await sleep(450);
              await clickSelector(
                page,
                '[data-zone-id="zone-task-acp-done-1"] [data-testid="zone-collapse-btn"]',
              );
              await clickSelector(
                page,
                '[data-zone-id="zone-task-acp-done-2"] [data-testid="zone-collapse-btn"]',
              );
              await sleep(300);
              await clickSelector(page, '[data-testid="canvas-fit-view-btn"]');
              await sleep(400);
              await maybeCaptureScreenshot(page, 'issue-453-after-cluster-zones-light.png');
            }

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 900 } },
        );
      });
    },
    60_000,
  );
});
