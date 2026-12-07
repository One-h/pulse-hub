import React from 'react';
import type { ConditionMatchMode, ConditionOperator } from '../../../generated/protocol';
import { useI18n } from '../../../i18n';
import type { RuleEditorDraft } from './ruleDraft';

export interface RuleConditionsEditorProps {
  draft: RuleEditorDraft;
  isDevMode: boolean;
  operatorOptions: ReadonlyArray<{ value: ConditionOperator; label: string }>;
  onUpdateDraft: (updater: (prev: RuleEditorDraft) => RuleEditorDraft) => void;
}

export const RuleConditionsEditor: React.FC<RuleConditionsEditorProps> = ({
  draft,
  isDevMode,
  operatorOptions,
  onUpdateDraft,
}) => {
  const { t } = useI18n();
  const nt = t.notificationsTab;

  return (
    <>
      <div className="setting-row-between">
        <span className="edge-control-label">
          {isDevMode ? nt.conditionsLabelDev : nt.conditionsLabel}
        </span>
        <div className="btn-row">
          <select
            className="edge-select"
            aria-label={nt.matchModeAria}
            value={draft.matchMode}
            onChange={(e) =>
              onUpdateDraft((prev) => ({
                ...prev,
                matchMode: e.target.value as ConditionMatchMode,
              }))
            }
          >
            <option value="all">{nt.matchAllOption}</option>
            <option value="any">{nt.matchAnyOption}</option>
          </select>
          <button
            type="button"
            className="ghost-btn"
            onClick={() =>
              onUpdateDraft((prev) => ({
                ...prev,
                conditions: [
                  ...prev.conditions,
                  { path: 'status', op: 'eq', rawValue: 'error' },
                ],
              }))
            }
          >
            {nt.addConditionBtn}
          </button>
        </div>
      </div>

      {draft.conditions.length === 0 ? (
        <div className="schema-empty">{nt.noConditionsHint}</div>
      ) : (
        <div className="notif-conditions-list">
          {draft.conditions.map((cond, idx) => (
            <div key={idx} className="notif-condition-row">
              <input
                value={cond.path}
                onChange={(e) =>
                  onUpdateDraft((prev) => {
                    const next = [...prev.conditions];
                    next[idx] = { ...next[idx], path: e.target.value };
                    return { ...prev, conditions: next };
                  })
                }
                placeholder={isDevMode ? nt.pathPlaceholderDev : nt.pathPlaceholder}
                aria-label={nt.pathAria(idx + 1)}
              />
              <select
                className="edge-select"
                aria-label={nt.opAria(idx + 1)}
                value={cond.op}
                onChange={(e) =>
                  onUpdateDraft((prev) => {
                    const next = [...prev.conditions];
                    next[idx] = {
                      ...next[idx],
                      op: e.target.value as ConditionOperator,
                    };
                    return { ...prev, conditions: next };
                  })
                }
              >
                {operatorOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <input
                value={cond.rawValue}
                disabled={cond.op === 'exists' && cond.rawValue === ''}
                onChange={(e) =>
                  onUpdateDraft((prev) => {
                    const next = [...prev.conditions];
                    next[idx] = { ...next[idx], rawValue: e.target.value };
                    return { ...prev, conditions: next };
                  })
                }
                placeholder={cond.op === 'exists' ? nt.existsPlaceholder : nt.valuePlaceholder}
                aria-label={nt.valueAria(idx + 1)}
              />
              <button
                type="button"
                className="danger-btn"
                onClick={() =>
                  onUpdateDraft((prev) => ({
                    ...prev,
                    conditions: prev.conditions.filter((_, i) => i !== idx),
                  }))
                }
              >
                {t.common.delete}
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  );
};
