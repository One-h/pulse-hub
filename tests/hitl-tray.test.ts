import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HitlTray } from '../src/components/HitlTray';
import {
  applyPreviewAskSubmission,
  applyPreviewDismissPresent,
  buildAskSubmissionPayload,
  buildInitialFormDraft,
  detectNewAttentionCard,
  EMPTY_HITL_SNAPSHOT,
  getSourceAgentMeta,
  resolveEffectiveAskOptions,
  validateAndNormalizeFormDraft,
} from '../src/components/hitlHelpers';
import type { HitlAskCard } from '../src/generated/protocol';
import { I18nProvider } from '../src/i18n';
import { buildSampleHitlSnapshot } from './helpers/hitlSampleSnapshot';

describe('L1: HITL Helpers, Validation & Multi-Agent State Transitions', () => {
  it('maps external agent identifiers and defaults confirm options cleanly', () => {
    expect(getSourceAgentMeta('claude-code')).toEqual({ label: 'Claude Code', key: 'claude' });
    expect(getSourceAgentMeta('codex')).toEqual({ label: 'Codex', key: 'codex' });
    expect(getSourceAgentMeta('agy')).toEqual({ label: 'AGY', key: 'agy' });
    expect(getSourceAgentMeta('opencode')).toEqual({ label: 'OpenCode', key: 'opencode' });
    expect(getSourceAgentMeta('custom-bot')).toEqual({ label: 'custom-bot', key: 'default' });

    const confirmOpts = resolveEffectiveAskOptions({
      kind: 'confirm',
      options: [],
      fields: [],
      allowComment: false,
    });
    expect(confirmOpts.map((o) => [o.id, o.tone])).toEqual([
      ['confirm', 'primary'],
      ['cancel', 'danger'],
    ]);
  });

  it('validates and normalizes form fields across text, select, boolean, and number', () => {
    const snap = buildSampleHitlSnapshot();
    const formCard = snap.pendingAsks[1];
    const draft = buildInitialFormDraft(formCard.response.fields);
    expect(draft).toEqual({
      env: 'staging',
      trafficPct: 20,
      notifySlack: true,
      tag: 'v2.14.0-rc1',
    });

    const invalid = validateAndNormalizeFormDraft(formCard.response.fields, {
      ...draft,
      trafficPct: '2',
      tag: '   ',
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.errors.trafficPct).toContain('5');
      expect(invalid.errors.tag).toBeDefined();
    }

    const valid = validateAndNormalizeFormDraft(formCard.response.fields, {
      env: 'prod',
      trafficPct: '35',
      notifySlack: false,
      tag: 'rel-58',
    });
    expect(valid).toEqual({
      ok: true,
      values: {
        env: 'prod',
        trafficPct: 35,
        notifySlack: false,
        tag: 'rel-58',
      },
    });
  });

  it('detects only newly introduced attention cards and updates preview counts cleanly', () => {
    const snap = buildSampleHitlSnapshot();
    expect(detectNewAttentionCard(EMPTY_HITL_SNAPSHOT, snap)).toBe(true);
    expect(detectNewAttentionCard(snap, snap)).toBe(false);

    const afterChoice = applyPreviewAskSubmission(
      snap,
      buildAskSubmissionPayload('ask-choice-1', 'answered', {
        choice: 'approve',
        comment: 'ship it',
      }),
    );
    expect(afterChoice.pendingAskCount).toBe(1);
    expect(afterChoice.hasAttention).toBe(false);
    expect(afterChoice.totalCount).toBe(2);

    const afterDismissPresent = applyPreviewDismissPresent(afterChoice, 'opencode-build-1');
    expect(afterDismissPresent.ephemeralCards).toHaveLength(0);
    expect(afterDismissPresent.totalCount).toBe(1);
  });
});

describe('L1/L2: HitlTray Rendering, SchemaCard Reuse & XSS Blocking', () => {
  it('renders multi-agent queue, choice/form controls, and Rich Blocks inside HitlTray', () => {
    const snap = buildSampleHitlSnapshot();
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(HitlTray, {
          open: true,
          snapshot: snap,
          busyId: null,
          onSubmitAsk: () => {},
          onDismissPresent: () => {},
          onClose: () => {},
        }),
      ),
    );

    expect(html).toContain('交互收件箱');
    expect(html).toContain('待处理 2 · 临时卡片 1');
    expect(html).toContain('Claude Code');
    expect(html).toContain('Codex');
    expect(html).toContain('OpenCode');
    expect(html).toContain('schema-kpi-value');
    expect(html).toContain('schema-table');
    expect(html).toContain('schema-progress-track');
    expect(html).toContain('schema-log-stream');
    expect(html).toContain('Approve');
    expect(html).toContain('Dry Run First');
    expect(html).toContain('Start Rollout');
  });

  it('does not render Push/Pull waiting placeholder for plain confirm prompts and blocks XSS in Rich Blocks', () => {
    const unsafeAsk: HitlAskCard = {
      requestId: 'ask-xss',
      title: 'Verify plain confirm + XSS sanitization',
      sourceAgent: 'agy',
      urgency: 'normal',
      timeoutSec: 60,
      body: {
        overrideBg: 'red; background-image: url(https://evil.example)',
        blocks: [
          {
            type: 'markdown',
            content: '<script>alert(1)</script> [click](javascript:alert(2))',
          },
          {
            type: 'image',
            src: 'data:image/svg+xml,<svg onload=alert(3)>',
          },
        ],
      },
      response: {
        kind: 'confirm',
        options: [],
        fields: [],
        allowComment: false,
      },
      createdAt: 1000,
      expiresAt: 61000,
    };
    const plainAsk: HitlAskCard = {
      ...unsafeAsk,
      requestId: 'ask-plain',
      body: { subtitle: 'Simple confirmation without blocks' },
    };

    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(HitlTray, {
          open: true,
          snapshot: {
            pendingAsks: [unsafeAsk, plainAsk],
            ephemeralCards: [],
            pendingAskCount: 2,
            totalCount: 2,
            hasAttention: false,
          },
          busyId: null,
          onSubmitAsk: () => {},
          onDismissPresent: () => {},
          onClose: () => {},
        }),
      ),
    );

    expect(html).not.toContain('Waiting for Push / Pull events…');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('javascript:alert');
    expect(html).not.toContain('https://evil.example');
    expect(html).toContain('已拦截图片');
    expect(html).toContain('Simple confirmation without blocks');

    const enHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(HitlTray, {
          open: true,
          snapshot: {
            pendingAsks: [unsafeAsk, plainAsk],
            ephemeralCards: [],
            pendingAskCount: 2,
            totalCount: 2,
            hasAttention: false,
          },
          busyId: null,
          onSubmitAsk: () => {},
          onDismissPresent: () => {},
          onClose: () => {},
        }),
      ),
    );
    expect(enHtml).toContain('HITL Inbox');
    expect(enHtml).toContain('Image blocked');
    expect(enHtml).not.toMatch(/[\u4e00-\u9fff]/);
  });
});
