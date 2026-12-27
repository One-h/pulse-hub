import fs from 'node:fs';
import { expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

browserIt('guides new users to installation and accepts an edited custom command', async () => {
  await withViteTestServer(async (url) => {
    await withHeadlessPage(async (page) => {
      await page.cdp.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `
          window.WebSocket = class { readyState = 1; close() {} send() {} };
          window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
          window.__TAURI_INTERNALS__ = {
            transformCallback: () => 1,
            async invoke(cmd, payload) {
              switch (cmd) {
                case 'get_runtime_info': return { baseUrl: 'http://localhost', wsUrl: 'ws://localhost' };
                case 'get_desktop_state': return { settings: { activeCanvasId: 'default', locale: 'zh-CN', themeId: 'midnight' } };
                case 'list_canvases': return [{ id: 'default', name: 'Default', sortOrder: 0 }];
                case 'list_canvas_viewports': return {};
                case 'get_notification_settings': return {};
                case 'list_hitl_cards': return {pendingAsks: [], ephemeralCards: []};
                case 'acp_default_cwd': return '/tmp/demo';
                case 'acp_detect_agents':
                  return ['claude','codex','opencode','dsh','agy'].map(id => ({
                    id, label: id, command: id === 'codex' ? '/usr/bin/npx' : id === 'claude' ? 'npx' : id,
                    args: [], installed: false
                  }));
                case 'open_external_url': window.opened = payload.url; return;
                case 'acp_create_session': window.created = payload.args; return { ...payload.args, sessionId: 'custom-1', status: 'idle', timeline: [] };
                default: return cmd.startsWith('list_') || cmd.startsWith('acp_list_') ? [] : null;
              }
            }
          };
        `,
      });
      await page.navigate(url, { waitAfterLoadMs: 600 });
      const click = async (selector: string) => {
        await page.evalJson(`(async () => {
          document.querySelector('${selector}').click();
          await new Promise(r => setTimeout(r, 100));
          return true;
        })()`);
      };
      const submit = '.add-card-acp-section button[type="submit"]';
      await click('.canvas-add-card-btn');
      expect(await page.evalJson(`document.querySelector('${submit}').disabled`)).toBe(true);
      const shot = await page.cdp.send('Page.captureScreenshot', { format: 'png' }) as { data: string };
      fs.mkdirSync('test-results', { recursive: true });
      fs.writeFileSync('test-results/issue-482-guide.png', Buffer.from(shot.data, 'base64'));
      await click('.acp-install-guide button');
      expect(await page.evalJson('window.opened')).toBe('https://code.claude.com/docs/en/setup');
      await click('[data-engine-id="codex"]');
      await click('.acp-install-guide input');
      expect(await page.evalJson(`document.querySelector('${submit}').disabled`)).toBe(false);
      await click('[data-engine-id="opencode"]');
      expect(await page.evalJson(`document.querySelector('${submit}').disabled`)).toBe(true);
      await click('.acp-install-guide button:last-of-type');
      await page.evalJson(`(async () => {
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        for (const [attr, value] of [['my-agent','/tmp/demo-agent'], ['空格','--stdio']]) {
          const input = document.querySelector('input[placeholder*="' + attr + '"]');
          input.closest('details').open = true;
          set.call(input, value);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          await new Promise(r => setTimeout(r, 60));
        }
        return true;
      })()`);
      await click('[data-testid="settings-close-btn"]');
      await click('.canvas-add-card-btn');
      await click(submit);
      expect(await page.evalJson('window.created')).toMatchObject({
        engine: 'custom', command: '/tmp/demo-agent', args: ['--stdio'],
      });
      expect(page.errors).toEqual([]);
    }, { viewport: { width: 1280, height: 850 } });
  });
}, 30000);
