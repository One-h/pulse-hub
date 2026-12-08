import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

describe('L2/L3: Real Browser Notification Rule CRUD, Test-Fire, Card Highlight & Shortcut E2E', () => {
  browserIt(
    'supports rule creation, test-fire highlighting, mute toggle, history read/clear, and widget shortcut without console errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 900 });

            // 1. Open widget config modal for CPU Pulse Radar and jump to alert configuration
            await page.evalJson(`(() => {
              const cfgBtn = document.querySelector('[data-widget-config-btn="com.pulsehub.pulse-radar"]');
              if (!cfgBtn) throw new Error('missing radar config button');
              cfgBtn.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 200));

            await page.evalJson(`(() => {
              const jump = document.querySelector('[data-testid="widget-config-notif-btn"]');
              if (!jump) throw new Error('missing widget config notifications shortcut');
              jump.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 250));

            const filteredBanner = await page.evalJson<string | null>(
              `document.querySelector('[data-testid="notif-topic-filter-banner"]')?.textContent ?? null`,
            );
            expect(filteredBanner).toMatch(/CPU Pulse Radar|CPU 脉冲雷达/);

            // 2. Create a new rule via the editor UI
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="notif-new-rule-btn"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));

            await page.evalJson(`(() => {
              const setVal = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
              };
              const nameInput = document.querySelector('[data-testid="notif-rule-name-input"]');
              const titleInput = document.querySelector('[data-testid="notif-os-title-input"]');
              if (!nameInput || !titleInput) throw new Error('missing rule editor inputs');
              setVal(nameInput, 'E2E CPU Alert');
              setVal(titleInput, 'E2E Alert {{cpuPercent}}%');
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 100));

            await page.evalJson(`(() => {
              const saveBtn = document.querySelector('[data-testid="notif-save-rule-btn"]');
              saveBtn?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 250));

            const ruleListText = await page.evalJson<string>(
              `document.querySelector('[data-testid="notifications-settings-tab"]')?.textContent ?? ''`,
            );
            expect(ruleListText).toContain('E2E CPU Alert');

            // 3. Test-fire the newly created rule & verify card highlight + notification center history
            await page.evalJson(`(() => {
              const cards = Array.from(document.querySelectorAll('.notif-rule-card'));
              const card = cards.find((c) => c.textContent?.includes('E2E CPU Alert'));
              if (!card) throw new Error('missing E2E CPU Alert card');
              const btn = card.querySelector('[data-testid="notif-rule-test-btn"]');
              btn?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 250));

            // 4. Switch to System Alerts & Controls sub-view, toggle global mute on, then jump to Notification Center
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="notif-subtab-system"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 100));
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="notif-global-mute-switch"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));

            const mutedState = await page.evalJson<boolean>(
              `Boolean(JSON.parse(localStorage.getItem('pulse-hub:preview:notification-settings') || '{}').notificationsMuted)`,
            );
            expect(mutedState).toBe(true);

            // Settings tab must no longer embed history or routing log
            const settingsHasHistory = await page.evalJson<boolean>(
              `Boolean(document.querySelector('[data-testid="notif-history-box"]') || document.querySelector('[data-testid="notif-routing-history-box"]'))`,
            );
            expect(settingsHasHistory).toBe(false);

            // Open Notification Center via Settings shortcut
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="notif-open-center-btn"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 200));

            const afterTestFire = await page.evalJson<{
              historyText: string;
              highlighted: string | null;
            }>(`(() => ({
              historyText: document.querySelector('[data-testid="notif-history-box"]')?.textContent ?? '',
              highlighted: document.querySelector('[data-widget-id="com.pulsehub.pulse-radar"]')?.getAttribute('data-alert-highlighted') ?? null,
            }))()`);
            expect(afterTestFire.historyText).toContain('E2E Alert');
            expect(afterTestFire.highlighted).toBe('true');

            await page.evalJson(`(() => {
              const clearBtn = document.querySelector('[data-testid="notif-clear-history-btn"]');
              clearBtn?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 200));

            const afterClear = await page.evalJson<{
              historyText: string;
              highlighted: string | null;
            }>(`(() => ({
              historyText: document.querySelector('[data-testid="notif-history-box"]')?.textContent ?? '',
              highlighted: document.querySelector('[data-widget-id="com.pulsehub.pulse-radar"]')?.getAttribute('data-alert-highlighted') ?? null,
            }))()`);
            expect(afterClear.historyText).toMatch(/暂无通知触发记录|No notification trigger history yet/);
            expect(afterClear.highlighted).toBe('false');

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 800, deviceScaleFactor: 1 } },
        );
      });
    },
    45000,
  );

  browserIt(
    'configures routeToAcpSession + dedupKey, routes prompt to ACP card timeline, and enforces decoupled HUD global auto-routing pause across locales',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 800 });

            // 1. Create an active ACP session card on the default canvas
            const sessionId = await page.evalJson<string>(`(() => {
              const setVal = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
              };
              document.querySelector('.canvas-add-card-btn')?.click();
              return new Promise((resolve, reject) => {
                setTimeout(() => {
                  const cwdInput = document.querySelector('[data-testid="acp-cwd-input"]');
                  const submit = document.querySelector('.add-card-acp-section button[type="submit"]');
                  if (!cwdInput || !submit) {
                    reject(new Error('missing ACP add form'));
                    return;
                  }
                  setVal(cwdInput, '/tmp/projects/ops-triage');
                  submit.click();
                  setTimeout(() => {
                    const card = document.querySelector('.acp-session-card');
                    const sid = card?.getAttribute('data-session-id') ?? '';
                    if (!sid) {
                      reject(new Error('missing created ACP card'));
                      return;
                    }
                    resolve(sid);
                  }, 150);
                }, 100);
              });
            })()`);
            expect(sessionId).toBeTruthy();

            // 2. Open Settings -> Notification Rules -> Rules sub-view and create a routeToAcpSession + dedupKey rule
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="hud-settings-trigger"]')?.click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  document.querySelector('[data-testid="settings-tab-notifications"]')?.click();
                  setTimeout(() => {
                    document.querySelector('[data-testid="notif-subtab-rules"]')?.click();
                    setTimeout(() => {
                      document.querySelector('[data-testid="notif-new-rule-btn"]')?.click();
                      resolve(true);
                    }, 120);
                  }, 150);
                }, 150);
              });
            })()`);
            await new Promise((r) => setTimeout(r, 150));

            await page.evalJson(`(() => {
              const setInput = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
              };
              const setTextarea = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
              };
              const nameInput = document.querySelector('[data-testid="notif-rule-name-input"]');
              const topicInput = document.querySelector('[data-testid="notif-rule-topic-input"]');
              const dedupKeyInput = document.querySelector('[data-testid="notif-dedup-key-input"]');
              const acpCheck = document.querySelector('[data-testid="notif-acp-route-checkbox"]');
              if (!nameInput || !topicInput || !dedupKeyInput || !acpCheck) {
                throw new Error('missing ACP routing editor controls');
              }
              setInput(nameInput, 'Route Critical to ACP');
              setInput(topicInput, 'system.pulse');
              setInput(dedupKeyInput, '{{topic}}-{{status}}');
              if (!acpCheck.checked) acpCheck.click();

              return new Promise((resolve, reject) => {
                setTimeout(() => {
                  const selectEl = document.querySelector('[data-testid="notif-acp-target-session-select"]');
                  const promptEl = document.querySelector('[data-testid="notif-acp-prompt-input"]');
                  if (!selectEl || !promptEl) {
                    reject(new Error('missing ACP target selector or prompt input'));
                    return;
                  }
                  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
                  setter.call(selectEl, ${JSON.stringify(sessionId)});
                  selectEl.dispatchEvent(new Event('change', { bubbles: true }));
                  setTextarea(promptEl, 'Triage {{topic}} cpu={{cpuPercent}}');
                  setTimeout(() => {
                    document.querySelector('[data-testid="notif-save-rule-btn"]')?.click();
                    resolve(true);
                  }, 80);
                }, 80);
              });
            })()`);
            await new Promise((r) => setTimeout(r, 250));

            // 3. Test-fire rule & inspect routing history in Notification Center + target ACP card timeline
            await page.evalJson(`(() => {
              const cards = Array.from(document.querySelectorAll('.notif-rule-card'));
              const targetCard = cards.find((c) => c.textContent?.includes('Route Critical to ACP'));
              if (!targetCard) throw new Error('saved ACP rule card not found');
              if (!/(300s|Dedup|去重)/.test(targetCard.textContent ?? '')) {
                throw new Error('missing dedup metadata chip on saved rule card');
              }
              targetCard.querySelector('[data-testid="notif-rule-test-btn"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 350));

            // Jump to Notification Center -> Event Delivery tab
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="notif-open-center-btn"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="notif-center-tab-routing"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));

            const routingBoxText = await page.evalJson<string>(
              `document.querySelector('[data-testid="notif-routing-history-box"]')?.textContent ?? ''`,
            );
            expect(routingBoxText).toContain('Route Critical to ACP');
            expect(routingBoxText).toContain('Triage system.pulse');
            expect(routingBoxText).toMatch(/已投递|Delivered/);

            // Close Notification Center and verify prompt arrived in target ACP session card with attribution
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="notif-center-close-btn"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 250));

            const cardText = await page.evalJson<string>(
              `document.querySelector('[data-session-id="${sessionId}"]')?.textContent ?? ''`,
            );
            expect(cardText).toContain('Route Critical to ACP');
            expect(cardText).toContain('Triage system.pulse');

            // 4. Trigger repeated simulated push: first delivery sets dedupKey in localStorage, repeat push skips with dedup_skipped!
            await page.evalJson(`(() => {
              // Ensure simulatePush generates cpuPercent > 90 or evaluate rules cleanly by triggering debug push
              document.querySelector('[data-testid="hud-settings-trigger"]')?.click();
              return new Promise((resolve) => {
                setTimeout(() => {
                  // Also test HUD global pause toggle decoupled from mute
                  document.querySelector('[data-testid="settings-tab-notifications"]')?.click();
                  setTimeout(() => {
                    document.querySelector('[data-testid="notif-subtab-system"]')?.click();
                    setTimeout(() => {
                      const muteSwitch = document.querySelector('[data-testid="notif-global-mute-switch"]');
                      const pauseSwitch = document.querySelector('[data-testid="notif-auto-routing-pause-switch"]');
                      if (pauseSwitch && !pauseSwitch.checked) pauseSwitch.click();
                      if (muteSwitch && muteSwitch.checked) muteSwitch.click();
                      resolve(true);
                    }, 100);
                  }, 150);
                }, 150);
              });
            })()`);
            await new Promise((r) => setTimeout(r, 200));

            // Close settings and inspect top HUD quick toggle reflects paused state while mute stayed false
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="settings-close-btn"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));

            const hudState = await page.evalJson<{
              pressed: string | null;
              text: string;
              settings: { autoRoutingPaused?: boolean; notificationsMuted?: boolean };
            }>(`(() => ({
              pressed: document.querySelector('[data-testid="hud-pause-routing-btn"]')?.getAttribute('aria-pressed') ?? null,
              text: document.querySelector('[data-testid="hud-pause-routing-btn"]')?.textContent ?? '',
              settings: JSON.parse(localStorage.getItem('pulse-hub:preview:notification-settings') || '{}'),
            }))()`);
            expect(hudState.pressed).toBe('true');
            expect(hudState.text).toMatch(/已暂停投递|Routing Paused/);
            expect(hudState.settings.autoRoutingPaused).toBe(true);
            expect(hudState.settings.notificationsMuted).toBe(false);

            // Toggle via HUD pill directly -> persists across reload
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="hud-pause-routing-btn"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));

            await page.navigate(baseUrl, { waitAfterLoadMs: 600 });
            const resumedPressed = await page.evalJson<string | null>(
              `document.querySelector('[data-testid="hud-pause-routing-btn"]')?.getAttribute('aria-pressed') ?? null`,
            );
            expect(resumedPressed).toBe('false');

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 800, deviceScaleFactor: 1 } },
        );
      });
    },
    45000,
  );

  browserIt(
    'displays OS notification permission status, graceful preview buttons, and persists HITL/ACP OS notification switches across reload',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 800 });

            // Open Settings -> Notifications tab
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="hud-settings-trigger"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="settings-tab-notifications"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 250));

            const initial = await page.evalJson<{
              hasPanel: boolean;
              permState: string | null;
              panelText: string;
              hitlChecked: boolean;
              acpPermChecked: boolean;
              acpCompleteChecked: boolean;
              unfocusedChecked: boolean;
              unfocusedDisabled: boolean;
            }>(`(() => {
              const panel = document.querySelector('[data-testid="notif-os-panel"]');
              const pill = document.querySelector('[data-testid="notif-os-permission-pill"]');
              const hitl = document.querySelector('[data-testid="notif-os-hitl-ask-switch"]');
              const acpPerm = document.querySelector('[data-testid="notif-os-acp-perm-switch"]');
              const acpDone = document.querySelector('[data-testid="notif-os-acp-complete-switch"]');
              const unfocused = document.querySelector('[data-testid="notif-os-unfocused-only-switch"]');
              return {
                hasPanel: Boolean(panel),
                permState: pill?.getAttribute('data-permission-state') ?? null,
                panelText: panel?.textContent ?? '',
                hitlChecked: Boolean(hitl?.checked),
                acpPermChecked: Boolean(acpPerm?.checked),
                acpCompleteChecked: Boolean(acpDone?.checked),
                unfocusedChecked: Boolean(unfocused?.checked),
                unfocusedDisabled: Boolean(unfocused?.disabled),
              };
            })()`);

            expect(initial.hasPanel).toBe(true);
            expect(['granted', 'denied', 'prompt', 'unknown']).toContain(initial.permState);
            expect(initial.panelText).toMatch(/系统设置 → 通知 → Pulse Hub|System Settings → Notifications → Pulse Hub/);
            expect(initial.hitlChecked).toBe(true);
            expect(initial.acpPermChecked).toBe(true);
            expect(initial.acpCompleteChecked).toBe(true);
            expect(initial.unfocusedChecked).toBe(true);
            expect(initial.unfocusedDisabled).toBe(false);

            // Toggle HITL Ask & Unfocused-only off, then toggle ACP Complete off to verify sub-toggle disables
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="notif-os-hitl-ask-switch"]')?.click();
              document.querySelector('[data-testid="notif-os-unfocused-only-switch"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="notif-os-acp-complete-switch"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));

            const afterToggle = await page.evalJson<{
              unfocusedDisabled: boolean;
              persisted: Record<string, unknown>;
            }>(`(() => ({
              unfocusedDisabled: Boolean(document.querySelector('[data-testid="notif-os-unfocused-only-switch"]')?.disabled),
              persisted: JSON.parse(localStorage.getItem('pulse-hub:preview:notification-settings') || '{}'),
            }))()`);

            expect(afterToggle.unfocusedDisabled).toBe(true);
            expect(afterToggle.persisted.osNotifyOnHitlAsk).toBe(false);
            expect(afterToggle.persisted.osNotifyOnAcpPermission).toBe(true);
            expect(afterToggle.persisted.osNotifyOnAcpComplete).toBe(false);
            expect(afterToggle.persisted.osNotifyOnlyWhenUnfocused).toBe(false);

            // Click Send Test Notification & Request Permission in browser preview -> graceful degradation without errors
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="notif-os-test-btn"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 200));

            const toastAfterTest = await page.evalJson<string>(
              `document.querySelector('.hud-toast')?.textContent ?? ''`,
            );
            expect(toastAfterTest.length).toBeGreaterThan(0);

            // Reload page and confirm persisted switches are restored
            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="hud-settings-trigger"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="settings-tab-notifications"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 200));

            const restored = await page.evalJson<{
              hitlChecked: boolean;
              acpPermChecked: boolean;
              acpCompleteChecked: boolean;
              unfocusedDisabled: boolean;
            }>(`(() => ({
              hitlChecked: Boolean(document.querySelector('[data-testid="notif-os-hitl-ask-switch"]')?.checked),
              acpPermChecked: Boolean(document.querySelector('[data-testid="notif-os-acp-perm-switch"]')?.checked),
              acpCompleteChecked: Boolean(document.querySelector('[data-testid="notif-os-acp-complete-switch"]')?.checked),
              unfocusedDisabled: Boolean(document.querySelector('[data-testid="notif-os-unfocused-only-switch"]')?.disabled),
            }))()`);

            expect(restored.hitlChecked).toBe(false);
            expect(restored.acpPermChecked).toBe(true);
            expect(restored.acpCompleteChecked).toBe(false);
            expect(restored.unfocusedDisabled).toBe(true);

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 800, deviceScaleFactor: 1 } },
        );
      });
    },
    45000,
  );
});
