import React, { useEffect, useRef, useState } from 'react';
import { globalCanvasWorkerPool } from '../canvas-runtime/CanvasWorkerPool';
import { WORKER_HEARTBEAT_TIMEOUT_MS } from '../canvas-runtime/WorkerHost';

interface CanvasCardProps {
  widgetId: string;
  code: string;
  width: number;
  height: number;
  state: Record<string, unknown>;
  windowHidden: boolean;
}

export const CanvasCard: React.FC<CanvasCardProps> = ({
  widgetId,
  code,
  width,
  height,
  state,
  windowHidden,
}) => {
  const liveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const frozenCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const [canvasKey, setCanvasKey] = useState(0);
  const [frozen, setFrozen] = useState(false);
  const [frozenBitmap, setFrozenBitmap] = useState<ImageBitmap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fps, setFps] = useState<number>(0);

  // Draw frozen ImageBitmap onto static canvas when worker is evicted/hidden (0 FPS, 0 Worker memory)
  useEffect(() => {
    if (!frozen || !frozenBitmap || !frozenCanvasRef.current) return;
    const c = frozenCanvasRef.current;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(width * dpr);
    c.height = Math.round(height * dpr);
    const ctx2d = c.getContext('2d');
    if (ctx2d) {
      ctx2d.clearRect(0, 0, c.width, c.height);
      ctx2d.drawImage(frozenBitmap, 0, 0, c.width, c.height);
    }
  }, [frozen, frozenBitmap, width, height]);

  // Freeze worker when window is hidden
  useEffect(() => {
    if (windowHidden) {
      if (workerRef.current) {
        workerRef.current.postMessage({ type: 'snapshot' });
        globalCanvasWorkerPool.freeze(widgetId);
      }
      setFps(0);
    } else if (frozen) {
      setFrozen(false);
      setCanvasKey((k) => k + 1);
    }
  }, [windowHidden, widgetId]);

  useEffect(() => {
    if (frozen || windowHidden) return;
    const canvas = liveCanvasRef.current;
    if (!canvas) return;

    if (typeof canvas.transferControlToOffscreen !== 'function') {
      setError('OffscreenCanvas not supported in this environment');
      return;
    }

    const offscreen = canvas.transferControlToOffscreen();
    const worker = new Worker(
      new URL('../workers/canvas-sandbox.worker.ts', import.meta.url),
      { type: 'module' },
    );
    workerRef.current = worker;

    let pingSeq = 0;
    let pendingPong = false;
    let heartbeatTimeout: number | null = null;

    const cleanupTimers = () => {
      window.clearInterval(heartbeatInterval);
      if (heartbeatTimeout !== null) {
        window.clearTimeout(heartbeatTimeout);
        heartbeatTimeout = null;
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
          try {
            worker.postMessage({ type: 'snapshot' });
          } catch {
            // Worker may already be terminating
          }
        },
        terminate: () => {
          cleanupTimers();
          worker.terminate();
          if (workerRef.current === worker) {
            workerRef.current = null;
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
        setFrozenBitmap((prev) => {
          prev?.close();
          return ev.data.bitmap ?? null;
        });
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

    worker.postMessage(
      {
        type: 'init',
        canvas: offscreen,
        code,
        width,
        height,
        dpr: window.devicePixelRatio || 1,
        state,
      },
      [offscreen],
    );

    return () => {
      cleanupTimers();
      globalCanvasWorkerPool.release(widgetId);
    };
  }, [widgetId, code, width, height, canvasKey, frozen, windowHidden]);

  useEffect(() => {
    if (frozen && !windowHidden) {
      setFrozen(false);
      setCanvasKey((k) => k + 1);
      return;
    }
    globalCanvasWorkerPool.touch(widgetId);
    workerRef.current?.postMessage({ type: 'state', state });
  }, [state, widgetId]);

  const handleThaw = () => {
    if (!frozen || windowHidden) return;
    setFrozen(false);
    setCanvasKey((k) => k + 1);
  };

  return (
    <div className="canvas-card-wrap" onClick={handleThaw}>
      {error ? (
        <div className="canvas-card-error">{error}</div>
      ) : frozen ? (
        <canvas
          ref={frozenCanvasRef}
          style={{ width, height, display: 'block', borderRadius: 10 }}
        />
      ) : (
        <canvas
          key={canvasKey}
          ref={liveCanvasRef}
          style={{ width, height, display: 'block', borderRadius: 10 }}
        />
      )}
      <span className="canvas-fps-pill">{frozen ? 'FROZEN · 0 FPS' : `${fps} FPS`}</span>
    </div>
  );
};
