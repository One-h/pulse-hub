import { describe, expect } from 'vitest';
import type { HitlInboxSnapshot } from '@contracts';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';
import { buildSampleHitlSnapshot } from '../helpers/hitlSampleSnapshot';

function buildMixedClearSnapshot(): HitlInboxSnapshot {
  const sample = buildSampleHitlSnapshot();
  const now = 1765000000000;
  return {
    pendingAsks: sample.pendingAsks?.[0] ? [sample.pendingAsks[0]] : [],
    ephemeralCards: [
      {
        cardId: 'job-running-locked',
        title: 'Indexing Workspace',
        sourceAgent: 'opencode',
        status: 'running',
        urgency: 'normal',
        dismissible: false,
        body: {
          subtitle: 'Building symbol graph',
          blocks: [{ type: 'progress', label: 'Files', value: 64, max: 100 }],
        },
        createdAt: now,
        updatedAt: now + 3000,
      },
      {
        cardId: 'job-done-attention',
        title: 'Cargo Suite Passed',
        sourceAgent: 'agy',
        status: 'success',
        urgency: 'attention',
        dismissible: false,
        body: {
          subtitle: 'All 42 workspace tests passed',
          blocks: [],
        },
        createdAt: now,
        updatedAt: now + 2000,
      },
      {
        cardId: 'job-done-error',
        title: 'Staging Smoke Check',
        sourceAgent: 'codex',
        status: 'error',
        urgency: 'normal',
        dismissible: true,
        body: {
          subtitle: 'Endpoint timed out after 10s',
          blocks: [],
        },
        createdAt: now,
        updatedAt: now + 1000,
      },
    ],
    pendingAskCount: 1,
    totalCount: 4,
    hasAttention: true,
  };
}

describe('L3: Browser E2E — HITL Badge Disappearance, Clear Completed & Clear All (#161)', () => {
  browserIt(
    'clears top-bar badge as soon as pending asks finish, then verifies Clear Completed and Clear All with 0 errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });
            const initialSnap = buildMixedClearSnapshot();

            // 1. Inject mixed snapshot: 1 attention ui_ask + 1 locked running + 2 completed present cards
            const step1 = await page.evalJson<{
              trayOpen: boolean;
              badge: string;
              hasAttentionClass: boolean;
              hasPulseDot: boolean;
              clearCompletedDisabled: boolean;
              clearAllDisabled: boolean;
              doneCardHasDismissBtn: boolean;
              runningCardLocked: boolean;
            }>(`(() => {
              window.dispatchEvent(new CustomEvent('pulse-hub:preview-hitl', { detail: ${JSON.stringify(initialSnap)} }));
              return new Promise((resolve) => {
                setTimeout(() => {
                  const trigger = document.querySelector('[data-testid="hud-hitl-trigger"]');
                  const doneCard = document.querySelector('[data-testid="hitl-present-job-done-attention"]');
                  const runCard = document.querySelector('[data-testid="hitl-present-job-running-locked"]');
                  resolve({
                    trayOpen: Boolean(document.querySelector('[data-testid="hitl-tray"]')),
                    badge: document.querySelector('[data-testid="hud-hitl-count"]')?.textContent ?? '',
                    hasAttentionClass: Boolean(trigger?.classList.contains('is-attention')),
                    hasPulseDot: Boolean(document.querySelector('.hitl-hud-pulse-dot')),
                    clearCompletedDisabled: Boolean(document.querySelector('[data-testid="hitl-clear-completed-btn"]')?.disabled),
                    clearAllDisabled: Boolean(document.querySelector('[data-testid="hitl-clear-all-btn"]')?.disabled),
                    doneCardHasDismissBtn: Boolean(doneCard?.querySelector('.hitl-dismiss-btn')),
                    runningCardLocked: Boolean(runCard?.querySelector('.hitl-locked-tag')),
                  });
                }, 150);
              });
            })()`);

            expect(step1).toEqual({
              trayOpen: true,
              badge: '1',
              hasAttentionClass: true,
              hasPulseDot: true,
              clearCompletedDisabled: false,
              clearAllDisabled: false,
              doneCardHasDismissBtn: true,
              runningCardLocked: true,
            });

            // 2. Answer the only pending ask -> badge & pulse MUST vanish immediately despite 3 present cards (including done+attention)
            const step2 = await page.evalJson<{
              hasBadge: boolean;
              hasAttentionClass: boolean;
              hasPulseDot: boolean;
              presentCount: number;
            }>(`(() => {
              document.querySelector('[data-testid="hitl-ask-ask-choice-1"] [data-hitl-choice="approve"]').click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  const trigger = document.querySelector('[data-testid="hud-hitl-trigger"]');
                  resolve({
                    hasBadge: Boolean(document.querySelector('[data-testid="hud-hitl-count"]')),
                    hasAttentionClass: Boolean(trigger?.classList.contains('is-attention')),
                    hasPulseDot: Boolean(document.querySelector('.hitl-hud-pulse-dot')),
                    presentCount: document.querySelectorAll('.hitl-present-card').length,
                  });
                }, 150);
              });
            })()`);

            expect(step2).toEqual({
              hasBadge: false,
              hasAttentionClass: false,
              hasPulseDot: false,
              presentCount: 3,
            });

            // 3. Click "Clear Completed" -> removes the 2 finished cards, keeps the running card
            const step3 = await page.evalJson<{
              presentCount: number;
              runningStillExists: boolean;
              clearCompletedDisabled: boolean;
              clearAllDisabled: boolean;
              toast: string;
            }>(`(() => {
              document.querySelector('[data-testid="hitl-clear-completed-btn"]').click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  resolve({
                    presentCount: document.querySelectorAll('.hitl-present-card').length,
                    runningStillExists: Boolean(document.querySelector('[data-testid="hitl-present-job-running-locked"]')),
                    clearCompletedDisabled: Boolean(document.querySelector('[data-testid="hitl-clear-completed-btn"]')?.disabled),
                    clearAllDisabled: Boolean(document.querySelector('[data-testid="hitl-clear-all-btn"]')?.disabled),
                    toast: document.querySelector('.hud-toast')?.textContent ?? '',
                  });
                }, 150);
              });
            })()`);

            expect(step3.presentCount).toBe(1);
            expect(step3.runningStillExists).toBe(true);
            expect(step3.clearCompletedDisabled).toBe(true);
            expect(step3.clearAllDisabled).toBe(false);
            expect(step3.toast).toMatch(/2/);

            // 4. Re-inject mixed snapshot (1 pending ask + 3 present cards including locked running),
            // click "Clear All" -> clears ALL 3 present cards while safely preserving the 1 pending ask
            const step4 = await page.evalJson<{
              presentCount: number;
              askCount: number;
              badge: string;
              clearAllDisabled: boolean;
              toast: string;
            }>(`(() => {
              window.dispatchEvent(new CustomEvent('pulse-hub:preview-hitl', { detail: ${JSON.stringify(initialSnap)} }));
              return new Promise((resolve) => {
                setTimeout(() => {
                  document.querySelector('[data-testid="hitl-clear-all-btn"]').click();
                  setTimeout(() => {
                    resolve({
                      presentCount: document.querySelectorAll('.hitl-present-card').length,
                      askCount: document.querySelectorAll('.hitl-ask-card').length,
                      badge: document.querySelector('[data-testid="hud-hitl-count"]')?.textContent ?? '',
                      clearAllDisabled: Boolean(document.querySelector('[data-testid="hitl-clear-all-btn"]')?.disabled),
                      toast: document.querySelector('.hud-toast')?.textContent ?? '',
                    });
                  }, 150);
                }, 120);
              });
            })()`);

            expect(step4.presentCount).toBe(0);
            expect(step4.askCount).toBe(1);
            expect(step4.badge).toBe('1');
            expect(step4.clearAllDisabled).toBe(true);
            expect(step4.toast).toMatch(/3/);
            expect(step4.toast).toMatch(/1/);
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 820, deviceScaleFactor: 1 } },
        );
      });
    },
    45000,
  );

  browserIt(
    'refreshes list_hitl_cards on tray open, clears stale ghost asks on HitlNotFound, and invokes Tauri batch-clear commands',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            const initialSnap = buildMixedClearSnapshot();
            await page.cdp.send('Page.addScriptToEvaluateOnNewDocument', {
              source: `
                const initialSnap = ${JSON.stringify(initialSnap)};
                const mockHitlState = {
                  listCalls: 0,
                  clearCompletedCalls: 0,
                  clearAllCalls: 0,
                  snapshot: structuredClone(initialSnap),
                  staleNextAsk: true,
                };
                window.__HITL_MOCK__ = mockHitlState;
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
                    switch (cmd) {
                      case 'get_runtime_info':
                        return {
                          pushBaseUrl: 'http://127.0.0.1:39100',
                          wsUrl: 'ws://127.0.0.1:39100/ws',
                          mcpUrl: 'http://127.0.0.1:39101/mcp',
                          token: 'mock-token',
                        };
                      case 'list_canvases':
                        return [{ id: 'default', name: '默认画布', sortOrder: 0 }];
                      case 'get_desktop_state':
                        return {
                          settings: {
                            alwaysOnTop: false,
                            framelessGlass: false,
                            closeToTray: true,
                            globalHotkey: 'CommandOrControl+Shift+Space',
                            activeCanvasId: 'default',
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
                          },
                          hotkeyRegistered: true,
                          hotkeyError: null,
                          activeEdge: null,
                          windowHidden: false,
                        };
                      case 'list_canvas_viewports':
                        return {};
                      case 'list_widgets_with_state':
                      case 'list_secret_keys':
                      case 'list_notification_rules':
                      case 'list_notification_history':
                      case 'list_acp_routing_history':
                      case 'list_bus_topics':
                      case 'acp_list_sessions':
                      case 'acp_list_recent_cwds':
                      case 'acp_detect_agents':
                        return [];
                      case 'get_notification_settings':
                        return { notificationsMuted: false, autoRoutingPaused: false, quietHours: null, osNotifyOnHitlAsk: true, osNotifyOnAcpPermission: true, osNotifyOnAcpComplete: true, osNotifyOnlyWhenUnfocused: true };
                      case 'acp_default_cwd':
                        return '';
                      case 'get_app_update_state':
                        return { status: 'idle', currentVersion: '0.1.1' };
                      case 'list_hitl_cards':
                        mockHitlState.listCalls += 1;
                        return structuredClone(mockHitlState.snapshot);
                      case 'submit_hitl_response':
                        if (mockHitlState.staleNextAsk) {
                          mockHitlState.staleNextAsk = false;
                          // Simulate backend already resolved the ask elsewhere before user clicked
                          mockHitlState.snapshot.pendingAsks = [];
                          mockHitlState.snapshot.pendingAskCount = 0;
                          mockHitlState.snapshot.totalCount = mockHitlState.snapshot.ephemeralCards.length;
                          mockHitlState.snapshot.hasAttention = false;
                          throw new Error("HITL request '" + (args?.submission?.requestId ?? '') + "' not found or already resolved");
                        }
                        return { requestId: args?.submission?.requestId ?? '', status: 'answered', values: {}, answeredAt: new Date().toISOString() };
                      case 'clear_completed_present_cards': {
                        mockHitlState.clearCompletedCalls += 1;
                        const before = mockHitlState.snapshot.ephemeralCards.length;
                        mockHitlState.snapshot.ephemeralCards = mockHitlState.snapshot.ephemeralCards.filter((c) => c.status === 'running');
                        const clearedCount = before - mockHitlState.snapshot.ephemeralCards.length;
                        mockHitlState.snapshot.totalCount = mockHitlState.snapshot.pendingAskCount + mockHitlState.snapshot.ephemeralCards.length;
                        return { clearedCount, snapshot: structuredClone(mockHitlState.snapshot) };
                      }
                      case 'clear_all_present_cards': {
                        mockHitlState.clearAllCalls += 1;
                        const clearedCount = mockHitlState.snapshot.ephemeralCards.length;
                        mockHitlState.snapshot.ephemeralCards = [];
                        mockHitlState.snapshot.totalCount = mockHitlState.snapshot.pendingAskCount;
                        return { clearedCount, snapshot: structuredClone(mockHitlState.snapshot) };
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
            await page.waitFor(`Boolean(document.querySelector('[data-testid="hitl-tray"]'))`, 5000);

            // Close and reopen tray -> must call list_hitl_cards again
            const reopenRes = await page.evalJson<{
              beforeCalls: number;
              afterCalls: number;
            }>(`(() => {
              const beforeCalls = window.__HITL_MOCK__.listCalls;
              document.querySelector('[data-testid="hud-hitl-trigger"]').click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  document.querySelector('[data-testid="hud-hitl-trigger"]').click();
                  setTimeout(() => {
                    resolve({
                      beforeCalls,
                      afterCalls: window.__HITL_MOCK__.listCalls,
                    });
                  }, 150);
                }, 120);
              });
            })()`);
            expect(reopenRes.afterCalls).toBeGreaterThan(reopenRes.beforeCalls);

            // Click Approve on stale ask -> backend returns HitlNotFound -> frontend refreshes list_hitl_cards and removes ghost ask
            const staleRes = await page.evalJson<{
              askCount: number;
              hasBadge: boolean;
              toast: string;
            }>(`(() => {
              document.querySelector('[data-testid="hitl-ask-ask-choice-1"] [data-hitl-choice="approve"]').click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  resolve({
                    askCount: document.querySelectorAll('.hitl-ask-card').length,
                    hasBadge: Boolean(document.querySelector('[data-testid="hud-hitl-count"]')),
                    toast: document.querySelector('.hud-toast')?.textContent ?? '',
                  });
                }, 200);
              });
            })()`);
            expect(staleRes.askCount).toBe(0);
            expect(staleRes.hasBadge).toBe(false);
            expect(staleRes.toast).toContain('已处理或已过期');
            expect(staleRes.toast).not.toContain('HitlNotFound');

            // Click Clear Completed -> invokes clear_completed_present_cards, then Clear All -> invokes clear_all_present_cards
            const bulkRes = await page.evalJson<{
              clearCompletedCalls: number;
              clearAllCalls: number;
              presentAfterCompleted: number;
              presentAfterAll: number;
            }>(`(() => {
              document.querySelector('[data-testid="hitl-clear-completed-btn"]').click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  const presentAfterCompleted = document.querySelectorAll('.hitl-present-card').length;
                  document.querySelector('[data-testid="hitl-clear-all-btn"]').click();
                  setTimeout(() => {
                    resolve({
                      clearCompletedCalls: window.__HITL_MOCK__.clearCompletedCalls,
                      clearAllCalls: window.__HITL_MOCK__.clearAllCalls,
                      presentAfterCompleted,
                      presentAfterAll: document.querySelectorAll('.hitl-present-card').length,
                    });
                  }, 180);
                }, 180);
              });
            })()`);

            expect(bulkRes).toEqual({
              clearCompletedCalls: 1,
              clearAllCalls: 1,
              presentAfterCompleted: 1,
              presentAfterAll: 0,
            });
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 820, deviceScaleFactor: 1 } },
        );
      });
    },
    45000,
  );
});
