import React from 'react';
import type { AcpPermissionMode, AcpSessionCardRecord } from '../generated/protocol';
import { isDblClickInteractiveTarget } from '../canvas-runtime/acpSessionTimeline';
import { useI18n } from '../i18n';
import { AcpPermissionModeSegmented } from './AcpPermissionModeSegmented';

export interface AcpSessionControlsProps {
  session: AcpSessionCardRecord;
  variant: 'card' | 'focus' | 'drawer';
  permissionGroupTestId?: string;
  permissionTestIdPrefix?: string;
  permissionAriaLabel?: string;
  onChangeModel: (sessionId: string, modelId: string) => void | Promise<void>;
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
