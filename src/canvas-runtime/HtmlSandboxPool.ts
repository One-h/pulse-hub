import { DEFAULT_MAX_ACTIVE_HTML_SANDBOXES } from '../theme/desktopConfig';
import { LruSandboxPool, type PooledResourceHandle } from './LruSandboxPool';

export const MAX_ACTIVE_HTML_SANDBOXES = DEFAULT_MAX_ACTIVE_HTML_SANDBOXES;

export type PooledHtmlSandboxHandle = PooledResourceHandle;

/**
 * Global HTML Sandbox Pool enforcing a configurable maximum number of live
 * isolated `<iframe>` instances. Evicts LRU micro-app sandboxes when capacity is exceeded.
 */
export class HtmlSandboxPool extends LruSandboxPool<PooledHtmlSandboxHandle> {
  constructor(maxActive = MAX_ACTIVE_HTML_SANDBOXES) {
    super(maxActive);
  }
}

export const globalHtmlSandboxPool = new HtmlSandboxPool(MAX_ACTIVE_HTML_SANDBOXES);
