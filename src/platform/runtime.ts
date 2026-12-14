import type { CommandArgs, CommandName, CommandResult, Transport } from './api/transport';
import { tauriTransport } from './api/tauriTransport';
import { previewTransport } from './preview/previewTransport';

export type RuntimeMode = 'tauri' | 'preview';

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function getRuntimeMode(): RuntimeMode {
  return isTauriRuntime() ? 'tauri' : 'preview';
}

export const runtimeMode: RuntimeMode = getRuntimeMode();

export function getTransport(): Transport {
  return isTauriRuntime() ? tauriTransport : previewTransport;
}

export function invokeTransport<C extends CommandName>(
  cmd: C,
  ...args: undefined extends CommandArgs<C>
    ? [args?: CommandArgs<C>]
    : [args: CommandArgs<C>]
): Promise<CommandResult<C>> {
  return getTransport().invoke(cmd, ...args);
}
