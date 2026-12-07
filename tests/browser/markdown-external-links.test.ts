import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const ACP_MARKDOWN_FIXTURE = [
  '### External Links Check',
  '- Issue: [Pulse Hub #176](https://github.com/One-h/pulse-hub/issues/176)',
  '- Local Docs: http://127.0.0.1:4820/docs?tab=links',
  '- Unsafe: [Blocked JS](javascript:alert(1)) [Blocked File](file:///etc/passwd) [Blocked Data](data:text/html,hi)',
].join('\n');

const SCHEMA_MARKDOWN_FIXTURE = [
  'Guide: [Schema Guide](https://example.com/schema-guide)',
  'Blocked: [Unsafe Schema](javascript:alert(2))',
].join('\n\n');

const RELEASE_NOTES_FIXTURE = [
  '### Highlights',
  '- See [Changelog](https://github.com/One-h/pulse-hub/releases/tag/v0.2.0)',
].join('\n');

describe('L3: Desktop & Preview Markdown External Links (Issue #176)', () => {
  browserIt(
    'routes ACP card, SchemaCard, and Updater external links through Tauri open_external_url without dragging or focus side effects',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.cdp.send('Page.addScriptToEvaluateOnNewDocument', {
              source: `
              window.__openedExternalUrls = [];
              window.__windowOpenCalls = [];
              window.open = (...args) => {
                window.__windowOpenCalls.push(args);
                return null;
              };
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
                invoke: async (cmd, args) => {
                  switch (cmd) {
                    case 'open_external_url':
                      window.__openedExternalUrls.push(args?.url ?? '');
                      return null;
                    case 'get_runtime_info':
                      return {
                        baseUrl: 'http://127.0.0.1:4820',
                        wsUrl: 'ws://127.0.0.1:4820/api/v1/ws',
                        token: 'mock-tok',
                        mcpUrl: 'http://127.0.0.1:4820/mcp',
                      };
                    case 'list_canvases':
                      return [{ id: 'default', name: 'Default', sortOrder: 0 }];
                    case 'list_canvas_viewports':
                      return {};
                    case 'get_desktop_state':
                      return {
                        settings: {
                          activeCanvasId: 'default',
                          locale: 'en-US',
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
                      return {
                        muted: false,
                        autoRoutingPaused: false,
                        quietHoursEnabled: false,
                        quietHoursStart: '22:00',
                        quietHoursEnd: '08:00',
                      };
                    case 'acp_list_sessions':
                      return [
                        {
                          sessionId: 'acp-ext-link-1',
                          canvasId: 'default',
                          title: 'External Link Agent',
                          engine: 'claude',
                          cwd: '/tmp/projects/ext-link-demo',
                          status: 'done',
                          permissionMode: 'ask',
                          x: 60,
                          y: 96,
                          w: 430,
                          h: 320,
                          visible: true,
                          zIndex: 1,
                          timeline: [
                            { id: 'u-1', kind: 'user', text: 'Share docs', ts: 1700000000000 },
                            { id: 'a-1', kind: 'assistant', text: ${JSON.stringify(ACP_MARKDOWN_FIXTURE)}, ts: 1700000001000 },
                          ],
                          createdAt: 1700000000000,
                          updatedAt: 1700000001000,
                        },
                      ];
                    case 'acp_get_drawer_session':
                      return null;
                    case 'acp_detect_agents':
                      return [
                        { id: 'claude', label: 'Claude Code', command: 'claude-agent-acp', args: [], installed: true },
                      ];
                    case 'acp_default_cwd':
                      return '/tmp/projects/ext-link-demo';
                    case 'list_widgets_with_state':
                      return [
                        {
                          package: {
                            manifest: {
                              id: 'com.pulsehub.ext-link-schema',
                              name: 'Reference Links',
                              version: '1.0.0',
                              author: 'Pulse Hub',
                              renderer: 'schema',
                              topics: [],
                              sources: [],
                              permissions: { network: [], localCommands: [] },
                              configSchema: {},
                              actions: [],
                              defaultSize: { w: 360, h: 220 },
                            },
                            logicJs: 'export function onEvent(_e, state) { return state; }',
                          },
                          state: {
                            widgetId: 'com.pulsehub.ext-link-schema',
                            state: {
                              title: 'Reference Links',
                              blocks: [
                                { type: 'markdown', content: ${JSON.stringify(SCHEMA_MARKDOWN_FIXTURE)} },
                              ],
                            },
                            updatedAt: 1700000001000,
                          },
                          config: null,
                          layout: {
                            widgetId: 'com.pulsehub.ext-link-schema',
                            canvasId: 'default',
                            x: 520,
                            y: 96,
                            w: 360,
                            h: 220,
                            zIndex: 2,
                            visible: true,
                            pinned: false,
                          },
                          aiReadable: true,
                        },
                      ];
                    case 'get_app_update_state':
                      return {
                        currentVersion: '0.1.3',
                        status: 'available',
                        updaterConfigured: true,
                        endpoint: 'https://github.com/One-h/pulse-hub/releases/latest/download/latest.json',
                        lastCheckedAt: 1700000000000,
                        progress: null,
                        error: null,
                        availableRelease: {
                          version: '0.2.0',
                          notes: ${JSON.stringify(RELEASE_NOTES_FIXTURE)},
                          pubDate: '2026-12-07T08:00:00Z',
                          releaseUrl: 'https://github.com/One-h/pulse-hub/releases/tag/v0.2.0',
                          canInAppInstall: true,
                        },
                      };
                    case 'list_hitl_cards':
                      return {
                        pendingAsks: [],
                        ephemeralCards: [],
                        pendingAskCount: 0,
                        totalCount: 0,
                        hasAttention: false,
                      };
                    case 'list_secret_keys':
                    case 'list_notification_rules':
                    case 'list_notification_history':
                    case 'list_acp_routing_history':
                    case 'list_bus_topics':
                    case 'acp_list_recent_cwds':
                      return [];
                    case 'plugin:event|listen':
                      return 1;
                    default:
                      return null;
                  }
                },
              };
            `,
            });

            await page.navigate(baseUrl, { waitAfterLoadMs: 850 });

            const tauriChecks = await page.evalJson<{
              acpLinkCount: number;
              acpFirstHref: string | null;
              acpFirstTarget: string | null;
              acpFirstRel: string | null;
              acpBlockedCount: number;
              schemaBlockedCount: number;
              acpSelectedAfterShiftPointer: boolean;
              acpCardMoved: boolean;
              schemaCardMoved: boolean;
              acpClickPrevented: boolean;
              openedAfterCards: string[];
              openedAfterModal: string[];
              windowOpenCount: number;
            }>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              const acpCard = document.querySelector('.acp-session-card[data-session-id="acp-ext-link-1"]');
              const schemaCard = document.querySelector('[data-widget-id="com.pulsehub.ext-link-schema"]');
              if (!acpCard || !schemaCard) {
                throw new Error('Expected seeded ACP and SchemaCard elements: acp=' + Boolean(acpCard) + ' schema=' + Boolean(schemaCard));
              }

              const acpBeforeLeft = acpCard.style.left;
              const schemaBeforeLeft = schemaCard.style.left;

              const acpLinks = Array.from(acpCard.querySelectorAll('a[data-testid="md-external-link"]'));
              const schemaLink = schemaCard.querySelector('a[data-testid="md-external-link"]');
              const blockedAcp = Array.from(acpCard.querySelectorAll('.ph-md-blocked-link'));
              const blockedSchema = Array.from(schemaCard.querySelectorAll('.schema-md-blocked-link'));

              // Shift+pointerdown on link must NOT bubble to card shift-selection
              acpLinks[0].dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, shiftKey: true, button: 0 }));
              await sleep(40);
              const acpSelectedAfterShiftPointer = acpCard.classList.contains('is-selected');

              // Verify click on first ACP link prevents default navigation and invokes Rust
              const clickEvt = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
              const notPrevented = acpLinks[0].dispatchEvent(clickEvt);
              const acpClickPrevented = !notPrevented;

              // Click second ACP link (http://127.0.0.1:4820/docs?tab=links)
              acpLinks[1].click();

              // Click blocked elements -> must never invoke open_external_url
              blockedAcp.forEach((el) => el.click());
              blockedSchema.forEach((el) => el.click());

              // Click SchemaCard link
              schemaLink.click();
              await sleep(100);
              const openedAfterCards = [...window.__openedExternalUrls];

              // Open Updater modal via HUD pill and test both release-note Markdown link & GitHub button
              document.querySelector('[data-testid="hud-update-pill"]')?.click();
              await sleep(150);
              const modalNoteLink = document.querySelector('[data-testid="app-update-release-notes"] a[data-testid="md-external-link"]');
              modalNoteLink?.click();
              document.querySelector('[data-testid="app-update-github-link"]')?.click();
              await sleep(100);
              const openedAfterModal = [...window.__openedExternalUrls];

              // Close updater modal for subsequent real-mouse double-click check
              document.querySelector('[data-testid="app-update-modal"] .modal-close')?.click();
              await sleep(100);

              return {
                acpLinkCount: acpLinks.length,
                acpFirstHref: acpLinks[0]?.getAttribute('href') ?? null,
                acpFirstTarget: acpLinks[0]?.getAttribute('target') ?? null,
                acpFirstRel: acpLinks[0]?.getAttribute('rel') ?? null,
                acpBlockedCount: blockedAcp.length,
                schemaBlockedCount: blockedSchema.length,
                acpSelectedAfterShiftPointer,
                acpCardMoved: acpCard.style.left !== acpBeforeLeft,
                schemaCardMoved: schemaCard.style.left !== schemaBeforeLeft,
                acpClickPrevented,
                openedAfterCards,
                openedAfterModal,
                windowOpenCount: window.__windowOpenCalls.length,
              };
            })()`);

            expect(tauriChecks.acpLinkCount).toBe(2);
            expect(tauriChecks.acpFirstHref).toBe('https://github.com/One-h/pulse-hub/issues/176');
            expect(tauriChecks.acpFirstTarget).toBe('_blank');
            expect(tauriChecks.acpFirstRel).toBe('noopener noreferrer');
            expect(tauriChecks.acpBlockedCount).toBe(3);
            expect(tauriChecks.schemaBlockedCount).toBe(1);
            expect(tauriChecks.acpSelectedAfterShiftPointer).toBe(false);
            expect(tauriChecks.acpCardMoved).toBe(false);
            expect(tauriChecks.schemaCardMoved).toBe(false);
            expect(tauriChecks.acpClickPrevented).toBe(true);
            expect(tauriChecks.openedAfterCards).toEqual([
              'https://github.com/One-h/pulse-hub/issues/176',
              'http://127.0.0.1:4820/docs?tab=links',
              'https://example.com/schema-guide',
            ]);
            expect(tauriChecks.openedAfterModal).toEqual([
              'https://github.com/One-h/pulse-hub/issues/176',
              'http://127.0.0.1:4820/docs?tab=links',
              'https://example.com/schema-guide',
              'https://github.com/One-h/pulse-hub/releases/tag/v0.2.0',
              'https://github.com/One-h/pulse-hub/releases/tag/v0.2.0',
            ]);
            expect(tauriChecks.windowOpenCount).toBe(0);

            // Real CDP drag + double-click on ACP Markdown link must NOT drag card or open Focus Modal
            const linkPt = await page.evalJson<{ x: number; y: number; leftBefore: string; topBefore: string }>(`(() => {
              const card = document.querySelector('.acp-session-card[data-session-id="acp-ext-link-1"]');
              const a = card.querySelector('a[data-testid="md-external-link"]');
              const r = a.getBoundingClientRect();
              return {
                x: r.left + r.width / 2,
                y: r.top + r.height / 2,
                leftBefore: card.style.left,
                topBefore: card.style.top,
              };
            })()`);

            // Attempt drag starting on link
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mousePressed',
              x: linkPt.x,
              y: linkPt.y,
              button: 'left',
              clickCount: 1,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: linkPt.x + 80,
              y: linkPt.y + 40,
              buttons: 1,
            });
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              x: linkPt.x + 80,
              y: linkPt.y + 40,
              button: 'left',
              clickCount: 1,
            });

            // Double-click on link
            for (const clickCount of [1, 2]) {
              await page.cdp.send('Input.dispatchMouseEvent', {
                type: 'mousePressed',
                x: linkPt.x,
                y: linkPt.y,
                button: 'left',
                clickCount,
              });
              await page.cdp.send('Input.dispatchMouseEvent', {
                type: 'mouseReleased',
                x: linkPt.x,
                y: linkPt.y,
                button: 'left',
                clickCount,
              });
            }

            const postInteraction = await page.evalJson<{
              focusOpened: boolean;
              leftAfter: string;
              topAfter: string;
            }>(`(async () => {
              await new Promise((r) => setTimeout(r, 120));
              const card = document.querySelector('.acp-session-card[data-session-id="acp-ext-link-1"]');
              return {
                focusOpened: Boolean(document.querySelector('.acp-focus-modal')),
                leftAfter: card.style.left,
                topAfter: card.style.top,
              };
            })()`);

            expect(postInteraction.focusOpened).toBe(false);
            expect(postInteraction.leftAfter).toBe(linkPt.leftBefore);
            expect(postInteraction.topAfter).toBe(linkPt.topBefore);
          },
          { viewport: { width: 1280, height: 800 } },
        );
      });
    },
    30_000,
  );

  browserIt(
    'preserves native anchor attributes without triggering card selection or focus in browser preview mode and falls back to window.open for updater release page',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

            const previewCheck = await page.evalJson<{
              href: string | null;
              target: string | null;
              rel: string | null;
              selectedAfterShiftPointer: boolean;
              focusOpenedAfterDoubleClick: boolean;
              nativeDefaultAllowed: boolean;
              propagatedPastRoot: boolean;
              updaterWindowOpenCall: [string, string, string] | null;
            }>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              const setVal = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
              };

              const openCalls = [];
              window.open = (url, target, features) => {
                openCalls.push([String(url), String(target), String(features)]);
                return null;
              };

              document.querySelector('.canvas-add-card-btn').click();
              await sleep(80);
              setVal(document.querySelector('[data-testid="acp-cwd-input"]'), '/tmp/projects/preview-links');
              document.querySelector('.add-card-acp-section button[type="submit"]').click();
              await sleep(140);

              const card = document.querySelector('.acp-session-card[data-session-id]');
              const sessionId = card.getAttribute('data-session-id');

              window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
                detail: [
                  { sessionId, kind: 'userPrompt', promptId: 'u1', text: 'Links?' },
                  { sessionId, kind: 'textChunk', text: 'Open [Docs](https://github.com/One-h/pulse-hub/issues/176)' },
                  { sessionId, kind: 'turnFinished', stopReason: 'end_turn' },
                ],
              }));
              await sleep(120);

              const link = card.querySelector('a[data-testid="md-external-link"]');
              link.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, shiftKey: true, button: 0 }));
              await sleep(40);
              const selectedAfterShiftPointer = card.classList.contains('is-selected');

              link.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, button: 0 }));
              await sleep(60);
              const focusOpenedAfterDoubleClick = Boolean(document.querySelector('.acp-focus-modal'));

              let nativeDefaultAllowed = false;
              let propagatedPastRoot = false;
              const rootEl = document.getElementById('root');
              const interceptNav = (ev) => {
                nativeDefaultAllowed = !ev.defaultPrevented;
                ev.preventDefault();
              };
              const onWindowClick = () => {
                propagatedPastRoot = true;
              };
              rootEl.addEventListener('click', interceptNav);
              window.addEventListener('click', onWindowClick);
              link.click();
              rootEl.removeEventListener('click', interceptNav);
              window.removeEventListener('click', onWindowClick);

              // Test updater openReleasePage browser fallback via window.open
              window.dispatchEvent(new CustomEvent('pulse-hub:preview-update-state', {
                detail: {
                  state: {
                    currentVersion: '0.1.3',
                    status: 'available',
                    updaterConfigured: true,
                    availableRelease: {
                      version: '0.2.0',
                      notes: 'See [Release](https://github.com/One-h/pulse-hub/releases/tag/v0.2.0)',
                      pubDate: '2026-12-07T08:00:00Z',
                      releaseUrl: 'https://github.com/One-h/pulse-hub/releases/tag/v0.2.0',
                      canInAppInstall: true,
                    },
                  },
                  openModal: true,
                },
              }));
              await sleep(150);

              document.querySelector('[data-testid="app-update-github-link"]')?.click();
              await sleep(80);

              return {
                href: link?.getAttribute('href') ?? null,
                target: link?.getAttribute('target') ?? null,
                rel: link?.getAttribute('rel') ?? null,
                selectedAfterShiftPointer,
                focusOpenedAfterDoubleClick,
                nativeDefaultAllowed,
                propagatedPastRoot,
                updaterWindowOpenCall: openCalls[0] ?? null,
              };
            })()`);

            expect(previewCheck.href).toBe('https://github.com/One-h/pulse-hub/issues/176');
            expect(previewCheck.target).toBe('_blank');
            expect(previewCheck.rel).toBe('noopener noreferrer');
            expect(previewCheck.selectedAfterShiftPointer).toBe(false);
            expect(previewCheck.focusOpenedAfterDoubleClick).toBe(false);
            expect(previewCheck.nativeDefaultAllowed).toBe(true);
            expect(previewCheck.propagatedPastRoot).toBe(false);
            expect(previewCheck.updaterWindowOpenCall).toEqual([
              'https://github.com/One-h/pulse-hub/releases/tag/v0.2.0',
              '_blank',
              'noopener,noreferrer',
            ]);
          },
          { viewport: { width: 1280, height: 800 } },
        );
      });
    },
    30_000,
  );
});
