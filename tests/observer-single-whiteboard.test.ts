import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RichArtifactView } from '@features/artifacts/rich/components/RichArtifactView';
import { createHubSystemEventDispatcher } from '../src/app/useBusEvents';
import { I18nProvider } from '@shared/i18n';

describe('L1: Observer Single Whiteboard Cross-Turn Presentation & Title Patch (#350)', () => {
  it('propagates updated title through hub.widget.updated patched dispatch into applyWidgetPatch', async () => {
    const calls: Array<{
      widgetId: string;
      nextState: Record<string, unknown>;
      meta?: { version?: number; updatedAt?: number; title?: string };
    }> = [];

    const dispatcher = createHubSystemEventDispatcher({
      applyHitlSnapshot: () => {},
      applyWidgetPatch: (widgetId, nextState, meta) => {
        calls.push({ widgetId, nextState, meta });
        return true;
      },
      loadWidgets: async () => {},
      loadCanvases: async () => {},
      loadAcpSessions: async () => {},
      refreshNotificationData: async () => {},
    });

    const handled = await dispatcher.dispatch({
      topic: 'hub.widget.updated',
      payload: {
        widgetId: 'com.pulsehub.artifact.observer-acp-350',
        artifactId: 'observer-acp-350',
        kind: 'rich',
        title: 'Round 2: 连接池修复',
        version: 2,
        updatedAt: 2000,
        patched: true,
        state: {
          title: 'Round 2: 连接池修复',
          surface: 'whiteboard',
          blocks: [],
        },
      },
      source: 'mcp:canvas_rich_patch',
      ts: 2000,
    });

    expect(handled).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].widgetId).toBe('com.pulsehub.artifact.observer-acp-350');
    expect(calls[0].nextState.title).toBe('Round 2: 连接池修复');
    expect(calls[0].meta).toEqual({
      version: 2,
      updatedAt: 2000,
    });
  });

  it('renders stable schema-block-item wrappers for faded historical sections above active sections', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(RichArtifactView, {
          widgetId: 'com.pulsehub.artifact.observer-acp-350',
          artifactId: 'observer-acp-350',
          artifactVersion: 3,
          title: 'Round 3: 终态闭环与交付验收',
          widgetState: {
            title: 'Round 3: 终态闭环与交付验收',
            subtitle: '跨轮演进 · 旧段已灰化',
            surface: 'whiteboard',
            blocks: [
              {
                id: 'round1-callout',
                type: 'callout',
                tone: 'muted',
                faded: true,
                title: 'Round 1: 初始排查假设',
                detail: '旧轮次背景留存，支持上滚回看',
              },
              {
                id: 'round3-callout',
                type: 'callout',
                tone: 'success',
                title: 'Round 3: 最新验证结论',
                detail: '连接池复用与单白板回放验证通过',
              },
            ],
          },
          mode: 'focus',
          windowHidden: false,
        }),
      ),
    );

    expect(html).toContain('Round 3: 终态闭环与交付验收');
    expect(html).toContain('schema-surface-whiteboard');
    expect(html).toContain('schema-block-item schema-block-faded');
    expect(html).toContain('data-block-faded="true"');
    const itemWrappers = html.match(/class="schema-block-item/g) ?? [];
    expect(itemWrappers).toHaveLength(2);
  });
});
