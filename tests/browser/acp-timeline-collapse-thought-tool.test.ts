import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

async function saveScreenshot(
  cdp: { send<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> },
  fileName: string,
): Promise<void> {
  const outDir = path.resolve(process.cwd(), 'test-results');
  fs.mkdirSync(outDir, { recursive: true });
  const res = await cdp.send<{ data?: string }>('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
  });
  if (res?.data) {
    fs.writeFileSync(path.join(outDir, fileName), Buffer.from(res.data, 'base64'));
  }
}

describe('L2/L3: ACP Timeline Collapses Only Consecutive Thought/Tool (Issue #336)', () => {
  browserIt(
    'keeps multi-wave assistant replies and transitional narration visible in main chat flow, collapses only consecutive thought/tool/resolved-permission, toggles smoothly with 0 errors and 0 FPS idle',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

            const cardSnap = await page.evalJson<{
              sessionId: string;
              blockKinds: string[];
              assistantTexts: string[];
              processSummaries: string[];
              collapsedStates: Array<string | null>;
              idleRafCalls: number;
            }>(`(async () => {
              const delay = (ms) => new Promise((r) => setTimeout(r, ms));
              const waitFor = async (fn, ms = 5000) => {
                const end = Date.now() + ms;
                while (Date.now() < end) {
                  const v = fn();
                  if (v) return v;
                  await delay(40);
                }
                throw new Error('Timed out waiting for selector');
              };

              const addBtn = await waitFor(() =>
                document.querySelector('[data-testid="dock-add-card-btn"], .canvas-add-card-btn'),
              );
              addBtn.click();

              const cwdInput = await waitFor(() =>
                document.querySelector('[data-testid="acp-cwd-input"]'),
              );
              const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
              setter.call(cwdInput, '/tmp/projects/pulse-hub');
              cwdInput.dispatchEvent(new Event('input', { bubbles: true }));
              document.querySelector('.add-card-acp-section button[type="submit"]').click();

              const card = await waitFor(() => document.querySelector('.acp-session-card'));
              const sid = card.getAttribute('data-session-id');

              const wave1Report =
                '第一波巡检正式报告：已完成核心链路排查，P95 延迟 38ms、错误率 0.00%。\\n\\n- API 网关健康检查通过\\n- 数据库连接池水位 32%\\n- 等待定时巡检下一波增量采集。';

              window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
                detail: [
                  { sessionId: sid, kind: 'statusChanged', status: 'running', ts: 1000 },
                  { sessionId: sid, kind: 'userPrompt', text: '开启巡检并持续输出多波报告与中间说明', ts: 1001 },
                  { sessionId: sid, kind: 'thoughtChunk', text: '先检查主干指标与错误分布', ts: 1002 },
                  {
                    sessionId: sid,
                    kind: 'toolCall',
                    toolCallId: 'tc-1',
                    title: '查询服务健康与 P95 指标',
                    status: 'completed',
                    toolKind: 'read',
                    locations: ['crates/core-bus/src/health.rs:24'],
                    ts: 1003,
                  },
                  { sessionId: sid, kind: 'textChunk', text: wave1Report, ts: 1004 },
                  {
                    sessionId: sid,
                    kind: 'toolCall',
                    toolCallId: 'tc-2',
                    title: 'Tick 2 · 拉取增量日志',
                    status: 'completed',
                    toolKind: 'read',
                    ts: 1005,
                  },
                  { sessionId: sid, kind: 'textChunk', text: '下面核对慢查询明细。', ts: 1006 },
                  { sessionId: sid, kind: 'thoughtChunk', text: '结合慢查询日志确认无阻塞', ts: 1007 },
                  {
                    sessionId: sid,
                    kind: 'permissionRequest',
                    requestId: 'perm-336',
                    title: '允许导出巡检快照到临时目录？',
                    options: [{ optionId: 'allow_once', name: 'Allow Once', kind: 'allow_once' }],
                    ts: 1008,
                  },
                  {
                    sessionId: sid,
                    kind: 'permissionResolved',
                    requestId: 'perm-336',
                    decision: 'allow_once',
                    title: '允许导出巡检快照到临时目录？',
                    ts: 1009,
                  },
                  {
                    sessionId: sid,
                    kind: 'toolCall',
                    toolCallId: 'tc-3',
                    title: '校验慢查询统计',
                    status: 'completed',
                    toolKind: 'execute',
                    ts: 1010,
                  },
                  {
                    sessionId: sid,
                    kind: 'textChunk',
                    text: 'Tick 2 巡检完成：零异常、所有分片运行平稳。',
                    ts: 1011,
                  },
                  { sessionId: sid, kind: 'turnFinished', stopReason: 'end_turn', ts: 1012 },
                ],
              }));

              await delay(220);

              // Verify 0 FPS idle once settled
              let idleRafCalls = 0;
              const origRaf = window.requestAnimationFrame.bind(window);
              window.requestAnimationFrame = (cb) => {
                idleRafCalls += 1;
                return origRaf(cb);
              };
              await delay(240);
              window.requestAnimationFrame = origRaf;

              const items = Array.from(card.querySelectorAll('.acp-timeline-item'));
              const blockKinds = items.map((el) => el.getAttribute('data-block-kind') ?? '');
              const assistantTexts = Array.from(card.querySelectorAll('.acp-msg-assistant')).map(
                (el) => el.textContent?.trim() ?? '',
              );
              const triggers = Array.from(card.querySelectorAll('[data-testid="acp-process-trigger"]'));
              const processSummaries = triggers.map((el) => el.textContent?.trim() ?? '');
              const collapsedStates = triggers.map((el) => el.getAttribute('aria-expanded'));

              return {
                sessionId: sid,
                blockKinds,
                assistantTexts,
                processSummaries,
                collapsedStates,
                idleRafCalls,
              };
            })()`);

            expect(cardSnap.blockKinds).toEqual([
              'user',
              'process_group',
              'assistant',
              'process_group',
              'assistant',
              'process_group',
              'assistant',
            ]);
            expect(cardSnap.assistantTexts).toHaveLength(3);
            expect(cardSnap.assistantTexts[0]).toContain('第一波巡检正式报告');
            expect(cardSnap.assistantTexts[1]).toBe('下面核对慢查询明细。');
            expect(cardSnap.assistantTexts[2]).toContain('Tick 2 巡检完成');
            expect(cardSnap.collapsedStates).toEqual(['false', 'false', 'false']);
            expect(cardSnap.processSummaries[0]).toMatch(/思考 1 次 · 工具 1 步|1 thought · 1 tool/);
            expect(cardSnap.processSummaries[1]).toMatch(/工具 1 步|1 tool/);
            expect(cardSnap.processSummaries[2]).toMatch(/思考 1 次 · 工具 1 步|1 thought · 1 tool/);
            expect(cardSnap.idleRafCalls).toBe(0);

            await saveScreenshot(page.cdp, 'issue-336-card-multiwave.png');

            // Expand process groups in card & focus modal, verify NO assistant inside acp-process-body
            const focusSnap = await page.evalJson<{
              cardExpandedStates: Array<string | null>;
              cardProcessEntryKinds: string[][];
              focusBlockKinds: string[];
              focusExpandedState: string | null;
              focusProcessEntryKinds: string[];
              focusBodyHasAssistant: boolean;
              focusCollapsedAfterReclick: string | null;
              focusIdleRafCalls: number;
            }>(`(async () => {
              const delay = (ms) => new Promise((r) => setTimeout(r, ms));
              const card = document.querySelector('[data-session-id="' + ${JSON.stringify(cardSnap.sessionId)} + '"]');
              const cardTriggers = Array.from(card.querySelectorAll('[data-testid="acp-process-trigger"]'));
              for (const trigger of cardTriggers) {
                trigger.click();
              }
              await delay(100);

              const cardExpandedStates = cardTriggers.map((el) => el.getAttribute('aria-expanded'));
              const cardProcessEntryKinds = Array.from(card.querySelectorAll('.acp-process-group')).map((grp) =>
                Array.from(grp.querySelectorAll('[data-process-entry-kind]')).map(
                  (el) => el.getAttribute('data-process-entry-kind') ?? '',
                ),
              );

              card.querySelector('.acp-focus-btn').click();
              await delay(180);

              const modal = document.querySelector('.acp-focus-modal');
              const focusBlockKinds = Array.from(modal.querySelectorAll('.acp-timeline-item')).map(
                (el) => el.getAttribute('data-block-kind') ?? '',
              );
              const focusTriggers = Array.from(modal.querySelectorAll('[data-testid="acp-process-trigger"]'));
              const thirdTrigger = focusTriggers[2];
              thirdTrigger.click();
              await delay(100);

              const thirdGroup = thirdTrigger.closest('.acp-process-group');
              const focusExpandedState = thirdTrigger.getAttribute('aria-expanded');
              const focusProcessEntryKinds = Array.from(
                thirdGroup.querySelectorAll('[data-process-entry-kind]'),
              ).map((el) => el.getAttribute('data-process-entry-kind') ?? '');
              const focusBodyHasAssistant = Boolean(
                thirdGroup.querySelector('[data-process-entry-kind="assistant"]'),
              );

              await delay(160);
              let focusIdleRafCalls = 0;
              const origRaf = window.requestAnimationFrame.bind(window);
              window.requestAnimationFrame = (cb) => {
                focusIdleRafCalls += 1;
                return origRaf(cb);
              };
              await delay(220);
              window.requestAnimationFrame = origRaf;

              return {
                cardExpandedStates,
                cardProcessEntryKinds,
                focusBlockKinds,
                focusExpandedState,
                focusProcessEntryKinds,
                focusBodyHasAssistant,
                focusCollapsedAfterReclick: null,
                focusIdleRafCalls,
              };
            })()`);

            expect(focusSnap.cardExpandedStates).toEqual(['true', 'true', 'true']);
            expect(focusSnap.cardProcessEntryKinds).toEqual([
              ['thought', 'tool'],
              ['tool'],
              ['thought', 'permission', 'tool'],
            ]);
            expect(focusSnap.focusBlockKinds).toEqual([
              'user',
              'process_group',
              'assistant',
              'process_group',
              'assistant',
              'process_group',
              'assistant',
            ]);
            expect(focusSnap.focusExpandedState).toBe('true');
            expect(focusSnap.focusProcessEntryKinds).toEqual(['thought', 'permission', 'tool']);
            expect(focusSnap.focusBodyHasAssistant).toBe(false);
            expect(focusSnap.focusIdleRafCalls).toBe(0);

            await saveScreenshot(page.cdp, 'issue-336-focus-expanded.png');

            const recollapsed = await page.evalJson<{ expandedAfter: string | null }>(`(async () => {
              const delay = (ms) => new Promise((r) => setTimeout(r, ms));
              const modal = document.querySelector('.acp-focus-modal');
              const thirdTrigger = modal.querySelectorAll('[data-testid="acp-process-trigger"]')[2];
              thirdTrigger.click();
              await delay(80);
              return { expandedAfter: thirdTrigger.getAttribute('aria-expanded') };
            })()`);
            expect(recollapsed.expandedAfter).toBe('false');
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 840, deviceScaleFactor: 1 } },
        );
      });
    },
    30000,
  );
});
