import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

describe('L2/L3: ACP Per-Turn Process Group Collapse & Expand (Issue #249)', () => {
  browserIt(
    'collapses alternating thoughts, tools, and transitional narration into one single-line process bar by default, preserves expand state across streaming, and keeps permissions & errors visible',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

            // 1. Create an ACP session card and stream a multi-step alternating turn + a second turn
            const collapsedSnap = await page.evalJson<{
              sessionId: string;
              blockKinds: string[];
              processCount: number;
              triggerHeight: number;
              expandedBefore: string | null;
              summaryText: string;
              failBadgeText: string;
              bodyPresentBefore: boolean;
              finalAssistantText: string;
              pendingPermVisible: boolean;
              errorCardVisible: boolean;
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

              window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
                detail: [
                  { sessionId: sid, kind: 'statusChanged', status: 'running', ts: 1000 },
                  { sessionId: sid, kind: 'userPrompt', text: '排查时间线为什么在复杂任务里刷屏并给出修复方案', ts: 1001 },
                  { sessionId: sid, kind: 'thoughtChunk', text: '先查看 grouping.ts 中的现有分组规则', ts: 1002 },
                  {
                    sessionId: sid,
                    kind: 'toolCall',
                    toolCallId: 'tc-1',
                    title: '读取 grouping.ts',
                    status: 'completed',
                    toolKind: 'read',
                    locations: ['src/canvas-runtime/acp-timeline/grouping.ts:40'],
                    detail: '当前仅合并严格相邻的 thought 与 tool',
                    ts: 1003,
                  },
                  { sessionId: sid, kind: 'thoughtChunk', text: '检查 AcpTimelineBlock.tsx 与 AcpTimelineView.tsx 的渲染结构', ts: 1005 },
                  {
                    sessionId: sid,
                    kind: 'toolCall',
                    toolCallId: 'tc-2',
                    title: '读取 AcpTimelineBlock.tsx',
                    status: 'completed',
                    toolKind: 'read',
                    locations: ['src/components/AcpTimelineBlock.tsx:95'],
                    ts: 1006,
                  },
                  {
                    sessionId: sid,
                    kind: 'toolCall',
                    toolCallId: 'tc-3',
                    title: '运行初版单测',
                    status: 'failed',
                    toolKind: 'execute',
                    detail: 'Expected process_group block',
                    ts: 1007,
                  },
                  { sessionId: sid, kind: 'thoughtChunk', text: '按回合合并为单一 process_group 并重新验证', ts: 1008 },
                  {
                    sessionId: sid,
                    kind: 'toolCall',
                    toolCallId: 'tc-4',
                    title: '复跑全量单测',
                    status: 'completed',
                    toolKind: 'execute',
                    ts: 1009,
                  },
                  {
                    sessionId: sid,
                    kind: 'textChunk',
                    text: '已完成重构：每轮对话的思考、工具执行与过渡播报现已收拢为单个默认收起的过程条，主聊天区始终保持清晰的三段式结构。',
                    ts: 1010,
                  },
                  { sessionId: sid, kind: 'turnFinished', stopReason: 'end_turn', ts: 1011 },
                  { sessionId: sid, kind: 'userPrompt', text: '准备部署前再检查一次', ts: 1020 },
                  { sessionId: sid, kind: 'thoughtChunk', text: '检查部署脚本权限', ts: 1021 },
                  {
                    sessionId: sid,
                    kind: 'toolCall',
                    toolCallId: 'tc-5',
                    title: '检查 deploy.sh',
                    status: 'in_progress',
                    toolKind: 'read',
                    ts: 1022,
                  },
                  {
                    sessionId: sid,
                    kind: 'permissionRequest',
                    requestId: 'perm-live',
                    title: '允许执行 deploy.sh 吗？',
                    options: [],
                    ts: 1023,
                  },
                  {
                    sessionId: sid,
                    kind: 'error',
                    message: 'Deployment dry-run timed out',
                    ts: 1024,
                  },
                ],
              }));

              await delay(140);

              const items = Array.from(card.querySelectorAll('.acp-timeline-item'));
              const blockKinds = items.map((el) => el.getAttribute('data-block-kind') ?? '');
              const firstProcess = card.querySelector('.acp-process-group');
              const trigger = firstProcess?.querySelector('[data-testid="acp-process-trigger"]');
              const rect = trigger?.getBoundingClientRect();
              const failBadge = firstProcess?.querySelector('[data-testid="acp-process-fail-badge"]');

              return {
                sessionId: sid,
                blockKinds,
                processCount: card.querySelectorAll('.acp-process-group').length,
                triggerHeight: rect ? Math.round(rect.height) : 999,
                expandedBefore: trigger?.getAttribute('aria-expanded') ?? null,
                summaryText: trigger?.textContent?.trim() ?? '',
                failBadgeText: failBadge?.textContent?.trim() ?? '',
                bodyPresentBefore: Boolean(firstProcess?.querySelector('[data-testid="acp-process-body"]')),
                finalAssistantText: card.querySelector('.acp-msg-assistant')?.textContent?.trim() ?? '',
                pendingPermVisible: Boolean(card.querySelector('.acp-permission-box .acp-perm-btn')),
                errorCardVisible: Boolean(card.querySelector('.acp-error-card')),
              };
            })()`);

            expect(collapsedSnap.blockKinds).toEqual([
              'user',
              'process_group',
              'assistant',
              'user',
              'process_group',
              'permission',
              'error',
            ]);
            expect(collapsedSnap.processCount).toBe(2);
            expect(collapsedSnap.triggerHeight).toBeLessThanOrEqual(36);
            expect(collapsedSnap.expandedBefore).toBe('false');
            expect(collapsedSnap.summaryText).toMatch(/思考 3 次 · 工具 4 步|3 thoughts · 4 tools/);
            expect(collapsedSnap.failBadgeText).toMatch(/1 失败|1 failed/);
            expect(collapsedSnap.bodyPresentBefore).toBe(false);
            expect(collapsedSnap.finalAssistantText).toContain('三段式结构');
            expect(collapsedSnap.pendingPermVisible).toBe(true);
            expect(collapsedSnap.errorCardVisible).toBe(true);

            // 2. Click to expand first turn's process bar -> verify chronological entries, locations, details & re-collapse;
            //    also expand second (live) process bar and stream another step to prove expand state is NOT reset
            const expandSnap = await page.evalJson<{
              expandedAfterClick: string | null;
              entryKinds: string[];
              hasLocationChip: boolean;
              collapsedAfterSecondClick: string | null;
              liveExpandedBeforeStream: string | null;
              liveExpandedAfterStream: string | null;
              liveToolRowsAfterStream: number;
              liveCompletedStepIcon: boolean;
              totalGroupsAfterStream: number;
              focusExpandedDefault: string | null;
            }>(`(async () => {
              const delay = (ms) => new Promise((r) => setTimeout(r, ms));
              const card = document.querySelector('[data-session-id="' + ${JSON.stringify(collapsedSnap.sessionId)} + '"]');
              const triggers = card.querySelectorAll('[data-testid="acp-process-trigger"]');
              const firstTrigger = triggers[0];
              const secondTrigger = triggers[1];

              firstTrigger.click();
              await delay(80);
              const firstGroup = firstTrigger.closest('.acp-process-group');
              const expandedAfterClick = firstTrigger.getAttribute('aria-expanded');
              const entryKinds = Array.from(
                firstGroup.querySelectorAll('[data-process-entry-kind]'),
              ).map((el) => el.getAttribute('data-process-entry-kind') ?? '');
              const hasLocationChip = Boolean(firstGroup.querySelector('.acp-tool-step-location'));

              firstTrigger.click();
              await delay(80);
              const collapsedAfterSecondClick = firstTrigger.getAttribute('aria-expanded');

              // Expand the live second turn's process bar, then stream additional thought & tool
              secondTrigger.click();
              await delay(80);
              const liveExpandedBeforeStream = secondTrigger.getAttribute('aria-expanded');

              window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
                detail: [
                  {
                    sessionId: ${JSON.stringify(collapsedSnap.sessionId)},
                    kind: 'toolCall',
                    toolCallId: 'tc-5',
                    title: '检查 deploy.sh',
                    status: 'completed',
                    toolKind: 'read',
                    ts: 1025,
                  },
                  {
                    sessionId: ${JSON.stringify(collapsedSnap.sessionId)},
                    kind: 'toolCall',
                    toolCallId: 'tc-6',
                    title: '验证环境变量',
                    status: 'completed',
                    toolKind: 'execute',
                    ts: 1026,
                  },
                ],
              }));
              await delay(100);

              const liveGroup = card.querySelectorAll('.acp-process-group')[1];
              const liveTriggerAfter = liveGroup.querySelector('[data-testid="acp-process-trigger"]');
              const liveExpandedAfterStream = liveTriggerAfter.getAttribute('aria-expanded');
              const liveToolRowsAfterStream = liveGroup.querySelectorAll('.acp-tool-step-row').length;
              const liveCompletedStepIcon = Boolean(liveGroup.querySelector('.acp-tool-step-icon.is-done'));
              const totalGroupsAfterStream = card.querySelectorAll('.acp-process-group').length;

              // Open focus modal and verify process bars also default to collapsed there
              card.querySelector('.acp-focus-btn').click();
              await delay(100);
              const focusTrigger = document.querySelector('.acp-focus-modal [data-testid="acp-process-trigger"]');
              const focusExpandedDefault = focusTrigger?.getAttribute('aria-expanded') ?? null;

              return {
                expandedAfterClick,
                entryKinds,
                hasLocationChip,
                collapsedAfterSecondClick,
                liveExpandedBeforeStream,
                liveExpandedAfterStream,
                liveToolRowsAfterStream,
                liveCompletedStepIcon,
                totalGroupsAfterStream,
                focusExpandedDefault,
              };
            })()`);

            expect(expandSnap.expandedAfterClick).toBe('true');
            expect(expandSnap.entryKinds).toEqual([
              'thought',
              'tool',
              'thought',
              'tool',
              'tool',
              'thought',
              'tool',
            ]);
            expect(expandSnap.hasLocationChip).toBe(true);
            expect(expandSnap.collapsedAfterSecondClick).toBe('false');
            expect(expandSnap.liveExpandedBeforeStream).toBe('true');
            expect(expandSnap.liveExpandedAfterStream).toBe('true');
            expect(expandSnap.liveToolRowsAfterStream).toBe(1);
            expect(expandSnap.liveCompletedStepIcon).toBe(true);
            expect(expandSnap.totalGroupsAfterStream).toBe(3);
            expect(expandSnap.focusExpandedDefault).toBe('false');
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 820, deviceScaleFactor: 1 } },
        );
      });
    },
    30000,
  );
});
