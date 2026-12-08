import React from 'react';
import type { AcpPermissionMode, AcpSessionCardRecord } from '../generated/protocol';
import { isDblClickInteractiveTarget } from '../canvas-runtime/acpSessionTimeline';
import { blurStaleEditableFocus } from '../canvas-runtime/canvasInteraction';
import { useI18n } from '../i18n';
import { AcpPermissionModeSegmented } from './AcpPermissionModeSegmented';
import '../styles/acp-thought-level.css';
import '../styles/acp-auto-deliver.css';

const AutoDeliverGlyph: React.FC = () => (
  <svg
    className="acp-auto-deliver-icon"
    viewBox="0 0 16 16"
    fill="none"
    aria-hidden="true"
  >
    <circle cx="3.5" cy="4.5" r="2" stroke="currentColor" strokeWidth="1.4" />
    <circle cx="12.5" cy="4.5" r="2" stroke="currentColor" strokeWidth="1.4" />
    <circle cx="8" cy="12" r="2" stroke="currentColor" strokeWidth="1.4" />
    <path
      d="M5.5 4.5H10.5M4.6 6.2L6.9 10.2M11.4 6.2L9.1 10.2"
      stroke="currentColor"
      strokeWidth="1.25"
      strokeLinecap="round"
    />
  </svg>
);

export interface AcpSessionControlsProps {
  session: AcpSessionCardRecord;
  variant: 'card' | 'focus' | 'drawer';
  permissionGroupTestId?: string;
  permissionTestIdPrefix?: string;
  permissionAriaLabel?: string;
  autoDeliverTestId?: string;
  onChangeModel: (sessionId: string, modelId: string) => void | Promise<void>;
  onChangeThoughtLevel?: (sessionId: string, thoughtLevel: string) => void | Promise<void>;
  onChangePermissionMode: (sessionId: string, mode: AcpPermissionMode) => void | Promise<void>;
  onToggleAutoDeliverArtifacts?: (sessionId: string, enabled: boolean) => void | Promise<void>;
  onDoubleClickBlank?: () => void;
}

export const AcpSessionControls: React.FC<AcpSessionControlsProps> = ({
  session,
  variant,
  permissionGroupTestId,
  permissionTestIdPrefix,
  permissionAriaLabel,
  autoDeliverTestId,
  onChangeModel,
  onChangeThoughtLevel,
  onChangePermissionMode,
  onToggleAutoDeliverArtifacts,
  onDoubleClickBlank,
}) => {
  const { t } = useI18n();
  const s = t.acpSession;
  const availableModels = session.availableModels ?? [];
  const activeModelId = session.modelId ?? availableModels[0]?.modelId ?? '';
  const activeModelOption = availableModels.find((m) => m.modelId === activeModelId);
  const displayModelLabel = activeModelOption?.name ?? activeModelId;
  const canSwitchModel =
    session.modelSwitchSupported !== false && availableModels.length > 1;
  const availableThoughtLevels = session.availableThoughtLevels ?? [];
  const activeThoughtLevel = session.thoughtLevel ?? availableThoughtLevels[0]?.value ?? '';
  const activeThoughtOption = availableThoughtLevels.find(
    (opt) => opt.value === activeThoughtLevel,
  );
  const displayThoughtLabel = activeThoughtOption?.name ?? activeThoughtLevel;
  const canSwitchThoughtLevel =
    session.thoughtLevelSwitchSupported !== false && availableThoughtLevels.length > 1;
  const permissionMode: AcpPermissionMode = session.permissionMode ?? 'ask';
  const autoDeliverEnabled = Boolean(session.autoDeliverArtifacts);

  return (
    <div
      className={`acp-card-controls variant-${variant}`}
      data-testid="acp-card-controls"
      onPointerDown={(e) => {
        blurStaleEditableFocus(e.target);
        e.stopPropagation();
      }}
      onDoubleClick={(e) => {
        if (!onDoubleClickBlank || variant !== 'card') return;
        if (isDblClickInteractiveTarget(e.target)) return;
        e.preventDefault();
        onDoubleClickBlank();
      }}
    >
      <div className="acp-control-model-wrap">
        {canSwitchModel ? (
          <label className="acp-model-picker">
            <span className="acp-control-label">{s.modelLabel}</span>
            <select
              className="acp-model-select"
              data-testid="acp-model-select"
              aria-label={s.modelSelectAria}
              value={activeModelId}
              onChange={(e) => {
                const nextModelId = e.target.value;
                e.currentTarget.blur();
                void onChangeModel(session.sessionId, nextModelId);
              }}
            >
              {availableModels.map((opt) => (
                <option key={opt.modelId} value={opt.modelId} title={opt.description ?? undefined}>
                  {opt.name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          displayModelLabel && (
            <span
              className="acp-model-readonly"
              data-testid="acp-model-readonly"
              title={s.modelFixedTitle}
            >
              {displayModelLabel}
            </span>
          )
        )}

        {availableThoughtLevels.length > 0 &&
          (canSwitchThoughtLevel ? (
            <label className="acp-thought-level-picker">
              <span className="acp-control-label">{s.thoughtLevelLabel}</span>
              <select
                className="acp-thought-level-select"
                data-testid="acp-thought-level-select"
                aria-label={s.thoughtLevelSelectAria}
                value={activeThoughtLevel}
                onChange={(e) => {
                  const nextThoughtLevel = e.target.value;
                  e.currentTarget.blur();
                  void onChangeThoughtLevel?.(session.sessionId, nextThoughtLevel);
                }}
              >
                {availableThoughtLevels.map((opt) => (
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
          ) : (
            displayThoughtLabel && (
              <span
                className="acp-thought-level-readonly"
                data-testid="acp-thought-level-readonly"
                title={s.thoughtLevelFixedTitle}
              >
                {s.thoughtLevelLabel} · {displayThoughtLabel}
              </span>
            )
          ))}
      </div>

      <div className="acp-control-right-group">
        {onToggleAutoDeliverArtifacts && (
          <button
            type="button"
            className={`acp-auto-deliver-toggle variant-${variant} ${autoDeliverEnabled ? 'is-active' : ''}`}
            data-testid={autoDeliverTestId ?? 'acp-auto-deliver-toggle'}
            data-active={autoDeliverEnabled ? 'true' : 'false'}
            aria-pressed={autoDeliverEnabled}
            aria-label={s.autoDeliverAria}
            title={autoDeliverEnabled ? s.autoDeliverOnTitle : s.autoDeliverOffTitle}
            onClick={() => void onToggleAutoDeliverArtifacts(session.sessionId, !autoDeliverEnabled)}
          >
            <AutoDeliverGlyph />
            <span>{variant === 'focus' ? s.autoDeliverFullLabel : s.autoDeliverShortLabel}</span>
            <span className="acp-auto-deliver-dot" aria-hidden="true" />
          </button>
        )}

        <AcpPermissionModeSegmented
          value={permissionMode}
          labelMode={variant === 'focus' ? 'full' : 'short'}
          groupTestId={permissionGroupTestId}
          testIdPrefix={permissionTestIdPrefix}
          ariaLabel={permissionAriaLabel}
          onChange={(mode) => {
            void onChangePermissionMode(session.sessionId, mode);
          }}
        />
      </div>
    </div>
  );
};
