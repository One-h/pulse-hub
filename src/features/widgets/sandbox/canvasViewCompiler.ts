import type { CanvasPointerEvent, CanvasViewMeta } from '../../../canvas-runtime/PointerInteraction';

export interface CompiledCanvasView {
  setup?: (
    ctx: OffscreenCanvasRenderingContext2D,
    state: Record<string, unknown>,
    meta: CanvasViewMeta,
  ) => void;
  render: (
    ctx: OffscreenCanvasRenderingContext2D,
    state: Record<string, unknown>,
    dt: number,
    meta: CanvasViewMeta,
  ) => boolean;
  onPointer?: (
    event: CanvasPointerEvent,
    state: Record<string, unknown>,
    meta: CanvasViewMeta,
  ) => unknown;
}

/**
 * Transform ESM exports in sandboxed `view.js` (`setup`, `render`, optional `onPointer`)
 * and evaluate inside a `new Function` scope with dangerous browser globals shadowed.
 */
export function transformCanvasViewSource(code: string): string {
  return code
    .replace(/\bexport\s+default\s+function\s+(setup|render|onPointer)\b/g, 'function $1')
    .replace(/\bexport\s+function\s+(setup|render|onPointer)\b/g, 'function $1')
    .replace(/\bexport\s+(?:const|let|var)\s+(setup|render|onPointer)\s*=/g, 'var $1 =');
}

export function compileCanvasView(code: string): CompiledCanvasView {
  const transformed = transformCanvasViewSource(code);
  const factory = new Function(
    'fetch',
    'XMLHttpRequest',
    'WebSocket',
    'EventSource',
    'importScripts',
    'self',
    'globalThis',
    `"use strict";\n${transformed}\nreturn {\n  setup: typeof setup === 'function' ? setup : undefined,\n  render: typeof render === 'function' ? render : null,\n  onPointer: typeof onPointer === 'function' ? onPointer : undefined,\n};`,
  );

  const compiled = factory(
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
  ) as {
    setup?: CompiledCanvasView['setup'];
    render: CompiledCanvasView['render'] | null;
    onPointer?: CompiledCanvasView['onPointer'];
  };

  if (!compiled.render) {
    throw new Error('view.js must export function render(ctx, state, dt, meta)');
  }

  return {
    setup: compiled.setup,
    render: compiled.render,
    onPointer: compiled.onPointer,
  };
}
