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
const CAPTURE_EVIDENCE = process.env.CAPTURE_ISSUE_354_EVIDENCE === '1';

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

async function seedContentSearchWorkspace(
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

    const mdReport = {
      package: {
        manifest: {
          schemaVersion: '1.0.0',
          id: 'com.pulsehub.artifact.canary-audit',
          name: 'Canary 灰度复盘报告',
          version: '1.0.0',
          author: 'Pulse Hub',
          renderer: 'schema',
          topics: [],
          defaultSize: { w: 460, h: 300 },
          permissions: { network: [] },
          sources: [],
          actions: [],
          artifact: {
            kind: 'markdown',
            artifactId: 'canary-audit',
            sourceSessionId: 'acp-ops-thread',
            version: 1,
          },
        },
        logicJs: 'export function toContext(state) { return state; }',
      },
      state: {
        widgetId: 'com.pulsehub.artifact.canary-audit',
        state: {
          title: 'Canary 灰度复盘报告',
          blocks: [
            {
              type: 'markdown',
              content: '本次灰度验证指标错误率为 0.0274，已确认 claim_token 校验与回滚链路完全通过。',
            },
          ],
        },
        updatedAt: 1700000020000,
      },
      config: null,
      layout: null,
    };

    const richBoard = {
      package: {
        manifest: {
          schemaVersion: '1.0.0',
          id: 'com.pulsehub.artifact.gateway-health',
          name: '网关实时观测板',
          version: '1.0.0',
          author: 'Pulse Hub',
          renderer: 'schema',
          topics: [],
          defaultSize: { w: 460, h: 300 },
          permissions: { network: [] },
          sources: [],
          actions: [],
          artifact: {
            kind: 'rich',
            artifactId: 'gateway-health',
            version: 1,
          },
        },
        logicJs: 'export function toContext(state) { return state; }',
      },
      state: {
        widgetId: 'com.pulsehub.artifact.gateway-health',
        state: {
          title: '网关实时观测板',
          blocks: [
            {
              type: 'callout',
              title: '鉴权策略检查',
              text: '必须先校验 is_admin 权限后再执行 claim_token 签发操作。',
            },
          ],
        },
        updatedAt: 1700000010000,
      },
      config: null,
      layout: null,
    };

    localStorage.setItem(
      'pulse-hub:preview:custom-widgets',
      JSON.stringify([mdReport.package, richBoard.package]),
    );
    localStorage.setItem(
      'pulse-hub:preview:states',
      JSON.stringify({
        'com.pulsehub.artifact.canary-audit': mdReport.state.state,
        'com.pulsehub.artifact.gateway-health': richBoard.state.state,
      }),
    );

    const layoutsByCanvas = {
      default: [
        {
          canvasId: 'default',
          widgetId: 'com.pulsehub.artifact.gateway-health',
          x: 80,
          y: 120,
          w: 460,
          h: 300,
          visible: true,
          zIndex: 2,
          pinned: false,
        },
      ],
      focus: [
        {
          canvasId: 'focus',
          widgetId: 'com.pulsehub.artifact.canary-audit',
          x: 900,
          y: 620,
          w: 460,
          h: 300,
          visible: true,
          zIndex: 3,
          pinned: false,
        },
      ],
      'release-ops': [],
    };
    localStorage.setItem('pulse-hub:preview:layouts-by-canvas', JSON.stringify(layoutsByCanvas));

    const now = Date.now();
    const acpSessions = [
      {
        sessionId: 'acp-ops-thread',
        canvasId: 'release-ops',
        title: '发布回滚核查对话',
        engine: 'claude',
        cwd: '~/workspace/pulse-hub',
        x: 120,
        y: 120,
        w: 420,
        h: 320,
        visible: true,
        zIndex: 3,
        status: 'done',
        permissionMode: 'ask',
        timeline: [
          {
            id: 'u1',
            kind: 'user',
            text: '请核查这次灰度发布中的 claim_token 与 0.0274 异常率的关联。',
            ts: now - 5000,
          },
          {
            id: 'a1',
            kind: 'assistant',
            text: '已定位到 claim_token 在重试路径未清理旧缓存导致指标波动。',
            ts: now - 4000,
          },
        ],
        archivedAt: null,
        createdAt: now - 20000,
        updatedAt: now - 4000,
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

describe('Tier 2 Browser E2E: Command Palette Content Search & Cross-Canvas Jump (Issue #354)', () => {
  browserIt(
    'displays highlighted <mark> excerpts from artifact bodies & ACP messages below title matches, jumps cross-canvas on Enter, and preserves 0 console errors in dark/light themes',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl);
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="hud-command-palette-trigger"]'))`,
              12_000,
            );
            await seedContentSearchWorkspace(page, 'zh-CN');
            await page.reload({ ignoreCache: true });
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="hud-command-palette-trigger"]'))`,
              12_000,
            );

            // 1. Open Cmd+K and type body-only keyword "claim_token"
            await dispatchKey(page, 'k', { code: 'KeyK', metaKey: true });
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="command-palette-input"]'))`,
              5_000,
            );

            await setInputValue(page, '[data-testid="command-palette-input"]', 'claim_token');
            await page.waitFor(
              `document.querySelectorAll('[data-testid="command-palette-group-contentMatches"] [data-testid="command-palette-item"]').length >= 3`,
              5_000,
            );

            const contentState = await page.evalJson<{
              marks: string[];
              itemTitles: string[];
              badges: string[];
              visibleText: string;
            }>(`(() => {
              const group = document.querySelector('[data-testid="command-palette-group-contentMatches"]');
              const marks = Array.from(group?.querySelectorAll('mark.command-palette-mark') ?? []).map(
                (el) => el.textContent || '',
              );
              const itemTitles = Array.from(group?.querySelectorAll('.command-palette-item-title') ?? []).map(
                (el) => el.textContent || '',
              );
              const badges = Array.from(group?.querySelectorAll('.command-palette-badge') ?? []).map(
                (el) => el.textContent || '',
              );
              const modal = document.querySelector('[data-testid="command-palette-modal"]');
              return {
                marks,
                itemTitles,
                badges,
                visibleText: modal?.textContent || '',
              };
            })()`);

            expect(contentState.marks.length).toBeGreaterThanOrEqual(3);
            expect(contentState.marks.every((m) => m.toLowerCase() === 'claim_token')).toBe(true);
            expect(contentState.itemTitles).toContain('Canary 灰度复盘报告');
            expect(contentState.itemTitles).toContain('网关实时观测板');
            expect(contentState.itemTitles).toContain('发布回滚核查对话');
            expect(contentState.badges).toContain('专注雷达');
            expect(contentState.badges).toContain('发布值班室');
            expect(contentState.visibleText).toContain('正文与对话命中');
            expect(contentState.visibleText).not.toContain('com.pulsehub.');
            expect(contentState.visibleText).not.toContain('SQLite');

            await maybeCaptureScreenshot(page, 'issue-354-dark-content-matches.png');

            // 1b. Query "灰度" matches artifact title synchronously at top AND ACP message body in contentMatches below
            await setInputValue(page, '[data-testid="command-palette-input"]', '灰度');
            await page.waitFor(
              `(() => {
                const topHit = document.querySelector('[data-testid="command-palette-group-artifacts"] [data-testid="command-palette-item"]');
                const marks = Array.from(document.querySelectorAll('[data-testid="command-palette-group-contentMatches"] mark.command-palette-mark'));
                return Boolean(topHit && marks.some((el) => el.textContent === '灰度'));
              })()`,
              5_000,
            );
            await maybeCaptureScreenshot(page, 'issue-354-title-and-content-combined.png');

            // 2. Narrow to "0.0274" and select the cross-canvas markdown card on "专注雷达", then press Enter
            await setInputValue(page, '[data-testid="command-palette-input"]', '0.0274');
            await page.waitFor(
              `(() => {
                const items = Array.from(document.querySelectorAll('[data-testid="command-palette-group-contentMatches"] [data-testid="command-palette-item"]'));
                return items.some((el) => (el.textContent || '').includes('Canary'));
              })()`,
              5_000,
            );

            // Move highlight to Canary 灰度复盘报告 item if not already active
            await page.evalJson(`(() => {
              const items = Array.from(document.querySelectorAll('[data-testid="command-palette-item"]'));
              const targetIdx = items.findIndex((el) => (el.textContent || '').includes('Canary 灰度复盘报告'));
              if (targetIdx < 0) throw new Error('Canary artifact hit not found');
              items[targetIdx].dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
              return targetIdx;
            })()`);
            await sleep(80);

            await dispatchKey(page, 'Enter', {
              code: 'Enter',
              targetSelector: '[data-testid="command-palette-input"]',
            });

            await page.waitFor(
              `(() => {
                const modal = document.querySelector('[data-testid="command-palette-modal"]');
                const card = document.querySelector('[data-widget-id="com.pulsehub.artifact.canary-audit"]');
                const activeTab = document.querySelector('[role="tab"].canvas-tab-btn[aria-selected="true"]');
                const rect = card?.getBoundingClientRect();
                const inView = Boolean(
                  rect &&
                  rect.width > 50 &&
                  rect.right > 0 &&
                  rect.left < window.innerWidth &&
                  rect.bottom > 0 &&
                  rect.top < window.innerHeight,
                );
                return modal === null && inView && Boolean(activeTab?.textContent?.includes('专注雷达'));
              })()`,
              5_000,
            );

            const located = await page.evalJson<{
              isHighlighted: boolean;
              activeTabText: string;
            }>(`(() => {
              const card = document.querySelector('[data-widget-id="com.pulsehub.artifact.canary-audit"]');
              const activeTab = document.querySelector('[role="tab"].canvas-tab-btn[aria-selected="true"]');
              return {
                isHighlighted: card?.getAttribute('data-locate-highlighted') === 'true',
                activeTabText: activeTab?.textContent || '',
              };
            })()`);
            expect(located.isHighlighted).toBe(true);
            expect(located.activeTabText).toContain('专注雷达');

            // 3. Test ACP conversation content match jump -> opens AcpFocusModal on release-ops canvas
            await dispatchKey(page, 'k', { code: 'KeyK', metaKey: true });
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="command-palette-input"]'))`,
              5_000,
            );
            await setInputValue(page, '[data-testid="command-palette-input"]', '重试路径未清理');
            await page.waitFor(
              `document.querySelectorAll('[data-testid="command-palette-group-contentMatches"] [data-testid="command-palette-item"]').length >= 1`,
              5_000,
            );

            await dispatchKey(page, 'Enter', {
              code: 'Enter',
              targetSelector: '[data-testid="command-palette-input"]',
            });
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="acp-focus-modal"]'))`,
              5_000,
            );

            const focusOpened = await page.evalJson<{
              activeTabText: string;
              focusVisible: boolean;
            }>(`(() => {
              const activeTab = document.querySelector('[role="tab"].canvas-tab-btn[aria-selected="true"]');
              return {
                activeTabText: activeTab?.textContent || '',
                focusVisible: document.querySelector('[data-testid="acp-focus-modal"]') !== null,
              };
            })()`);
            expect(focusOpened.focusVisible).toBe(true);
            expect(focusOpened.activeTabText).toContain('发布值班室');

            // Close AcpFocusModal, switch to Paper light theme, and capture light-theme Cmd+K evidence
            await dispatchKey(page, 'Escape', { code: 'Escape' });
            await page.waitFor(
              `document.querySelector('[data-testid="acp-focus-modal"]') === null`,
              5_000,
            );

            await dispatchKey(page, 'k', { code: 'KeyK', metaKey: true });
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="command-palette-input"]'))`,
              5_000,
            );
            await setInputValue(page, '[data-testid="command-palette-input"]', 'Paper');
            await sleep(80);
            await dispatchKey(page, 'Enter', {
              code: 'Enter',
              targetSelector: '[data-testid="command-palette-input"]',
            });
            await page.waitFor(
              `document.documentElement.dataset.theme === 'paper'`,
              5_000,
            );

            await dispatchKey(page, 'k', { code: 'KeyK', metaKey: true });
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="command-palette-input"]'))`,
              5_000,
            );
            await setInputValue(page, '[data-testid="command-palette-input"]', 'is_admin');
            await page.waitFor(
              `document.querySelectorAll('[data-testid="command-palette-group-contentMatches"] mark.command-palette-mark').length >= 1`,
              5_000,
            );

            await maybeCaptureScreenshot(page, 'issue-354-light-content-matches.png');

            await dispatchKey(page, 'Escape', {
              code: 'Escape',
              targetSelector: '[data-testid="command-palette-input"]',
            });
            await page.waitFor(
              `document.querySelector('[data-testid="command-palette-modal"]') === null`,
              5_000,
            );

            // Verify idle canvas runs at 0 FPS (no active rAF loop on static canvas)
            const idleRafCount = await page.evalJson<number>(`(() => new Promise((resolve) => {
              let ticks = 0;
              const orig = window.requestAnimationFrame;
              window.requestAnimationFrame = function(cb) {
                ticks += 1;
                return orig.call(window, cb);
              };
              setTimeout(() => {
                window.requestAnimationFrame = orig;
                resolve(ticks);
              }, 160);
            }))()`);
            expect(idleRafCount).toBe(0);

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1360, height: 860, deviceScaleFactor: 2 } },
        );
      });
    },
    45_000,
  );
});
