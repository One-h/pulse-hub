import React from 'react';
import type { AcpPermissionMode, AcpSessionCardRecord } from '../generated/protocol';
import { isDblClickInteractiveTarget } from '../canvas-runtime/acpSessionTimeline';
import { useI18n } from '../i18n';
import { AcpPermissionModeSegmented } from './AcpPermissionModeSegmented';
import '../styles/acp-thought-level.css';

export interface AcpSessionControlsProps {
  session: AcpSessionCardRecord;
  variant: 'card' | 'focus' | 'drawer';
  permissionGroupTestId?: string;
  permissionTestIdPrefix?: string;
  permissionAriaLabel?: string;
  onChangeModel: (sessionId: string, modelId: string) => void | Promise<void>;
  onChangeThoughtLevel?: (sessionId: string, thoughtLevel: string) => void | Promise<void>;
  onChangePermissionMode: (sessionId: string, mode: AcpPermissionMode) => void | Promise<void>;
  onDoubleClickBlank?: () => void;
}

export const AcpSessionControls: React.FC<AcpSessionControlsProps> = ({
  session,
  variant,
  permissionGroupTestId,
  permissionTestIdPrefix,
  permissionAriaLabel,
  onChangeModel,
  onChangeThoughtLevel,
  onChangePermissionMode,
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

  return (
    <div
      className={`acp-card-controls variant-${variant}`}
      data-testid="acp-card-controls"
      onPointerDown={(e) => e.stopPropagation()}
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
              onChange={(e) => void onChangeModel(session.sessionId, e.target.value)}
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
                onChange={(e) => void onChangeThoughtLevel?.(session.sessionId, e.target.value)}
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
  );
};
