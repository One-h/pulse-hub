import React, { useEffect, useState } from 'react';
import {
  ACP_ENGINE_IDS,
  getAcpEngineMeta,
  normalizeAcpEngineId,
} from '../canvas-runtime/acpSessionTimeline';
import type { CreateAcpSessionCardInput } from '../hooks/useAcpSessions';
import { useI18n } from '../i18n';
import type { DetectedAcpAgent } from '../theme/agentConfig';
import '../styles/acp-session-card.css';

export interface AddAcpSessionSectionProps {
  agents: readonly DetectedAcpAgent[];
  defaultCwd: string;
  creating?: boolean;
  onCreateSessionCard: (input: CreateAcpSessionCardInput) => Promise<unknown>;
  onCreated?: () => void;
}

export const AddAcpSessionSection: React.FC<AddAcpSessionSectionProps> = ({
  agents,
  defaultCwd,
  creating = false,
  onCreateSessionCard,
  onCreated,
}) => {
  const { resolvedLocale, t } = useI18n();
  const s = t.acpSession;
  const [selectedEngine, setSelectedEngine] = useState<string>('claude');
  const [cwd, setCwd] = useState<string>(defaultCwd || '~/workspace/pulse-hub');
  const [cwdDirty, setCwdDirty] = useState(false);
  const [title, setTitle] = useState<string>('');

  useEffect(() => {
    if (defaultCwd && !cwdDirty) {
      setCwd(defaultCwd);
    }
  }, [cwdDirty, defaultCwd]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCwd = cwd.trim();
    if (!cleanCwd || creating) return;
    const created = await onCreateSessionCard({
      engine: selectedEngine,
      cwd: cleanCwd,
      title: title.trim() || undefined,
    });
    if (created) {
      setTitle('');
      onCreated?.();
    }
  };

  return (
    <form className="add-card-acp-section" onSubmit={(e) => void handleCreate(e)}>
      <div className="add-card-acp-head">
        <span className="add-card-acp-title">{s.addTitle}</span>
        <span className="add-card-acp-subtitle">{s.addSubtitle}</span>
      </div>

      <div className="add-card-acp-engines" role="radiogroup" aria-label={s.selectEngineAria}>
        {ACP_ENGINE_IDS.map((engineId) => {
          const meta = getAcpEngineMeta(engineId, resolvedLocale);
          const detected = agents.find((a) => normalizeAcpEngineId(a.id) === engineId);
          const isSelected = selectedEngine === engineId;
          return (
            <button
              key={engineId}
              type="button"
              role="radio"
              aria-checked={isSelected}
              className={`add-card-acp-engine-chip ${isSelected ? 'is-selected' : ''}`}
              onClick={() => setSelectedEngine(engineId)}
            >
              <span>{meta.label}</span>
              {detected?.installed && <span title={s.installedBadgeTitle}>●</span>}
            </button>
          );
        })}
      </div>

      <div className="add-card-acp-fields">
        <input
          type="text"
          data-testid="acp-cwd-input"
          className="add-card-acp-input"
          value={cwd}
          onChange={(e) => {
            setCwdDirty(true);
            setCwd(e.target.value);
          }}
          placeholder={s.cwdPlaceholder}
          aria-label={s.cwdAria}
        />
        <input
          type="text"
          className="add-card-acp-input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={s.titlePlaceholder}
          aria-label={s.titleAria}
        />
        <button
          type="submit"
          className="primary-btn"
          disabled={creating || !cwd.trim()}
        >
          {creating ? s.creatingBtn : s.createBtn}
        </button>
      </div>
    </form>
  );
};
