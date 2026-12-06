import React, { useEffect, useState } from 'react';
import {
  ACP_ENGINE_IDS,
  getAcpEngineMeta,
  normalizeAcpEngineId,
} from '../canvas-runtime/acpSessionTimeline';
import type { CreateAcpSessionCardInput } from '../hooks/useAcpSessions';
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
        <span className="add-card-acp-title">新建多会话 Agent 卡片</span>
        <span className="add-card-acp-subtitle">多引擎 · 独立工作目录并发执行</span>
      </div>

      <div className="add-card-acp-engines" role="radiogroup" aria-label="选择会话引擎">
        {ACP_ENGINE_IDS.map((engineId) => {
          const meta = getAcpEngineMeta(engineId);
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
              {detected?.installed && <span title="已检测到本地命令">●</span>}
            </button>
          );
        })}
      </div>

      <div className="add-card-acp-fields">
        <input
          type="text"
          className="add-card-acp-input"
          value={cwd}
          onChange={(e) => {
            setCwdDirty(true);
            setCwd(e.target.value);
          }}
          placeholder="工作目录路径（直接在该目录工作）"
          aria-label="会话工作目录"
        />
        <input
          type="text"
          className="add-card-acp-input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="卡片名称（可选）"
          aria-label="会话卡片名称"
        />
        <button
          type="submit"
          className="primary-btn"
          disabled={creating || !cwd.trim()}
        >
          {creating ? '创建中…' : '+ 新建会话'}
        </button>
      </div>
    </form>
  );
};
