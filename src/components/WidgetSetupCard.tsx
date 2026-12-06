import React from 'react';
import type { ConfigReadinessResult } from '../canvas-runtime/configSchema';
import type { WidgetBundleDto } from '../generated/protocol';
import { useDeveloperMode } from '../theme/developerMode';
import { UI_COPY } from '../theme/uiCopy';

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
  const isDevMode = useDeveloperMode(developerMode);
  const issues = [
    ...readiness.missingRequiredFields.map((field) => ({
      key: field.key,
      title: field.title,
      hint: field.kind === 'secret' ? '待绑定加密密钥' : '必填项',
    })),
    ...readiness.invalidRequiredFields.map(({ field, reason }) => ({
      key: field.key,
      title: field.title,
      hint: reason,
    })),
  ];

  const sourceCount = bundle.package.manifest.sources.length;

  return (
    <div className="widget-setup-card" data-widget-setup="true" role="region" aria-label={`${bundle.package.manifest.name} 待配置引导`}>
      <div className="widget-setup-header">
        <span className="widget-setup-badge">{UI_COPY.cards.setupPausedPrefix}</span>
        {isDevMode && sourceCount > 0 && (
          <span className="widget-setup-paused-tag">数据源已暂停（{sourceCount}）</span>
        )}
      </div>

      <div className="widget-setup-title">需要先完成基础设置</div>
      <p className="widget-setup-desc">{UI_COPY.cards.setupHint}</p>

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
        ⚙ 前往设置
      </button>
    </div>
  );
};
