import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ARTIFACT_FRAME_EXTENSION_ID } from '@features/artifacts/frame/artifactFrameExtension';
import {
  applyPreviewArtifactLiveActivation,
  applyPreviewArtifactLivePause,
  applyPreviewArtifactPromote,
  describeArtifactLiveProposal,
  formatArtifactLiveStatusLabel,
  getArtifactLiveStatus,
  hasArtifactLiveProposal,
} from '@features/artifacts/model/artifactDeliverables';
import { ArtifactLiveApprovalModal } from '@features/artifacts';
import { WidgetCardFrame } from '../src/features/widgets/frame/WidgetCardFrame';
import { registerWorkspaceExtensions } from '../src/app/workspace/registerWorkspaceExtensions';

registerWorkspaceExtensions();
import type { ArtifactLiveProposal, CanvasLayoutItem, WidgetBundle } from '@contracts';
import { toPlainRecord } from '@shared/lib/plainRecord';
import { I18nProvider } from '@shared/i18n';
import { DeveloperModeContext } from '@shared/lib/developerMode';
import { THEMES } from '@shared/theme/tokens';

const BANNED_DEFAULT_JARGON = [
  'local_command',
  'http_poll',
  'bus_publish',
  'Event Bus',
  'canvas-worker',
  'html-sandbox',
  'SchemaCard',
  'com.pulsehub.',
  '--ph-',
  '0 FPS',
  'AES-256-GCM',
];

const CJK_RE = /[\u4e00-\u9fff]/;

const SAMPLE_PR_PROPOSAL: ArtifactLiveProposal = {
  summary: 'Track CI checks and review status automatically.',
  permissions: {
    commands: ['gh'],
    network: ['api.github.com'],
  },
  sources: [
    {
      id: 'pr-ci',
      type: 'local_command',
      command: 'gh',
      args: ['pr', 'view', '185', '--json', 'statusCheckRollup,reviewDecision'],
      intervalSec: 60,
      topic: 'artifact.pr185.live',
    },
    {
      id: 'api-check',
      type: 'http_poll',
      url: 'https://api.github.com/repos/One-h/pulse-hub/pulls/185',
      method: 'GET',
      intervalSec: 30,
      topic: 'artifact.pr185.api',
    },
  ],
  actions: [
    {
      id: 'rerun-ci',
      label: 'Re-run Checks',
      kind: 'bus_publish',
      topic: 'artifact.pr185.rerun',
      requiresConfirm: true,
    },
  ],
};

function makeArtifactBundle(
  liveStatus: 'static' | 'pending_approval' | 'active',
  liveProposal: ArtifactLiveProposal | null = SAMPLE_PR_PROPOSAL,
): WidgetBundle & { layout: CanvasLayoutItem } {
  const isActive = liveStatus === 'active';
  return {
    package: {
      manifest: {
        schemaVersion: '1.0',
        id: 'com.pulsehub.artifact.pr-185',
        name: 'PR #185 Live Monitor',
        version: '0.1.0',
        author: 'acp:canvas_deliver',
        renderer: 'schema',
        defaultSize: { w: 420, h: 280 },
        topics: isActive ? ['artifact.pr185.live', 'artifact.pr185.api'] : [],
        sources: isActive ? (liveProposal?.sources ?? []) : [],
        permissions: isActive
          ? (liveProposal?.permissions ?? { network: [], commands: [] })
          : { network: [], commands: [] },
        configSchema: {},
        actions: isActive ? (liveProposal?.actions ?? []) : [],
        allowAiRead: true,
        artifact: {
          kind: 'pr',
          sourceSessionId: 'acp-worker-1',
          artifactId: 'pr-185',
          version: 1,
          sourceUrl: 'https://github.com/One-h/pulse-hub/pull/185',
          liveProposal,
          liveStatus,
        },
      },
      logicJs: 'export function onEvent(_e, s) { return s; }\nexport function toContext(s) { return s; }',
      viewJs: 'export function render() { return false; }',
      viewHtml: null,
    },
    state: {
      widgetId: 'com.pulsehub.artifact.pr-185',
      state: {
        title: 'PR #185 Live Monitor',
        badge: 'OPEN',
        badgeTone: 'accent',
        blocks: [{ type: 'markdown', content: 'Snapshot content.' }],
      },
      updatedAt: 1000,
    },
    layout: {
      canvasId: 'default',
      widgetId: 'com.pulsehub.artifact.pr-185',
      x: 80,
      y: 100,
      w: 420,
      h: 280,
      visible: true,
      zIndex: 2,
      pinned: false,
    },
    config: null,
    allowAiRead: true,
  };
}

describe('L1: Artifact Live Promotion Helpers, Copy Guidelines, Modal & State Transitions (Issue #185)', () => {
  it('describes live proposals in plain zh-CN and en-US with zero jargon and zero en-US CJK leakage', () => {
    const zh = describeArtifactLiveProposal(SAMPLE_PR_PROPOSAL, 'zh-CN');
    expect(zh.sources).toHaveLength(2);
    expect(zh.sources[0]?.text).toContain('每 60 秒执行命令：gh pr view 185');
    expect(zh.sources[1]?.text).toContain('每 30 秒请求：https://api.github.com/repos/One-h/pulse-hub/pulls/185');
    expect(zh.actions).toHaveLength(1);
    expect(zh.actions[0]?.requiresConfirm).toBe(true);
    expect(zh.permissions.isZeroPermission).toBe(false);
    expect(zh.permissions.lines.join(' ')).toContain('gh');
    expect(zh.permissions.lines.join(' ')).toContain('api.github.com');

    const en = describeArtifactLiveProposal(SAMPLE_PR_PROPOSAL, 'en-US');
    const enCombined = [
      ...en.sources.map((s) => s.text),
      ...en.actions.map((a) => a.label),
      ...en.permissions.lines,
    ].join(' ');
    expect(CJK_RE.test(enCombined)).toBe(false);
    for (const term of BANNED_DEFAULT_JARGON) {
      expect(enCombined).not.toContain(term);
      expect(zh.sources.map((s) => s.text).join(' ')).not.toContain(term);
      expect(zh.permissions.lines.join(' ')).not.toContain(term);
    }

    const pushProposal: ArtifactLiveProposal = {
      sources: [{ id: 'p1', type: 'push', topic: 'jobs.build.progress' }],
    };
    const pushSummary = describeArtifactLiveProposal(pushProposal, 'en-US');
    expect(pushSummary.permissions.isZeroPermission).toBe(true);
    expect(pushSummary.sources[0]?.kind).toBe('push');
    expect(CJK_RE.test(pushSummary.permissions.lines.join(' '))).toBe(false);
  });

  it('renders ArtifactLiveApprovalModal with zero banned jargon in default mode and expands details in developer mode', () => {
    const pendingBundle = makeArtifactBundle('pending_approval');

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
              bundle: pendingBundle,
              busy: false,
              developerMode: devMode,
              onConfirm: vi.fn(),
              onCancel: vi.fn(),
            }),
          ),
        ),
      );

    const zhDefaultHtml = renderModal('zh-CN', false);
    expect(zhDefaultHtml).toContain('data-testid="artifact-live-approval-modal"');
    expect(zhDefaultHtml).toContain('data-testid="artifact-live-approval-confirm"');
    // Visible default text outside collapsed <details> must avoid banned technical jargon
    const beforeDetailsVisibleText = (zhDefaultHtml.split('<details')[0] ?? '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ');
    for (const term of BANNED_DEFAULT_JARGON) {
      expect(beforeDetailsVisibleText).not.toContain(term);
    }

    const enDefaultHtml = renderModal('en-US', false);
    expect(CJK_RE.test(enDefaultHtml)).toBe(false);

    const devHtml = renderModal('zh-CN', true);
    expect(devHtml).toContain('open=""');
    expect(devHtml).toContain('local_command');
  });

  it('renders WidgetCardFrame source bar controls cleanly across static, pending_approval, active, and promoted states', () => {
    const renderCard = (bundle: WidgetBundle & { layout: CanvasLayoutItem }, locale: 'zh-CN' | 'en-US' = 'zh-CN') =>
      renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          {
            localePreference: locale,
            resolvedLocale: locale,
            onChangeLocalePreference: vi.fn(),
          },
          React.createElement(WidgetCardFrame, {
            bundle,
            widgetState: toPlainRecord(bundle.state?.state),
            widgetConfig: null,
            secretKeySet: new Set<string>(),
            tokens: THEMES.obsidian,
            windowHidden: false,
            lowPower: false,
            cardPointerEventsEnabled: true,
            isSelected: false,
            dragPreview: null,
            resizingPreview: null,
            runningActionKey: null,
            lastActionOutcome: null,
            registerFrameRef: vi.fn(),
            onHoverWidget: vi.fn(),
            extensionData: {
              [ARTIFACT_FRAME_EXTENSION_ID]: {
                onRequestActivateArtifactLive: vi.fn(),
                onPauseArtifactLive: vi.fn(),
                onRefreshArtifactLive: vi.fn(),
                onPromoteArtifact: vi.fn(),
              },
            },
            onShiftSelectPointerDown: vi.fn(),
            onDragStart: vi.fn(),
            onResizeStart: vi.fn(),
            onOpenConfig: vi.fn(),
            onTriggerAction: vi.fn(),
            onTriggerActionById: vi.fn(() => ({ ok: true })),
            onSandboxStateUpdate: vi.fn(),
            onRemixWidget: vi.fn(),
            onRemoveFromCanvas: vi.fn(),
            onExportWidget: vi.fn(),
            onDeleteWidget: vi.fn(),
          }),
        ),
      );

    // 1. Pure static artifact (no liveProposal) -> no live buttons
    const pureStatic = renderCard(makeArtifactBundle('static', null));
    expect(pureStatic).toContain('data-artifact-live-status="static"');
    expect(pureStatic).not.toContain('artifact-live-enable-btn');
    expect(pureStatic).not.toContain('artifact-live-status-chip');

    // 2. Pending approval -> restrained enable button, no active chip
    const pending = renderCard(makeArtifactBundle('pending_approval'));
    expect(pending).toContain('data-artifact-live-status="pending_approval"');
    expect(pending).toContain('data-testid="artifact-live-enable-btn"');
    expect(pending).not.toContain('artifact-live-status-chip');

    // 3. Active -> live status chip (resting 0-FPS, data-pulsing="false") + refresh/pause/promote buttons
    const activeBundle = makeArtifactBundle('active');
    expect(formatArtifactLiveStatusLabel(activeBundle.package.manifest, 'zh-CN')).toBe('实时 · 30s');
    expect(formatArtifactLiveStatusLabel(activeBundle.package.manifest, 'en-US')).toBe('Live · 30s');
    const activeHtml = renderCard(activeBundle);
    expect(activeHtml).toContain('data-artifact-live-status="active"');
    expect(activeHtml).toContain('data-testid="artifact-live-status-chip"');
    expect(activeHtml).toContain('data-pulsing="false"');
    expect(activeHtml).toContain('data-testid="artifact-live-refresh-btn"');
    expect(activeHtml).toContain('data-testid="artifact-live-pause-btn"');
    expect(activeHtml).toContain('data-testid="artifact-live-promote-btn"');

    // 4. Promoted -> no artifact source bar
    const promotedPkg = applyPreviewArtifactPromote(activeBundle.package);
    const promotedHtml = renderCard({ ...activeBundle, package: promotedPkg });
    expect(promotedHtml).not.toContain('data-artifact-card="true"');
    expect(promotedHtml).not.toContain('artifact-source-bar');
  });

  it('transitions preview packages safely without silently escalating unapproved proposals on promote', () => {
    const pendingBundle = makeArtifactBundle('pending_approval');
    expect(getArtifactLiveStatus(pendingBundle.package.manifest.artifact)).toBe('pending_approval');
    expect(hasArtifactLiveProposal(pendingBundle.package.manifest.artifact)).toBe(true);

    // Promoting directly from pending_approval MUST NOT grant unapproved permissions
    const promotedUnapproved = applyPreviewArtifactPromote(pendingBundle.package);
    expect(promotedUnapproved.manifest.artifact).toBeNull();
    expect(promotedUnapproved.manifest.permissions?.commands).toEqual([]);
    expect(promotedUnapproved.manifest.permissions?.network).toEqual([]);
    expect(promotedUnapproved.manifest.sources).toEqual([]);

    // Activating grants permissions, sources, topics, and actions
    const activated = applyPreviewArtifactLiveActivation(pendingBundle.package);
    expect(getArtifactLiveStatus(activated.manifest.artifact)).toBe('active');
    expect(activated.manifest.permissions?.commands).toEqual(['gh']);
    expect(activated.manifest.permissions?.network).toEqual(['api.github.com']);
    expect(activated.manifest.sources).toHaveLength(2);
    expect(activated.manifest.actions).toHaveLength(1);

    // Pausing stops sources and clears active permissions while retaining liveProposal
    const paused = applyPreviewArtifactLivePause(activated);
    expect(getArtifactLiveStatus(paused.manifest.artifact)).toBe('static');
    expect(hasArtifactLiveProposal(paused.manifest.artifact)).toBe(true);
    expect(paused.manifest.permissions?.commands).toEqual([]);
    expect(paused.manifest.permissions?.network).toEqual([]);
    expect(paused.manifest.sources).toEqual([]);

    // Promoting from active preserves all authorized sources, permissions, and actions
    const promotedActive = applyPreviewArtifactPromote(activated);
    expect(promotedActive.manifest.artifact).toBeNull();
    expect(promotedActive.manifest.permissions?.commands).toEqual(['gh']);
    expect(promotedActive.manifest.permissions?.network).toEqual(['api.github.com']);
    expect(promotedActive.manifest.sources).toHaveLength(2);
    expect(promotedActive.manifest.actions).toHaveLength(1);
  });
});
