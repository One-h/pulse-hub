import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'vite';
import { describe, expect, it } from 'vitest';
import {
  computeArrivalGlowIntensity,
  computePulseCurvePoints,
  computePulseFrameState,
  computePulseScreenEndpoints,
  drawFiberOpticPulseBeam,
  easeOutCubic,
  enqueueActivePulse,
  evaluateCubicBezier,
  MAX_CONCURRENT_PULSES,
  PULSE_ARRIVAL_DURATION_MS,
  PULSE_COMET_SPAN,
  PULSE_TOTAL_DURATION_MS,
  PULSE_TRAVEL_DURATION_MS,
  resolvePulsePalette,
  sampleCubicBezierSegment,
  type PulseCanvas2DContext,
  type PulseGradientLike,
} from '../src/canvas-runtime/pulseBeam';
import { WIDGET_FRAME_BORDER_PX } from '../src/canvas-runtime/cardGeometry';
import { THEMES, THEME_LIST } from '../src/theme/tokens';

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

interface RecordedStroke {
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  ops: Array<{ op: string; args: number[] }>;
}

interface RecordedFill {
  fillStyle: string | CanvasGradient | CanvasPattern;
  arcs: Array<{ x: number; y: number; r: number }>;
}

function createMockCanvasContext(): {
  ctx: PulseCanvas2DContext;
  strokes: RecordedStroke[];
  fills: RecordedFill[];
  bezierCalls: number[][];
} {
  let currentOps: Array<{ op: string; args: number[] }> = [];
  let currentArcs: Array<{ x: number; y: number; r: number }> = [];
  const strokes: RecordedStroke[] = [];
  const fills: RecordedFill[] = [];
  const bezierCalls: number[][] = [];

  const makeGradient = (): PulseGradientLike => ({
    addColorStop: () => {},
  });

  const ctx: PulseCanvas2DContext = {
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    save: () => {},
    restore: () => {},
    beginPath: () => {
      currentOps = [];
      currentArcs = [];
    },
    closePath: () => {},
    moveTo: (x, y) => {
      currentOps.push({ op: 'moveTo', args: [x, y] });
    },
    lineTo: (x, y) => {
      currentOps.push({ op: 'lineTo', args: [x, y] });
    },
    bezierCurveTo: (cp1x, cp1y, cp2x, cp2y, x, y) => {
      bezierCalls.push([cp1x, cp1y, cp2x, cp2y, x, y]);
      currentOps.push({ op: 'bezierCurveTo', args: [cp1x, cp1y, cp2x, cp2y, x, y] });
    },
    arc: (x, y, radius) => {
      currentArcs.push({ x, y, r: radius });
    },
    stroke: () => {
      strokes.push({
        strokeStyle: ctx.strokeStyle,
        lineWidth: ctx.lineWidth,
        ops: [...currentOps],
      });
    },
    fill: () => {
      fills.push({
        fillStyle: ctx.fillStyle,
        arcs: [...currentArcs],
      });
    },
    clearRect: () => {},
    setTransform: () => {},
    createLinearGradient: makeGradient,
    createRadialGradient: makeGradient,
  };

  return { ctx, strokes, fills, bezierCalls };
}

describe('L1: Cubic Bezier Fiber-Optic Pulse Math & Rendering Primitive', () => {
  it('evaluateCubicBezier returns exact endpoints at t=0 and t=1 and clamps out-of-range inputs', () => {
    const p0 = { x: 640, y: 34 };
    const p1 = { x: 640, y: 200 };
    const p2 = { x: 200, y: 200 };
    const p3 = { x: 200, y: 366 };

    expect(evaluateCubicBezier(p0, p1, p2, p3, 0)).toEqual(p0);
    expect(evaluateCubicBezier(p0, p1, p2, p3, 1)).toEqual(p3);
    expect(evaluateCubicBezier(p0, p1, p2, p3, -0.5)).toEqual(p0);
    expect(evaluateCubicBezier(p0, p1, p2, p3, 1.5)).toEqual(p3);
  });

  it('evaluateCubicBezier deviates from the linear chord on S-curves (fixing the straight-line dot bug)', () => {
    // Symmetric HUD-to-card S-curve: chord crosses inflection at t=0.5, while t=0.25 and t=0.75 bow away
    const symP0 = { x: 640, y: 34 };
    const symP1 = { x: 640, y: 217 };
    const symP2 = { x: 200, y: 217 };
    const symP3 = { x: 200, y: 400 };

    const q1 = evaluateCubicBezier(symP0, symP1, symP2, symP3, 0.25);
    const chordQ1 = {
      x: symP0.x + (symP3.x - symP0.x) * 0.25,
      y: symP0.y + (symP3.y - symP0.y) * 0.25,
    };
    const distQ1 = Math.hypot(q1.x - chordQ1.x, q1.y - chordQ1.y);
    expect(distQ1).toBeGreaterThan(35);

    const q3 = evaluateCubicBezier(symP0, symP1, symP2, symP3, 0.75);
    const chordQ3 = {
      x: symP0.x + (symP3.x - symP0.x) * 0.75,
      y: symP0.y + (symP3.y - symP0.y) * 0.75,
    };
    expect(Math.hypot(q3.x - chordQ3.x, q3.y - chordQ3.y)).toBeGreaterThan(35);

    // Asymmetric S-curve: even the t=0.5 midpoint deviates strongly from the linear chord midpoint
    const asymP0 = { x: 0, y: 0 };
    const asymP1 = { x: 0, y: 220 };
    const asymP2 = { x: 120, y: 0 };
    const asymP3 = { x: 300, y: 120 };
    const midBezier = evaluateCubicBezier(asymP0, asymP1, asymP2, asymP3, 0.5);
    const midChord = { x: (asymP0.x + asymP3.x) / 2, y: (asymP0.y + asymP3.y) / 2 };
    expect(Math.hypot(midBezier.x - midChord.x, midBezier.y - midChord.y)).toBeGreaterThan(50);
  });

  it('sampleCubicBezierSegment preserves exact bounds, step count, and monotonicity on monotonic S-curves', () => {
    // Left-to-right descending S-curve
    const p0 = { x: 100, y: 40 };
    const p1 = { x: 100, y: 200 };
    const p2 = { x: 420, y: 200 };
    const p3 = { x: 420, y: 360 };

    const seg = sampleCubicBezierSegment(p0, p1, p2, p3, 0.2, 0.4, 16);
    expect(seg).toHaveLength(17);
    expect(seg[0]).toEqual(evaluateCubicBezier(p0, p1, p2, p3, 0.2));
    expect(seg[16]).toEqual(evaluateCubicBezier(p0, p1, p2, p3, 0.4));

    for (let i = 0; i < seg.length; i += 1) {
      expect(seg[i].x).toBeGreaterThanOrEqual(p0.x);
      expect(seg[i].x).toBeLessThanOrEqual(p3.x);
      expect(seg[i].y).toBeGreaterThanOrEqual(p0.y);
      expect(seg[i].y).toBeLessThanOrEqual(p3.y);
      if (i > 0) {
        expect(seg[i].x).toBeGreaterThanOrEqual(seg[i - 1].x);
        expect(seg[i].y).toBeGreaterThanOrEqual(seg[i - 1].y);
      }
    }

    // Right-to-left descending S-curve (monotonic decreasing x, monotonic increasing y)
    const revP0 = { x: 640, y: 34 };
    const revP1 = { x: 640, y: 217 };
    const revP2 = { x: 200, y: 217 };
    const revP3 = { x: 200, y: 400 };
    const revSeg = sampleCubicBezierSegment(revP0, revP1, revP2, revP3, 0.15, 0.85, 20);
    expect(revSeg).toHaveLength(21);
    for (let i = 1; i < revSeg.length; i += 1) {
      expect(revSeg[i].x).toBeLessThanOrEqual(revSeg[i - 1].x);
      expect(revSeg[i].y).toBeGreaterThanOrEqual(revSeg[i - 1].y);
    }

    // Degenerate/inverted range & clamping edge cases
    expect(sampleCubicBezierSegment(p0, p1, p2, p3, 0.5, 0.5, 10)).toEqual([
      evaluateCubicBezier(p0, p1, p2, p3, 0.5),
    ]);
    expect(sampleCubicBezierSegment(p0, p1, p2, p3, 0.7, 0.2, 10)).toEqual([
      evaluateCubicBezier(p0, p1, p2, p3, 0.7),
    ]);
    const clampedSeg = sampleCubicBezierSegment(p0, p1, p2, p3, -1, 2, 0);
    expect(clampedSeg).toEqual([p0, p3]);
  });

  it('transitions cleanly through easeOutCubic travel, ~300ms arrival glow, and 0 FPS completion', () => {
    expect(easeOutCubic(0)).toBe(0);
    expect(easeOutCubic(0.5)).toBeCloseTo(0.875, 6);
    expect(easeOutCubic(1)).toBe(1);

    const startFrame = computePulseFrameState(0);
    expect(startFrame.active).toBe(true);
    expect(startFrame.phase).toBe('travel');
    expect(startFrame.headT).toBe(0);
    expect(startFrame.isArriving).toBe(false);

    const midTravel = computePulseFrameState(PULSE_TRAVEL_DURATION_MS * 0.5);
    expect(midTravel.phase).toBe('travel');
    expect(midTravel.headT).toBeCloseTo(0.875, 5);
    expect(midTravel.headT - midTravel.tailT).toBeCloseTo(PULSE_COMET_SPAN, 5);
    expect(midTravel.arrivalGlowIntensity).toBe(0);

    const peakArrival = computePulseFrameState(
      PULSE_TRAVEL_DURATION_MS + PULSE_ARRIVAL_DURATION_MS * 0.18,
    );
    expect(peakArrival.active).toBe(true);
    expect(peakArrival.phase).toBe('arrival');
    expect(peakArrival.isArriving).toBe(true);
    expect(peakArrival.arrivalGlowIntensity).toBeCloseTo(1, 4);

    const doneFrame = computePulseFrameState(PULSE_TOTAL_DURATION_MS);
    expect(doneFrame.active).toBe(false);
    expect(doneFrame.phase).toBe('done');
    expect(doneFrame.guideOpacity).toBe(0);
    expect(doneFrame.cometOpacity).toBe(0);
    expect(doneFrame.arrivalGlowIntensity).toBe(0);
    expect(doneFrame.isArriving).toBe(false);

    expect(computeArrivalGlowIntensity(0)).toBe(0);
    expect(computeArrivalGlowIntensity(1)).toBe(0);
    expect(computePulseFrameState(-5).active).toBe(false);
  });

  it('aligns endpoints with outer card top-border center under pan/zoom and coalesces/caps active pulses', () => {
    const layout = { x: 100, y: 120, w: 320, h: 200 };
    const viewport = { offsetX: 40, offsetY: -20, scale: 1.5 };
    const { start, end, cardRect } = computePulseScreenEndpoints(layout, viewport, 1280);

    expect(start).toEqual({ x: 640, y: 34 });
    expect(cardRect.left).toBe(40 + 100 * 1.5);
    expect(cardRect.top).toBe(-20 + 120 * 1.5);
    expect(cardRect.width).toBe((320 + WIDGET_FRAME_BORDER_PX) * 1.5);
    expect(end.x).toBeCloseTo(cardRect.left + cardRect.width / 2, 6);
    expect(end.y).toBeCloseTo(cardRect.top, 6);

    const curve = computePulseCurvePoints(start, end);
    expect(curve[0]).toEqual(start);
    expect(curve[3]).toEqual(end);

    // Coalescing within 90ms replaces previous trigger for same widget
    let q = enqueueActivePulse([], { widgetId: 'w1', color: '#7c8cf8', startedAt: 100 });
    q = enqueueActivePulse(q, { widgetId: 'w1', color: '#7c8cf8', startedAt: 140 });
    expect(q).toHaveLength(1);
    expect(q[0].startedAt).toBe(140);

    // Enforces MAX_CONCURRENT_PULSES cap
    for (let i = 0; i < MAX_CONCURRENT_PULSES + 5; i += 1) {
      q = enqueueActivePulse(q, {
        widgetId: `other-${i}`,
        color: '#7c8cf8',
        startedAt: 200 + i * 10,
      });
    }
    expect(q).toHaveLength(MAX_CONCURRENT_PULSES);
  });

  it('harmonizes pulse palette across all 4 themes and renders comet strictly at evaluated Bezier coordinates', () => {
    for (const theme of THEME_LIST) {
      const palette = resolvePulsePalette(theme.colors.accent, theme.mode);
      expect(palette.guideAlpha).toBeGreaterThanOrEqual(0.1);
      expect(palette.guideAlpha).toBeLessThanOrEqual(0.15);
    }

    const curve = computePulseCurvePoints({ x: 640, y: 34 }, { x: 200, y: 400 });
    const frameState = computePulseFrameState(120);
    const expectedHead = evaluateCubicBezier(
      curve[0],
      curve[1],
      curve[2],
      curve[3],
      frameState.headT,
    );
    const linearChordHead = {
      x: curve[0].x + (curve[3].x - curve[0].x) * frameState.headT,
      y: curve[0].y + (curve[3].y - curve[0].y) * frameState.headT,
    };
    expect(Math.hypot(expectedHead.x - linearChordHead.x, expectedHead.y - linearChordHead.y)).toBeGreaterThan(20);

    const { ctx, strokes, fills, bezierCalls } = createMockCanvasContext();
    drawFiberOpticPulseBeam(ctx, {
      curve,
      frameState,
      cardRect: { left: 40, top: 400, width: 320, height: 232 },
      scale: 1,
      accentColor: THEMES.obsidian.colors.accent,
      mode: 'dark',
    });

    // Faint 1px guide track was drawn along exact Bezier control points
    expect(bezierCalls).toHaveLength(1);
    expect(strokes[0].lineWidth).toBe(1);
    expect(String(strokes[0].strokeStyle)).toContain('rgba(124, 140, 248,');

    // Comet head bloom and optical tip are centered on the evaluated Bezier head, NOT the chord
    const headTipArc = fills.flatMap((f) => f.arcs).find((a) => Math.abs(a.r - 1.6) < 0.01);
    expect(headTipArc).toBeDefined();
    expect(headTipArc!.x).toBeCloseTo(expectedHead.x, 4);
    expect(headTipArc!.y).toBeCloseTo(expectedHead.y, 4);

    // Arrival phase draws top-border shimmer anchored at cardRect.top + 0.5
    const arrivalMock = createMockCanvasContext();
    const arrivalFrame = computePulseFrameState(PULSE_TRAVEL_DURATION_MS + 60);
    drawFiberOpticPulseBeam(arrivalMock.ctx, {
      curve,
      frameState: arrivalFrame,
      cardRect: { left: 40, top: 400, width: 320, height: 232 },
      scale: 1,
      accentColor: THEMES.paper.colors.accent,
      mode: 'light',
    });
    const shimmerLine = arrivalMock.strokes.find((s) => s.lineWidth === 2);
    expect(shimmerLine).toBeDefined();
    expect(shimmerLine!.ops[0].args[1]).toBeCloseTo(400.5, 4);

    // Inactive frame emits zero canvas commands
    const idleMock = createMockCanvasContext();
    drawFiberOpticPulseBeam(idleMock.ctx, {
      curve,
      frameState: computePulseFrameState(PULSE_TOTAL_DURATION_MS + 50),
      cardRect: { left: 40, top: 400, width: 320, height: 232 },
      scale: 1,
      accentColor: THEMES.amber.colors.accent,
      mode: 'dark',
    });
    expect(idleMock.strokes).toHaveLength(0);
    expect(idleMock.fills).toHaveLength(0);
  });
});

describe('L2/L3: Real Browser Fiber-Optic Pulse, Arrival Glow, Reduced Motion & 0 FPS Idle', () => {
  const chromeBin = findChromeExecutable();
  const maybeIt = chromeBin ? it : it.skip;

  maybeIt(
    'renders curved fiber-optic pulse + top-border arrival glow in real browser, honors reduced-motion, and drops cleanly to 0 FPS',
    async () => {
      const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-hub-l2-beam-'));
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
            runtimeErrors.push(
              (p.args ?? []).map((a) => String(a.value ?? a.description ?? '')).join(' '),
            );
          }
        });

        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: 1280,
          height: 800,
          deviceScaleFactor: 1,
          mobile: false,
        });

        // Instrument main-thread window.requestAnimationFrame before page scripts execute
        await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
          source: `(() => {
            window.__pulseTestRafCount = 0;
            const origRaf = window.requestAnimationFrame.bind(window);
            window.requestAnimationFrame = (cb) => {
              window.__pulseTestRafCount += 1;
              return origRaf(cb);
            };
          })();`,
        });

        // Place pulse-radar lower on the canvas so its HUD-to-card Bezier curve bows widely off the straight chord
        await cdp.send('Page.navigate', { url: appUrl });
        await new Promise((r) => setTimeout(r, 400));
        await cdp.send('Runtime.evaluate', {
          returnByValue: true,
          expression: `(() => {
            localStorage.setItem('pulse-hub:preview:layouts-by-canvas', JSON.stringify({
              default: [
                { canvasId: 'default', widgetId: 'com.pulsehub.pulse-radar', x: 60, y: 380, w: 340, h: 200, visible: true, zIndex: 1 },
                { canvasId: 'default', widgetId: 'com.pulsehub.service-metrics', x: 820, y: 360, w: 300, h: 180, visible: true, zIndex: 2 }
              ]
            }));
          })()`,
        });
        const reloadDone = new Promise<void>((resolve) => {
          cdp!.on('Page.loadEventFired', () => resolve());
        });
        await cdp.send('Page.reload', { ignoreCache: true });
        await Promise.race([reloadDone, new Promise((r) => setTimeout(r, 10000))]);
        await new Promise((r) => setTimeout(r, 900));

        const triggerAndObservePulse = async () => {
          const res = (await cdp!.send('Runtime.evaluate', {
            awaitPromise: true,
            returnByValue: true,
            expression: `(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              const openBtn = document.querySelector('button[title="设置 (⌘,)"]');
              if (!openBtn) throw new Error('Settings button not found');
              openBtn.click();
              await sleep(60);

              const tabs = Array.from(document.querySelectorAll('.settings-tab-btn'));
              const debugTab = tabs.find((b) => b.textContent?.includes('本地服务'));
              if (!debugTab) throw new Error('Debug tab not found');
              debugTab.click();
              await sleep(40);

              const pushBtn = Array.from(document.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('发送测试 Push 数据'),
              );
              const closeBtn = document.querySelector('button[aria-label="关闭设置"]');
              if (!pushBtn || !closeBtn) throw new Error('Push or close button not found');

              const cardEl = document.querySelector('[data-widget-id="com.pulsehub.pulse-radar"]');
              const brandEl = document.querySelector('.hud-brand-mark');
              const dockEl = document.querySelector('.hud-dock');
              const cardRect = cardEl.getBoundingClientRect();
              const brandRect = brandEl.getBoundingClientRect();
              const dockRect = dockEl.getBoundingClientRect();
              const p0 = {
                x: brandRect.left + brandRect.width / 2,
                y: dockRect.bottom - 2,
              };
              const cx = cardRect.left + cardRect.width / 2;
              const cy = cardRect.top + cardRect.height / 2;
              const dx = p0.x - cx;
              const dyCenter = p0.y - cy;
              const hw = Math.max(1, cardRect.width / 2 - 1);
              const hh = Math.max(1, cardRect.height / 2 - 1);
              const edgeT = Math.min(
                Math.abs(dx) > 1e-6 ? hw / Math.abs(dx) : Infinity,
                Math.abs(dyCenter) > 1e-6 ? hh / Math.abs(dyCenter) : Infinity,
              );
              const p3 = { x: cx + dx * edgeT, y: cy + dyCenter * edgeT };
              const dy = p3.y - p0.y;
              const signY = dy >= 0 ? 1 : -1;
              const bendY = Math.max(44, Math.abs(dy) * 0.48);
              const p1 = { x: p0.x, y: p0.y + signY * bendY };
              const p2 = {
                x: p3.x,
                y: p3.y - signY * Math.min(bendY, Math.max(24, Math.abs(dy) * 0.45)),
              };
              const evalBezier = (t) => {
                const u = 1 - t;
                return {
                  x: u*u*u*p0.x + 3*u*u*t*p1.x + 3*u*t*t*p2.x + t*t*t*p3.x,
                  y: u*u*u*p0.y + 3*u*u*t*p1.y + 3*u*t*t*p2.y + t*t*t*p3.y,
                };
              };

              const canvas = document.querySelector('canvas.global-pulse-canvas');
              const ctx = canvas.getContext('2d');
              const sampleMaxAlphaBox = (cx, cy, radius) => {
                const x0 = Math.max(0, Math.round(cx - radius));
                const y0 = Math.max(0, Math.round(cy - radius));
                const size = radius * 2 + 1;
                const data = ctx.getImageData(x0, y0, size, size).data;
                let maxA = 0;
                for (let i = 3; i < data.length; i += 4) {
                  if (data[i] > maxA) maxA = data[i];
                }
                return maxA;
              };
              const canvasTotalNonZeroPixels = () => {
                if (canvas.width === 0 || canvas.height === 0) return 0;
                const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
                let count = 0;
                for (let i = 3; i < data.length; i += 4) {
                  if (data[i] > 0) count += 1;
                }
                return count;
              };

              window.__pulseTestRafCount = 0;
              pushBtn.click();
              closeBtn.click();

              // Sample t=0.25 on Bezier curve vs t=0.25 on straight chord (far apart on S-curve)
              const curvePt = evalBezier(0.25);
              const chordPt = {
                x: p0.x + (p3.x - p0.x) * 0.25,
                y: p0.y + (p3.y - p0.y) * 0.25,
              };

              let maxCurveAlpha = 0;
              let maxChordAlpha = 0;
              let sawArrivalAttr = false;
              let sawNonEmptyCanvas = false;

              const startAt = performance.now();
              while (performance.now() - startAt < 1000) {
                if (canvas.width > 0 && canvas.height > 0) {
                  const ca = sampleMaxAlphaBox(curvePt.x, curvePt.y, 6);
                  const la = sampleMaxAlphaBox(chordPt.x, chordPt.y, 4);
                  if (ca > maxCurveAlpha) maxCurveAlpha = ca;
                  if (la > maxChordAlpha) maxChordAlpha = la;
                  if (!sawNonEmptyCanvas && (ca > 0 || sampleMaxAlphaBox(p3.x, p3.y, 8) > 0)) {
                    sawNonEmptyCanvas = true;
                  }
                }
                if (cardEl.getAttribute('data-pulse-arrival') === 'true') {
                  sawArrivalAttr = true;
                }
                await sleep(20);
              }

              const afterSettlePixels = canvasTotalNonZeroPixels();
              const arrivalAfterSettle = cardEl.getAttribute('data-pulse-arrival');
              const rafCountDuringPulse = window.__pulseTestRafCount;

              await sleep(350);
              const rafDeltaWhileIdle = window.__pulseTestRafCount - rafCountDuringPulse;

              return {
                maxCurveAlpha,
                maxChordAlpha,
                sawArrivalAttr,
                sawNonEmptyCanvas,
                afterSettlePixels,
                arrivalAfterSettle,
                rafCountDuringPulse,
                rafDeltaWhileIdle,
                chordSeparationPx: Math.hypot(curvePt.x - chordPt.x, curvePt.y - chordPt.y),
              };
            })()`,
          })) as {
            result?: {
              value?: {
                maxCurveAlpha: number;
                maxChordAlpha: number;
                sawArrivalAttr: boolean;
                sawNonEmptyCanvas: boolean;
                afterSettlePixels: number;
                arrivalAfterSettle: string | null;
                rafCountDuringPulse: number;
                rafDeltaWhileIdle: number;
                chordSeparationPx: number;
              };
            };
          };
          return res.result?.value;
        };

        // 1. Normal motion: verify curved Bezier rendering, zero straight-line dot, arrival glow, and 0 FPS idle
        const normalRun = await triggerAndObservePulse();
        expect(normalRun).toBeDefined();
        expect(normalRun!.chordSeparationPx).toBeGreaterThan(20);
        expect(normalRun!.sawNonEmptyCanvas).toBe(true);
        expect(normalRun!.maxCurveAlpha).toBeGreaterThan(0);
        expect(normalRun!.maxChordAlpha).toBe(0);
        expect(normalRun!.sawArrivalAttr).toBe(true);
        expect(normalRun!.afterSettlePixels).toBe(0);
        expect(normalRun!.arrivalAfterSettle).toBeNull();
        expect(normalRun!.rafCountDuringPulse).toBeGreaterThan(10);
        expect(normalRun!.rafDeltaWhileIdle).toBe(0);

        // 2. Reduced motion: skip traveling comet (0 rAF frames, blank canvas) + brief border highlight
        await cdp.send('Emulation.setEmulatedMedia', {
          features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
        });
        const reducedRun = await triggerAndObservePulse();
        expect(reducedRun).toBeDefined();
        expect(reducedRun!.rafCountDuringPulse).toBe(0);
        expect(reducedRun!.rafDeltaWhileIdle).toBe(0);
        expect(reducedRun!.maxCurveAlpha).toBe(0);
        expect(reducedRun!.sawArrivalAttr).toBe(true);
        expect(reducedRun!.arrivalAfterSettle).toBeNull();

        // 3. Window hidden: immediately cancels in-flight rAF pulse and clears canvas to 0 FPS
        const hiddenResult = (await cdp.send('Runtime.evaluate', {
          awaitPromise: true,
          returnByValue: true,
          expression: `(async () => {
            const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
            document.querySelector('button[title="设置 (⌘,)"]')?.click();
            await sleep(50);
            Array.from(document.querySelectorAll('.settings-tab-btn'))
              .find((b) => b.textContent?.includes('本地服务'))
              ?.click();
            await sleep(30);
            const pushBtn = Array.from(document.querySelectorAll('button')).find((b) =>
              b.textContent?.includes('发送测试 Push 数据'),
            );
            const closeBtn = document.querySelector('button[aria-label="关闭设置"]');
            pushBtn?.click();
            closeBtn?.click();
            await sleep(90);

            let hiddenState = true;
            Object.defineProperty(document, 'hidden', {
              configurable: true,
              get: () => hiddenState,
            });
            document.dispatchEvent(new Event('visibilitychange'));
            await sleep(60);

            const canvas = document.querySelector('canvas.global-pulse-canvas');
            const ctx = canvas.getContext('2d');
            const data =
              canvas.width > 0 && canvas.height > 0
                ? ctx.getImageData(0, 0, canvas.width, canvas.height).data
                : [];
            let nonZero = 0;
            for (let i = 3; i < data.length; i += 4) {
              if (data[i] > 0) nonZero += 1;
            }
            const rafAtHide = window.__pulseTestRafCount;
            await sleep(260);
            const rafDeltaWhileHidden = window.__pulseTestRafCount - rafAtHide;

            hiddenState = false;
            document.dispatchEvent(new Event('visibilitychange'));
            await sleep(40);
            return { nonZero, rafDeltaWhileHidden };
          })()`,
        })) as { result?: { value?: { nonZero: number; rafDeltaWhileHidden: number } } };
        expect(hiddenResult.result?.value?.nonZero).toBe(0);
        expect(hiddenResult.result?.value?.rafDeltaWhileHidden).toBe(0);

        // 4. Switch across all 4 themes under normal motion without errors
        await cdp.send('Emulation.setEmulatedMedia', { features: [] });
        for (const themeId of ['paper', 'slate', 'amber', 'obsidian'] as const) {
          await cdp.send('Runtime.evaluate', {
            returnByValue: true,
            expression: `localStorage.setItem('pulse-hub:theme-id', ${JSON.stringify(themeId)})`,
          });
          const themeReloadDone = new Promise<void>((resolve) => {
            cdp!.on('Page.loadEventFired', () => resolve());
          });
          await cdp.send('Page.reload', { ignoreCache: true });
          await Promise.race([themeReloadDone, new Promise((r) => setTimeout(r, 10000))]);
          await new Promise((r) => setTimeout(r, 450));
          const themeRun = await triggerAndObservePulse();
          expect(themeRun?.maxCurveAlpha).toBeGreaterThan(0);
          expect(themeRun?.maxChordAlpha).toBe(0);
          expect(themeRun?.rafDeltaWhileIdle).toBe(0);
        }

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
    60000,
  );
});
