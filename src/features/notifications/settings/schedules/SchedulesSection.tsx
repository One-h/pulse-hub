import React, { useState } from 'react';
import './schedules.css';
import type { AcpSessionCardRecord, NotificationRule, ScheduledTrigger } from '@contracts';
import { useI18n } from '@shared/i18n';
import {
  buildQuickBoundNotificationRule,
  createDraftFromTrigger,
  draftToTrigger,
  findLinkedAgentRule,
  type ScheduleEditorDraft,
} from '../../model/scheduledTriggers';
import { ScheduleEditorForm } from './ScheduleEditorForm';
import { ScheduleList } from './ScheduleList';

export interface SchedulesSectionProps {
  triggers: readonly ScheduledTrigger[];
  rules: readonly NotificationRule[];
  activeAcpSessions: readonly AcpSessionCardRecord[];
  acpSessionLabelById: ReadonlyMap<string, string>;
  isDevMode: boolean;
  onSaveTrigger: (trigger: ScheduledTrigger) => Promise<ScheduledTrigger | null>;
  onSaveRule: (rule: NotificationRule) => Promise<NotificationRule | null>;
  onToggleTrigger: (id: string, enabled: boolean) => Promise<void>;
  onDeleteTrigger: (id: string) => Promise<void>;
  onTestFireTrigger: (target: { id?: string; trigger?: ScheduledTrigger }) => Promise<void>;
  onRefreshData: () => Promise<void>;
}

export const SchedulesSection: React.FC<SchedulesSectionProps> = ({
  triggers,
  rules,
  activeAcpSessions,
  acpSessionLabelById,
  isDevMode,
  onSaveTrigger,
  onSaveRule,
  onToggleTrigger,
  onDeleteTrigger,
  onTestFireTrigger,
  onRefreshData,
}) => {
  const { resolvedLocale, t } = useI18n();
  const st = t.schedulesTab;
  const [editorDraft, setEditorDraft] = useState<ScheduleEditorDraft | null>(null);
  const [editingRule, setEditingRule] = useState<NotificationRule | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const openNew = () => {
    setEditingRule(null);
    setEditorError(null);
    setEditorDraft(createDraftFromTrigger(null, null, resolvedLocale));
  };

  const openEdit = (trigger: ScheduledTrigger, linkedRule: NotificationRule | null) => {
    setEditingRule(linkedRule);
    setEditorError(null);
    setEditorDraft(createDraftFromTrigger(trigger, linkedRule, resolvedLocale));
  };

  const closeEditor = () => {
    setEditorDraft(null);
    setEditingRule(null);
    setEditorError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editorDraft) return;
    const parsed = draftToTrigger(editorDraft, resolvedLocale);
    if (!parsed.ok) {
      setEditorError(parsed.error);
      return;
    }
    setBusy(true);
    setEditorError(null);
    try {
      const saved = await onSaveTrigger(parsed.trigger);
      if (!saved) return;

      if (editorDraft.quickBindEnabled && editorDraft.quickBindTargetSessionId.trim()) {
        const linked = editingRule ?? findLinkedAgentRule(saved, rules);
        const boundRule = buildQuickBoundNotificationRule(
          saved,
          editorDraft,
          linked,
          resolvedLocale,
        );
        await onSaveRule(boundRule);
      }
      closeEditor();
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleTestDraft = async () => {
    if (!editorDraft) return;
    const parsed = draftToTrigger(editorDraft, resolvedLocale);
    if (!parsed.ok) {
      setEditorError(parsed.error);
      return;
    }
    setBusy(true);
    setEditorError(null);
    try {
      await onTestFireTrigger({ trigger: parsed.trigger });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-section-box" data-testid="schedules-section">
      <div className="setting-row-between">
        <div className="schedule-section-head">
          <div className="token-inspector-title">{st.header(triggers.length)}</div>
          <div className="modal-subtitle">{isDevMode ? st.subtitleDev : st.subtitle}</div>
        </div>
        <div className="btn-row">
          <button
            type="button"
            className="ghost-btn"
            onClick={() => void onRefreshData()}
            data-testid="schedules-refresh-btn"
          >
            {st.refreshBtn}
          </button>
          <button
            type="button"
            className="primary-btn"
            onClick={openNew}
            data-testid="schedules-new-btn"
          >
            {st.newBtn}
          </button>
        </div>
      </div>

      <div className="schedule-info-note">{st.infoTip}</div>

      {editorDraft && (
        <ScheduleEditorForm
          draft={editorDraft}
          editorError={editorError}
          busy={busy}
          isDevMode={isDevMode}
          activeAcpSessions={activeAcpSessions}
          acpSessionLabelById={acpSessionLabelById}
          onUpdateDraft={(updater) =>
            setEditorDraft((prev) => (prev ? updater(prev) : prev))
          }
          onSubmit={handleSubmit}
          onTestDraft={handleTestDraft}
          onClose={closeEditor}
        />
      )}

      <ScheduleList
        triggers={triggers}
        rules={rules}
        acpSessionLabelById={acpSessionLabelById}
        isDevMode={isDevMode}
        busy={busy}
        onToggle={async (id, enabled) => {
          setBusy(true);
          try {
            await onToggleTrigger(id, enabled);
          } finally {
            setBusy(false);
          }
        }}
        onTestFire={async (trigger) => {
          if (!trigger.id) return;
          setBusy(true);
          try {
            await onTestFireTrigger({ id: trigger.id });
          } finally {
            setBusy(false);
          }
        }}
        onEdit={openEdit}
        onDelete={async (id) => {
          setBusy(true);
          try {
            await onDeleteTrigger(id);
          } finally {
            setBusy(false);
          }
        }}
      />
    </div>
  );
};
