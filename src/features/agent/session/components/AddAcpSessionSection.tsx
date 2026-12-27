import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  loadAcpCreateDefaults,
  recordAcpSessionCreatedDefaults,
  resolveEngineCandidates,
  resolveEnginePreferenceKey,
  resolveInitialAcpCreateFormValues,
  type AcpCreateDefaults,
} from '../model/acpCreateDefaults';
import {
  ACP_ENGINE_IDS,
  extractCwdName,
  getAcpEngineMeta,
  normalizeAcpEngineId,
} from '../../timeline/model/acpSessionTimeline';
import { getNewAcpSessionShortcutHint } from '../model/acpShortcuts';
import { openExternalUrlFromBridge } from '@shared/lib/externalUrl';
import { isMacPlatform } from '@shared/lib/platformInfo';
import type {
  AcpPermissionMode,
  AcpSessionCardRecord,
  DefaultAcpPermissionMode,
  DetectedAcpAgent,
} from '@contracts';
import { getRuntimeMode } from '@platform/runtime';
import { useAcpEngineCapabilitiesProbe } from '../hooks/useAcpEngineCapabilitiesProbe';
import type { CreateAcpSessionCardInput } from '../hooks/useAcpSessions';
import { useI18n } from '@shared/i18n';
import { defaultToAcpPermissionMode } from '@shared/config/desktopSettings';
import { AcpPermissionModeSegmented } from './AcpPermissionModeSegmented';
import './acp-session-card.css';
import './acp-auto-deliver.css';
import './acp-create-defaults.css';

const INSTALL_GUIDES: Record<string, string> = {
  claude: 'https://code.claude.com/docs/en/setup',
  codex: 'https://developers.openai.com/codex/cli/',
  opencode: 'https://opencode.ai/docs/',
  agy: 'https://antigravity.google/docs/install/?tab=cli',
  dsh: 'https://github.com/deepseek-ai/deepseek-harness',
};

interface EngineDraftSelection {
  modelId: string;
  thoughtLevel: string;
}

export interface AddAcpSessionSectionProps {
  agents: readonly DetectedAcpAgent[];
  sessions?: readonly AcpSessionCardRecord[];
  defaultEngine?: string;
  onOpenAgentSettings?: () => void;
  defaultCwd: string;
  defaultPermissionMode?: DefaultAcpPermissionMode;
  defaultAutoDeliverArtifacts?: boolean;
  recentCwds?: readonly string[];
  autoFocusToken?: number;
  creating?: boolean;
  onCreateSessionCard: (input: CreateAcpSessionCardInput) => Promise<unknown>;
  onPickDirectory?: (defaultPath?: string) => Promise<string | null>;
  onRemoveRecentCwd?: (cwd: string) => void | Promise<void>;
  onCreated?: () => void;
}

function buildInitialDraftPerEngine(
  stored: AcpCreateDefaults,
): Record<string, EngineDraftSelection> {
  const out: Record<string, EngineDraftSelection> = {};
  for (const [engineKey, entry] of Object.entries(stored.perEngine)) {
    out[engineKey] = {
      modelId: typeof entry.modelId === 'string' ? entry.modelId : '',
      thoughtLevel: typeof entry.thoughtLevel === 'string' ? entry.thoughtLevel : '',
    };
  }
  return out;
}

export const AddAcpSessionSection: React.FC<AddAcpSessionSectionProps> = ({
  agents,
  sessions = [],
  defaultEngine,
  onOpenAgentSettings,
  defaultCwd,
  defaultPermissionMode = 'ask',
  defaultAutoDeliverArtifacts = false,
  recentCwds = [],
  autoFocusToken = 0,
  creating = false,
  onCreateSessionCard,
  onPickDirectory,
  onRemoveRecentCwd,
  onCreated,
}) => {
  const { resolvedLocale, t } = useI18n();
  const s = t.acpSession;
  const resolvedDefaultPerm = defaultToAcpPermissionMode(defaultPermissionMode);
  const shortcutHint = useMemo(() => getNewAcpSessionShortcutHint(isMacPlatform()), []);

  const [initialBootstrap] = useState(() => {
    const stored = loadAcpCreateDefaults();
    const form = resolveInitialAcpCreateFormValues({
      stored,
      defaultEngine,
      defaultCwd,
      recentCwds,
      defaultPermissionMode,
      defaultAutoDeliverArtifacts,
    });
    return { stored, form };
  });
  const [storedDefaults, setStoredDefaults] = useState<AcpCreateDefaults>(
    () => initialBootstrap.stored,
  );
  const initialForm = initialBootstrap.form;

  const [choice, setChoice] = useState<string>();
  const [allowNpx, setAllowNpx] = useState(false);
  const hasCustom = agents.some((a) => a.id === 'custom' && a.command.trim());
  const preferred = defaultEngine === 'custom' && hasCustom ? 'custom' : initialForm.engine;
  const firstInstalled = agents.find((a) => a.installed);
  const preferredMissing = agents.some(
    (a) => normalizeAcpEngineId(a.id) === preferred && !a.installed,
  );
  // Detection can finish after opening the form. Keep explicit choices for install help.
  const selectedEngine = choice ?? (
    preferred !== 'custom' && preferredMissing && firstInstalled
      ? normalizeAcpEngineId(firstInstalled.id)
      : preferred
  );
  const [cwd, setCwd] = useState<string>(initialForm.cwd);
  const [cwdDirty, setCwdDirty] = useState(initialForm.hasStoredCwd);
  const [permissionMode, setPermissionMode] = useState<AcpPermissionMode>(
    initialForm.permissionMode,
  );
  const [permissionDirty, setPermissionDirty] = useState(initialForm.hasStoredPermissionMode);
  const [autoDeliverArtifacts, setAutoDeliverArtifacts] = useState<boolean>(
    initialForm.autoDeliverArtifacts,
  );
  const [autoDeliverDirty, setAutoDeliverDirty] = useState(
    initialForm.hasStoredAutoDeliverArtifacts,
  );
  const [draftPerEngine, setDraftPerEngine] = useState<Record<string, EngineDraftSelection>>(() =>
    buildInitialDraftPerEngine(storedDefaults),
  );
  const [title, setTitle] = useState<string>('');
  const [recentOpen, setRecentOpen] = useState(false);
  const [pickingDir, setPickingDir] = useState(false);

  const formRef = useRef<HTMLFormElement | null>(null);
  const cwdWrapRef = useRef<HTMLDivElement | null>(null);
  const cwdInputRef = useRef<HTMLInputElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const cwdRef = useRef(cwd);
  cwdRef.current = cwd;

  const firstRecentCwd = useMemo(
    () => recentCwds.map((c) => c.trim()).find((c) => c.length > 0) ?? '',
    [recentCwds],
  );

  useEffect(() => {
    if (!cwdDirty) {
      const nextCwd = firstRecentCwd || defaultCwd;
      if (nextCwd) {
        setCwd(nextCwd);
      }
    }
  }, [cwdDirty, defaultCwd, firstRecentCwd]);

  useEffect(() => {
    if (!permissionDirty) {
      setPermissionMode(resolvedDefaultPerm);
    }
  }, [permissionDirty, resolvedDefaultPerm]);

  useEffect(() => {
    if (!autoDeliverDirty) {
      setAutoDeliverArtifacts(Boolean(defaultAutoDeliverArtifacts));
    }
  }, [autoDeliverDirty, defaultAutoDeliverArtifacts]);

  useEffect(() => {
    if (!recentOpen) return;
    const handleOutside = (e: PointerEvent) => {
      if (cwdWrapRef.current && !cwdWrapRef.current.contains(e.target as Node)) {
        setRecentOpen(false);
      }
    };
    window.addEventListener('pointerdown', handleOutside, true);
    return () => window.removeEventListener('pointerdown', handleOutside, true);
  }, [recentOpen]);

  // When triggered via Cmd+N / Ctrl+N, scroll the ACP creation form into view and focus an input
  // so the user can review remembered defaults and press Enter immediately to create the card.
  useEffect(() => {
    if (autoFocusToken <= 0) return;
    const focusForm = () => {
      formRef.current?.scrollIntoView?.({ block: 'nearest' });
      const targetInput = cwdRef.current.trim() ? titleInputRef.current : cwdInputRef.current;
      targetInput?.focus();
    };
    focusForm();
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      return;
    }
    const frameId = window.requestAnimationFrame(focusForm);
    return () => window.cancelAnimationFrame(frameId);
  }, [autoFocusToken]);

  const engineKey = resolveEnginePreferenceKey(selectedEngine) || selectedEngine;
  const currentEngineDraft = draftPerEngine[engineKey] ?? { modelId: '', thoughtLevel: '' };
  const selectedModelId = currentEngineDraft.modelId;
  const selectedThoughtLevel = currentEngineDraft.thoughtLevel;
  const desktopHost = getRuntimeMode() === 'tauri';

  const selectedDetectedAgent = agents.find((a) => resolveEnginePreferenceKey(a.id) === engineKey);
  const isSelectedEngineInstalled = Boolean(selectedDetectedAgent?.installed);
  const custom = selectedEngine === 'custom';
  const missing = !custom && selectedDetectedAgent?.installed === false;
  const needsAdapter = selectedEngine === 'claude' || selectedEngine === 'codex';
  // A resolved npx can still run the adapter without the vendor CLI on PATH.
  const canTryNpx = needsAdapter && /[\\/]npx(?:\.cmd|\.exe)?$/i.test(selectedDetectedAgent?.command ?? '');
  const blocked = custom ? !hasCustom : missing && !(canTryNpx && allowNpx);

  const candidates = useMemo(
    () =>
      resolveEngineCandidates({
        engine: engineKey,
        stored: storedDefaults,
        sessions,
        desktopHost,
      }),
    [desktopHost, engineKey, sessions, storedDefaults],
  );

  const {
    probing,
    probeFailed,
    canManualRefresh,
    refresh: handleRefreshCapabilities,
  } = useAcpEngineCapabilitiesProbe({
    engineKey,
    cwd,
    detectedInstalled: isSelectedEngineInstalled,
    hasCachedModels: candidates.models.length > 0,
    desktopHost,
    onDefaultsUpdated: setStoredDefaults,
  });

  const modelOptions = useMemo(() => {
    if (!selectedModelId) return candidates.models;
    if (candidates.models.some((m) => m.modelId === selectedModelId)) {
      return candidates.models;
    }
    return [...candidates.models, { modelId: selectedModelId, name: selectedModelId }];
  }, [candidates.models, selectedModelId]);

  const thoughtLevelOptions = useMemo(() => {
    if (!selectedThoughtLevel) return candidates.thoughtLevels;
    if (candidates.thoughtLevels.some((opt) => opt.value === selectedThoughtLevel)) {
      return candidates.thoughtLevels;
    }
    return [
      ...candidates.thoughtLevels,
      { value: selectedThoughtLevel, name: selectedThoughtLevel },
    ];
  }, [candidates.thoughtLevels, selectedThoughtLevel]);

  const showModelSelect = modelOptions.length > 0;
  const showThoughtSelect = thoughtLevelOptions.length > 0;

  const handleChangeModel = (nextModelId: string) => {
    setDraftPerEngine((prev) => ({
      ...prev,
      [engineKey]: {
        modelId: nextModelId,
        thoughtLevel: prev[engineKey]?.thoughtLevel ?? '',
      },
    }));
  };

  const handleChangeThoughtLevel = (nextThoughtLevel: string) => {
    setDraftPerEngine((prev) => ({
      ...prev,
      [engineKey]: {
        modelId: prev[engineKey]?.modelId ?? '',
        thoughtLevel: nextThoughtLevel,
      },
    }));
  };

  const handleBrowse = async () => {
    if (!onPickDirectory || pickingDir) return;
    setPickingDir(true);
    try {
      const picked = await onPickDirectory(cwd);
      if (picked) {
        setCwd(picked);
        setCwdDirty(true);
        setRecentOpen(false);
      }
    } finally {
      setPickingDir(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCwd = cwd.trim();
    if (!cleanCwd || creating || blocked) return;
    const cleanModelId = selectedModelId.trim();
    const cleanThoughtLevel = selectedThoughtLevel.trim();
    const created = await onCreateSessionCard({
      engine: selectedEngine,
      cwd: cleanCwd,
      title: title.trim() || undefined,
      modelId: cleanModelId || undefined,
      thoughtLevel: cleanThoughtLevel || undefined,
      permissionMode,
      autoDeliverArtifacts,
    });
    if (created) {
      const saved = recordAcpSessionCreatedDefaults({
        engine: selectedEngine,
        cwd: cleanCwd,
        permissionMode,
        autoDeliverArtifacts,
        modelId: cleanModelId || null,
        thoughtLevel: cleanThoughtLevel || null,
        availableModels: candidates.models,
        availableThoughtLevels: candidates.thoughtLevels,
      });
      setStoredDefaults(saved);
      setCwdDirty(true);
      setPermissionDirty(true);
      setAutoDeliverDirty(true);
      setTitle('');
      onCreated?.();
    }
  };

  return (
    <form
      ref={formRef}
      className="add-card-acp-section"
      data-testid="add-acp-session-form"
      onSubmit={(e) => void handleCreate(e)}
    >
      <div className="add-card-acp-head">
        <div className="add-card-acp-title-row">
          <span className="add-card-acp-title">{s.addTitle}</span>
          <kbd
            className="add-card-acp-shortcut-kbd"
            data-testid="add-acp-shortcut-badge"
            title={s.addShortcutTitle(shortcutHint)}
          >
            {shortcutHint}
          </kbd>
        </div>
        <span className="add-card-acp-subtitle">{s.addSubtitle}</span>
      </div>

      <div className="add-card-acp-engines" role="radiogroup" aria-label={s.selectEngineAria}>
        {[...ACP_ENGINE_IDS, ...(hasCustom ? ['custom'] : [])].map((engineId) => {
          const meta = getAcpEngineMeta(engineId, resolvedLocale);
          const detected = agents.find((a) => normalizeAcpEngineId(a.id) === engineId);
          const isSelected = selectedEngine === engineId;
          return (
            <button
              key={engineId}
              type="button"
              role="radio"
              aria-checked={isSelected}
              data-engine-id={engineId}
              className={`add-card-acp-engine-chip ${isSelected ? 'is-selected' : ''}`}
              onClick={() => {
                setChoice(engineId);
                setAllowNpx(false);
              }}
            >
              <span>{engineId === 'custom' ? s.customAgentFallback : meta.label}</span>
              {engineId !== 'custom' && detected?.installed === false && (
                <span className="acp-missing-badge">{t.agentTab.missingBadge}</span>
              )}
              {detected?.installed && <span title={s.installedBadgeTitle}>●</span>}
            </button>
          );
        })}
      </div>

      {(missing || custom) && (
        <div className="acp-install-guide">
          {missing && (
            <>
              <button
                type="button"
                className="ghost-btn"
                onClick={() => void openExternalUrlFromBridge(INSTALL_GUIDES[selectedEngine])}
              >
                {s.installAgent(getAcpEngineMeta(selectedEngine, resolvedLocale).label)} ↗
              </button>
              {needsAdapter && !canTryNpx && (
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() => void openExternalUrlFromBridge('https://nodejs.org/en/download')}
                >
                  {s.installAgent('Node.js (npx)')} ↗
                </button>
              )}
              <span>{s.retryDetection}</span>
            </>
          )}
          {onOpenAgentSettings && (
            <button type="button" className="ghost-btn" onClick={onOpenAgentSettings}>{s.agentSettings}</button>
          )}
          {missing && canTryNpx && (
            <label>
              <input type="checkbox" checked={allowNpx} onChange={(e) => setAllowNpx(e.target.checked)} />
              {s.useNpx}
            </label>
          )}
        </div>
      )}

      <div className="add-card-acp-cwd-block" ref={cwdWrapRef}>
        <div className="add-card-acp-cwd-row">
          <input
            ref={cwdInputRef}
            type="text"
            data-testid="acp-cwd-input"
            className="add-card-acp-input"
            value={cwd}
            onChange={(e) => {
              setCwdDirty(true);
              setCwd(e.target.value);
            }}
            placeholder={s.cwdPlaceholder}
            aria-label={s.cwdAria}
          />
          {onPickDirectory && (
            <button
              type="button"
              className="mini-btn add-card-acp-dir-btn"
              data-testid="acp-browse-cwd-btn"
              title={s.browseCwdTitle}
              disabled={pickingDir}
              onClick={() => void handleBrowse()}
            >
              {s.browseCwdBtn}
            </button>
          )}
          <button
            type="button"
            className={`mini-btn add-card-acp-recent-btn ${recentOpen ? 'is-open' : ''}`}
            data-testid="acp-recent-cwds-toggle"
            aria-expanded={recentOpen}
            aria-label={s.recentCwdsToggleAria}
            onClick={() => setRecentOpen((v) => !v)}
          >
            {s.recentCwdsToggleBtn}
            {recentCwds.length > 0 && (
              <span className="add-card-acp-recent-count">{recentCwds.length}</span>
            )}
          </button>
        </div>

        {recentOpen && (
          <div
            className="acp-recent-cwds-menu"
            role="listbox"
            data-testid="acp-recent-cwds-menu"
          >
            {recentCwds.length === 0 ? (
              <div className="acp-recent-cwds-empty" data-testid="acp-recent-cwds-empty">
                {s.recentCwdsEmpty}
              </div>
            ) : (
              recentCwds.map((dir) => (
                <div key={dir} className="acp-recent-cwd-row" data-testid="acp-recent-cwd-row">
                  <button
                    type="button"
                    role="option"
                    aria-selected={dir === cwd}
                    className="acp-recent-cwd-pick"
                    data-testid="acp-recent-cwd-item"
                    title={dir}
                    onClick={() => {
                      setCwd(dir);
                      setCwdDirty(true);
                      setRecentOpen(false);
                    }}
                  >
                    <span className="acp-recent-cwd-name">{extractCwdName(dir)}</span>
                    <span className="acp-recent-cwd-path">{dir}</span>
                  </button>
                  {onRemoveRecentCwd && (
                    <button
                      type="button"
                      className="acp-recent-cwd-remove"
                      data-testid="acp-recent-cwd-remove"
                      aria-label={s.recentCwdRemoveAria(dir)}
                      title={s.recentCwdRemoveTitle}
                      onClick={(e) => {
                        e.stopPropagation();
                        void onRemoveRecentCwd(dir);
                      }}
                    >
                      ✕
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {(probing || probeFailed || showModelSelect || showThoughtSelect) && (
        <div className="add-card-acp-model-row" data-testid="add-acp-model-row">
          {probing ? (
            <div
              className="add-card-acp-probe-loading"
              data-testid="add-acp-probe-loading"
              role="status"
            >
              <span className="add-card-acp-probe-dot" aria-hidden="true" />
              <span>{s.probeLoading}</span>
            </div>
          ) : (
            <>
              {showModelSelect && (
                <label className="add-card-acp-picker">
                  <span className="add-card-acp-perm-label">{s.modelLabel}</span>
                  <select
                    className="add-card-acp-select"
                    data-testid="add-acp-model-select"
                    aria-label={s.modelSelectAria}
                    value={selectedModelId}
                    onChange={(e) => handleChangeModel(e.target.value)}
                  >
                    <option value="">{s.modelDefaultOption}</option>
                    {modelOptions.map((opt) => (
                      <option
                        key={opt.modelId}
                        value={opt.modelId}
                        title={opt.description ?? undefined}
                      >
                        {opt.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {showThoughtSelect && (
                <label className="add-card-acp-picker">
                  <span className="add-card-acp-perm-label">{s.thoughtLevelLabel}</span>
                  <select
                    className="add-card-acp-select"
                    data-testid="add-acp-thought-level-select"
                    aria-label={s.thoughtLevelSelectAria}
                    value={selectedThoughtLevel}
                    onChange={(e) => handleChangeThoughtLevel(e.target.value)}
                  >
                    <option value="">{s.thoughtLevelDefaultOption}</option>
                    {thoughtLevelOptions.map((opt) => (
                      <option
                        key={opt.value}
                        value={opt.value}
                        title={opt.description ?? undefined}
                      >
                        {opt.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {probeFailed && (
                <span
                  className="add-card-acp-probe-fallback"
                  data-testid="add-acp-probe-fallback"
                  role="status"
                >
                  {s.probeFailedHint}
                </span>
              )}

              {canManualRefresh && (
                <button
                  type="button"
                  className="mini-btn add-card-acp-probe-refresh-btn"
                  data-testid="add-acp-probe-refresh-btn"
                  title={s.probeRefreshTitle}
                  disabled={probing}
                  onClick={handleRefreshCapabilities}
                >
                  {s.probeRefreshBtn}
                </button>
              )}
            </>
          )}
        </div>
      )}

      <div className="add-card-acp-perm-row" data-testid="add-acp-perm-row">
        <span className="add-card-acp-perm-label">{s.permissionModeLabel}</span>
        <AcpPermissionModeSegmented
          value={permissionMode}
          labelMode="short"
          groupTestId="add-acp-perm-segmented"
          testIdPrefix="add-acp-perm-mode"
          onChange={(mode) => {
            setPermissionMode(mode);
            setPermissionDirty(true);
          }}
        />
      </div>

      <div className="add-card-acp-auto-deliver-row" data-testid="add-acp-auto-deliver-row">
        <span className="add-card-acp-perm-label">{s.autoDeliverFormLabel}</span>
        <button
          type="button"
          className={`acp-auto-deliver-toggle ${autoDeliverArtifacts ? 'is-active' : ''}`}
          data-testid="add-acp-auto-deliver-toggle"
          data-active={autoDeliverArtifacts ? 'true' : 'false'}
          aria-pressed={autoDeliverArtifacts}
          aria-label={s.autoDeliverAria}
          title={autoDeliverArtifacts ? s.autoDeliverOnTitle : s.autoDeliverOffTitle}
          onClick={() => {
            setAutoDeliverArtifacts((prev) => !prev);
            setAutoDeliverDirty(true);
          }}
        >
          <span>{s.autoDeliverFullLabel}</span>
          <span className="add-card-acp-auto-deliver-state">
            · {autoDeliverArtifacts ? s.autoDeliverOnBadge : s.autoDeliverOffBadge}
          </span>
          <span className="acp-auto-deliver-dot" aria-hidden="true" />
        </button>
      </div>

      <div className="add-card-acp-fields">
        <input
          ref={titleInputRef}
          type="text"
          data-testid="acp-title-input"
          className="add-card-acp-input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={s.titlePlaceholder}
          aria-label={s.titleAria}
        />
        <button
          type="submit"
          className="primary-btn"
          disabled={creating || !cwd.trim() || blocked}
        >
          {creating ? s.creatingBtn : s.createBtn}
        </button>
      </div>
    </form>
  );
};
