import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { describe, expect, it, vi } from 'vitest';
import { App, getHudDragRegion } from '../src/App';
import { BottomDock } from '../src/components/BottomDock';
import {
  clampEdgeSizePercent,
  computePreviewSizePercent,
  computeSteppedEdgePercent,
  computeTargetInnerExtent,
  EdgeDrawerResizeHandle,
  getInwardResizeHandleSpec,
} from '../src/components/EdgeDrawerResizeHandle';
import type { EdgeDirection } from '../src/generated/protocol';
import { EDGE_DIRECTIONS } from '../src/theme/desktopConfig';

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

async function waitForJson<T>(url: string, timeoutMs = 10000): Promise<T> {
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

describe('L1: Edge Drawer Position Lock, Single Inward Resize Handle & Wheel Tooltip', () => {
  it('suppresses HUD and frameless drag regions when activeEdge !== null and restores them in standard mode', () => {
    expect(getHudDragRegion(null)).toBe('deep');
    for (const dir of EDGE_DIRECTIONS) {
      expect(getHudDragRegion(dir)).toBe('false');
    }

    const standardHtml = renderToStaticMarkup(
      React.createElement(App, {
        initialActiveEdge: null,
        initialFramelessGlass: true,
      }),
    );
    expect(standardHtml).toContain('data-edge-mode="standard"');
    expect(standardHtml).toContain('class="hud-dock hud-dock-minimal" data-tauri-drag-region="deep"');
    expect(standardHtml).toContain('class="hud-left" data-tauri-drag-region="deep"');
    expect(standardHtml).toContain('class="frameless-top-sensor" data-tauri-drag-region="deep"');
    expect(standardHtml).toContain('class="frameless-bar-drag" data-tauri-drag-region="deep"');
    expect(standardHtml).not.toContain('data-edge-resize-handle');

    const expectedInward: Record<EdgeDirection, { side: string; cursor: string }> = {
      left: { side: 'right', cursor: 'col-resize' },
      right: { side: 'left', cursor: 'col-resize' },
      top: { side: 'bottom', cursor: 'row-resize' },
      bottom: { side: 'top', cursor: 'row-resize' },
    };

    for (const dir of EDGE_DIRECTIONS) {
      const edgeHtml = renderToStaticMarkup(
        React.createElement(App, {
          initialActiveEdge: dir,
          initialFramelessGlass: true,
        }),
      );
      expect(edgeHtml).toContain(`data-edge-mode="${dir}"`);
      expect(edgeHtml).toContain('class="hud-dock hud-dock-minimal" data-tauri-drag-region="false"');
      expect(edgeHtml).toContain('class="hud-left" data-tauri-drag-region="false"');
      expect(edgeHtml).not.toContain('data-tauri-drag-region="deep"');

      const handleMatches = edgeHtml.match(/data-testid="edge-drawer-resize-handle"/g) ?? [];
      expect(handleMatches).toHaveLength(1);
      expect(edgeHtml).toContain(`data-edge-resize-handle="${dir}"`);
      expect(edgeHtml).toContain(`data-inward-side="${expectedInward[dir].side}"`);
      expect(edgeHtml).toContain(`cursor:${expectedInward[dir].cursor}`);
    }
  });

  it('computes single-axis resize deltas, keyboard steps, and 20%..60% clamping for all 4 edges', () => {
    expect(getInwardResizeHandleSpec(null)).toBeNull();
    expect(
      renderToStaticMarkup(
        React.createElement(EdgeDrawerResizeHandle, {
          activeEdge: null,
          currentSizePercent: 30,
          onResizeCommit: vi.fn(),
        }),
      ),
    ).toBe('');

    expect(clampEdgeSizePercent(10)).toBe(20);
    expect(clampEdgeSizePercent(85)).toBe(60);
    expect(clampEdgeSizePercent(Number.NaN)).toBe(20);

    // left: dragging right (+60px) grows width; right: dragging left (-60px) grows width
    expect(computeTargetInnerExtent('left', 400, 400, 460)).toBe(460);
    expect(computeTargetInnerExtent('right', 400, 900, 840)).toBe(460);
    // top: dragging down (+50px) grows height; bottom: dragging up (-50px) grows height
    expect(computeTargetInnerExtent('top', 280, 280, 330)).toBe(330);
    expect(computeTargetInnerExtent('bottom', 280, 520, 470)).toBe(330);

    // Preview percent clamping
    expect(computePreviewSizePercent('left', 30, 0, 500, 1000)).toBe(60);
    expect(computePreviewSizePercent('right', 30, 500, 900, 1000)).toBe(20);
    expect(computePreviewSizePercent('bottom', 35, 500, 400, 1000)).toBe(45);

    // Keyboard steps follow inward direction and clamp
    expect(computeSteppedEdgePercent('left', 30, 'ArrowRight', false)).toBe(32);
    expect(computeSteppedEdgePercent('left', 30, 'ArrowLeft', true)).toBe(25);
    expect(computeSteppedEdgePercent('right', 30, 'ArrowLeft', false)).toBe(32);
    expect(computeSteppedEdgePercent('right', 30, 'ArrowRight', true)).toBe(25);
    expect(computeSteppedEdgePercent('top', 35, 'ArrowDown', false)).toBe(37);
    expect(computeSteppedEdgePercent('bottom', 35, 'ArrowUp', true)).toBe(40);
    expect(computeSteppedEdgePercent('left', 30, 'Enter', false)).toBeNull();
  });

  it('renders clear wheel-scroll vs Cmd/Ctrl+Wheel zoom tooltip on adapted-mode badge in BottomDock', () => {
    const renderDock = (activeEdge: EdgeDirection) =>
      renderToStaticMarkup(
        React.createElement(BottomDock, {
          viewport: { offsetX: 0, offsetY: 0, scale: 1 },
          effectiveMode: 'select',
          selectedCount: 0,
          canvases: [{ id: 'default', name: '默认画布', sortOrder: 0 }],
          activeCanvasId: 'default',
          activeEdge,
          edgeAutoAdapt: true,
          bundles: [],
          galleryBusyId: null,
          onViewportChange: vi.fn(),
          onChangeToolMode: vi.fn(),
          onResetViewport: vi.fn(),
          onAutoLayout: vi.fn(),
          onSelectCanvas: vi.fn(),
          onCreateCanvas: vi.fn(),
          onRenameCanvas: vi.fn(),
          onDeleteCanvas: vi.fn(),
          onAddWidgetToCanvas: vi.fn(),
          onRemoveWidgetFromCanvas: vi.fn(),
          onInstallBuiltinWidget: vi.fn().mockResolvedValue(undefined),
          onInstallAllBuiltinWidgets: vi.fn().mockResolvedValue(undefined),
        }),
      );

    const leftDockHtml = renderDock('left');
    expect(leftDockHtml).toContain('单列适配');
    expect(leftDockHtml).toContain('⌘/Ctrl + 滚轮');
    expect(leftDockHtml).toContain('上下滚动适配列表');

    const topDockHtml = renderDock('top');
    expect(topDockHtml).toContain('横排适配');
    expect(topDockHtml).toContain('⌘/Ctrl + 滚轮');
    expect(topDockHtml).toContain('左右滚动适配列表');
  });
});

describe('L2: Real Browser Edge-Drawer Lock, Inward Resize & Restore Regression', () => {
  it('locks drag regions in edge preview, resizes inward handles with clamping, and restores standard mode cleanly', async () => {
    const chromeBin = findChromeExecutable();
    if (!chromeBin) {
      return;
    }

    const vitePort = await getFreePort();
    const cdpPort = await getFreePort();
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-hub-edge-resize-'));
    const server = await createServer({
      root: process.cwd(),
      server: { host: '127.0.0.1', port: vitePort, strictPort: true },
      logLevel: 'silent',
    });
    await server.listen();

    let chromeProc: ChildProcess | null = null;
    let cdp: MiniCdpClient | null = null;

    try {
      chromeProc = spawn(
        chromeBin,
        [
          '--headless=new',
          '--disable-gpu',
          '--no-sandbox',
          `--remote-debugging-port=${cdpPort}`,
          `--user-data-dir=${userDataDir}`,
          '--window-size=1280,800',
          'about:blank',
        ],
        { stdio: 'ignore' },
      );

      const targets = await waitForJson<Array<{ type: string; webSocketDebuggerUrl?: string }>>(
        `http://127.0.0.1:${cdpPort}/json/list`,
      );
      const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      expect(pageTarget?.webSocketDebuggerUrl).toBeTruthy();

      cdp = new MiniCdpClient(pageTarget!.webSocketDebuggerUrl!);
      await cdp.connect();

      const errors: string[] = [];
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');
      cdp.on('Runtime.exceptionThrown', (params) => {
        const p = params as { exceptionDetails?: { text?: string } };
        errors.push(`exception: ${p.exceptionDetails?.text ?? 'unknown'}`);
      });
      cdp.on('Runtime.consoleAPICalled', (params) => {
        const p = params as { type?: string; args?: Array<{ value?: unknown }> };
        if (p.type === 'error') {
          errors.push(`console.error: ${(p.args ?? []).map((a) => String(a.value ?? '')).join(' ')}`);
        }
      });

      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1280,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });

      const loadDone = new Promise((resolve) => cdp!.on('Page.loadEventFired', resolve));
      await cdp.send('Page.navigate', { url: `http://127.0.0.1:${vitePort}` });
      await Promise.race([loadDone, new Promise((r) => setTimeout(r, 10000))]);
      await new Promise((r) => setTimeout(r, 900));

      const evalJson = async <T,>(expression: string): Promise<T> => {
        const res = (await cdp!.send('Runtime.evaluate', {
          expression,
          returnByValue: true,
        })) as { result?: { value?: T } };
        return res.result?.value as T;
      };

      // Standard mode: drag region active, zero resize handles
      const initialCheck = await evalJson<{
        edgeMode: string | null;
        hudDrag: string | null;
        handleCount: number;
      }>(`(() => ({
        edgeMode: document.querySelector('.app-shell')?.getAttribute('data-edge-mode') ?? null,
        hudDrag: document.querySelector('.hud-dock')?.getAttribute('data-tauri-drag-region') ?? null,
        handleCount: document.querySelectorAll('[data-testid="edge-drawer-resize-handle"]').length,
      }))()`);
      expect(initialCheck).toEqual({
        edgeMode: 'standard',
        hudDrag: 'deep',
        handleCount: 0,
      });

      // Open Settings -> Desktop (托盘与快捷键) tab -> summon Left edge preview
      await evalJson(`(() => {
        const btn = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes('设置'));
        btn?.click();
      })()`);
      await new Promise((r) => setTimeout(r, 250));
      await evalJson(`(() => {
        const tab = Array.from(document.querySelectorAll('[role="tab"]')).find(t => t.textContent?.includes('托盘与快捷键'));
        tab?.click();
      })()`);
      await new Promise((r) => setTimeout(r, 250));
      await evalJson(`(() => {
        const slotBtn = document.querySelector('[data-edge-slot="left"] .edge-test-btn');
        slotBtn?.click();
      })()`);
      await new Promise((r) => setTimeout(r, 350));

      const leftState = await evalJson<{
        edgeMode: string | null;
        hudDrag: string | null;
        hudLeftDrag: string | null;
        handleCount: number;
        inwardSide: string | null;
        cursor: string;
        badgeTitle: string | null;
        handleRect: { left: number; right: number; top: number; bottom: number; width: number };
      }>(`(() => {
        const handle = document.querySelector('[data-testid="edge-drawer-resize-handle"]');
        const rect = handle.getBoundingClientRect();
        return {
          edgeMode: document.querySelector('.app-shell')?.getAttribute('data-edge-mode') ?? null,
          hudDrag: document.querySelector('.hud-dock')?.getAttribute('data-tauri-drag-region') ?? null,
          hudLeftDrag: document.querySelector('.hud-left')?.getAttribute('data-tauri-drag-region') ?? null,
          handleCount: document.querySelectorAll('[data-testid="edge-drawer-resize-handle"]').length,
          inwardSide: handle.getAttribute('data-inward-side'),
          cursor: getComputedStyle(handle).cursor,
          badgeTitle: document.querySelector('[data-testid="edge-adapted-badge"]')?.getAttribute('title') ?? null,
          handleRect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width },
        };
      })()`);

      expect(leftState.edgeMode).toBe('left');
      expect(leftState.hudDrag).toBe('false');
      expect(leftState.hudLeftDrag).toBe('false');
      expect(leftState.handleCount).toBe(1);
      expect(leftState.inwardSide).toBe('right');
      expect(leftState.cursor).toBe('col-resize');
      expect(leftState.badgeTitle).toContain('⌘/Ctrl + 滚轮');
      expect(leftState.handleRect.right).toBe(1280);
      expect(leftState.handleRect.top).toBe(0);
      expect(leftState.handleRect.bottom).toBe(800);

      // Drag the inward right handle using real CDP mouse events and verify persistence + clamping
      const dragStartX = Math.round(leftState.handleRect.left + leftState.handleRect.width / 2);
      const dragStartY = 400;
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: dragStartX,
        y: dragStartY,
        button: 'left',
        clickCount: 1,
      });
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: dragStartX + 200,
        y: dragStartY,
        button: 'left',
        buttons: 1,
      });
      await new Promise((r) => setTimeout(r, 80));

      const duringDrag = await evalJson<{
        resizingClass: boolean;
        bodyLocked: boolean;
        readout: string | null;
      }>(`(() => ({
        resizingClass: document.querySelector('[data-testid="edge-drawer-resize-handle"]')?.classList.contains('is-resizing') ?? false,
        bodyLocked: document.body.classList.contains('ph-edge-resizing-x'),
        readout: document.querySelector('.edge-resize-readout')?.textContent ?? null,
      }))()`);
      expect(duringDrag.resizingClass).toBe(true);
      expect(duringDrag.bodyLocked).toBe(true);
      expect(duringDrag.readout).toBe('46%');

      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: dragStartX + 200,
        y: dragStartY,
        button: 'left',
        clickCount: 1,
      });
      await new Promise((r) => setTimeout(r, 150));

      const afterDrag = await evalJson<{
        bodyLocked: boolean;
        persistedSizePercent: number | null;
      }>(`(() => {
        const raw = localStorage.getItem('pulse-hub:desktop-settings-preview');
        const parsed = raw ? JSON.parse(raw) : null;
        return {
          bodyLocked: document.body.classList.contains('ph-edge-resizing-x'),
          persistedSizePercent: parsed?.edgeSummon?.left?.sizePercent ?? null,
        };
      })()`);
      expect(afterDrag.bodyLocked).toBe(false);
      expect(afterDrag.persistedSizePercent).toBe(46);

      // Click 恢复 to return to standard floating mode
      await evalJson(`(() => {
        document.querySelector('.hud-status-pill')?.click();
      })()`);
      await new Promise((r) => setTimeout(r, 250));

      const restoredState = await evalJson<{
        edgeMode: string | null;
        hudDrag: string | null;
        handleCount: number;
      }>(`(() => ({
        edgeMode: document.querySelector('.app-shell')?.getAttribute('data-edge-mode') ?? null,
        hudDrag: document.querySelector('.hud-dock')?.getAttribute('data-tauri-drag-region') ?? null,
        handleCount: document.querySelectorAll('[data-testid="edge-drawer-resize-handle"]').length,
      }))()`);
      expect(restoredState).toEqual({
        edgeMode: 'standard',
        hudDrag: 'deep',
        handleCount: 0,
      });

      expect(errors).toEqual([]);
    } finally {
      cdp?.close();
      chromeProc?.kill('SIGTERM');
      await server.close();
      await new Promise((r) => setTimeout(r, 200));
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true });
      } catch {
        // Chrome may still be releasing temporary profile lock files
      }
    }
  }, 20000);
});
