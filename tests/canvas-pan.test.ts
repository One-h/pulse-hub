import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { describe, expect, it, vi } from 'vitest';
import { panViewport, toCssTransform, zoomViewportAt } from '../src/canvas-runtime/Viewport';
import { HybridCanvas, isCanvasPanTarget } from '../src/components/HybridCanvas';
import type { WidgetBundleDto } from '../src/generated/protocol';
import { THEMES } from '../src/theme/tokens';

function findChromeExecutable(): string | null {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  const candidates: string[] = [];
  if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    );
    const pwCache = path.join(os.homedir(), 'Library/Caches/ms-playwright');
    if (fs.existsSync(pwCache)) {
      const dirs = fs.readdirSync(pwCache).filter((d) => d.startsWith('chromium-')).sort().reverse();
      for (const dir of dirs) {
        candidates.push(
          path.join(
            pwCache,
            dir,
            'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
          ),
          path.join(pwCache, dir, 'chrome-mac/Chromium.app/Contents/MacOS/Chromium'),
        );
      }
    }
  } else if (process.platform === 'linux') {
    candidates.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser');
    const pwCache = path.join(os.homedir(), '.cache/ms-playwright');
    if (fs.existsSync(pwCache)) {
      const dirs = fs.readdirSync(pwCache).filter((d) => d.startsWith('chromium-')).sort().reverse();
      for (const dir of dirs) {
        candidates.push(path.join(pwCache, dir, 'chrome-linux/chrome'));
      }
    }
  } else if (process.platform === 'win32') {
    candidates.push(
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    );
  }
  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  return null;
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForJson<T>(url: string, timeoutMs = 25000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return (await res.json()) as T;
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

class MiniCdpClient {
  private ws!: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();
  private readonly listeners = new Map<string, Array<(params: unknown) => void>>();

  constructor(private readonly wsUrl: string) {}

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', (err) => reject(err));
      this.ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data)) as {
          id?: number;
          method?: string;
          params?: unknown;
          result?: unknown;
          error?: { message?: string };
        };
        if (msg.id && this.pending.has(msg.id)) {
          const entry = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          if (msg.error) entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else entry.resolve(msg.result);
        } else if (msg.method) {
          for (const fn of this.listeners.get(msg.method) ?? []) fn(msg.params);
        }
      });
    });
  }

  on(method: string, fn: (params: unknown) => void): void {
    const list = this.listeners.get(method) ?? [];
    list.push(fn);
    this.listeners.set(method, list);
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout on ${method}`));
      }, 15000);
      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
  }
}

function makeFakeElement(classes: string[]): EventTarget {
  return {
    classList: {
      contains: (token: string) => classes.includes(token),
    },
  } as unknown as EventTarget;
}

function parseTransform(transformStr: string): { x: number; y: number; scale: number } {
  const translateMatch = transformStr.match(/translate3d\(([^,]+)px,\s*([^,]+)px,\s*0(?:px)?\)/);
  const scaleMatch = transformStr.match(/scale\(([^)]+)\)/);
  return {
    x: translateMatch ? Number(translateMatch[1]) : NaN,
    y: translateMatch ? Number(translateMatch[2]) : NaN,
    scale: scaleMatch ? Number(scaleMatch[1]) : 1,
  };
}

function makeSampleBundle(id = 'com.pulsehub.pan-sample'): WidgetBundleDto {
  return {
    package: {
      manifest: {
        schemaVersion: '1.0',
        id,
        name: 'Sample Card',
        version: '1.0.0',
        author: 'pulse-hub',
        renderer: 'schema',
        defaultSize: { w: 320, h: 200 },
        topics: ['system.pulse'],
        sources: [],
        permissions: { network: [] },
        configSchema: {},
        actions: [],
      },
      logicJs: null,
      viewHtml: null,
    },
    layout: {
      canvasId: 'default',
      widgetId: id,
      x: 80,
      y: 80,
      w: 320,
      h: 200,
      visible: true,
      zIndex: 1,
    },
    state: {
      widgetId: id,
      state: { title: 'Sample Card', badge: 'ok' },
      updatedAt: 1765000000000,
    },
  };
}

describe('L1: Canvas Stage Pointer Pass-Through & Pan Target Contract', () => {
  it('sets pointer-events: none on .hybrid-canvas-stage and pointer-events: auto on .widget-frame in CSS', () => {
    const css = [
      fs.readFileSync(path.join(process.cwd(), 'src/styles/canvas.css'), 'utf8'),
      fs.readFileSync(path.join(process.cwd(), 'src/styles/widget-frame.css'), 'utf8'),
    ].join('\n');

    const rootBlock = css.match(/\.hybrid-canvas-root\s*\{[^}]*\}/)?.[0] ?? '';
    expect(rootBlock).toMatch(/touch-action:\s*none/);

    const panModeBlock = css.match(/\.hybrid-canvas-root\.mode-pan\s*\{[^}]*\}/)?.[0] ?? '';
    expect(panModeBlock).toMatch(/cursor:\s*grab/);

    const interactingBlock =
      css.match(/\.hybrid-canvas-root\.canvas-interacting\s*\{[^}]*\}/)?.[0] ?? '';
    expect(interactingBlock).toMatch(/user-select:\s*none/);

    const stageBlock = css.match(/\.hybrid-canvas-stage\s*\{[^}]*\}/)?.[0] ?? '';
    expect(stageBlock).toMatch(/pointer-events:\s*none/);

    const widgetBlock = css.match(/\.widget-frame\s*\{[^}]*\}/)?.[0] ?? '';
    expect(widgetBlock).toMatch(/pointer-events:\s*auto/);
  });

  it('recognizes .hybrid-canvas-root and .hybrid-canvas-stage as valid pan targets while excluding card elements', () => {
    const rootTarget = makeFakeElement(['hybrid-canvas-root']);
    const stageTarget = makeFakeElement(['hybrid-canvas-stage']);
    const cardTarget = makeFakeElement(['widget-frame']);
    const dragBarTarget = makeFakeElement(['widget-drag-bar']);
    const contentTarget = makeFakeElement(['widget-content']);

    expect(isCanvasPanTarget(rootTarget, rootTarget)).toBe(true);
    expect(isCanvasPanTarget(stageTarget, rootTarget)).toBe(true);
    expect(isCanvasPanTarget(rootTarget, stageTarget)).toBe(true);

    expect(isCanvasPanTarget(cardTarget, rootTarget)).toBe(false);
    expect(isCanvasPanTarget(dragBarTarget, rootTarget)).toBe(false);
    expect(isCanvasPanTarget(contentTarget, rootTarget)).toBe(false);
    expect(isCanvasPanTarget(null, rootTarget)).toBe(false);
  });

  it('renders .hybrid-canvas-stage inside .hybrid-canvas-root and preserves zoom scale during subsequent pans', () => {
    const html = renderToStaticMarkup(
      React.createElement(HybridCanvas, {
        activeCanvasId: 'default',
        bundles: [makeSampleBundle()],
        states: {},
        tokens: THEMES.obsidian,
        viewport: { offsetX: 48, offsetY: -24, scale: 0.75 },
        toolMode: 'pan',
        spaceHeld: false,
        effectiveMode: 'pan',
        windowHidden: false,
        lowPower: false,
        pulseSignal: null,
        runningActionKey: null,
        lastActionOutcome: null,
        onViewportChange: vi.fn(),
        onChangeToolMode: vi.fn(),
        onSpaceHeldChange: vi.fn(),
        onLayoutChange: vi.fn(),
        onOpenConfig: vi.fn(),
        onTriggerAction: vi.fn(),
        onTriggerActionById: vi.fn().mockReturnValue({ ok: true }),
        onSandboxStateUpdate: vi.fn(),
        onRemixWidget: vi.fn(),
        onRemoveFromCanvas: vi.fn(),
        onExportWidget: vi.fn(),
        onDeleteWidget: vi.fn(),
      }),
    );

    expect(html).toContain('hybrid-canvas-root');
    expect(html).toContain('mode-pan');
    expect(html).toContain('class="hybrid-canvas-stage"');
    expect(html).toContain('translate3d(48px, -24px, 0) scale(0.75)');
    expect(html).toContain('data-widget-id="com.pulsehub.pan-sample"');

    const zoomedOut = zoomViewportAt({ offsetX: 0, offsetY: 0, scale: 1 }, 0.75, 400, 300);
    const pannedAfterZoom = panViewport(zoomedOut, 120, -65);
    expect(pannedAfterZoom.scale).toBe(0.75);
    expect(pannedAfterZoom.offsetX).toBeCloseTo(zoomedOut.offsetX + 120, 4);
    expect(pannedAfterZoom.offsetY).toBeCloseTo(zoomedOut.offsetY - 65, 4);
    expect(toCssTransform(pannedAfterZoom)).toContain('scale(0.75)');
  });
});

describe('L2: Real Browser Main Canvas Pan, Zoom+Pan & Card Interaction Regression', () => {
  const chromeBin = findChromeExecutable();
  const maybeIt = chromeBin ? it : it.skip;

  maybeIt(
    'pans canvas smoothly from empty space before and after zoom without breaking card drag or content clicks',
    async () => {
      const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-hub-l2-pan-'));
      const vitePort = await getFreePort();
      const viteServer = await createServer({
        root: process.cwd(),
        cacheDir: path.join(userDataDir, 'vite-cache'),
        logLevel: 'silent',
        server: {
          host: '127.0.0.1',
          port: vitePort,
          strictPort: true,
        },
      });
      await viteServer.listen();
      const appUrl = `http://127.0.0.1:${vitePort}/`;

      const cdpPort = await getFreePort();
      let chromeProc: ChildProcess | null = null;
      let cdp: MiniCdpClient | null = null;

      try {
        chromeProc = spawn(
          chromeBin!,
          [
            '--headless=new',
            '--disable-gpu',
            '--no-sandbox',
            '--disable-dev-shm-usage',
            '--hide-scrollbars',
            `--remote-debugging-port=${cdpPort}`,
            `--user-data-dir=${userDataDir}`,
            '--window-size=1280,800',
            'about:blank',
          ],
          { stdio: 'ignore' },
        );

        await waitForJson<unknown[]>(`http://127.0.0.1:${cdpPort}/json/list`, 25000);
        const targets = await fetch(`http://127.0.0.1:${cdpPort}/json/list`).then(
          (r) => r.json() as Promise<Array<{ type: string; webSocketDebuggerUrl?: string }>>,
        );
        const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (!page?.webSocketDebuggerUrl) throw new Error('Missing CDP page target');

        cdp = new MiniCdpClient(page.webSocketDebuggerUrl);
        await cdp.connect();

        const runtimeErrors: string[] = [];
        await cdp.send('Page.enable');
        await cdp.send('Runtime.enable');
        cdp.on('Runtime.exceptionThrown', (params) => {
          const p = params as { exceptionDetails?: { text?: string } };
          runtimeErrors.push(p.exceptionDetails?.text ?? 'exception');
        });
        cdp.on('Runtime.consoleAPICalled', (params) => {
          const p = params as { type?: string; args?: Array<{ value?: unknown; description?: string }> };
          if (p.type === 'error') {
            runtimeErrors.push((p.args ?? []).map((a) => a.value ?? a.description ?? '').join(' '));
          }
        });

        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: 1280,
          height: 800,
          deviceScaleFactor: 1,
          mobile: false,
        });

        const loadDone = new Promise<void>((resolve) =>
          cdp!.on('Page.loadEventFired', () => resolve()),
        );
        await cdp.send('Page.navigate', { url: appUrl });
        await Promise.race([loadDone, new Promise((r) => setTimeout(r, 8000))]);

        // Wait for HybridCanvas and at least one widget-frame to render
        const deadline = Date.now() + 10000;
        let ready = false;
        while (Date.now() < deadline) {
          const check = (await cdp.send('Runtime.evaluate', {
            returnByValue: true,
            expression: `Boolean(document.querySelector('.hybrid-canvas-stage') && document.querySelector('.widget-frame'))`,
          })) as { result?: { value?: boolean } };
          if (check.result?.value) {
            ready = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 100));
        }
        expect(ready).toBe(true);

        const getStageSnapshot = async () => {
          const res = (await cdp!.send('Runtime.evaluate', {
            returnByValue: true,
            expression: `(() => {
              const stage = document.querySelector('.hybrid-canvas-stage');
              const root = document.querySelector('.hybrid-canvas-root');
              const frames = Array.from(document.querySelectorAll('.widget-frame'));
              const firstFrame = frames[0];
              const dragBar = firstFrame?.querySelector('.widget-drag-bar');
              const content = firstFrame?.querySelector('.widget-content');
              const frameRects = frames.map((el) => {
                const r = el.getBoundingClientRect();
                return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
              });
              const dockRects = Array.from(document.querySelectorAll('.hud-dock, .bottom-dock')).map((el) => {
                const r = el.getBoundingClientRect();
                return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
              });
              // Find an empty canvas coordinate inside viewport (away from cards and docks)
              let emptyPt = null;
              for (let y = 120; y <= 620 && !emptyPt; y += 20) {
                for (let x = 60; x <= 1220 && !emptyPt; x += 20) {
                  const hits = [...frameRects, ...dockRects].some(
                    (r) => x >= r.left - 8 && x <= r.right + 8 && y >= r.top - 8 && y <= r.bottom + 8,
                  );
                  if (!hits) {
                    const hitEl = document.elementFromPoint(x, y);
                    if (hitEl === root) {
                      emptyPt = { x, y, hitClass: hitEl.className };
                    }
                  }
                }
              }
              const dbRect = dragBar?.getBoundingClientRect();
              const contentRect = content?.getBoundingClientRect();
              return {
                stageTransform: stage?.style.transform ?? '',
                stagePointerEvents: stage ? getComputedStyle(stage).pointerEvents : '',
                framePointerEvents: firstFrame ? getComputedStyle(firstFrame).pointerEvents : '',
                emptyPt,
                firstFrameStyle: firstFrame ? { left: firstFrame.style.left, top: firstFrame.style.top } : null,
                dragBarPt: dbRect ? { x: dbRect.left + 40, y: dbRect.top + dbRect.height / 2 } : null,
                contentPt: contentRect
                  ? { x: contentRect.left + contentRect.width / 2, y: contentRect.top + contentRect.height / 2 }
                  : null,
              };
            })()`,
          })) as {
            result?: {
              value?: {
                stageTransform: string;
                stagePointerEvents: string;
                framePointerEvents: string;
                emptyPt: { x: number; y: number; hitClass: string } | null;
                firstFrameStyle: { left: string; top: string } | null;
                dragBarPt: { x: number; y: number } | null;
                contentPt: { x: number; y: number } | null;
              };
            };
          };
          return res.result?.value;
        };

        const dispatchDrag = async (
          startX: number,
          startY: number,
          dx: number,
          dy: number,
          button: 'left' | 'middle' = 'left',
        ) => {
          const buttonsMask = button === 'middle' ? 4 : 1;
          await cdp!.send('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x: startX,
            y: startY,
            button,
            buttons: buttonsMask,
            clickCount: 1,
          });
          await cdp!.send('Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: startX + dx / 2,
            y: startY + dy / 2,
            button,
            buttons: buttonsMask,
          });
          await cdp!.send('Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: startX + dx,
            y: startY + dy,
            button,
            buttons: buttonsMask,
          });
          await cdp!.send('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x: startX + dx,
            y: startY + dy,
            button,
            buttons: 0,
            clickCount: 1,
          });
          await new Promise((r) => setTimeout(r, 80));
        };

        const initial = await getStageSnapshot();
        expect(initial?.stagePointerEvents).toBe('none');
        expect(initial?.framePointerEvents).toBe('auto');
        expect(initial?.emptyPt).not.toBeNull();

        // 1. Select mode (default V): card drag moves card without panning canvas, and content drag does not pan
        const initialT = parseTransform(initial!.stageTransform);
        const dragPt = initial!.dragBarPt!;
        const frameBeforeDrag = initial!.firstFrameStyle!;
        await dispatchDrag(dragPt.x, dragPt.y, 40, 40);

        const afterCardDrag = await getStageSnapshot();
        const afterCardDragT = parseTransform(afterCardDrag!.stageTransform);
        expect(afterCardDragT.x).toBeCloseTo(initialT.x, 1);
        expect(afterCardDragT.y).toBeCloseTo(initialT.y, 1);
        expect(afterCardDrag!.firstFrameStyle).not.toEqual(frameBeforeDrag);

        const contentPt = afterCardDrag!.contentPt!;
        await dispatchDrag(contentPt.x, contentPt.y, 60, 60);
        const afterContentClick = await getStageSnapshot();
        const afterContentClickT = parseTransform(afterContentClick!.stageTransform);
        expect(afterContentClickT.x).toBeCloseTo(afterCardDragT.x, 1);
        expect(afterContentClickT.y).toBeCloseTo(afterCardDragT.y, 1);

        // 2. Select mode empty-space marquee does not pan canvas
        const emptyPt = afterContentClick!.emptyPt!;
        await dispatchDrag(emptyPt.x, emptyPt.y, 80, 60);
        const afterMarquee = await getStageSnapshot();
        const afterMarqueeT = parseTransform(afterMarquee!.stageTransform);
        expect(afterMarqueeT.x).toBeCloseTo(afterContentClickT.x, 1);
        expect(afterMarqueeT.y).toBeCloseTo(afterContentClickT.y, 1);

        // 3. Middle-button pan in empty space works even in Select mode
        await dispatchDrag(emptyPt.x, emptyPt.y, 60, 40, 'middle');
        const afterMiddlePan = await getStageSnapshot();
        const afterMiddlePanT = parseTransform(afterMiddlePan!.stageTransform);
        expect(afterMiddlePanT.x).toBeCloseTo(afterMarqueeT.x + 60, 1);
        expect(afterMiddlePanT.y).toBeCloseTo(afterMarqueeT.y + 40, 1);

        // 4. Space temporary pan in empty space works in Select mode
        await cdp.send('Input.dispatchKeyEvent', {
          type: 'keyDown',
          key: ' ',
          code: 'Space',
          windowsVirtualKeyCode: 32,
          nativeVirtualKeyCode: 32,
        });
        await new Promise((r) => setTimeout(r, 40));
        await dispatchDrag(afterMiddlePan!.emptyPt!.x, afterMiddlePan!.emptyPt!.y, 50, 30);
        await cdp.send('Input.dispatchKeyEvent', {
          type: 'keyUp',
          key: ' ',
          code: 'Space',
          windowsVirtualKeyCode: 32,
          nativeVirtualKeyCode: 32,
        });
        await new Promise((r) => setTimeout(r, 40));

        const afterSpacePan = await getStageSnapshot();
        const afterSpacePanT = parseTransform(afterSpacePan!.stageTransform);
        expect(afterSpacePanT.x).toBeCloseTo(afterMiddlePanT.x + 50, 1);
        expect(afterSpacePanT.y).toBeCloseTo(afterMiddlePanT.y + 30, 1);

        // 5. Hand mode (H): pan empty canvas space at 100% zoom, then zoom & pan again
        await cdp.send('Runtime.evaluate', {
          returnByValue: true,
          expression: `document.querySelector('[data-canvas-mode-btn="pan"]')?.click()`,
        });
        await new Promise((r) => setTimeout(r, 40));

        const beforeHandPan = await getStageSnapshot();
        const beforeHandPanT = parseTransform(beforeHandPan!.stageTransform);
        await dispatchDrag(beforeHandPan!.emptyPt!.x, beforeHandPan!.emptyPt!.y, 130, 75);

        const afterPan = await getStageSnapshot();
        const afterPanT = parseTransform(afterPan!.stageTransform);
        expect(afterPanT.x).toBeCloseTo(beforeHandPanT.x + 130, 1);
        expect(afterPanT.y).toBeCloseTo(beforeHandPanT.y + 75, 1);
        expect(afterPanT.scale).toBeCloseTo(1, 3);

        // Zoom canvas with wheel, then pan empty canvas space again
        await cdp.send('Input.dispatchMouseEvent', {
          type: 'mouseWheel',
          x: afterPan!.emptyPt!.x,
          y: afterPan!.emptyPt!.y,
          deltaX: 0,
          deltaY: 120,
        });
        await new Promise((r) => setTimeout(r, 80));

        const afterZoom = await getStageSnapshot();
        const afterZoomT = parseTransform(afterZoom!.stageTransform);
        expect(afterZoomT.scale).toBeLessThan(1);
        expect(afterZoom?.emptyPt).not.toBeNull();

        await dispatchDrag(afterZoom!.emptyPt!.x, afterZoom!.emptyPt!.y, -90, 50);
        const afterZoomPan = await getStageSnapshot();
        const afterZoomPanT = parseTransform(afterZoomPan!.stageTransform);
        expect(afterZoomPanT.scale).toBeCloseTo(afterZoomT.scale, 4);
        expect(afterZoomPanT.x).toBeCloseTo(afterZoomT.x - 90, 1);
        expect(afterZoomPanT.y).toBeCloseTo(afterZoomT.y + 50, 1);

        expect(runtimeErrors).toEqual([]);
      } finally {
        cdp?.close();
        chromeProc?.kill('SIGTERM');
        await viteServer.close();
        await new Promise((r) => setTimeout(r, 150));
        try {
          fs.rmSync(userDataDir, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
    },
    45000,
  );
});
