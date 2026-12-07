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

export type CompiledLogicFactory = (
  fetch?: undefined,
  XMLHttpRequest?: undefined,
  WebSocket?: undefined,
  EventSource?: undefined,
  importScripts?: undefined,
  self?: undefined,
  globalThis?: undefined,
) => CompiledLogicModule;

export const DEFAULT_COMPILED_LOGIC_CACHE_MAX = 64;

export interface LogicCompilerCacheStats {
  hits: number;
  misses: number;
  size: number;
  maxEntries: number;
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

export function compileLogicFactory(code: string): CompiledLogicFactory {
  const transformed = transformLogicSource(code);
  return new Function(
    'fetch',
    'XMLHttpRequest',
    'WebSocket',
    'EventSource',
    'importScripts',
    'self',
    'globalThis',
    `"use strict";\n${transformed}\nreturn {\n  onEvent: typeof onEvent === "function" ? onEvent : undefined,\n  toContext: typeof toContext === "function" ? toContext : undefined,\n};`,
  ) as CompiledLogicFactory;
}

export function instantiateLogicModule(factory: CompiledLogicFactory): CompiledLogicModule {
  return factory(
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
  );
}

export function compileLogicModule(code: string): CompiledLogicModule {
  return instantiateLogicModule(compileLogicFactory(code));
}

/**
 * Bounded LRU cache of compiled `logic.js` factories inside a Logic Sandbox Worker.
 * Caches the parsed/compiled Function object (avoiding repeated regex transforms & `new Function`),
 * while instantiating a fresh module scope per invocation so widget closures cannot leak across calls.
 */
export class CompiledLogicCache {
  private readonly maxEntries: number;
  private readonly compileFn: (code: string) => CompiledLogicFactory;
  private readonly cache = new Map<string, CompiledLogicFactory>();
  private hits = 0;
  private misses = 0;

  constructor(
    maxEntries = DEFAULT_COMPILED_LOGIC_CACHE_MAX,
    compileFn: (code: string) => CompiledLogicFactory = compileLogicFactory,
  ) {
    this.maxEntries = Math.max(1, Math.floor(maxEntries));
    this.compileFn = compileFn;
  }

  getOrCompile(code: string): { module: CompiledLogicModule; cacheHit: boolean } {
    const existing = this.cache.get(code);
    if (existing) {
      this.cache.delete(code);
      this.cache.set(code, existing);
      this.hits += 1;
      return {
        module: instantiateLogicModule(existing),
        cacheHit: true,
      };
    }

    const factory = this.compileFn(code);
    const module = instantiateLogicModule(factory);
    if (this.cache.size >= this.maxEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
      }
    }
    this.cache.set(code, factory);
    this.misses += 1;
    return { module, cacheHit: false };
  }

  has(code: string): boolean {
    return this.cache.has(code);
  }

  clear(): void {
    this.cache.clear();
  }

  stats(): LogicCompilerCacheStats {
    return {
      hits: this.hits,
      misses: this.misses,
      size: this.cache.size,
      maxEntries: this.maxEntries,
    };
  }
}
