import type { HitlAskCard, HitlInboxSnapshot, HitlPresentCard } from '../../src/generated/protocol';

export function buildSampleHitlSnapshot(): HitlInboxSnapshot {
  const now = 1765000000000;
  const choiceAsk: HitlAskCard = {
    requestId: 'ask-choice-1',
    title: 'Confirm production replica failover',
    sourceAgent: 'claude-code',
    urgency: 'attention',
    timeoutSec: 300,
    body: {
      subtitle: 'us-west-2 primary maintenance window',
      blocks: [
        {
          type: 'row',
          children: [
            { type: 'kpi', label: 'Replication Lag', value: 12, unit: 'ms', tone: 'success' },
            { type: 'kpi', label: 'Active Queries', value: 48, tone: 'accent' },
          ],
        },
        {
          type: 'markdown',
          content: 'Promote **replica-02** to primary before draining `db-primary-01`.',
        },
      ],
    },
    response: {
      kind: 'choice',
      options: [
        { id: 'approve', label: 'Approve', tone: 'primary' },
        { id: 'dry_run', label: 'Dry Run First', tone: 'default' },
        { id: 'reject', label: 'Cancel', tone: 'danger' },
      ],
      fields: [],
      allowComment: true,
    },
    createdAt: now,
    expiresAt: now + 300_000,
  };

  const formAsk: HitlAskCard = {
    requestId: 'ask-form-2',
    title: 'Canary rollout parameters',
    sourceAgent: 'codex',
    urgency: 'normal',
    timeoutSec: 180,
    body: {
      blocks: [
        {
          type: 'table',
          columns: [
            { key: 'svc', label: 'Service' },
            { key: 'ver', label: 'Target', align: 'right' },
          ],
          rows: [{ svc: 'api-gateway', ver: 'v2.14.0' }],
          compact: true,
        },
      ],
    },
    response: {
      kind: 'form',
      options: [],
      fields: [
        {
          id: 'env',
          label: 'Target Environment',
          type: 'select',
          required: true,
          options: [
            { value: 'staging', label: 'Staging' },
            { value: 'prod', label: 'Production' },
          ],
          defaultValue: 'staging',
        },
        {
          id: 'trafficPct',
          label: 'Canary Traffic %',
          type: 'number',
          required: true,
          min: 5,
          max: 100,
          defaultValue: 20,
        },
        {
          id: 'notifySlack',
          label: 'Notify #ops-releases',
          type: 'boolean',
          defaultValue: true,
        },
        {
          id: 'tag',
          label: 'Release Tag',
          type: 'text',
          required: true,
          placeholder: 'e.g. v2.14.0-rc1',
          defaultValue: 'v2.14.0-rc1',
        },
      ],
      allowComment: true,
      submitLabel: 'Start Rollout',
    },
    createdAt: now + 1000,
    expiresAt: now + 181_000,
  };

  const runningPresent: HitlPresentCard = {
    cardId: 'opencode-build-1',
    title: 'Workspace Test Suite',
    sourceAgent: 'opencode',
    status: 'running',
    urgency: 'normal',
    dismissible: true,
    body: {
      blocks: [
        {
          type: 'progress',
          label: 'Integration Checks',
          value: 72,
          max: 100,
          detail: '18 / 25 suites',
        },
        {
          type: 'log',
          entries: [{ time: '19:20:01', level: 'info', message: 'cargo test -p core-protocol passed' }],
        },
      ],
    },
    createdAt: now,
    updatedAt: now + 2000,
  };

  return {
    pendingAsks: [choiceAsk, formAsk],
    ephemeralCards: [runningPresent],
    pendingAskCount: 2,
    totalCount: 3,
    hasAttention: true,
  };
}
