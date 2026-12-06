import React from 'react';
import type { AcpPermissionMode, AcpSessionCardRecord } from '../generated/protocol';
import { isDblClickInteractiveTarget } from '../canvas-runtime/acpSessionTimeline';
import { useI18n } from '../i18n';

const PERMISSION_MODE_ORDER: readonly AcpPermissionMode[] = [
  'ask',
  'auto_session',
  'read_only',
];

export interface AcpSessionControlsProps {
  session: AcpSessionCardRecord;
  variant: 'card' | 'focus';
  onChangeModel: (sessionId: string, modelId: string) => void | Promise<void>;
  onChangePermissionMode: (sessionId: string, mode: AcpPermissionMode) => void | Promise<void>;
  onDoubleClickBlank?: () => void;
}

export const AcpSessionControls: React.FC<AcpSessionControlsProps> = ({
  session,
  variant,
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

      <div
        className="acp-perm-mode-segmented"
        role="radiogroup"
        aria-label={s.permissionModeAria}
        data-testid="acp-perm-segmented"
      >
        {PERMISSION_MODE_ORDER.map((mode) => {
          const entry = s.permissionModes[mode];
          const isActive = permissionMode === mode;
          const label = variant === 'focus' ? entry.label : entry.shortLabel;
          return (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={isActive}
              aria-label={entry.label}
              title={entry.title}
              data-testid={`acp-perm-mode-${mode}`}
              data-active={isActive ? 'true' : 'false'}
              className={`acp-perm-mode-btn mode-${mode} ${isActive ? 'is-active' : ''}`}
              onClick={() => {
                if (!isActive) {
                  void onChangePermissionMode(session.sessionId, mode);
                }
              }}
            >
              {label}
            </button>
          );
        })}
      </div>
    </div>
  );
};
