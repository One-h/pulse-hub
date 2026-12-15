import React, { useMemo } from 'react';
import type { RichTimelineBlock, RichTimelineItemStatus, RichTone } from '@contracts';
import { useI18n } from '@shared/i18n';
import { timelineStatusDefaultTone } from '../schemaBlocks';
import '../schema-rich-blocks-viz.css';

const TimelineStatusIcon: React.FC<{ status: RichTimelineItemStatus }> = ({ status }) => {
  if (status === 'done') {
    return (
      <svg viewBox="0 0 12 12" className="schema-timeline-icon" aria-hidden="true">
        <polyline points="2.4,6.3 5.0,8.9 9.6,3.4" />
      </svg>
    );
  }
  if (status === 'warning') {
    return (
      <svg viewBox="0 0 12 12" className="schema-timeline-icon" aria-hidden="true">
        <line x1="6" y1="3" x2="6" y2="6.8" />
        <circle cx="6" cy="9" r="0.7" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  if (status === 'error') {
    return (
      <svg viewBox="0 0 12 12" className="schema-timeline-icon" aria-hidden="true">
        <line x1="3.4" y1="3.4" x2="8.6" y2="8.6" />
        <line x1="8.6" y1="3.4" x2="3.4" y2="8.6" />
      </svg>
    );
  }
  if (status === 'active') {
    return <span className="schema-timeline-active-core" aria-hidden="true" />;
  }
  return <span className="schema-timeline-pending-core" aria-hidden="true" />;
};

export const TimelineBlockView: React.FC<{ block: RichTimelineBlock }> = ({ block }) => {
  const { t } = useI18n();
  const label = block.label?.trim() || undefined;
  const compact = block.compact === true;
  const items = useMemo(() => {
    return (block.items ?? [])
      .filter((entry) => entry && typeof entry.title === 'string' && entry.title.trim().length > 0)
      .map((entry) => {
        const status: RichTimelineItemStatus = entry.status ?? 'pending';
        const tone: RichTone = entry.tone ?? timelineStatusDefaultTone(status);
        return {
          id: entry.id?.trim() || undefined,
          title: entry.title.trim(),
          detail: entry.detail?.trim() || undefined,
          time: entry.time?.trim() || undefined,
          badge: entry.badge?.trim() || undefined,
          status,
          tone,
        };
      });
  }, [block.items]);

  if (items.length === 0) {
    return (
      <div className="schema-timeline-block" data-testid="schema-timeline">
        {label && <div className="schema-block-caption">{label}</div>}
        <div className="schema-empty">{t.cards.timelineEmpty}</div>
      </div>
    );
  }

  return (
    <div
      className={`schema-timeline-block ${compact ? 'is-compact' : ''}`}
      data-testid="schema-timeline"
      data-compact={compact ? 'true' : 'false'}
    >
      {label && <div className="schema-block-caption">{label}</div>}
      <ol className="schema-timeline-list" aria-label={label ?? 'Timeline'}>
        {items.map((item, idx) => {
          const isLast = idx === items.length - 1;
          const statusLabel = t.cards.timelineStatusLabels[item.status];

          return (
            <li
              key={item.id ?? `${item.title}-${idx}`}
              className={`schema-timeline-item is-${item.status}`}
              data-testid="schema-timeline-item"
              data-status={item.status}
            >
              <div className="schema-timeline-rail" aria-hidden="true">
                <span
                  className={`schema-timeline-dot is-${item.status}`}
                  title={statusLabel}
                >
                  <TimelineStatusIcon status={item.status} />
                </span>
                {!isLast && (
                  <span
                    className={`schema-timeline-connector ${item.status === 'done' ? 'is-done' : ''}`}
                  />
                )}
              </div>

              <div className="schema-timeline-content">
                <div className="schema-timeline-head">
                  <div className="schema-timeline-title-wrap">
                    <span className="schema-timeline-title" title={item.title}>
                      {item.title}
                    </span>
                    {item.badge && (
                      <span className={`schema-timeline-badge schema-tone-${item.tone}`}>
                        {item.badge}
                      </span>
                    )}
                  </div>
                  {item.time && <span className="schema-timeline-time">{item.time}</span>}
                </div>
                {item.detail && <div className="schema-timeline-detail">{item.detail}</div>}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
};
