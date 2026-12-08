import { describe, expect, it } from 'vitest';
import {
  applyPreviewArtifactLiveActivation,
  applyPreviewArtifactLivePause,
  describeArtifactLiveProposal,
} from '../src/canvas-runtime/artifactDeliverables';
import type {
  ArtifactLiveProposal,
  SharedResolverSummary,
  WidgetPackage,
} from '../src/generated/protocol';

const WORKSPACE_SHARED: SharedResolverSummary[] = [
  {
    spec: {
      id: 'corp_sso',
      name: 'Internal Ops Sign-In',
      description: 'Shared corporate portal session',
      steps: [
        {
          id: 'login',
          type: 'http',
          url: 'https://auth.internal.local/token',
          method: 'POST',
          extract: [{ name: 'accessToken', from: 'json', path: 'access_token', sensitive: true }],
        },
      ],
      cacheTtlSec: 300,
      allowedTargetHosts: ['api.internal.local', 'metrics.internal.local'],
      permissions: { network: ['auth.internal.local'], commands: [], resolvers: [] },
    },
    status: {
      cached: true,
      consecutiveFailures: 0,
      circuitOpen: false,
      lastError: null,
      cachedExpiresInSec: 240,
    },
    hasSensitiveVars: true,
    exportedVarNames: ['accessToken'],
    referencedWidgetIds: ['com.pulsehub.card-a'],
    referencedWidgetCount: 1,
  },
];

const PROPOSAL_WITH_SHARED: ArtifactLiveProposal = {
  summary: 'Poll production service metrics using shared sign-in.',
  permissions: {
    network: ['metrics.internal.local'],
    commands: [],
    resolvers: ['corp_sso'],
  },
  sources: [
    {
      id: 'metrics-poll',
      type: 'http_poll',
      url: 'https://metrics.internal.local/v1/query',
      method: 'POST',
      contentType: 'json',
      headers: { Authorization: 'Bearer {{shared:corp_sso.accessToken}}' },
      body: { window: '15m' },
      invalidateOn: [{ resolverId: 'shared:corp_sso', statuses: [401] }],
      intervalSec: 30,
      topic: 'ops.metrics',
    },
  ],
};

describe('L1: Shared Resolvers approval summary and preview lifecycle (Issue #300)', () => {
  it('describes shared resolver reuse with friendly name and allowed target hosts without jargon', () => {
    const enSummary = describeArtifactLiveProposal(PROPOSAL_WITH_SHARED, 'en-US', WORKSPACE_SHARED);
    expect(enSummary.sharedResolvers).toHaveLength(1);
    expect(enSummary.sharedResolvers[0]).toMatchObject({
      id: 'corp_sso',
      name: 'Internal Ops Sign-In',
      allowedTargetHosts: ['api.internal.local', 'metrics.internal.local'],
      hasSensitiveVars: true,
      missing: false,
    });
    expect(enSummary.sharedResolvers[0].text).toContain('Internal Ops Sign-In');
    expect(enSummary.sharedResolvers[0].text).toContain('api.internal.local');
    expect(enSummary.sharedResolvers[0].text).not.toContain('allowedTargetHosts');
    expect(enSummary.sharedResolvers[0].text).not.toContain('permissions.resolvers');
    expect(enSummary.sharedResolvers[0].devMeta).toContain('permissions.resolvers: corp_sso');
    expect(enSummary.permissions.isZeroPermission).toBe(false);
    expect(enSummary.permissions.resolvers).toEqual(['corp_sso']);

    const zhSummary = describeArtifactLiveProposal(PROPOSAL_WITH_SHARED, 'zh-CN', WORKSPACE_SHARED);
    expect(zhSummary.sharedResolvers[0].text).toContain('Internal Ops Sign-In');
    expect(zhSummary.sharedResolvers[0].text).toContain('仅限用于');
    expect(zhSummary.sharedResolvers[0].text).toContain('metrics.internal.local');
  });

  it('marks unconfigured shared resolvers as missing and preserves permissions.resolvers across preview activate/pause', () => {
    const missingSummary = describeArtifactLiveProposal(PROPOSAL_WITH_SHARED, 'en-US', []);
    expect(missingSummary.sharedResolvers[0].missing).toBe(true);
    expect(missingSummary.permissions.isZeroPermission).toBe(false);

    const pkg: WidgetPackage = {
      manifest: {
        schemaVersion: '1.0',
        id: 'com.pulsehub.artifact.shared-card',
        name: 'Shared Metrics Card',
        version: '0.1.0',
        author: 'acp:canvas_deliver',
        renderer: 'schema',
        defaultSize: { w: 420, h: 240 },
        topics: [],
        sources: [],
        resolvers: [],
        permissions: { network: [], commands: [], resolvers: [] },
        configSchema: {},
        actions: [],
        artifact: {
          kind: 'rich',
          artifactId: 'shared-card',
          version: 1,
          liveStatus: 'pending_approval',
          liveProposal: PROPOSAL_WITH_SHARED,
        },
      },
      logicJs: 'export function onEvent(_e, s) { return s; }',
      viewJs: 'export function render() { return false; }',
      viewHtml: null,
    };

    const active = applyPreviewArtifactLiveActivation(pkg);
    expect(active.manifest.permissions.resolvers).toEqual(['corp_sso']);

    const paused = applyPreviewArtifactLivePause(active);
    expect(paused.manifest.permissions.resolvers).toEqual([]);
  });
});
