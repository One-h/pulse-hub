import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

describe('L3: Browser E2E One-Click Card AI Actions, Streaming, Cancel & Backfill (Issue #85)', () => {
  browserIt(
    'installs git-status, quick-scratchpad, and daily-briefing, supports streaming/cancel, copy, and result backfill/adopt with 0 console errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 800 });

            // 1. Configure global default working directory via Settings -> Agent (ACP)
            await page.evalJson(`(() => {
              const btn = Array.from(document.querySelectorAll('button')).find((b) =>
                b.textContent && b.textContent.includes('设置')
              );
              if (!btn) throw new Error('missing settings button');
              btn.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));

            await page.evalJson(`(() => {
              const agentTab = Array.from(document.querySelectorAll('[role="tab"]')).find((b) =>
                b.textContent && (b.textContent.includes('AI 助手') || b.textContent.includes('Agent'))
              );
              if (!agentTab) throw new Error('missing AI 助手 tab');
              agentTab.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));

            await page.evalJson(`(() => {
              const input = document.querySelector('[aria-label="全局默认工作目录"]');
              if (!input) throw new Error('missing defaultCwd input');
              const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
              setter.call(input, '/Users/demo/pulse-hub');
              input.dispatchEvent(new Event('input', { bubbles: true }));
              const closeBtn = document.querySelector('.modal-card-settings .icon-btn');
              closeBtn?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));

            // 2. Install all builtin showcase cards via BottomDock "+ 添加卡片" -> "一键全装"
            await page.evalJson(`(() => {
              const addBtn = document.querySelector('.canvas-add-card-btn');
              if (!addBtn) throw new Error('missing + 添加卡片 button');
              addBtn.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));

            await page.evalJson(`(() => {
              const installAll = document.querySelector('.add-card-install-all-btn');
              if (!installAll) throw new Error('missing install-all button');
              installAll.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 600));

            // Close popover
            await page.evalJson(`(() => {
              document.querySelector('.add-card-popover .icon-btn')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));

            // 3. Test loading state + Cancel on git-status using slow mock
            await page.evalJson(`(() => {
              window.__PULSE_HUB_PREVIEW_AI_MOCK__ = {
                chunkDelayMs: 600,
                chunks: ['Part 1 ', 'Part 2'],
              };
              const btn = document.querySelector('[data-testid="widget-action-com.pulsehub.git-status-summarize_changes"]');
              if (!btn) throw new Error('missing git-status AI button');
              btn.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 120));

            const runningCheck = await page.evalJson<{ status: string | null; hasCancelBtn: boolean }>(`(() => ({
              status: document.querySelector('[data-testid="card-ai-panel-com.pulsehub.git-status"]')?.getAttribute('data-ai-status') ?? null,
              hasCancelBtn: Boolean(document.querySelector('[data-testid="card-ai-cancel-com.pulsehub.git-status"]')),
            }))()`);
            expect(runningCheck).toEqual({ status: 'running', hasCancelBtn: true });

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="card-ai-cancel-com.pulsehub.git-status"]')?.click();
              window.__PULSE_HUB_PREVIEW_AI_MOCK__ = undefined;
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 120));

            const cancelledStatus = await page.evalJson<string | null>(
              `document.querySelector('[data-testid="card-ai-panel-com.pulsehub.git-status"]')?.getAttribute('data-ai-status') ?? null`,
            );
            expect(cancelledStatus).toBe('cancelled');

            // 4. Trigger real preview execution on git-status -> verify completion, cwd display & backfill into SchemaCard
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="card-ai-dismiss-com.pulsehub.git-status"]')?.click();
              const btn = document.querySelector('[data-testid="widget-action-com.pulsehub.git-status-summarize_changes"]');
              btn.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 450));

            const gitDone = await page.evalJson<{
              status: string | null;
              panelText: string;
              cardMarkdown: string;
              hasCopy: boolean;
              hasAdopt: boolean;
            }>(`(() => {
              const panel = document.querySelector('[data-testid="card-ai-panel-com.pulsehub.git-status"]');
              const frame = document.querySelector('[data-widget-id="com.pulsehub.git-status"]');
              return {
                status: panel?.getAttribute('data-ai-status') ?? null,
                panelText: panel?.textContent ?? '',
                cardMarkdown: frame?.querySelector('.schema-markdown-block')?.textContent ?? '',
                hasCopy: Boolean(document.querySelector('[data-testid="card-ai-copy-com.pulsehub.git-status"]')),
                hasAdopt: Boolean(document.querySelector('[data-testid="card-ai-adopt-com.pulsehub.git-status"]')),
              };
            })()`);
            expect(gitDone.status).toBe('completed');
            expect(gitDone.panelText).toContain('/Users/demo/pulse-hub');
            expect(gitDone.panelText).toContain('Commit');
            expect(gitDone.cardMarkdown).toContain('改动总结');
            expect(gitDone.hasCopy).toBe(true);
            expect(gitDone.hasAdopt).toBe(true);

            // Adopt git-status closes panel cleanly while keeping backfilled summary inside card
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="card-ai-adopt-com.pulsehub.git-status"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 200));
            const gitPanelGone = await page.evalJson<boolean>(
              `!document.querySelector('[data-testid="card-ai-panel-com.pulsehub.git-status"]')`,
            );
            expect(gitPanelGone).toBe(true);

            // 5. Trigger on daily-briefing -> adopt -> verify "AI 站会" tab appears & activates
            await page.evalJson(`(() => {
              const btn = document.querySelector('[data-testid="widget-action-com.pulsehub.daily-briefing-generate_standup"]');
              if (!btn) throw new Error('missing daily-briefing AI button');
              btn.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 450));

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="card-ai-adopt-com.pulsehub.daily-briefing"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 250));

            const briefingActiveTab = await page.evalJson<string | null>(`(() => {
              const frame = document.querySelector('[data-widget-id="com.pulsehub.daily-briefing"]');
              const active = frame?.querySelector('[role="tab"][aria-selected="true"]');
              return active?.textContent ?? null;
            })()`);
            expect(briefingActiveTab).toContain('AI 站会');

            // 6. Trigger on quick-scratchpad -> adopt -> verify panel closes and no runtime errors
            await page.evalJson(`(() => {
              const btn = document.querySelector('[data-testid="widget-action-com.pulsehub.quick-scratchpad-organize_todos"]');
              if (!btn) throw new Error('missing quick-scratchpad AI button');
              btn.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 450));

            const scratchPanelStatus = await page.evalJson<string | null>(
              `document.querySelector('[data-testid="card-ai-panel-com.pulsehub.quick-scratchpad"]')?.getAttribute('data-ai-status') ?? null`,
            );
            expect(scratchPanelStatus).toBe('completed');

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="card-ai-adopt-com.pulsehub.quick-scratchpad"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 250));

            const scratchAdopted = await page.evalJson<{
              panelClosed: boolean;
              toastText: string;
              scratchActiveNoteId: string | null;
            }>(`(() => {
              const savedStates = JSON.parse(localStorage.getItem('pulse-hub:preview:states') || '{}');
              const scratchState = savedStates['com.pulsehub.quick-scratchpad'] || {};
              return {
                panelClosed: !document.querySelector('[data-testid="card-ai-panel-com.pulsehub.quick-scratchpad"]'),
                toastText: document.querySelector('.hud-toast')?.textContent ?? '',
                scratchActiveNoteId: scratchState.activeNoteId ?? null,
              };
            })()`);
            expect(scratchAdopted.panelClosed).toBe(true);
            expect(scratchAdopted.toastText).toContain('已采纳');
            expect(scratchAdopted.scratchActiveNoteId).toBe('ai-todos');
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 900, deviceScaleFactor: 1 } },
        );
      });
    },
    60000,
  );
});
