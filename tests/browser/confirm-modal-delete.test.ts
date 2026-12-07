import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

async function pressKey(
  cdp: { send: (method: string, params?: Record<string, unknown>) => Promise<unknown> },
  key: 'Escape' | 'Enter',
) {
  const code = key;
  const keyCode = key === 'Escape' ? 27 : 13;
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key,
    code,
    windowsVirtualKeyCode: keyCode,
    nativeVirtualKeyCode: keyCode,
  });
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key,
    code,
    windowsVirtualKeyCode: keyCode,
    nativeVirtualKeyCode: keyCode,
  });
}

describe('L2: Browser In-App Confirm Modal for Canvas & Widget Deletion (Issue #133)', () => {
  browserIt(
    'supports cancel, Esc, and Enter confirmation for canvas deletion from BottomDock and Settings, protects default canvas, and deletes widgets with the same modal',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(async (page) => {
          await page.navigate(baseUrl, { waitAfterLoadMs: 800 });

          // Override window.confirm to throw/return false to guarantee zero native confirm usage
          await page.evalJson(`(() => {
            window.__nativeConfirmCalls = 0;
            window.confirm = () => {
              window.__nativeConfirmCalls += 1;
              return false;
            };
            return true;
          })()`);

          // 1. Default canvas must NOT have a delete button; create custom canvas "Ops Desk"
          const createdCanvas = await page.evalJson<{
            defaultHasDeleteBtn: boolean;
            canvasId: string;
            tabNames: string[];
          }>(`(async () => {
            const delay = (ms) => new Promise((r) => setTimeout(r, ms));
            const defaultHasDeleteBtn = Boolean(
              document.querySelector('[data-testid="canvas-tab-delete-default"]'),
            );
            document.querySelector('.canvas-add-tab-btn')?.click();
            await delay(100);
            const input = document.querySelector('.canvas-inline-input');
            if (!input) throw new Error('missing new canvas input');
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
            setter.call(input, 'Ops Desk');
            input.dispatchEvent(new Event('input', { bubbles: true }));
            await delay(60);
            document.querySelector('.canvas-inline-submit')?.click();
            await delay(200);

            const canvases = JSON.parse(localStorage.getItem('pulse-hub:preview:canvases') || '[]');
            const created = canvases.find((c) => c.name === 'Ops Desk');
            if (!created) throw new Error('failed to create Ops Desk canvas');
            return {
              defaultHasDeleteBtn,
              canvasId: created.id,
              tabNames: Array.from(document.querySelectorAll('.canvas-tab-label')).map((el) => el.textContent?.trim() ?? ''),
            };
          })()`);

          expect(createdCanvas.defaultHasDeleteBtn).toBe(false);
          expect(createdCanvas.tabNames).toContain('Ops Desk');

          // 2. Click delete button in BottomDock CanvasSwitcher -> modal opens; click Cancel -> canvas preserved
          const afterCancel = await page.evalJson<{
            modalVisible: boolean;
            modalMessage: string;
            stillExistsAfterCancel: boolean;
          }>(`(async () => {
            const delay = (ms) => new Promise((r) => setTimeout(r, ms));
            document.querySelector('[data-testid="canvas-tab-delete-${createdCanvas.canvasId}"]')?.click();
            await delay(120);
            const modal = document.querySelector('[data-testid="confirm-modal"]');
            const modalVisible = Boolean(modal);
            const modalMessage = document.querySelector('[data-testid="confirm-modal-message"]')?.textContent ?? '';
            document.querySelector('[data-testid="confirm-modal-cancel"]')?.click();
            await delay(120);
            const canvases = JSON.parse(localStorage.getItem('pulse-hub:preview:canvases') || '[]');
            return {
              modalVisible,
              modalMessage,
              stillExistsAfterCancel: canvases.some((c) => c.id === '${createdCanvas.canvasId}'),
            };
          })()`);

          expect(afterCancel.modalVisible).toBe(true);
          expect(afterCancel.modalMessage).toContain('Ops Desk');
          expect(afterCancel.stillExistsAfterCancel).toBe(true);

          // 3. Re-open modal -> press Escape -> closes without deleting
          await page.evalJson(`(async () => {
            document.querySelector('[data-testid="canvas-tab-delete-${createdCanvas.canvasId}"]')?.click();
            await new Promise((r) => setTimeout(r, 120));
            return true;
          })()`);
          await pressKey(page.cdp, 'Escape');
          await new Promise((r) => setTimeout(r, 140));

          const afterEsc = await page.evalJson<{
            modalClosed: boolean;
            stillExists: boolean;
          }>(`(() => {
            const canvases = JSON.parse(localStorage.getItem('pulse-hub:preview:canvases') || '[]');
            return {
              modalClosed: !document.querySelector('[data-testid="confirm-modal"]'),
              stillExists: canvases.some((c) => c.id === '${createdCanvas.canvasId}'),
            };
          })()`);

          expect(afterEsc).toEqual({ modalClosed: true, stillExists: true });

          // 4. Re-open modal -> press Enter -> deletes canvas, switches back to default, shows success toast
          await page.evalJson(`(async () => {
            document.querySelector('[data-testid="canvas-tab-delete-${createdCanvas.canvasId}"]')?.click();
            await new Promise((r) => setTimeout(r, 120));
            return true;
          })()`);
          await pressKey(page.cdp, 'Enter');
          await new Promise((r) => setTimeout(r, 200));

          const afterEnterDelete = await page.evalJson<{
            modalClosed: boolean;
            canvasDeleted: boolean;
            activeCanvasId: string | null;
            toastText: string;
            toastIsSuccess: boolean;
          }>(`(() => {
            const canvases = JSON.parse(localStorage.getItem('pulse-hub:preview:canvases') || '[]');
            const settings = JSON.parse(localStorage.getItem('pulse-hub:desktop-settings-preview') || '{}');
            const toast = document.querySelector('.hud-toast');
            return {
              modalClosed: !document.querySelector('[data-testid="confirm-modal"]'),
              canvasDeleted: !canvases.some((c) => c.id === '${createdCanvas.canvasId}'),
              activeCanvasId: settings.activeCanvasId ?? null,
              toastText: toast?.textContent?.trim() ?? '',
              toastIsSuccess: Boolean(toast?.classList.contains('hud-toast-success')),
            };
          })()`);

          expect(afterEnterDelete.modalClosed).toBe(true);
          expect(afterEnterDelete.canvasDeleted).toBe(true);
          expect(afterEnterDelete.activeCanvasId).toBe('default');
          expect(afterEnterDelete.toastText).toContain('Ops Desk');
          expect(afterEnterDelete.toastIsSuccess).toBe(true);

          // 5. Open Settings -> Desktop & Canvas, create "Lab Space", test modal stacking on top of Settings, Esc preserves Settings & canvas, Confirm deletes
          const settingsCanvas = await page.evalJson<{
            defaultHasDeleteBtn: boolean;
            canvasId: string;
            stackedOnTop: boolean;
          }>(`(async () => {
            const delay = (ms) => new Promise((r) => setTimeout(r, ms));
            document.querySelector('[data-testid="hud-settings-trigger"]')?.click();
            await delay(140);
            document.querySelector('[data-testid="settings-tab-desktop"]')?.click();
            await delay(140);

            const defaultHasDeleteBtn = Boolean(
              document.querySelector('[data-testid="settings-canvas-delete-default"]'),
            );
            const input = document.querySelector('.settings-body .secret-form input');
            const submitBtn = document.querySelector('.settings-body .secret-form button[type="submit"]');
            if (!input || !submitBtn) throw new Error('missing settings create canvas form');
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
            setter.call(input, 'Lab Space');
            input.dispatchEvent(new Event('input', { bubbles: true }));
            await delay(60);
            submitBtn.click();
            await delay(180);

            const canvases = JSON.parse(localStorage.getItem('pulse-hub:preview:canvases') || '[]');
            const created = canvases.find((c) => c.name === 'Lab Space');
            if (!created) throw new Error('failed to create Lab Space from Settings');

            document.querySelector('[data-testid="settings-canvas-delete-' + created.id + '"]')?.click();
            await delay(140);

            const modal = document.querySelector('[data-testid="confirm-modal"]');
            if (!modal) throw new Error('confirm modal did not appear over settings');
            const rect = modal.getBoundingClientRect();
            const topEl = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
            const stackedOnTop = Boolean(topEl && modal.contains(topEl));

            return {
              defaultHasDeleteBtn,
              canvasId: created.id,
              stackedOnTop,
            };
          })()`);

          expect(settingsCanvas.defaultHasDeleteBtn).toBe(false);
          expect(settingsCanvas.stackedOnTop).toBe(true);

          // Press Esc: only ConfirmModal closes, SettingsModal remains open, Lab Space still exists
          await pressKey(page.cdp, 'Escape');
          await new Promise((r) => setTimeout(r, 140));

          const afterSettingsEsc = await page.evalJson<{
            confirmClosed: boolean;
            settingsStillOpen: boolean;
            stillExists: boolean;
          }>(`(() => {
            const canvases = JSON.parse(localStorage.getItem('pulse-hub:preview:canvases') || '[]');
            return {
              confirmClosed: !document.querySelector('[data-testid="confirm-modal"]'),
              settingsStillOpen: Boolean(document.querySelector('.modal-card-settings')),
              stillExists: canvases.some((c) => c.id === '${settingsCanvas.canvasId}'),
            };
          })()`);

          expect(afterSettingsEsc).toEqual({
            confirmClosed: true,
            settingsStillOpen: true,
            stillExists: true,
          });

          // Click delete again in Settings and confirm via button click
          const afterSettingsDelete = await page.evalJson<{
            confirmClosed: boolean;
            canvasDeleted: boolean;
            toastText: string;
          }>(`(async () => {
            const delay = (ms) => new Promise((r) => setTimeout(r, ms));
            document.querySelector('[data-testid="settings-canvas-delete-${settingsCanvas.canvasId}"]')?.click();
            await delay(120);
            document.querySelector('[data-testid="confirm-modal-confirm"]')?.click();
            await delay(180);
            const canvases = JSON.parse(localStorage.getItem('pulse-hub:preview:canvases') || '[]');
            const toast = document.querySelector('.hud-toast');
            document.querySelector('[data-testid="settings-close-btn"]')?.click();
            await delay(120);
            return {
              confirmClosed: !document.querySelector('[data-testid="confirm-modal"]'),
              canvasDeleted: !canvases.some((c) => c.id === '${settingsCanvas.canvasId}'),
              toastText: toast?.textContent?.trim() ?? '',
            };
          })()`);

          expect(afterSettingsDelete.confirmClosed).toBe(true);
          expect(afterSettingsDelete.canvasDeleted).toBe(true);
          expect(afterSettingsDelete.toastText).toContain('Lab Space');

          // 6. Widget deletion via WidgetCardFrame uses the same ConfirmModal (cancel preserves, confirm removes)
          const widgetDeleteCheck = await page.evalJson<{
            widgetId: string;
            modalOpened: boolean;
            keptAfterCancel: boolean;
            removedAfterConfirm: boolean;
            nativeConfirmCalls: number;
          }>(`(async () => {
            const delay = (ms) => new Promise((r) => setTimeout(r, ms));
            const firstCard = document.querySelector('[data-widget-id]');
            if (!firstCard) throw new Error('expected at least one widget card on default canvas');
            const widgetId = firstCard.getAttribute('data-widget-id');
            const deleteBtn = document.querySelector('[data-testid="widget-delete-btn-' + widgetId + '"]');
            if (!deleteBtn) throw new Error('missing widget delete button');

            deleteBtn.click();
            await delay(120);
            const modalOpened = Boolean(document.querySelector('[data-testid="confirm-modal"]'));
            document.querySelector('[data-testid="confirm-modal-cancel"]')?.click();
            await delay(120);
            const keptAfterCancel = Boolean(document.querySelector('[data-widget-id="' + widgetId + '"]'));

            deleteBtn.click();
            await delay(120);
            document.querySelector('[data-testid="confirm-modal-confirm"]')?.click();
            await delay(200);
            const removedAfterConfirm = !document.querySelector('[data-widget-id="' + widgetId + '"]');

            return {
              widgetId,
              modalOpened,
              keptAfterCancel,
              removedAfterConfirm,
              nativeConfirmCalls: window.__nativeConfirmCalls,
            };
          })()`);

          expect(widgetDeleteCheck.modalOpened).toBe(true);
          expect(widgetDeleteCheck.keptAfterCancel).toBe(true);
          expect(widgetDeleteCheck.removedAfterConfirm).toBe(true);
          expect(widgetDeleteCheck.nativeConfirmCalls).toBe(0);
          expect(page.errors).toEqual([]);
        });
      });
    },
  );

  browserIt(
    'invokes Tauri delete_canvas and delete_widget commands cleanly even when window.confirm silently returns false (macOS WKWebView regression test)',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(async (page) => {
          // Inject Tauri IPC mock + WKWebView window.confirm() -> false BEFORE page scripts execute
          await page.cdp.send('Page.addScriptToEvaluateOnNewDocument', {
            source: `
              window.__nativeConfirmCalls = 0;
              window.confirm = () => {
                window.__nativeConfirmCalls += 1;
                return false;
              };
              const mockState = {
                canvases: [
                  { id: 'default', name: '默认画布', sortOrder: 0 },
                  { id: 'custom-ops', name: '发布值守', sortOrder: 1 },
                ],
                activeCanvasId: 'custom-ops',
                widgets: [
                  {
                    package: {
                      manifest: {
                        schemaVersion: '1.0',
                        id: 'com.pulsehub.mock-card',
                        name: 'Mock Status',
                        version: '0.1.0',
                        author: 'test',
                        renderer: 'schema',
                        defaultSize: { w: 300, h: 160 },
                        topics: [],
                        sources: [],
                        permissions: { network: [], commands: [] },
                        actions: [],
                      },
                      logicJs: null,
                      viewJs: null,
                      viewHtml: null,
                    },
                    state: { widgetId: 'com.pulsehub.mock-card', state: { title: 'Mock Status' }, updatedAt: 1 },
                    config: null,
                    layout: { canvasId: 'default', widgetId: 'com.pulsehub.mock-card', x: 60, y: 80, w: 300, h: 160, visible: true, zIndex: 1, pinned: false },
                    allowAiRead: true,
                  },
                ],
                invoked: [],
              };
              window.__mockTauriState = mockState;
              const defaultDesktopSettings = () => ({
                alwaysOnTop: false,
                framelessGlass: false,
                closeToTray: true,
                globalHotkey: 'CommandOrControl+Shift+Space',
                activeCanvasId: mockState.activeCanvasId,
                locale: 'zh-CN',
                maxActiveHtmlSandboxes: 4,
                maxConcurrentAcpSessions: 4,
                defaultAcpPermissionMode: 'ask',
                edgeSummon: {
                  left: { enabled: false, hotkey: '', canvasId: 'default', sizePercent: 40, autoHideOnBlur: true, autoAdaptLayout: true },
                  right: { enabled: false, hotkey: '', canvasId: 'default', sizePercent: 40, autoHideOnBlur: true, autoAdaptLayout: true },
                  top: { enabled: false, hotkey: '', canvasId: 'default', sizePercent: 35, autoHideOnBlur: true, autoAdaptLayout: true },
                  bottom: { enabled: false, hotkey: '', canvasId: 'default', sizePercent: 35, autoHideOnBlur: true, autoAdaptLayout: true },
                },
              });
              window.WebSocket = class MockWebSocket {
                readyState = 1;
                onmessage = null;
                close() { this.readyState = 3; }
                send() {}
              };
              window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
                unregisterListener: () => {},
              };
              window.__TAURI_INTERNALS__ = {
                transformCallback: () => 1,
                unregisterCallback: () => {},
                convertFileSrc: (p) => p,
                metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
                invoke: async (cmd, args) => {
                  mockState.invoked.push({ cmd, args });
                  switch (cmd) {
                    case 'get_runtime_info':
                      return {
                        pushBaseUrl: 'http://127.0.0.1:39100',
                        wsUrl: 'ws://127.0.0.1:39100/ws',
                        mcpUrl: 'http://127.0.0.1:39101/mcp',
                        token: 'mock-token',
                      };
                    case 'list_secret_keys':
                      return [];
                    case 'list_canvases':
                      return mockState.canvases.map((c) => ({ ...c }));
                    case 'get_desktop_state':
                      return {
                        settings: defaultDesktopSettings(),
                        hotkeyRegistered: true,
                        hotkeyError: null,
                        activeEdge: null,
                        windowHidden: false,
                      };
                    case 'list_canvas_viewports':
                      return {};
                    case 'list_widgets_with_state':
                      return mockState.widgets.map((w) => ({
                        ...w,
                        layout: w.layout && w.layout.canvasId === (args?.canvasId ?? mockState.activeCanvasId) ? w.layout : null,
                      }));
                    case 'list_notification_rules':
                      return [];
                    case 'get_notification_settings':
                      return { muted: false, autoRoutingPaused: false, quietHoursEnabled: false, quietHoursStart: '22:00', quietHoursEnd: '08:00' };
                    case 'list_notification_history':
                    case 'list_acp_routing_history':
                    case 'list_bus_topics':
                    case 'acp_list_sessions':
                    case 'acp_list_recent_cwds':
                    case 'acp_detect_agents':
                      return [];
                    case 'acp_default_cwd':
                      return '';
                    case 'list_hitl_cards':
                      return { pendingAsks: [], ephemeralCards: [], pendingAskCount: 0, totalCount: 0, hasAttention: false };
                    case 'delete_canvas': {
                      const id = args?.id;
                      const before = mockState.canvases.length;
                      mockState.canvases = mockState.canvases.filter((c) => c.id !== id);
                      if (mockState.activeCanvasId === id) {
                        mockState.activeCanvasId = 'default';
                      }
                      return mockState.canvases.length < before;
                    }
                    case 'delete_widget': {
                      const wid = args?.widgetId;
                      mockState.widgets = mockState.widgets.filter((w) => w.package.manifest.id !== wid);
                      return true;
                    }
                    case 'plugin:event|listen':
                      return 1;
                    default:
                      return null;
                  }
                },
              };
            `,
          });

          await page.navigate(baseUrl, { waitAfterLoadMs: 800 });
          await page.waitFor(
            `Boolean(document.querySelector('[data-testid="canvas-tab-delete-custom-ops"]'))`,
            5000,
          );

          // Delete custom canvas "发布值守" in Tauri mode via in-app ConfirmModal
          const tauriDeleteResult = await page.evalJson<{
            modalShown: boolean;
            canvasDeletedInvoked: boolean;
            remainingCanvasIds: string[];
            activeCanvasId: string;
            widgetDeletedInvoked: boolean;
            remainingWidgets: number;
            nativeConfirmCalls: number;
          }>(`(async () => {
            const delay = (ms) => new Promise((r) => setTimeout(r, ms));
            document.querySelector('[data-testid="canvas-tab-delete-custom-ops"]')?.click();
            await delay(140);
            const modalShown = Boolean(document.querySelector('[data-testid="confirm-modal"]'));
            document.querySelector('[data-testid="confirm-modal-confirm"]')?.click();
            await delay(260);

            // Now on default canvas where mock-card is visible -> delete widget via same modal
            document.querySelector('[data-testid="widget-delete-btn-com.pulsehub.mock-card"]')?.click();
            await delay(140);
            document.querySelector('[data-testid="confirm-modal-confirm"]')?.click();
            await delay(240);

            const st = window.__mockTauriState;
            return {
              modalShown,
              canvasDeletedInvoked: st.invoked.some((x) => x.cmd === 'delete_canvas' && x.args?.id === 'custom-ops'),
              remainingCanvasIds: st.canvases.map((c) => c.id),
              activeCanvasId: st.activeCanvasId,
              widgetDeletedInvoked: st.invoked.some((x) => x.cmd === 'delete_widget' && x.args?.widgetId === 'com.pulsehub.mock-card' && x.args?.confirmed === true),
              remainingWidgets: st.widgets.length,
              nativeConfirmCalls: window.__nativeConfirmCalls,
            };
          })()`);

          expect(tauriDeleteResult).toEqual({
            modalShown: true,
            canvasDeletedInvoked: true,
            remainingCanvasIds: ['default'],
            activeCanvasId: 'default',
            widgetDeletedInvoked: true,
            remainingWidgets: 0,
            nativeConfirmCalls: 0,
          });
          expect(page.errors).toEqual([]);
        });
      });
    },
  );
});
