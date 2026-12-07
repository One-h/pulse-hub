import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const STREAM_CHUNKS = [
  '# Report **Unclosed',
  '\n\n```ts\nconst veryLongVariableNameForHorizontalScrollCheck = "pulse_hub_streaming_code_block_overflow_verification_token_1234567890";\nconsole.log(veryLongVariableNameForHorizontalScrollCheck);',
  '\n```\n\n| Module | Owner | Latency | Diagnostics | Compatibility | Notes |\n| ---',
  ' | :---: | ---: | --- | --- | --- |\n| parser | **Core** | `1.2ms` | `streaming_ok` | macOS / Windows | [Repo](https://github.com/One-h/pulse-hub) |\n| guard | ~~Old~~ | `0.4ms` | ',
  '[Blocked](javascript:alert(1)) | Strict AST | <script>alert(9)</script> |\n\n## Sub Section\n### Detail Level\n#### Fine Print\n\n- [x] Checked task\n  - [ ] Nested pending task\n    1. Ordered nested step\n\n> Quoted summary line\n\n---\n\nSee https://example.com/safe-docs',
];

describe('L3: ACP Safe Markdown Card, Focus Modal, AcpDrawer & 4-Theme Browser E2E (Issue #129)', () => {
  browserIt(
    'streams incomplete & full Markdown into ACP card, focus modal, and drawer with horizontal scroll containment, code copy isolation, and 4-theme contrast',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

            // 1. Create an ACP session card via language-agnostic selectors
            const sessionId = await page.evalJson<string>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              const setVal = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
              };

              document.querySelector('.canvas-add-card-btn').click();
              await sleep(80);
              setVal(document.querySelector('[data-testid="acp-cwd-input"]'), '/tmp/projects/md-demo');
              document.querySelector('.add-card-acp-section button[type="submit"]').click();
              await sleep(140);

              const card = document.querySelector('.acp-session-card[data-session-id]');
              return card?.getAttribute('data-session-id') ?? '';
            })()`);

            expect(sessionId).toBeTruthy();

            // 2. Stream chunk-by-chunk (starting with unclosed ```ts, unclosed **, and half-typed table)
            const streamingState = await page.evalJson<{
              midStreamingCodeExists: boolean;
              midStreamingAttr: string | null;
              midTableHeaders: number;
              headingLevels: boolean[];
              hasDel: boolean;
              hasHr: boolean;
              hasQuote: boolean;
              checkboxCount: number;
              checkedCount: number;
              nestedTaskIndented: boolean;
              hasScriptTag: boolean;
              hasJavascriptHref: boolean;
              blockedCount: number;
              safeLinkHref: string | null;
              safeLinkTarget: string | null;
              safeLinkRel: string | null;
              codeLang: string | null;
              preScrollOverflow: boolean;
              tableScrollOverflow: boolean;
              containedWithinCard: boolean;
            }>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              const chunks = ${JSON.stringify(STREAM_CHUNKS)};
              const card = document.querySelector('[data-session-id="' + ${JSON.stringify(sessionId)} + '"]');

              window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
                detail: [
                  { sessionId: ${JSON.stringify(sessionId)}, kind: 'statusChanged', status: 'running' },
                  { sessionId: ${JSON.stringify(sessionId)}, kind: 'userPrompt', promptId: 'u1', text: 'Summarize status' },
                  { sessionId: ${JSON.stringify(sessionId)}, kind: 'textChunk', text: chunks[0] + chunks[1] },
                ],
              }));
              await sleep(80);
              const midStreamingCodeExists = Boolean(card.querySelector('.ph-md-codeblock'));
              const midStreamingAttr = card.querySelector('.ph-md-codeblock')?.getAttribute('data-streaming') ?? null;

              window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
                detail: { sessionId: ${JSON.stringify(sessionId)}, kind: 'textChunk', text: chunks[2] },
              }));
              await sleep(80);
              const midTableHeaders = card.querySelectorAll('.ph-md-table thead th').length;

              window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
                detail: [
                  { sessionId: ${JSON.stringify(sessionId)}, kind: 'textChunk', text: chunks[3] + chunks[4] },
                  { sessionId: ${JSON.stringify(sessionId)}, kind: 'turnFinished', stopReason: 'end_turn' },
                ],
              }));
              await sleep(120);

              const assistant = card.querySelector('.acp-msg-assistant');
              const cardRect = card.getBoundingClientRect();
              const assistantRect = assistant.getBoundingClientRect();
              const pre = card.querySelector('.ph-md-pre');
              const tableWrap = card.querySelector('.ph-md-table-wrap');
              const table = card.querySelector('.ph-md-table');
              const checkboxes = Array.from(card.querySelectorAll('.ph-md-task-checkbox'));
              const links = Array.from(card.querySelectorAll('a.ph-md-link'));

              return {
                midStreamingCodeExists,
                midStreamingAttr,
                midTableHeaders,
                headingLevels: [1, 2, 3, 4].map((lvl) => Boolean(card.querySelector('.ph-md-h' + lvl))),
                hasDel: Boolean(card.querySelector('del.ph-md-del')),
                hasHr: Boolean(card.querySelector('hr.ph-md-hr')),
                hasQuote: Boolean(card.querySelector('blockquote.ph-md-quote')),
                checkboxCount: checkboxes.length,
                checkedCount: checkboxes.filter((el) => el.checked).length,
                nestedTaskIndented:
                  checkboxes.length >= 2 &&
                  checkboxes[1].getBoundingClientRect().left >=
                    checkboxes[0].getBoundingClientRect().left + 12,
                hasScriptTag: assistant.querySelectorAll('script').length > 0,
                hasJavascriptHref: links.some((a) => (a.getAttribute('href') || '').toLowerCase().includes('javascript:')),
                blockedCount: card.querySelectorAll('.ph-md-blocked-link').length,
                safeLinkHref: links[0]?.getAttribute('href') ?? null,
                safeLinkTarget: links[0]?.getAttribute('target') ?? null,
                safeLinkRel: links[0]?.getAttribute('rel') ?? null,
                codeLang: card.querySelector('.ph-md-codeblock')?.getAttribute('data-lang') ?? null,
                preScrollOverflow: Boolean(pre && pre.scrollWidth > pre.clientWidth),
                tableScrollOverflow: Boolean(tableWrap && table && table.scrollWidth > tableWrap.clientWidth),
                containedWithinCard: assistantRect.right <= cardRect.right + 1,
              };
            })()`);

            expect(streamingState.midStreamingCodeExists).toBe(true);
            expect(streamingState.midStreamingAttr).toBe('true');
            expect(streamingState.midTableHeaders).toBe(6);
            expect(streamingState.headingLevels).toEqual([true, true, true, true]);
            expect(streamingState.hasDel).toBe(true);
            expect(streamingState.hasHr).toBe(true);
            expect(streamingState.hasQuote).toBe(true);
            expect(streamingState.checkboxCount).toBe(2);
            expect(streamingState.checkedCount).toBe(1);
            expect(streamingState.nestedTaskIndented).toBe(true);
            expect(streamingState.hasScriptTag).toBe(false);
            expect(streamingState.hasJavascriptHref).toBe(false);
            expect(streamingState.blockedCount).toBe(1);
            expect(streamingState.safeLinkHref).toBe('https://github.com/One-h/pulse-hub');
            expect(streamingState.safeLinkTarget).toBe('_blank');
            expect(streamingState.safeLinkRel).toBe('noopener noreferrer');
            expect(streamingState.codeLang).toBe('ts');
            expect(streamingState.preScrollOverflow).toBe(true);
            expect(streamingState.tableScrollOverflow).toBe(true);
            expect(streamingState.containedWithinCard).toBe(true);

            // 3. Click and double-click code copy button -> copies code, does not drag card or open Focus Modal
            const copyIsolation = await page.evalJson<{
              beforeLeft: string;
              afterLeft: string;
              copiedAttr: string | null;
              copiedText: string;
              copiedBtnText: string;
              focusOpenedByClick: boolean;
            }>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              const copiedLog = [];
              try {
                Object.defineProperty(navigator, 'clipboard', {
                  configurable: true,
                  value: {
                    writeText: async (txt) => {
                      copiedLog.push(txt);
                    },
                  },
                });
              } catch {
                // ignore if non-configurable
              }

              const card = document.querySelector('[data-session-id="' + ${JSON.stringify(sessionId)} + '"]');
              const beforeLeft = card.style.left;
              const copyBtn = card.querySelector('[data-testid="md-code-copy-btn"]');
              copyBtn.click();
              await sleep(60);

              return {
                beforeLeft,
                afterLeft: card.style.left,
                copiedAttr: copyBtn.getAttribute('data-copied'),
                copiedText: copiedLog[0] ?? '',
                copiedBtnText: copyBtn.textContent ?? '',
                focusOpenedByClick: Boolean(document.querySelector('.acp-focus-modal')),
              };
            })()`);

            expect(copyIsolation.afterLeft).toBe(copyIsolation.beforeLeft);
            expect(copyIsolation.copiedAttr).toBe('true');
            expect(copyIsolation.copiedText).toContain('veryLongVariableNameForHorizontalScrollCheck');
            expect(copyIsolation.copiedBtnText).toMatch(/Copied|已复制/);
            expect(copyIsolation.focusOpenedByClick).toBe(false);

            // Double-click code copy button via real CDP mouse events -> must NOT open Focus Modal
            const copyBtnPt = await page.evalJson<{ x: number; y: number }>(`(() => {
              const card = document.querySelector('[data-session-id="' + ${JSON.stringify(sessionId)} + '"]');
              const r = card.querySelector('[data-testid="md-code-copy-btn"]').getBoundingClientRect();
              return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
            })()`);
            for (const clickCount of [1, 2]) {
              await page.cdp.send('Input.dispatchMouseEvent', {
                type: 'mousePressed',
                x: copyBtnPt.x,
                y: copyBtnPt.y,
                button: 'left',
                clickCount,
              });
              await page.cdp.send('Input.dispatchMouseEvent', {
                type: 'mouseReleased',
                x: copyBtnPt.x,
                y: copyBtnPt.y,
                button: 'left',
                clickCount,
              });
            }
            const focusAfterCopyDblClick = await page.evalJson<boolean>(
              `Boolean(document.querySelector('.acp-focus-modal'))`,
            );
            expect(focusAfterCopyDblClick).toBe(false);

            // 4. Open Focus Modal and verify Markdown + copy button + larger focus typography, then test 4 themes & locales
            const focusAndThemes = await page.evalJson<{
              focusHasTable: boolean;
              focusCopyAttr: string | null;
              themeAudit: Array<{
                idx: number;
                themeId: string | null;
                bg: string;
                fg: string;
                withinCard: boolean;
              }>;
              zhCopyLabel: string;
              enCopyLabel: string;
            }>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              const card = document.querySelector('[data-session-id="' + ${JSON.stringify(sessionId)} + '"]');
              card.querySelector('.acp-focus-btn').click();
              await sleep(100);

              const modal = document.querySelector('.acp-focus-modal');
              const focusHasTable = Boolean(modal?.querySelector('.ph-md-table'));
              const focusCopyBtn = modal?.querySelector('[data-testid="md-code-copy-btn"]');
              focusCopyBtn?.click();
              await sleep(60);
              const focusCopyAttr = focusCopyBtn?.getAttribute('data-copied') ?? null;

              modal?.querySelector('button.ghost-btn')?.click();
              await sleep(80);

              const themeAudit = [];
              for (let idx = 0; idx < 4; idx += 1) {
                document.querySelector('[data-testid="hud-settings-trigger"]').click();
                await sleep(60);
                document.querySelector('[data-testid="settings-tab-appearance"]').click();
                await sleep(60);
                document.querySelectorAll('.theme-option')[idx].click();
                await sleep(50);
                document.querySelector('[data-testid="settings-close-btn"]').click();
                await sleep(60);

                const assistant = card.querySelector('.acp-msg-assistant');
                const cardRect = card.getBoundingClientRect();
                const assistantRect = assistant.getBoundingClientRect();
                const cs = window.getComputedStyle(assistant);
                themeAudit.push({
                  idx,
                  themeId: document.documentElement.getAttribute('data-theme'),
                  bg: cs.backgroundColor,
                  fg: cs.color,
                  withinCard: assistantRect.right <= cardRect.right + 1,
                });
              }

              // Toggle zh-CN and en-US to verify copy button bilingual labels
              document.querySelector('[data-testid="hud-settings-trigger"]').click();
              await sleep(60);
              document.querySelector('[data-testid="settings-tab-appearance"]').click();
              await sleep(60);
              document.querySelector('[data-testid="locale-option-zh-CN"]').click();
              await sleep(60);
              document.querySelector('[data-testid="settings-close-btn"]').click();
              await sleep(60);
              const zhCopyLabel = card.querySelector('[data-testid="md-code-copy-btn"]')?.textContent ?? '';

              document.querySelector('[data-testid="hud-settings-trigger"]').click();
              await sleep(60);
              document.querySelector('[data-testid="settings-tab-appearance"]').click();
              await sleep(60);
              document.querySelector('[data-testid="locale-option-en-US"]').click();
              await sleep(60);
              document.querySelector('[data-testid="settings-close-btn"]').click();
              await sleep(60);
              const enCopyLabel = card.querySelector('[data-testid="md-code-copy-btn"]')?.textContent ?? '';

              return {
                focusHasTable,
                focusCopyAttr,
                themeAudit,
                zhCopyLabel,
                enCopyLabel,
              };
            })()`);

            expect(focusAndThemes.focusHasTable).toBe(true);
            expect(focusAndThemes.focusCopyAttr).toBe('true');
            expect(focusAndThemes.themeAudit).toHaveLength(4);
            const distinctBg = new Set(focusAndThemes.themeAudit.map((t) => t.bg));
            expect(distinctBg.size).toBe(4);
            for (const item of focusAndThemes.themeAudit) {
              expect(item.withinCard, `theme ${item.themeId} overflowed card`).toBe(true);
              expect(item.bg).not.toBe(item.fg);
            }
            expect(focusAndThemes.zhCopyLabel).toMatch(/复制|已复制/);
            expect(focusAndThemes.enCopyLabel).toMatch(/Copy|Copied/);

            // 5. Open AcpDrawer and stream Markdown into drawer to verify shared rendering & width containment
            const drawerCheck = await page.evalJson<{
              drawerHasTable: boolean;
              drawerHasCodeCopy: boolean;
              drawerBlockedCount: number;
              drawerContained: boolean;
            }>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              document.querySelector('[data-testid="hud-agent-trigger"]').click();
              await sleep(90);

              window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
                detail: [
                  { sessionId: 'acp-drawer', kind: 'userPrompt', text: 'Check drawer markdown' },
                  {
                    sessionId: 'acp-drawer',
                    kind: 'textChunk',
                    text: ${JSON.stringify(STREAM_CHUNKS.join(''))},
                  },
                  { sessionId: 'acp-drawer', kind: 'turnFinished', stopReason: 'end_turn' },
                ],
              }));
              await sleep(120);

              const drawer = document.querySelector('.acp-drawer');
              const assistant = drawer.querySelector('.acp-msg-assistant');
              const drawerRect = drawer.getBoundingClientRect();
              const assistantRect = assistant.getBoundingClientRect();

              return {
                drawerHasTable: Boolean(drawer.querySelector('.ph-md-table')),
                drawerHasCodeCopy: Boolean(drawer.querySelector('[data-testid="md-code-copy-btn"]')),
                drawerBlockedCount: drawer.querySelectorAll('.ph-md-blocked-link').length,
                drawerContained: assistantRect.right <= drawerRect.right + 1,
              };
            })()`);

            expect(drawerCheck.drawerHasTable).toBe(true);
            expect(drawerCheck.drawerHasCodeCopy).toBe(true);
            expect(drawerCheck.drawerBlockedCount).toBe(1);
            expect(drawerCheck.drawerContained).toBe(true);
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 900, deviceScaleFactor: 1 } },
        );
      });
    },
    60000,
  );
});
