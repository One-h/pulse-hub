import React, { useEffect, useRef, useState } from 'react';
import { WORKER_HEARTBEAT_TIMEOUT_MS } from '../canvas-runtime/WorkerHost';

interface CanvasCardProps {
  code: string;
  width: number;
  height: number;
  state: Record<string, unknown>;
  windowHidden: boolean;
}

export const CanvasCard: React.FC<CanvasCardProps> = ({
  code,
  width,
  height,
  state,
  windowHidden,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const transferredRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [fps, setFps] = useState<number>(0);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || transferredRef.current) return;

    if (typeof canvas.transferControlToOffscreen !== 'function') {
      setError('OffscreenCanvas not supported in this environment');
      return;
    }

    const offscreen = canvas.transferControlToOffscreen();
    transferredRef.current = true;

    const worker = new Worker(
      new URL('../workers/canvas-sandbox.worker.ts', import.meta.url),
      { type: 'module' },
    );
    workerRef.current = worker;

    let pingSeq = 0;
    let pendingPong = false;
    let heartbeatTimeout: number | null = null;

    const heartbeatInterval = window.setInterval(() => {
      if (pendingPong) return;
      pingSeq += 1;
      pendingPong = true;
      worker.postMessage({ type: 'ping', id: pingSeq });
      heartbeatTimeout = window.setTimeout(() => {
        worker.terminate();
        setError(`Worker killed: exceeded ${WORKER_HEARTBEAT_TIMEOUT_MS}ms heartbeat timeout`);
        setFps(0);
      }, WORKER_HEARTBEAT_TIMEOUT_MS);
    }, 1000);

    worker.onmessage = (
      ev: MessageEvent<{
        type: string;
        fps?: number;
        error?: string;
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
      window.clearInterval(heartbeatInterval);
      if (heartbeatTimeout !== null) window.clearTimeout(heartbeatTimeout);
      worker.terminate();
      workerRef.current = null;
    };
  }, [code, width, height]);

  useEffect(() => {
    workerRef.current?.postMessage({ type: 'state', state });
  }, [state]);

  useEffect(() => {
    workerRef.current?.postMessage({ type: 'visibility', hidden: windowHidden });
    if (windowHidden) setFps(0);
  }, [windowHidden]);

  return (
    <div className="canvas-card-wrap">
      {error ? (
        <div className="canvas-card-error">{error}</div>
      ) : (
        <canvas ref={canvasRef} style={{ width, height, display: 'block', borderRadius: 10 }} />
      )}
      <span className="canvas-fps-pill">{fps} FPS</span>
    </div>
  );
};
