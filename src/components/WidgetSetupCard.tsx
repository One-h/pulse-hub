import React from 'react';
import type { ConfigReadinessResult } from '../canvas-runtime/configSchema';
import type { WidgetBundleDto } from '../canvas-runtime/canvasSync';
import { resolveWidgetName, useI18n } from '@shared/i18n';
import { useDeveloperMode } from '@shared/lib/developerMode';

interface WidgetSetupCardProps {
  bundle: WidgetBundleDto;
  readiness: ConfigReadinessResult;
  developerMode?: boolean;
  onConfigure: () => void;
}

export const WidgetSetupCard: React.FC<WidgetSetupCardProps> = ({
  bundle,
  readiness,
  developerMode,
  onConfigure,
}) => {
  const { resolvedLocale, t } = useI18n();
  const ws = t.widgetSetup;
  const widgetTitle = resolveWidgetName(bundle.package.manifest, resolvedLocale);
  const isDevMode = useDeveloperMode(developerMode);
  const issues = [
    ...readiness.missingRequiredFields.map((field) => ({
      key: field.key,
      title: field.title,
      hint: field.kind === 'secret' ? ws.secretPendingHint : ws.requiredHint,
    })),
    ...readiness.invalidRequiredFields.map(({ field, reason }) => ({
      key: field.key,
      title: field.title,
      hint: reason,
    })),
  ];

  const sourceCount = bundle.package.manifest.sources?.length ?? 0;

  return (
    <div
      className="widget-setup-card"
      data-widget-setup="true"
      role="region"
      aria-label={ws.regionAria(widgetTitle)}
    >
      <div className="widget-setup-header">
        <span className="widget-setup-badge">{ws.badgePending}</span>
        {isDevMode && sourceCount > 0 && (
          <span className="widget-setup-paused-tag">{ws.pausedSources(sourceCount)}</span>
        )}
      </div>

      <div className="widget-setup-title">{ws.title}</div>
      <p className="widget-setup-desc">
        {sourceCount > 0 ? ws.descriptionWithSources : ws.descriptionNoSources}
      </p>

      <div className="widget-setup-fields">
        {issues.map((issue) => (
          <div key={issue.key} className="widget-setup-field-pill" title={issue.hint}>
            <span className="widget-setup-field-name">{issue.title}</span>
            {isDevMode && <code className="widget-setup-field-key">{issue.key}</code>}
          </div>
        ))}
      </div>

      <button
        type="button"
        className="primary-btn widget-setup-btn"
        onClick={onConfigure}
      >
        {ws.configureBtn}
      </button>
    </div>
  );
};
