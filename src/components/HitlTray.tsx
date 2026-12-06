import React, { useEffect, useMemo, useState } from 'react';
import '../styles/hitl-tray.css';
import type {
  HitlAskCard,
  HitlAskSubmission,
  HitlInboxSnapshot,
  HitlPresentCard,
} from '../generated/protocol';
import { useDeveloperMode } from '../theme/developerMode';
import { InfoTip } from './ui/InfoTip';
import { SchemaCard } from './SchemaCard';
import {
  buildAskSubmissionPayload,
  buildInitialFormDraft,
  buildSchemaStateForAskCard,
  buildSchemaStateForPresentCard,
  extractSelectOption,
  formatAskKindLabel,
  formatPresentStatusMeta,
  getSourceAgentMeta,
  hasRichBodyContent,
  resolveEffectiveAskOptions,
  validateAndNormalizeFormDraft,
} from './hitlHelpers';

const EMPTY_PERMISSIONS = { network: [] as string[] };

function formatTimeoutHint(timeoutSec: number): string {
  if (timeoutSec >= 60 && Math.round(timeoutSec) % 60 === 0) {
    return `${Math.round(timeoutSec / 60)}m`;
  }
  if (timeoutSec < 10) {
    return `${timeoutSec.toFixed(1).replace(/\.0$/, '')}s`;
  }
  return `${Math.round(timeoutSec)}s`;
}

interface HitlAskCardItemProps {
  card: HitlAskCard;
  busy: boolean;
  onSubmit: (submission: HitlAskSubmission) => Promise<void> | void;
}

const HitlAskCardItem: React.FC<HitlAskCardItemProps> = ({ card, busy, onSubmit }) => {
  const isDevMode = useDeveloperMode();
  const agentMeta = getSourceAgentMeta(card.sourceAgent);
  const richBody = hasRichBodyContent(card.body);
  const [schemaState, setSchemaState] = useState<Record<string, unknown>>(() =>
    buildSchemaStateForAskCard(card),
  );
  const [comment, setComment] = useState('');
  const [formDraft, setFormDraft] = useState<Record<string, unknown>>(() =>
    buildInitialFormDraft(card.response.fields),
  );
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    setSchemaState(buildSchemaStateForAskCard(card));
  }, [card]);

  useEffect(() => {
    setFormDraft(buildInitialFormDraft(card.response.fields));
    setFieldErrors({});
    setComment('');
  }, [card.requestId, card.response.fields]);

  const options = useMemo(() => resolveEffectiveAskOptions(card.response), [card.response]);
  const subtitle = typeof card.body?.subtitle === 'string' ? card.body.subtitle : null;
  const footer = typeof card.body?.footer === 'string' ? card.body.footer : null;

  const handleChoiceClick = (optionId: string) => {
    if (busy) return;
    void onSubmit(
      buildAskSubmissionPayload(card.requestId, 'answered', {
        choice: optionId,
        comment,
      }),
    );
  };

  const handleDismiss = () => {
    if (busy) return;
    void onSubmit(
      buildAskSubmissionPayload(card.requestId, 'dismissed', {
        comment,
      }),
    );
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const res = validateAndNormalizeFormDraft(card.response.fields, formDraft);
    if (!res.ok) {
      setFieldErrors(res.errors);
      return;
    }
    setFieldErrors({});
    void onSubmit(
      buildAskSubmissionPayload(card.requestId, 'answered', {
        values: res.values,
        comment,
      }),
    );
  };

  return (
    <article
      className={`hitl-card hitl-ask-card ${card.urgency === 'attention' ? 'is-attention' : ''}`}
      data-testid={`hitl-ask-${card.requestId}`}
      data-urgency={card.urgency}
    >
      <div className="hitl-card-meta-bar">
        <div className="hitl-card-meta-left">
          <span className={`hitl-agent-badge hitl-agent-${agentMeta.key}`}>{agentMeta.label}</span>
          <span className="hitl-kind-pill">{formatAskKindLabel(card.response.kind)}</span>
          {card.urgency === 'attention' && (
            <span className="hitl-attention-pill">
              <span className="hitl-attention-dot" aria-hidden="true" />
              需确认
            </span>
          )}
        </div>
        <div className="hitl-card-meta-right">
          <span className="hitl-timeout-tag" title={`超时时间 ${card.timeoutSec} 秒`}>
            限时 {formatTimeoutHint(card.timeoutSec)}
          </span>
          <button
            type="button"
            className="icon-btn hitl-dismiss-btn"
            disabled={busy}
            onClick={handleDismiss}
            title="忽略此请求"
            aria-label={`忽略 ${card.title}`}
          >
            ✕
          </button>
        </div>
      </div>

      {richBody ? (
        <div className="hitl-card-schema-wrap">
          <SchemaCard
            title={card.title}
            state={schemaState}
            permissions={EMPTY_PERMISSIONS}
            hideDefaultBadge
            onStateChange={setSchemaState}
          />
        </div>
      ) : (
        <div className="hitl-plain-card-body">
          <div className="hitl-plain-title">{card.title}</div>
          {subtitle && <div className="hitl-plain-subtitle">{subtitle}</div>}
          {footer && <div className="hitl-plain-footer">{footer}</div>}
        </div>
      )}

      {card.response.kind === 'form' ? (
        <form className="hitl-card-footer hitl-form" onSubmit={handleFormSubmit}>
          <div className="hitl-form-fields">
            {card.response.fields.map((field) => {
              const val = formDraft[field.id];
              const err = fieldErrors[field.id];

              if (field.type === 'boolean') {
                return (
                  <div key={field.id} className="hitl-form-field">
                    <label className="config-toggle-row">
                      <div className="config-field-meta">
                        <span className="hitl-field-label">{field.label}</span>
                        {field.description && (
                          <span className="hitl-field-desc">{field.description}</span>
                        )}
                      </div>
                      <span className="config-switch">
                        <input
                          type="checkbox"
                          checked={Boolean(val)}
                          disabled={busy}
                          onChange={(e) =>
                            setFormDraft((prev) => ({ ...prev, [field.id]: e.target.checked }))
                          }
                        />
                        <span className="config-switch-track" />
                      </span>
                    </label>
                  </div>
                );
              }

              return (
                <div key={field.id} className="hitl-form-field">
                  <div className="hitl-field-header">
                    <label className="hitl-field-label" htmlFor={`hitl-${card.requestId}-${field.id}`}>
                      {field.label}
                      {field.required && <span className="config-required">*</span>}
                    </label>
                    {isDevMode && <code className="hitl-field-key">{field.id}</code>}
                  </div>
                  {field.description && (
                    <div className="hitl-field-desc">{field.description}</div>
                  )}

                  {field.type === 'select' ? (
                    <select
                      id={`hitl-${card.requestId}-${field.id}`}
                      className="config-input hitl-input"
                      disabled={busy}
                      value={val == null ? '' : String(val)}
                      onChange={(e) =>
                        setFormDraft((prev) => ({ ...prev, [field.id]: e.target.value }))
                      }
                    >
                      {(field.options ?? []).map((rawOpt) => {
                        const opt = extractSelectOption(rawOpt);
                        return (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        );
                      })}
                    </select>
                  ) : field.type === 'number' ? (
                    <input
                      id={`hitl-${card.requestId}-${field.id}`}
                      className="config-input hitl-input"
                      type="number"
                      disabled={busy}
                      min={field.min}
                      max={field.max}
                      step={field.step ?? 'any'}
                      placeholder={field.placeholder ?? ''}
                      value={val == null ? '' : String(val)}
                      onChange={(e) =>
                        setFormDraft((prev) => ({ ...prev, [field.id]: e.target.value }))
                      }
                    />
                  ) : (
                    <input
                      id={`hitl-${card.requestId}-${field.id}`}
                      className="config-input hitl-input"
                      type="text"
                      disabled={busy}
                      placeholder={field.placeholder ?? ''}
                      value={val == null ? '' : String(val)}
                      onChange={(e) =>
                        setFormDraft((prev) => ({ ...prev, [field.id]: e.target.value }))
                      }
                    />
                  )}
                  {err && <div className="config-field-error">{err}</div>}
                </div>
              );
            })}
          </div>

          {card.response.allowComment && (
            <input
              type="text"
              className="config-input hitl-comment-input"
              disabled={busy}
              placeholder="附言说明（可选）…"
              aria-label="附言说明"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
            />
          )}

          <div className="hitl-footer-actions">
            <button
              type="button"
              className="ghost-btn hitl-action-btn"
              disabled={busy}
              onClick={handleDismiss}
            >
              {card.response.cancelLabel?.trim() || '忽略'}
            </button>
            <button type="submit" className="primary-btn hitl-action-btn" disabled={busy}>
              {busy ? '提交中…' : card.response.submitLabel?.trim() || '提交'}
            </button>
          </div>
        </form>
      ) : (
        <div className="hitl-card-footer">
          {card.response.allowComment && (
            <input
              type="text"
              className="config-input hitl-comment-input"
              disabled={busy}
              placeholder="附言说明（可选）…"
              aria-label="附言说明"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
            />
          )}
          <div className="hitl-choice-row">
            {options.map((opt) => {
              const tone = opt.tone ?? 'default';
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={busy}
                  data-hitl-choice={opt.id}
                  className={`hitl-choice-btn hitl-choice-${tone}`}
                  onClick={() => handleChoiceClick(opt.id)}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </article>
  );
};

interface HitlPresentCardItemProps {
  card: HitlPresentCard;
  busy: boolean;
  onDismiss: (cardId: string) => Promise<void> | void;
}

const HitlPresentCardItem: React.FC<HitlPresentCardItemProps> = ({ card, busy, onDismiss }) => {
  const agentMeta = getSourceAgentMeta(card.sourceAgent);
  const statusMeta = formatPresentStatusMeta(card.status);
  const richBody = hasRichBodyContent(card.body);
  const [schemaState, setSchemaState] = useState<Record<string, unknown>>(() =>
    buildSchemaStateForPresentCard(card),
  );

  useEffect(() => {
    setSchemaState(buildSchemaStateForPresentCard(card));
  }, [card]);

  const subtitle = typeof card.body?.subtitle === 'string' ? card.body.subtitle : null;
  const footer = typeof card.body?.footer === 'string' ? card.body.footer : null;

  return (
    <article
      className={`hitl-card hitl-present-card hitl-present-${card.status} ${
        card.urgency === 'attention' ? 'is-attention' : ''
      }`}
      data-testid={`hitl-present-${card.cardId}`}
      data-status={card.status}
    >
      <div className="hitl-card-meta-bar">
        <div className="hitl-card-meta-left">
          <span className={`hitl-agent-badge hitl-agent-${agentMeta.key}`}>{agentMeta.label}</span>
          <span className={`hitl-status-pill schema-tone-${statusMeta.tone}`}>
            <span className={`hitl-status-dot schema-dot-${statusMeta.tone}`} aria-hidden="true" />
            {statusMeta.label}
          </span>
        </div>
        <div className="hitl-card-meta-right">
          {card.dismissible ? (
            <button
              type="button"
              className="icon-btn hitl-dismiss-btn"
              disabled={busy}
              onClick={() => void onDismiss(card.cardId)}
              title="清除此临时卡片"
              aria-label={`清除 ${card.title}`}
            >
              ✕
            </button>
          ) : (
            <span className="hitl-locked-tag">进行中</span>
          )}
        </div>
      </div>

      {richBody ? (
        <div className="hitl-card-schema-wrap">
          <SchemaCard
            title={card.title}
            state={schemaState}
            permissions={EMPTY_PERMISSIONS}
            hideDefaultBadge
            onStateChange={setSchemaState}
          />
        </div>
      ) : (
        <div className="hitl-plain-card-body">
          <div className="hitl-plain-title">{card.title}</div>
          {subtitle && <div className="hitl-plain-subtitle">{subtitle}</div>}
          {footer && <div className="hitl-plain-footer">{footer}</div>}
        </div>
      )}
    </article>
  );
};

interface HitlTrayProps {
  open: boolean;
  acpOpen?: boolean;
  snapshot: HitlInboxSnapshot;
  busyId: string | null;
  onSubmitAsk: (submission: HitlAskSubmission) => Promise<void> | void;
  onDismissPresent: (cardId: string) => Promise<void> | void;
  onClose: () => void;
}

export const HitlTray: React.FC<HitlTrayProps> = ({
  open,
  acpOpen = false,
  snapshot,
  busyId,
  onSubmitAsk,
  onDismissPresent,
  onClose,
}) => {
  const isDevMode = useDeveloperMode();
  const [agentFilter, setAgentFilter] = useState<string>('all');

  const agentCounts = useMemo(() => {
    const map = new Map<string, { raw: string; label: string; count: number }>();
    for (const ask of snapshot.pendingAsks) {
      const meta = getSourceAgentMeta(ask.sourceAgent);
      const cur = map.get(meta.label);
      map.set(meta.label, {
        raw: ask.sourceAgent,
        label: meta.label,
        count: (cur?.count ?? 0) + 1,
      });
    }
    for (const card of snapshot.ephemeralCards) {
      const meta = getSourceAgentMeta(card.sourceAgent);
      const cur = map.get(meta.label);
      map.set(meta.label, {
        raw: card.sourceAgent,
        label: meta.label,
        count: (cur?.count ?? 0) + 1,
      });
    }
    return Array.from(map.values());
  }, [snapshot.pendingAsks, snapshot.ephemeralCards]);

  useEffect(() => {
    if (agentFilter !== 'all' && !agentCounts.some((a) => a.label === agentFilter)) {
      setAgentFilter('all');
    }
  }, [agentFilter, agentCounts]);

  if (!open) return null;

  const visibleAsks =
    agentFilter === 'all'
      ? snapshot.pendingAsks
      : snapshot.pendingAsks.filter((a) => getSourceAgentMeta(a.sourceAgent).label === agentFilter);

  const visiblePresents =
    agentFilter === 'all'
      ? snapshot.ephemeralCards
      : snapshot.ephemeralCards.filter(
          (c) => getSourceAgentMeta(c.sourceAgent).label === agentFilter,
        );

  return (
    <aside
      className={`hitl-tray ${acpOpen ? 'with-acp-open' : ''}`}
      role="region"
      aria-label="Agent 交互收件箱"
      data-testid="hitl-tray"
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <div className="drawer-header hitl-tray-header">
        <div className="hitl-tray-title-group">
          <span
            className={`hitl-tray-dot ${
              snapshot.hasAttention
                ? 'is-attention'
                : snapshot.pendingAskCount > 0
                  ? 'is-pending'
                  : 'is-idle'
            }`}
          />
          <div>
            <strong>交互收件箱</strong>
            <div className="modal-subtitle">
              待处理 {snapshot.pendingAskCount} · 临时卡片 {snapshot.ephemeralCards.length}
            </div>
          </div>
        </div>
        <button
          type="button"
          className="icon-btn"
          aria-label="收起交互收件箱"
          onClick={onClose}
        >
          ✕
        </button>
      </div>

      {agentCounts.length > 1 && (
        <div className="hitl-agent-filter-row" role="tablist" aria-label="按来源 Agent 筛选">
          <button
            type="button"
            role="tab"
            aria-selected={agentFilter === 'all'}
            className={`chip-btn hitl-filter-chip ${agentFilter === 'all' ? 'active' : ''}`}
            onClick={() => setAgentFilter('all')}
          >
            全部 ({snapshot.totalCount})
          </button>
          {agentCounts.map((agent) => (
            <button
              key={agent.label}
              type="button"
              role="tab"
              aria-selected={agentFilter === agent.label}
              className={`chip-btn hitl-filter-chip ${agentFilter === agent.label ? 'active' : ''}`}
              onClick={() => setAgentFilter(agent.label)}
            >
              {agent.label} ({agent.count})
            </button>
          ))}
        </div>
      )}

      <div className="hitl-tray-scroll">
        {snapshot.totalCount === 0 ? (
          <div className="hitl-empty-state">
            <div className="hitl-empty-title">暂无待确认事项</div>
            <div className="hitl-empty-hint">
              <span>外部 AI 助手需要你确认操作或补充信息时，会集中显示在这里，不打扰画布。</span>{' '}
              <InfoTip text="支持来自外部 AI 工具（如 Claude Code、Codex、OpenCode）的交互请求与临时结果卡片。" />
              {isDevMode && (
                <div style={{ marginTop: 6 }}>
                  协议方法：<code>ui.ask</code> / <code>ui.present</code>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="hitl-card-stack">
            {visibleAsks.map((ask) => (
              <HitlAskCardItem
                key={ask.requestId}
                card={ask}
                busy={busyId === ask.requestId}
                onSubmit={onSubmitAsk}
              />
            ))}
            {visiblePresents.map((present) => (
              <HitlPresentCardItem
                key={present.cardId}
                card={present}
                busy={busyId === present.cardId}
                onDismiss={onDismissPresent}
              />
            ))}
          </div>
        )}
      </div>
    </aside>
  );
};
