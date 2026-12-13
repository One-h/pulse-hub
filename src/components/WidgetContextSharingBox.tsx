import React from 'react';
import { useI18n } from '@shared/i18n';
import '../styles/context-sharing.css';
import { InfoTip } from '@shared/ui/InfoTip';

interface WidgetContextSharingBoxProps {
  widgetName: string;
  allowAiRead: boolean;
  isDevMode?: boolean;
  busy?: boolean;
  onToggle: (nextValue: boolean) => void;
}

export const WidgetContextSharingBox: React.FC<WidgetContextSharingBoxProps> = ({
  widgetName,
  allowAiRead,
  isDevMode = false,
  busy = false,
  onToggle,
}) => {
  const { t } = useI18n();
  const ai = t.aiActions;
  return (
    <div className="widget-context-sharing-box">
      <div className="widget-context-sharing-row">
        <span className="widget-context-sharing-meta">
          <span className="widget-context-sharing-title-row">
            <span className="config-field-title">{ai.contextSharingTitle}</span>
            <span
              className={`widget-ai-status-pill ${allowAiRead ? 'is-shared' : 'is-blocked'}`}
            >
              {allowAiRead ? ai.contextSharingAllowedPill : ai.contextSharingBlockedPill}
            </span>
            <InfoTip text={ai.contextSharingTip} />
          </span>
          <span className="config-field-desc">
            {allowAiRead
              ? ai.contextSharingAllowedDesc
              : ai.contextSharingBlockedDesc}
          </span>
          {isDevMode && (
            <span className="config-field-desc">
              {ai.contextSharingDevPrefix}
              <code>canvas_context</code>
              {ai.contextSharingDevMiddle}
              <code>format: &quot;secret&quot;</code>
              {ai.contextSharingDevSuffix}
            </span>
          )}
        </span>
        <label className="config-switch">
          <input
            type="checkbox"
            aria-label={ai.contextSharingToggleAria(widgetName)}
            checked={allowAiRead}
            disabled={busy}
            onChange={(e) => onToggle(e.target.checked)}
          />
          <span className="config-switch-track" />
        </label>
      </div>
    </div>
  );
};
