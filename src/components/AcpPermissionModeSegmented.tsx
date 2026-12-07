import React from 'react';
import type { AcpPermissionMode } from '../generated/protocol';
import { useI18n } from '../i18n';
import '../styles/acp-session-card.css';

export const ACP_PERMISSION_MODE_ORDER: readonly AcpPermissionMode[] = [
  'ask',
  'auto_session',
  'read_only',
];

export interface AcpPermissionModeSegmentedProps {
  value: AcpPermissionMode;
  onChange: (mode: AcpPermissionMode) => void;
  labelMode?: 'short' | 'full';
  groupTestId?: string;
  testIdPrefix?: string;
  ariaLabel?: string;
  disabled?: boolean;
  className?: string;
}

export const AcpPermissionModeSegmented: React.FC<AcpPermissionModeSegmentedProps> = ({
  value,
  onChange,
  labelMode = 'short',
  groupTestId = 'acp-perm-segmented',
  testIdPrefix = 'acp-perm-mode',
  ariaLabel,
  disabled = false,
  className,
}) => {
  const { t } = useI18n();
  const s = t.acpSession;

  return (
    <div
      className={className ? `acp-perm-mode-segmented ${className}` : 'acp-perm-mode-segmented'}
      role="radiogroup"
      aria-label={ariaLabel ?? s.permissionModeAria}
      data-testid={groupTestId}
    >
      {ACP_PERMISSION_MODE_ORDER.map((mode) => {
        const entry = s.permissionModes[mode];
        const isActive = value === mode;
        const label = labelMode === 'full' ? entry.label : entry.shortLabel;
        return (
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={isActive}
            aria-label={entry.label}
            title={entry.title}
            disabled={disabled}
            data-testid={`${testIdPrefix}-${mode}`}
            data-permission-mode={mode}
            data-active={isActive ? 'true' : 'false'}
            className={`acp-perm-mode-btn mode-${mode} ${isActive ? 'is-active' : ''}`}
            onClick={() => {
              if (!isActive && !disabled) {
                onChange(mode);
              }
            }}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
};
