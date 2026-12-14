import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import * as canvasModule from '../src/features/canvas';
import {
  CanvasStage,
  findCardKind,
  registerCardKind,
  resolveCardDescriptors,
  type CardKindDefinition,
} from '../src/features/canvas';
import { I18nProvider } from '@shared/i18n';
import { THEMES } from '@shared/theme/tokens';

interface CustomMetricCardItem {
  customType: 'metric-tile' | 'metric-badge';
  id: string;
  canvasId: string;
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

function walkFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (/\.(ts|tsx|css)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ');
}

describe('L1: Canvas Engine Decoupling & Card Kind Registry (Issue #406)', () => {
  it('supports registering custom card kinds, priority ordering, and CanvasStage rendering without business types', () => {
    const baseDef: CardKindDefinition<CustomMetricCardItem> = {
      kind: 'test-metric-base',
      priority: 5,
      matches: (item): item is CustomMetricCardItem =>
        Boolean(item && typeof item === 'object' && 'customType' in item),
      getId: (item) => item.id,
      getLayout: (item) => ({
        canvasId: item.canvasId,
        widgetId: item.id,
        x: item.x,
        y: item.y,
        w: item.w,
        h: item.h,
        visible: true,
        zIndex: 1,
      }),
      measure: (item) => ({ x: item.x, y: item.y, width: item.w, height: item.h }),
      zoneBox: (item) => ({ x: item.x, y: item.y, width: item.w, height: item.h }),
      minimap: (item) => ({ title: item.title, tone: 'neutral', statusDot: null }),
      semantic: (item) => ({ title: item.title, badge: 'METRIC', tone: 'neutral' }),
      render: ({ descriptor, activeCanvasId }) =>
        React.createElement(
          'div',
          {
            key: descriptor.id,
            'data-testid': `custom-card-${descriptor.id}`,
            'data-canvas': activeCanvasId,
          },
          descriptor.raw.title,
        ),
    };

    const overrideDef: CardKindDefinition<CustomMetricCardItem> = {
      ...baseDef,
      kind: 'test-metric-priority',
      priority: 25,
      matches: (item): item is CustomMetricCardItem =>
        Boolean(
          item &&
            typeof item === 'object' &&
            (item as Partial<CustomMetricCardItem>).customType === 'metric-badge',
        ),
      minimap: (item) => ({ title: item.title, tone: 'accent', statusDot: 'accent' }),
      semantic: (item) => ({ title: item.title, badge: 'VIP', tone: 'accent' }),
    };

    const disposeBase = registerCardKind(baseDef);
    const disposeOverride = registerCardKind(overrideDef);

    try {
      const tile: CustomMetricCardItem = {
        customType: 'metric-tile',
        id: 'custom-tile-1',
        canvasId: 'default',
        title: 'Latency Monitor',
        x: 40,
        y: 60,
        w: 240,
        h: 160,
      };
      const badge: CustomMetricCardItem = {
        customType: 'metric-badge',
        id: 'custom-badge-1',
        canvasId: 'default',
        title: 'SLO Status',
        x: 320,
        y: 60,
        w: 200,
        h: 140,
      };

      expect(findCardKind(tile)?.kind).toBe('test-metric-base');
      expect(findCardKind(badge)?.kind).toBe('test-metric-priority');

      const descriptors = resolveCardDescriptors([tile, badge], { canvasId: 'default' });
      expect(descriptors).toHaveLength(2);
      expect(descriptors[0].minimapMeta.tone).toBe('neutral');
      expect(descriptors[1].minimapMeta).toEqual({
        title: 'SLO Status',
        tone: 'accent',
        statusDot: 'accent',
      });
      expect(descriptors[1].semanticMeta('summary').badge).toBe('VIP');

      const html = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { localePreference: 'en-US', resolvedLocale: 'en-US', onChangeLocalePreference: () => {} },
          React.createElement(CanvasStage, {
            activeCanvasId: 'default',
            cards: descriptors,
            tokens: THEMES.obsidian,
            viewport: { offsetX: 0, offsetY: 0, scale: 1 },
            spaceHeld: false,
            windowHidden: false,
            onViewportChange: () => {},
            onChangeMarqueeMode: () => {},
            onSpaceHeldChange: () => {},
            onLayoutChange: () => {},
          }),
        ),
      );
      expect(html).toContain('data-testid="custom-card-custom-tile-1"');
      expect(html).toContain('Latency Monitor');
      expect(html).toContain('SLO Status');
    } finally {
      disposeOverride();
      disposeBase();
    }
  });

  it('keeps src/features/canvas free of @features/* imports and business identifiers in engine layers', () => {
    const canvasRoot = path.join(process.cwd(), 'src/features/canvas');
    for (const file of walkFiles(canvasRoot)) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content, `${path.relative(process.cwd(), file)} must not import @features/*`).not.toMatch(
        /@features\//,
      );
      expect(
        content,
        `${path.relative(process.cwd(), file)} must not relative-import other features`,
      ).not.toMatch(/from\s+['"]\.\.\/\.\.\/(widgets|artifacts|agent|notifications|search|hitl|desktop|settings)/);
    }

    for (const subDir of ['engine', 'effects', 'gestures']) {
      const dir = path.join(canvasRoot, subDir);
      for (const file of walkFiles(dir)) {
        const stripped = stripComments(fs.readFileSync(file, 'utf8'));
        expect(stripped, `${path.relative(process.cwd(), file)} contains acp/artifact in code`).not.toMatch(
          /\b(acp|artifact)\w*/i,
        );
        expect(
          stripped,
          `${path.relative(process.cwd(), file)} contains widgetPackage in code`,
        ).not.toMatch(/\bwidgetPackage\b/i);
      }
    }
  });

  it('keeps src/features/canvas/index.ts exported symbol count <= 40', () => {
    const runtimeExports = Object.keys(canvasModule).length;
    const indexSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/features/canvas/index.ts'),
      'utf8',
    );
    const matches = indexSrc.match(/\bexport\s+(?:type\s+)?\{[^}]+\}/g) ?? [];
    const totalExportedSpecifiers = matches.reduce((sum, block) => {
      const inner = block.replace(/^[\s\S]*?\{/, '').replace(/\}[\s\S]*$/, '');
      const items = inner
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      return sum + items.length;
    }, 0);

    expect(runtimeExports).toBeLessThanOrEqual(40);
    expect(totalExportedSpecifiers).toBeLessThanOrEqual(40);
    expect(totalExportedSpecifiers).toBeGreaterThan(0);
  });
});
