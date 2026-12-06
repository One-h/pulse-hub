import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import {
  buildHtmlSandboxSrcdoc,
  HTML_SANDBOX_ATTRIBUTE,
  resolvePackageHtml,
} from '../../src/canvas-runtime/HtmlSandboxProtocol';
import type { WidgetManifest } from '../../src/generated/protocol';
import { THEMES } from '../../src/theme/tokens';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const CJK_RE = /[\u4e00-\u9fff]/;

describe('L2/L3: Real Browser Full App Shell, Widgets & HTML Sandbox Live i18n E2E (Issue #77)', () => {
  browserIt(
    'switches zh-CN <-> en-US live without restart across App shell, Schema/SVG/Canvas cards, and html-sandbox iframe',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 900 });

            // 1. Open Settings -> Appearance, switch explicitly to zh-CN and install all 14 built-in widgets
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="hud-settings-trigger"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));

            const zhSwitchSnap = await page.evalJson<{
              lang: string;
              settingsText: string;
              pressedZh: string | null;
            }>(`(async () => {
              document.querySelector('[data-testid="locale-option-zh-CN"]')?.click();
              await new Promise((r) => setTimeout(r, 200));
              return {
                lang: document.documentElement.lang,
                settingsText: document.querySelector('.modal-card')?.textContent ?? '',
                pressedZh: document.querySelector('[data-testid="locale-option-zh-CN"]')?.getAttribute('aria-pressed') ?? null,
              };
            })()`);
            expect(zhSwitchSnap.lang).toBe('zh-CN');
            expect(zhSwitchSnap.pressedZh).toBe('true');
            expect(zhSwitchSnap.settingsText).toContain('外观与窗口');
            expect(zhSwitchSnap.settingsText).toContain('简体中文');

            // Close settings and install all built-in widgets via BottomDock
            await page.evalJson(`(async () => {
              document.querySelector('[data-testid="settings-close-btn"]')?.click();
              await new Promise((r) => setTimeout(r, 120));
              document.querySelector('[data-testid="dock-add-card-btn"]')?.click();
              await new Promise((r) => setTimeout(r, 120));
              document.querySelector('[data-testid="dock-install-all-btn"]')?.click();
              await new Promise((r) => setTimeout(r, 1200));
              return true;
            })()`);

            const zhCanvasSnap = await page.evalJson<{
              hudText: string;
              dockText: string;
              radarTitle: string;
              agentText: string;
              kanbanSrcdoc: string;
            }>(`(() => ({
              hudText: document.querySelector('.hud-dock')?.textContent ?? '',
              dockText: document.querySelector('.bottom-dock')?.textContent ?? '',
              radarTitle: document.querySelector('[data-widget-id="com.pulsehub.pulse-radar"] .widget-bar-title')?.textContent ?? '',
              agentText: document.querySelector('[data-widget-id="com.pulsehub.agent-radar"]')?.textContent ?? '',
              kanbanSrcdoc: document.querySelector('[data-widget-id="com.pulsehub.mini-kanban"] iframe')?.getAttribute('srcdoc') ?? '',
            }))()`);
            expect(zhCanvasSnap.hudText).toContain('设置');
            expect(zhCanvasSnap.hudText).toContain('交互');
            expect(zhCanvasSnap.dockText).toContain('添加卡片');
            expect(zhCanvasSnap.radarTitle).toContain('CPU 脉冲雷达');
            expect(zhCanvasSnap.agentText).toContain('本地 AI Agent 任务雷达');
            expect(zhCanvasSnap.agentText).not.toContain('执行中 (Running)');
            expect(zhCanvasSnap.kanbanSrcdoc).toContain('<html lang="zh-CN">');

            // Close add-card popover before opening Settings
            await page.evalJson(`(async () => {
              document.querySelector('[data-testid="dock-add-card-btn"]')?.click();
              await new Promise((r) => setTimeout(r, 80));
              return true;
            })()`);

            // 2. Open Settings -> switch live to en-US WITHOUT reloading, verify zero CJK across shell & cards
            await page.evalJson(`(async () => {
              document.querySelector('[data-testid="hud-settings-trigger"]')?.click();
              await new Promise((r) => setTimeout(r, 150));
              document.querySelector('[data-testid="locale-option-en-US"]')?.click();
              await new Promise((r) => setTimeout(r, 450));
              return true;
            })()`);

            const enSettingsSnap = await page.evalJson<{
              lang: string;
              persistedLocale: string | null;
              tabLabels: string[];
              settingsText: string;
            }>(`(async () => {
              const raw = localStorage.getItem('pulse-hub:desktop-settings-preview');
              const parsed = raw ? JSON.parse(raw) : null;
              const tabs = Array.from(document.querySelectorAll('.settings-tab-btn'));
              const texts = [];
              for (const tab of tabs) {
                tab.click();
                await new Promise((r) => setTimeout(r, 40));
                const modalClone = document.querySelector('.modal-card')?.cloneNode(true);
                if (modalClone && modalClone instanceof HTMLElement) {
                  modalClone.querySelector('[data-testid="locale-option-zh-CN"]')?.remove();
                  texts.push(modalClone.textContent ?? '');
                }
              }
              return {
                lang: document.documentElement.lang,
                persistedLocale: parsed?.locale ?? null,
                tabLabels: tabs.map((t) => t.textContent?.trim() ?? ''),
                settingsText: texts.join(' '),
              };
            })()`);

            expect(enSettingsSnap.lang).toBe('en-US');
            expect(enSettingsSnap.persistedLocale).toBe('en-US');
            expect(enSettingsSnap.tabLabels.join(' ')).not.toMatch(CJK_RE);
            expect(enSettingsSnap.settingsText).not.toMatch(CJK_RE);

            // Close settings and inspect canvas HUD, BottomDock, and widget cards in en-US
            await page.evalJson(`(async () => {
              document.querySelector('[data-testid="settings-close-btn"]')?.click();
              await new Promise((r) => setTimeout(r, 450));
              return true;
            })()`);

            const enCanvasSnap = await page.evalJson<{
              appText: string;
              focusCanvasNonBlank: boolean;
              agentText: string;
            }>(`(() => {
              const focusCanvas = document.querySelector('[data-widget-id="com.pulsehub.focus-clock"] canvas');
              let focusNonBlank = false;
              if (focusCanvas) {
                const probe = document.createElement('canvas');
                probe.width = 160;
                probe.height = 100;
                const pctx = probe.getContext('2d');
                pctx.drawImage(focusCanvas, 0, 0, 160, 100);
                const data = pctx.getImageData(0, 0, 160, 100).data;
                let count = 0;
                for (let i = 3; i < data.length; i += 4) {
                  if (data[i] > 0) count++;
                }
                focusNonBlank = count > 20;
              }
              return {
                appText: document.body.innerText ?? '',
                focusCanvasNonBlank: focusNonBlank,
                agentText: document.querySelector('[data-widget-id="com.pulsehub.agent-radar"]')?.textContent ?? '',
              };
            })()`);

            expect(enCanvasSnap.focusCanvasNonBlank).toBe(true);
            expect(enCanvasSnap.agentText).toContain('Local AI Agent Monitor');
            expect(enCanvasSnap.agentText).not.toMatch(CJK_RE);
            expect(enCanvasSnap.appText).not.toMatch(CJK_RE);

            // 3. Verify html-sandbox iframe receives ph:locale dynamically via postMessage
            const kanbanDir = path.join(process.cwd(), 'widgets/com.pulsehub.mini-kanban');
            const manifest = JSON.parse(
              fs.readFileSync(path.join(kanbanDir, 'manifest.json'), 'utf8'),
            ) as WidgetManifest;
            const rawHtml = resolvePackageHtml({
              viewHtml: fs.readFileSync(path.join(kanbanDir, 'view.html'), 'utf8'),
              viewJs: '',
            });
            const probedHtml = rawHtml.replace(
              '</body>',
              `<script>
                window.addEventListener('message', (ev) => {
                  if (ev.data && ev.data.type === 'test:probe') {
                    window.parent.postMessage({
                      type: 'ph:state-update',
                      merge: true,
                      state: {
                        __probeLang: document.documentElement.lang,
                        __probeBoard: document.getElementById('boardPill')?.textContent || '',
                        __probeTodo: document.querySelector('[data-stage="todo"] .col-title')?.textContent || '',
                        __probeAddBtn: document.getElementById('addSubmitBtn')?.textContent || ''
                      }
                    }, '*');
                  }
                });
              </script></body>`,
            );
            const srcdoc = buildHtmlSandboxSrcdoc(probedHtml, {
              widgetId: manifest.id,
              state: {},
              tokens: THEMES.obsidian,
              size: { width: 460, height: 300 },
              hidden: false,
              actions: manifest.actions,
              locale: 'zh-CN',
            });

            const sandboxBridgeSnap = await page.evalJson<{
              initialZh: { __probeLang: string; __probeBoard: string; __probeTodo: string; __probeAddBtn: string };
              switchedEn: { __probeLang: string; __probeBoard: string; __probeTodo: string; __probeAddBtn: string };
            }>(`(async () => {
              const host = document.createElement('div');
              host.style.cssText = 'position:fixed;left:-9999px;top:0;width:460px;height:300px;';
              const iframe = document.createElement('iframe');
              iframe.setAttribute('sandbox', ${JSON.stringify(HTML_SANDBOX_ATTRIBUTE)});
              iframe.srcdoc = ${JSON.stringify(srcdoc)};
              host.appendChild(iframe);
              document.body.appendChild(host);

              const waitForMsg = (pred) => new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error('iframe probe timeout')), 6000);
                const onMsg = (ev) => {
                  if (ev.source !== iframe.contentWindow || !ev.data) return;
                  if (pred(ev.data)) {
                    clearTimeout(timer);
                    window.removeEventListener('message', onMsg);
                    resolve(ev.data);
                  }
                };
                window.addEventListener('message', onMsg);
              });

              await waitForMsg((d) => d.type === 'ph:ready');
              iframe.contentWindow.postMessage({ type: 'test:probe' }, '*');
              const zhMsg = await waitForMsg((d) => d.type === 'ph:state-update' && d.state?.__probeLang);

              iframe.contentWindow.postMessage({ type: 'ph:locale', locale: 'en-US' }, '*');
              await new Promise((r) => setTimeout(r, 80));
              iframe.contentWindow.postMessage({ type: 'test:probe' }, '*');
              const enMsg = await waitForMsg((d) => d.type === 'ph:state-update' && d.state?.__probeLang === 'en-US');

              host.remove();
              return { initialZh: zhMsg.state, switchedEn: enMsg.state };
            })()`);

            expect(sandboxBridgeSnap.initialZh).toEqual({
              __probeLang: 'zh-CN',
              __probeBoard: '冲刺看板',
              __probeTodo: '待办',
              __probeAddBtn: '+ 添加',
            });
            expect(sandboxBridgeSnap.switchedEn).toEqual({
              __probeLang: 'en-US',
              __probeBoard: 'SPRINT BOARD',
              __probeTodo: 'Todo',
              __probeAddBtn: '+ Add',
            });

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 800, deviceScaleFactor: 1 } },
        );
      });
    },
    60000,
  );
});
