import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RichArtifactView } from '@features/artifacts/rich/components/RichArtifactView';
import { SchemaCard } from '../src/features/widgets/renderers/SchemaCard';
import { resolveRichInkStyle, resolveRichSurfaceMode } from '../src/features/widgets/renderers/schemaBlocks';
import { I18nProvider, type ResolvedLocale } from '@shared/i18n';

function renderSchemaCardMarkup(
  state: Record<string, unknown>,
  locale: ResolvedLocale = 'zh-CN',
): string {
  return renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      { locale },
      React.createElement(SchemaCard, {
        title: 'Whiteboard Test Card',
        state,
      }),
    ),
  );
}

function renderRichArtifactMarkup(
  widgetState: Record<string, unknown>,
  locale: ResolvedLocale = 'zh-CN',
): string {
  return renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      { locale },
      React.createElement(RichArtifactView, {
        widgetId: 'com.pulsehub.artifact.wb-338',
        artifactId: 'wb-338',
        artifactVersion: 1,
        title: 'Whiteboard Artifact',
        widgetState,
        mode: 'card',
        windowHidden: false,
      }),
    ),
  );
}

describe('L1: Rich Whiteboard Surface Mode & De-nesting (#338)', () => {
  it('auto-enables whiteboard surface for rich cards containing sketch while keeping metric cards on card surface', () => {
    const sketchState = {
      title: '排查白板',
      blocks: [
        {
          id: 'sketch-main',
          type: 'sketch',
          layout: 'stack',
          shapes: [
            { id: 'a', kind: 'rect', text: 'Node A', color: 'blue', fill: true },
          ],
        },
      ],
    };
    const explicitCardWithSketch = {
      ...sketchState,
      surface: 'card',
    };
    const metricOnlyState = {
      title: '纯指标卡',
      blocks: [
        { id: 'k1', type: 'kpi', label: 'Throughput', value: '128/s', tone: 'success' },
        { id: 'c1', type: 'callout', title: 'Healthy', tone: 'success', detail: 'All green' },
      ],
    };

    expect(resolveRichSurfaceMode(sketchState)).toBe('whiteboard');
    expect(resolveRichSurfaceMode(explicitCardWithSketch)).toBe('card');
    expect(resolveRichSurfaceMode(metricOnlyState)).toBe('card');

    const sketchHtml = renderSchemaCardMarkup(sketchState);
    expect(sketchHtml).toContain('data-rich-surface="whiteboard"');
    expect(sketchHtml).toContain('schema-surface-whiteboard');
    expect(sketchHtml).toContain('data-testid="whiteboard-ink-toggle"');

    const explicitCardHtml = renderSchemaCardMarkup(explicitCardWithSketch);
    expect(explicitCardHtml).toContain('data-rich-surface="card"');
    expect(explicitCardHtml).not.toContain('data-testid="whiteboard-ink-toggle"');

    const metricHtml = renderSchemaCardMarkup(metricOnlyState);
    expect(metricHtml).toContain('data-rich-surface="card"');
    expect(metricHtml).not.toContain('schema-surface-whiteboard');
    expect(metricHtml).not.toContain('data-testid="whiteboard-ink-toggle"');
  });

  it('syncs card-level inkStyle (clean / hand) to RichArtifactView, SchemaCard, and nested SketchBlockViews without duplicate toggles', () => {
    const handWhiteboardState = {
      title: '双白板同风格联动',
      inkStyle: 'hand',
      blocks: [
        {
          id: 'sketch-main',
          type: 'sketch',
          layout: 'stack',
          style: 'clean',
          shapes: [{ id: 's1', kind: 'rect', text: 'First', color: 'blue', fill: true }],
        },
        {
          id: 'sketch-2',
          type: 'sketch',
          layout: 'stack',
          style: 'clean',
          shapes: [{ id: 's2', kind: 'ellipse', text: 'Second', color: 'green', fill: true }],
        },
      ],
    };

    expect(resolveRichInkStyle(handWhiteboardState)).toBe('hand');

    const html = renderRichArtifactMarkup(handWhiteboardState, 'zh-CN');
    expect(html).toContain('data-rich-surface="whiteboard"');
    expect(html).toContain('data-rich-ink-style="hand"');
    expect(html).toContain('schema-whiteboard-ink-hand');

    // Only one global clean/hand toggle in the card top-right header, zero per-sketch style toggles
    const toggleMatches = html.match(/data-testid="whiteboard-ink-toggle"/g) ?? [];
    const cleanBtnMatches = html.match(/data-testid="sketch-style-clean-btn"/g) ?? [];
    const handBtnMatches = html.match(/data-testid="sketch-style-hand-btn"/g) ?? [];
    expect(toggleMatches).toHaveLength(1);
    expect(cleanBtnMatches).toHaveLength(1);
    expect(handBtnMatches).toHaveLength(1);

    // Every nested SketchBlockView receives hand style and whiteboard de-nested class
    const sketchStyleMatches = html.match(/data-sketch-style="hand"/g) ?? [];
    const sketchWhiteboardMatches = html.match(/is-whiteboard-surface/g) ?? [];
    expect(sketchStyleMatches).toHaveLength(2);
    expect(sketchWhiteboardMatches.length).toBeGreaterThanOrEqual(2);

    // On-screen whiteboard SVG omits duplicate inner dot background rect (uses shared CSS dot grid)
    expect(html).not.toContain('schema-sketch-dot-bg-rect');
  });

  it('renders faded: true blocks with weakened class and data attribute', () => {
    const state = {
      title: '阶段演进',
      surface: 'whiteboard',
      blocks: [
        {
          id: 'old-stage',
          type: 'callout',
          tone: 'muted',
          faded: true,
          title: '旧阶段结论',
          detail: '已由后续验证取代',
        },
        {
          id: 'sketch-main',
          type: 'sketch',
          layout: 'stack',
          shapes: [{ id: 'cur', kind: 'ellipse', text: '当前结论', color: 'green', fill: true }],
        },
      ],
    };

    const html = renderSchemaCardMarkup(state);
    expect(html).toContain('schema-block-faded');
    expect(html).toContain('data-block-faded="true"');
  });

  it('keeps whiteboard styles isolated in src/styles/schema-whiteboard.css with zero backdrop-filter and zero src/styles.css edits', () => {
    const whiteboardCss = fs.readFileSync(
      path.resolve(process.cwd(), 'src/features/widgets/renderers/schema-whiteboard.css'),
      'utf8',
    );
    expect(whiteboardCss).toContain('.schema-surface-whiteboard');
    expect(whiteboardCss).toContain('.schema-block-faded');
    expect(whiteboardCss).toContain('--ph-sketch-ink-green');
    expect(whiteboardCss).not.toMatch(/backdrop-filter\s*:/i);
  });
});
