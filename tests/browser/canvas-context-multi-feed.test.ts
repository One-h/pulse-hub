import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import {
  sleep,
  withHeadlessPage,
  withViteTestServer,
  type HeadlessPageSession,
} from '../helpers/headlessChrome';

const EVIDENCE_DIR = resolve(process.cwd(), 'test-results');
const CAPTURE_EVIDENCE = process.env.CAPTURE_ISSUE_455_EVIDENCE !== '0';

async function maybeCaptureScreenshot(
  page: HeadlessPageSession,
  filename: string,
): Promise<void> {
  if (!CAPTURE_EVIDENCE) return;
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  const result = (await page.cdp.send('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
  })) as { data: string };
  const target = resolve(EVIDENCE_DIR, filename);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, Buffer.from(result.data, 'base64'));
}

async function seedMultiFeedWorkspace(page: HeadlessPageSession, theme: 'obsidian' | 'paper' = 'obsidian'): Promise<void> {
  await page.evalJson(`(() => {
    localStorage.clear();
    localStorage.setItem('pulse-hub:desktop-settings-preview', JSON.stringify({
      activeCanvasId: 'default',
      locale: 'zh-CN',
    }));
    localStorage.setItem('pulse-hub:theme-id', ${JSON.stringify(theme)});
    localStorage.setItem('pulse-hub:developer-mode', 'false');
    localStorage.setItem('pulse-hub:minimap-visible', 'false');
    localStorage.setItem(
      'pulse-hub:preview:viewports-by-canvas',
      JSON.stringify({ default: { offsetX: 0, offsetY: 0, scale: 1 } }),
    );
    localStorage.setItem(
      'pulse-hub:preview:canvases',
      JSON.stringify([{ id: 'default', name: '默认画布', sortOrder: 0 }]),
    );
    localStorage.setItem(
      'pulse-hub:preview:ai-read',
      JSON.stringify({
        'com.pulsehub.quick-scratchpad': false,
      }),
    );

    const briefArtifact = {
      manifest: {
        schemaVersion: '1.0',
        id: 'com.pulsehub.artifact.sprint-brief',
        name: '方案简报',
        version: '1.0.0',
        author: 'Pulse Hub',
        renderer: 'schema',
        topics: [],
        defaultSize: { w: 300, h: 160 },
        permissions: { network: [] },
        sources: [],
        actions: [],
        artifact: {
          kind: 'markdown',
          artifactId: 'sprint-brief',
          version: 1,
          liveStatus: 'static',
        },
      },
      logicJs: 'export function toContext(state) { return state; }',
      viewJs: 'export function render() { return false; }',
    };
    const gitStatusPkg = {
      manifest: {
        schemaVersion: '1.0',
        id: 'com.pulsehub.git-status',
        name: 'Git 状态',
        version: '1.0.0',
        author: 'Pulse Hub',
        renderer: 'schema',
        topics: [],
        defaultSize: { w: 300, h: 170 },
        permissions: { network: [] },
        sources: [],
        actions: [],
      },
      logicJs: 'export function toContext(state) { return { title: state.title, badge: state.badge }; }',
      viewJs: 'export function render() { return false; }',
    };
    const privateNotePkg = {
      manifest: {
        schemaVersion: '1.0',
        id: 'com.pulsehub.quick-scratchpad',
        name: '私密便签',
        version: '1.0.0',
        author: 'Pulse Hub',
        renderer: 'schema',
        topics: [],
        defaultSize: { w: 300, h: 165 },
        permissions: { network: [] },
        sources: [],
        actions: [],
        allowAiRead: false,
      },
      logicJs: 'export function toContext(state) { return state; }',
      viewJs: 'export function render() { return false; }',
    };
    localStorage.setItem(
      'pulse-hub:preview:custom-widgets',
      JSON.stringify([briefArtifact, gitStatusPkg, privateNotePkg]),
    );
    localStorage.setItem(
      'pulse-hub:preview:states',
      JSON.stringify({
        'com.pulsehub.artifact.sprint-brief': {
          title: '方案简报',
          blocks: [
            {
              type: 'markdown',
              content: '### 多卡上下文投喂方案\\n- 支持分区头部一键交给助手\\n- 输入框 @ 补全与多标签引用',
            },
          ],
        },
        'com.pulsehub.git-status': {
          title: 'pulse-hub',
          subtitle: 'feat/issue-455 · ↑1 ↓0',
          badge: '3 mod',
          blocks: [
            {
              type: 'kpi',
              items: [
                { label: '分支', value: 'issue-455' },
                { label: '改动文件', value: '3' },
              ],
            },
          ],
        },
        'com.pulsehub.quick-scratchpad': {
          title: '私密草稿',
          blocks: [
            {
              type: 'markdown',
              content: '仅本地可见的私人备忘，未开启 AI 读取权限。',
            },
          ],
        },
      }),
    );

    localStorage.setItem(
      'pulse-hub:preview:layouts-by-canvas',
      JSON.stringify({
        default: [
          {
            canvasId: 'default',
            widgetId: 'com.pulsehub.git-status',
            x: 80,
            y: 120,
            w: 300,
            h: 170,
            visible: true,
            zIndex: 1,
            pinned: false,
          },
          {
            canvasId: 'default',
            widgetId: 'com.pulsehub.artifact.sprint-brief',
            x: 410,
            y: 120,
            w: 300,
            h: 170,
            visible: true,
            zIndex: 2,
            pinned: false,
          },
          {
            canvasId: 'default',
            widgetId: 'com.pulsehub.quick-scratchpad',
            x: 80,
            y: 350,
            w: 300,
            h: 165,
            visible: true,
            zIndex: 3,
            pinned: false,
          },
          {
            canvasId: 'default',
            widgetId: 'com.pulsehub.pulse-radar',
            x: 780,
            y: 120,
            w: 280,
            h: 165,
            visible: true,
            zIndex: 4,
            pinned: false,
          },
        ],
      }),
    );

    localStorage.setItem(
      'pulse-hub:preview:zones-by-canvas',
      JSON.stringify({
        default: [
          {
            id: 'zone-dev-sprint',
            canvasId: 'default',
            title: '研发冲刺区',
            color: 'teal',
            x: 52,
            y: 66,
            w: 686,
            h: 500,
            zIndex: 1,
            collapsed: false,
            updatedAt: Date.now(),
          },
        ],
      }),
    );

    const now = Date.now();
    localStorage.setItem(
      'pulse-hub:preview:acp-sessions',
      JSON.stringify([
        {
          sessionId: 'acp-card-1',
          canvasId: 'default',
          title: '评审助手',
          engine: 'claude',
          cwd: '~/workspace/pulse-hub',
          x: 780,
          y: 330,
          w: 390,
          h: 270,
          visible: true,
          zIndex: 5,
          pinned: false,
          status: 'idle',
          permissionMode: 'ask',
          timeline: [
            {
              id: 't1',
              seq: 1,
              kind: 'assistant',
              text: '随时可以把左侧分区或卡片 @ 我进行分析。',
              ts: now - 1500,
            },
          ],
          archivedAt: null,
          createdAt: now - 10000,
          updatedAt: now - 1500,
        },
      ]),
    );
    return true;
  })()`);
}

async function setTextareaValue(
  page: HeadlessPageSession,
  selector: string,
  value: string,
): Promise<void> {
  await page.evalJson(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('missing textarea: ' + ${JSON.stringify(selector)});
    el.focus();
    const proto = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
    proto.set.call(el, ${JSON.stringify(value)});
    el.setSelectionRange(${value.length}, ${value.length});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
}

describe('Browser: Canvas context multi-feed (Issue #455)', () => {
  browserIt('handles Zone feed-to-agent, @mentions with allowAiRead guard, drag-drop coexistence, and single-card remix', async () => {
    await withViteTestServer(async (baseUrl) => {
      await withHeadlessPage(
        async (page) => {
          await page.navigate(baseUrl);
          await seedMultiFeedWorkspace(page, 'obsidian');
          await page.reload();

          await page.waitFor(
            `Boolean(document.querySelector('[data-testid="zone-feed-agent-btn"]')) && Boolean(document.querySelector('[data-session-id="acp-card-1"]'))`,
            15_000,
          );
          await sleep(400);

          // 1. Click Zone header "交给助手" and inspect target menu
          await page.evalJson(`(() => {
            document.querySelector('[data-testid="zone-feed-agent-btn"]').click();
            return true;
          })()`);
          await page.waitFor(
            `Boolean(document.querySelector('[data-testid="zone-feed-agent-menu"]'))`,
            5_000,
          );
          const menuText = await page.evalJson<string>(
            `document.querySelector('[data-testid="zone-feed-agent-menu"]').textContent`,
          );
          expect(menuText).toContain('研发冲刺区');
          expect(menuText).toContain('可读取 2 张');
          expect(menuText).toContain('跳过 1 张');
          await maybeCaptureScreenshot(page, 'issue-455-obsidian-zone-menu.png');

          // 2. Choose AI Assistant Panel (AcpDrawer) -> 2 readable chips mounted + blocked notice shown
          await page.evalJson(`(() => {
            document.querySelector('[data-testid="zone-feed-target-drawer"]').click();
            return true;
          })()`);
          await page.waitFor(
            `document.querySelectorAll('.acp-drawer [data-testid="acp-context-chip"]').length === 2`,
            5_000,
          );
          const drawerChipsText = await page.evalJson<string[]>(
            `Array.from(document.querySelectorAll('.acp-drawer [data-testid="acp-context-chip"]')).map(el => el.getAttribute('data-chip-id'))`,
          );
          expect(drawerChipsText).toContain('com.pulsehub.git-status');
          expect(drawerChipsText).toContain('com.pulsehub.artifact.sprint-brief');
          expect(drawerChipsText).not.toContain('com.pulsehub.quick-scratchpad');

          const skippedNotice = await page.evalJson<string>(
            `document.querySelector('.acp-drawer [data-testid="acp-context-skipped-notice"]')?.textContent ?? ''`,
          );
          expect(skippedNotice).toContain('已跳过 1 张');
          await sleep(200);
          await maybeCaptureScreenshot(page, 'issue-455-obsidian-zone-feed-drawer.png');

          // 3. Type '@' in AcpDrawer composer to open mention autocomplete, fuzzy filter 'pr', press Enter to add Pulse Radar
          await setTextareaValue(page, '.acp-drawer textarea.acp-composer-input', '请汇总 @pr');
          await page.waitFor(
            `Boolean(document.querySelector('[data-testid="acp-mention-menu"][data-mention-session="acp-drawer"]'))`,
            5_000,
          );
          const prOptions = await page.evalJson<string[]>(
            `Array.from(document.querySelectorAll('[data-testid="acp-mention-menu"][data-mention-session="acp-drawer"] [data-testid="acp-mention-option"]')).map(el => el.getAttribute('data-mention-id'))`,
          );
          expect(prOptions).toEqual(['com.pulsehub.pulse-radar']);
          await sleep(150);
          await maybeCaptureScreenshot(page, 'issue-455-obsidian-mention-menu.png');

          await page.evalJson(`(() => {
            const ta = document.querySelector('.acp-drawer textarea.acp-composer-input');
            ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
            return true;
          })()`);
          await page.waitFor(
            `document.querySelectorAll('.acp-drawer [data-testid="acp-context-chip"]').length === 3`,
            5_000,
          );

          // Remove 1 chip individually via ×
          await page.evalJson(`(() => {
            document.querySelector('.acp-drawer [data-chip-id="com.pulsehub.git-status"] [data-testid="acp-context-chip-remove"]').click();
            return true;
          })()`);
          await page.waitFor(
            `document.querySelectorAll('.acp-drawer [data-testid="acp-context-chip"]').length === 2`,
            5_000,
          );

          // Attempt to select blocked card via @ -> must NOT attach, must show warning
          await setTextareaValue(page, '.acp-drawer textarea.acp-composer-input', '看下 @');
          await page.waitFor(
            `Boolean(document.querySelector('[data-testid="acp-mention-menu"][data-mention-session="acp-drawer"] [data-mention-id="com.pulsehub.quick-scratchpad"]'))`,
            5_000,
          );
          await page.evalJson(`(() => {
            document.querySelector('[data-testid="acp-mention-menu"][data-mention-session="acp-drawer"] [data-mention-id="com.pulsehub.quick-scratchpad"]').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
            return true;
          })()`);
          await page.waitFor(
            `Boolean(document.querySelector('.acp-drawer [data-testid="acp-context-notice"]'))`,
            5_000,
          );
          const remainingCount = await page.evalJson<number>(
            `document.querySelectorAll('.acp-drawer [data-testid="acp-context-chip"]').length`,
          );
          expect(remainingCount).toBe(2);

          // Close drawer to test AcpSessionCard & single-card remix
          await page.evalJson(`(() => {
            document.querySelector('.acp-drawer .drawer-header .icon-btn:last-child').click();
            return true;
          })()`);
          await sleep(150);

          // 4. Test single-card "✦ AI" ("用 AI 调整") backwards compatibility
          await page.evalJson(`(() => {
            const btn = document.querySelector('[data-widget-id="com.pulsehub.pulse-radar"] .mini-btn-agent');
            if (!btn) throw new Error('missing remix btn');
            btn.click();
            return true;
          })()`);
          await page.waitFor(
            `Boolean(document.querySelector('.acp-drawer [data-testid="acp-target-banner"]'))`,
            5_000,
          );
          await page.evalJson(`(() => {
            document.querySelector('.acp-drawer .drawer-header .icon-btn:last-child').click();
            return true;
          })()`);
          await sleep(150);

          // 5. Switch to Light Paper theme via real reload and verify AcpSessionCard @zone mention + drag-drop coexistence
          await seedMultiFeedWorkspace(page, 'paper');
          await page.reload();
          await page.waitFor(
            `Boolean(document.querySelector('[data-session-id="acp-card-1"]')) && document.documentElement.getAttribute('data-theme') === 'paper'`,
            15_000,
          );
          await sleep(300);

          await setTextareaValue(
            page,
            '[data-session-id="acp-card-1"] textarea.acp-composer-input',
            '@',
          );
          await page.waitFor(
            `Boolean(document.querySelector('[data-testid="acp-mention-menu"][data-mention-session="acp-card-1"]'))`,
            5_000,
          );
          await page.evalJson(`(() => {
            document.querySelector('[data-testid="acp-mention-menu"][data-mention-session="acp-card-1"] [data-mention-id="zone-dev-sprint"]').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
            return true;
          })()`);
          await page.waitFor(
            `Boolean(document.querySelector('[data-session-id="acp-card-1"] [data-chip-kind="zone"]'))`,
            5_000,
          );

          // Simulate context drag-drop onto AcpSessionCard
          await page.evalJson(`(() => {
            const target = document.querySelector('[data-acp-drop-session="acp-card-1"]');
            const dt = new DataTransfer();
            dt.setData('application/x-pulse-hub-context-ref', JSON.stringify({ kind: 'widget', id: 'com.pulsehub.pulse-radar' }));
            target.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
            target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
            return true;
          })()`);
          await page.waitFor(
            `document.querySelectorAll('[data-session-id="acp-card-1"] [data-testid="acp-context-chip"]').length === 2`,
            5_000,
          );

          // Re-open mention popup for light Paper visual screenshot (verifies zero clipping on card!)
          await setTextareaValue(
            page,
            '[data-session-id="acp-card-1"] textarea.acp-composer-input',
            '汇总 @',
          );
          await page.waitFor(
            `Boolean(document.querySelector('[data-testid="acp-mention-menu"][data-mention-session="acp-card-1"]'))`,
            5_000,
          );
          const mentionRect = await page.evalJson<{ height: number; optionCount: number }>(
            `(() => {
              const menu = document.querySelector('[data-testid="acp-mention-menu"][data-mention-session="acp-card-1"]');
              const r = menu.getBoundingClientRect();
              return { height: r.height, optionCount: menu.querySelectorAll('[data-testid="acp-mention-option"]').length };
            })()`,
          );
          expect(mentionRect.optionCount).toBe(5);
          expect(mentionRect.height).toBeGreaterThan(150);
          await sleep(200);
          await maybeCaptureScreenshot(page, 'issue-455-paper-session-card-mention.png');

          // Close mention menu via Escape and verify file drag overlay still works without interference
          await page.evalJson(`(() => {
            const ta = document.querySelector('[data-session-id="acp-card-1"] textarea.acp-composer-input');
            ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
            const target = document.querySelector('[data-acp-drop-session="acp-card-1"]');
            const dt = new DataTransfer();
            dt.items.add(new File(['hello'], 'notes.txt', { type: 'text/plain' }));
            target.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
            return true;
          })()`);
          await page.waitFor(
            `Boolean(document.querySelector('[data-session-id="acp-card-1"] [data-testid="acp-drop-overlay"]'))`,
            5_000,
          );
          await page.evalJson(`(() => {
            const target = document.querySelector('[data-acp-drop-session="acp-card-1"]');
            const dt = new DataTransfer();
            dt.items.add(new File(['hello'], 'notes.txt', { type: 'text/plain' }));
            target.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true, dataTransfer: dt }));
            return true;
          })()`);

          expect(page.errors).toEqual([]);
        },
        { viewport: { width: 1440, height: 900, deviceScaleFactor: 2 } },
      );
    });
  });
});
