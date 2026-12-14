import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildAcpSessionCardPrompt,
  buildAutoDeliverArtifactsGuidance,
  buildDefaultAcpContextPrompt,
  buildTargetedAgentPrompt,
  stripInjectedAcpPromptContext,
} from '@features/agent/model/agentConfig';

const REQUIRED_ROUTING_TOKENS = [
  'sourceSessionId: "acp-245"',
  'canvas_deliver',
  'canvas_graph_patch',
  'kind: "rich"',
  'kind: "graph"',
  'kind: "html"',
  'kind: "pr"',
  'kind: "markdown"',
  'timeline',
  'progress',
  'checklist',
  'status_grid',
  'verified',
  'rejected',
  'fileRef',
  'evidence',
  'kpi',
  'bar_chart',
  'table',
  'sparkline',
  'media_compare',
  'slider',
  'gallery',
  'decided',
  'tabs',
] as const;

describe('Issue #245: Locale-Aligned ACP Context & Auto-Deliver Guidance (Tier 1)', () => {
  it('embeds resolved locale in [Pulse Hub Context] coordinates within <= 3 lines', () => {
    for (const locale of ['zh-CN', 'en-US'] as const) {
      const ctx = buildDefaultAcpContextPrompt({
        activeCanvasId: 'default',
        canvasId: 'github-dev-flow',
        sessionId: 'acp-245',
        autoDeliverArtifacts: false,
        locale,
      });
      expect(ctx.split('\n').length).toBeLessThanOrEqual(3);
      expect(ctx).toContain(
        `canvasId: github-dev-flow | activeCanvasId: default | sessionId: acp-245 | locale: ${locale}`,
      );
    }
  });

  it('renders localized positive scenario-routing guidance within 1100-char budget for zh-CN and en-US', () => {
    const zhGuidance = buildAutoDeliverArtifactsGuidance('acp-245', 'zh-CN');
    const enGuidance = buildAutoDeliverArtifactsGuidance('acp-245', 'en-US');

    for (const guidance of [zhGuidance, enGuidance]) {
      for (const token of REQUIRED_ROUTING_TOKENS) {
        expect(guidance, `missing token "${token}"`).toContain(token);
      }
      expect(guidance.length).toBeLessThanOrEqual(1100);
      for (const forbidden of ['do NOT', 'DO NOT', 'NEVER', 'FORBIDDEN', 'Anti-noise boundary']) {
        expect(guidance).not.toContain(forbidden);
      }
    }

    expect(zhGuidance).toContain('自动交付画布产物：已开启');
    expect(zhGuidance).toContain('语言对齐（zh-CN）');
    expect(zhGuidance).toContain('直接用文本回复');

    expect(enGuidance).toContain('Auto-Deliver Canvas Artifacts: ENABLED');
    expect(enGuidance).toContain('Language (en-US)');
    expect(enGuidance).toContain('reply directly in text');
    expect(/[\u4e00-\u9fff]/.test(enGuidance)).toBe(false);
  });

  it('strips locale-aligned injected prompts cleanly for both zh-CN and en-US and propagates locale to targeted prompts', () => {
    for (const locale of ['zh-CN', 'en-US'] as const) {
      const wire = buildAcpSessionCardPrompt('检查构建耗时回归', {
        activeCanvasId: 'dev',
        canvasId: 'dev',
        sessionId: 'acp-245',
        systemPrompt: 'Stay accurate.',
        autoDeliverArtifacts: true,
        locale,
      });
      expect(wire).toContain(`locale: ${locale}`);
      expect(stripInjectedAcpPromptContext(wire)).toBe('检查构建耗时回归');

      const targeted = buildTargetedAgentPrompt(
        '优化图表布局',
        {
          widgetId: 'com.pulsehub.demo',
          name: 'Demo Card',
          renderer: 'schema',
        },
        {
          activeCanvasId: 'dev',
          sessionId: 'acp-drawer',
          locale,
        },
      );
      expect(targeted).toContain(`- locale: ${locale}`);
      expect(stripInjectedAcpPromptContext(targeted)).toBe('优化图表布局');
    }
  });

  it('keeps frontend localized guidance mirror aligned with Rust prompts.rs', () => {
    const rustPromptsPath = path.resolve(
      process.cwd(),
      'crates/agent-workspace/src/acp/prompts.rs',
    );
    const rustSource = fs.readFileSync(rustPromptsPath, 'utf8');

    expect(rustSource).toContain('自动交付画布产物：已开启');
    expect(rustSource).toContain('语言对齐（zh-CN）');
    expect(rustSource).toContain('Language (en-US)');
    expect(rustSource).toContain('locale: {}');
  });
});
