import React, { useEffect, useRef, useState } from 'react';
import { globalCanvasWorkerPool } from '../canvas-runtime/CanvasWorkerPool';
import {
  createThrottledPointerDispatcher,
  sanitizePointerCursor,
} from '../canvas-runtime/PointerInteraction';
import { mapClientPointToCardLocal } from '../canvas-runtime/Viewport';
import { WORKER_HEARTBEAT_TIMEOUT_MS } from '../canvas-runtime/WorkerHost';
import type { DesignTokens } from '../theme/tokens';

interface CanvasCardProps {
  widgetId: string;
  code: string;
  width: number;
  height: number;
  state: Record<string, unknown>;
  tokens: DesignTokens;
  windowHidden: boolean;
  lowPower: boolean;
  pointerEventsEnabled?: boolean;
  onPointerAction?: (actionId: string) => void;
}

export const CanvasCard: React.FC<CanvasCardProps> = ({
  widgetId,
  code,
  width,
  height,
  state,
  tokens,
  windowHidden,
  lowPower,
  pointerEventsEnabled = true,
  onPointerAction,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasElRef = useRef<HTMLCanvasElement | null>(null);
  const frozenCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const widthRef = useRef<number>(width);
  widthRef.current = width;
  const heightRef = useRef<number>(height);
  heightRef.current = height;
  const stateRef = useRef<Record<string, unknown>>(state);
  stateRef.current = state;
  const tokensRef = useRef<DesignTokens>(tokens);
  tokensRef.current = tokens;
  const onPointerActionRef = useRef(onPointerAction);
  onPointerActionRef.current = onPointerAction;
  const pointerEventsEnabledRef = useRef(pointerEventsEnabled);
  pointerEventsEnabledRef.current = pointerEventsEnabled;
  const pointerDispatcherRef = useRef<ReturnType<typeof createThrottledPointerDispatcher> | null>(
    null,
  );

  const [frozen, setFrozen] = useState(false);
  const [frozenBitmap, setFrozenBitmap] = useState<ImageBitmap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fps, setFps] = useState<number>(0);

  // Draw frozen ImageBitmap onto static canvas when worker is evicted/hidden (0 FPS, 0 Worker memory)
  useEffect(() => {
    if ((!frozen && !windowHidden) || !frozenBitmap || !frozenCanvasRef.current) return;
    const c = frozenCanvasRef.current;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(width * dpr);
    c.height = Math.round(height * dpr);
    const ctx2d = c.getContext('2d');
    if (ctx2d) {
      ctx2d.clearRect(0, 0, c.width, c.height);
      ctx2d.drawImage(frozenBitmap, 0, 0, c.width, c.height);
    }
  }, [frozen, windowHidden, frozenBitmap, width, height]);

  // Freeze worker when window is hidden
  useEffect(() => {
    if (windowHidden) {
      if (workerRef.current) {
        globalCanvasWorkerPool.freeze(widgetId);
      }
      setFrozen(true);
      setFps(0);
    } else if (frozen) {
      setFrozen(false);
    }
  }, [windowHidden, widgetId, frozen]);

  // Imperatively create a fresh <canvas> per effect run so React StrictMode double-mount
  // and freeze/thaw never call transferControlToOffscreen() twice on the same element.
  useEffect(() => {
    if (frozen || windowHidden) return;
    const host = hostRef.current;
    if (!host) return;

    const canvas = document.createElement('canvas');
    canvas.style.width = `${widthRef.current}px`;
    canvas.style.height = `${heightRef.current}px`;
    canvas.style.display = 'block';
    canvas.style.borderRadius = '10px';
    canvasElRef.current = canvas;
    host.replaceChildren(canvas);

    if (typeof canvas.transferControlToOffscreen !== 'function') {
      setError('OffscreenCanvas not supported in this WebView');
      return;
    }

    let offscreen: OffscreenCanvas;
    try {
      offscreen = canvas.transferControlToOffscreen();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return;
    }

    const worker = new Worker(
      new URL('../workers/canvas-sandbox.worker.ts', import.meta.url),
      { type: 'module' },
    );
    workerRef.current = worker;
    setError(null);

    let pingSeq = 0;
    let pendingPong = false;
    let heartbeatTimeout: number | null = null;
    let freezeRequested = false;
    let snapshotSettled = false;
    let terminatePending = false;
    let terminateGraceTimer: number | null = null;
    let workerTerminated = false;

    const pointerDispatcher = createThrottledPointerDispatcher({
      emit: (msg) => {
        if (workerTerminated) return;
        try {
          worker.postMessage(msg);
        } catch {
          // Worker may already be terminating
        }
      },
    });
    pointerDispatcherRef.current = pointerDispatcher;

    const cleanupTimers = () => {
      pointerDispatcher.dispose();
      window.clearInterval(heartbeatInterval);
      if (heartbeatTimeout !== null) {
        window.clearTimeout(heartbeatTimeout);
        heartbeatTimeout = null;
      }
    };

    const forceTerminateWorker = () => {
      if (workerTerminated) return;
      workerTerminated = true;
      if (terminateGraceTimer !== null) {
        window.clearTimeout(terminateGraceTimer);
        terminateGraceTimer = null;
      }
      cleanupTimers();
      worker.terminate();
      if (workerRef.current === worker) {
        workerRef.current = null;
      }
    };

    const heartbeatInterval = window.setInterval(() => {
      if (pendingPong) return;
      pingSeq += 1;
      pendingPong = true;
      worker.postMessage({ type: 'ping', id: pingSeq });
      heartbeatTimeout = window.setTimeout(() => {
        globalCanvasWorkerPool.release(widgetId);
        workerRef.current = null;
        setError(`Worker killed: exceeded ${WORKER_HEARTBEAT_TIMEOUT_MS}ms heartbeat timeout`);
        setFps(0);
      }, WORKER_HEARTBEAT_TIMEOUT_MS);
    }, 1000);

    globalCanvasWorkerPool.register(
      widgetId,
      {
        requestFreeze: () => {
          freezeRequested = true;
          try {
            worker.postMessage({ type: 'visibility', hidden: true });
            worker.postMessage({ type: 'snapshot' });
          } catch {
            // Worker may already be terminating
          }
        },
        terminate: () => {
          cleanupTimers();
          if (freezeRequested && !snapshotSettled) {
            terminatePending = true;
            // Allow up to 45ms for zero-copy ImageBitmap snapshot before hard terminate
            terminateGraceTimer = window.setTimeout(forceTerminateWorker, 45);
          } else {
            forceTerminateWorker();
          }
        },
      },
      () => {
        setFrozen(true);
        setFps(0);
      },
    );

    worker.onmessage = (
      ev: MessageEvent<{
        type: string;
        fps?: number;
        error?: string;
        bitmap?: ImageBitmap;
        cursor?: string;
        actionId?: string;
      }>,
    ) => {
      if (ev.data.type === 'pong') {
        pendingPong = false;
        if (heartbeatTimeout !== null) {
          window.clearTimeout(heartbeatTimeout);
          heartbeatTimeout = null;
        }
        return;
      }
      if (ev.data.type === 'snapshot' && ev.data.bitmap) {
        snapshotSettled = true;
        setFrozenBitmap((prev) => {
          prev?.close();
          return ev.data.bitmap ?? null;
        });
        if (terminatePending) {
          forceTerminateWorker();
        }
        return;
      }
      if (ev.data.type === 'pointer-effect') {
        if (typeof ev.data.cursor === 'string') {
          const safeCursor = sanitizePointerCursor(ev.data.cursor);
          if (safeCursor) {
            canvas.style.cursor = safeCursor === 'default' ? '' : safeCursor;
          }
        }
        if (typeof ev.data.actionId === 'string' && ev.data.actionId) {
          onPointerActionRef.current?.(ev.data.actionId);
        }
        return;
      }
      if (ev.data.type === 'metrics' && typeof ev.data.fps === 'number') {
        setFps(ev.data.fps);
        return;
      }
      if (ev.data.type === 'error') {
        setError(ev.data.error ?? 'Canvas worker error');
        setFps(0);
      }
    };

    worker.onerror = (ev) => {
      setError(ev.message || 'Canvas worker crashed');
      setFps(0);
    };

    const toLocalCoords = (clientX: number, clientY: number) =>
      mapClientPointToCardLocal(
        clientX,
        clientY,
        canvas.getBoundingClientRect(),
        widthRef.current,
        heightRef.current,
      );

    let pointerCapturedId: number | null = null;

    const releaseCanvasPointerCapture = () => {
      if (pointerCapturedId !== null && typeof canvas.releasePointerCapture === 'function') {
        try {
          if (
            typeof canvas.hasPointerCapture !== 'function' ||
            canvas.hasPointerCapture(pointerCapturedId)
          ) {
            canvas.releasePointerCapture(pointerCapturedId);
          }
        } catch {
          // Ignore if already released
        }
        pointerCapturedId = null;
      }
    };

    const handlePointerMove = (e: PointerEvent) => {
      if (workerTerminated || !pointerEventsEnabledRef.current) return;
      const { x, y } = toLocalCoords(e.clientX, e.clientY);
      pointerDispatcher.pushMove(x, y, e.button, e.buttons);
    };

    const handlePointerDown = (e: PointerEvent) => {
      if (workerTerminated || !pointerEventsEnabledRef.current) return;
      globalCanvasWorkerPool.touch(widgetId);
      if (e.button !== 0) return;
      if (typeof canvas.setPointerCapture === 'function') {
        try {
          canvas.setPointerCapture(e.pointerId);
          pointerCapturedId = e.pointerId;
        } catch {
          pointerCapturedId = null;
        }
      }
      const { x, y } = toLocalCoords(e.clientX, e.clientY);
      pointerDispatcher.sendDown(x, y, e.button, e.buttons);
    };

    const handlePointerUp = (e: PointerEvent) => {
      if (workerTerminated) return;
      const wasCaptured = pointerCapturedId === e.pointerId;
      if (wasCaptured) {
        releaseCanvasPointerCapture();
      }
      if (!pointerEventsEnabledRef.current) return;
      if (e.button !== 0) return;
      const { x, y } = toLocalCoords(e.clientX, e.clientY);
      pointerDispatcher.sendUp(x, y, e.button, e.buttons);
    };

    const handlePointerCancel = (e: PointerEvent) => {
      if (pointerCapturedId === e.pointerId) {
        releaseCanvasPointerCapture();
      }
      if (workerTerminated) return;
      canvas.style.cursor = '';
      if (!pointerEventsEnabledRef.current) return;
      const { x, y } = toLocalCoords(e.clientX, e.clientY);
      pointerDispatcher.sendLeave(x, y, e.button);
    };

    const handleClick = (e: MouseEvent) => {
      if (workerTerminated || !pointerEventsEnabledRef.current) return;
      globalCanvasWorkerPool.touch(widgetId);
      const { x, y } = toLocalCoords(e.clientX, e.clientY);
      pointerDispatcher.sendClick(x, y, e.button);
    };

    const handlePointerLeave = (e: PointerEvent) => {
      if (workerTerminated || pointerCapturedId !== null) return;
      canvas.style.cursor = '';
      if (!pointerEventsEnabledRef.current) return;
      const { x, y } = toLocalCoords(e.clientX, e.clientY);
      pointerDispatcher.sendLeave(x, y, e.button);
    };

    canvas.addEventListener('pointermove', handlePointerMove);
    canvas.addEventListener('pointerdown', handlePointerDown);
    canvas.addEventListener('pointerup', handlePointerUp);
    canvas.addEventListener('pointercancel', handlePointerCancel);
    canvas.addEventListener('click', handleClick);
    canvas.addEventListener('pointerleave', handlePointerLeave);

    worker.postMessage(
      {
        type: 'init',
        canvas: offscreen,
        code,
        width: widthRef.current,
        height: heightRef.current,
        dpr: window.devicePixelRatio || 1,
        state: stateRef.current,
        tokens: tokensRef.current,
      },
      [offscreen],
    );

    return () => {
      releaseCanvasPointerCapture();
      canvas.removeEventListener('pointermove', handlePointerMove);
      canvas.removeEventListener('pointerdown', handlePointerDown);
      canvas.removeEventListener('pointerup', handlePointerUp);
      canvas.removeEventListener('pointercancel', handlePointerCancel);
      canvas.removeEventListener('click', handleClick);
      canvas.removeEventListener('pointerleave', handlePointerLeave);
      pointerDispatcherRef.current = null;
      cleanupTimers();
      globalCanvasWorkerPool.release(widgetId);
      if (!terminatePending) {
        forceTerminateWorker();
      }
      canvasElRef.current = null;
      host.replaceChildren();
    };
  }, [widgetId, code, frozen, windowHidden]);

  // Dynamically update OffscreenCanvas backing size & DPR without tearing down the worker
  useEffect(() => {
    const canvas = canvasElRef.current;
    if (canvas) {
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    }
    if (frozen || windowHidden) return;
    workerRef.current?.postMessage({
      type: 'resize',
      width,
      height,
      dpr: window.devicePixelRatio || 1,
    });
  }, [width, height, frozen, windowHidden]);

  // Re-sync DPR when window moves between displays with different pixel ratios
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    let media: MediaQueryList | null = null;
    const onDprChange = () => {
      if (!frozen && !windowHidden) {
        workerRef.current?.postMessage({
          type: 'resize',
          width: widthRef.current,
          height: heightRef.current,
          dpr: window.devicePixelRatio || 1,
        });
      }
      subscribe();
    };
    const subscribe = () => {
      media?.removeEventListener('change', onDprChange);
      media = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      media.addEventListener('change', onDprChange);
    };
    subscribe();
    return () => {
      media?.removeEventListener('change', onDprChange);
    };
  }, [frozen, windowHidden]);

  useEffect(() => {
    if (!pointerEventsEnabled) {
      if (canvasElRef.current) {
        canvasElRef.current.style.cursor = '';
      }
      pointerDispatcherRef.current?.sendLeave(0, 0, 0);
    }
  }, [pointerEventsEnabled]);

  useEffect(() => {
    workerRef.current?.postMessage({ type: 'visibility', hidden: windowHidden, lowPower });
  }, [windowHidden, lowPower]);

  useEffect(() => {
    workerRef.current?.postMessage({ type: 'tokens', tokens });
  }, [tokens]);

  useEffect(() => {
    if (frozen && !windowHidden) {
      setFrozen(false);
      return;
    }
    globalCanvasWorkerPool.touch(widgetId);
    workerRef.current?.postMessage({ type: 'state', state });
  }, [state, widgetId, frozen, windowHidden]);

  const handleThaw = () => {
    if (!frozen || windowHidden) return;
    setFrozen(false);
  };

  const isFrozen = frozen || windowHidden;

  return (
    <div
      className="canvas-card-wrap"
      data-worker-frozen={isFrozen ? 'true' : 'false'}
      onClick={handleThaw}
    >
      {error ? (
        <div className="canvas-card-error">{error}</div>
      ) : isFrozen ? (
        <canvas
          ref={frozenCanvasRef}
          style={{ width, height, display: 'block', borderRadius: 10 }}
        />
      ) : (
        <div ref={hostRef} style={{ width, height }} />
      )}
      <span className="canvas-fps-pill">{isFrozen ? 'FROZEN · 0 FPS' : `${fps} FPS`}</span>
    </div>
  );
};
