import React from 'react';

interface MetricRow {
  label: string;
  value: string;
}

interface SchemaCardProps {
  title: string;
  state: Record<string, unknown>;
}

export const SchemaCard: React.FC<SchemaCardProps> = ({ title, state }) => {
  const displayTitle = typeof state.title === 'string' ? state.title : title;
  const badge = typeof state.badge === 'string' ? state.badge : 'ready';
  const rawMetrics = Array.isArray(state.metrics) ? (state.metrics as MetricRow[]) : [];

  return (
    <div className="schema-card">
      <div className="schema-card-header">
        <span className="schema-card-title">{displayTitle}</span>
        <span className="schema-card-badge">{badge}</span>
      </div>
      <div className="schema-card-body">
        {rawMetrics.length > 0 ? (
          rawMetrics.map((m, idx) => (
            <div key={`${m.label}-${idx}`} className="schema-metric-row">
              <span className="schema-metric-label">{m.label}</span>
              <span className="schema-metric-value">{m.value}</span>
            </div>
          ))
        ) : (
          <div className="schema-empty">Waiting for Push / Pull events…</div>
        )}
      </div>
    </div>
  );
};
