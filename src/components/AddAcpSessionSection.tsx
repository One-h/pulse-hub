import React, { useEffect, useRef, useState } from 'react';
import {
  ACP_ENGINE_IDS,
  extractCwdName,
  getAcpEngineMeta,
  normalizeAcpEngineId,
} from '../canvas-runtime/acpSessionTimeline';
import type {
  AcpPermissionMode,
  DefaultAcpPermissionMode,
} from '../generated/protocol';
import type { CreateAcpSessionCardInput } from '../hooks/useAcpSessions';
import { useI18n } from '../i18n';
import type { DetectedAcpAgent } from '../theme/agentConfig';
import { defaultToAcpPermissionMode } from '../theme/desktopConfig';
import { AcpPermissionModeSegmented } from './AcpPermissionModeSegmented';
import '../styles/acp-session-card.css';
import '../styles/acp-auto-deliver.css';

export interface AddAcpSessionSectionProps {
  agents: readonly DetectedAcpAgent[];
  defaultCwd: string;
  defaultPermissionMode?: DefaultAcpPermissionMode;
  defaultAutoDeliverArtifacts?: boolean;
  recentCwds?: readonly string[];
  creating?: boolean;
  onCreateSessionCard: (input: CreateAcpSessionCardInput) => Promise<unknown>;
  onPickDirectory?: (defaultPath?: string) => Promise<string | null>;
  onRemoveRecentCwd?: (cwd: string) => void | Promise<void>;
  onCreated?: () => void;
}

export const AddAcpSessionSection: React.FC<AddAcpSessionSectionProps> = ({
  agents,
  defaultCwd,
  defaultPermissionMode = 'ask',
  defaultAutoDeliverArtifacts = false,
  recentCwds = [],
  creating = false,
  onCreateSessionCard,
  onPickDirectory,
  onRemoveRecentCwd,
  onCreated,
}) => {
  const { resolvedLocale, t } = useI18n();
  const s = t.acpSession;
  const resolvedDefaultPerm = defaultToAcpPermissionMode(defaultPermissionMode);
  const [selectedEngine, setSelectedEngine] = useState<string>('claude');
  const [cwd, setCwd] = useState<string>(defaultCwd || '~/workspace/pulse-hub');
  const [cwdDirty, setCwdDirty] = useState(false);
  const [permissionMode, setPermissionMode] = useState<AcpPermissionMode>(resolvedDefaultPerm);
  const [permissionDirty, setPermissionDirty] = useState(false);
  const [autoDeliverArtifacts, setAutoDeliverArtifacts] = useState<boolean>(
    Boolean(defaultAutoDeliverArtifacts),
  );
  const [autoDeliverDirty, setAutoDeliverDirty] = useState(false);
  const [title, setTitle] = useState<string>('');
  const [recentOpen, setRecentOpen] = useState(false);
  const [pickingDir, setPickingDir] = useState(false);
  const cwdWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (defaultCwd && !cwdDirty) {
      setCwd(defaultCwd);
    }
  }, [cwdDirty, defaultCwd]);

  useEffect(() => {
    if (!permissionDirty) {
      setPermissionMode(resolvedDefaultPerm);
    }
  }, [permissionDirty, resolvedDefaultPerm]);

  useEffect(() => {
    if (!autoDeliverDirty) {
      setAutoDeliverArtifacts(Boolean(defaultAutoDeliverArtifacts));
    }
  }, [autoDeliverDirty, defaultAutoDeliverArtifacts]);

  useEffect(() => {
    if (!recentOpen) return;
    const handleOutside = (e: PointerEvent) => {
      if (cwdWrapRef.current && !cwdWrapRef.current.contains(e.target as Node)) {
        setRecentOpen(false);
      }
    };
    window.addEventListener('pointerdown', handleOutside, true);
    return () => window.removeEventListener('pointerdown', handleOutside, true);
  }, [recentOpen]);

  const handleBrowse = async () => {
    if (!onPickDirectory || pickingDir) return;
    setPickingDir(true);
    try {
      const picked = await onPickDirectory(cwd);
      if (picked) {
        setCwd(picked);
        setCwdDirty(true);
        setRecentOpen(false);
      }
    } finally {
      setPickingDir(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCwd = cwd.trim();
    if (!cleanCwd || creating) return;
    const created = await onCreateSessionCard({
      engine: selectedEngine,
      cwd: cleanCwd,
      title: title.trim() || undefined,
      permissionMode,
      autoDeliverArtifacts,
    });
    if (created) {
      setTitle('');
      setPermissionDirty(false);
      setPermissionMode(resolvedDefaultPerm);
      setAutoDeliverDirty(false);
      setAutoDeliverArtifacts(Boolean(defaultAutoDeliverArtifacts));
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

      <div className="add-card-acp-cwd-block" ref={cwdWrapRef}>
        <div className="add-card-acp-cwd-row">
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
          {onPickDirectory && (
            <button
              type="button"
              className="mini-btn add-card-acp-dir-btn"
              data-testid="acp-browse-cwd-btn"
              title={s.browseCwdTitle}
              disabled={pickingDir}
              onClick={() => void handleBrowse()}
            >
              {s.browseCwdBtn}
            </button>
          )}
          <button
            type="button"
            className={`mini-btn add-card-acp-recent-btn ${recentOpen ? 'is-open' : ''}`}
            data-testid="acp-recent-cwds-toggle"
            aria-expanded={recentOpen}
            aria-label={s.recentCwdsToggleAria}
            onClick={() => setRecentOpen((v) => !v)}
          >
            {s.recentCwdsToggleBtn}
            {recentCwds.length > 0 && (
              <span className="add-card-acp-recent-count">{recentCwds.length}</span>
            )}
          </button>
        </div>

        {recentOpen && (
          <div
            className="acp-recent-cwds-menu"
            role="listbox"
            data-testid="acp-recent-cwds-menu"
          >
            {recentCwds.length === 0 ? (
              <div className="acp-recent-cwds-empty" data-testid="acp-recent-cwds-empty">
                {s.recentCwdsEmpty}
              </div>
            ) : (
              recentCwds.map((dir) => (
                <div key={dir} className="acp-recent-cwd-row" data-testid="acp-recent-cwd-row">
                  <button
                    type="button"
                    role="option"
                    aria-selected={dir === cwd}
                    className="acp-recent-cwd-pick"
                    data-testid="acp-recent-cwd-item"
                    title={dir}
                    onClick={() => {
                      setCwd(dir);
                      setCwdDirty(true);
                      setRecentOpen(false);
                    }}
                  >
                    <span className="acp-recent-cwd-name">{extractCwdName(dir)}</span>
                    <span className="acp-recent-cwd-path">{dir}</span>
                  </button>
                  {onRemoveRecentCwd && (
                    <button
                      type="button"
                      className="acp-recent-cwd-remove"
                      data-testid="acp-recent-cwd-remove"
                      aria-label={s.recentCwdRemoveAria(dir)}
                      title={s.recentCwdRemoveTitle}
                      onClick={(e) => {
                        e.stopPropagation();
                        void onRemoveRecentCwd(dir);
                      }}
                    >
                      ✕
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        )}
      </div>

      <div className="add-card-acp-perm-row" data-testid="add-acp-perm-row">
        <span className="add-card-acp-perm-label">{s.permissionModeLabel}</span>
        <AcpPermissionModeSegmented
          value={permissionMode}
          labelMode="short"
          groupTestId="add-acp-perm-segmented"
          testIdPrefix="add-acp-perm-mode"
          onChange={(mode) => {
            setPermissionMode(mode);
            setPermissionDirty(true);
          }}
        />
      </div>

      <div className="add-card-acp-auto-deliver-row" data-testid="add-acp-auto-deliver-row">
        <span className="add-card-acp-perm-label">{s.autoDeliverFormLabel}</span>
        <button
          type="button"
          className={`acp-auto-deliver-toggle ${autoDeliverArtifacts ? 'is-active' : ''}`}
          data-testid="add-acp-auto-deliver-toggle"
          data-active={autoDeliverArtifacts ? 'true' : 'false'}
          aria-pressed={autoDeliverArtifacts}
          aria-label={s.autoDeliverAria}
          title={autoDeliverArtifacts ? s.autoDeliverOnTitle : s.autoDeliverOffTitle}
          onClick={() => {
            setAutoDeliverArtifacts((prev) => !prev);
            setAutoDeliverDirty(true);
          }}
        >
          <span>{s.autoDeliverFullLabel}</span>
          <span className="add-card-acp-auto-deliver-state">
            · {autoDeliverArtifacts ? s.autoDeliverOnBadge : s.autoDeliverOffBadge}
          </span>
          <span className="acp-auto-deliver-dot" aria-hidden="true" />
        </button>
      </div>

      <div className="add-card-acp-fields">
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
