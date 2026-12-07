import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

describe('L2/L3: Real Browser Independent Notification Center Drawer E2E', () => {
  browserIt(
    'migrates unread badge to top bar, supports history/routing tabs, mutual exclusion with HITL, ACP shift, Esc close, and Settings jump with 0 errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 600 });

            // Seed realistic unread + read notification history & routing history in preview localStorage
            await page.evalJson(`(() => {
              const now = Date.now();
              localStorage.setItem('pulse-hub:preview:notifications-seeded', '1');
              localStorage.setItem('pulse-hub:preview:notification-history', JSON.stringify([
                {
                  id: 'nc-unread-1',
                  ruleId: 'preview-rule-cpu-high',
                  ruleName: 'CPU 负载峰值告警',
                  topic: 'system.pulse',
                  title: 'CPU 持续高于 92%',
                  body: '连续采样超过阈值，请检查负载来源',
                  highlightWidgetId: 'com.pulsehub.pulse-radar',
                  summonEdge: null,
                  payloadPreview: '{"cpuPercent":94.6,"load":3.8}',
                  read: false,
                  isTest: false,
                  firedAt: now - 30000,
                },
                {
                  id: 'nc-unread-2',
                  ruleId: 'preview-rule-alerts-wildcard',
                  ruleName: 'Webhook 异常通配规则',
                  topic: 'alerts.deploy',
                  title: '部署流水线构建告警',
                  body: 'staging 分支单元测试出现超时',
                  highlightWidgetId: null,
                  summonEdge: null,
                  payloadPreview: '{"severity":"warning","branch":"staging"}',
                  read: false,
                  isTest: true,
                  firedAt: now - 90000,
                },
                {
                  id: 'nc-read-3',
                  ruleId: 'preview-rule-cpu-high',
                  ruleName: 'CPU 负载峰值告警',
                  topic: 'system.pulse',
                  title: 'CPU 负载恢复正常',
                  body: '当前占用已回落至 34%',
                  highlightWidgetId: 'com.pulsehub.pulse-radar',
                  summonEdge: null,
                  payloadPreview: null,
                  read: true,
                  isTest: false,
                  firedAt: now - 300000,
                }
              ]));
              localStorage.setItem('pulse-hub:preview:acp-routing-history', JSON.stringify([
                {
                  id: 'nc-rte-1',
                  ruleId: 'preview-rule-cpu-high',
                  ruleName: '生产异常自动分诊',
                  topic: 'alerts.prod',
                  sourceWidgetId: 'com.pulsehub.pulse-radar',
                  targetSessionId: 'acp-ops-1',
                  targetSessionLabel: 'Ops Triage · backend',
                  dedupKey: 'INC-204',
                  renderedPromptPreview: '请立即排查生产 CPU 飙升事件 INC-204',
                  status: 'delivered',
                  errorMessage: null,
                  routedAt: now - 20000,
                },
                {
                  id: 'nc-rte-2',
                  ruleId: 'preview-rule-cpu-high',
                  ruleName: '生产异常自动分诊',
                  topic: 'alerts.prod',
                  sourceWidgetId: 'com.pulsehub.pulse-radar',
                  targetSessionId: 'acp-ops-1',
                  targetSessionLabel: 'Ops Triage · backend',
                  dedupKey: 'INC-204',
                  renderedPromptPreview: '请立即排查生产 CPU 飙升事件 INC-204',
                  status: 'dedup_skipped',
                  errorMessage: null,
                  routedAt: now - 10000,
                }
              ]));
              return true;
            })()`);

            await page.reload({ waitAfterLoadMs: 800 });

            // 1. Verify top HUD badge is exclusively on hud-notifications-trigger (not on hud-settings-trigger)
            const hudCheck = await page.evalJson<{
              notifBadge: string | null;
              settingsHasBadge: boolean;
            }>(`(() => ({
              notifBadge: document.querySelector('[data-testid="hud-notifications-count"]')?.textContent ?? null,
              settingsHasBadge: Boolean(document.querySelector('[data-testid="hud-settings-trigger"] .dock-alert-badge')),
            }))()`);
            expect(hudCheck).toEqual({ notifBadge: '2', settingsHasBadge: false });

            // 2. Mutual exclusion with HitlTray: open HITL first, then open Notification Center -> HITL must close
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="hud-hitl-trigger"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));
            expect(
              await page.evalJson<boolean>(`Boolean(document.querySelector('[data-testid="hitl-tray"]'))`),
            ).toBe(true);

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="hud-notifications-trigger"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 200));

            const afterOpenNotif = await page.evalJson<{
              notifOpen: boolean;
              hitlOpen: boolean;
              itemCount: number;
              leaksTopic: boolean;
            }>(`(() => {
              const drawer = document.querySelector('[data-testid="notification-center-drawer"]');
              return {
                notifOpen: Boolean(drawer),
                hitlOpen: Boolean(document.querySelector('[data-testid="hitl-tray"]')),
                itemCount: document.querySelectorAll('[data-testid^="notif-history-item-"]').length,
                leaksTopic: (drawer?.textContent ?? '').includes('system.pulse') || (drawer?.textContent ?? '').includes('alerts.deploy'),
              };
            })()`);
            expect(afterOpenNotif).toEqual({
              notifOpen: true,
              hitlOpen: false,
              itemCount: 3,
              leaksTopic: false,
            });

            // 3. Open Agent drawer simultaneously -> NotificationCenterDrawer shifts left with .with-acp-open and does not overlap
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="hud-agent-trigger"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 200));

            const coexistence = await page.evalJson<{
              hasShiftClass: boolean;
              nonOverlapping: boolean;
            }>(`(() => {
              const notif = document.querySelector('[data-testid="notification-center-drawer"]');
              const acp = document.querySelector('.acp-drawer');
              if (!notif || !acp) return { hasShiftClass: false, nonOverlapping: false };
              const nr = notif.getBoundingClientRect();
              const ar = acp.getBoundingClientRect();
              return {
                hasShiftClass: notif.classList.contains('with-acp-open'),
                nonOverlapping: nr.right <= ar.left + 1,
              };
            })()`);
            expect(coexistence).toEqual({ hasShiftClass: true, nonOverlapping: true });

            // Close Agent drawer for remaining checks
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="hud-agent-trigger"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));

            // Wheel event over NotificationCenterDrawer must not bubble to zoom/pan the underlying canvas
            const wheelIsolated = await page.evalJson<boolean>(`(() => {
              const stage = document.querySelector('.hybrid-canvas-stage');
              const drawer = document.querySelector('[data-testid="notification-center-drawer"]');
              if (!stage || !drawer) return false;
              const before = stage.getAttribute('style') ?? '';
              drawer.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, ctrlKey: true, bubbles: true, cancelable: true }));
              const after = stage.getAttribute('style') ?? '';
              return before === after;
            })()`);
            expect(wheelIsolated).toBe(true);

            // 4. Filter to unread only (2 items), mark 1 item read -> badge drops to 1
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="notif-filter-unread"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 120));

            expect(
              await page.evalJson<number>(
                `document.querySelectorAll('[data-testid^="notif-history-item-"]').length`,
              ),
            ).toBe(2);

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="notif-history-item-nc-unread-2"] [data-testid="notif-mark-read-btn"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));

            const afterSingleRead = await page.evalJson<{
              visibleCount: number;
              hudBadge: string | null;
            }>(`(() => ({
              visibleCount: document.querySelectorAll('[data-testid^="notif-history-item-"]').length,
              hudBadge: document.querySelector('[data-testid="hud-notifications-count"]')?.textContent ?? null,
            }))()`);
            expect(afterSingleRead).toEqual({ visibleCount: 1, hudBadge: '1' });

            // 5. Clicking "Focus Widget" closes Notification Center so it won't obscure canvas
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="notif-history-item-nc-unread-1"] [data-testid="notif-focus-widget-btn"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));
            expect(
              await page.evalJson<boolean>(
                `Boolean(document.querySelector('[data-testid="notification-center-drawer"]'))`,
              ),
            ).toBe(false);

            // 6. Re-open, switch to Event Delivery tab, verify status pills & clear routing log
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="hud-notifications-trigger"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="notif-center-tab-routing"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));

            const routingCheck = await page.evalJson<{
              boxText: string;
              rowCount: number;
              leaksTopic: boolean;
            }>(`(() => {
              const box = document.querySelector('[data-testid="notif-routing-history-box"]');
              return {
                boxText: box?.textContent ?? '',
                rowCount: document.querySelectorAll('[data-routing-status]').length,
                leaksTopic: (box?.textContent ?? '').includes('alerts.prod'),
              };
            })()`);
            expect(routingCheck.rowCount).toBe(2);
            expect(routingCheck.boxText).toContain('Ops Triage · backend');
            expect(routingCheck.boxText).toContain('INC-204');
            expect(routingCheck.boxText).toMatch(/已投递|Delivered/);
            expect(routingCheck.boxText).toMatch(/去重跳过|Dedup Skipped/);
            expect(routingCheck.leaksTopic).toBe(false);

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="notif-clear-routing-history-btn"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));
            expect(
              await page.evalJson<boolean>(
                `Boolean(document.querySelector('[data-testid="notif-routing-empty"]'))`,
              ),
            ).toBe(true);

            // 7. Click "Rule Settings" shortcut -> closes drawer and opens Settings -> Notifications without tab badge
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="notif-center-rule-settings-btn"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 200));

            const settingsJumpCheck = await page.evalJson<{
              drawerClosed: boolean;
              notifTabOpen: boolean;
              hasTabBadge: boolean;
              hasHistoryInSettings: boolean;
            }>(`(() => ({
              drawerClosed: !document.querySelector('[data-testid="notification-center-drawer"]'),
              notifTabOpen: Boolean(document.querySelector('[data-testid="notifications-settings-tab"]')),
              hasTabBadge: Boolean(document.querySelector('.settings-tab-badge')),
              hasHistoryInSettings: Boolean(
                document.querySelector('[data-testid="notif-history-box"]') ||
                document.querySelector('[data-testid="notif-routing-history-box"]'),
              ),
            }))()`);
            expect(settingsJumpCheck).toEqual({
              drawerClosed: true,
              notifTabOpen: true,
              hasTabBadge: false,
              hasHistoryInSettings: false,
            });

            // 8. Jump back to Notification Center via Settings shortcut, verify mark-all-read & Esc close
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="notif-open-center-btn"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));

            await page.evalJson(`(() => {
              document.querySelector('[data-testid="notif-mark-all-read-btn"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));
            expect(
              await page.evalJson<boolean>(
                `Boolean(document.querySelector('[data-testid="hud-notifications-count"]'))`,
              ),
            ).toBe(false);

            // Pressing Escape closes the drawer
            await page.evalJson(`(() => {
              window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));
            expect(
              await page.evalJson<boolean>(
                `Boolean(document.querySelector('[data-testid="notification-center-drawer"]'))`,
              ),
            ).toBe(false);

            // Reverse mutual exclusion: open Notification Center, then open HITL -> Notification Center must close
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="hud-notifications-trigger"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 120));
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="hud-hitl-trigger"]')?.click();
              return true;
            })()`);
            await new Promise((r) => setTimeout(r, 150));
            const reverseMutex = await page.evalJson<{
              notifOpen: boolean;
              hitlOpen: boolean;
            }>(`(() => ({
              notifOpen: Boolean(document.querySelector('[data-testid="notification-center-drawer"]')),
              hitlOpen: Boolean(document.querySelector('[data-testid="hitl-tray"]')),
            }))()`);
            expect(reverseMutex).toEqual({ notifOpen: false, hitlOpen: true });

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 800, deviceScaleFactor: 1 } },
        );
      });
    },
    45000,
  );
});
