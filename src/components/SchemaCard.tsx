import React from 'react';

export type SchemaTone = 'success' | 'warning' | 'danger' | 'accent' | 'muted';

interface MetricRow {
  label: string;
  value: string;
  tone?: string;
}

interface FeedItem {
  title: string;
  detail?: string;
  level?: string;
  time?: string;
}

interface SchemaCardProps {
  title: string;
  state: Record<string, unknown>;
}

type CssVarStyle = React.CSSProperties & Record<`--${string}`, string>;

function normalizeTone(raw: unknown, fallback: SchemaTone = 'success'): SchemaTone {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'danger' || s === 'error' || s === 'critical' || s === 'failed' || s === 'alert') {
    return 'danger';
  }
  if (s === 'warning' || s === 'warn' || s === 'degraded' || s.includes('dirty')) {
    return 'warning';
  }
  if (s === 'accent' || s === 'info' || s === 'untracked') {
    return 'accent';
  }
  if (s === 'muted' || s === 'no-repo' || s === 'offline' || s === 'idle') {
    return 'muted';
  }
  if (s === 'success' || s === 'ok' || s === 'healthy' || s === 'clean' || s === 'passed') {
    return 'success';
  }
  return fallback;
}

function pickOverrideColor(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export const SchemaCard: React.FC<SchemaCardProps> = ({ title, state }) => {
  const displayTitle = typeof state.title === 'string' ? state.title : title;
  const subtitle = typeof state.subtitle === 'string' ? state.subtitle : null;
  const badge = typeof state.badge === 'string' ? state.badge : 'ready';
  const badgeTone = normalizeTone(state.badgeTone ?? badge, 'muted');
  const footer = typeof state.footer === 'string' ? state.footer : null;

  const rawMetrics = Array.isArray(state.metrics)
    ? state.metrics.filter(
        (m): m is MetricRow =>
          Boolean(m) &&
          typeof m === 'object' &&
          typeof (m as MetricRow).label === 'string' &&
          typeof (m as MetricRow).value === 'string',
      )
    : [];

  const rawItems = Array.isArray(state.items)
    ? state.items.filter(
        (item): item is FeedItem =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as FeedItem).title === 'string',
      )
    : [];

  const overrideBg = pickOverrideColor(state.overrideBg);
  const overrideAccent = pickOverrideColor(state.overrideAccent);
  const overrideBorder = pickOverrideColor(state.overrideBorder);
  const overrideText = pickOverrideColor(state.overrideText);

  const styleVars: CssVarStyle = {};
  if (overrideBg) styleVars['--ph-card-bg'] = overrideBg;
  if (overrideAccent) styleVars['--ph-card-accent'] = overrideAccent;
  if (overrideBorder) styleVars['--ph-card-border'] = overrideBorder;
  if (overrideText) styleVars['--ph-card-text'] = overrideText;

  return (
    <div className="schema-card" style={styleVars}>
      <div className="schema-card-header">
        <div className="schema-card-heading">
          <span className="schema-card-title">{displayTitle}</span>
          {subtitle && <span className="schema-card-subtitle">{subtitle}</span>}
        </div>
        <span className={`schema-card-badge schema-tone-${badgeTone}`}>{badge}</span>
      </div>

      <div className="schema-card-body">
        {rawMetrics.length === 0 && rawItems.length === 0 ? (
          <div className="schema-empty">Waiting for Push / Pull events…</div>
        ) : (
          <>
            {rawMetrics.map((m, idx) => {
              const valTone = m.tone ? normalizeTone(m.tone, 'accent') : null;
              return (
                <div key={`${m.label}-${idx}`} className="schema-metric-row">
                  <span className="schema-metric-label">{m.label}</span>
                  <span
                    className={`schema-metric-value ${valTone ? `schema-value-${valTone}` : ''}`}
                  >
                    {m.value}
                  </span>
                </div>
              );
            })}

            {rawItems.length > 0 && (
              <div className="schema-feed-list">
                {rawItems.map((item, idx) => {
                  const level = normalizeTone(item.level ?? 'accent', 'accent');
                  return (
                    <div key={`${item.title}-${idx}`} className="schema-feed-item">
                      <span className={`schema-feed-dot schema-dot-${level}`} />
                      <span className="schema-feed-title" title={item.title}>
                        {item.title}
                      </span>
                      {(item.detail || item.time) && (
                        <span className="schema-feed-meta">
                          {item.detail}
                          {item.detail && item.time ? ' · ' : ''}
                          {item.time}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>

      {footer && <div className="schema-card-footer">{footer}</div>}
    </div>
  );
};
