import { useCallback, useEffect, useState } from 'react';
import {
  deleteSharedResolver as deleteSharedResolverApi,
  listSharedResolvers,
  promoteWidgetResolverToShared,
  resetSharedResolver as resetSharedResolverApi,
  saveSharedResolver as saveSharedResolverApi,
  testSharedResolver as testSharedResolverApi,
} from '@platform/api/sharedResolvers';
import { isTauriRuntime } from '@platform/runtime';
import type {
  PromoteWidgetResolverResult,
  SharedResolverSpec,
  SharedResolverSummary,
  SharedResolverTestResult,
} from '@contracts';
import type { WidgetBundleDto } from '../../../canvas-runtime/canvasSync';

export const PREVIEW_SHARED_RESOLVERS_KEY = 'pulse-hub:preview:shared-resolvers';

interface PreviewSharedResolverEntry {
  spec: SharedResolverSpec;
  status?: {
    cached?: boolean;
    consecutiveFailures?: number;
    circuitOpen?: boolean;
    lastError?: string | null;
    cachedExpiresInSec?: number | null;
  };
}

function readPreviewEntries(): PreviewSharedResolverEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(PREVIEW_SHARED_RESOLVERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item): PreviewSharedResolverEntry | null => {
        if (!item || typeof item !== 'object') return null;
        if ('spec' in item && item.spec && typeof item.spec === 'object') {
          return item as PreviewSharedResolverEntry;
        }
        if ('id' in item && 'name' in item) {
          return { spec: item as SharedResolverSpec };
        }
        return null;
      })
      .filter((entry): entry is PreviewSharedResolverEntry => entry !== null);
  } catch {
    return [];
  }
}

function writePreviewEntries(entries: PreviewSharedResolverEntry[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREVIEW_SHARED_RESOLVERS_KEY, JSON.stringify(entries));
  } catch {
    // Ignore storage quota issues in preview mode
  }
}

function computeSummaryFromPreviewEntry(
  entry: PreviewSharedResolverEntry,
  bundles: readonly WidgetBundleDto[],
): SharedResolverSummary {
  const { spec } = entry;
  const hasSensitiveVars = (spec.steps ?? []).some((step) =>
    (step.extract ?? []).some((ex) => ex.sensitive !== false),
  );
  const exportedVarNames: string[] = [];
  for (const step of spec.steps ?? []) {
    for (const ex of step.extract ?? []) {
      if (ex.name && !exportedVarNames.includes(ex.name)) {
        exportedVarNames.push(ex.name);
      }
    }
  }
  const referencedWidgetIds: string[] = [];
  for (const bundle of bundles) {
    const m = bundle.package.manifest;
    const activeRefs = m.permissions?.resolvers ?? [];
    const proposalRefs = m.artifact?.liveProposal?.permissions?.resolvers ?? [];
    if (activeRefs.includes(spec.id) || proposalRefs.includes(spec.id)) {
      referencedWidgetIds.push(m.id);
    }
  }
  referencedWidgetIds.sort();

  const st = entry.status ?? {};
  return {
    spec,
    status: {
      cached: Boolean(st.cached),
      consecutiveFailures: st.consecutiveFailures ?? 0,
      circuitOpen: Boolean(st.circuitOpen),
      lastError: st.lastError ?? null,
      cachedExpiresInSec: st.cached ? (st.cachedExpiresInSec ?? spec.cacheTtlSec ?? 300) : null,
    },
    hasSensitiveVars,
    exportedVarNames,
    referencedWidgetIds,
    referencedWidgetCount: referencedWidgetIds.length,
  };
}

export interface PromoteWidgetResolverInput {
  widgetId: string;
  privateResolverId: string;
  sharedId: string;
  name?: string;
  description?: string;
  allowedTargetHosts?: string[];
}

export function useSharedResolvers(bundles: readonly WidgetBundleDto[]) {
  const [sharedResolvers, setSharedResolvers] = useState<SharedResolverSummary[]>([]);
  const [loading, setLoading] = useState(false);

  const refreshSharedResolvers = useCallback(async () => {
    setLoading(true);
    try {
      if (isTauriRuntime()) {
        const list = await listSharedResolvers();
        setSharedResolvers(list);
      } else {
        const entries = readPreviewEntries();
        setSharedResolvers(entries.map((e) => computeSummaryFromPreviewEntry(e, bundles)));
      }
    } catch {
      // Non-fatal in preview or early startup
    } finally {
      setLoading(false);
    }
  }, [bundles]);

  useEffect(() => {
    void refreshSharedResolvers();
  }, [refreshSharedResolvers]);

  const saveSharedResolver = useCallback(
    async (spec: SharedResolverSpec): Promise<SharedResolverSummary> => {
      if (isTauriRuntime()) {
        const saved = await saveSharedResolverApi(spec);
        await refreshSharedResolvers();
        return saved;
      }
      const now = Date.now();
      const entries = readPreviewEntries();
      const idx = entries.findIndex((e) => e.spec.id === spec.id);
      const nextSpec: SharedResolverSpec = {
        ...spec,
        createdAt: idx >= 0 ? (entries[idx].spec.createdAt ?? now) : now,
        updatedAt: now,
      };
      const nextEntry: PreviewSharedResolverEntry = {
        spec: nextSpec,
        status: { cached: false, consecutiveFailures: 0, circuitOpen: false, lastError: null },
      };
      if (idx >= 0) {
        entries[idx] = nextEntry;
      } else {
        entries.unshift(nextEntry);
      }
      writePreviewEntries(entries);
      const summary = computeSummaryFromPreviewEntry(nextEntry, bundles);
      setSharedResolvers(entries.map((e) => computeSummaryFromPreviewEntry(e, bundles)));
      return summary;
    },
    [bundles, refreshSharedResolvers],
  );

  const deleteSharedResolver = useCallback(
    async (id: string): Promise<boolean> => {
      if (isTauriRuntime()) {
        const deleted = await deleteSharedResolverApi(id);
        await refreshSharedResolvers();
        return deleted;
      }
      const entries = readPreviewEntries();
      const next = entries.filter((e) => e.spec.id !== id);
      writePreviewEntries(next);
      setSharedResolvers(next.map((e) => computeSummaryFromPreviewEntry(e, bundles)));
      return next.length !== entries.length;
    },
    [bundles, refreshSharedResolvers],
  );

  const resetSharedResolver = useCallback(
    async (id: string): Promise<SharedResolverSummary | null> => {
      if (isTauriRuntime()) {
        const updated = await resetSharedResolverApi(id);
        await refreshSharedResolvers();
        return updated;
      }
      const entries = readPreviewEntries();
      const target = entries.find((e) => e.spec.id === id);
      if (!target) return null;
      target.status = {
        cached: false,
        consecutiveFailures: 0,
        circuitOpen: false,
        lastError: null,
        cachedExpiresInSec: null,
      };
      writePreviewEntries(entries);
      setSharedResolvers(entries.map((e) => computeSummaryFromPreviewEntry(e, bundles)));
      return computeSummaryFromPreviewEntry(target, bundles);
    },
    [bundles, refreshSharedResolvers],
  );

  const testSharedResolver = useCallback(
    async (target: {
      id?: string;
      spec?: SharedResolverSpec;
    }): Promise<SharedResolverTestResult> => {
      if (isTauriRuntime()) {
        const result = await testSharedResolverApi({
          id: target.id ?? null,
          spec: target.spec ?? null,
        });
        await refreshSharedResolvers();
        return result;
      }
      const entries = readPreviewEntries();
      const existing = target.id ? entries.find((e) => e.spec.id === target.id) : undefined;
      const spec = target.spec ?? existing?.spec;
      if (!spec) {
        throw new Error(`Shared resolver '${target.id ?? ''}' not found`);
      }
      const vars = (spec.steps ?? []).flatMap((step) =>
        (step.extract ?? []).map((ex) => ({
          name: ex.name,
          sensitive: ex.sensitive !== false,
          preview: ex.sensitive !== false ? '••••••••' : `ok_${ex.name}`,
        })),
      );
      const nextStatus = {
        cached: true,
        consecutiveFailures: 0,
        circuitOpen: false,
        lastError: null,
        cachedExpiresInSec: spec.cacheTtlSec ?? 300,
      };
      if (existing) {
        existing.status = nextStatus;
        writePreviewEntries(entries);
        setSharedResolvers(entries.map((e) => computeSummaryFromPreviewEntry(e, bundles)));
      }
      return {
        ok: true,
        resolverId: spec.id,
        elapsedMs: 18,
        vars,
        error: null,
        status: nextStatus,
      };
    },
    [bundles, refreshSharedResolvers],
  );

  const promoteWidgetResolver = useCallback(
    async (input: PromoteWidgetResolverInput): Promise<PromoteWidgetResolverResult | null> => {
      if (isTauriRuntime()) {
        const res = await promoteWidgetResolverToShared({
          widgetId: input.widgetId,
          privateResolverId: input.privateResolverId,
          sharedId: input.sharedId,
          name: input.name ?? null,
          description: input.description ?? null,
          allowedTargetHosts: input.allowedTargetHosts ?? null,
        });
        await refreshSharedResolvers();
        return res;
      }
      const bundle = bundles.find((b) => b.package.manifest.id === input.widgetId);
      const priv = bundle?.package.manifest.resolvers?.find(
        (r) => r.id === input.privateResolverId,
      );
      if (!bundle || !priv) return null;
      const hosts = input.allowedTargetHosts?.length
        ? input.allowedTargetHosts
        : [...(bundle.package.manifest.permissions?.network ?? [])];
      const spec: SharedResolverSpec = {
        id: input.sharedId,
        name: input.name?.trim() || priv.label?.trim() || input.sharedId,
        description: input.description?.trim() || null,
        steps: priv.steps,
        cacheTtlSec: priv.cacheTtlSec ?? 300,
        ttlFrom: priv.ttlFrom ?? null,
        refreshSkewSec: priv.refreshSkewSec ?? null,
        failureThreshold: priv.failureThreshold ?? null,
        allowedTargetHosts: hosts,
        permissions: {
          network: [...(bundle.package.manifest.permissions?.network ?? [])],
          commands: [...(bundle.package.manifest.permissions?.commands ?? [])],
          resolvers: [],
        },
      };
      const saved = await saveSharedResolver(spec);
      return {
        sharedResolver: saved,
        updatedWidget: bundle.package,
      };
    },
    [bundles, refreshSharedResolvers, saveSharedResolver],
  );

  return {
    sharedResolvers,
    loading,
    refreshSharedResolvers,
    saveSharedResolver,
    deleteSharedResolver,
    resetSharedResolver,
    testSharedResolver,
    promoteWidgetResolver,
  };
}
