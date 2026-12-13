import React, { useEffect, useRef, useState } from 'react';
import {
  shouldFreezeBeforeWorkerTeardown,
  transitionFreezeOnClick,
  transitionFreezeOnPoolEvict,
  transitionFreezeOnStateChange,
  transitionFreezeOnWindowVisibility,
  type CanvasFreezeReason,
} from '../canvas-runtime/canvasWorkerLifecycle';
import { globalCanvasWorkerPool } from '../canvas-runtime/CanvasWorkerPool';
import {
  createThrottledPointerDispatcher,
  sanitizePointerCursor,
} from '../canvas-runtime/PointerInteraction';
import { mapClientPointToCardLocal } from '../canvas-runtime/Viewport';
import { WORKER_HEARTBEAT_TIMEOUT_MS } from '../canvas-runtime/WorkerHost';
import { useI18n, type ResolvedLocale } from '@shared/i18n';
import { useDeveloperMode } from '@shared/lib/developerMode';
import type { DesignTokens } from '@shared/theme/tokens';

const FREEZE_SNAPSHOT_GRACE_MS = 450;

interface CanvasCardProps {
  widgetId: string;
  code: string;
  width: number;
  height: number;
  state: Record<string, unknown>;
  tokens: DesignTokens;
  locale?: ResolvedLocale;
  windowHidden: boolean;
  lowPower: boolean;
  pointerEventsEnabled?: boolean;
  developerMode?: boolean;
  onPointerAction?: (actionId: string) => void;
  onRequestUnhide?: () => void;
}

export const CanvasCard: React.FC<CanvasCardProps> = ({
  widgetId,
  code,
  width,
  height,
  state,
  tokens,
  locale,
  windowHidden,
  lowPower,
  pointerEventsEnabled = true,
  developerMode,
  onPointerAction,
  onRequestUnhide,
}) => {
  const { resolvedLocale, t } = useI18n();
  const effectiveLocale = locale ?? resolvedLocale;
  const isDevMode = useDeveloperMode(developerMode);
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
  const localeRef = useRef<ResolvedLocale>(effectiveLocale);
  localeRef.current = effectiveLocale;
  const lowPowerRef = useRef<boolean>(lowPower);
  lowPowerRef.current = lowPower;
  const windowHiddenRef = useRef<boolean>(windowHidden);
  windowHiddenRef.current = windowHidden;
  const onPointerActionRef = useRef(onPointerAction);
  onPointerActionRef.current = onPointerAction;
  const pointerEventsEnabledRef = useRef(pointerEventsEnabled);
  pointerEventsEnabledRef.current = pointerEventsEnabled;
  const pointerDispatcherRef = useRef<ReturnType<typeof createThrottledPointerDispatcher> | null>(
    null,
  );

  const [freezeReason, setFreezeReason] = useState<CanvasFreezeReason>(() =>
    windowHidden ? 'hidden' : 'none',
  );
  const frozen = freezeReason !== 'none';
  const freezeReasonRef = useRef<CanvasFreezeReason>(freezeReason);
  freezeReasonRef.current = freezeReason;
  const mountedRef = useRef(true);
  const frozenBitmapRef = useRef<ImageBitmap | null>(null);
  const lastInitStateRef = useRef<Record<string, unknown>>(state);
  const prevWidgetKeyRef = useRef<string>(`${widgetId}\0${code}`);

  const [frozenBitmap, setFrozenBitmap] = useState<ImageBitmap | null>(null);
  const [snapshotPending, setSnapshotPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fps, setFps] = useState<number>(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const nextKey = `${widgetId}\0${code}`;
    if (prevWidgetKeyRef.current === nextKey) return;
    prevWidgetKeyRef.current = nextKey;
    if (frozenBitmapRef.current) {
      frozenBitmapRef.current.close();
      frozenBitmapRef.current = null;
    }
    setFrozenBitmap(null);
    setSnapshotPending(false);
  }, [widgetId, code]);

  // Draw frozen ImageBitmap onto static canvas when worker is evicted/hidden (0 FPS, 0 Worker memory)
  useEffect(() => {
    if ((!frozen && !windowHidden) || !frozenCanvasRef.current) return;
    const c = frozenCanvasRef.current;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.max(1, Math.round(width * dpr));
    c.height = Math.max(1, Math.round(height * dpr));
    const ctx2d = c.getContext('2d');
    if (!ctx2d) return;
    ctx2d.clearRect(0, 0, c.width, c.height);
    if (frozenBitmap && frozenBitmap.width > 0 && frozenBitmap.height > 0) {
      try {
        ctx2d.drawImage(frozenBitmap, 0, 0, c.width, c.height);
        return;
      } catch {
        // Fallback to themed surface fill if bitmap was detached mid-transition
      }
    }
    ctx2d.fillStyle = tokens.colors.surface;
    ctx2d.fillRect(0, 0, c.width, c.height);
  }, [frozen, windowHidden, frozenBitmap, width, height, tokens]);

  // Freeze worker when window is hidden, and restore hidden-frozen cards when visible again
  useEffect(() => {
    if (windowHidden) {
      if (globalCanvasWorkerPool.isActive(widgetId)) {
        globalCanvasWorkerPool.freeze(widgetId);
      }
      const next = transitionFreezeOnWindowVisibility(freezeReasonRef.current, true);
      freezeReasonRef.current = next;
      setFreezeReason(next);
      setFps(0);
    } else {
      setSnapshotPending(false);
      const next = transitionFreezeOnWindowVisibility(freezeReasonRef.current, false);
      freezeReasonRef.current = next;
      setFreezeReason(next);
    }
  }, [windowHidden, widgetId]);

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
        forceTerminateWorker();
        setError(`Worker killed: exceeded ${WORKER_HEARTBEAT_TIMEOUT_MS}ms heartbeat timeout`);
        setFps(0);
      }, WORKER_HEARTBEAT_TIMEOUT_MS);
    }, 1000);

    globalCanvasWorkerPool.register(
      widgetId,
      {
        requestFreeze: () => {
          freezeRequested = true;
          if (!workerTerminated) {
            setSnapshotPending(true);
            try {
              worker.postMessage({ type: 'visibility', hidden: true });
              worker.postMessage({ type: 'snapshot' });
            } catch {
              setSnapshotPending(false);
            }
          }
        },
        terminate: () => {
          cleanupTimers();
          if (freezeRequested && !snapshotSettled && !workerTerminated) {
            terminatePending = true;
            // Allow cold module workers enough time to draw frame 1 and return an ImageBitmap (< 500ms budget)
            terminateGraceTimer = window.setTimeout(() => {
              if (mountedRef.current) {
                setSnapshotPending(false);
              }
              forceTerminateWorker();
            }, FREEZE_SNAPSHOT_GRACE_MS);
          } else {
            if (mountedRef.current) {
              setSnapshotPending(false);
            }
            forceTerminateWorker();
          }
        },
      },
      () => {
        const next = transitionFreezeOnPoolEvict(
          freezeReasonRef.current,
          windowHiddenRef.current,
        );
        freezeReasonRef.current = next;
        setFreezeReason(next);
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
        const stillFrozen = freezeReasonRef.current !== 'none' || windowHiddenRef.current;
        if (!mountedRef.current || !stillFrozen) {
          ev.data.bitmap.close();
        } else {
          const prevBitmap = frozenBitmapRef.current;
          if (prevBitmap && prevBitmap !== ev.data.bitmap) {
            prevBitmap.close();
          }
          frozenBitmapRef.current = ev.data.bitmap;
          setFrozenBitmap(ev.data.bitmap);
          setSnapshotPending(false);
        }
        if (terminatePending) {
          forceTerminateWorker();
        }
        return;
      }
      if (ev.data.type === 'snapshot-failed') {
        snapshotSettled = true;
        if (mountedRef.current) {
          setSnapshotPending(false);
        }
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
        snapshotSettled = true;
        if (mountedRef.current) {
          setSnapshotPending(false);
          setError(ev.data.error ?? 'Canvas worker error');
          setFps(0);
        }
        if (terminatePending) {
          forceTerminateWorker();
        }
      }
    };

    worker.onerror = (ev) => {
      snapshotSettled = true;
      if (mountedRef.current) {
        setSnapshotPending(false);
        setError(ev.message || 'Canvas worker crashed');
        setFps(0);
      }
      if (terminatePending) {
        forceTerminateWorker();
      }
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

    lastInitStateRef.current = stateRef.current;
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
        locale: localeRef.current,
        hidden: false,
        lowPower: lowPowerRef.current,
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
      if (
        shouldFreezeBeforeWorkerTeardown(
          windowHiddenRef.current,
          freezeReasonRef.current,
          globalCanvasWorkerPool.isActive(widgetId),
        )
      ) {
        globalCanvasWorkerPool.freeze(widgetId);
      } else {
        globalCanvasWorkerPool.release(widgetId);
      }
      if (!terminatePending) {
        forceTerminateWorker();
      }
      canvasElRef.current = null;
      if (canvas.parentNode === host) {
        host.removeChild(canvas);
      }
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
    workerRef.current?.postMessage({ type: 'locale', locale: effectiveLocale });
  }, [effectiveLocale]);

  useEffect(() => {
    if (lastInitStateRef.current === state) {
      return;
    }
    lastInitStateRef.current = state;
    if (freezeReasonRef.current !== 'none') {
      const nextReason = transitionFreezeOnStateChange(freezeReasonRef.current, windowHidden);
      if (nextReason !== freezeReasonRef.current) {
        freezeReasonRef.current = nextReason;
        setFreezeReason(nextReason);
      }
      return;
    }
    if (windowHidden) return;
    globalCanvasWorkerPool.touch(widgetId);
    workerRef.current?.postMessage({ type: 'state', state });
  }, [state, widgetId, windowHidden]);

  const handleThaw = () => {
    if (windowHidden) {
      onRequestUnhide?.();
      return;
    }
    const nextReason = transitionFreezeOnClick(freezeReason, windowHidden);
    if (nextReason !== freezeReason) {
      freezeReasonRef.current = nextReason;
      setError(null);
      setFreezeReason(nextReason);
    }
  };

  const isFrozen = frozen || windowHidden;

  return (
    <div
      className="canvas-card-wrap"
      data-worker-frozen={isFrozen ? 'true' : 'false'}
      onClick={handleThaw}
    >
      {error ? (
        <div
          key="card-error"
          className="canvas-card-error"
          title={isDevMode ? error : undefined}
        >
          {isDevMode
            ? error
            : error.toLowerCase().includes('timeout')
              ? t.cards.canvasTimeoutError
              : error.toLowerCase().includes('offscreen')
                ? t.cards.canvasUnsupportedError
                : t.cards.canvasRenderFallbackError}
        </div>
      ) : isFrozen ? (
        <div key="frozen-stage" className="canvas-frozen-stage" style={{ width, height }}>
          <canvas
            ref={frozenCanvasRef}
            style={{ width, height, display: 'block', borderRadius: 10 }}
          />
          {!frozenBitmap && !snapshotPending && (
            <div className="canvas-frozen-placeholder">
              <span>{windowHidden ? t.cards.canvasHiddenHint : t.cards.canvasFrozenHint}</span>
            </div>
          )}
        </div>
      ) : (
        <div key="live-host" ref={hostRef} style={{ width, height }} />
      )}
      {isDevMode && (
        <span className="canvas-fps-pill">{isFrozen ? 'FROZEN · 0 FPS' : `${fps} FPS`}</span>
      )}
    </div>
  );
};
