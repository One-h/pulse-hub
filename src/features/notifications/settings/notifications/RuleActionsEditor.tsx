import React from 'react';
import type {
  AcpSessionCardRecord,
  EdgeDirection,
  WebhookTarget,
  WidgetBundle,
} from '@contracts';
import { resolveWidgetName, useI18n } from '@shared/i18n';
import { EDGE_DIRECTIONS, getEdgeDirectionMeta } from '@shared/config/desktopSettings';
import type { RuleEditorDraft } from './ruleDraft';

export interface RuleActionsEditorProps {
  draft: RuleEditorDraft;
  bundles: readonly WidgetBundle[];
  activeAcpSessions: readonly AcpSessionCardRecord[];
  acpSessionLabelById: ReadonlyMap<string, string>;
  webhookTargets: readonly WebhookTarget[];
  isDevMode: boolean;
  onUpdateDraft: (updater: (prev: RuleEditorDraft) => RuleEditorDraft) => void;
}

export const RuleActionsEditor: React.FC<RuleActionsEditorProps> = ({
  draft,
  bundles,
  activeAcpSessions,
  acpSessionLabelById,
  webhookTargets,
  isDevMode,
  onUpdateDraft,
}) => {
  const { resolvedLocale, t } = useI18n();
  const nt = t.notificationsTab;

  return (
    <div className="notif-actions-config">
      <label className="edge-mini-check">
        <input
          type="checkbox"
          checked={draft.osEnabled}
          onChange={(e) =>
            onUpdateDraft((prev) => ({ ...prev, osEnabled: e.target.checked }))
          }
        />
        <span>{nt.osNotifyLabel}</span>
      </label>

      {draft.osEnabled && (
        <div className="notif-form-grid">
          <label className="edge-control-field">
            <span className="edge-control-label">{nt.osTitleLabel}</span>
            <input
              data-testid="notif-os-title-input"
              value={draft.osTitle}
              onChange={(e) =>
                onUpdateDraft((prev) => ({ ...prev, osTitle: e.target.value }))
              }
              aria-label={nt.osTitleAria}
            />
          </label>
          <label className="edge-control-field">
            <span className="edge-control-label">{nt.osBodyLabel}</span>
            <input
              value={draft.osBody}
              onChange={(e) =>
                onUpdateDraft((prev) => ({ ...prev, osBody: e.target.value }))
              }
              aria-label={nt.osBodyAria}
            />
          </label>
        </div>
      )}

      <div className="notif-form-grid">
        <label className="edge-control-field">
          <span className="edge-control-label">{nt.highlightWidgetLabel}</span>
          <select
            className="edge-select"
            aria-label={nt.highlightWidgetAria}
            value={draft.highlightWidgetId}
            onChange={(e) =>
              onUpdateDraft((prev) => ({ ...prev, highlightWidgetId: e.target.value }))
            }
          >
            <option value="">{nt.noHighlightOption}</option>
            {bundles.map((b) => (
              <option key={b.package.manifest.id} value={b.package.manifest.id}>
                {isDevMode
                  ? `${resolveWidgetName(b.package.manifest, resolvedLocale)} (${b.package.manifest.id})`
                  : resolveWidgetName(b.package.manifest, resolvedLocale)}
              </option>
            ))}
          </select>
        </label>

        <label className="edge-control-field">
          <span className="edge-control-label">{nt.edgeSummonLabel}</span>
          <select
            className="edge-select"
            aria-label={nt.edgeSummonAria}
            value={draft.summonEdge}
            onChange={(e) =>
              onUpdateDraft((prev) => ({
                ...prev,
                summonEdge: e.target.value as '' | EdgeDirection,
              }))
            }
          >
            <option value="">{nt.noEdgeSummonOption}</option>
            {EDGE_DIRECTIONS.map((dir) => (
              <option key={dir} value={dir}>
                {isDevMode
                  ? `${getEdgeDirectionMeta(dir, resolvedLocale).label} (${dir})`
                  : getEdgeDirectionMeta(dir, resolvedLocale).label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <label className="edge-mini-check">
        <input
          type="checkbox"
          data-testid="notif-acp-route-checkbox"
          checked={draft.acpRouteEnabled}
          onChange={(e) =>
            onUpdateDraft((prev) => {
              const nextEnabled = e.target.checked;
              const firstAvailable = activeAcpSessions[0]?.sessionId ?? '';
              return {
                ...prev,
                acpRouteEnabled: nextEnabled,
                acpTargetSessionId:
                  nextEnabled && !prev.acpTargetSessionId
                    ? firstAvailable
                    : prev.acpTargetSessionId,
              };
            })
          }
        />
        <span>{isDevMode ? nt.acpRouteEnableLabelDev : nt.acpRouteEnableLabel}</span>
      </label>

      {draft.acpRouteEnabled && (
        <div className="notif-acp-route-fields">
          <label className="edge-control-field">
            <span className="edge-control-label">{nt.acpTargetSessionLabel}</span>
            <select
              className="edge-select"
              data-testid="notif-acp-target-session-select"
              aria-label={nt.acpTargetSessionAria}
              value={draft.acpTargetSessionId}
              onChange={(e) =>
                onUpdateDraft((prev) => ({ ...prev, acpTargetSessionId: e.target.value }))
              }
            >
              <option value="">
                {activeAcpSessions.length === 0
                  ? nt.acpTargetNoSessionsOption
                  : nt.acpTargetSelectPlaceholder}
              </option>
              {draft.acpTargetSessionId &&
                !activeAcpSessions.some((s) => s.sessionId === draft.acpTargetSessionId) && (
                  <option value={draft.acpTargetSessionId}>
                    {nt.acpTargetMissingOption(draft.acpTargetSessionId)}
                  </option>
                )}
              {activeAcpSessions.map((s) => (
                <option key={s.sessionId} value={s.sessionId}>
                  {acpSessionLabelById.get(s.sessionId) ?? s.sessionId}
                </option>
              ))}
            </select>
          </label>

          <label className="edge-control-field">
            <span className="edge-control-label">
              {isDevMode ? nt.acpPromptTemplateLabelDev : nt.acpPromptTemplateLabel}
            </span>
            <textarea
              rows={2}
              data-testid="notif-acp-prompt-input"
              aria-label={nt.acpPromptTemplateAria}
              placeholder={nt.acpPromptTemplatePlaceholder}
              value={draft.acpPromptTemplate}
              onChange={(e) =>
                onUpdateDraft((prev) => ({ ...prev, acpPromptTemplate: e.target.value }))
              }
            />
          </label>

          <label className="edge-mini-check">
            <input
              type="checkbox"
              data-testid="notif-acp-include-baseline-checkbox"
              checked={draft.acpIncludeBaseline}
              onChange={(e) =>
                onUpdateDraft((prev) => ({ ...prev, acpIncludeBaseline: e.target.checked }))
              }
            />
            <span>
              {isDevMode ? nt.acpIncludeBaselineLabelDev : nt.acpIncludeBaselineLabel}
            </span>
          </label>

          {draft.acpIncludeBaseline && isDevMode && (
            <label className="edge-control-field">
              <span className="edge-control-label">{nt.acpBaselineSeriesLabel}</span>
              <input
                data-testid="notif-acp-baseline-series-input"
                value={draft.acpBaselineSeriesKey}
                onChange={(e) =>
                  onUpdateDraft((prev) => ({ ...prev, acpBaselineSeriesKey: e.target.value }))
                }
                placeholder={nt.acpBaselineSeriesPlaceholder}
                aria-label={nt.acpBaselineSeriesLabel}
              />
            </label>
          )}
        </div>
      )}

      <div className="webhook-rule-bindings" data-testid="notif-webhook-bindings">
        <span className="edge-control-label">
          {isDevMode ? nt.webhookTargetsLabelDev : nt.webhookTargetsLabel}
        </span>
        {webhookTargets.length === 0 ? (
          <span className="webhook-field-hint">{nt.webhookTargetsEmptyHint}</span>
        ) : (
          <div className="webhook-rule-binding-list">
            {webhookTargets.map((target) => {
              const targetId = target.id ?? '';
              if (!targetId) return null;
              const checked = draft.webhookTargetIds.includes(targetId);
              return (
                <label key={targetId} className="edge-mini-check">
                  <input
                    type="checkbox"
                    data-testid={`notif-webhook-bind-${targetId}`}
                    checked={checked}
                    onChange={(e) =>
                      onUpdateDraft((prev) => ({
                        ...prev,
                        webhookTargetIds: e.target.checked
                          ? Array.from(new Set([...prev.webhookTargetIds, targetId]))
                          : prev.webhookTargetIds.filter((id) => id !== targetId),
                      }))
                    }
                  />
                  <span>
                    {target.name}
                    {!target.enabled ? nt.webhookTargetDisabledSuffix : ''}
                  </span>
                </label>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
