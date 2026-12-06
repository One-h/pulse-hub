export interface CompiledLogicModule {
  onEvent?: (
    event: unknown,
    state: Record<string, unknown>,
    config: Record<string, unknown>,
    meta?: { locale?: string },
  ) => unknown;
  toContext?: (
    state: Record<string, unknown>,
    config: Record<string, unknown>,
    meta?: { locale?: string },
  ) => unknown;
}

/**
 * Strip ES module `export` qualifiers from `logic.js` hooks (`onEvent` and optional `toContext`)
 * so isolated Function / Web Worker evaluators can compile zero-breaking old and new widget logic.
 */
export function transformLogicSource(code: string): string {
  return code
    .replace(/\bexport\s+default\s+function\s+(onEvent|toContext)\b/g, 'function $1')
    .replace(/\bexport\s+function\s+(onEvent|toContext)\b/g, 'function $1')
    .replace(/\bexport\s+(?:const|let|var)\s+(onEvent|toContext)\s*=/g, 'var $1 =');
}

export function compileLogicModule(code: string): CompiledLogicModule {
  const transformed = transformLogicSource(code);
  const factory = new Function(
    'fetch',
    'XMLHttpRequest',
    'WebSocket',
    'EventSource',
    'importScripts',
    'self',
    'globalThis',
    `"use strict";\n${transformed}\nreturn {\n  onEvent: typeof onEvent === "function" ? onEvent : undefined,\n  toContext: typeof toContext === "function" ? toContext : undefined,\n};`,
  );
  return factory(
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
  ) as CompiledLogicModule;
}
