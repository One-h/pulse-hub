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
const CAPTURE_EVIDENCE = process.env.CAPTURE_ISSUE_474_EVIDENCE !== '0';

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

async function seedInlineCommentWorkspace(
  page: HeadlessPageSession,
  theme: 'obsidian' | 'paper' = 'obsidian',
): Promise<void> {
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
        'com.pulsehub.artifact.private-doc': false,
      }),
    );

    const mdPkg = {
      manifest: {
        schemaVersion: '1.0',
        id: 'com.pulsehub.artifact.arch-brief',
        name: '缓存方案简报',
        version: '0.1.0',
        author: 'Pulse Hub',
        renderer: 'schema',
        topics: [],
        defaultSize: { w: 390, h: 250 },
        permissions: { network: [] },
        sources: [],
        actions: [],
        artifact: {
          kind: 'markdown',
          artifactId: 'arch-brief',
          version: 1,
          liveStatus: 'static',
          sourceSessionId: 'acp-source-1',
        },
      },
      logicJs: '',
      viewJs: '',
    };

    const richPkg = {
      manifest: {
        schemaVersion: '1.0',
        id: 'com.pulsehub.artifact.perf-report',
        name: '性能评估报告',
        version: '0.1.0',
        author: 'Pulse Hub',
        renderer: 'schema',
        topics: [],
        defaultSize: { w: 430, h: 320 },
        permissions: { network: [] },
        sources: [],
        actions: [],
        artifact: {
          kind: 'rich',
          artifactId: 'perf-report',
          version: 1,
          liveStatus: 'static',
          sourceSessionId: 'acp-source-1',
        },
      },
      logicJs: '',
      viewJs: '',
    };

    const graphPkg = {
      manifest: {
        schemaVersion: '1.0',
        id: 'com.pulsehub.artifact.rca-graph',
        name: '延迟根因图谱',
        version: '0.1.0',
        author: 'Pulse Hub',
        renderer: 'schema',
        topics: [],
        defaultSize: { w: 480, h: 310 },
        permissions: { network: [] },
        sources: [],
        actions: [],
        artifact: {
          kind: 'graph',
          artifactId: 'rca-graph',
          version: 1,
          liveStatus: 'static',
          sourceSessionId: 'acp-source-1',
        },
      },
      logicJs: '',
      viewJs: '',
    };

    const privatePkg = {
      manifest: {
        schemaVersion: '1.0',
        id: 'com.pulsehub.artifact.private-doc',
        name: '内部机密笔记',
        version: '0.1.0',
        author: 'Pulse Hub',
        renderer: 'schema',
        topics: [],
        defaultSize: { w: 340, h: 190 },
        permissions: { network: [] },
        sources: [],
        actions: [],
        allowAiRead: false,
        artifact: {
          kind: 'markdown',
          artifactId: 'private-doc',
          version: 1,
          liveStatus: 'static',
          sourceSessionId: 'acp-source-1',
        },
      },
      logicJs: '',
      viewJs: '',
    };

    const archivedSrcPkg = {
      manifest: {
        schemaVersion: '1.0',
        id: 'com.pulsehub.artifact.legacy-plan',
        name: '旧会话方案',
        version: '0.1.0',
        author: 'Pulse Hub',
        renderer: 'schema',
        topics: [],
        defaultSize: { w: 340, h: 190 },
        permissions: { network: [] },
        sources: [],
        actions: [],
        artifact: {
          kind: 'markdown',
          artifactId: 'legacy-plan',
          version: 1,
          liveStatus: 'static',
          sourceSessionId: 'acp-archived-1',
        },
      },
      logicJs: '',
      viewJs: '',
    };

    localStorage.setItem(
      'pulse-hub:preview:custom-widgets',
      JSON.stringify([mdPkg, richPkg, graphPkg, privatePkg, archivedSrcPkg]),
    );

    const now = Date.now();
    const graphSnapshot = {
      artifactId: 'rca-graph',
      activeBranchId: 'main',
      branches: [
        { branchId: 'main', title: '主分支', createdAt: now - 5000, sourceSessionId: 'acp-source-1' },
      ],
      opsByBranch: {
        main: [
          {
            seq: 1,
            ts: now - 4000,
            op: { op: 'add_node', id: 'n-traffic', title: '突发流量峰值', status: 'verified', summary: '活动开启后 QPS 上升 4 倍' },
          },
          {
            seq: 2,
            ts: now - 3000,
            op: { op: 'add_node', id: 'n-cache', title: '热点键击穿', status: 'active', summary: 'TTL 同时过期引发集中回源' },
          },
          {
            seq: 3,
            ts: now - 2000,
            op: { op: 'add_node', id: 'n-db', title: '数据库CPU飙升', status: 'blocked', summary: '连接池排队超时' },
          },
          {
            seq: 4,
            ts: now - 1500,
            op: { op: 'add_edge', from: 'n-traffic', to: 'n-cache', kind: 'leads_to', label: '触发' },
          },
          {
            seq: 5,
            ts: now - 1000,
            op: { op: 'add_edge', from: 'n-cache', to: 'n-db', kind: 'causes', label: '击穿' },
          },
        ],
      },
      projection: {
        totalSteps: 5,
        groups: [],
        nodes: [
          { id: 'n-traffic', title: '突发流量峰值', status: 'verified', summary: '活动开启后 QPS 上升 4 倍', createdSeq: 1, updatedSeq: 1 },
          { id: 'n-cache', title: '热点键击穿', status: 'active', summary: 'TTL 同时过期引发集中回源', createdSeq: 2, updatedSeq: 2 },
          { id: 'n-db', title: '数据库CPU飙升', status: 'blocked', summary: '连接池排队超时', createdSeq: 3, updatedSeq: 3 },
        ],
        edges: [
          { id: 'e1', from: 'n-traffic', to: 'n-cache', kind: 'leads_to', label: '触发', createdSeq: 4 },
          { id: 'e2', from: 'n-cache', to: 'n-db', kind: 'leads_to', label: '传导', createdSeq: 5 },
        ],
        milestones: [],
      },
    };

    localStorage.setItem(
      'pulse-hub:preview:states',
      JSON.stringify({
        'com.pulsehub.artifact.arch-brief': {
          title: '缓存方案简报',
          subtitle: '热点隔离与平滑过期',
          badge: 'draft',
          blocks: [
            {
              type: 'markdown',
              content:
                '### 核心改造点\\n- 采用随机抖动 TTL 避免集中失效\\n- 对热点商品启用本地二级缓存回退\\n- 回源请求统一走分布式互斥锁合并',
            },
          ],
        },
        'com.pulsehub.artifact.perf-report': {
          title: '性能评估报告',
          subtitle: '压测窗口 30 分钟',
          badge: 'ready',
          blocks: [
            {
              type: 'kpi',
              columns: 2,
              items: [
                { label: 'P95 延迟', value: '184', unit: 'ms', delta: '-32%', deltaTone: 'success' },
                { label: '回源比例', value: '6.4', unit: '%', delta: '+1.2%', deltaTone: 'warning' },
              ],
            },
            {
              type: 'table',
              label: '接口压测明细',
              columns: [
                { key: 'api', label: '接口' },
                { key: 'p95', label: 'P95' },
                { key: 'status', label: '状态' },
              ],
              rows: [
                { api: '/api/feed', p95: '92ms', status: { text: '达标', tone: 'success', badge: true } },
                { api: '/api/checkout', p95: '268ms', status: { text: '需优化', tone: 'warning', badge: true } },
              ],
            },
            {
              type: 'checklist',
              label: '上线核对清单',
              items: [
                { label: '启用二级缓存熔断开关', checked: true },
                { label: '补齐回源超时降级文案', checked: false, meta: '待处理' },
              ],
            },
            {
              type: 'callout',
              tone: 'warning',
              badge: '风险',
              title: '大促峰值需提前预热',
              detail: '建议开场前 10 分钟批量预热 Top 200 热点键。',
            },
          ],
        },
        'com.pulsehub.artifact.rca-graph': {
          title: '延迟根因图谱',
          graph: graphSnapshot,
        },
        'com.pulsehub.artifact.private-doc': {
          title: '内部机密笔记',
          blocks: [
            {
              type: 'markdown',
              content: '包含尚未公开的预算数字，严禁发送到任何对话。',
            },
          ],
        },
        'com.pulsehub.artifact.legacy-plan': {
          title: '旧会话方案',
          blocks: [
            {
              type: 'markdown',
              content: '历史方案说明：点击批注后将在同目录创建跟进会话。',
            },
          ],
        },
      }),
    );

    localStorage.setItem(
      'pulse-hub:preview:layouts-by-canvas',
      JSON.stringify({
        default: [
          { canvasId: 'default', widgetId: 'com.pulsehub.artifact.arch-brief', x: 40, y: 60, w: 390, h: 250, visible: true, zIndex: 1, pinned: false },
          { canvasId: 'default', widgetId: 'com.pulsehub.artifact.perf-report', x: 460, y: 60, w: 430, h: 430, visible: true, zIndex: 2, pinned: false },
          { canvasId: 'default', widgetId: 'com.pulsehub.artifact.rca-graph', x: 40, y: 380, w: 480, h: 310, visible: true, zIndex: 3, pinned: false },
          { canvasId: 'default', widgetId: 'com.pulsehub.artifact.private-doc', x: 550, y: 555, w: 340, h: 175, visible: true, zIndex: 4, pinned: false },
          { canvasId: 'default', widgetId: 'com.pulsehub.artifact.legacy-plan', x: 930, y: 60, w: 340, h: 190, visible: true, zIndex: 5, pinned: false },
        ],
      }),
    );

    localStorage.setItem(
      'pulse-hub:preview:acp-sessions',
      JSON.stringify([
        {
          sessionId: 'acp-source-1',
          canvasId: 'default',
          title: '方案助手',
          engine: 'claude',
          cwd: '/tmp/pulse-demo',
          x: 930,
          y: 330,
          w: 420,
          h: 360,
          visible: true,
          zIndex: 6,
          pinned: false,
          status: 'idle',
          permissionMode: 'ask',
          timeline: [
            {
              id: 't1',
              seq: 1,
              kind: 'assistant',
              text: '产物已交付到画布，可以直接划词、点选区块或节点向我提出局部修改意见。',
              ts: now - 1500,
            },
          ],
          archivedAt: null,
          createdAt: now - 10000,
          updatedAt: now - 1500,
        },
        {
          sessionId: 'acp-archived-1',
          canvasId: 'default',
          title: '已归档方案会话',
          engine: 'claude',
          cwd: '/tmp/old-workspace',
          x: 0,
          y: 0,
          w: 400,
          h: 300,
          visible: false,
          zIndex: 0,
          pinned: false,
          status: 'idle',
          permissionMode: 'ask',
          timeline: [],
          archivedAt: now - 3600_000,
          createdAt: now - 7200_000,
          updatedAt: now - 3600_000,
        },
      ]),
    );
    return true;
  })()`);
}

async function selectTextInWidget(
  page: HeadlessPageSession,
  widgetId: string,
  targetText: string,
): Promise<boolean> {
  return Boolean(
    await page.evalJson(`(() => {
      const card = document.querySelector('[data-widget-id="${widgetId}"]');
      if (!card) return false;
      const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const text = node.textContent || '';
        const idx = text.indexOf(${JSON.stringify(targetText)});
        if (idx >= 0) {
          const range = document.createRange();
          range.setStart(node, idx);
          range.setEnd(node, idx + ${JSON.stringify(targetText)}.length);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
          const surface = card.querySelector('.artifact-inline-comment-surface');
          if (!surface) return false;
          surface.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
          return true;
        }
      }
      return false;
    })()`),
  );
}

async function setReactTextareaValue(
  page: HeadlessPageSession,
  selector: string,
  value: string,
): Promise<void> {
  await page.evalJson(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('Textarea not found: ' + ${JSON.stringify(selector)});
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
}

async function clickSelector(page: HeadlessPageSession, selector: string): Promise<void> {
  await page.evalJson(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('Element not found: ' + ${JSON.stringify(selector)});
    el.click();
    return true;
  })()`);
}

async function waitForSelector(
  page: HeadlessPageSession,
  selector: string,
  timeoutMs = 8000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await page.evalJson(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
    if (ok) return;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for selector: ${selector}`);
}

describe('artifact inline comment & node drill-down (real browser, Issue #474)', () => {
  browserIt(
    'supports markdown selection comment, rich block comment, graph node drill-down, Context Chip attach, and allowAiRead guard in dark theme',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl);
            await seedInlineCommentWorkspace(page, 'obsidian');
            await page.reload();
            await waitForSelector(page, '[data-widget-id="com.pulsehub.artifact.arch-brief"]');
            await waitForSelector(page, '[data-widget-id="com.pulsehub.artifact.perf-report"]');
            await waitForSelector(page, '[data-widget-id="com.pulsehub.artifact.rca-graph"]');
            await sleep(450);

            // 1. Markdown text selection -> floating pill -> popover -> send to source session
            const selected = await selectTextInWidget(
              page,
              'com.pulsehub.artifact.arch-brief',
              '随机抖动 TTL 避免集中失效',
            );
            expect(selected).toBe(true);
            await waitForSelector(page, '[data-testid="inline-comment-selection-btn"]');
            const pillText = await page.evalJson(
              `document.querySelector('[data-testid="inline-comment-selection-btn"]')?.textContent || ''`,
            );
            expect(String(pillText)).toContain('批注修订');

            await clickSelector(page, '[data-testid="inline-comment-selection-btn"]');
            await waitForSelector(page, '[data-testid="inline-comment-popover"]');
            const excerptText = await page.evalJson(
              `document.querySelector('[data-testid="inline-comment-excerpt"]')?.textContent || ''`,
            );
            expect(String(excerptText)).toContain('随机抖动 TTL');
            const targetHint = await page.evalJson(
              `document.querySelector('[data-testid="inline-comment-target-hint"]')?.textContent || ''`,
            );
            expect(String(targetHint)).toContain('方案助手');

            await setReactTextareaValue(
              page,
              '[data-testid="inline-comment-input"]',
              '请补充抖动区间建议（如 ±15%）与监控告警指标',
            );
            await sleep(180);
            await maybeCaptureScreenshot(page, 'issue-474-markdown-inline-dark.png');

            await clickSelector(page, '[data-testid="inline-comment-send-btn"]');
            await sleep(450);

            // Verify message landed in source ACP session timeline
            const sessionText = await page.evalJson(
              `document.querySelector('[data-session-id="acp-source-1"]')?.textContent || ''`,
            );
            expect(String(sessionText)).toContain('缓存方案简报');
            expect(String(sessionText)).toContain('请补充抖动区间建议');

            // 2. Rich card table row block comment -> attach as Context Chip in source session
            const rowBtnSelector =
              '[data-widget-id="com.pulsehub.artifact.perf-report"] [data-testid="schema-table-row-comment-btn"][data-row-index="1"]';
            await waitForSelector(page, rowBtnSelector);
            // Hover row via CDP / class check and click comment button
            await clickSelector(page, rowBtnSelector);
            await waitForSelector(page, '[data-testid="inline-comment-popover"]');
            const blockAnchorType = await page.evalJson(
              `document.querySelector('[data-testid="inline-comment-popover"]')?.getAttribute('data-anchor-type')`,
            );
            expect(blockAnchorType).toBe('block');
            const blockExcerpt = await page.evalJson(
              `document.querySelector('[data-testid="inline-comment-excerpt"]')?.textContent || ''`,
            );
            expect(String(blockExcerpt)).toContain('/api/checkout');
            await setReactTextareaValue(
              page,
              '[data-testid="inline-comment-input"]',
              '分析结账接口 P95 偏高的原因并给出拆解表',
            );
            await sleep(180);
            await maybeCaptureScreenshot(page, 'issue-474-rich-block-comment-dark.png');

            await clickSelector(page, '[data-testid="inline-comment-attach-btn"]');
            await sleep(400);

            // Verify Context Chip mounted in source ACP session composer
            await waitForSelector(page, '[data-testid="acp-context-chip"]');
            const chipMeta = await page.evalJson(`({
              kind: document.querySelector('[data-testid="acp-context-chip"]')?.getAttribute('data-chip-kind'),
              anchorType: document.querySelector('[data-testid="acp-context-chip"]')?.getAttribute('data-anchor-type'),
              text: document.querySelector('[data-testid="acp-context-chip"]')?.textContent || ''
            })`);
            expect((chipMeta as { anchorType: string }).anchorType).toBe('block');
            expect((chipMeta as { text: string }).text).toContain('区块');
            expect((chipMeta as { text: string }).text).toContain('性能评估报告');
            await maybeCaptureScreenshot(page, 'issue-474-session-context-chip-dark.png');

            // Verify checklist item comment button does NOT toggle the checkbox
            const checklistSelector =
              '[data-widget-id="com.pulsehub.artifact.perf-report"] .schema-checklist-item[data-checklist-index="1"]';
            const checkedBefore = await page.evalJson(
              `document.querySelector(${JSON.stringify(checklistSelector + ' input')})?.checked`,
            );
            expect(checkedBefore).toBe(false);
            await clickSelector(
              page,
              `${checklistSelector} [data-testid="schema-checklist-item-comment-btn"]`,
            );
            await waitForSelector(page, '[data-testid="inline-comment-popover"]');
            const checkedAfter = await page.evalJson(
              `document.querySelector(${JSON.stringify(checklistSelector + ' input')})?.checked`,
            );
            expect(checkedAfter).toBe(false);
            await clickSelector(page, '[data-testid="inline-comment-close-btn"]');
            await sleep(150);

            // 3. Living Graph node click -> node detail panel -> "针对此节点追问 / 修订" with neighbors
            await clickSelector(page, '[data-testid="graph-node-n-cache"]');
            await waitForSelector(page, '[data-testid="graph-node-detail-comment-btn"]');
            await clickSelector(page, '[data-testid="graph-node-detail-comment-btn"]');
            await waitForSelector(page, '[data-testid="inline-comment-popover"]');
            const nodeAnchorType = await page.evalJson(
              `document.querySelector('[data-testid="inline-comment-popover"]')?.getAttribute('data-anchor-type')`,
            );
            expect(nodeAnchorType).toBe('node');
            const neighborsText = await page.evalJson(
              `document.querySelector('[data-testid="inline-comment-neighbors"]')?.textContent || ''`,
            );
            expect(String(neighborsText)).toContain('上游 1');
            expect(String(neighborsText)).toContain('下游 1');
            await setReactTextareaValue(
              page,
              '[data-testid="inline-comment-input"]',
              '补充布隆过滤器与互斥锁对比',
            );
            await sleep(180);
            await maybeCaptureScreenshot(page, 'issue-474-graph-node-comment-dark.png');
            await clickSelector(page, '[data-testid="inline-comment-close-btn"]');
            await sleep(150);

            // 4. allowAiRead = false guard (must NEVER leak excerpt or expose allowAiRead in default mode)
            const blockedSelected = await selectTextInWidget(
              page,
              'com.pulsehub.artifact.private-doc',
              '尚未公开的预算数字',
            );
            expect(blockedSelected).toBe(true);
            await waitForSelector(page, '[data-testid="inline-comment-selection-btn"]');
            const blockedAllowedAttr = await page.evalJson(
              `document.querySelector('[data-testid="inline-comment-selection-btn"]')?.getAttribute('data-ai-read-allowed')`,
            );
            expect(blockedAllowedAttr).toBe('false');
            await clickSelector(page, '[data-testid="inline-comment-selection-btn"]');
            await waitForSelector(page, '[data-testid="inline-comment-blocked-notice"]');
            const popoverHtml = await page.evalJson(
              `document.querySelector('[data-testid="inline-comment-popover"]')?.textContent || ''`,
            );
            expect(String(popoverHtml)).toContain('已关闭 AI 读取权限');
            expect(String(popoverHtml)).not.toContain('尚未公开的预算数字');
            expect(String(popoverHtml)).not.toContain('allowAiRead');
            const hasSendBtn = await page.evalJson(
              `Boolean(document.querySelector('[data-testid="inline-comment-send-btn"]'))`,
            );
            expect(hasSendBtn).toBe(false);
            await sleep(160);
            await maybeCaptureScreenshot(page, 'issue-474-ai-read-blocked-dark.png');
            await clickSelector(page, '[data-testid="inline-comment-close-btn"]');
            await sleep(150);

            // 5. Archived source session fallback -> shows follow-up session copy & creates new session
            const legacySelected = await selectTextInWidget(
              page,
              'com.pulsehub.artifact.legacy-plan',
              '同目录创建跟进会话',
            );
            expect(legacySelected).toBe(true);
            await waitForSelector(page, '[data-testid="inline-comment-selection-btn"]');
            await clickSelector(page, '[data-testid="inline-comment-selection-btn"]');
            await waitForSelector(page, '[data-testid="inline-comment-popover"]');
            const fallbackHint = await page.evalJson(
              `document.querySelector('[data-testid="inline-comment-target-hint"]')?.textContent || ''`,
            );
            expect(String(fallbackHint)).toContain('已归档');
            expect(String(fallbackHint)).toContain('old-workspace');
            const sendBtnText = await page.evalJson(
              `document.querySelector('[data-testid="inline-comment-send-btn"]')?.textContent || ''`,
            );
            expect(String(sendBtnText)).toContain('新建并发送');
            await setReactTextareaValue(
              page,
              '[data-testid="inline-comment-input"]',
              '继续细化实施步骤',
            );
            const sessionCountBefore = Number(
              await page.evalJson(`document.querySelectorAll('[data-session-id]').length`),
            );
            await clickSelector(page, '[data-testid="inline-comment-send-btn"]');
            await sleep(500);
            const sessionCountAfter = Number(
              await page.evalJson(`document.querySelectorAll('[data-session-id]').length`),
            );
            expect(sessionCountAfter).toBe(sessionCountBefore + 1);

            // Assert zero console / page errors
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 900 } },
        );
      });
    },
    60_000,
  );

  browserIt(
    'renders crisp inline comment popover in light (paper) theme with zero console errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl);
            // Wait for initial mount effect (`saveThemeId`) to settle before overriding localStorage
            await page.waitFor(
              `Boolean(document.documentElement.getAttribute('data-theme'))`,
              10_000,
            );
            await seedInlineCommentWorkspace(page, 'paper');
            await page.reload();
            await page.waitFor(
              `Boolean(document.querySelector('[data-widget-id="com.pulsehub.artifact.arch-brief"]')) && document.documentElement.getAttribute('data-theme') === 'paper'`,
              15_000,
            );
            await sleep(400);

            const selected = await selectTextInWidget(
              page,
              'com.pulsehub.artifact.arch-brief',
              '本地二级缓存回退',
            );
            expect(selected).toBe(true);
            await waitForSelector(page, '[data-testid="inline-comment-selection-btn"]');
            await clickSelector(page, '[data-testid="inline-comment-selection-btn"]');
            await waitForSelector(page, '[data-testid="inline-comment-popover"]');
            await setReactTextareaValue(
              page,
              '[data-testid="inline-comment-input"]',
              '补上二级缓存容量上限与淘汰策略',
            );
            await sleep(200);
            await maybeCaptureScreenshot(page, 'issue-474-markdown-inline-light.png');

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 900 } },
        );
      });
    },
    60_000,
  );
});
