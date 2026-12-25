import React, { createContext, useContext, useSyncExternalStore } from 'react';
import type { CanvasZone, WidgetBundle } from '@contracts';
import { KeyedExternalStore } from '@shared/lib/keyedExternalStore';
import type { ResolvedLocale } from '@shared/i18n';
import {
  mergeContextChips,
  type CanvasContextChip,
} from './canvasContextChips';

const EMPTY_CHIPS: readonly CanvasContextChip[] = Object.freeze([]);
const EMPTY_NAMES: readonly string[] = Object.freeze([]);

export class AcpContextChipsStore {
  private readonly store = new KeyedExternalStore<CanvasContextChip[]>();
  private readonly skippedStore = new KeyedExternalStore<string[]>();

  getChips(sessionId: string): readonly CanvasContextChip[] {
    return this.store.get(sessionId) ?? EMPTY_CHIPS;
  }

  getSkippedNames(sessionId: string): readonly string[] {
    return this.skippedStore.get(sessionId) ?? EMPTY_NAMES;
  }

  setSkippedNames(sessionId: string, names: readonly string[]): void {
    const unique = Array.from(new Set(names.map((n) => n.trim()).filter(Boolean)));
    if (unique.length === 0) {
      this.skippedStore.delete(sessionId);
      return;
    }
    this.skippedStore.set(sessionId, unique);
  }

  setChips(sessionId: string, chips: readonly CanvasContextChip[]): void {
    if (chips.length === 0) {
      this.store.delete(sessionId);
      this.skippedStore.delete(sessionId);
      return;
    }
    this.store.set(sessionId, [...chips]);
  }

  addChips(
    sessionId: string,
    incoming: readonly CanvasContextChip[],
    maxCount?: number,
  ): { addedCount: number; hitLimit: boolean; total: number } {
    const existing = this.getChips(sessionId);
    const merged = mergeContextChips(existing, incoming, maxCount);
    if (merged.addedCount > 0) {
      this.store.set(sessionId, merged.chips);
    }
    return {
      addedCount: merged.addedCount,
      hitLimit: merged.hitLimit,
      total: merged.chips.length,
    };
  }

  removeChip(sessionId: string, chipKey: string): void {
    const existing = this.getChips(sessionId);
    const next = existing.filter((c) => c.key !== chipKey);
    this.setChips(sessionId, next);
  }

  clearChips(sessionId: string): void {
    this.store.delete(sessionId);
    this.skippedStore.delete(sessionId);
  }

  subscribeSession(sessionId: string, listener: () => void): () => void {
    return this.store.subscribeKey(sessionId, listener);
  }

  subscribeSkipped(sessionId: string, listener: () => void): () => void {
    return this.skippedStore.subscribeKey(sessionId, listener);
  }
}

export const defaultAcpContextChipsStore = new AcpContextChipsStore();

export interface CanvasContextFeedSource {
  chipsStore: AcpContextChipsStore;
  getBundlesSnapshot: () => readonly WidgetBundle[];
  getZonesSnapshot: () => readonly CanvasZone[];
  getStatesSnapshot: () => Readonly<Record<string, Record<string, unknown>>>;
  getConfigsSnapshot: () => Readonly<Record<string, Record<string, unknown>>>;
  getLocale: () => ResolvedLocale;
  notify?: (message: string, tone?: 'info' | 'success' | 'error') => void;
}

const CanvasContextFeedContext = createContext<CanvasContextFeedSource | null>(null);

export interface CanvasContextFeedProviderProps {
  source: CanvasContextFeedSource;
  children: React.ReactNode;
}

export const CanvasContextFeedProvider: React.FC<CanvasContextFeedProviderProps> = ({
  source,
  children,
}) =>
  React.createElement(CanvasContextFeedContext.Provider, { value: source }, children);

export function useCanvasContextFeed(): CanvasContextFeedSource | null {
  return useContext(CanvasContextFeedContext);
}

export function useAcpContextChips(
  sessionId: string | null | undefined,
  storeOverride?: AcpContextChipsStore | null,
): readonly CanvasContextChip[] {
  const ctx = useCanvasContextFeed();
  const activeStore = storeOverride ?? ctx?.chipsStore ?? defaultAcpContextChipsStore;
  return useSyncExternalStore(
    (onStoreChange) =>
      sessionId ? activeStore.subscribeSession(sessionId, onStoreChange) : () => {},
    () => (sessionId ? activeStore.getChips(sessionId) : EMPTY_CHIPS),
    () => (sessionId ? activeStore.getChips(sessionId) : EMPTY_CHIPS),
  );
}

export function useAcpContextSkippedNames(
  sessionId: string | null | undefined,
  storeOverride?: AcpContextChipsStore | null,
): readonly string[] {
  const ctx = useCanvasContextFeed();
  const activeStore = storeOverride ?? ctx?.chipsStore ?? defaultAcpContextChipsStore;
  return useSyncExternalStore(
    (onStoreChange) =>
      sessionId ? activeStore.subscribeSkipped(sessionId, onStoreChange) : () => {},
    () => (sessionId ? activeStore.getSkippedNames(sessionId) : EMPTY_NAMES),
    () => (sessionId ? activeStore.getSkippedNames(sessionId) : EMPTY_NAMES),
  );
}
