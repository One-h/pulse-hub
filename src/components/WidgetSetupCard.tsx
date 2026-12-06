import React from 'react';
import type { ConfigReadinessResult } from '../canvas-runtime/configSchema';
import type { WidgetBundleDto } from '../generated/protocol';

interface WidgetSetupCardProps {
  bundle: WidgetBundleDto;
  readiness: ConfigReadinessResult;
  onConfigure: () => void;
}

export const WidgetSetupCard: React.FC<WidgetSetupCardProps> = ({
  bundle,
  readiness,
  onConfigure,
}) => {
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
        <span className="widget-setup-badge">待配置</span>
        {sourceCount > 0 && (
          <span className="widget-setup-paused-tag">数据源已暂停（{sourceCount}）</span>
        )}
      </div>

      <div className="widget-setup-title">需完成配置后激活</div>
      <p className="widget-setup-desc">
        请填写以下必填参数{sourceCount > 0 ? '，保存后底座将立即启动采集并渲染卡片' : '以启用当前卡片'}。
      </p>

      <div className="widget-setup-fields">
        {issues.map((issue) => (
          <div key={issue.key} className="widget-setup-field-pill" title={issue.hint}>
            <span className="widget-setup-field-name">{issue.title}</span>
            <code className="widget-setup-field-key">{issue.key}</code>
          </div>
        ))}
      </div>

      <button
        type="button"
        className="primary-btn widget-setup-btn"
        onClick={onConfigure}
      >
        ⚙ 立即配置参数
      </button>
    </div>
  );
};
