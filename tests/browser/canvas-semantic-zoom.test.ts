import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { sleep, withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

const PREVIEW_CANVASES_KEY = 'pulse-hub:preview:canvases';
const PREVIEW_CUSTOM_WIDGETS_KEY = 'pulse-hub:preview:custom-widgets';
const PREVIEW_LAYOUTS_BY_CANVAS_KEY = 'pulse-hub:preview:layouts-by-canvas';
const PREVIEW_STATES_KEY = 'pulse-hub:preview:states';
const PREVIEW_ACP_SESSIONS_KEY = 'pulse-hub:preview:acp-sessions';
const PREVIEW_VIEWPORTS_KEY = 'pulse-hub:preview:viewports-by-canvas';
const THEME_STORAGE_KEY = 'pulse-hub:theme-id';

function parseTransform(transformStr: string): { x: number; y: number; scale: number } {
  const m = /translate3d\(([-\d.]+)px,\s*([-\d.]+)px,\s*0(?:px)?\)\s*scale\(([-\d.]+)\)/.exec(
    transformStr,
  );
  if (!m) {
    throw new Error(`Unexpected stage transform: ${transformStr}`);
  }
  return { x: Number(m[1]), y: Number(m[2]), scale: Number(m[3]) };
}

function buildMultiCardSeed() {
  const now = 1765000000000;
  const canvases = [{ id: 'default', name: 'Workspace', sortOrder: 0 }];

  const customWidgets = [
    {
      manifest: {
        schemaVersion: '1.0',
        id: 'com.pulsehub.artifact.graph-311',
        name: 'Root Cause Graph',
        version: '1.0.0',
        author: 'agent',
        renderer: 'schema',
        defaultSize: { w: 380, h: 250 },
        topics: [],
        sources: [],
        permissions: { network: [] },
        configSchema: {},
        actions: [],
        artifact: {
          kind: 'graph',
          artifactId: 'graph-311',
          version: 1,
          sourceSessionId: 'acp-sz-running',
        },
      },
      logicJs: 'export function onEvent(_e, s) { return s; }',
    },
    {
      manifest: {
        schemaVersion: '1.0',
        id: 'com.pulsehub.artifact.rich-311',
        name: 'Release Health',
        version: '1.0.0',
        author: 'agent',
        renderer: 'schema',
        defaultSize: { w: 360, h: 250 },
        topics: [],
        sources: [],
        permissions: { network: [] },
        configSchema: {},
        actions: [],
        artifact: {
          kind: 'rich',
          artifactId: 'rich-311',
          version: 2,
          sourceSessionId: 'acp-sz-unread',
        },
      },
      logicJs: 'export function onEvent(_e, s) { return s; }',
    },
    {
      manifest: {
        schemaVersion: '1.0',
        id: 'com.pulsehub.artifact.md-311',
        name: 'Design Spec',
        version: '1.0.0',
        author: 'agent',
        renderer: 'schema',
        defaultSize: { w: 360, h: 250 },
        topics: [],
        sources: [],
        permissions: { network: [] },
        configSchema: {},
        actions: [],
        artifact: {
          kind: 'markdown',
          artifactId: 'md-311',
          version: 1,
          sourceSessionId: 'acp-sz-waiting',
        },
      },
      logicJs: 'export function onEvent(_e, s) { return s; }',
    },
    {
      manifest: {
        schemaVersion: '1.0',
        id: 'com.pulsehub.artifact.pr-311',
        name: 'PR #311 Zoom',
        version: '1.0.0',
        author: 'agent',
        renderer: 'schema',
        defaultSize: { w: 360, h: 250 },
        topics: [],
        sources: [],
        permissions: { network: [] },
        configSchema: {},
        actions: [],
        artifact: {
          kind: 'pr',
          artifactId: 'pr-311',
          version: 1,
          sourceSessionId: 'acp-sz-running',
        },
      },
      logicJs: 'export function onEvent(_e, s) { return s; }',
    },
  ];

  const layoutsByCanvas = {
    default: [
      // Row 1: 4 ACP cards
      // Row 2: 4 Artifact cards (placed below)
      { canvasId: 'default', widgetId: 'com.pulsehub.artifact.graph-311', x: 60, y: 420, w: 380, h: 250, visible: true, zIndex: 5 },
      { canvasId: 'default', widgetId: 'com.pulsehub.artifact.rich-311', x: 480, y: 420, w: 360, h: 250, visible: true, zIndex: 6 },
      { canvasId: 'default', widgetId: 'com.pulsehub.artifact.md-311', x: 880, y: 420, w: 360, h: 250, visible: true, zIndex: 7 },
      { canvasId: 'default', widgetId: 'com.pulsehub.artifact.pr-311', x: 1280, y: 420, w: 360, h: 250, visible: true, zIndex: 8 },
      // Row 3: Built-in monitor cards
      { canvasId: 'default', widgetId: 'com.pulsehub.pulse-radar', x: 60, y: 760, w: 380, h: 220, visible: true, zIndex: 9 },
      { canvasId: 'default', widgetId: 'com.pulsehub.service-metrics', x: 480, y: 760, w: 360, h: 220, visible: true, zIndex: 10 },
    ],
  };

  const states = {
    'com.pulsehub.artifact.graph-311': {
      graph: {
        artifactId: 'graph-311',
        activeBranchId: 'main',
        branches: [{ branchId: 'main', title: 'main', createdAt: now }],
        opsByBranch: {
          main: [
            { seq: 1, branchId: 'main', ts: now, op: { op: 'add_node', id: 'n1', title: 'Relax MIN_SCALE', status: 'verified' } },
            { seq: 2, branchId: 'main', ts: now, op: { op: 'add_node', id: 'n2', title: '3-Tier LOD Shell', status: 'decided' } },
            { seq: 3, branchId: 'main', ts: now, op: { op: 'add_edge', from: 'n1', to: 'n2', kind: 'leads_to' } },
          ],
        },
        projection: {
          artifactId: 'graph-311',
          branchId: 'main',
          stepSeq: 3,
          totalSteps: 3,
          groups: [],
          nodes: [
            { id: 'n1', title: 'Relax MIN_SCALE', status: 'verified', tags: [], createdSeq: 1, updatedSeq: 1, history: [] },
            { id: 'n2', title: '3-Tier LOD Shell', status: 'decided', tags: [], createdSeq: 2, updatedSeq: 2, history: [] },
          ],
          edges: [{ id: 'e1', from: 'n1', to: 'n2', kind: 'leads_to', createdSeq: 3 }],
          milestones: [{ seq: 3, branchId: 'main', ts: now, title: 'LOD design verified' }],
          changedNodeIds: [],
          changedEdgeIds: [],
          changedGroupIds: [],
        },
      },
    },
    'com.pulsehub.artifact.rich-311': {
      title: 'Release Health',
      subtitle: 'All 101 unit suites green across targets',
      badge: 'HEALTHY',
      badgeTone: 'success',
      blocks: [
        { type: 'kpi', label: 'Unit Pass Rate', value: '100%', tone: 'success' },
        {
          type: 'table',
          columns: [
            { key: 'suite', label: 'Suite' },
            { key: 'status', label: 'Status' },
          ],
          rows: [
            { suite: 'Viewport', status: 'Pass' },
            { suite: 'Sandbox', status: 'Pass' },
          ],
        },
      ],
    },
    'com.pulsehub.artifact.md-311': {
      title: 'Design Spec',
      subtitle: 'Hysteresis thresholds and dive-in camera rules',
      markdown:
        '# Semantic Zoom Architecture\n\nHysteresis keeps 52% to 56% and 26% to 30% transitions flicker-free across zoom gestures.',
    },
    'com.pulsehub.artifact.pr-311': {
      title: 'PR #311 Zoom',
      badge: 'OPEN',
      badgeTone: 'accent',
      pr: {
        status: 'open',
        branch: 'feat/issue-311-semantic-zoom-lod',
        ci: 'checks passing',
        filesChanged: 8,
        additions: 420,
        deletions: 32,
        summary: 'Implements 10% zoom floor and semantic zoom LOD.',
      },
    },
    'com.pulsehub.pulse-radar': {
      title: 'CPU Pulse',
      value: 42,
      status: 'ok',
      history: [28, 34, 40, 42],
    },
    'com.pulsehub.service-metrics': {
      title: 'Host Metrics',
      badge: 'healthy',
      badgeTone: 'success',
      metrics: [
        { label: 'Memory', value: '68%' },
        { label: 'Latency', value: '14ms' },
      ],
    },
  };

  const sessions = [
    {
      sessionId: 'acp-sz-running',
      canvasId: 'default',
      title: 'Implement Zoom LOD',
      engine: 'claude',
      cwd: '/tmp/workspace/pulse-hub',
      archived: false,
      x: 60,
      y: 80,
      w: 380,
      h: 280,
      visible: true,
      zIndex: 1,
      pinned: false,
      status: 'running',
      timeline: [
        { id: 'u1', kind: 'user', text: 'Build semantic zoom LOD and dive-in', ts: now - 4000 },
        {
          id: 'a1',
          kind: 'assistant',
          text: 'Completed hysteresis thresholds and wired double-click dive-in animation.',
          ts: now - 1000,
        },
      ],
      archivedAt: null,
      createdAt: now - 10000,
      updatedAt: now,
    },
    {
      sessionId: 'acp-sz-waiting',
      canvasId: 'default',
      title: 'Approve PR Checklist',
      engine: 'codex',
      cwd: '/tmp/workspace/pulse-hub',
      archived: false,
      x: 480,
      y: 80,
      w: 360,
      h: 280,
      visible: true,
      zIndex: 2,
      pinned: false,
      status: 'waiting',
      timeline: [
        { id: 'u2', kind: 'user', text: 'Review browser smoke coverage', ts: now - 3000 },
        {
          id: 'p1',
          kind: 'permission',
          requestId: 'req-sz-1',
          title: 'Run browser suite verification?',
          options: [
            { optionId: 'allow_once', name: 'Allow Once', kind: 'allow_once' },
            { optionId: 'reject', name: 'Deny', kind: 'reject' },
          ],
          ts: now - 1200,
        },
      ],
      archivedAt: null,
      createdAt: now - 9000,
      updatedAt: now,
    },
    {
      sessionId: 'acp-sz-unread',
      canvasId: 'default',
      title: 'QA Visual Audit',
      engine: 'agy',
      cwd: '/tmp/workspace/pulse-hub',
      archived: false,
      x: 880,
      y: 80,
      w: 360,
      h: 280,
      visible: true,
      zIndex: 3,
      pinned: false,
      status: 'running',
      timeline: [{ id: 'u3', kind: 'user', text: 'Verify light and dark theme contrast', ts: now - 2000 }],
      archivedAt: null,
      createdAt: now - 8000,
      updatedAt: now,
    },
    {
      sessionId: 'acp-sz-error',
      canvasId: 'default',
      title: 'CI Runner Alert',
      engine: 'claude',
      cwd: '/tmp/workspace/pulse-hub',
      archived: false,
      x: 1280,
      y: 80,
      w: 360,
      h: 280,
      visible: true,
      zIndex: 4,
      pinned: false,
      status: 'error',
      lastError: 'Port 5173 was already occupied',
      timeline: [
        {
          id: 'e1',
          kind: 'error',
          summary: 'Port 5173 was already occupied',
          hint: 'Retry',
          detail: 'EADDRINUSE',
          ts: now - 1500,
        },
      ],
      archivedAt: null,
      createdAt: now - 7000,
      updatedAt: now,
    },
  ];

  return { canvases, customWidgets, layoutsByCanvas, states, sessions };
}

interface Snapshot {
  rootLod: string | null;
  stageTransform: string;
  zoomReadout: string;
  totalFrames: number;
  timelineCount: number;
  schemaCount: number;
  graphCount: number;
  summaryShellCount: number;
  overviewShellCount: number;
  runningAnimations: number;
  bodyText: string;
  cards: Array<{
    id: string;
    lod: string | null;
    tone: string | null;
    left: number;
    top: number;
    width: number;
    height: number;
    styleLeft: number;
    styleTop: number;
    titleText: string;
    titleFontPx: number;
    titleOverflow: boolean;
  }>;
}

describe('L2/L3: 10% Canvas Zoom Floor, 3-Tier Semantic LOD, Surface Drag & Dive-In E2E', () => {
  browserIt(
    'transitions cleanly across detail/summary/overview, reaches 10% zoom via controls/keys/wheel, drags & double-clicks in overview, and passes dark/light visual audit with zero console errors',
    async () => {
      const captureScreenshots = process.env.CAPTURE_ISSUE_311_SCREENSHOTS === '1';
      const screenshotDir = path.resolve(process.cwd(), 'test-results');

      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(async (page) => {
          await page.navigate(baseUrl, { waitAfterLoadMs: 500 });

          const seed = buildMultiCardSeed();
          await page.evalJson(`(() => {
            const seed = ${JSON.stringify(seed)};
            window.localStorage.setItem(${JSON.stringify(THEME_STORAGE_KEY)}, 'obsidian');
            window.localStorage.setItem(${JSON.stringify(PREVIEW_CANVASES_KEY)}, JSON.stringify(seed.canvases));
            window.localStorage.setItem(${JSON.stringify(PREVIEW_CUSTOM_WIDGETS_KEY)}, JSON.stringify(seed.customWidgets));
            window.localStorage.setItem(${JSON.stringify(PREVIEW_LAYOUTS_BY_CANVAS_KEY)}, JSON.stringify(seed.layoutsByCanvas));
            window.localStorage.setItem(${JSON.stringify(PREVIEW_STATES_KEY)}, JSON.stringify(seed.states));
            window.localStorage.setItem(${JSON.stringify(PREVIEW_ACP_SESSIONS_KEY)}, JSON.stringify(seed.sessions));
            window.localStorage.removeItem(${JSON.stringify(PREVIEW_VIEWPORTS_KEY)});
            return true;
          })()`);

          await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

          // Put `acp-sz-unread` into unread-done green state
          await page.evalJson(`(() => {
            window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
              detail: [
                { sessionId: 'acp-sz-unread', kind: 'textChunk', text: 'All dark and light theme contrast ratios look sharp.' },
                { sessionId: 'acp-sz-unread', kind: 'turnFinished', stopReason: 'end_turn' }
              ]
            }));
            return new Promise((r) => setTimeout(() => r(true), 120));
          })()`);

          const ready = await page.waitFor<boolean>(
            `document.querySelectorAll('.widget-frame').length >= 10`,
          );
          expect(ready).toBe(true);

          const getSnapshot = () =>
            page.evalJson<Snapshot>(`(() => {
              const root = document.querySelector('.hybrid-canvas-root');
              const stage = document.querySelector('.hybrid-canvas-stage');
              const frames = Array.from(document.querySelectorAll('.hybrid-canvas-stage .widget-frame'));
              let runningAnimations = 0;
              const cards = frames.map((el) => {
                const rect = el.getBoundingClientRect();
                const cs = getComputedStyle(el);
                if (cs.animationName && cs.animationName !== 'none' && cs.animationIterationCount === 'infinite') {
                  runningAnimations += 1;
                }
                const titleEl = el.querySelector('[data-testid="semantic-card-title"]');
                const titleRect = titleEl ? titleEl.getBoundingClientRect() : null;
                const titleFontPx = titleEl ? parseFloat(getComputedStyle(titleEl).fontSize || '0') : 0;
                const titleOverflow = titleRect
                  ? titleRect.left < rect.left - 2 ||
                    titleRect.right > rect.right + 2 ||
                    titleRect.top < rect.top - 2 ||
                    titleRect.bottom > rect.bottom + 2
                  : false;
                return {
                  id: el.getAttribute('data-widget-id') ?? el.getAttribute('data-session-id') ?? '',
                  lod: el.getAttribute('data-zoom-lod'),
                  tone: el.getAttribute('data-semantic-tone'),
                  left: rect.left,
                  top: rect.top,
                  width: rect.width,
                  height: rect.height,
                  styleLeft: parseFloat(el.style.left || '0'),
                  styleTop: parseFloat(el.style.top || '0'),
                  titleText: titleEl?.textContent?.trim() ?? '',
                  titleFontPx,
                  titleOverflow,
                };
              });
              const zoomReadout = document.querySelector('.zoom-readout-btn')?.textContent?.trim() ?? '';
              return {
                rootLod: root?.getAttribute('data-zoom-lod') ?? null,
                stageTransform: stage?.style.transform ?? '',
                zoomReadout,
                totalFrames: frames.length,
                timelineCount: document.querySelectorAll('.acp-timeline-viewport').length,
                schemaCount: document.querySelectorAll('.schema-card').length,
                graphCount: document.querySelectorAll('[data-testid="artifact-graph-card"]').length,
                summaryShellCount: document.querySelectorAll('[data-testid="semantic-card-shell"][data-semantic-lod="summary"]').length,
                overviewShellCount: document.querySelectorAll('[data-testid="semantic-card-shell"][data-semantic-lod="overview"]').length,
                runningAnimations,
                bodyText: document.body.innerText,
                cards,
              };
            })()`);

          const saveShot = async (filename: string) => {
            if (!captureScreenshots) return;
            fs.mkdirSync(screenshotDir, { recursive: true });
            const shot = (await page.cdp.send('Page.captureScreenshot', {
              format: 'png',
            })) as { data: string };
            fs.writeFileSync(path.join(screenshotDir, filename), Buffer.from(shot.data, 'base64'));
          };

          const zoomToRange = async (minScale: number, maxScale: number) => {
            for (let step = 0; step < 24; step += 1) {
              const cur = parseTransform((await getSnapshot()).stageTransform).scale;
              if (cur >= minScale && cur <= maxScale) break;
              await page.cdp.send('Input.dispatchMouseEvent', {
                type: 'mouseWheel',
                x: 640,
                y: 400,
                deltaX: 0,
                deltaY: cur > maxScale ? 22 : -18,
                modifiers: 2,
              });
              await sleep(30);
            }
            await sleep(80);
          };

          // 1. Verify L1 Detail at 100%
          const l1 = await getSnapshot();
          expect(l1.rootLod).toBe('detail');
          expect(l1.zoomReadout).toBe('100%');
          expect(l1.timelineCount).toBe(4);
          expect(l1.graphCount).toBe(1);
          expect(l1.schemaCount).toBeGreaterThanOrEqual(4);
          expect(l1.summaryShellCount).toBe(0);
          expect(l1.overviewShellCount).toBe(0);

          await saveShot('issue-311-l1-detail-dark.png');

          // 2. Verify zoom out via BottomDock button + Ctrl/Cmd + '-' + Ctrl-wheel reaches 10%
          for (let i = 0; i < 4; i += 1) {
            await page.evalJson(`(() => {
              document.querySelector('[data-testid="canvas-zoom-out-btn"]')?.click();
              return true;
            })()`);
          }
          await sleep(80);
          const afterDockOut = parseTransform((await getSnapshot()).stageTransform);
          expect(afterDockOut.scale).toBeLessThan(0.65);

          // Keyboard shortcut Ctrl + '-'
          for (let i = 0; i < 4; i += 1) {
            await page.cdp.send('Input.dispatchKeyEvent', {
              type: 'keyDown',
              key: '-',
              code: 'Minus',
              windowsVirtualKeyCode: 189,
              modifiers: 2, // Ctrl
            });
            await page.cdp.send('Input.dispatchKeyEvent', {
              type: 'keyUp',
              key: '-',
              code: 'Minus',
              windowsVirtualKeyCode: 189,
              modifiers: 2,
            });
          }
          await sleep(80);
          const afterKeyOut = parseTransform((await getSnapshot()).stageTransform);
          expect(afterKeyOut.scale).toBeLessThan(afterDockOut.scale);

          // Wheel pinch zoom all the way down to 10%
          for (let i = 0; i < 20; i += 1) {
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x: 640,
              y: 400,
              deltaX: 0,
              deltaY: 40,
              modifiers: 2, // Ctrl
            });
          }
          await sleep(120);
          const atFloor = await getSnapshot();
          expect(parseTransform(atFloor.stageTransform).scale).toBeCloseTo(0.1, 3);
          expect(atFloor.zoomReadout).toBe('10%');

          // 3. Zoom to ~40% (L2 Summary) and verify heavy subtrees unmount + summary UI
          await page.evalJson(`(() => {
            const btn = document.querySelector('.zoom-readout-btn');
            btn?.click();
            return true;
          })()`);
          await sleep(300);

          // Step down to ~40% (L2 Summary)
          await zoomToRange(0.36, 0.44);

          const l2 = await getSnapshot();
          const l2Scale = parseTransform(l2.stageTransform).scale;
          expect(l2Scale).toBeGreaterThanOrEqual(0.32);
          expect(l2Scale).toBeLessThanOrEqual(0.5);
          expect(l2.rootLod).toBe('summary');
          expect(l2.summaryShellCount).toBe(l2.totalFrames);
          expect(l2.timelineCount).toBe(0);
          expect(l2.schemaCount).toBe(0);
          expect(l2.graphCount).toBe(0);
          expect(l2.runningAnimations).toBe(0);
          expect(l2.bodyText).not.toMatch(/\b(semanticZoom|canvas-worker|html-sandbox|com\.pulsehub\.)\b/i);

          if (captureScreenshots) {
            // Fit all cards cleanly for L2 screenshot while keeping ~40% scale
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x: 640,
              y: 400,
              deltaX: 280,
              deltaY: 160,
            });
            await sleep(100);
            await saveShot('issue-311-l2-summary-dark.png');
          }

          // 4. Zoom down to ~18% (L3 Bird's-Eye Overview)
          await zoomToRange(0.16, 0.21);

          const l3 = await getSnapshot();
          const l3Scale = parseTransform(l3.stageTransform).scale;
          expect(l3Scale).toBeGreaterThanOrEqual(0.14);
          expect(l3Scale).toBeLessThanOrEqual(0.24);
          expect(l3.rootLod).toBe('overview');
          expect(l3.overviewShellCount).toBe(l3.totalFrames);
          expect(l3.timelineCount).toBe(0);
          expect(l3.schemaCount).toBe(0);
          expect(l3.graphCount).toBe(0);
          expect(l3.runningAnimations).toBe(0);

          // Verify L3 visual title readability & zero border overflow + distinct semantic tones
          const tones = new Set(l3.cards.map((c) => c.tone));
          expect(tones.has('accent')).toBe(true);
          expect(tones.has('warning')).toBe(true);
          expect(tones.has('success')).toBe(true);
          expect(tones.has('danger')).toBe(true);
          expect(tones.has('artifact')).toBe(true);
          for (const card of l3.cards) {
            expect(card.lod).toBe('overview');
            expect(card.titleFontPx * l3Scale).toBeGreaterThanOrEqual(10);
            expect(card.titleOverflow).toBe(false);
          }

          await saveShot('issue-311-l3-overview-dark.png');

          // 5. Drag a card directly by its center surface in 18% overview
          const beforeDrag = await getSnapshot();
          const targetCard = beforeDrag.cards.find((c) => c.id === 'com.pulsehub.artifact.rich-311');
          expect(targetCard).toBeDefined();
          const dragStartX = targetCard!.left + targetCard!.width / 2;
          const dragStartY = targetCard!.top + targetCard!.height / 2;

          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x: dragStartX,
            y: dragStartY,
            button: 'left',
            clickCount: 1,
          });
          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: dragStartX + 36,
            y: dragStartY + 24,
            button: 'left',
          });
          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: dragStartX + 64,
            y: dragStartY + 42,
            button: 'left',
          });
          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x: dragStartX + 64,
            y: dragStartY + 42,
            button: 'left',
            clickCount: 1,
          });
          await sleep(120);

          const afterDrag = await getSnapshot();
          const movedCard = afterDrag.cards.find((c) => c.id === 'com.pulsehub.artifact.rich-311');
          expect(movedCard).toBeDefined();
          expect(movedCard!.styleLeft).toBeGreaterThan(targetCard!.styleLeft + 100);
          expect(movedCard!.styleTop).toBeGreaterThan(targetCard!.styleTop + 60);

          // 6. Double-click an overview card to dive-in smoothly back to L1 detail
          const diveCard = afterDrag.cards.find((c) => c.id === 'acp-sz-running');
          expect(diveCard).toBeDefined();
          const dblX = diveCard!.left + diveCard!.width / 2;
          const dblY = diveCard!.top + diveCard!.height / 2;

          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x: dblX,
            y: dblY,
            button: 'left',
            clickCount: 1,
          });
          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x: dblX,
            y: dblY,
            button: 'left',
            clickCount: 1,
          });
          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x: dblX,
            y: dblY,
            button: 'left',
            clickCount: 2,
          });
          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x: dblX,
            y: dblY,
            button: 'left',
            clickCount: 2,
          });
          await sleep(360);

          const afterDive = await getSnapshot();
          expect(afterDive.rootLod).toBe('detail');
          expect(parseTransform(afterDive.stageTransform).scale).toBeCloseTo(1, 2);
          expect(afterDive.timelineCount).toBe(4);
          const divedCardRect = afterDive.cards.find((c) => c.id === 'acp-sz-running');
          expect(divedCardRect).toBeDefined();
          // Centered and fully visible inside 1280x800 viewport
          expect(divedCardRect!.left).toBeGreaterThanOrEqual(0);
          expect(divedCardRect!.top).toBeGreaterThanOrEqual(0);
          expect(divedCardRect!.left + divedCardRect!.width).toBeLessThanOrEqual(1280);
          expect(divedCardRect!.top + divedCardRect!.height).toBeLessThanOrEqual(800);

          // 7. Light theme verification & L1/L2/L3 light screenshots (restore clean seed layouts first)
          await page.evalJson(`(() => {
            const seed = ${JSON.stringify(seed)};
            window.localStorage.setItem(${JSON.stringify(THEME_STORAGE_KEY)}, 'paper');
            window.localStorage.setItem(${JSON.stringify(PREVIEW_LAYOUTS_BY_CANVAS_KEY)}, JSON.stringify(seed.layoutsByCanvas));
            window.localStorage.setItem(${JSON.stringify(PREVIEW_ACP_SESSIONS_KEY)}, JSON.stringify(seed.sessions));
            window.localStorage.removeItem(${JSON.stringify(PREVIEW_VIEWPORTS_KEY)});
            return true;
          })()`);
          await page.navigate(baseUrl, { waitAfterLoadMs: 700 });
          await page.evalJson(`(() => {
            window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
              detail: [
                { sessionId: 'acp-sz-unread', kind: 'textChunk', text: 'Light theme contrast verified.' },
                { sessionId: 'acp-sz-unread', kind: 'turnFinished', stopReason: 'end_turn' }
              ]
            }));
            return new Promise((r) => setTimeout(() => r(true), 120));
          })()`);
          await saveShot('issue-311-l1-detail-light.png');

          await zoomToRange(0.36, 0.44);
          if (captureScreenshots) {
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x: 640,
              y: 400,
              deltaX: 280,
              deltaY: 160,
            });
            await sleep(100);
          }
          await saveShot('issue-311-l2-summary-light.png');

          await zoomToRange(0.16, 0.21);
          const l3Light = await getSnapshot();
          expect(l3Light.rootLod).toBe('overview');
          for (const card of l3Light.cards) {
            expect(card.titleOverflow).toBe(false);
          }
          await saveShot('issue-311-l3-overview-light.png');

          expect(page.errors).toEqual([]);
        });
      });
    },
    60_000,
  );
});
