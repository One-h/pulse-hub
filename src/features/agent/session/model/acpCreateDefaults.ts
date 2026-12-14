import type {
  AcpModelOption,
  AcpPermissionMode,
  AcpSessionCardRecord,
  AcpThoughtLevelOption,
  DefaultAcpPermissionMode,
} from '@contracts';
import { defaultToAcpPermissionMode } from '@shared/config/desktopSettings';
import {
  ACP_ENGINE_IDS,
  getPreviewEngineModelPreset,
  normalizeAcpEngineId,
} from '../../timeline/model/acpSessionTimeline';

export const ACP_CREATE_DEFAULTS_STORAGE_KEY = 'pulse-hub:acp-create-defaults:v1';
export const ACP_CREATE_DEFAULTS_VERSION = 1;

const VALID_PERMISSION_MODES = new Set<AcpPermissionMode>([
  'ask',
  'auto_session',
  'read_only',
]);

export interface AcpEngineCreateDefaults {
  /** Remembered model ID for this engine (`null` explicitly means Engine Default). */
  modelId?: string | null;
  /** Remembered thought level value for this engine (`null` explicitly means Engine Default). */
  thoughtLevel?: string | null;
  /** Last known model candidates discovered for this engine. */
  cachedModels?: AcpModelOption[];
  /** Last known thought level candidates discovered for this engine. */
  cachedThoughtLevels?: AcpThoughtLevelOption[];
}

export interface AcpCreateDefaults {
  version: number;
  cwd?: string;
  engine?: string;
  permissionMode?: AcpPermissionMode;
  autoDeliverArtifacts?: boolean;
  perEngine: Record<string, AcpEngineCreateDefaults>;
}

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem?: (key: string) => void;
}

export interface RecordAcpSessionCreatedDefaultsInput {
  engine: string;
  cwd: string;
  permissionMode?: AcpPermissionMode;
  autoDeliverArtifacts?: boolean;
  /** Pass `''` or `null` to explicitly remember "Engine Default", or `undefined` to leave unchanged. */
  modelId?: string | null;
  /** Pass `''` or `null` to explicitly remember "Engine Default", or `undefined` to leave unchanged. */
  thoughtLevel?: string | null;
  availableModels?: readonly AcpModelOption[];
  availableThoughtLevels?: readonly AcpThoughtLevelOption[];
}

export interface RecordAcpEngineRuntimePreferencesInput {
  engine: string;
  modelId?: string | null;
  thoughtLevel?: string | null;
  availableModels?: readonly AcpModelOption[];
  availableThoughtLevels?: readonly AcpThoughtLevelOption[];
  /**
   * When true (default), updates the engine's remembered `modelId` / `thoughtLevel` selection.
   * When false (passive live metadata sync), refreshes only `cachedModels` / `cachedThoughtLevels`.
   */
  rememberSelection?: boolean;
}

export interface ResolveInitialAcpCreateFormValuesInput {
  stored: AcpCreateDefaults;
  defaultEngine?: string;
  defaultCwd?: string;
  recentCwds?: readonly string[];
  defaultPermissionMode?: DefaultAcpPermissionMode;
  defaultAutoDeliverArtifacts?: boolean;
}

export interface ResolvedAcpCreateFormValues {
  engine: string;
  cwd: string;
  permissionMode: AcpPermissionMode;
  autoDeliverArtifacts: boolean;
  modelId: string;
  thoughtLevel: string;
  hasStoredCwd: boolean;
  hasStoredPermissionMode: boolean;
  hasStoredAutoDeliverArtifacts: boolean;
}

export interface ResolveEngineCandidatesInput {
  engine: string;
  stored: AcpCreateDefaults;
  sessions?: readonly AcpSessionCardRecord[];
  desktopHost: boolean;
}

export interface ResolvedEngineCandidates {
  models: AcpModelOption[];
  thoughtLevels: AcpThoughtLevelOption[];
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function createEmptyAcpCreateDefaults(): AcpCreateDefaults {
  return {
    version: ACP_CREATE_DEFAULTS_VERSION,
    perEngine: {},
  };
}

/**
 * Resolves a stable, normalized key for per-engine preferences so aliases like
 * `claude-code` and `claude` share the same slot while custom engines keep their name.
 */
export function resolveEnginePreferenceKey(rawEngine: string): string {
  const trimmed = rawEngine.trim();
  if (!trimmed) return '';
  const normalized = normalizeAcpEngineId(trimmed);
  return normalized === 'custom' ? trimmed : normalized;
}

function sanitizeOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function sanitizeNullableString(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function sanitizePermissionMode(value: unknown): AcpPermissionMode | undefined {
  if (typeof value !== 'string') return undefined;
  return VALID_PERMISSION_MODES.has(value as AcpPermissionMode)
    ? (value as AcpPermissionMode)
    : undefined;
}

export function sanitizeCachedModels(raw: unknown): AcpModelOption[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: AcpModelOption[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const modelId = sanitizeOptionalString(obj.modelId);
    if (!modelId || seen.has(modelId)) continue;
    seen.add(modelId);
    const name = sanitizeOptionalString(obj.name) ?? modelId;
    const description = sanitizeOptionalString(obj.description) ?? null;
    out.push(description ? { modelId, name, description } : { modelId, name });
  }
  return out;
}

export function sanitizeCachedThoughtLevels(raw: unknown): AcpThoughtLevelOption[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: AcpThoughtLevelOption[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const value = sanitizeOptionalString(obj.value);
    if (!value || seen.has(value)) continue;
    seen.add(value);
    const name = sanitizeOptionalString(obj.name) ?? value;
    const description = sanitizeOptionalString(obj.description) ?? null;
    out.push(description ? { value, name, description } : { value, name });
  }
  return out;
}

function sanitizeEngineEntry(raw: unknown): AcpEngineCreateDefaults | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const modelId = sanitizeNullableString(obj.modelId);
  const thoughtLevel = sanitizeNullableString(obj.thoughtLevel);
  const cachedModels = sanitizeCachedModels(obj.cachedModels);
  const cachedThoughtLevels = sanitizeCachedThoughtLevels(obj.cachedThoughtLevels);

  const entry: AcpEngineCreateDefaults = {};
  if (modelId !== undefined) entry.modelId = modelId;
  if (thoughtLevel !== undefined) entry.thoughtLevel = thoughtLevel;
  if (cachedModels.length > 0) entry.cachedModels = cachedModels;
  if (cachedThoughtLevels.length > 0) entry.cachedThoughtLevels = cachedThoughtLevels;

  return Object.keys(entry).length > 0 ? entry : null;
}

/**
 * Parses and sanitizes persisted ACP creation defaults with forward/backward
 * version compatibility and corruption resilience.
 */
export function parseAcpCreateDefaults(raw: unknown): AcpCreateDefaults {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return createEmptyAcpCreateDefaults();
  }
  const obj = raw as Record<string, unknown>;
  if (
    obj.version !== undefined &&
    (typeof obj.version !== 'number' ||
      !Number.isFinite(obj.version) ||
      obj.version < 1)
  ) {
    return createEmptyAcpCreateDefaults();
  }

  const out: AcpCreateDefaults = createEmptyAcpCreateDefaults();
  const cwd = sanitizeOptionalString(obj.cwd);
  if (cwd) out.cwd = cwd;

  const rawEngine = sanitizeOptionalString(obj.engine);
  if (rawEngine) {
    const key = resolveEnginePreferenceKey(rawEngine);
    if (key) out.engine = key;
  }

  const permissionMode = sanitizePermissionMode(obj.permissionMode);
  if (permissionMode) out.permissionMode = permissionMode;

  if (typeof obj.autoDeliverArtifacts === 'boolean') {
    out.autoDeliverArtifacts = obj.autoDeliverArtifacts;
  }

  if (obj.perEngine && typeof obj.perEngine === 'object' && !Array.isArray(obj.perEngine)) {
    for (const [rawKey, rawEntry] of Object.entries(obj.perEngine as Record<string, unknown>)) {
      const engineKey = resolveEnginePreferenceKey(rawKey);
      if (!engineKey) continue;
      const sanitized = sanitizeEngineEntry(rawEntry);
      if (sanitized) {
        out.perEngine[engineKey] = sanitized;
      }
    }
  }

  return out;
}

export function loadAcpCreateDefaults(storage?: StorageLike | null): AcpCreateDefaults {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) {
    return createEmptyAcpCreateDefaults();
  }
  try {
    const raw = target.getItem(ACP_CREATE_DEFAULTS_STORAGE_KEY);
    if (!raw) {
      return createEmptyAcpCreateDefaults();
    }
    const parsed = JSON.parse(raw) as unknown;
    return parseAcpCreateDefaults(parsed);
  } catch {
    return createEmptyAcpCreateDefaults();
  }
}

export function saveAcpCreateDefaults(
  defaults: AcpCreateDefaults,
  storage?: StorageLike | null,
): AcpCreateDefaults {
  const normalized = parseAcpCreateDefaults({
    ...defaults,
    version: ACP_CREATE_DEFAULTS_VERSION,
  });
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) {
    return normalized;
  }
  try {
    target.setItem(ACP_CREATE_DEFAULTS_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Ignore storage quota or private browsing errors gracefully.
  }
  return normalized;
}

/**
 * Records preferences immediately after creating an ACP session card.
 * Global fields (`cwd`, `engine`, `permissionMode`, `autoDeliverArtifacts`) and
 * per-engine fields (`modelId`, `thoughtLevel`, `cachedModels`, `cachedThoughtLevels`)
 * are stored independently so engine-specific IDs never leak across engines.
 */
export function recordAcpSessionCreatedDefaults(
  input: RecordAcpSessionCreatedDefaultsInput,
  storage?: StorageLike | null,
): AcpCreateDefaults {
  const current = loadAcpCreateDefaults(storage);
  const engineKey = resolveEnginePreferenceKey(input.engine);
  const cleanCwd = sanitizeOptionalString(input.cwd);
  const nextPerEngine: Record<string, AcpEngineCreateDefaults> = { ...current.perEngine };

  if (engineKey) {
    const prevEntry = nextPerEngine[engineKey] ?? {};
    const nextEntry: AcpEngineCreateDefaults = { ...prevEntry };

    if (input.modelId !== undefined) {
      nextEntry.modelId = sanitizeNullableString(input.modelId) ?? null;
    }
    if (input.thoughtLevel !== undefined) {
      nextEntry.thoughtLevel = sanitizeNullableString(input.thoughtLevel) ?? null;
    }
    const nextModels = sanitizeCachedModels(input.availableModels);
    if (nextModels.length > 0) {
      nextEntry.cachedModels = nextModels;
    }
    const nextThoughtLevels = sanitizeCachedThoughtLevels(input.availableThoughtLevels);
    if (nextThoughtLevels.length > 0) {
      nextEntry.cachedThoughtLevels = nextThoughtLevels;
    }

    if (Object.keys(nextEntry).length > 0) {
      nextPerEngine[engineKey] = nextEntry;
    }
  }

  const next: AcpCreateDefaults = {
    ...current,
    version: ACP_CREATE_DEFAULTS_VERSION,
    ...(cleanCwd ? { cwd: cleanCwd } : {}),
    ...(engineKey ? { engine: engineKey } : {}),
    ...(input.permissionMode && VALID_PERMISSION_MODES.has(input.permissionMode)
      ? { permissionMode: input.permissionMode }
      : {}),
    ...(typeof input.autoDeliverArtifacts === 'boolean'
      ? { autoDeliverArtifacts: input.autoDeliverArtifacts }
      : {}),
    perEngine: nextPerEngine,
  };

  return saveAcpCreateDefaults(next, storage);
}

/**
 * Syncs per-engine model/thought-level preferences and candidate lists when the user
 * switches controls on an existing ACP card or when a live session reports metadata.
 */
export function recordAcpEngineRuntimePreferences(
  input: RecordAcpEngineRuntimePreferencesInput,
  storage?: StorageLike | null,
): AcpCreateDefaults {
  const engineKey = resolveEnginePreferenceKey(input.engine);
  const current = loadAcpCreateDefaults(storage);
  if (!engineKey) {
    return current;
  }

  const rememberSelection = input.rememberSelection !== false;
  const prevEntry = current.perEngine[engineKey] ?? {};
  const nextEntry: AcpEngineCreateDefaults = { ...prevEntry };
  let changed = false;

  if (rememberSelection && input.modelId !== undefined) {
    const cleanModel = sanitizeNullableString(input.modelId);
    if (cleanModel !== undefined && nextEntry.modelId !== cleanModel) {
      nextEntry.modelId = cleanModel;
      changed = true;
    }
  }
  if (rememberSelection && input.thoughtLevel !== undefined) {
    const cleanLevel = sanitizeNullableString(input.thoughtLevel);
    if (cleanLevel !== undefined && nextEntry.thoughtLevel !== cleanLevel) {
      nextEntry.thoughtLevel = cleanLevel;
      changed = true;
    }
  }

  const nextModels = sanitizeCachedModels(input.availableModels);
  if (nextModels.length > 0) {
    const prevJson = JSON.stringify(nextEntry.cachedModels ?? []);
    const nextJson = JSON.stringify(nextModels);
    if (prevJson !== nextJson) {
      nextEntry.cachedModels = nextModels;
      changed = true;
    }
  }

  const nextThoughtLevels = sanitizeCachedThoughtLevels(input.availableThoughtLevels);
  if (nextThoughtLevels.length > 0) {
    const prevJson = JSON.stringify(nextEntry.cachedThoughtLevels ?? []);
    const nextJson = JSON.stringify(nextThoughtLevels);
    if (prevJson !== nextJson) {
      nextEntry.cachedThoughtLevels = nextThoughtLevels;
      changed = true;
    }
  }

  if (!changed) {
    return current;
  }

  const next: AcpCreateDefaults = {
    ...current,
    version: ACP_CREATE_DEFAULTS_VERSION,
    perEngine: {
      ...current.perEngine,
      [engineKey]: nextEntry,
    },
  };
  return saveAcpCreateDefaults(next, storage);
}

/**
 * Resolves initial form values for `AddAcpSessionSection` and quick creation:
 * - `cwd`: stored non-empty cwd -> `recentCwds[0]` -> `defaultCwd` -> `'~/workspace/pulse-hub'`
 * - `engine`: stored engine (if valid built-in) -> `defaultEngine` -> `'claude'`
 * - `permissionMode`: stored permissionMode -> global default setting
 * - `autoDeliverArtifacts`: stored boolean -> global default setting
 * - `modelId` / `thoughtLevel`: strictly scoped to `stored.perEngine[engine]`
 */
export function resolveInitialAcpCreateFormValues({
  stored,
  defaultEngine,
  defaultCwd,
  recentCwds = [],
  defaultPermissionMode = 'ask',
  defaultAutoDeliverArtifacts = false,
}: ResolveInitialAcpCreateFormValuesInput): ResolvedAcpCreateFormValues {
  const builtinSet = new Set<string>(ACP_ENGINE_IDS);
  const storedEngine = stored.engine ? resolveEnginePreferenceKey(stored.engine) : '';
  const fallbackEngine = defaultEngine ? resolveEnginePreferenceKey(defaultEngine) : '';

  const engine =
    storedEngine && builtinSet.has(storedEngine)
      ? storedEngine
      : fallbackEngine && builtinSet.has(fallbackEngine)
        ? fallbackEngine
        : 'claude';

  const firstRecentCwd = recentCwds.map((c) => c.trim()).find((c) => c.length > 0);
  const cleanDefaultCwd = defaultCwd?.trim() || '';
  const hasStoredCwd = Boolean(stored.cwd && stored.cwd.trim().length > 0);
  const cwd =
    (hasStoredCwd ? stored.cwd!.trim() : '') ||
    firstRecentCwd ||
    cleanDefaultCwd ||
    '~/workspace/pulse-hub';

  const hasStoredPermissionMode = Boolean(stored.permissionMode);
  const permissionMode =
    stored.permissionMode ?? defaultToAcpPermissionMode(defaultPermissionMode);

  const hasStoredAutoDeliverArtifacts = typeof stored.autoDeliverArtifacts === 'boolean';
  const autoDeliverArtifacts = hasStoredAutoDeliverArtifacts
    ? Boolean(stored.autoDeliverArtifacts)
    : Boolean(defaultAutoDeliverArtifacts);

  const engineEntry = stored.perEngine[engine];
  const modelId = typeof engineEntry?.modelId === 'string' ? engineEntry.modelId : '';
  const thoughtLevel =
    typeof engineEntry?.thoughtLevel === 'string' ? engineEntry.thoughtLevel : '';

  return {
    engine,
    cwd,
    permissionMode,
    autoDeliverArtifacts,
    modelId,
    thoughtLevel,
    hasStoredCwd,
    hasStoredPermissionMode,
    hasStoredAutoDeliverArtifacts,
  };
}

/**
 * Resolves known/cached candidate models and thought levels for a given engine,
 * merging persisted cache, live sessions of the same engine, and browser preview presets.
 */
export function resolveEngineCandidates({
  engine,
  stored,
  sessions = [],
  desktopHost,
}: ResolveEngineCandidatesInput): ResolvedEngineCandidates {
  const engineKey = resolveEnginePreferenceKey(engine);
  if (!engineKey) {
    return { models: [], thoughtLevels: [] };
  }

  const cachedEntry = stored.perEngine[engineKey];
  const modelMap = new Map<string, AcpModelOption>();
  const thoughtMap = new Map<string, AcpThoughtLevelOption>();

  const addModels = (list: readonly AcpModelOption[] | undefined) => {
    if (!list) return;
    for (const opt of sanitizeCachedModels(list)) {
      if (!modelMap.has(opt.modelId)) {
        modelMap.set(opt.modelId, opt);
      }
    }
  };
  const addThoughtLevels = (list: readonly AcpThoughtLevelOption[] | undefined) => {
    if (!list) return;
    for (const opt of sanitizeCachedThoughtLevels(list)) {
      if (!thoughtMap.has(opt.value)) {
        thoughtMap.set(opt.value, opt);
      }
    }
  };

  // Prefer fresh metadata from live sessions of the same engine first, then cached preferences.
  const matchingSessions = [...sessions]
    .filter((s) => resolveEnginePreferenceKey(s.engine) === engineKey)
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));

  for (const sess of matchingSessions) {
    if (sess.modelSwitchSupported !== false && (sess.availableModels?.length ?? 0) > 0) {
      addModels(sess.availableModels);
    }
    if (
      sess.thoughtLevelSwitchSupported !== false &&
      (sess.availableThoughtLevels?.length ?? 0) > 0
    ) {
      addThoughtLevels(sess.availableThoughtLevels);
    }
  }

  addModels(cachedEntry?.cachedModels);
  addThoughtLevels(cachedEntry?.cachedThoughtLevels);

  // In non-desktop browser preview mode, expose switchable preview presets so users and E2E tests
  // can pick engine-specific models/thought levels right from the creation form.
  if (!desktopHost) {
    const preset = getPreviewEngineModelPreset(engineKey);
    if (preset.modelSwitchSupported && preset.availableModels.length > 1) {
      addModels(preset.availableModels);
    }
    if (preset.thoughtLevelSwitchSupported && preset.availableThoughtLevels.length > 0) {
      addThoughtLevels(preset.availableThoughtLevels);
    }
  }

  return {
    models: Array.from(modelMap.values()),
    thoughtLevels: Array.from(thoughtMap.values()),
  };
}
