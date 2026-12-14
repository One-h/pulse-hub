import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  ACP_COMPOSER_MAX_HEIGHT_PX,
  computeComposerTargetHeightPx,
  shouldStopComposerWheelPropagation,
  shouldSubmitComposerKeyDown,
} from '@features/agent/composer/model/acpComposer';
import { AcpTimelineView } from '@features/agent/timeline/components/AcpTimelineView';
import { createInitialAcpRuntimeState } from '@features/agent/timeline/model/acp-timeline/hydration';
import { reduceAcpEvent } from '@features/agent/timeline/model/acp-timeline/reducer';
import { I18nProvider } from '@shared/i18n';

describe('L1: ACP Multiline Composer Textarea & Keyboard Behavior (Issue #151)', () => {
  it('submits on plain Enter, keeps Shift+Enter for newline, and ignores IME composing Enter', () => {
    // Plain Enter submits
    expect(
      shouldSubmitComposerKeyDown({
        key: 'Enter',
        shiftKey: false,
        keyCode: 13,
        nativeEvent: { isComposing: false, keyCode: 13 },
      }),
    ).toBe(true);

    // Shift+Enter does NOT submit (preserves native textarea newline insertion)
    expect(
      shouldSubmitComposerKeyDown({
        key: 'Enter',
        shiftKey: true,
        keyCode: 13,
        nativeEvent: { isComposing: false, keyCode: 13 },
      }),
    ).toBe(false);

    // IME nativeEvent.isComposing: true does NOT submit
    expect(
      shouldSubmitComposerKeyDown({
        key: 'Enter',
        shiftKey: false,
        keyCode: 13,
        nativeEvent: { isComposing: true, keyCode: 13 },
      }),
    ).toBe(false);

    // IME legacy/WebKit keyCode 229 does NOT submit
    expect(
      shouldSubmitComposerKeyDown({
        key: 'Enter',
        shiftKey: false,
        keyCode: 229,
        nativeEvent: { isComposing: false, keyCode: 229 },
      }),
    ).toBe(false);
    expect(
      shouldSubmitComposerKeyDown({
        key: 'Enter',
        shiftKey: false,
        nativeEvent: { isComposing: false, keyCode: 229 },
      }),
    ).toBe(false);

    // compositionStart active ref blocks submit even if nativeEvent flags lag
    expect(
      shouldSubmitComposerKeyDown(
        {
          key: 'Enter',
          shiftKey: false,
          keyCode: 13,
          nativeEvent: { isComposing: false, keyCode: 13 },
        },
        true,
      ),
    ).toBe(false);

    // Other keys never submit
    expect(shouldSubmitComposerKeyDown({ key: 'a', shiftKey: false })).toBe(false);
    expect(shouldSubmitComposerKeyDown({ key: 'Escape', shiftKey: false })).toBe(false);
  });

  it('auto-sizes textarea height up to mode maxHeight and resets cleanly when draft is empty', () => {
    expect(ACP_COMPOSER_MAX_HEIGHT_PX).toEqual({
      card: 120,
      focus: 180,
      drawer: 180,
    });

    // Empty draft resets inline height so rows={1} restores single-line height
    expect(
      computeComposerTargetHeightPx({
        value: '',
        scrollHeight: 28,
        borderTopPx: 1,
        borderBottomPx: 1,
        maxHeightPx: 120,
      }),
    ).toBe('');

    // Multi-line draft within card limit grows to exact content + border height
    expect(
      computeComposerTargetHeightPx({
        value: 'Line 1\nLine 2\nLine 3',
        scrollHeight: 60,
        borderTopPx: 1,
        borderBottomPx: 1,
        maxHeightPx: ACP_COMPOSER_MAX_HEIGHT_PX.card,
      }),
    ).toBe('62px');

    // Card mode caps height at 120px
    expect(
      computeComposerTargetHeightPx({
        value: 'L1\nL2\nL3\nL4\nL5\nL6\nL7\nL8\nL9',
        scrollHeight: 210,
        borderTopPx: 1,
        borderBottomPx: 1,
        maxHeightPx: ACP_COMPOSER_MAX_HEIGHT_PX.card,
      }),
    ).toBe('120px');

    // Focus and drawer modes allow up to 180px before capping
    expect(
      computeComposerTargetHeightPx({
        value: 'L1\nL2\nL3\nL4\nL5\nL6\nL7\nL8',
        scrollHeight: 152,
        borderTopPx: 1,
        borderBottomPx: 1,
        maxHeightPx: ACP_COMPOSER_MAX_HEIGHT_PX.focus,
      }),
    ).toBe('154px');
    expect(
      computeComposerTargetHeightPx({
        value: 'L1\nL2\nL3\nL4\nL5\nL6\nL7\nL8\nL9\nL10\nL11\nL12',
        scrollHeight: 260,
        borderTopPx: 1,
        borderBottomPx: 1,
        maxHeightPx: ACP_COMPOSER_MAX_HEIGHT_PX.drawer,
      }),
    ).toBe('180px');
  });

  it('stops wheel bubbling only when overflowing and not holding Ctrl/Meta zoom modifiers', () => {
    expect(
      shouldStopComposerWheelPropagation({
        ctrlKey: false,
        metaKey: false,
        scrollHeight: 220,
        clientHeight: 120,
      }),
    ).toBe(true);

    expect(
      shouldStopComposerWheelPropagation({
        ctrlKey: true,
        metaKey: false,
        scrollHeight: 220,
        clientHeight: 120,
      }),
    ).toBe(false);

    expect(
      shouldStopComposerWheelPropagation({
        ctrlKey: false,
        metaKey: true,
        scrollHeight: 220,
        clientHeight: 120,
      }),
    ).toBe(false);

    expect(
      shouldStopComposerWheelPropagation({
        ctrlKey: false,
        metaKey: false,
        scrollHeight: 30,
        clientHeight: 30,
      }),
    ).toBe(false);
  });

  it('renders rows=1 textarea composer in card, focus, and drawer modes and preserves multiline user messages', () => {
    let runtime = createInitialAcpRuntimeState('done');
    runtime = reduceAcpEvent(runtime, {
      sessionId: 'acp-multiline-ssr',
      kind: 'userPrompt',
      text: '第一行需求\n第二行补充\n第三行验收',
      ts: 100,
    });

    for (const mode of ['card', 'focus', 'drawer'] as const) {
      const html = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { locale: 'zh-CN' },
          React.createElement(AcpTimelineView, {
            sessionId: 'acp-multiline-ssr',
            engine: 'claude',
            cwd: '/tmp/pulse-hub',
            runtime,
            mode,
            onSendPrompt: () => undefined,
            onCancelTurn: () => undefined,
            onRespondPermission: () => undefined,
            onRemoveQueuedPrompt: () => undefined,
          }),
        ),
      );

      expect(html).toContain('<textarea');
      expect(html).toContain('rows="1"');
      expect(html).toContain('class="acp-composer-input"');
      expect(html).toContain(`data-composer-mode="${mode}"`);
      expect(html).toContain('aria-label=');
      expect(html).not.toMatch(/<input[^>]*acp-composer-input/);
      expect(html).toContain('第一行需求\n第二行补充\n第三行验收');
    }
  });

  it('keeps multiline composer CSS modular and preserves user bubble line breaks without touching styles.css', () => {
    const cardCss = fs.readFileSync(
      path.join(process.cwd(), 'src/features/agent/session/components/acp-session-card.css'),
      'utf8',
    );
    const drawerCss = fs.readFileSync(
      path.join(process.cwd(), 'src/features/agent/timeline/components/acp-drawer-timeline.css'),
      'utf8',
    );
    const rootCss = fs.readFileSync(path.join(process.cwd(), 'src/app/styles.css'), 'utf8');

    expect(cardCss).toMatch(/\.acp-composer-form\s*\{[^}]*align-items:\s*flex-end;/s);
    expect(cardCss).toMatch(/\.acp-composer-input\s*\{[^}]*resize:\s*none;/s);
    expect(cardCss).toMatch(/\.acp-composer-input\s*\{[^}]*line-height:\s*1\.45;/s);
    expect(cardCss).toMatch(/\.acp-composer-input\s*\{[^}]*overflow-y:\s*auto;/s);
    expect(cardCss).toMatch(/\.acp-composer-input\s*\{[^}]*max-height:\s*120px;/s);
    expect(cardCss).toMatch(/\.acp-focus-modal\s+\.acp-composer-input\s*\{[^}]*max-height:\s*180px;/s);
    expect(cardCss).toMatch(/\.acp-msg-user\s*\{[^}]*white-space:\s*pre-wrap;/s);
    expect(drawerCss).toMatch(/\.acp-drawer\s+\.acp-composer-input\s*\{[^}]*max-height:\s*180px;/s);
    expect(rootCss).not.toContain('.acp-composer');
  });
});
