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

function buildLargeCanvasSeed() {
  const now = 1765000000000;
  const canvases = [{ id: 'default', name: 'Workspace', sortOrder: 0 }];

  const customWidgets: Array<Record<string, unknown>> = [];
  const layouts: Array<Record<string, unknown>> = [];
  const states: Record<string, unknown> = {};
  const sessions: Array<Record<string, unknown>> = [];

  // 10 artifact cards (markdown, rich, pr, graph) spread across near viewport, edge buffer, and far offscreen
  const artifactPositions = [
    { id: 'art-near-1', kind: 'markdown', x: 60, y: 420 },
    { id: 'art-near-2', kind: 'rich', x: 460, y: 420 },
    { id: 'art-near-graph', kind: 'graph', x: 860, y: 420 },
    { id: 'art-buf-1', kind: 'pr', x: 1520, y: 120 },
    { id: 'art-buf-2', kind: 'markdown', x: 1520, y: 420 },
    { id: 'art-far-1', kind: 'markdown', x: 3400, y: 120 },
    { id: 'art-far-2', kind: 'rich', x: 3820, y: 120 },
    { id: 'art-far-3', kind: 'pr', x: 4240, y: 120 },
    { id: 'art-far-4', kind: 'markdown', x: 3400, y: 1600 },
    { id: 'art-far-5', kind: 'graph', x: 3820, y: 1600 },
  ];

  for (let idx = 0; idx < artifactPositions.length; idx += 1) {
    const pos = artifactPositions[idx];
    const widgetId = `com.pulsehub.artifact.${pos.id}`;
    const sourceSessionId = idx < 5 ? 'acp-near-1' : 'acp-far-stream';
    customWidgets.push({
      manifest: {
        schemaVersion: '1.0',
        id: widgetId,
        name: `Artifact ${idx + 1}`,
        version: '1.0.0',
        author: 'agent',
        renderer: 'schema',
        defaultSize: { w: 340, h: 220 },
        topics: [],
        sources: [],
        permissions: { network: [] },
        configSchema: {},
        actions: [],
        artifact: {
          kind: pos.kind,
          artifactId: pos.id,
          version: 1,
          sourceSessionId,
        },
      },
      logicJs: 'export function onEvent(_e, s) { return s; }',
    });
    layouts.push({
      canvasId: 'default',
      widgetId,
      x: pos.x,
      y: pos.y,
      w: 340,
      h: 220,
      visible: true,
      zIndex: idx + 1,
      pinned: false,
    });
    if (pos.kind === 'graph') {
      states[widgetId] = {
        graph: {
          artifactId: pos.id,
          activeBranchId: 'main',
          branches: [{ branchId: 'main', title: 'main', createdAt: now }],
          opsByBranch: {
            main: [
              { seq: 1, branchId: 'main', ts: now, op: { op: 'add_node', id: 'n1', title: 'Canvas', status: 'verified' } },
              { seq: 2, branchId: 'main', ts: now, op: { op: 'add_node', id: 'n2', title: 'Worker', status: 'decided' } },
              { seq: 3, branchId: 'main', ts: now, op: { op: 'add_edge', from: 'n1', to: 'n2', kind: 'leads_to' } },
            ],
          },
          projection: {
            artifactId: pos.id,
            branchId: 'main',
            stepSeq: 3,
            totalSteps: 3,
            groups: [],
            nodes: [
              { id: 'n1', title: 'Canvas', status: 'verified', tags: [], createdSeq: 1, updatedSeq: 1, history: [] },
              { id: 'n2', title: 'Worker', status: 'decided', tags: [], createdSeq: 2, updatedSeq: 2, history: [] },
            ],
            edges: [{ id: 'e1', from: 'n1', to: 'n2', kind: 'leads_to', createdSeq: 3 }],
            milestones: [],
            changedNodeIds: [],
            changedEdgeIds: [],
            changedGroupIds: [],
          },
        },
      };
    } else if (pos.kind === 'rich') {
      states[widgetId] = {
        title: `Metrics ${idx + 1}`,
        subtitle: 'Containment check',
        badge: 'LIVE',
        badgeTone: 'success',
        metrics: [
          { label: 'Containment', value: 'layout style', tone: 'accent' },
          { label: 'Offscreen', value: 'culled', tone: 'success' },
        ],
      };
    } else if (pos.kind === 'pr') {
      states[widgetId] = {
        title: `PR Card ${idx + 1}`,
        badge: 'OPEN',
        badgeTone: 'accent',
        pr: {
          status: 'open',
          branch: 'perf/issue-325-canvas-offscreen-containment',
          ci: 'passing',
          filesChanged: 6,
          additions: 240,
          deletions: 18,
          summary: 'Offscreen culling and HUD blur degradation.',
        },
      };
    } else {
      states[widgetId] = {
        title: `Note ${idx + 1}`,
        subtitle: 'Scrollable markdown',
        markdown:
          '# Offscreen Containment\n\n- Outer frame isolates `layout style`\n- Inner scroll isolates `layout style paint`\n- Shadows and controls stay unclipped',
      };
    }
  }

  // 12 ACP session cards across near viewport, buffer, far offscreen, plus 1 pinned card (22 total)
  const longHistoryTimeline = Array.from({ length: 16 }, (_, i) => ({
    id: `hist-${i}`,
    kind: i % 2 === 0 ? 'user' : 'assistant',
    text: `Timeline entry #${i + 1}: verifying scroll preservation across offscreen culling and restore.`,
    ts: now - (20 - i) * 1000,
  }));

  const acpDefs = [
    { id: 'acp-near-1', x: 60, y: 80, pinned: false, parent: null, timeline: longHistoryTimeline },
    { id: 'acp-near-2', x: 460, y: 80, pinned: false, parent: 'acp-near-1', timeline: [{ id: 'u-n2', kind: 'user', text: 'Near session 2', ts: now - 3000 }] },
    { id: 'acp-near-3', x: 860, y: 80, pinned: false, parent: null, timeline: [{ id: 'u-n3', kind: 'user', text: 'Near session 3', ts: now - 3000 }] },
    { id: 'acp-buf-1', x: 1920, y: 100, pinned: false, parent: null, timeline: [{ id: 'u-b1', kind: 'user', text: 'Buffer session 1', ts: now - 3000 }] },
    { id: 'acp-buf-2', x: 1920, y: 420, pinned: false, parent: null, timeline: [{ id: 'u-b2', kind: 'user', text: 'Buffer session 2', ts: now - 3000 }] },
    { id: 'acp-far-stream', x: 3500, y: 480, pinned: false, parent: 'acp-near-1', timeline: longHistoryTimeline },
    { id: 'acp-far-sticky', x: 3920, y: 480, pinned: false, parent: null, timeline: longHistoryTimeline },
    { id: 'acp-far-3', x: 4340, y: 480, pinned: false, parent: null, timeline: [{ id: 'u-f3', kind: 'user', text: 'Far session 3', ts: now - 3000 }] },
    { id: 'acp-far-4', x: 3500, y: 920, pinned: false, parent: null, timeline: [{ id: 'u-f4', kind: 'user', text: 'Far session 4', ts: now - 3000 }] },
    { id: 'acp-far-5', x: 3920, y: 920, pinned: false, parent: null, timeline: [{ id: 'u-f5', kind: 'user', text: 'Far session 5', ts: now - 3000 }] },
    { id: 'acp-far-6', x: 4340, y: 920, pinned: false, parent: null, timeline: [{ id: 'u-f6', kind: 'user', text: 'Far session 6', ts: now - 3000 }] },
    { id: 'acp-pinned-1', x: 900, y: 420, pinned: true, parent: null, timeline: [{ id: 'u-p1', kind: 'user', text: 'Pinned card always active', ts: now - 2000 }] },
  ];

  for (let idx = 0; idx < acpDefs.length; idx += 1) {
    const def = acpDefs[idx];
    sessions.push({
      sessionId: def.id,
      canvasId: 'default',
      title: `Session ${def.id}`,
      engine: idx % 2 === 0 ? 'claude' : 'codex',
      cwd: '/tmp/workspace/pulse-hub',
      parentSessionId: def.parent,
      archived: false,
      x: def.x,
      y: def.y,
      w: 360,
      h: 260,
      visible: true,
      zIndex: 20 + idx,
      pinned: def.pinned,
      status: 'done',
      timeline: def.timeline,
      archivedAt: null,
      createdAt: now - 10000,
      updatedAt: now,
    });
  }

  return {
    canvases,
    customWidgets,
    layoutsByCanvas: { default: layouts },
    states,
    sessions,
  };
}

interface ContainmentSnapshot {
  totalCards: number;
  culledIds: string[];
  unculledIds: string[];
  minimapCardCount: number;
  hudBlur: string;
  dockLeftBlur: string;
  minimapBlur: string;
  rootClasses: string;
  bodyClasses: string;
  stageTransform: string;
  nearOuterContain: string;
  nearContentContain: string;
  nearTimelineContain: string;
  graphPillBlur: string;
  scrollBottomBtnBlur: string;
  farStreamRect: { width: number; height: number } | null;
  farStreamTimelineText: string;
  farStreamScrollTop: number;
  farStickyTimelineText: string;
  farStickyNearBottom: boolean;
  pinnedCulled: string | null;
  infiniteCssAnimCount: number;
}

describe('L2/L3: Large Canvas CSS Containment, Viewport-Buffer Culling & HUD Blur Degradation', () => {
  browserIt(
    'isolates 22+ mixed cards with contain, culls far-offscreen cards with preserved geometry/scroll/streaming, degrades HUD blur during pan/wheel, and maintains 0 FPS idle with zero console errors',
    async () => {
      const captureScreenshots = process.env.CAPTURE_ISSUE_325_SCREENSHOTS === '1';
      const screenshotDir = path.resolve(process.cwd(), 'test-results');

      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(async (page) => {
          await page.navigate(baseUrl, { waitAfterLoadMs: 400 });

          const seed = buildLargeCanvasSeed();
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

          await page.navigate(baseUrl, { waitAfterLoadMs: 800 });

          const ready = await page.waitFor<boolean>(
            `document.querySelectorAll('.widget-frame').length >= 22 && document.querySelectorAll('.canvas-minimap-card').length >= 21 && document.querySelector('[data-widget-id="com.pulsehub.artifact.art-far-1"]')?.getAttribute('data-offscreen-culled') === 'true' && document.querySelector('[data-session-id="acp-far-stream"]')?.getAttribute('data-offscreen-culled') === 'true'`,
          );
          expect(ready).toBe(true);

          const saveShot = async (filename: string) => {
            if (!captureScreenshots) return;
            fs.mkdirSync(screenshotDir, { recursive: true });
            const shot = (await page.cdp.send('Page.captureScreenshot', {
              format: 'png',
            })) as { data: string };
            fs.writeFileSync(path.join(screenshotDir, filename), Buffer.from(shot.data, 'base64'));
          };

          const getSnapshot = () =>
            page.evalJson<ContainmentSnapshot>(`(() => {
              const root = document.querySelector('.hybrid-canvas-root');
              const stage = document.querySelector('.hybrid-canvas-stage');
              const frames = Array.from(document.querySelectorAll('.widget-frame'));
              const culledIds = [];
              const unculledIds = [];
              for (const el of frames) {
                const id = el.getAttribute('data-session-id') ?? el.getAttribute('data-widget-id') ?? '';
                if (el.getAttribute('data-offscreen-culled') === 'true') {
                  culledIds.push(id);
                } else {
                  unculledIds.push(id);
                }
              }
              const nearCard = document.querySelector('[data-session-id="acp-near-1"]');
              const nearContent = nearCard?.querySelector('.widget-content');
              const nearTimeline = nearCard?.querySelector('.acp-timeline-scroll');
              const graphPill = document.querySelector('.artifact-graph-floating-pill');
              const scrollBottomBtn = document.querySelector('.acp-scroll-bottom-btn');
              const hud = document.querySelector('.hud-dock');
              const dockLeft = document.querySelector('.bottom-dock-left');
              const minimap = document.querySelector('.canvas-minimap');
              const farStream = document.querySelector('[data-session-id="acp-far-stream"]');
              const farStreamRectRaw = farStream ? farStream.getBoundingClientRect() : null;
              const farStreamScroll = farStream?.querySelector('.acp-timeline-scroll');
              const farSticky = document.querySelector('[data-session-id="acp-far-sticky"]');
              const farStickyScroll = farSticky?.querySelector('.acp-timeline-scroll');
              const pinnedCard = document.querySelector('[data-session-id="acp-pinned-1"]');

              let infiniteCssAnimCount = 0;
              for (const el of frames) {
                const cs = getComputedStyle(el);
                if (cs.animationName && cs.animationName !== 'none' && cs.animationIterationCount === 'infinite') {
                  infiniteCssAnimCount += 1;
                }
              }

              const farStickyNearBottom = farStickyScroll
                ? farStickyScroll.scrollHeight - farStickyScroll.clientHeight - farStickyScroll.scrollTop <= 24
                : false;

              return {
                totalCards: frames.length,
                culledIds,
                unculledIds,
                minimapCardCount: document.querySelectorAll('.canvas-minimap-card').length,
                hudBlur: hud ? getComputedStyle(hud).backdropFilter : '',
                dockLeftBlur: dockLeft ? getComputedStyle(dockLeft).backdropFilter : '',
                minimapBlur: minimap ? getComputedStyle(minimap).backdropFilter : '',
                rootClasses: root?.className ?? '',
                bodyClasses: document.body.className,
                stageTransform: stage?.style.transform ?? '',
                nearOuterContain: nearCard ? getComputedStyle(nearCard).contain : '',
                nearContentContain: nearContent ? getComputedStyle(nearContent).contain : '',
                nearTimelineContain: nearTimeline ? getComputedStyle(nearTimeline).contain : '',
                graphPillBlur: graphPill ? getComputedStyle(graphPill).backdropFilter : '',
                scrollBottomBtnBlur: scrollBottomBtn ? getComputedStyle(scrollBottomBtn).backdropFilter : '',
                farStreamRect: farStreamRectRaw
                  ? { width: farStreamRectRaw.width, height: farStreamRectRaw.height }
                  : null,
                farStreamTimelineText: farStreamScroll?.textContent ?? '',
                farStreamScrollTop: farStreamScroll ? farStreamScroll.scrollTop : -1,
                farStickyTimelineText: farStickyScroll?.textContent ?? '',
                farStickyNearBottom,
                pinnedCulled: pinnedCard?.getAttribute('data-offscreen-culled') ?? null,
                infiniteCssAnimCount,
              };
            })()`);

          // 1. Verify initial CSS containment, buffer culling, preserved geometry, and idle 0 FPS
          const initial = await getSnapshot();
          expect(initial.totalCards).toBe(22);
          expect(initial.minimapCardCount).toBe(21);
          expect(initial.nearOuterContain).toBe('layout style');
          expect(
            initial.nearContentContain === 'content' ||
              initial.nearContentContain.includes('paint'),
          ).toBe(true);
          expect(
            initial.nearTimelineContain === 'content' ||
              initial.nearTimelineContain.includes('paint'),
          ).toBe(true);
          expect(initial.graphPillBlur).toBe('none');
          // Cards inside viewport and 1.25x buffer stay unculled
          expect(initial.unculledIds).toContain('acp-near-1');
          expect(initial.unculledIds).toContain('acp-buf-1');
          expect(initial.unculledIds).toContain('com.pulsehub.artifact.art-buf-1');
          expect(initial.pinnedCulled).toBe('false');
          // Far-offscreen cards are culled with non-zero preserved bounding box
          expect(initial.culledIds).toContain('acp-far-stream');
          expect(initial.culledIds).toContain('acp-far-sticky');
          expect(initial.culledIds).toContain('com.pulsehub.artifact.art-far-1');
          expect(initial.farStreamRect).not.toBeNull();
          expect(initial.farStreamRect!.width).toBeGreaterThan(300);
          expect(initial.farStreamRect!.height).toBeGreaterThan(250);
          // Idle HUD / Dock / Minimap keep frosted glass blur & 0 infinite animations
          expect(initial.hudBlur).toContain('blur(');
          expect(initial.dockLeftBlur).toContain('blur(');
          expect(initial.minimapBlur).toContain('blur(');
          expect(initial.infiniteCssAnimCount).toBe(0);

          await saveShot('issue-325-idle-hud-and-canvas.png');

          // 2. Verify popover / shadow / resize handle are never clipped by `contain: layout style`
          await page.evalJson(`(() => {
            document.querySelector('.layout-menu-trigger')?.click();
            const card = document.querySelector('[data-session-id="acp-near-1"]');
            card?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
            return true;
          })()`);
          await sleep(120);
          const popoverInfo = await page.evalJson<{
            menuVisible: boolean;
            menuHeight: number;
            resizeHandleHeight: number;
            shadow: string;
          }>(`(() => {
            const menu = document.querySelector('.layout-menu-popover');
            const card = document.querySelector('[data-session-id="acp-near-1"]');
            const handle = card?.querySelector('.widget-resize-handle-se');
            return {
              menuVisible: Boolean(menu),
              menuHeight: menu ? menu.getBoundingClientRect().height : 0,
              resizeHandleHeight: handle ? handle.getBoundingClientRect().height : 0,
              shadow: card ? getComputedStyle(card).boxShadow : '',
            };
          })()`);
          expect(popoverInfo.menuVisible).toBe(true);
          expect(popoverInfo.menuHeight).toBeGreaterThan(60);
          expect(popoverInfo.resizeHandleHeight).toBeGreaterThan(10);
          expect(popoverInfo.shadow).not.toBe('none');
          await saveShot('issue-325-popover-unclipped.png');
          // Close popover
          await page.evalJson(`(() => {
            document.querySelector('.layout-menu-trigger')?.click();
            return true;
          })()`);
          await sleep(60);

          // 3. Verify active pointer-pan degrades HUD / Dock / Minimap blur and restores cleanly on release
          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x: 40,
            y: 300,
            button: 'left',
            clickCount: 1,
          });
          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: 160,
            y: 300,
            button: 'left',
            buttons: 1,
          });
          await sleep(60);
          const duringPan = await getSnapshot();
          expect(duringPan.rootClasses).toContain('is-panning');
          expect(duringPan.bodyClasses).toContain('ph-canvas-panning');
          expect(duringPan.hudBlur).toBe('none');
          expect(duringPan.dockLeftBlur).toBe('none');
          expect(duringPan.minimapBlur).toBe('none');

          await saveShot('issue-325-active-pan-degraded-hud.png');

          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x: 160,
            y: 300,
            button: 'left',
            clickCount: 1,
          });
          await sleep(80);
          const afterPanRelease = await getSnapshot();
          expect(afterPanRelease.rootClasses).not.toContain('is-panning');
          expect(afterPanRelease.hudBlur).toContain('blur(');
          expect(afterPanRelease.dockLeftBlur).toContain('blur(');
          expect(afterPanRelease.minimapBlur).toContain('blur(');

          // 4. Verify wheel pan activates `.is-wheel-interacting` and auto-restores after idle
          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseWheel',
            x: 40,
            y: 300,
            deltaX: 60,
            deltaY: 0,
          });
          await sleep(30);
          const duringWheel = await getSnapshot();
          expect(duringWheel.rootClasses).toContain('is-wheel-interacting');
          expect(duringWheel.hudBlur).toBe('none');

          await sleep(260);
          const afterWheelIdle = await getSnapshot();
          expect(afterWheelIdle.rootClasses).not.toContain('is-wheel-interacting');
          expect(afterWheelIdle.hudBlur).toContain('blur(');

          // 5. Verify Space-pan mode degrades blur and restores on Space keyUp
          await page.cdp.send('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: ' ',
            code: 'Space',
            windowsVirtualKeyCode: 32,
          });
          await sleep(50);
          const duringSpace = await getSnapshot();
          expect(duringSpace.rootClasses).toContain('is-space-pan');
          expect(duringSpace.hudBlur).toBe('none');

          await page.cdp.send('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key: ' ',
            code: 'Space',
            windowsVirtualKeyCode: 32,
          });
          await sleep(50);
          const afterSpace = await getSnapshot();
          expect(afterSpace.rootClasses).not.toContain('is-space-pan');
          expect(afterSpace.hudBlur).toContain('blur(');

          // 6. Scroll a far ACP card, pan back so it gets culled, stream ACP updates while offscreen,
          //    then pan back to verify scroll position & streamed content are both preserved!
          const dragPanBy = async (totalDx: number, totalDy: number) => {
            const steps = 6;
            const startX = 40;
            const startY = 300;
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mousePressed',
              x: startX,
              y: startY,
              button: 'middle',
              buttons: 4,
              clickCount: 1,
            });
            for (let s = 1; s <= steps; s += 1) {
              await page.cdp.send('Input.dispatchMouseEvent', {
                type: 'mouseMoved',
                x: startX + (totalDx * s) / steps,
                y: startY + (totalDy * s) / steps,
                button: 'middle',
                buttons: 4,
              });
              await sleep(20);
            }
            await page.cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              x: startX + totalDx,
              y: startY + totalDy,
              button: 'middle',
              buttons: 0,
              clickCount: 1,
            });
            await sleep(80);
          };

          // Pan over to far cards (x ~ 3500, y ~ 480)
          for (let i = 0; i < 4; i += 1) {
            await dragPanBy(-850, -80);
          }
          await sleep(120);
          const atFar = await getSnapshot();
          expect(atFar.unculledIds).toContain('acp-far-stream');
          expect(atFar.unculledIds).toContain('acp-far-sticky');

          // Scroll `acp-far-stream` up to an intermediate scrollTop (not at bottom)
          const scrolledTop = await page.evalJson<number>(`(() => {
            const scrollEl = document.querySelector('[data-session-id="acp-far-stream"] .acp-timeline-scroll');
            if (!scrollEl) return -1;
            scrollEl.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
            scrollEl.scrollTop = 90;
            scrollEl.dispatchEvent(new Event('scroll', { bubbles: true }));
            return scrollEl.scrollTop;
          })()`);
          expect(scrolledTop).toBeGreaterThan(20);
          await sleep(80);

          // Pan back to origin so `acp-far-stream` and `acp-far-sticky` re-enter culled state
          for (let i = 0; i < 4; i += 1) {
            await dragPanBy(850, 80);
          }
          await sleep(120);
          const backAtOrigin = await getSnapshot();
          expect(backAtOrigin.culledIds).toContain('acp-far-stream');
          expect(backAtOrigin.culledIds).toContain('acp-far-sticky');

          // Stream new ACP replies while both cards are offscreen-culled
          const streamMsgA = 'Offscreen background ACP stream delivered to scrolled card.';
          const streamMsgB = 'Offscreen background ACP stream delivered to sticky card.';
          await page.evalJson(`(() => {
            window.dispatchEvent(new CustomEvent('pulse-hub:preview-acp-event', {
              detail: [
                { sessionId: 'acp-far-stream', kind: 'textChunk', text: ${JSON.stringify(streamMsgA)} },
                { sessionId: 'acp-far-stream', kind: 'turnFinished', stopReason: 'end_turn' },
                { sessionId: 'acp-far-sticky', kind: 'textChunk', text: ${JSON.stringify(streamMsgB)} },
                { sessionId: 'acp-far-sticky', kind: 'turnFinished', stopReason: 'end_turn' }
              ]
            }));
            return true;
          })()`);
          await sleep(120);

          // Pan back to far cards and verify both streamed content and scroll preservation
          for (let i = 0; i < 4; i += 1) {
            await dragPanBy(-850, -80);
          }
          await sleep(160);
          const restoredFar = await getSnapshot();
          expect(restoredFar.unculledIds).toContain('acp-far-stream');
          expect(restoredFar.unculledIds).toContain('acp-far-sticky');
          expect(restoredFar.farStreamTimelineText).toContain(streamMsgA);
          expect(restoredFar.farStreamScrollTop).toBeGreaterThan(20);
          expect(restoredFar.farStickyTimelineText).toContain(streamMsgB);
          expect(restoredFar.farStickyNearBottom).toBe(true);

          await saveShot('issue-325-offscreen-restored-far-cards.png');

          // 7. Verify Fit-to-View works across all 21 stage cards
          await page.evalJson(`(() => {
            document.querySelector('[data-testid="canvas-fit-view-btn"]')?.click();
            return true;
          })()`);
          await sleep(320);
          const afterFit = await getSnapshot();
          expect(afterFit.totalCards).toBe(22);
          await saveShot('issue-325-fit-to-view-22-cards.png');

          expect(page.errors).toEqual([]);
        });
      });
    },
    35000,
  );
});
