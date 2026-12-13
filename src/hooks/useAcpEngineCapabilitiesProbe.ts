import { useCallback, useEffect, useRef, useState } from 'react';
import { probeAcpEngineCapabilities } from '@platform/api/acp';
import { isTauriRuntime as isPlatformTauriRuntime } from '@platform/runtime';
import {
  recordAcpEngineRuntimePreferences,
  resolveEnginePreferenceKey,
  sanitizeCachedModels,
  sanitizeCachedThoughtLevels,
  type AcpCreateDefaults,
  type StorageLike,
} from '../canvas-runtime/acpCreateDefaults';
import type { AcpModelOption, AcpThoughtLevelOption } from '@contracts';

export const ACP_ENGINE_CAPABILITIES_PROBE_DEBOUNCE_MS = 60;

export interface AcpEngineCapabilitiesProbeDto {
  engine: string;
  availableModels?: AcpModelOption[];
  currentModelId?: string | null;
  availableThoughtLevels?: AcpThoughtLevelOption[];
  currentThoughtLevel?: string | null;
}

export type AcpProbeInvokeFn = (
  cmd: 'acp_probe_engine_capabilities',
  payload: { args: { engine: string; cwd: string | null } },
) => Promise<AcpEngineCapabilitiesProbeDto>;

export interface EngineProbeContext {
  engineKey: string;
  cwd: string;
  detectedInstalled: boolean;
  hasCachedModels: boolean;
  isTauriRuntime: boolean;
}

export interface EngineCapabilitiesProbeState {
  probing: boolean;
  probingEngine: string | null;
  probeFailed: boolean;
}

export interface AcpEngineCapabilitiesProbeCoordinatorOptions {
  debounceMs?: number;
  probeInvoke?: AcpProbeInvokeFn;
  storage?: StorageLike | null;
  onDefaultsUpdated?: (nextDefaults: AcpCreateDefaults) => void;
  onStateChange?: (state: EngineCapabilitiesProbeState) => void;
}

const defaultProbeInvoke: AcpProbeInvokeFn = (_cmd, payload) =>
  probeAcpEngineCapabilities(payload.args);

/**
 * Pure eligibility predicate for auto-probing capabilities on engine selection/switch.
 */
export function shouldAutoProbeEngineCapabilities(ctx: {
  engineKey: string;
  detectedInstalled: boolean;
  hasCachedModels: boolean;
  isTauriRuntime: boolean;
  alreadyAttempted: boolean;
}): boolean {
  return (
    ctx.isTauriRuntime &&
    ctx.detectedInstalled &&
    ctx.engineKey.trim().length > 0 &&
    !ctx.hasCachedModels &&
    !ctx.alreadyAttempted
  );
}

/**
 * Framework-agnostic coordinator managing debounced auto-probing, monotonic sequence
 * cancellation for rapid engine switches (`agy -> claude -> codex`), cache writeback
 * (`rememberSelection: false`), and graceful error fallback.
 */
export class AcpEngineCapabilitiesProbeCoordinator {
  private readonly debounceMs: number;
  private readonly probeInvoke: AcpProbeInvokeFn;
  private readonly storage: StorageLike | null | undefined;
  private readonly onDefaultsUpdated?: (nextDefaults: AcpCreateDefaults) => void;
  private readonly onStateChange?: (state: EngineCapabilitiesProbeState) => void;

  private activeEngine = '';
  private activeInstalled = false;
  private activeIsTauri = false;
  private requestSeq = 0;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  private probingEngine: string | null = null;
  private readonly attemptedEngines = new Set<string>();
  private readonly failedByEngine: Record<string, boolean> = {};

  constructor(options: AcpEngineCapabilitiesProbeCoordinatorOptions = {}) {
    this.debounceMs = Math.max(0, options.debounceMs ?? ACP_ENGINE_CAPABILITIES_PROBE_DEBOUNCE_MS);
    this.probeInvoke = options.probeInvoke ?? defaultProbeInvoke;
    this.storage = options.storage;
    this.onDefaultsUpdated = options.onDefaultsUpdated;
    this.onStateChange = options.onStateChange;
  }

  getState(): EngineCapabilitiesProbeState {
    const probing = Boolean(this.probingEngine && this.probingEngine === this.activeEngine);
    return {
      probing,
      probingEngine: probing ? this.probingEngine : null,
      probeFailed: Boolean(!probing && this.activeEngine && this.failedByEngine[this.activeEngine]),
    };
  }

  private emitState(): void {
    if (!this.disposed) {
      this.onStateChange?.(this.getState());
    }
  }

  private clearDebounceTimer(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  syncContext(ctx: EngineProbeContext): void {
    if (this.disposed) return;

    const normalizedEngine =
      resolveEnginePreferenceKey(ctx.engineKey) || ctx.engineKey.trim();
    const engineChanged = normalizedEngine !== this.activeEngine;

    this.activeInstalled = ctx.detectedInstalled;
    this.activeIsTauri = ctx.isTauriRuntime;

    if (engineChanged) {
      this.clearDebounceTimer();
      this.requestSeq += 1;
      this.activeEngine = normalizedEngine;
      this.probingEngine = null;
      this.emitState();
    }

    if (!normalizedEngine || !ctx.isTauriRuntime || !ctx.detectedInstalled) {
      if (this.probingEngine !== null) {
        this.clearDebounceTimer();
        this.requestSeq += 1;
        this.probingEngine = null;
        this.emitState();
      }
      return;
    }

    if (this.probingEngine === normalizedEngine) {
      return;
    }

    const shouldProbe = shouldAutoProbeEngineCapabilities({
      engineKey: normalizedEngine,
      detectedInstalled: ctx.detectedInstalled,
      hasCachedModels: ctx.hasCachedModels,
      isTauriRuntime: ctx.isTauriRuntime,
      alreadyAttempted: this.attemptedEngines.has(normalizedEngine),
    });

    if (!shouldProbe) {
      return;
    }

    this.startProbe(normalizedEngine, ctx.cwd, this.debounceMs);
  }

  refresh(cwd: string): boolean {
    if (this.disposed) return false;
    if (!this.activeIsTauri || !this.activeInstalled || !this.activeEngine) {
      return false;
    }

    this.attemptedEngines.delete(this.activeEngine);
    this.startProbe(this.activeEngine, cwd, 0);
    return true;
  }

  private startProbe(engineKey: string, cwd: string, delayMs: number): void {
    this.clearDebounceTimer();
    this.requestSeq += 1;
    const seq = this.requestSeq;
    const cleanCwd = cwd.trim();

    delete this.failedByEngine[engineKey];
    this.probingEngine = engineKey;
    this.emitState();

    const dispatch = () => {
      this.debounceTimer = null;
      if (this.disposed || seq !== this.requestSeq || this.activeEngine !== engineKey) {
        return;
      }

      void this.probeInvoke('acp_probe_engine_capabilities', {
        args: {
          engine: engineKey,
          cwd: cleanCwd || null,
        },
      })
        .then((res) => {
          if (this.disposed || seq !== this.requestSeq || this.activeEngine !== engineKey) {
            return;
          }

          this.attemptedEngines.add(engineKey);
          delete this.failedByEngine[engineKey];
          this.probingEngine = null;

          const availableModels = sanitizeCachedModels(res?.availableModels ?? []);
          const availableThoughtLevels = sanitizeCachedThoughtLevels(
            res?.availableThoughtLevels ?? [],
          );

          if (availableModels.length > 0 || availableThoughtLevels.length > 0) {
            const nextDefaults = recordAcpEngineRuntimePreferences(
              {
                engine: engineKey,
                availableModels,
                availableThoughtLevels,
                rememberSelection: false,
              },
              this.storage,
            );
            this.onDefaultsUpdated?.(nextDefaults);
          }

          this.emitState();
        })
        .catch(() => {
          if (this.disposed || seq !== this.requestSeq || this.activeEngine !== engineKey) {
            return;
          }

          this.attemptedEngines.add(engineKey);
          this.failedByEngine[engineKey] = true;
          this.probingEngine = null;
          this.emitState();
        });
    };

    if (delayMs > 0) {
      this.debounceTimer = setTimeout(dispatch, delayMs);
    } else {
      dispatch();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.clearDebounceTimer();
    this.requestSeq += 1;
    this.probingEngine = null;
  }
}

export interface UseAcpEngineCapabilitiesProbeOptions {
  engineKey: string;
  cwd: string;
  detectedInstalled: boolean;
  hasCachedModels: boolean;
  isTauriRuntime?: boolean;
  debounceMs?: number;
  probeInvoke?: AcpProbeInvokeFn;
  onDefaultsUpdated: (nextDefaults: AcpCreateDefaults) => void;
}

export interface UseAcpEngineCapabilitiesProbeResult {
  probing: boolean;
  probeFailed: boolean;
  canManualRefresh: boolean;
  refresh: () => void;
}

export function useAcpEngineCapabilitiesProbe({
  engineKey,
  cwd,
  detectedInstalled,
  hasCachedModels,
  isTauriRuntime,
  debounceMs = ACP_ENGINE_CAPABILITIES_PROBE_DEBOUNCE_MS,
  probeInvoke,
  onDefaultsUpdated,
}: UseAcpEngineCapabilitiesProbeOptions): UseAcpEngineCapabilitiesProbeResult {
  const runtimeIsTauri = isTauriRuntime ?? isPlatformTauriRuntime();
  const cwdRef = useRef(cwd);
  cwdRef.current = cwd;
  const onDefaultsUpdatedRef = useRef(onDefaultsUpdated);
  onDefaultsUpdatedRef.current = onDefaultsUpdated;

  const [state, setState] = useState<EngineCapabilitiesProbeState>({
    probing: false,
    probingEngine: null,
    probeFailed: false,
  });

  const coordinatorRef = useRef<AcpEngineCapabilitiesProbeCoordinator | null>(null);
  const ensureCoordinator = useCallback(() => {
    if (!coordinatorRef.current) {
      coordinatorRef.current = new AcpEngineCapabilitiesProbeCoordinator({
        debounceMs,
        probeInvoke,
        onDefaultsUpdated: (next) => onDefaultsUpdatedRef.current(next),
        onStateChange: (nextState) => setState(nextState),
      });
    }
    return coordinatorRef.current;
  }, [debounceMs, probeInvoke]);

  useEffect(() => {
    const coord = ensureCoordinator();
    return () => {
      coord.dispose();
      if (coordinatorRef.current === coord) {
        coordinatorRef.current = null;
      }
    };
  }, [ensureCoordinator]);

  useEffect(() => {
    const coord = ensureCoordinator();
    coord.syncContext({
      engineKey,
      cwd: cwdRef.current,
      detectedInstalled,
      hasCachedModels,
      isTauriRuntime: runtimeIsTauri,
    });
  }, [detectedInstalled, engineKey, ensureCoordinator, hasCachedModels, runtimeIsTauri]);

  const refresh = useCallback(() => {
    ensureCoordinator().refresh(cwdRef.current);
  }, [ensureCoordinator]);

  return {
    probing: state.probing,
    probeFailed: state.probeFailed,
    canManualRefresh: Boolean(runtimeIsTauri && detectedInstalled && engineKey.trim().length > 0),
    refresh,
  };
}
