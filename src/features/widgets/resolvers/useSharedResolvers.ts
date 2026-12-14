import { useCallback, useEffect, useState } from 'react';
import {
  deleteSharedResolver as deleteSharedResolverApi,
  listSharedResolvers,
  promoteWidgetResolverToShared,
  resetSharedResolver as resetSharedResolverApi,
  saveSharedResolver as saveSharedResolverApi,
  testSharedResolver as testSharedResolverApi,
} from '@platform/api/sharedResolvers';
import type {
  PromoteWidgetResolverResult,
  SharedResolverSpec,
  SharedResolverSummary,
  SharedResolverTestResult,
} from '@contracts';

export interface PromoteWidgetResolverInput {
  widgetId: string;
  privateResolverId: string;
  sharedId: string;
  name?: string;
  description?: string;
  allowedTargetHosts?: string[];
}

export function useSharedResolvers() {
  const [sharedResolvers, setSharedResolvers] = useState<SharedResolverSummary[]>([]);
  const [loading, setLoading] = useState(false);

  const refreshSharedResolvers = useCallback(async () => {
    setLoading(true);
    try {
      const list = await listSharedResolvers();
      setSharedResolvers(list);
    } catch {
      // Non-fatal in preview or early startup
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshSharedResolvers();
  }, [refreshSharedResolvers]);

  const saveSharedResolver = useCallback(
    async (spec: SharedResolverSpec): Promise<SharedResolverSummary> => {
      const saved = await saveSharedResolverApi(spec);
      await refreshSharedResolvers();
      return saved;
    },
    [refreshSharedResolvers],
  );

  const deleteSharedResolver = useCallback(
    async (id: string): Promise<boolean> => {
      const deleted = await deleteSharedResolverApi(id);
      await refreshSharedResolvers();
      return deleted;
    },
    [refreshSharedResolvers],
  );

  const resetSharedResolver = useCallback(
    async (id: string): Promise<SharedResolverSummary | null> => {
      const updated = await resetSharedResolverApi(id);
      await refreshSharedResolvers();
      return updated;
    },
    [refreshSharedResolvers],
  );

  const testSharedResolver = useCallback(
    async (target: {
      id?: string;
      spec?: SharedResolverSpec;
    }): Promise<SharedResolverTestResult> => {
      const result = await testSharedResolverApi({
        id: target.id ?? null,
        spec: target.spec ?? null,
      });
      await refreshSharedResolvers();
      return result;
    },
    [refreshSharedResolvers],
  );

  const promoteWidgetResolver = useCallback(
    async (input: PromoteWidgetResolverInput): Promise<PromoteWidgetResolverResult | null> => {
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
    },
    [refreshSharedResolvers],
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
