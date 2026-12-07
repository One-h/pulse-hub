import { createContext, useContext } from 'react';
import type { BusEvent } from '../generated/protocol';

export interface PulseFeedItem {
  seq: number;
  event: BusEvent;
}

const MAX_PULSE_FEED_ITEMS = 32;

/**
 * Lightweight external store for transient Event Bus topology pulse items.
 *
 * Keeps high-frequency pulse emissions out of `App` / `useBusEvents` React
 * state so `PulseOverlayCanvas` can subscribe imperatively without causing any
 * React component re-renders.
 */
export class PulseFeedStore {
  private items: readonly PulseFeedItem[] = [];
  private seq = 0;
  private readonly listeners = new Set<() => void>();

  getSnapshot(): readonly PulseFeedItem[] {
    return this.items;
  }

  emit(events: readonly BusEvent[]): void {
    if (events.length === 0) return;
    const appended: PulseFeedItem[] = events.map((event) => {
      this.seq += 1;
      return { seq: this.seq, event };
    });
    const combined = [...this.items, ...appended];
    this.items =
      combined.length > MAX_PULSE_FEED_ITEMS ? combined.slice(-MAX_PULSE_FEED_ITEMS) : combined;
    this.notify();
  }

  clear(): void {
    if (this.items.length === 0) return;
    this.items = [];
    this.notify();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of Array.from(this.listeners)) {
      listener();
    }
  }
}

export function createPulseFeedStore(): PulseFeedStore {
  return new PulseFeedStore();
}

export const PulseFeedStoreContext = createContext<PulseFeedStore | null>(null);

export function usePulseFeedStore(): PulseFeedStore | null {
  return useContext(PulseFeedStoreContext);
}
