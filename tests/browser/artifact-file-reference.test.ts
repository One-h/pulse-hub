import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

async function saveScreenshot(
  page: {
    cdp: { send: (method: string, params?: Record<string, unknown>) => Promise<unknown> };
  },
  filename: string,
) {
  const dir = path.resolve(process.cwd(), 'test-results');
  fs.mkdirSync(dir, { recursive: true });
  const res = (await page.cdp.send('Page.captureScreenshot', { format: 'png' })) as {
    data?: string;
  };
  if (res?.data) {
    fs.writeFileSync(path.join(dir, filename), Buffer.from(res.data, 'base64'));
  }
}

describe('L3: Artifact File-First Source Bar, On-Demand Reload, Missing Degradation & 0-FPS Idle (Issue #339)', () => {
  browserIt(
    'renders file-backed MD & HTML cards with filename pills, reloads disk edits on demand, degrades gracefully on missing source, and stays 0-FPS idle with 0 errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.cdp.send('Page.addScriptToEvaluateOnNewDocument', {
              source: `
              window.__mockArtifactFileState = {
                invoked: [],
                mdDeleted: false,
                mdUpdated: false,
                htmlDeleted: false,
                htmlUpdated: false,
                mdPkgV1: {
                  manifest: {
                    schemaVersion: '1.0',
                    id: 'com.pulsehub.artifact.arch-rfc-339',
                    name: '架构重构方案',
                    version: '0.1.0',
                    author: 'acp:canvas_deliver',
                    renderer: 'schema',
                    defaultSize: { w: 430, h: 270 },
                    topics: [],
                    sources: [],
                    permissions: { network: [], commands: [] },
                    configSchema: {},
                    actions: [],
                    allowAiRead: true,
                    artifact: {
                      kind: 'markdown',
                      sourceSessionId: 'acp-339-lead',
                      artifactId: 'arch-rfc-339',
                      version: 1,
                      sourceUrl: null,
                      sourcePath: '/Users/hongan/Documents/workspace/docs/architecture-rfc.md',
                      sourceMtimeMs: 1700000001000,
                      sourceHash: 'hash-md-v1',
                      sourceManaged: false,
                      liveStatus: 'static',
                    },
                  },
                  logicJs: 'export function toContext(state) { return state; }',
                  viewJs: 'export function render() { return false; }',
                  viewHtml: null,
                },
                mdStateV1: {
                  title: '架构重构方案',
                  subtitle: '单一事实源本地文件引用',
                  badge: 'MD',
                  badgeTone: 'accent',
                  blocks: [
                    {
                      type: 'markdown',
                      content: '## v1 初始版本\\n\\n- 本地文件直接挂载到画布\\n- 默认仅展示简洁文件名胶囊',
                    },
                  ],
                },
                htmlPkgV1: {
                  manifest: {
                    schemaVersion: '1.0',
                    id: 'com.pulsehub.artifact.proto-339',
                    name: '交互原型预览',
                    version: '0.1.0',
                    author: 'acp:canvas_deliver',
                    renderer: 'html-sandbox',
                    defaultSize: { w: 430, h: 270 },
                    topics: [],
                    sources: [],
                    permissions: { network: [], commands: [] },
                    configSchema: {},
                    actions: [],
                    allowAiRead: true,
                    artifact: {
                      kind: 'html',
                      sourceSessionId: 'acp-339-lead',
                      artifactId: 'proto-339',
                      version: 1,
                      sourceUrl: null,
                      sourcePath: '/Users/hongan/Documents/workspace/prototypes/latency-demo.html',
                      sourceMtimeMs: 1700000001000,
                      sourceHash: 'hash-html-v1',
                      sourceManaged: false,
                      liveStatus: 'static',
                    },
                  },
                  logicJs: 'export function toContext(state) { return state; }',
                  viewJs: '',
                  viewHtml: '<!doctype html><html><body style="font-family:system-ui;margin:0;padding:16px;background:var(--ph-surface);color:var(--ph-text-primary);"><h3 style="margin:0 0 8px;">HTML 原型 v1</h3><p id="status" style="margin:0;color:var(--ph-text-secondary);">来自本地源文件 latency-demo.html</p></body></html>',
                },
                htmlStateV1: {
                  title: '交互原型预览',
                  artifactId: 'proto-339',
                  version: 1,
                  sourcePath: '/Users/hongan/Documents/workspace/prototypes/latency-demo.html',
                },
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
                  const st = window.__mockArtifactFileState;
                  st.invoked.push({ cmd, args });
                  switch (cmd) {
                    case 'get_runtime_info':
                      return {
                        baseUrl: 'http://127.0.0.1:4820',
                        wsUrl: 'ws://127.0.0.1:4820/api/v1/ws',
                        token: 'mock-tok',
                        mcpUrl: 'http://127.0.0.1:4820/mcp',
                      };
                    case 'list_canvases':
                      return [{ id: 'default', name: '默认画布', sortOrder: 0 }];
                    case 'list_canvas_viewports':
                      return {};
                    case 'get_desktop_state':
                      return {
                        settings: {
                          activeCanvasId: 'default',
                          locale: 'zh-CN',
                          themeId: 'obsidian',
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
                    case 'list_notification_rules':
                    case 'list_notification_history':
                    case 'list_acp_routing_history':
                    case 'list_shared_resolvers':
                    case 'list_secret_keys':
                    case 'acp_detect_agents':
                    case 'get_recent_topic_events':
                      return [];
                    case 'list_hitl_cards':
                      return { pendingAsks: [], presentCards: [], pendingAskCount: 0, activePresentCount: 0 };
                    case 'acp_list_sessions':
                      return [
                        {
                          sessionId: 'acp-339-lead',
                          canvasId: 'default',
                          title: '架构分析助手',
                          engine: 'claude',
                          cwd: '/Users/hongan/Documents/workspace',
                          status: 'done',
                          permissionMode: 'ask',
                          x: 40,
                          y: 90,
                          w: 310,
                          h: 220,
                          visible: true,
                          zIndex: 1,
                          timeline: [],
                          createdAt: 1000,
                          updatedAt: 1000,
                        },
                      ];
                    case 'acp_get_drawer_session':
                      return null;
                    case 'acp_default_cwd':
                      return '/Users/hongan/Documents/workspace';
                    case 'list_widgets_with_state':
                      return [
                        {
                          package: st.mdPkgV1,
                          state: { widgetId: 'com.pulsehub.artifact.arch-rfc-339', state: st.mdStateV1, updatedAt: 1000 },
                          layout: { canvasId: 'default', widgetId: 'com.pulsehub.artifact.arch-rfc-339', x: 390, y: 90, w: 430, h: 270, visible: true, zIndex: 2, pinned: false },
                          config: null,
                          allowAiRead: true,
                        },
                        {
                          package: st.htmlPkgV1,
                          state: { widgetId: 'com.pulsehub.artifact.proto-339', state: st.htmlStateV1, updatedAt: 1001 },
                          layout: { canvasId: 'default', widgetId: 'com.pulsehub.artifact.proto-339', x: 390, y: 420, w: 430, h: 270, visible: true, zIndex: 3, pinned: false },
                          config: null,
                          allowAiRead: true,
                        },
                      ];
                    case 'reload_artifact_from_source': {
                      const wid = args?.widgetId;
                      if (wid === 'com.pulsehub.artifact.arch-rfc-339') {
                        if (st.mdDeleted) {
                          return {
                            widgetId: wid,
                            status: 'missing',
                            sourcePath: st.mdPkgV1.manifest.artifact.sourcePath,
                            version: st.mdUpdated ? 2 : 1,
                            error: 'source file not found on disk',
                          };
                        }
                        if (st.mdUpdated) {
                          const updatedPkg = {
                            ...st.mdPkgV1,
                            manifest: {
                              ...st.mdPkgV1.manifest,
                              version: '0.2.0',
                              artifact: {
                                ...st.mdPkgV1.manifest.artifact,
                                version: 2,
                                sourceHash: 'hash-md-v2',
                              },
                            },
                          };
                          const updatedState = {
                            ...st.mdStateV1,
                            blocks: [
                              {
                                type: 'markdown',
                                content: '## v2 热同步完成\\n\\n- 磁盘文件已更新并同步至画布\\n- 版本自动递增为 v2',
                              },
                            ],
                          };
                          return {
                            widgetId: wid,
                            status: 'updated',
                            sourcePath: updatedPkg.manifest.artifact.sourcePath,
                            version: 2,
                            mtimeMs: 1700000002000,
                            hash: 'hash-md-v2',
                            package: updatedPkg,
                            state: updatedState,
                          };
                        }
                        return {
                          widgetId: wid,
                          status: 'unchanged',
                          sourcePath: st.mdPkgV1.manifest.artifact.sourcePath,
                          version: 1,
                        };
                      }
                      if (wid === 'com.pulsehub.artifact.proto-339') {
                        if (st.htmlDeleted) {
                          return {
                            widgetId: wid,
                            status: 'missing',
                            sourcePath: st.htmlPkgV1.manifest.artifact.sourcePath,
                            version: st.htmlUpdated ? 2 : 1,
                            error: 'source file not found on disk',
                          };
                        }
                        if (st.htmlUpdated) {
                          const updatedHtmlPkg = {
                            ...st.htmlPkgV1,
                            manifest: {
                              ...st.htmlPkgV1.manifest,
                              version: '0.2.0',
                              artifact: {
                                ...st.htmlPkgV1.manifest.artifact,
                                version: 2,
                                sourceHash: 'hash-html-v2',
                              },
                            },
                            viewHtml: '<!doctype html><html><body style="font-family:system-ui;margin:0;padding:16px;background:var(--ph-surface);color:var(--ph-text-primary);"><h3 style="margin:0 0 8px;color:var(--ph-success);">HTML 原型 v2（已热更新）</h3><p id="status" style="margin:0;">专注弹窗自动检测源文件变更并刷新</p></body></html>',
                          };
                          const updatedHtmlState = {
                            ...st.htmlStateV1,
                            version: 2,
                          };
                          return {
                            widgetId: wid,
                            status: 'updated',
                            sourcePath: updatedHtmlPkg.manifest.artifact.sourcePath,
                            version: 2,
                            mtimeMs: 1700000002000,
                            hash: 'hash-html-v2',
                            package: updatedHtmlPkg,
                            state: updatedHtmlState,
                          };
                        }
                        return {
                          widgetId: wid,
                          status: 'unchanged',
                          sourcePath: st.htmlPkgV1.manifest.artifact.sourcePath,
                          version: 1,
                        };
                      }
                      return { widgetId: wid, status: 'unchanged', version: 1 };
                    }
                    case 'sync_artifact_sources': {
                      const ids = Array.isArray(args?.widgetIds) ? args.widgetIds : [];
                      const out = [];
                      for (const wid of ids) {
                        out.push(await window.__TAURI_INTERNALS__.invoke('reload_artifact_from_source', { widgetId: wid }));
                      }
                      return out;
                    }
                    case 'reveal_artifact_source_file':
                      return null;
                    case 'export_artifact_file':
                      return {
                        saved: true,
                        cancelled: false,
                        path: '/Users/hongan/Downloads/architecture-rfc.md',
                        filename: 'architecture-rfc.md',
                        sizeBytes: 128,
                      };
                    default:
                      return null;
                  }
                },
              };
              `,
            });

            await page.navigate(baseUrl, { waitAfterLoadMs: 450 });

            // 1. Wait for both file-backed cards to render with concise filename pills
            const initial = await page.waitFor<{
              mdPillText: string;
              mdPillTitle: string;
              htmlPillText: string;
              htmlPillTitle: string;
              mdBodyText: string;
              leaksFullPath: boolean;
            }>(`(() => {
              const mdCard = document.querySelector('[data-widget-id="com.pulsehub.artifact.arch-rfc-339"]');
              const htmlCard = document.querySelector('[data-widget-id="com.pulsehub.artifact.proto-339"]');
              if (!mdCard || !htmlCard) return null;
              const mdPill = mdCard.querySelector('[data-testid="artifact-source-file-pill"]');
              const htmlPill = htmlCard.querySelector('[data-testid="artifact-source-file-pill"]');
              if (!mdPill || !htmlPill) return null;
              const mdBodyText = mdCard.querySelector('.widget-content')?.textContent ?? '';
              if (!mdBodyText.includes('v1 初始版本')) return null;
              const visibleBarText = (mdCard.querySelector('[data-testid="artifact-source-bar"]')?.textContent ?? '') +
                (htmlCard.querySelector('[data-testid="artifact-source-bar"]')?.textContent ?? '');
              return {
                mdPillText: mdPill.textContent?.trim() ?? '',
                mdPillTitle: mdPill.getAttribute('title') ?? '',
                htmlPillText: htmlPill.textContent?.trim() ?? '',
                htmlPillTitle: htmlPill.getAttribute('title') ?? '',
                mdBodyText,
                leaksFullPath: visibleBarText.includes('/Users/hongan'),
              };
            })()`, 12_000);

            expect(initial.mdPillText).toBe('architecture-rfc.md');
            expect(initial.mdPillTitle).toContain('/Users/hongan/Documents/workspace/docs/architecture-rfc.md');
            expect(initial.htmlPillText).toBe('latency-demo.html');
            expect(initial.htmlPillTitle).toContain('/Users/hongan/Documents/workspace/prototypes/latency-demo.html');
            expect(initial.leaksFullPath).toBe(false);

            // Click reveal on MD card -> invokes reveal_artifact_source_file
            await page.evalJson(`(() => {
              const btn = document.querySelector('[data-widget-id="com.pulsehub.artifact.arch-rfc-339"] [data-testid="artifact-source-reveal-btn"]');
              btn?.click();
              return true;
            })()`);
            await sleep(80);
            const revealInvoked = await page.evalJson<boolean>(
              `window.__mockArtifactFileState.invoked.some((x) => x.cmd === 'reveal_artifact_source_file' && x.args?.widgetId === 'com.pulsehub.artifact.arch-rfc-339')`,
            );
            expect(revealInvoked).toBe(true);

            // 2. Simulate disk edit for MD file and click Reload -> card updates to v2 in place!
            await page.evalJson(`(() => {
              window.__mockArtifactFileState.mdUpdated = true;
              const btn = document.querySelector('[data-widget-id="com.pulsehub.artifact.arch-rfc-339"] [data-testid="artifact-source-reload-btn"]');
              btn?.click();
              return true;
            })()`);

            const afterMdReload = await page.waitFor<{
              versionText: string;
              bodyText: string;
            }>(`(() => {
              const mdCard = document.querySelector('[data-widget-id="com.pulsehub.artifact.arch-rfc-339"]');
              const bodyText = mdCard?.querySelector('.widget-content')?.textContent ?? '';
              const versionText = mdCard?.querySelector('[data-testid="artifact-version-pill"]')?.textContent?.trim() ?? '';
              if (!bodyText.includes('v2 热同步完成') || versionText !== 'v2') return null;
              return { versionText, bodyText };
            })()`, 8_000);
            expect(afterMdReload.versionText).toBe('v2');
            expect(afterMdReload.bodyText).toContain('磁盘文件已更新并同步至画布');

            await saveScreenshot(page, 'issue-339-canvas-source-cards.png');

            // 3. Simulate disk edit for HTML file & open ArtifactFocusModal -> auto-syncs to v2!
            await page.evalJson(`(() => {
              window.__mockArtifactFileState.htmlUpdated = true;
              const btn = document.querySelector('[data-widget-id="com.pulsehub.artifact.proto-339"] [data-testid="artifact-focus-btn"]');
              btn?.click();
              return true;
            })()`);

            const focusSynced = await page.waitFor<{
              versionText: string;
              pillText: string;
              hasReveal: boolean;
              hasReload: boolean;
              hasExport: boolean;
              iframeHtml: string;
            }>(`(() => {
              const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
              if (!modal) return null;
              const versionText = modal.querySelector('[data-testid="artifact-focus-version-pill"]')?.textContent?.trim() ?? '';
              const pillText = modal.querySelector('[data-testid="artifact-focus-source-file-pill"]')?.textContent?.trim() ?? '';
              const iframe = modal.querySelector('iframe');
              const iframeHtml = iframe?.getAttribute('srcdoc') ?? '';
              if (versionText !== 'v2' || !iframeHtml.includes('HTML 原型 v2')) return null;
              return {
                versionText,
                pillText,
                hasReveal: Boolean(modal.querySelector('[data-testid="artifact-focus-source-reveal-btn"]')),
                hasReload: Boolean(modal.querySelector('[data-testid="artifact-focus-source-reload-btn"]')),
                hasExport: Boolean(modal.querySelector('[data-testid="artifact-focus-source-export-btn"]')),
                iframeHtml,
              };
            })()`, 8_000);
            expect(focusSynced.versionText).toBe('v2');
            expect(focusSynced.pillText).toBe('latency-demo.html');
            expect(focusSynced.hasReveal).toBe(true);
            expect(focusSynced.hasReload).toBe(true);
            expect(focusSynced.hasExport).toBe(true);

            await sleep(250);
            await saveScreenshot(page, 'issue-339-focus-modal-synced.png');

            // 4. Delete HTML source file on disk and click Reload inside focus modal -> graceful missing banner, cached HTML preserved!
            await page.evalJson(`(() => {
              window.__mockArtifactFileState.htmlDeleted = true;
              const btn = document.querySelector('[data-testid="artifact-focus-source-reload-btn"]');
              btn?.click();
              return true;
            })()`);

            const focusMissing = await page.waitFor<{
              bannerText: string;
              pillMissing: boolean;
              iframeStillHasSnapshot: boolean;
            }>(`(() => {
              const modal = document.querySelector('[data-testid="artifact-focus-modal"]');
              const banner = modal?.querySelector('[data-testid="artifact-focus-source-missing-banner"]');
              const pill = modal?.querySelector('[data-testid="artifact-focus-source-file-pill"]');
              const iframe = modal?.querySelector('iframe');
              if (!banner || !pill) return null;
              return {
                bannerText: banner.textContent?.trim() ?? '',
                pillMissing: pill.getAttribute('data-source-missing') === 'true',
                iframeStillHasSnapshot: (iframe?.getAttribute('srcdoc') ?? '').includes('HTML 原型 v2'),
              };
            })()`, 8_000);

            expect(focusMissing.bannerText).toContain('源文件已移动或不存在（当前展示本地缓存快照）');
            expect(focusMissing.pillMissing).toBe(true);
            expect(focusMissing.iframeStillHasSnapshot).toBe(true);

            await saveScreenshot(page, 'issue-339-missing-source-degraded.png');

            // Close modal and verify missing banner is also shown on the canvas card + 0 FPS idle
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="artifact-focus-close-btn"]')?.click();
              return true;
            })()`);

            const cardMissing = await page.waitFor<boolean>(`Boolean(document.querySelector('[data-widget-id="com.pulsehub.artifact.proto-339"] [data-testid="artifact-source-missing-banner"]'))`, 5_000);
            expect(cardMissing).toBe(true);

            // Verify 0 console/page errors and 0 continuous RAF ticks while idle
            const idleRafCount = await page.evalJson<number>(`new Promise((resolve) => {
              let ticks = 0;
              const origRaf = window.requestAnimationFrame;
              window.requestAnimationFrame = (cb) => { ticks += 1; return origRaf(cb); };
              setTimeout(() => {
                window.requestAnimationFrame = origRaf;
                resolve(ticks);
              }, 260);
            })`);
            expect(idleRafCount).toBeLessThanOrEqual(2);
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 820, deviceScaleFactor: 1 } },
        );
      });
    },
    30_000,
  );
});
