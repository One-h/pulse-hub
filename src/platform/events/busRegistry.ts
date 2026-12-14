import type { BusEvent } from '@contracts';

export type BusTopicHandler<TDeps = unknown> = (
  event: BusEvent,
  deps: TDeps,
) => boolean | void | Promise<boolean | void>;

export interface RegisteredBusHandlerEntry<TDeps = unknown> {
  id: string;
  feature: string;
  /** Topic pattern: exact (`hub.widget.updated`), prefix wildcard (`hub.*`), or catch-all (`*`). */
  pattern: string;
  /** Explicit execution priority (lower runs earlier; default 0). */
  order?: number;
  /** Return `true` to mark event handled and stop downstream handlers; `false`/`void` to continue. */
  handle: BusTopicHandler<TDeps>;
}

export function matchesBusTopicPattern(pattern: string, topic: string): boolean {
  if (pattern === '*') return true;
  if (pattern.endsWith('.*')) {
    const prefix = pattern.slice(0, -1);
    return topic.startsWith(prefix);
  }
  return topic === pattern;
}

export function sortRegisteredBusHandlers<TDeps>(
  entries: readonly RegisteredBusHandlerEntry<TDeps>[],
): RegisteredBusHandlerEntry<TDeps>[] {
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => (a.entry.order ?? 0) - (b.entry.order ?? 0) || a.index - b.index)
    .map((item) => item.entry);
}

export async function dispatchRegisteredBusEvent<TDeps>(
  event: BusEvent,
  entries: readonly RegisteredBusHandlerEntry<TDeps>[],
  deps: TDeps,
): Promise<boolean> {
  for (const entry of entries) {
    if (!matchesBusTopicPattern(entry.pattern, event.topic)) continue;
    const result = await entry.handle(event, deps);
    if (result === true) {
      return true;
    }
  }
  return false;
}
