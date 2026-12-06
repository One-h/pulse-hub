import type {
  ActionSpec,
  BusEvent,
  SandboxVerifyRequest,
  WidgetVerifyResult,
} from '../generated/protocol';
import { getCurrentLocale } from '../i18n';
import type { DesignTokens } from '../theme/tokens';
import { FRAME_BUDGET_60_MS } from './FrameBudgetController';
import {
  buildHtmlSandboxSrcdoc,
  HTML_SANDBOX_ATTRIBUTE,
  parseSandboxInboundMessage,
  resolvePackageHtml,
  scanHtmlSandboxStatic,
} from './HtmlSandboxProtocol';
import { LOGIC_TIMEOUT_MS, WORKER_HEARTBEAT_TIMEOUT_MS, type LogicExecutionMeta } from './WorkerHost';

export interface LogicTrialOutcome {
  ok: boolean;
  nextState?: Record<string, unknown>;
  durationMs: number;
  error?: string;
  stack?: string;
}

export interface ViewTrialOutcome {
  ok: boolean;
  frameDurationMs: number;
  needsNextFrame?: boolean;
  error?: string;
  stack?: string;
}

export interface SandboxRuntimeAdapter {
  runLogic: (
    code: string,
    event: BusEvent,
    state: Record<string, unknown>,
    config: Record<string, unknown>,
    timeoutMs: number,
    meta?: LogicExecutionMeta,
  ) => Promise<LogicTrialOutcome>;
  runViewFrame: (
    code: string,
    width: number,
    height: number,
    state: Record<string, unknown>,
    tokens: DesignTokens,
    timeoutMs: number,
    locale?: string,
  ) => Promise<ViewTrialOutcome>;
  runHtmlTrial?: (
    html: string,
    widgetId: string,
    width: number,
    height: number,
    state: Record<string, unknown>,
    tokens: DesignTokens,
    actions: ActionSpec[],
    timeoutMs: number,
    locale?: string,
  ) => Promise<ViewTrialOutcome>;
}

/**
 * Format a sandbox worker error into a concise message with stack trace for Agent self-healing.
 */
export function formatWorkerError(phase: string, error: unknown, stack?: string): string {
  const msg = error instanceof Error ? error.message : String(error ?? 'Unknown sandbox error');
  const name = error instanceof Error && error.name ? error.name : 'Error';
  const rawStack = stack ?? (error instanceof Error ? error.stack : undefined);
  const header = msg.startsWith(name) || msg.includes(': ') ? msg : `${name}: ${msg}`;
  if (!rawStack) {
    return `[${phase}] ${header}`;
  }
  const cleanStack = rawStack.trim();
  if (cleanStack.includes(msg)) {
    return `[${phase}] ${cleanStack}`;
  }
  return `[${phase}] ${header}\n${cleanStack}`;
}

export function createBrowserSandboxAdapter(): SandboxRuntimeAdapter {
  return {
    runLogic(code, event, state, config, timeoutMs, meta) {
      return new Promise((resolve) => {
        const worker = new Worker(
          new URL('../workers/logic-sandbox.worker.ts', import.meta.url),
          { type: 'module' },
        );
        const requestId = `verify-${Date.now()}-${Math.random()}`;
        const tStart = performance.now();
        let settled = false;
        let execTimer: number | null = null;

        const clearTimers = () => {
          window.clearTimeout(startupTimer);
          if (execTimer !== null) {
            window.clearTimeout(execTimer);
            execTimer = null;
          }
        };

        const startupTimer = window.setTimeout(() => {
          if (settled) return;
          settled = true;
          clearTimers();
          worker.terminate();
          resolve({
            ok: false,
            durationMs: performance.now() - tStart,
            error: `logic.js worker failed to start within 1000ms`,
          });
        }, 1000);

        worker.onmessage = (
          ev: MessageEvent<{
            requestId: string;
            type?: 'started' | 'result';
            ok?: boolean;
            nextState?: Record<string, unknown>;
            durationMs?: number;
            error?: string;
            stack?: string;
          }>,
        ) => {
          if (ev.data.requestId !== requestId || settled) return;
          if (ev.data.type === 'started') {
            window.clearTimeout(startupTimer);
            if (execTimer === null) {
              execTimer = window.setTimeout(() => {
                if (settled) return;
                settled = true;
                clearTimers();
                worker.terminate();
                resolve({
                  ok: false,
                  durationMs: performance.now() - tStart,
                  error: `logic.js exceeded ${timeoutMs}ms execution timeout`,
                });
              }, timeoutMs);
            }
            return;
          }
          settled = true;
          clearTimers();
          worker.terminate();
          resolve({
            ok: Boolean(ev.data.ok),
            nextState: ev.data.nextState,
            durationMs: ev.data.durationMs ?? performance.now() - tStart,
            error: ev.data.error,
            stack: ev.data.stack,
          });
        };

        worker.onerror = (err) => {
          if (settled) return;
          settled = true;
          clearTimers();
          worker.terminate();
          resolve({
            ok: false,
            durationMs: performance.now() - tStart,
            error: err.message || 'logic worker crashed',
          });
        };

        worker.postMessage({
          requestId,
          code,
          event,
          state,
          config,
          meta: { locale: meta?.locale ?? getCurrentLocale() },
        });
      });
    },

    runViewFrame(code, width, height, state, tokens, timeoutMs, locale) {
      return new Promise((resolve) => {
        let transferredCanvas: OffscreenCanvas | undefined;
        let transferList: Transferable[] = [];
        if (typeof document !== 'undefined') {
          const canvas = document.createElement('canvas');
          if (typeof canvas.transferControlToOffscreen === 'function') {
            try {
              transferredCanvas = canvas.transferControlToOffscreen();
              transferList = [transferredCanvas];
            } catch {
              transferredCanvas = undefined;
              transferList = [];
            }
          }
        }

        const worker = new Worker(
          new URL('../workers/canvas-sandbox.worker.ts', import.meta.url),
          { type: 'module' },
        );
        const tStart = performance.now();
        let settled = false;

        const timer = window.setTimeout(() => {
          if (settled) return;
          settled = true;
          worker.terminate();
          resolve({
            ok: false,
            frameDurationMs: performance.now() - tStart,
            error: `Worker killed: view.js exceeded ${timeoutMs}ms execution timeout`,
          });
        }, timeoutMs);

        worker.onmessage = (
          ev: MessageEvent<{
            type: string;
            ok?: boolean;
            frameDurationMs?: number;
            needsNextFrame?: boolean;
            error?: string;
            stack?: string;
          }>,
        ) => {
          if (ev.data.type !== 'verify-result' && ev.data.type !== 'error') return;
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          worker.terminate();
          resolve({
            ok: Boolean(ev.data.ok),
            frameDurationMs: ev.data.frameDurationMs ?? 0,
            needsNextFrame: ev.data.needsNextFrame,
            error: ev.data.error,
            stack: ev.data.stack,
          });
        };

        worker.onerror = (err) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          worker.terminate();
          resolve({
            ok: false,
            frameDurationMs: 0,
            error: err.message || 'canvas worker crashed',
          });
        };

        const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
        worker.postMessage(
          {
            type: 'verify-once',
            canvas: transferredCanvas,
            code,
            width,
            height,
            dpr,
            state,
            tokens,
            locale: locale ?? getCurrentLocale(),
          },
          transferList,
        );
      });
    },

    runHtmlTrial(html, widgetId, width, height, state, tokens, actions, timeoutMs, locale) {
      return new Promise((resolve) => {
        if (typeof document === 'undefined' || !document.body) {
          resolve({
            ok: false,
            frameDurationMs: 0,
            error: 'DOM is unavailable for html-sandbox iframe trial',
          });
          return;
        }

        const iframe = document.createElement('iframe');
        iframe.setAttribute('sandbox', HTML_SANDBOX_ATTRIBUTE);
        iframe.setAttribute('referrerpolicy', 'no-referrer');
        iframe.style.position = 'fixed';
        iframe.style.left = '-9999px';
        iframe.style.top = '-9999px';
        iframe.style.width = `${width}px`;
        iframe.style.height = `${height}px`;
        iframe.style.opacity = '0';
        iframe.style.pointerEvents = 'none';

        const tStart = performance.now();
        let settled = false;

        const cleanup = () => {
          window.clearTimeout(timer);
          window.removeEventListener('message', onMessage);
          iframe.remove();
        };

        const timer = window.setTimeout(() => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve({
            ok: false,
            frameDurationMs: performance.now() - tStart,
            error: `html-sandbox exceeded ${timeoutMs}ms verification timeout`,
          });
        }, timeoutMs);

        const onMessage = (ev: MessageEvent<unknown>) => {
          if (settled || ev.source !== iframe.contentWindow) return;
          const msg = parseSandboxInboundMessage(ev.data);
          if (!msg) return;
          if (msg.type === 'ph:runtime-error') {
            settled = true;
            cleanup();
            resolve({
              ok: false,
              frameDurationMs: performance.now() - tStart,
              error: msg.error,
              stack: msg.stack,
            });
            return;
          }
          if (msg.type === 'ph:ready') {
            settled = true;
            cleanup();
            resolve({
              ok: true,
              frameDurationMs: performance.now() - tStart,
              needsNextFrame: false,
            });
          }
        };

        window.addEventListener('message', onMessage);
        iframe.srcdoc = buildHtmlSandboxSrcdoc(html, {
          widgetId,
          state,
          tokens,
          size: { width, height },
          hidden: false,
          actions,
          locale: locale ?? getCurrentLocale(),
        });
        document.body.appendChild(iframe);
      });
    },
  };
}

/**
 * Execute a Widget Package (`logic.js` + 1 frame of `view.js`) inside temporary isolated Web Workers
 * and return structured pass/fail, frame duration, and stack trace diagnostics.
 */
export async function verifyWidgetInSandbox(
  req: SandboxVerifyRequest,
  tokens: DesignTokens,
  adapter: SandboxRuntimeAdapter = createBrowserSandboxAdapter(),
  locale: string = getCurrentLocale(),
): Promise<WidgetVerifyResult> {
  const pkg = req.package;
  const widgetId = pkg.manifest.id;
  let effectiveState: Record<string, unknown> = req.sampleState ?? {};
  let logicDurationMs: number | undefined;

  if (pkg.logicJs && pkg.logicJs.trim().length > 0) {
    const logicOutcome = await adapter.runLogic(
      pkg.logicJs,
      req.sampleEvent,
      effectiveState,
      req.sampleConfig ?? {},
      LOGIC_TIMEOUT_MS,
      { locale },
    );
    logicDurationMs = logicOutcome.durationMs;
    if (!logicOutcome.ok) {
      return {
        passed: false,
        valid: false,
        id: widgetId,
        frameDurationMs: 0,
        withinFrameBudget: true,
        runtimeError: formatWorkerError('logic.js', logicOutcome.error, logicOutcome.stack),
        staticPassed: true,
        sandboxExecuted: true,
        logicDurationMs,
      };
    }
    if (logicOutcome.nextState) {
      effectiveState = logicOutcome.nextState;
    }
  }

  const width = Math.max(120, pkg.manifest.defaultSize.w || 320);
  const height = Math.max(80, pkg.manifest.defaultSize.h || 180);

  if (pkg.manifest.renderer === 'html-sandbox') {
    const html = resolvePackageHtml(pkg);
    const staticCheck = scanHtmlSandboxStatic(html);
    if (!staticCheck.ok) {
      return {
        passed: false,
        valid: false,
        id: widgetId,
        frameDurationMs: 0,
        withinFrameBudget: true,
        runtimeError: formatWorkerError('view.html', staticCheck.reason),
        staticPassed: false,
        sandboxExecuted: false,
        logicDurationMs,
      };
    }

    if (!adapter.runHtmlTrial) {
      return {
        passed: true,
        valid: true,
        id: widgetId,
        frameDurationMs: 0,
        withinFrameBudget: true,
        staticPassed: true,
        sandboxExecuted: false,
        logicDurationMs,
        needsNextFrame: false,
      };
    }

    const htmlOutcome = await adapter.runHtmlTrial(
      html,
      widgetId,
      width,
      height,
      effectiveState,
      tokens,
      pkg.manifest.actions ?? [],
      WORKER_HEARTBEAT_TIMEOUT_MS,
      locale,
    );
    const frameDurationMs = Number(htmlOutcome.frameDurationMs.toFixed(3));
    const withinFrameBudget = frameDurationMs <= FRAME_BUDGET_60_MS;
    if (!htmlOutcome.ok) {
      return {
        passed: false,
        valid: false,
        id: widgetId,
        frameDurationMs,
        withinFrameBudget,
        runtimeError: formatWorkerError('view.html', htmlOutcome.error, htmlOutcome.stack),
        staticPassed: true,
        sandboxExecuted: true,
        logicDurationMs,
      };
    }

    return {
      passed: true,
      valid: true,
      id: widgetId,
      frameDurationMs,
      withinFrameBudget: true,
      staticPassed: true,
      sandboxExecuted: true,
      logicDurationMs,
      needsNextFrame: false,
    };
  }

  const viewOutcome = await adapter.runViewFrame(
    pkg.viewJs ?? '',
    width,
    height,
    effectiveState,
    tokens,
    WORKER_HEARTBEAT_TIMEOUT_MS,
    locale,
  );

  const frameDurationMs = Number(viewOutcome.frameDurationMs.toFixed(3));
  const withinFrameBudget = frameDurationMs <= FRAME_BUDGET_60_MS;

  if (!viewOutcome.ok) {
    return {
      passed: false,
      valid: false,
      id: widgetId,
      frameDurationMs,
      withinFrameBudget,
      runtimeError: formatWorkerError('view.js', viewOutcome.error, viewOutcome.stack),
      staticPassed: true,
      sandboxExecuted: true,
      logicDurationMs,
    };
  }

  const warning = withinFrameBudget
    ? undefined
    : `1-frame render took ${frameDurationMs.toFixed(2)}ms (exceeded ${FRAME_BUDGET_60_MS}ms frame budget)`;

  return {
    passed: true,
    valid: true,
    id: widgetId,
    frameDurationMs,
    withinFrameBudget,
    warning,
    staticPassed: true,
    sandboxExecuted: true,
    logicDurationMs,
    needsNextFrame: Boolean(viewOutcome.needsNextFrame),
  };
}
