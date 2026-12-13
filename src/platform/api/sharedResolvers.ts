import { invoke } from '@tauri-apps/api/core';
import type {
  PromoteWidgetResolverResult,
  SharedResolverSpec,
  SharedResolverSummary,
  SharedResolverTestResult,
} from '@contracts';
import { TAURI_COMMANDS } from './commands';

export function listSharedResolvers(): Promise<SharedResolverSummary[]> {
  return invoke<SharedResolverSummary[]>(TAURI_COMMANDS.listSharedResolvers);
}

export function saveSharedResolver(spec: SharedResolverSpec): Promise<SharedResolverSummary> {
  return invoke<SharedResolverSummary>(TAURI_COMMANDS.saveSharedResolver, { spec });
}

export function deleteSharedResolver(id: string): Promise<boolean> {
  return invoke<boolean>(TAURI_COMMANDS.deleteSharedResolver, { id });
}

export function resetSharedResolver(id: string): Promise<SharedResolverSummary> {
  return invoke<SharedResolverSummary>(TAURI_COMMANDS.resetSharedResolver, { id });
}

export function testSharedResolver(args: {
  id?: string | null;
  spec?: SharedResolverSpec | null;
}): Promise<SharedResolverTestResult> {
  return invoke<SharedResolverTestResult>(TAURI_COMMANDS.testSharedResolver, {
    id: args.id ?? null,
    spec: args.spec ?? null,
  });
}

export function promoteWidgetResolverToShared(args: {
  widgetId: string;
  privateResolverId: string;
  sharedId: string;
  name?: string | null;
  description?: string | null;
  allowedTargetHosts?: string[] | null;
}): Promise<PromoteWidgetResolverResult> {
  return invoke<PromoteWidgetResolverResult>(TAURI_COMMANDS.promoteWidgetResolverToShared, {
    widgetId: args.widgetId,
    privateResolverId: args.privateResolverId,
    sharedId: args.sharedId,
    name: args.name ?? null,
    description: args.description ?? null,
    allowedTargetHosts: args.allowedTargetHosts ?? null,
  });
}
