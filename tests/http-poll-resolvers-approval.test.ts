import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  applyPreviewArtifactLiveActivation,
  applyPreviewArtifactLivePause,
  applyPreviewArtifactPromote,
  describeArtifactLiveProposal,
} from '../src/canvas-runtime/artifactDeliverables';
import { ArtifactLiveApprovalModal } from '../src/components/ArtifactLiveApprovalModal';
import type { ArtifactLiveProposal } from '@contracts';
import type { WidgetBundleDto } from '../src/canvas-runtime/canvasSync';
import { I18nProvider } from '../src/i18n';
import { DeveloperModeContext } from '../src/theme/developerMode';

const CJK_RE = /[\u4e00-\u9fff]/;

const BANNED_DEFAULT_JARGON = [
  'http_poll',
  'local_command',
  'contentType',
  'invalidateOn',
  'Event Bus',
  'core-bus',
  'AES-256-GCM',
  'SQLite',
  '0 FPS',
  'com.pulsehub.',
  '{{resolver:',
  '{{secret:',
];

const RESOLVER_AND_POST_PROPOSAL: ArtifactLiveProposal = {
  summary: 'Exchange temporary session credentials and query service metrics every 30s.',
  permissions: {
    network: ['auth.internal.local', 'api.internal.local'],
    commands: ['gh'],
  },
  resolvers: [
    {
      id: 'portal_session',
      label: 'Portal Session',
      steps: [
        {
          id: 'csrf',
          type: 'http',
          url: 'https://auth.internal.local/session/init',
          method: 'GET',
          extract: [
            { name: 'csrf', from: 'header', path: 'x-csrf-token', sensitive: true },
            { name: 'cookie', from: 'cookie', sensitive: true },
          ],
        },
        {
          id: 'exchange',
          type: 'http',
          url: 'https://auth.internal.local/session/login',
          method: 'POST',
          contentType: 'form',
          headers: {
            'X-CSRF-Token': '{{step.csrf.csrf}}',
            Cookie: '{{step.csrf.cookie}}',
          },
          body: { password: '{{secret:portal_pwd}}' },
          extract: [{ name: 'token', from: 'json', path: 'access_token', sensitive: true }],
        },
      ],
      cacheTtlSec: 300,
    },
    {
      id: 'cli_meta',
      steps: [
        {
          id: 'gh_tok',
          type: 'local_command',
          command: 'gh',
          args: ['auth', 'status'],
          extract: [{ name: 'account', from: 'stdout', sensitive: false }],
        },
      ],
    },
  ],
  sources: [
    {
      id: 'metrics-query',
      type: 'http_poll',
      url: 'https://api.internal.local/v1/metrics/query',
      method: 'POST',
      contentType: 'json',
      headers: { Authorization: 'Bearer {{resolver:portal_session.token}}' },
      body: { window: '15m' },
      invalidateOn: [{ resolverId: 'portal_session', statuses: [401] }],
      intervalSec: 30,
      topic: 'ops.metrics',
    },
    {
      id: 'health-check',
      type: 'http_poll',
      url: 'https://api.internal.local/health',
      method: 'GET',
      intervalSec: 60,
      topic: 'ops.health',
    },
  ],
};

function makeBundle(proposal: ArtifactLiveProposal = RESOLVER_AND_POST_PROPOSAL): WidgetBundleDto {
  return {
    package: {
      manifest: {
        schemaVersion: '1.0',
        id: 'com.pulsehub.artifact.ops-metrics',
        name: 'Ops Metrics',
        version: '0.1.0',
        author: 'acp:canvas_deliver',
        renderer: 'schema',
        defaultSize: { w: 420, h: 240 },
        topics: [],
        sources: [],
        resolvers: [],
        permissions: { network: [], commands: [] },
        configSchema: {},
        actions: [],
        allowAiRead: true,
        artifact: {
          kind: 'rich',
          sourceSessionId: 'acp-ops',
          artifactId: 'ops-metrics',
          version: 1,
          liveStatus: 'pending_approval',
          liveProposal: proposal,
        },
      },
      logicJs: 'export function onEvent(_e, s) { return s; }',
      viewJs: 'export function render() { return false; }',
      viewHtml: null,
    },
    state: {
      widgetId: 'com.pulsehub.artifact.ops-metrics',
      state: { title: 'Ops Metrics', blocks: [] },
      updatedAt: 1000,
    },
    layout: null,
    config: null,
    allowAiRead: true,
  };
}

describe('L1: Non-GET http_poll and resolvers Approval Modal & Preview State (Issue #299)', () => {
  it('describes non-GET http_poll methods, target hosts, and resolver steps cleanly in zh-CN and en-US', () => {
    const zh = describeArtifactLiveProposal(RESOLVER_AND_POST_PROPOSAL, 'zh-CN');
    expect(zh.resolvers).toHaveLength(2);
    expect(zh.resolvers[0]?.title).toBe('Portal Session');
    expect(zh.resolvers[0]?.hasSensitiveExtract).toBe(true);
    expect(zh.resolvers[0]?.steps).toHaveLength(2);
    expect(zh.resolvers[0]?.steps[0]?.method).toBe('GET');
    expect(zh.resolvers[0]?.steps[1]?.method).toBe('POST');
    expect(zh.resolvers[0]?.steps[1]?.text).toContain('auth.internal.local');
    expect(zh.resolvers[0]?.steps[1]?.text).toContain('POST');
    expect(zh.resolvers[1]?.steps[0]?.kind).toBe('command');
    expect(zh.resolvers[1]?.steps[0]?.text).toContain('gh');
    expect(zh.resolvers[1]?.hasSensitiveExtract).toBe(false);

    expect(zh.sources).toHaveLength(2);
    expect(zh.sources[0]?.isNonGet).toBe(true);
    expect(zh.sources[0]?.httpMethod).toBe('POST');
    expect(zh.sources[0]?.httpHost).toBe('api.internal.local');
    expect(zh.sources[0]?.text).toContain('POST');
    expect(zh.sources[0]?.text).toContain('api.internal.local');
    expect(zh.sources[1]?.isNonGet).toBe(false);

    const en = describeArtifactLiveProposal(RESOLVER_AND_POST_PROPOSAL, 'en-US');
    const enVisibleText = [
      ...en.resolvers.flatMap((r) => [r.title, ...r.steps.map((s) => s.text)]),
      ...en.sources.map((s) => s.text),
      ...en.permissions.lines,
    ].join(' ');
    expect(CJK_RE.test(enVisibleText)).toBe(false);
    expect(en.sources[0]?.text).toContain('POST');
    expect(en.sources[0]?.text).toContain('api.internal.local');

    for (const term of BANNED_DEFAULT_JARGON) {
      expect(enVisibleText).not.toContain(term);
    }
  });

  it('renders ArtifactLiveApprovalModal with non-GET method pill and resolvers section while gating technical jargon to developer mode', () => {
    const bundle = makeBundle();

    const renderModal = (locale: 'zh-CN' | 'en-US', devMode: boolean) =>
      renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          {
            localePreference: locale,
            resolvedLocale: locale,
            onChangeLocalePreference: vi.fn(),
          },
          React.createElement(
            DeveloperModeContext.Provider,
            { value: devMode },
            React.createElement(ArtifactLiveApprovalModal, {
              bundle,
              busy: false,
              developerMode: devMode,
              onConfirm: vi.fn(),
              onCancel: vi.fn(),
            }),
          ),
        ),
      );

    for (const locale of ['zh-CN', 'en-US'] as const) {
      const html = renderModal(locale, false);
      expect(html).toContain('data-testid="artifact-live-approval-resolvers"');
      expect(html).toContain('data-testid="artifact-live-approval-resolver-sensitive-note"');
      expect(html).toContain('data-testid="artifact-live-approval-http-method"');
      expect(html).toContain('data-http-method="POST"');
      expect(html).toContain('auth.internal.local');
      expect(html).toContain('api.internal.local');

      // Default mode text outside collapsed <details> must contain zero banned jargon
      const beforeDetailsVisible = (html.split('<details')[0] ?? '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ');
      for (const term of BANNED_DEFAULT_JARGON) {
        expect(beforeDetailsVisible).not.toContain(term);
      }
      if (locale === 'en-US') {
        expect(CJK_RE.test(html)).toBe(false);
      }
    }

    const devHtml = renderModal('zh-CN', true);
    expect(devHtml).toContain('open=""');
    expect(devHtml).toContain('resolver:portal_session.exchange');
    expect(devHtml).toContain('http_poll');
    expect(devHtml).toContain('contentType=json');
    expect(devHtml).toContain('invalidateOn=[portal_session]');
  });

  it('propagates and clears manifest.resolvers across preview activate, pause, and promote', () => {
    const pkg = makeBundle().package;
    const activated = applyPreviewArtifactLiveActivation(pkg);
    expect(activated.manifest.resolvers).toHaveLength(2);
    expect(activated.manifest.sources?.[0]?.method).toBe('POST');

    const paused = applyPreviewArtifactLivePause(activated);
    expect(paused.manifest.resolvers).toEqual([]);
    expect(paused.manifest.sources).toEqual([]);

    const promotedActive = applyPreviewArtifactPromote(activated);
    expect(promotedActive.manifest.artifact).toBeNull();
    expect(promotedActive.manifest.resolvers).toHaveLength(2);

    const promotedPending = applyPreviewArtifactPromote(pkg);
    expect(promotedPending.manifest.artifact).toBeNull();
    expect(promotedPending.manifest.resolvers).toEqual([]);
  });
});
