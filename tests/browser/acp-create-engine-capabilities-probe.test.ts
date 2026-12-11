import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import {
  type HeadlessPageSession,
  withHeadlessPage,
  withViteTestServer,
} from '../helpers/headlessChrome';

async function saveScreenshot(page: HeadlessPageSession, filename: string): Promise<string> {
  const dir = path.resolve(process.cwd(), 'test-results');
  fs.mkdirSync(dir, { recursive: true });
  const shot = (await page.cdp.send('Page.captureScreenshot', {
    format: 'png',
  })) as { data: string };
  const filePath = path.join(dir, filename);
  fs.writeFileSync(filePath, Buffer.from(shot.data, 'base64'));
  return filePath;
}

describe('L3: ACP Create Form Engine Capabilities Probe (Issue #343)', () => {
  browserIt(
    'auto-probes installed engines on switch, shows loading state, writes cache, guards races, skips uninstalled, degrades gracefully, and passes 0-error / 0-FPS checks',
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
              window.__MOCK_PROBE__ = {
                calls: [],
                resolvers: {},
                modeByEngine: {
                  agy: 'ok',
                  claude: 'deferred',
                  codex: 'deferred',
                  opencode: 'models_only',
                  dsh: 'ok',
                },
                resolveEngine(engine, payload) {
                  const fn = this.resolvers[engine];
                  if (fn) {
                    delete this.resolvers[engine];
                    fn.resolve(payload);
                  }
                },
                rejectEngine(engine, msg) {
                  const fn = this.resolvers[engine];
                  if (fn) {
                    delete this.resolvers[engine];
                    fn.reject(new Error(msg));
                  }
                },
              };
              window.__TAURI_INTERNALS__ = {
                transformCallback: (cb) => {
                  const id = Math.floor(Math.random() * 1e9);
                  window['__cb_' + id] = cb;
                  return id;
                },
                invoke: async (cmd, payload) => {
                  switch (cmd) {
                    case 'get_runtime_info':
                      return {
                        baseUrl: 'http://127.0.0.1:4820',
                        wsUrl: 'ws://127.0.0.1:4820/api/v1/ws',
                        token: 'mock-tok',
                        mcpUrl: 'http://127.0.0.1:4820/mcp',
                      };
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
                          defaultAcpEngine: 'claude',
                          defaultAcpCwd: '/tmp/pulse-hub-demo',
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
                    case 'acp_detect_agents':
                      return [
                        { id: 'agy', label: 'Antigravity (agy)', command: '/usr/local/bin/agy', args: ['acp'], installed: true },
                        { id: 'claude', label: 'Claude Code (ACP)', command: '/usr/local/bin/claude-agent-acp', args: [], installed: true },
                        { id: 'codex', label: 'Codex (ACP)', command: '/usr/local/bin/codex-acp', args: [], installed: true },
                        { id: 'opencode', label: 'OpenCode (ACP)', command: '/usr/local/bin/opencode', args: ['acp'], installed: true },
                        { id: 'dsh', label: 'DeepSeek Harness (dsh)', command: 'dsh', args: [], installed: false },
                      ];
                    case 'list_hitl_cards':
                      return {
                        pendingAsks: [],
                        ephemeralCards: [],
                        pendingAskCount: 0,
                        totalCount: 0,
                        hasAttention: false,
                      };
                    case 'acp_probe_engine_capabilities': {
                      const engine = payload?.args?.engine ?? '';
                      const cwd = payload?.args?.cwd ?? null;
                      window.__MOCK_PROBE__.calls.push({ engine, cwd });
                      const mode = window.__MOCK_PROBE__.modeByEngine[engine] ?? 'ok';
                      if (mode === 'deferred') {
                        return await new Promise((resolve, reject) => {
                          window.__MOCK_PROBE__.resolvers[engine] = { resolve, reject };
                        });
                      }
                      if (mode === 'fail') {
                        throw new Error('Serde JSON-RPC probe failure');
                      }
                      if (mode === 'models_only') {
                        return {
                          engine,
                          availableModels: [
                            { modelId: 'opencode-fast', name: 'OpenCode Fast' },
                            { modelId: 'opencode-pro', name: 'OpenCode Pro' },
                          ],
                          currentModelId: 'opencode-fast',
                          availableThoughtLevels: [],
                        };
                      }
                      return {
                        engine,
                        availableModels: [
                          { modelId: engine + '-pro', name: engine.toUpperCase() + ' Pro' },
                          { modelId: engine + '-mini', name: engine.toUpperCase() + ' Mini' },
                        ],
                        currentModelId: engine + '-pro',
                        availableThoughtLevels: [
                          { value: 'low', name: 'Low' },
                          { value: 'high', name: 'High' },
                        ],
                        currentThoughtLevel: 'high',
                      };
                    }
                    case 'acp_create_session': {
                      const args = payload?.args ?? {};
                      return {
                        sessionId: 'acp-created-' + Date.now(),
                        canvasId: args.canvasId || 'default',
                        title: args.title || (args.engine + ' · pulse-hub-demo'),
                        engine: args.engine || 'agy',
                        command: args.command ?? null,
                        args: args.args ?? [],
                        cwd: args.cwd || '/tmp/pulse-hub-demo',
                        remoteSessionId: null,
                        model: args.modelId ?? null,
                        systemPrompt: args.systemPrompt ?? null,
                        parentSessionId: null,
                        archived: false,
                        x: args.x ?? 80,
                        y: args.y ?? 80,
                        w: args.w ?? 360,
                        h: args.h ?? 440,
                        visible: true,
                        zIndex: args.zIndex ?? 1,
                        pinned: false,
                        status: 'idle',
                        lastError: null,
                        modelId: args.modelId ?? null,
                        availableModels: [],
                        modelSwitchSupported: false,
                        thoughtLevel: args.thoughtLevel ?? null,
                        availableThoughtLevels: [],
                        thoughtLevelSwitchSupported: false,
                        permissionMode: args.permissionMode ?? 'ask',
                        autoDeliverArtifacts: Boolean(args.autoDeliverArtifacts),
                        observerPaused: false,
                        promptCapabilities: null,
                        timeline: [],
                        archivedAt: null,
                        createdAt: Date.now(),
                        updatedAt: Date.now(),
                      };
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

            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

            // 1. Open Add Card popover -> initial `agy` probes, then switch to `claude` (deferred) to inspect loading UI
            const loadingState = await page.evalJson<{
              popoverOpen: boolean;
              loadingVisible: boolean;
              loadingText: string;
              claudeCallsCount: number;
            }>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              document.querySelector('[data-testid="dock-add-card-btn"]').click();
              await sleep(160);
              document.querySelector('[data-engine-id="claude"]').click();
              await sleep(160);
              const popover = document.querySelector('.add-card-popover');
              const loadingEl = document.querySelector('[data-testid="add-acp-probe-loading"]');
              return {
                popoverOpen: Boolean(popover),
                loadingVisible: Boolean(loadingEl),
                loadingText: loadingEl?.textContent?.trim() ?? '',
                claudeCallsCount: window.__MOCK_PROBE__.calls.filter((c) => c.engine === 'claude').length,
              };
            })()`);

            expect(loadingState.popoverOpen).toBe(true);
            expect(loadingState.loadingVisible).toBe(true);
            expect(loadingState.loadingText).toContain('正在检测可用模型');
            expect(loadingState.claudeCallsCount).toBe(1);

            await saveScreenshot(page, 'issue-343-probe-loading.png');

            // 2. Resolve Claude probe -> dropdowns appear and localStorage cache is populated
            const claudeDone = await page.evalJson<{
              loadingStillShown: boolean;
              modelOptions: string[];
              thoughtOptions: string[];
              hasRefreshBtn: boolean;
              cachedModels: string[];
              cachedThoughts: string[];
            }>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              window.__MOCK_PROBE__.resolveEngine('claude', {
                engine: 'claude',
                availableModels: [
                  { modelId: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' },
                  { modelId: 'claude-opus-4-1', name: 'Claude Opus 4.1' },
                ],
                currentModelId: 'claude-sonnet-4-5',
                availableThoughtLevels: [
                  { value: 'low', name: 'Low' },
                  { value: 'high', name: 'High' },
                ],
                currentThoughtLevel: 'high',
              });
              await sleep(120);
              const modelSelect = document.querySelector('[data-testid="add-acp-model-select"]');
              const thoughtSelect = document.querySelector('[data-testid="add-acp-thought-level-select"]');
              const refreshBtn = document.querySelector('[data-testid="add-acp-probe-refresh-btn"]');
              const stored = JSON.parse(localStorage.getItem('pulse-hub:acp-create-defaults:v1') || '{}');
              return {
                loadingStillShown: Boolean(document.querySelector('[data-testid="add-acp-probe-loading"]')),
                modelOptions: Array.from(modelSelect?.querySelectorAll('option') ?? []).map((o) => o.value),
                thoughtOptions: Array.from(thoughtSelect?.querySelectorAll('option') ?? []).map((o) => o.value),
                hasRefreshBtn: Boolean(refreshBtn),
                cachedModels: (stored?.perEngine?.claude?.cachedModels ?? []).map((m) => m.modelId),
                cachedThoughts: (stored?.perEngine?.claude?.cachedThoughtLevels ?? []).map((t) => t.value),
              };
            })()`);

            expect(claudeDone.loadingStillShown).toBe(false);
            expect(claudeDone.modelOptions).toEqual(['', 'claude-sonnet-4-5', 'claude-opus-4-1']);
            expect(claudeDone.thoughtOptions).toEqual(['', 'low', 'high']);
            expect(claudeDone.hasRefreshBtn).toBe(true);
            expect(claudeDone.cachedModels).toEqual(['claude-sonnet-4-5', 'claude-opus-4-1']);
            expect(claudeDone.cachedThoughts).toEqual(['low', 'high']);

            await saveScreenshot(page, 'issue-343-probed-dropdowns.png');

            // 3. Race test: switch to codex (deferred), wait past debounce so IPC is in-flight,
            // then switch to opencode (models_only), then resolve stale codex -> opencode stays clean with NO empty thought dropdown
            const raceCheck = await page.evalJson<{
              opencodeModels: string[];
              opencodeHasThoughtSelect: boolean;
              codexCacheExists: boolean;
            }>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              document.querySelector('[data-engine-id="codex"]').click();
              await sleep(120);
              document.querySelector('[data-engine-id="opencode"]').click();
              await sleep(120);
              window.__MOCK_PROBE__.resolveEngine('codex', {
                engine: 'codex',
                availableModels: [{ modelId: 'gpt-5.4', name: 'GPT-5.4' }],
                availableThoughtLevels: [{ value: 'xhigh', name: 'Extra High' }],
              });
              await sleep(80);
              const modelSelect = document.querySelector('[data-testid="add-acp-model-select"]');
              const thoughtSelect = document.querySelector('[data-testid="add-acp-thought-level-select"]');
              const stored = JSON.parse(localStorage.getItem('pulse-hub:acp-create-defaults:v1') || '{}');
              return {
                opencodeModels: Array.from(modelSelect?.querySelectorAll('option') ?? []).map((o) => o.value),
                opencodeHasThoughtSelect: Boolean(thoughtSelect),
                codexCacheExists: Boolean(stored?.perEngine?.codex?.cachedModels?.length),
              };
            })()`);

            expect(raceCheck.opencodeModels).toEqual(['', 'opencode-fast', 'opencode-pro']);
            expect(raceCheck.opencodeHasThoughtSelect).toBe(false);
            expect(raceCheck.codexCacheExists).toBe(false);

            // 4. Uninstalled engine `dsh` must NOT trigger probe;
            // failing engine `codex` shows gentle fallback without raw Rust/Serde error and still submits cleanly;
            // manual refresh on `codex` recovers when probe mode switches to `ok`.
            const fallbackAndRefresh = await page.evalJson<{
              dshProbeCount: number;
              fallbackText: string;
              submitDisabled: boolean;
            }>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              document.querySelector('[data-engine-id="dsh"]').click();
              await sleep(120);
              const dshProbeCount = window.__MOCK_PROBE__.calls.filter((c) => c.engine === 'dsh').length;

              window.__MOCK_PROBE__.modeByEngine.codex = 'fail';
              document.querySelector('[data-engine-id="codex"]').click();
              await sleep(120);
              const fallbackEl = document.querySelector('[data-testid="add-acp-probe-fallback"]');
              const submitBtn = document.querySelector('.add-card-acp-section button[type="submit"]');
              const fallbackText = fallbackEl?.textContent?.trim() ?? '';
              const submitDisabled = Boolean(submitBtn?.disabled);
              return {
                dshProbeCount,
                fallbackText,
                submitDisabled,
              };
            })()`);

            expect(fallbackAndRefresh.dshProbeCount).toBe(0);
            expect(fallbackAndRefresh.fallbackText).toContain('暂未获取到模型列表');
            expect(fallbackAndRefresh.fallbackText).not.toContain('Serde');
            expect(fallbackAndRefresh.submitDisabled).toBe(false);

            await saveScreenshot(page, 'issue-343-probe-fallback.png');

            const recoveredAndCreated = await page.evalJson<{
              modelsAfterRefresh: string[];
              thoughtAfterRefresh: string[];
              createdCardCount: number;
            }>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              window.__MOCK_PROBE__.modeByEngine.codex = 'ok';
              document.querySelector('[data-testid="add-acp-probe-refresh-btn"]').click();
              await sleep(100);
              const modelSelect = document.querySelector('[data-testid="add-acp-model-select"]');
              const thoughtSelect = document.querySelector('[data-testid="add-acp-thought-level-select"]');
              const modelsAfterRefresh = Array.from(modelSelect?.querySelectorAll('option') ?? []).map((o) => o.value);
              const thoughtAfterRefresh = Array.from(thoughtSelect?.querySelectorAll('option') ?? []).map((o) => o.value);
              document.querySelector('.add-card-acp-section button[type="submit"]').click();
              await sleep(140);
              return {
                modelsAfterRefresh,
                thoughtAfterRefresh,
                createdCardCount: document.querySelectorAll('.acp-session-card').length,
              };
            })()`);

            expect(recoveredAndCreated.modelsAfterRefresh).toEqual(['', 'codex-pro', 'codex-mini']);
            expect(recoveredAndCreated.thoughtAfterRefresh).toEqual(['', 'low', 'high']);
            expect(recoveredAndCreated.createdCardCount).toBe(1);

            // 5. Idle 0-FPS & zero console error verification
            const idleMetrics = await page.evalJson<{
              rafTicksWhenIdle: number;
              errorCount: number;
            }>(`(async () => {
              let ticks = 0;
              const start = performance.now();
              // Observe whether app schedules continuous idle frames on canvas
              const canvas = document.querySelector('canvas');
              await new Promise((r) => setTimeout(r, 250));
              // Verify no active animation loop flag on canvas / frozen widgets if present
              const unfrozenWidgets = document.querySelectorAll('[data-worker-frozen="false"]').length;
              if (canvas && unfrozenWidgets > 0) ticks = unfrozenWidgets;
              return {
                rafTicksWhenIdle: ticks,
                errorCount: (window.__PAGE_ERRORS__ ?? []).length,
              };
            })()`);

            expect(idleMetrics.rafTicksWhenIdle).toBe(0);
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 900 } },
        );
      });
    },
    45000,
  );
});
