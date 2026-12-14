import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import {
  withHeadlessPage,
  withViteTestServer,
  type HeadlessPageSession,
} from '../helpers/headlessChrome';

const EVIDENCE_DIR = resolve(process.cwd(), 'test-results');

async function captureEvidencePng(page: HeadlessPageSession, filename: string): Promise<void> {
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  const result = (await page.cdp.send('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
  })) as { data: string };
  const target = resolve(EVIDENCE_DIR, filename);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, Buffer.from(result.data, 'base64'));
}

async function seedCrossCanvasAcpWorkspace(
  page: HeadlessPageSession,
  options: { idleOnly?: boolean; themeId?: 'obsidian' | 'paper' } = {},
): Promise<void> {
  const idleOnly = Boolean(options.idleOnly);
  const themeId = options.themeId ?? 'obsidian';

  await page.evalJson(`(() => {
    const now = Date.now();
    window.localStorage.clear();
    window.localStorage.setItem('pulse-hub:desktop-settings-preview', JSON.stringify({
      activeCanvasId: 'default',
      locale: 'zh-CN',
    }));
    window.localStorage.setItem('pulse-hub:theme-id', ${JSON.stringify(themeId)});
    window.localStorage.setItem('pulse-hub:developer-mode', 'false');

    const canvases = [
      { id: 'default', name: '默认画布', sortOrder: 0 },
      { id: 'gh', name: 'GitHub 研发流', sortOrder: 1 },
    ];
    window.localStorage.setItem('pulse-hub:preview:canvases', JSON.stringify(canvases));
    window.localStorage.setItem('pulse-hub:preview:layouts-by-canvas', JSON.stringify({
      default: [],
      gh: [],
    }));

    const sessions = ${idleOnly}
      ? [
          {
            sessionId: 'acp-idle-default',
            canvasId: 'default',
            title: 'Claude Code · workspace',
            engine: 'claude',
            cwd: '/tmp/workspace/pulse-hub',
            archived: false,
            x: 80,
            y: 120,
            w: 360,
            h: 440,
            visible: true,
            zIndex: 1,
            pinned: false,
            status: 'idle',
            timeline: [
              { id: 'u-idle-1', kind: 'user', text: 'Ready for next task', ts: now - 8000 }
            ],
            archivedAt: null,
            createdAt: now - 20000,
            updatedAt: now - 8000,
          },
          {
            sessionId: 'acp-idle-gh',
            canvasId: 'gh',
            title: 'Codex · release-bot',
            engine: 'codex',
            cwd: '/tmp/workspace/release-bot',
            archived: false,
            x: 120,
            y: 120,
            w: 360,
            h: 440,
            visible: true,
            zIndex: 2,
            pinned: false,
            status: 'done',
            timeline: [
              { id: 'u-idle-2', kind: 'user', text: 'Check release tags', ts: now - 12000 },
              { id: 'a-idle-2', kind: 'assistant', text: 'Release tags verified.', ts: now - 10000 }
            ],
            archivedAt: null,
            createdAt: now - 18000,
            updatedAt: now - 10000,
          }
        ]
      : [
          {
            sessionId: 'acp-def-running',
            canvasId: 'default',
            title: 'Claude Code · api-gateway',
            engine: 'claude',
            cwd: '/tmp/workspace/api-gateway',
            archived: false,
            x: 60,
            y: 110,
            w: 360,
            h: 440,
            visible: true,
            zIndex: 1,
            pinned: false,
            status: 'running',
            timeline: [
              { id: 'u-run', kind: 'user', text: 'Profile request latency', ts: now - 6000 },
              { id: 't-run', kind: 'tool', toolCallId: 'tc-1', title: 'Run gateway benchmark', status: 'running', ts: now - 3000 }
            ],
            archivedAt: null,
            createdAt: now - 15000,
            updatedAt: now - 3000,
          },
          {
            sessionId: 'acp-def-idle',
            canvasId: 'default',
            title: 'OpenCode · docs-site',
            engine: 'opencode',
            cwd: '/tmp/workspace/docs-site',
            archived: false,
            x: 450,
            y: 110,
            w: 360,
            h: 440,
            visible: true,
            zIndex: 2,
            pinned: false,
            status: 'idle',
            timeline: [
              { id: 'u-idle', kind: 'user', text: 'Wait for changelog update', ts: now - 14000 }
            ],
            archivedAt: null,
            createdAt: now - 16000,
            updatedAt: now - 14000,
          },
          {
            sessionId: 'acp-gh-waiting',
            canvasId: 'gh',
            title: 'Codex · pr-release',
            engine: 'codex',
            cwd: '/tmp/workspace/pr-release',
            archived: false,
            x: 80,
            y: 110,
            w: 360,
            h: 440,
            visible: true,
            zIndex: 3,
            pinned: false,
            status: 'waiting',
            timeline: [
              { id: 'u-wait', kind: 'user', text: 'Push release branch and open PR', ts: now - 4000 },
              {
                id: 'p-wait',
                kind: 'permission',
                requestId: 'req-gh-1',
                title: 'Allow git push origin feat/issue-352',
                options: [
                  { optionId: 'allow_once', name: 'Allow Once', kind: 'allow_once' },
                  { optionId: 'reject', name: 'Deny', kind: 'reject' }
                ],
                ts: now - 1000,
              }
            ],
            archivedAt: null,
            createdAt: now - 12000,
            updatedAt: now - 1000,
          },
          {
            sessionId: 'acp-gh-error',
            canvasId: 'gh',
            title: 'DSH · ci-runner',
            engine: 'dsh',
            cwd: '/tmp/workspace/ci-runner',
            archived: false,
            x: 470,
            y: 110,
            w: 360,
            h: 440,
            visible: true,
            zIndex: 4,
            pinned: false,
            status: 'error',
            lastError: 'ACP agent closed stdout unexpectedly',
            timeline: [
              { id: 'u-err', kind: 'user', text: 'Verify Linux CI artifact', ts: now - 5000 },
              { id: 'e-err', kind: 'error', summary: 'AI 助手连接已中断', hint: '请检查后重试', detail: 'closed stdout', ts: now - 2000 }
            ],
            archivedAt: null,
            createdAt: now - 11000,
            updatedAt: now - 2000,
          },
          {
            sessionId: 'acp-gh-unread',
            canvasId: 'gh',
            title: 'AGY · design-audit',
            engine: 'agy',
            cwd: '/tmp/workspace/design-audit',
            archived: false,
            x: 860,
            y: 110,
            w: 360,
            h: 440,
            visible: true,
            zIndex: 5,
            pinned: false,
            status: 'running',
            timeline: [
              { id: 'u-unread', kind: 'user', text: 'Check Paper & Obsidian contrast', ts: now - 4500 }
            ],
            archivedAt: null,
            createdAt: now - 10000,
            updatedAt: now - 2500,
          },
          // Excluded sessions: observer sub-session and archived session
          {
            sessionId: 'acp-observer-999',
            canvasId: 'gh',
            title: 'Observer Sidecar',
            engine: 'claude',
            cwd: '/tmp/workspace/observer',
            archived: false,
            x: 0,
            y: 0,
            w: 360,
            h: 440,
            visible: true,
            zIndex: 6,
            pinned: false,
            status: 'running',
            timeline: [],
            archivedAt: null,
            createdAt: now - 9000,
            updatedAt: now,
          },
          {
            sessionId: 'acp-archived-hidden',
            canvasId: 'gh',
            title: 'Archived Session',
            engine: 'claude',
            cwd: '/tmp/workspace/archived',
            archived: true,
            x: 0,
            y: 0,
            w: 360,
            h: 440,
            visible: false,
            zIndex: 7,
            pinned: false,
            status: 'error',
            timeline: [],
            archivedAt: now - 500,
            createdAt: now - 9000,
            updatedAt: now,
          }
        ];

    window.localStorage.setItem('pulse-hub:preview:acp-sessions', JSON.stringify(sessions));
    return true;
  })()`);
}

const STREAM_ISOLATION_HARNESS_HTML = `<!doctype html>
<html>
  <body>
    <div id="hud-isolation-root"></div>
    <script type="module">
      import React, { Profiler } from 'react';
      import ReactDOM from 'react-dom/client';
      import {
        AcpRuntimeStoreContext,
        createAcpRuntimeStore,
        HudAcpStatusMenu,
      } from '/src/features/agent/index.ts';
      import { createInitialAcpRuntimeState } from '/src/features/agent/timeline/model/acp-timeline/hydration.ts';
      import { reduceAcpEvent } from '/src/features/agent/timeline/model/acp-timeline/reducer.ts';
      import { AppHudHeader } from '/src/app/AppHudHeader.tsx';
      import { I18nProvider } from '/src/shared/i18n/index.ts';

      const store = createAcpRuntimeStore({
        's-stream': createInitialAcpRuntimeState('running'),
      });
      window.__hudStreamStore = store;
      window.__hudRenders = { headerCommits: 0, menuCommits: 0 };

      const sessions = [
        {
          sessionId: 's-stream',
          canvasId: 'default',
          title: 'Streaming Session',
          engine: 'claude',
          cwd: '/tmp/repo',
          archived: false,
          x: 60,
          y: 80,
          w: 360,
          h: 440,
          visible: true,
          zIndex: 1,
          pinned: false,
          status: 'running',
          timeline: [],
          archivedAt: null,
          createdAt: 1000,
          updatedAt: 1000,
        },
      ];
      const canvases = [{ id: 'default', name: '默认画布', sortOrder: 0 }];
      const noop = () => {};

      function Harness() {
        return React.createElement(
          AcpRuntimeStoreContext.Provider,
          { value: store },
          React.createElement(
            I18nProvider,
            { localePreference: 'zh-CN', resolvedLocale: 'zh-CN', onChangeLocalePreference: noop },
            React.createElement(
              Profiler,
              {
                id: 'hud-header-probe',
                onRender: () => {
                  window.__hudRenders.headerCommits += 1;
                },
              },
              React.createElement(AppHudHeader, {
                desktop: {
                  activeEdge: null,
                  resolvedLocale: 'zh-CN',
                  activeCanvasId: 'default',
                  desktopSettings: { framelessGlass: false, closeToTray: true },
                  handleUpdateDesktopSettings: noop,
                },
                edgeSummon: { handleSummonEdge: noop },
                hitl: {
                  hitlTrayOpen: false,
                  toggleHitlTray: noop,
                  setHitlTrayOpen: noop,
                  hitlSnapshot: {
                    pendingAsks: [],
                    ephemeralCards: [],
                    pendingAskCount: 0,
                    totalCount: 0,
                    hasAttention: false,
                  },
                },
                agent: { acpOpen: false, toggleAcpDrawer: noop },
                notifications: {
                  notificationCenterOpen: false,
                  unreadNotificationCount: 0,
                  notificationSettings: { notificationsMuted: false, autoRoutingPaused: false },
                  toggleNotificationCenter: noop,
                  handleToggleAutoRoutingPaused: noop,
                },
              }),
            ),
            React.createElement(
              Profiler,
              {
                id: 'hud-menu-probe',
                onRender: () => {
                  window.__hudRenders.menuCommits += 1;
                },
              },
              React.createElement(HudAcpStatusMenu, {
                sessions,
                canvases,
                activeCanvasId: 'default',
                resolvedLocale: 'zh-CN',
                acpRuntimeStore: store,
              }),
            ),
          ),
        );
      }

      ReactDOM.createRoot(document.getElementById('hud-isolation-root')).render(
        React.createElement(Harness),
      );
      window.__hudHarnessReady = true;
    </script>
  </body>
</html>`;

describe('Tier 2 Browser E2E: Global HUD ACP Status Capsule & Cross-Canvas Command Panel (Issue #352)', () => {
  browserIt(
    'aggregates cross-canvas ACP states at 0 FPS, switches scope tabs, jumps across canvases (locate & focus), collapses idle sessions, and renders cleanly in dark and paper light themes',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 300 });
            await seedCrossCanvasAcpWorkspace(page, { idleOnly: false, themeId: 'obsidian' });
            await page.reload({ ignoreCache: true, waitAfterLoadMs: 300 });

            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="hud-acp-status-trigger"]'))`,
              12_000,
            );

            // Emit background completion on acp-gh-unread so it transitions to unread done
            await page.evalJson(`(() => {
              window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
                detail: [
                  { sessionId: 'acp-gh-unread', kind: 'textChunk', text: 'Contrast ratios verified across Paper and Obsidian.' },
                  { sessionId: 'acp-gh-unread', kind: 'turnFinished', stopReason: 'end_turn' }
                ]
              }));
              return true;
            })()`);

            await page.waitFor(
              `(() => {
                const btn = document.querySelector('[data-testid="hud-acp-status-trigger"]');
                return btn?.getAttribute('data-unread-count') === '1' &&
                  btn?.getAttribute('data-attention-count') === '1' &&
                  btn?.getAttribute('data-error-count') === '1' &&
                  btn?.getAttribute('data-running-count') === '1' &&
                  btn?.getAttribute('data-total-count') === '5';
              })()`,
              8_000,
            );

            // Emit rapid streaming deltas on running session; counts and error list must stay stable
            await page.evalJson(`(() => {
              for (let i = 0; i < 15; i += 1) {
                window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
                  detail: [
                    { sessionId: 'acp-def-running', kind: 'thoughtChunk', text: 'Chunk ' + i },
                    { sessionId: 'acp-def-running', kind: 'textChunk', text: 'Token ' + i + ' ' }
                  ]
                }));
              }
              return true;
            })()`);

            // Verify placement (left of Cmd+K), drag region opt-out, 0 FPS (no infinite animation)
            const capsuleCheck = await page.evalJson<{
              leftOfSearch: boolean;
              dragAttr: string | null;
              btnAnim: string;
              dotAnims: string[];
              text: string;
            }>(`(() => {
              const btn = document.querySelector('[data-testid="hud-acp-status-trigger"]');
              const search = document.querySelector('[data-testid="hud-command-palette-trigger"]');
              const btnRect = btn.getBoundingClientRect();
              const searchRect = search.getBoundingClientRect();
              const dotAnims = Array.from(btn.querySelectorAll('.hud-acp-dot')).map(
                (el) => getComputedStyle(el).animationName,
              );
              return {
                leftOfSearch: btnRect.right <= searchRect.left + 1,
                dragAttr: btn.getAttribute('data-tauri-drag-region'),
                btnAnim: getComputedStyle(btn).animationName,
                dotAnims,
                text: btn.textContent || '',
              };
            })()`);

            expect(capsuleCheck.leftOfSearch).toBe(true);
            expect(capsuleCheck.dragAttr).toBe('false');
            expect(capsuleCheck.btnAnim).toBe('none');
            expect(capsuleCheck.dotAnims.every((name) => name === 'none')).toBe(true);
            expect(capsuleCheck.text).toContain('待回复 1');
            expect(capsuleCheck.text).toContain('出错 1');
            expect(capsuleCheck.text).toContain('运行 1');
            expect(capsuleCheck.text).toContain('完成 1');

            // 1. Open dropdown command panel
            await page.evalJson(
              `document.querySelector('[data-testid="hud-acp-status-trigger"]')?.click()`,
            );
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="hud-acp-status-popover"]'))`,
              5_000,
            );

            const allScopeSnapshot = await page.evalJson<{
              allSelected: string | null;
              allCount: string | null;
              currentCount: string | null;
              rowIds: string[];
              waitingCanvas: string | null;
              hasIdleToggle: boolean;
              idleCollapsed: boolean;
              popoverText: string;
            }>(`(() => {
              const rows = Array.from(document.querySelectorAll('.hud-acp-row'));
              const waitingRow = document.querySelector('[data-testid="hud-acp-row-canvas-acp-gh-waiting"]');
              const idleToggle = document.querySelector('[data-testid="hud-acp-idle-toggle"]');
              return {
                allSelected: document.querySelector('[data-testid="hud-acp-scope-all"]')?.getAttribute('aria-selected') ?? null,
                allCount: document.querySelector('[data-testid="hud-acp-scope-all-count"]')?.textContent?.trim() ?? null,
                currentCount: document.querySelector('[data-testid="hud-acp-scope-current-count"]')?.textContent?.trim() ?? null,
                rowIds: rows.map((r) => r.getAttribute('data-session-id') || ''),
                waitingCanvas: waitingRow?.textContent?.trim() ?? null,
                hasIdleToggle: Boolean(idleToggle),
                idleCollapsed: idleToggle?.getAttribute('aria-expanded') === 'false',
                popoverText: document.querySelector('[data-testid="hud-acp-status-popover"]')?.textContent || '',
              };
            })()`);

            expect(allScopeSnapshot.allSelected).toBe('true');
            expect(allScopeSnapshot.allCount).toBe('5');
            expect(allScopeSnapshot.currentCount).toBe('2');
            // Urgency order: waiting -> error -> unread_done -> running (idle folded initially)
            expect(allScopeSnapshot.rowIds).toEqual([
              'acp-gh-waiting',
              'acp-gh-error',
              'acp-gh-unread',
              'acp-def-running',
            ]);
            expect(allScopeSnapshot.waitingCanvas).toBe('GitHub 研发流');
            expect(allScopeSnapshot.hasIdleToggle).toBe(true);
            expect(allScopeSnapshot.idleCollapsed).toBe(true);
            expect(allScopeSnapshot.popoverText).not.toContain('acp-observer-999');
            expect(allScopeSnapshot.popoverText).not.toContain('acp-archived-hidden');
            expect(allScopeSnapshot.popoverText).not.toContain('ACP');

            // Capture Dark Theme screenshot with cross-canvas popover open
            await captureEvidencePng(page, 'issue-352-dark-capsule-popover.png');

            // Expand idle group and verify idle row appears
            await page.evalJson(
              `document.querySelector('[data-testid="hud-acp-idle-toggle"]')?.click()`,
            );
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="hud-acp-row-acp-def-idle"]'))`,
              4_000,
            );

            // Switch to "Current Canvas" tab and verify filtering
            await page.evalJson(
              `document.querySelector('[data-testid="hud-acp-scope-current"]')?.click()`,
            );
            await page.waitFor(
              `document.querySelector('[data-testid="hud-acp-scope-current"]')?.getAttribute('aria-selected') === 'true'`,
              4_000,
            );
            const currentScopeIds = await page.evalJson<string[]>(
              `Array.from(document.querySelectorAll('.hud-acp-row')).map((r) => r.getAttribute('data-session-id') || '')`,
            );
            expect(currentScopeIds).toEqual(['acp-def-running', 'acp-def-idle']);

            // Switch back to "All Canvases" tab
            await page.evalJson(
              `document.querySelector('[data-testid="hud-acp-scope-all"]')?.click()`,
            );
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="hud-acp-row-acp-gh-waiting"]'))`,
              4_000,
            );

            // Switch to Paper light theme live via Settings to capture Paper screenshot
            await page.evalJson(
              `document.querySelector('[data-testid="hud-settings-trigger"]')?.click()`,
            );
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="settings-appearance-tab"]'))`,
              5_000,
            );
            await page.evalJson(`(() => {
              const paperBtn = Array.from(document.querySelectorAll('.theme-option'))
                .find((el) => el.textContent && el.textContent.includes('Paper'));
              paperBtn?.click();
              return Boolean(paperBtn);
            })()`);
            await page.waitFor(
              `document.documentElement.dataset.theme === 'paper'`,
              5_000,
            );
            // Close settings modal
            await page.evalJson(
              `document.querySelector('[data-testid="settings-close-btn"]')?.click()`,
            );
            await page.waitFor(
              `!document.querySelector('[data-testid="settings-appearance-tab"]')`,
              5_000,
            );

            // Re-open HUD ACP status popover in Paper theme and capture screenshot
            await page.evalJson(
              `document.querySelector('[data-testid="hud-acp-status-trigger"]')?.click()`,
            );
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="hud-acp-status-popover"]'))`,
              5_000,
            );
            await captureEvidencePng(page, 'issue-352-paper-capsule-popover.png');

            // 2. Click cross-canvas waiting row main button -> switches to 'gh' canvas, locates card, does NOT open Focus modal
            await page.evalJson(
              `document.querySelector('[data-testid="hud-acp-row-main-acp-gh-waiting"]')?.click()`,
            );
            await page.waitFor(
              `Boolean(document.querySelector('.acp-session-card[data-session-id="acp-gh-waiting"]')) &&
               !document.querySelector('[data-testid="hud-acp-status-popover"]')`,
              8_000,
            );
            const focusAfterRowClick = await page.evalJson<boolean>(
              `Boolean(document.querySelector('[data-testid="acp-focus-modal"]'))`,
            );
            expect(focusAfterRowClick).toBe(false);

            // Switch back to 'default' canvas via bottom switcher, open popover, test Focus quick action on cross-canvas error card
            await page.evalJson(`(() => {
              const tabs = Array.from(document.querySelectorAll('.canvas-tab-btn'));
              const defTab = tabs.find((el) => el.textContent?.includes('默认画布'));
              defTab?.click();
              return Boolean(defTab);
            })()`);
            await page.waitFor(
              `Boolean(document.querySelector('.acp-session-card[data-session-id="acp-def-running"]'))`,
              8_000,
            );

            await page.evalJson(
              `document.querySelector('[data-testid="hud-acp-status-trigger"]')?.click()`,
            );
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="hud-acp-row-focus-acp-gh-error"]'))`,
              5_000,
            );
            await page.evalJson(
              `document.querySelector('[data-testid="hud-acp-row-focus-acp-gh-error"]')?.click()`,
            );
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="acp-focus-modal"]')) &&
               Boolean(document.querySelector('.acp-session-card[data-session-id="acp-gh-error"]'))`,
              8_000,
            );

            // Close Focus Modal and verify Shift+Click on row also opens Focus Modal
            await page.evalJson(`(() => {
              window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
              return true;
            })()`);
            await page.waitFor(
              `!document.querySelector('[data-testid="acp-focus-modal"]')`,
              5_000,
            );

            await page.evalJson(
              `document.querySelector('[data-testid="hud-acp-status-trigger"]')?.click()`,
            );
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="hud-acp-row-main-acp-def-running"]'))`,
              5_000,
            );
            await page.evalJson(`(() => {
              const btn = document.querySelector('[data-testid="hud-acp-row-main-acp-def-running"]');
              btn?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }));
              return true;
            })()`);
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="acp-focus-modal"]')) &&
               Boolean(document.querySelector('.acp-session-card[data-session-id="acp-def-running"]'))`,
              8_000,
            );

            // Close Focus Modal, open popover, test Esc dismiss & outside click dismiss
            await page.evalJson(`(() => {
              window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
              return true;
            })()`);
            await page.waitFor(
              `!document.querySelector('[data-testid="acp-focus-modal"]')`,
              5_000,
            );

            await page.evalJson(
              `document.querySelector('[data-testid="hud-acp-status-trigger"]')?.click()`,
            );
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="hud-acp-status-popover"]'))`,
              5_000,
            );
            await page.evalJson(`(() => {
              window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
              return true;
            })()`);
            await page.waitFor(
              `!document.querySelector('[data-testid="hud-acp-status-popover"]')`,
              5_000,
            );

            await page.evalJson(
              `document.querySelector('[data-testid="hud-acp-status-trigger"]')?.click()`,
            );
            await page.waitFor(
              `Boolean(document.querySelector('[data-testid="hud-acp-status-popover"]'))`,
              5_000,
            );
            await page.evalJson(`(() => {
              const canvas = document.querySelector('.hybrid-canvas-root') || document.body;
              canvas.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
              return true;
            })()`);
            await page.waitFor(
              `!document.querySelector('[data-testid="hud-acp-status-popover"]')`,
              5_000,
            );

            // 3. Seed all-idle dark workspace to verify restrained idle capsule & capture screenshot
            await seedCrossCanvasAcpWorkspace(page, { idleOnly: true, themeId: 'obsidian' });
            await page.reload({ ignoreCache: true, waitAfterLoadMs: 300 });
            await page.waitFor(
              `document.querySelector('[data-testid="hud-acp-status-trigger"]')?.getAttribute('data-state') === 'idle' &&
               document.querySelector('[data-testid="hud-acp-idle-count"]')?.textContent?.trim() === '2'`,
              12_000,
            );
            await captureEvidencePng(page, 'issue-352-dark-idle-capsule.png');

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1360, height: 840, deviceScaleFactor: 1 } },
        );
      });
    },
    90_000,
  );

  browserIt(
    'keeps AppHudHeader at 0 extra React re-renders during streaming ACP text/thought/tool deltas',
    async () => {
      await withViteTestServer(
        async (baseUrl) => {
          await withHeadlessPage(async (page) => {
            await page.navigate(`${baseUrl}/__hud-acp-isolation.html`, { waitAfterLoadMs: 200 });
            await page.waitFor(`window.__hudHarnessReady === true`, 10_000);

            const before = await page.evalJson<{ headerCommits: number; menuCommits: number }>(
              `({ ...window.__hudRenders })`,
            );

            // Emit 30 high-frequency streaming text/thought/tool deltas into AcpRuntimeStore
            await page.evalJson(`(async () => {
              const { reduceAcpEvent } = await import('/src/features/agent/timeline/model/acp-timeline/reducer.ts');
              const store = window.__hudStreamStore;
              let rt = store.get('s-stream');
              for (let i = 0; i < 15; i += 1) {
                rt = reduceAcpEvent(rt, { sessionId: 's-stream', kind: 'thoughtChunk', text: 'step ' + i });
                store.set('s-stream', rt);
                rt = reduceAcpEvent(rt, { sessionId: 's-stream', kind: 'textChunk', text: 'token ' + i + ' ' });
                store.set('s-stream', rt);
              }
              return new Promise((resolve) => requestAnimationFrame(() => resolve(true)));
            })()`);

            const afterStream = await page.evalJson<{ headerCommits: number; menuCommits: number }>(
              `({ ...window.__hudRenders })`,
            );
            expect(afterStream.headerCommits).toBe(before.headerCommits);
            expect(afterStream.menuCommits).toBe(before.menuCommits);

            // Transitioning to done/unread MUST update HudAcpStatusMenu while keeping AppHudHeader at 0 extra commits
            await page.evalJson(`(async () => {
              const { reduceAcpEvent } = await import('/src/features/agent/timeline/model/acp-timeline/reducer.ts');
              const store = window.__hudStreamStore;
              const next = reduceAcpEvent(store.get('s-stream'), {
                sessionId: 's-stream',
                kind: 'turnFinished',
                stopReason: 'end_turn',
              });
              store.set('s-stream', next);
              return true;
            })()`);

            await page.waitFor(
              `document.querySelectorAll('[data-testid="hud-acp-status-trigger"]')[1]?.getAttribute('data-unread-count') === '1'`,
              5_000,
            );

            const afterStatusTransition = await page.evalJson<{
              headerCommits: number;
              menuCommits: number;
            }>(`({ ...window.__hudRenders })`);
            expect(afterStatusTransition.menuCommits).toBeGreaterThan(before.menuCommits);
            expect(page.errors).toEqual([]);
          });
        },
        {
          plugins: [
            {
              name: 'hud-acp-isolation-harness',
              configureServer(server) {
                server.middlewares.use('/__hud-acp-isolation.html', async (req, res, next) => {
                  if (req.url && req.url !== '/' && !req.url.startsWith('/?')) {
                    next();
                    return;
                  }
                  const html = await server.transformIndexHtml(
                    '/__hud-acp-isolation.html',
                    STREAM_ISOLATION_HARNESS_HTML,
                  );
                  res.setHeader('Content-Type', 'text/html; charset=utf-8');
                  res.end(html);
                });
              },
            },
          ],
        },
      );
    },
    60_000,
  );
});
