import React, { useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type {
  AcpModelOption,
  AcpThoughtLevelOption,
  CanvasObserverSettings,
  DesktopSettings,
} from '../../generated/protocol';
import {
  getPreviewEngineModelPreset,
  normalizeAcpEngineId,
} from '../../canvas-runtime/acpSessionTimeline';
import { isTauriRuntime } from '../../hooks/useDesktopSettings';
import { useI18n } from '../../i18n';
import type { AgentPreference, DetectedAcpAgent } from '../../theme/agentConfig';
import { normalizeCanvasObserverSettings } from '../../theme/desktopConfig';
import '../../styles/acp-observer.css';
import { CollapsibleDetails, InfoTip } from '../ui/InfoTip';

const SUPPORTED_OBSERVER_ENGINES: ReadonlyArray<{ id: string; fallbackLabel: string }> = [
  { id: 'agy', fallbackLabel: 'Antigravity' },
  { id: 'claude', fallbackLabel: 'Claude Code' },
  { id: 'codex', fallbackLabel: 'Codex' },
  { id: 'opencode', fallbackLabel: 'OpenCode' },
  { id: 'dsh', fallbackLabel: 'DSH' },
];

interface ProbedCapabilitiesDto {
  engine: string;
  availableModels?: AcpModelOption[];
  availableThoughtLevels?: AcpThoughtLevelOption[];
}

export interface CanvasObserverSectionProps {
  desktopSettings: DesktopSettings;
  agents: readonly DetectedAcpAgent[];
  agentPref: AgentPreference;
  savingDesktop: boolean;
  isDevMode: boolean;
  onUpdateDesktopSettings: (
    next: DesktopSettings | ((prev: DesktopSettings) => DesktopSettings),
  ) => Promise<boolean>;
  onNotify: (msg: string) => void;
}

export const CanvasObserverSection: React.FC<CanvasObserverSectionProps> = ({
  desktopSettings,
  agents,
  agentPref,
  savingDesktop,
  isDevMode,
  onUpdateDesktopSettings,
  onNotify,
}) => {
  const { t } = useI18n();
  const co = t.agentTab.canvasObserver;
  const obs = normalizeCanvasObserverSettings(desktopSettings.canvasObserver);

  const fallbackEngine = useMemo(() => {
    const sel = normalizeAcpEngineId(agentPref.selectedId);
    if (sel !== 'custom') return sel;
    const installed = agents.find((a) => a.installed && normalizeAcpEngineId(a.id) !== 'custom');
    return installed ? normalizeAcpEngineId(installed.id) : 'claude';
  }, [agentPref.selectedId, agents]);

  const effectiveEngine = obs.engine || fallbackEngine;

  const [probedByEngine, setProbedByEngine] = useState<
    Record<string, { models: AcpModelOption[]; thoughts: AcpThoughtLevelOption[] }>
  >({});
  const [probing, setProbing] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);

  const patchObserver = (patch: Partial<CanvasObserverSettings>) => {
    void onUpdateDesktopSettings((prev) => ({
      ...prev,
      canvasObserver: normalizeCanvasObserverSettings({
        ...normalizeCanvasObserverSettings(prev.canvasObserver),
        ...patch,
      }),
    }));
  };

  const preset = useMemo(() => getPreviewEngineModelPreset(effectiveEngine), [effectiveEngine]);
  const probed = probedByEngine[effectiveEngine];
  const modelOptions = useMemo(() => {
    const base = probed?.models?.length ? probed.models : preset.availableModels;
    const currentModel = obs.model?.trim();
    if (currentModel && !base.some((m) => m.modelId === currentModel)) {
      return [...base, { modelId: currentModel, name: currentModel }];
    }
    return base;
  }, [obs.model, preset.availableModels, probed?.models]);

  const thoughtOptions = useMemo(() => {
    const base = probed?.thoughts?.length ? probed.thoughts : preset.availableThoughtLevels;
    const currentThought = obs.thoughtLevel?.trim();
    if (currentThought && !base.some((opt) => opt.value === currentThought)) {
      return [...base, { value: currentThought, name: currentThought }];
    }
    return base;
  }, [obs.thoughtLevel, preset.availableThoughtLevels, probed?.thoughts]);

  const engineOptions = useMemo(
    () =>
      SUPPORTED_OBSERVER_ENGINES.map((entry) => {
        const match = agents.find((a) => normalizeAcpEngineId(a.id) === entry.id);
        return {
          id: entry.id,
          label: match?.label ?? entry.fallbackLabel,
        };
      }),
    [agents],
  );

  const handleDetectModels = async () => {
    if (probing) return;
    setProbeError(null);
    if (!isTauriRuntime()) {
      setProbedByEngine((prev) => ({
        ...prev,
        [effectiveEngine]: {
          models: preset.availableModels,
          thoughts: preset.availableThoughtLevels,
        },
      }));
      onNotify(co.detectModelsDesktopOnly);
      return;
    }

    setProbing(true);
    try {
      const res = await invoke<ProbedCapabilitiesDto>('acp_probe_engine_capabilities', {
        args: {
          engine: effectiveEngine,
          cwd: desktopSettings.defaultCwd ?? null,
        },
      });
      setProbedByEngine((prev) => ({
        ...prev,
        [effectiveEngine]: {
          models: res.availableModels ?? preset.availableModels,
          thoughts: res.availableThoughtLevels ?? preset.availableThoughtLevels,
        },
      }));
    } catch {
      setProbeError(co.detectModelsFailedSummary);
    } finally {
      setProbing(false);
    }
  };

  return (
    <div className="settings-section-box" data-testid="canvas-observer-setting">
      <label className="setting-toggle-row" style={{ marginTop: 0 }}>
        <div className="setting-toggle-copy">
          <div className="setting-toggle-title">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span>{isDevMode ? co.titleDev : co.title}</span>
              <InfoTip text={isDevMode ? co.devTip : co.tip} />
              <span className="theme-active-pill" data-testid="canvas-observer-pill">
                {obs.enabled ? co.onPill : co.offPill}
              </span>
            </span>
          </div>
          <div className="setting-toggle-desc">{co.desc}</div>
        </div>
        <input
          type="checkbox"
          className="setting-switch"
          data-testid="canvas-observer-toggle"
          aria-label={co.toggleAria}
          checked={obs.enabled}
          disabled={savingDesktop}
          onChange={(e) => patchObserver({ enabled: e.target.checked })}
        />
      </label>

      <div className="canvas-observer-config-grid">
        <label className="canvas-observer-field">
          <span className="canvas-observer-field-label">{co.engineLabel}</span>
          <select
            data-testid="canvas-observer-engine-select"
            aria-label={co.engineSelectAria}
            value={obs.engine ?? ''}
            disabled={savingDesktop}
            onChange={(e) => {
              const nextEngine = e.target.value.trim() || null;
              setProbeError(null);
              patchObserver({ engine: nextEngine });
            }}
          >
            <option value="">{co.engineAutoOption}</option>
            {engineOptions.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        <label className="canvas-observer-field">
          <span className="canvas-observer-field-label">{co.thoughtLevelLabel}</span>
          <select
            data-testid="canvas-observer-thought-select"
            aria-label={co.thoughtLevelSelectAria}
            value={obs.thoughtLevel ?? ''}
            disabled={savingDesktop}
            onChange={(e) => patchObserver({ thoughtLevel: e.target.value.trim() || null })}
          >
            <option value="">{co.thoughtLevelAutoOption}</option>
            {thoughtOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.name}
              </option>
            ))}
          </select>
        </label>

        <div className="canvas-observer-field full-span">
          <span className="canvas-observer-field-label">{co.modelLabel}</span>
          <div className="canvas-observer-model-row">
            <select
              data-testid="canvas-observer-model-select"
              aria-label={co.modelSelectAria}
              value={obs.model ?? ''}
              disabled={savingDesktop}
              onChange={(e) => patchObserver({ model: e.target.value.trim() || null })}
            >
              <option value="">{co.modelAutoOption}</option>
              {modelOptions.map((m) => (
                <option key={m.modelId} value={m.modelId}>
                  {m.name}
                </option>
              ))}
            </select>
            <input
              type="text"
              data-testid="canvas-observer-model-input"
              aria-label={co.modelCustomInputAria}
              placeholder={co.modelCustomPlaceholder}
              value={obs.model ?? ''}
              disabled={savingDesktop}
              onChange={(e) => patchObserver({ model: e.target.value || null })}
              onBlur={(e) => patchObserver({ model: e.target.value.trim() || null })}
            />
            <button
              type="button"
              className="ghost-btn"
              data-testid="canvas-observer-detect-models-btn"
              disabled={probing || savingDesktop}
              onClick={() => void handleDetectModels()}
            >
              {probing ? co.detectingModelsBtn : co.detectModelsBtn}
            </button>
          </div>
          {probeError && (
            <div className="canvas-observer-error-banner" role="status">
              {probeError}
            </div>
          )}
        </div>
      </div>

      <CollapsibleDetails summary={co.thresholdsSummary}>
        <div className="canvas-observer-thresholds-grid">
          <label className="canvas-observer-field">
            <span className="canvas-observer-field-label">{co.minToolCallsLabel}</span>
            <input
              type="number"
              min={1}
              max={20}
              step={1}
              data-testid="canvas-observer-min-tool-calls"
              value={obs.minToolCalls}
              disabled={savingDesktop}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isFinite(n)) patchObserver({ minToolCalls: n });
              }}
            />
          </label>
          <label className="canvas-observer-field">
            <span className="canvas-observer-field-label">{co.minDurationSecLabel}</span>
            <input
              type="number"
              min={1}
              max={300}
              step={1}
              data-testid="canvas-observer-min-duration"
              value={obs.minDurationSec}
              disabled={savingDesktop}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isFinite(n)) patchObserver({ minDurationSec: n });
              }}
            />
          </label>
          <label className="canvas-observer-field">
            <span className="canvas-observer-field-label">{co.throttleSecLabel}</span>
            <input
              type="number"
              min={1}
              max={300}
              step={1}
              data-testid="canvas-observer-throttle"
              value={obs.throttleSec}
              disabled={savingDesktop}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isFinite(n)) patchObserver({ throttleSec: n });
              }}
            />
          </label>
          <label className="canvas-observer-field">
            <span className="canvas-observer-field-label">{co.maxUpdatesPerTurnLabel}</span>
            <input
              type="number"
              min={1}
              max={30}
              step={1}
              data-testid="canvas-observer-max-updates"
              value={obs.maxUpdatesPerTurn}
              disabled={savingDesktop}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isFinite(n)) patchObserver({ maxUpdatesPerTurn: n });
              }}
            />
          </label>
        </div>
      </CollapsibleDetails>

      {isDevMode && (
        <div className="canvas-observer-dev-diagnostics" data-testid="canvas-observer-dev-info">
          {co.devDiagnosticsTitle} · engine={obs.engine || `auto(${fallbackEngine})`} · model=
          {obs.model || 'default'} · thought={obs.thoughtLevel || 'default'}
        </div>
      )}
    </div>
  );
};
