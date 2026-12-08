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
const CAPTURE_EVIDENCE = process.env.CAPTURE_ISSUE_239_EVIDENCE === '1';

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

async function seedCascadeWorkspace(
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
      { id: 'release', name: '发布值班室', sortOrder: 1 },
    ];
    localStorage.setItem('pulse-hub:preview:canvases', JSON.stringify(canvases));

    const now = Date.now();

    const graphPkg = {
      manifest: {
        schemaVersion: '1.0.0',
        id: 'com.pulsehub.artifact.cascade-graph',
        name: '产物联动研发图谱',
        version: 1,
        author: 'Pulse Hub',
        renderer: 'schema',
        topics: ['hub.graph.patched'],
        defaultSize: { w: 460, h: 300 },
        permissions: { network: [] },
        sources: [],
        actions: [],
        artifact: {
          kind: 'graph',
          artifactId: 'cascade-graph',
          sourceSessionId: 'acp-cascade-active',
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
        id: 'com.pulsehub.artifact.cascade-pr',
        name: 'PR #239 产物归档抽屉',
        version: '1.0.0',
        author: 'Pulse Hub',
        renderer: 'schema',
        topics: [],
        defaultSize: { w: 400, h: 240 },
        permissions: { network: [] },
        sources: [],
        actions: [],
        artifact: {
          kind: 'pr',
          artifactId: 'cascade-pr',
          sourceSessionId: 'acp-cascade-active',
          sourceUrl: 'https://github.com/One-h/pulse-hub/pull/239',
          version: 1,
          archivedAt: null,
          archivedFromCanvasId: null,
        },
      },
      logicJs: 'export function onEvent(e, s) { return s; }',
    };

    const orphanCandidatePkg = {
      manifest: {
        schemaVersion: '1.0.0',
        id: 'com.pulsehub.artifact.keep-doc',
        name: '架构决策备忘录',
        version: '1.0.0',
        author: 'Pulse Hub',
        renderer: 'schema',
        topics: [],
        defaultSize: { w: 360, h: 220 },
        permissions: { network: [] },
        sources: [],
        actions: [],
        artifact: {
          kind: 'markdown',
          artifactId: 'keep-doc',
          sourceSessionId: 'acp-archived-with-doc',
          version: 2,
          archivedAt: null,
          archivedFromCanvasId: null,
        },
      },
      logicJs: 'export function onEvent(e, s) { return s; }',
    };

    const preArchivedPkg = {
      manifest: {
        schemaVersion: '1.0.0',
        id: 'com.pulsehub.artifact.old-report',
        name: 'Q3 性能压测复盘报告',
        version: '1.0.0',
        author: 'Pulse Hub',
        renderer: 'schema',
        topics: [],
        defaultSize: { w: 380, h: 240 },
        permissions: { network: [] },
        sources: [],
        actions: [],
        artifact: {
          kind: 'rich',
          artifactId: 'old-report',
          sourceSessionId: 'acp-archived-with-doc',
          version: 1,
          archivedAt: now - 15 * 60_000,
          archivedFromCanvasId: 'release',
        },
      },
      logicJs: 'export function onEvent(e, s) { return s; }',
    };

    localStorage.setItem(
      'pulse-hub:preview:custom-widgets',
      JSON.stringify([graphPkg, prPkg, orphanCandidatePkg, preArchivedPkg]),
    );

    localStorage.setItem(
      'pulse-hub:preview:states',
      JSON.stringify({
        'com.pulsehub.artifact.cascade-graph': {
          title: '产物联动研发图谱',
          summary: '完整保留图谱节点、分支与时间线历史',
          graph: {
            artifactId: 'cascade-graph',
            activeBranchId: 'main',
            branches: [
              {
                branchId: 'main',
                title: 'main',
                sourceSessionId: 'acp-cascade-active',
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
                  op: { op: 'upsert_group', id: 'g1', title: '联动归档', tone: 'info' },
                },
                {
                  seq: 2,
                  branchId: 'main',
                  ts: now - 50_000,
                  actor: 'Claude Code',
                  op: {
                    op: 'add_node',
                    id: 'n1',
                    title: '保留图谱历史与回放步骤',
                    summary: '归档不丢 ops/branches',
                    status: 'verified',
                    groupId: 'g1',
                  },
                },
              ],
            },
          },
        },
        'com.pulsehub.artifact.cascade-pr': {
          title: 'PR #239 产物归档抽屉',
          subtitle: 'cascadeArtifacts + 已归档产物抽屉',
          badge: 'OPEN',
          badgeTone: 'accent',
          blocks: [
            { type: 'markdown', content: '### 交付变更\\n- 会话归档/删除支持联动策略\\n- 新增已归档产物抽屉与 Cmd+K 检索' },
          ],
          pr: {
            number: 239,
            title: 'PR #239 产物归档抽屉',
            url: 'https://github.com/One-h/pulse-hub/pull/239',
            status: 'open',
            branch: 'feat/issue-239-cascade-artifacts-archive',
            base: 'main',
          },
        },
        'com.pulsehub.artifact.keep-doc': {
          title: '架构决策备忘录',
          blocks: [{ type: 'markdown', content: '## 关键决策\\n独立产物卡即使来源会话被删除也会安全保留。' }],
        },
        'com.pulsehub.artifact.old-report': {
          title: 'Q3 性能压测复盘报告',
          summary: '静止态 0 FPS，P95 延迟 18ms',
          blocks: [{ type: 'markdown', content: '## 性能指标\\n- 冷启动内存 64 MB\\n- 静止态 0 FPS' }],
        },
      }),
    );

    const layoutsByCanvas = {
      default: [
        {
          canvasId: 'default',
          widgetId: 'com.pulsehub.artifact.cascade-graph',
          x: 500,
          y: 90,
          w: 440,
          h: 280,
          visible: true,
          zIndex: 2,
        },
        {
          canvasId: 'default',
          widgetId: 'com.pulsehub.artifact.cascade-pr',
          x: 970,
          y: 90,
          w: 360,
          h: 240,
          visible: true,
          zIndex: 3,
        },
        {
          canvasId: 'default',
          widgetId: 'com.pulsehub.artifact.keep-doc',
          x: 500,
          y: 410,
          w: 360,
          h: 210,
          visible: true,
          zIndex: 4,
        },
      ],
      release: [],
    };
    localStorage.setItem('pulse-hub:preview:layouts-by-canvas', JSON.stringify(layoutsByCanvas));

    const acpSessions = [
      {
        sessionId: 'acp-cascade-active',
        canvasId: 'default',
        title: 'Issue #239 研发会话',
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
          { id: 'm1', kind: 'user', text: '实现产物归档与会话联动策略', ts: now - 40_000 },
        ],
        archivedAt: null,
        createdAt: now - 120_000,
        updatedAt: now - 10_000,
      },
      {
        sessionId: 'acp-archived-with-doc',
        canvasId: 'default',
        title: '架构评审历史会话',
        engine: 'codex',
        cwd: '~/workspace/pulse-hub',
        x: 60,
        y: 440,
        w: 400,
        h: 280,
        visible: false,
        archived: true,
        zIndex: 1,
        status: 'done',
        permissionMode: 'ask',
        timeline: [],
        archivedAt: now - 20 * 60_000,
        createdAt: now - 300_000,
        updatedAt: now - 20 * 60_000,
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

async function ensureAddCardPopoverOpen(page: HeadlessPageSession): Promise<void> {
  const isOpen = await page.evalJson<boolean>(
    `Boolean(document.querySelector('[data-testid="archived-artifacts-section"]'))`,
  );
  if (!isOpen) {
    await clickSelector(page, '[data-testid="dock-add-card-btn"]');
    await waitForSelector(page, '[data-testid="archived-artifacts-section"]', 5_000);
  }
}

describe('Tier 2 Browser: Session Cascade Modal, Archived Deliverables Drawer & Cmd+K (Issue #239)', () => {
  browserIt(
    'supports session archive/delete cascade policies, orphan indicator, archived drawer preview/restore/clear, and Cmd+K search',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl);
            await waitForSelector(page, '[data-testid="dock-add-card-btn"]', 12_000);
            await seedCascadeWorkspace(page, 'zh-CN');
            await page.reload({ ignoreCache: true });
            await waitForSelector(page, '[data-session-id="acp-cascade-active"]', 12_000);
            await waitForSelector(
              page,
              '[data-widget-id="com.pulsehub.artifact.cascade-graph"]',
              10_000,
            );
            await sleep(300);

            // 1. Closing an active ACP session with 2 linked artifacts opens SessionCascadeModal (archive mode)
            await clickSelector(
              page,
              '[data-session-id="acp-cascade-active"] .mini-btn.mini-btn-danger',
            );
            await waitForSelector(page, '[data-testid="session-cascade-modal"]', 5_000);
            const archiveModalMeta = await page.evalJson<{
              mode: string | null;
              chips: number;
              checked: boolean;
            }>(`(() => {
              const modal = document.querySelector('[data-testid="session-cascade-modal"]');
              const cb = document.querySelector('[data-testid="cascade-archive-checkbox"]');
              return {
                mode: modal?.getAttribute('data-cascade-mode') ?? null,
                chips: document.querySelectorAll('[data-testid="session-cascade-artifact-chip"]').length,
                checked: Boolean(cb && cb.checked),
              };
            })()`);
            expect(archiveModalMeta.mode).toBe('archive');
            expect(archiveModalMeta.chips).toBe(2);
            expect(archiveModalMeta.checked).toBe(true);

            // Confirm archiving session + both linked artifacts
            await clickSelector(page, '[data-testid="session-cascade-confirm"]');
            await sleep(250);

            const afterArchiveState = await page.evalJson<{
              modalPresent: boolean;
              sessionOnCanvas: boolean;
              graphOnCanvas: boolean;
              prOnCanvas: boolean;
            }>(`(() => ({
              modalPresent: Boolean(document.querySelector('[data-testid="session-cascade-modal"]')),
              sessionOnCanvas: Boolean(document.querySelector('[data-session-id="acp-cascade-active"]')),
              graphOnCanvas: Boolean(document.querySelector('[data-widget-id="com.pulsehub.artifact.cascade-graph"]')),
              prOnCanvas: Boolean(document.querySelector('[data-widget-id="com.pulsehub.artifact.cascade-pr"]')),
            }))()`);
            expect(afterArchiveState.modalPresent).toBe(false);
            expect(afterArchiveState.sessionOnCanvas).toBe(false);
            expect(afterArchiveState.graphOnCanvas).toBe(false);
            expect(afterArchiveState.prOnCanvas).toBe(false);

            // 2. Open Add-Card popover -> verify ArchivedArtifactsSection lists all 3 archived artifacts
            await clickSelector(page, '[data-testid="dock-add-card-btn"]');
            await waitForSelector(page, '[data-testid="archived-artifacts-section"]', 5_000);
            await sleep(250);

            const drawerCount = await page.evalJson<number>(
              `document.querySelectorAll('[data-testid="archived-artifact-item"]').length`,
            );
            expect(drawerCount).toBe(3);

            // Capture screenshot #1: Archived Deliverables Drawer + Archived Sessions with linked count pills
            await maybeCaptureScreenshot(page, 'issue-239-archived-artifacts-drawer.png');

            // 3. Preview archived Living Graph in Focus modal without restoring it
            await clickSelector(
              page,
              '[data-testid="archived-artifact-item"][data-widget-id="com.pulsehub.artifact.cascade-graph"] [data-testid="archived-artifact-preview-btn"]',
            );
            await waitForSelector(page, '[data-testid="artifact-focus-modal"]', 5_000);
            const focusArchivedBadge = await page.evalJson<boolean>(
              `Boolean(document.querySelector('[data-testid="artifact-focus-archived-badge"]'))`,
            );
            expect(focusArchivedBadge).toBe(true);

            // Restore from Focus modal -> graph returns to canvas cleanly
            await clickSelector(page, '[data-testid="artifact-focus-restore-btn"]');
            await waitForSelector(
              page,
              '[data-widget-id="com.pulsehub.artifact.cascade-graph"]',
              5_000,
            );

            // 4. Test single-card Archive button directly on the canvas card
            await clickSelector(
              page,
              '[data-widget-id="com.pulsehub.artifact.cascade-graph"] [data-testid="artifact-archive-btn"]',
            );
            await sleep(200);
            const graphGoneAgain = await page.evalJson<boolean>(
              `!document.querySelector('[data-widget-id="com.pulsehub.artifact.cascade-graph"]')`,
            );
            expect(graphGoneAgain).toBe(true);

            // 5. Open popover and delete archived session `acp-archived-with-doc` -> opens Delete Cascade Modal
            await clickSelector(page, '[data-testid="dock-add-card-btn"]');
            await waitForSelector(
              page,
              '[data-testid="acp-archived-item"][data-session-id="acp-archived-with-doc"]',
              5_000,
            );
            await clickSelector(
              page,
              '[data-testid="acp-archived-item"][data-session-id="acp-archived-with-doc"] [data-testid="acp-delete-archived-btn"]',
            );
            await waitForSelector(
              page,
              '[data-testid="session-cascade-modal"][data-cascade-mode="delete"]',
              5_000,
            );
            await sleep(250);

            // Capture screenshot #2: Cascade Delete Confirmation Modal with 3 radio options
            await maybeCaptureScreenshot(page, 'issue-239-cascade-delete-modal.png');

            // Select "keep" -> deletes session, keeps `keep-doc` on canvas with subtle orphan status="missing"
            await clickSelector(page, '[data-testid="cascade-option-keep"]');
            await clickSelector(page, '[data-testid="session-cascade-confirm"]');
            await sleep(250);

            const orphanSourceStatus = await page.evalJson<string | null>(
              `document.querySelector('[data-widget-id="com.pulsehub.artifact.keep-doc"] [data-testid="artifact-source-session-link"]')?.getAttribute('data-source-status') ?? null`,
            );
            expect(orphanSourceStatus).toBe('missing');

            // 6. Test Cmd+K searching an archived deliverable: primary restore
            await page.evalJson(`(() => {
              window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', metaKey: true, bubbles: true }));
              return true;
            })()`);
            await waitForSelector(page, '[data-testid="command-palette-input"]', 5_000);
            await setInputValue(page, '[data-testid="command-palette-input"]', '产物联动研发图谱');
            await sleep(150);

            const archivedHitId = await page.evalJson<string | null>(
              `document.querySelector('[data-item-id="artifact:com.pulsehub.artifact.cascade-graph:archived"]')?.getAttribute('data-item-id') ?? null`,
            );
            expect(archivedHitId).toBe('artifact:com.pulsehub.artifact.cascade-graph:archived');

            // Click item (primary action) -> restores archived graph directly to canvas
            await clickSelector(
              page,
              '[data-item-id="artifact:com.pulsehub.artifact.cascade-graph:archived"]',
            );
            await waitForSelector(
              page,
              '[data-widget-id="com.pulsehub.artifact.cascade-graph"]',
              5_000,
            );

            // 7. Delete `acp-cascade-active` with cascadeArtifacts="delete" -> deletes session + both linked artifacts
            await ensureAddCardPopoverOpen(page);
            await waitForSelector(
              page,
              '[data-testid="acp-archived-item"][data-session-id="acp-cascade-active"]',
              5_000,
            );
            await clickSelector(
              page,
              '[data-testid="acp-archived-item"][data-session-id="acp-cascade-active"] [data-testid="acp-delete-archived-btn"]',
            );
            await waitForSelector(
              page,
              '[data-testid="session-cascade-modal"][data-cascade-mode="delete"]',
              5_000,
            );
            await clickSelector(page, '[data-testid="cascade-option-delete"]');
            await clickSelector(page, '[data-testid="session-cascade-confirm"]');
            await sleep(250);

            const afterCascadeDelete = await page.evalJson<{
              graphGone: boolean;
              prGone: boolean;
              archivedCount: number;
            }>(`(() => ({
              graphGone: !document.querySelector('[data-widget-id="com.pulsehub.artifact.cascade-graph"]'),
              prGone: !document.querySelector('[data-widget-id="com.pulsehub.artifact.cascade-pr"]'),
              archivedCount: document.querySelectorAll('[data-testid="archived-artifact-item"]').length,
            }))()`);
            expect(afterCascadeDelete.graphGone).toBe(true);
            expect(afterCascadeDelete.prGone).toBe(true);
            // Only `old-report` remains archived
            expect(afterCascadeDelete.archivedCount).toBe(1);

            // 8. Clear All archived deliverables via confirmation modal
            await clickSelector(page, '[data-testid="archived-artifacts-clear-all-btn"]');
            await waitForSelector(page, '[data-testid="confirm-modal-confirm"]', 5_000);
            await clickSelector(page, '[data-testid="confirm-modal-confirm"]');
            await sleep(250);

            const finalArchivedEmpty = await page.evalJson<boolean>(
              `Boolean(document.querySelector('[data-testid="archived-artifacts-empty"]'))`,
            );
            expect(finalArchivedEmpty).toBe(true);

            // Verify zero console / runtime errors
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 900 } },
        );
      });
    },
    60_000,
  );
});
