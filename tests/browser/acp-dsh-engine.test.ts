import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

describe('L3: DSH (DeepSeek Harness) ACP Engine Card, Drawer, Settings & HITL UI (Issue #167)', () => {
  browserIt(
    'creates a DSH ACP session card with model & thought level switching, drawer selection, and 0 errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

            // 1. Open + Add Card modal, select DSH engine, create session card
            const created = await page.evalJson<{
              hasDshChip: boolean;
              sessionId: string;
              badgeText: string;
              hasDshBadgeClass: boolean;
              modelCount: number;
              initialModelName: string;
              thoughtValues: string[];
              initialThought: string;
              switchedThought: string;
            }>(`(async () => {
              const delay = (ms) => new Promise((r) => setTimeout(r, ms));
              const setInput = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
              };
              const setSelect = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('change', { bubbles: true }));
              };

              document.querySelector('.canvas-add-card-btn')?.click();
              await delay(120);

              const chips = Array.from(document.querySelectorAll('.add-card-acp-engine-chip'));
              const dshChip = chips.find((el) => el.textContent?.trim().startsWith('DSH'));
              const hasDshChip = Boolean(dshChip);
              dshChip?.click();
              await delay(60);

              const cwdInput = document.querySelector('[data-testid="acp-cwd-input"]');
              if (cwdInput) setInput(cwdInput, '/tmp/projects/dsh-workspace');
              document.querySelector('.add-card-acp-section button[type="submit"]')?.click();
              await delay(180);

              const card = document.querySelector('.acp-session-card[data-acp-engine="dsh"]');
              const badge = card?.querySelector('.acp-engine-badge');
              const modelSelect = card?.querySelector('[data-testid="acp-model-select"]');
              const thoughtSelect = card?.querySelector('[data-testid="acp-thought-level-select"]');
              const initialThought = thoughtSelect?.value ?? '';
              const thoughtValues = Array.from(thoughtSelect?.options ?? []).map((o) => o.value);
              const initialModelName = modelSelect?.selectedOptions?.[0]?.textContent?.trim() ?? '';

              if (thoughtSelect) {
                setSelect(thoughtSelect, 'max');
                await delay(80);
              }

              return {
                hasDshChip,
                sessionId: card?.getAttribute('data-session-id') ?? '',
                badgeText: badge?.textContent?.trim() ?? '',
                hasDshBadgeClass: Boolean(badge?.classList.contains('engine-dsh')),
                modelCount: modelSelect?.options?.length ?? 0,
                initialModelName,
                thoughtValues,
                initialThought,
                switchedThought: card?.querySelector('[data-testid="acp-thought-level-select"]')?.value ?? '',
              };
            })()`);

            expect(created.hasDshChip).toBe(true);
            expect(created.sessionId).not.toBe('');
            expect(created.badgeText).toBe('DSH');
            expect(created.hasDshBadgeClass).toBe(true);
            expect(created.modelCount).toBeGreaterThanOrEqual(2);
            expect(created.initialModelName).toContain('DeepSeek');
            expect(created.thoughtValues).toEqual(['off', 'low', 'high', 'max']);
            expect(created.initialThought).toBe('high');
            expect(created.switchedThought).toBe('max');

            // 2. Verify persistence across page reload and drawer DSH selection
            await page.reload({ waitAfterLoadMs: 700 });

            const afterReload = await page.evalJson<{
              persistedThought: string;
              drawerHasDsh: boolean;
              drawerThoughtAfterSelect: string;
            }>(`(async () => {
              const delay = (ms) => new Promise((r) => setTimeout(r, ms));
              const setSelect = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('change', { bubbles: true }));
              };

              const cardThought = document.querySelector(
                '[data-session-id="' + ${JSON.stringify(created.sessionId)} + '"] [data-testid="acp-thought-level-select"]',
              )?.value ?? '';

              document.querySelector('[data-testid="hud-agent-trigger"]')?.click();
              await delay(150);
              const drawer = document.querySelector('.acp-drawer');
              const engineSelect = drawer?.querySelector('.agent-select');
              const drawerHasDsh = Array.from(engineSelect?.options ?? []).some((o) => o.value === 'dsh');
              if (engineSelect && drawerHasDsh) {
                setSelect(engineSelect, 'dsh');
                await delay(120);
              }
              const drawerThought = drawer?.querySelector('[data-testid="acp-thought-level-select"]')?.value ?? '';
              return {
                persistedThought: cardThought,
                drawerHasDsh,
                drawerThoughtAfterSelect: drawerThought,
              };
            })()`);

            expect(afterReload.persistedThought).toBe('max');
            expect(afterReload.drawerHasDsh).toBe(true);
            expect(afterReload.drawerThoughtAfterSelect).toBe('high');
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 900 } },
        );
      });
    },
    45000,
  );

  browserIt(
    'displays DeepSeek Harness (dsh) in Settings -> AI Assistant and DSH badge in HITL tray while respecting developer mode',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.cdp.send('Page.addScriptToEvaluateOnNewDocument', {
              source: `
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
                transformCallback: (cb) => {
                  const id = Math.floor(Math.random() * 1e9);
                  window['__cb_' + id] = cb;
                  return id;
                },
                invoke: async (cmd) => {
                  switch (cmd) {
                    case 'get_runtime_info':
                      return { baseUrl: 'http://127.0.0.1:4820', wsUrl: 'ws://127.0.0.1:4820/api/v1/ws', token: 'mock-tok', mcpUrl: 'http://127.0.0.1:4820/mcp' };
                    case 'list_secret_keys':
                    case 'list_notification_rules':
                    case 'list_notification_history':
                    case 'list_acp_routing_history':
                    case 'list_bus_topics':
                    case 'acp_list_sessions':
                    case 'acp_list_recent_cwds':
                    case 'list_widgets_with_state':
                      return [];
                    case 'list_canvases':
                      return [{ id: 'default', name: 'Default', sortOrder: 0 }];
                    case 'list_canvas_viewports':
                      return {};
                    case 'get_desktop_state':
                      return {
                        settings: {
                          activeCanvasId: 'default',
                          locale: 'zh-CN',
                          themeId: 'midnight',
                          developerMode: false,
                          defaultAcpPermissionMode: 'ask',
                          maxConcurrentAcpSessions: 4,
                          autoResumeAcpSessionsOnRestart: true,
                          alwaysOnTop: false,
                          framelessGlass: false,
                          closeToTray: true,
                          globalHotkey: 'CommandOrControl+Shift+Space',
                          maxActiveHtmlSandboxes: 4,
                          edgeSummon: {
                            left: { enabled: false, hotkey: '', canvasId: 'default', sizePercent: 40, autoHideOnBlur: true, autoAdaptLayout: true },
                            right: { enabled: false, hotkey: '', canvasId: 'default', sizePercent: 40, autoHideOnBlur: true, autoAdaptLayout: true },
                            top: { enabled: false, hotkey: '', canvasId: 'default', sizePercent: 35, autoHideOnBlur: true, autoAdaptLayout: true },
                            bottom: { enabled: false, hotkey: '', canvasId: 'default', sizePercent: 35, autoHideOnBlur: true, autoAdaptLayout: true },
                          },
                        },
                        hotkeyRegistered: true,
                        hotkeyError: null,
                        activeEdge: null,
                        windowHidden: false,
                      };
                    case 'get_notification_settings':
                      return { muted: false, autoRoutingPaused: false, quietHoursEnabled: false, quietHoursStart: '22:00', quietHoursEnd: '08:00' };
                    case 'acp_detect_agents':
                      return [
                        { id: 'agy', label: 'Antigravity (agy)', command: '/usr/local/bin/agy', args: ['acp'], installed: true },
                        { id: 'claude', label: 'Claude Code (ACP)', command: '/usr/local/bin/claude-agent-acp', args: [], installed: true },
                        { id: 'codex', label: 'Codex (ACP)', command: '/usr/local/bin/codex-acp', args: [], installed: true },
                        { id: 'opencode', label: 'OpenCode (ACP)', command: '/usr/local/bin/opencode', args: ['acp'], installed: true },
                        { id: 'dsh', label: 'DeepSeek Harness (dsh)', command: '/Users/demo/.nvm/versions/node/v24.12.0/bin/dsh', args: ['--profile', 'acp'], installed: true },
                      ];
                    case 'list_hitl_cards':
                      return {
                        pendingAsks: [],
                        ephemeralCards: [
                          {
                            cardId: 'dsh-summary-1',
                            title: 'DSH 测试摘要',
                            sourceAgent: 'dsh',
                            status: 'success',
                            urgency: 'normal',
                            dismissible: true,
                            body: { subtitle: 'DeepSeek Harness 联调通过' },
                            createdAt: Date.now(),
                            updatedAt: Date.now(),
                          },
                        ],
                        pendingAskCount: 0,
                        totalCount: 1,
                        hasAttention: false,
                      };
                    case 'plugin:event|listen':
                      return 1;
                    default:
                      return null;
                  }
                },
              };
            `,
            });

            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

            const check = await page.evalJson<{
              agentLabels: string[];
              cmdHiddenInNormalMode: boolean;
              dshSelectedAfterClick: boolean;
              hitlBadgeText: string;
              hitlHasDshClass: boolean;
            }>(`(async () => {
              const delay = (ms) => new Promise((r) => setTimeout(r, ms));
              document.querySelector('[data-testid="hud-settings-trigger"]')?.click();
              await delay(150);
              document.querySelector('[data-testid="settings-tab-agent"]')?.click();
              await delay(150);

              const rows = Array.from(document.querySelectorAll('.agent-option-row'));
              const agentLabels = rows.map((r) => r.querySelector('.agent-option-name')?.textContent?.trim() ?? '');
              const cmdHiddenInNormalMode = !document.querySelector('.agent-option-cmd');
              const dshRow = rows.find((r) => r.textContent?.includes('DeepSeek Harness (dsh)'));
              dshRow?.click();
              await delay(80);
              const dshSelectedAfterClick = Boolean(dshRow?.classList.contains('selected'));

              // Close settings and open HITL tray to inspect DSH badge
              document.querySelector('.modal-close-btn, .settings-modal .ghost-btn')?.click();
              await delay(120);
              document.querySelector('[data-testid="hud-hitl-trigger"]')?.click();
              await delay(150);

              const hitlBadge = document.querySelector('[data-testid="hitl-present-dsh-summary-1"] .hitl-agent-badge');
              return {
                agentLabels,
                cmdHiddenInNormalMode,
                dshSelectedAfterClick,
                hitlBadgeText: hitlBadge?.textContent?.trim() ?? '',
                hitlHasDshClass: Boolean(hitlBadge?.classList.contains('hitl-agent-dsh')),
              };
            })()`);

            expect(check.agentLabels).toContain('DeepSeek Harness (dsh)');
            expect(check.cmdHiddenInNormalMode).toBe(true);
            expect(check.dshSelectedAfterClick).toBe(true);
            expect(check.hitlBadgeText).toBe('DSH');
            expect(check.hitlHasDshClass).toBe(true);
          },
          { viewport: { width: 1440, height: 900 } },
        );
      });
    },
    45000,
  );
});
