import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AcpSessionCard } from '@features/agent/session/components/AcpSessionCard';
import { createInitialAcpRuntimeState } from '@features/agent/timeline/model/acp-timeline/hydration';
import { HybridCanvas } from '../src/app/workspace/HybridCanvas';
import type { AcpSessionCardRecord } from '@contracts';
import { I18nProvider } from '@shared/i18n';
import { THEMES } from '@shared/theme/tokens';

function makeSession(overrides: Partial<AcpSessionCardRecord> = {}): AcpSessionCardRecord {
  return {
    sessionId: 'acp-card-318',
    canvasId: 'default',
    title: 'History Card',
    engine: 'codex',
    cwd: '/tmp/pulse-hub',
    x: 40,
    y: 40,
    w: 440,
    h: 420,
    visible: true,
    zIndex: 1,
    status: 'done',
    timeline: [],
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

describe('Issue #318: AcpSessionCard onLoadEarlierHistory passthrough & memo stability', () => {
  it('wires onLoadEarlierAcpHistory through CanvasWorkspace -> HybridCanvas -> AcpSessionCard -> AcpTimelineView without inline arrow closures', () => {
    const workspaceSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/app/workspace/CanvasWorkspace.tsx'),
      'utf8',
    );
    expect(workspaceSrc).toContain('onLoadEarlierAcpHistory={handleLoadEarlierAcpHistory}');

    const hybridSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/app/workspace/HybridCanvas.tsx'),
      'utf8',
    );
    expect(hybridSrc).toContain('onLoadEarlierHistory: onLoadEarlierAcpHistory');

    const regSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/features/agent/registerAgentCardKinds.tsx'),
      'utf8',
    );
    expect(regSrc).toContain('onLoadEarlierHistory={ctx.onLoadEarlierHistory}');

    const cardSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/features/agent/session/components/AcpSessionCard.tsx'),
      'utf8',
    );
    expect(cardSrc).toContain('onLoadEarlierHistory={onLoadEarlierHistory}');
  });

  it('renders acp-load-earlier-history-btn in card mode through HybridCanvas when hasMoreHistory is true and local batch is unfolded', () => {
    const session = makeSession();
    const runtime = createInitialAcpRuntimeState(
      'done',
      null,
      [
        { id: 'seq-11', kind: 'user', text: 'Question 11', ts: 1100 },
        { id: 'seq-12', kind: 'assistant', text: 'Answer 12', ts: 1200 },
      ],
      {
        totalTimelineCount: 40,
        hasMoreHistory: true,
        oldestTimelineSeq: 11,
      },
    );

    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(HybridCanvas, {
          activeCanvasId: 'default',
          bundles: [],
          acpSessions: [session],
          acpRuntimeById: { [session.sessionId]: runtime },
          tokens: THEMES.obsidian,
          viewport: { offsetX: 0, offsetY: 0, scale: 1 },
          spaceHeld: false,
          windowHidden: false,
          lowPower: false,
          runningActionKey: null,
          lastActionOutcome: null,
          onViewportChange: vi.fn(),
          onChangeMarqueeMode: vi.fn(),
          onSpaceHeldChange: vi.fn(),
          onLayoutChange: vi.fn(),
          onOpenConfig: vi.fn(),
          onTriggerAction: vi.fn(),
          onTriggerActionById: vi.fn(() => ({ ok: true })),
          onSandboxStateUpdate: vi.fn(),
          onRemixWidget: vi.fn(),
          onRemoveFromCanvas: vi.fn(),
          onExportWidget: vi.fn(),
          onDeleteWidget: vi.fn(),
          onLoadEarlierAcpHistory: vi.fn(),
        }),
      ),
    );

    expect(html).toContain('data-testid="acp-load-earlier-history-btn"');
    expect(html).toContain('data-remaining-count="38"');

    // Also verify AcpSessionCard directly omits the button when onLoadEarlierHistory is absent
    const htmlWithoutCallback = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AcpSessionCard, {
          session,
          runtime,
          isSelected: false,
          dragPreview: null,
          resizingPreview: null,
          onShiftSelectPointerDown: vi.fn(),
          onDragStart: vi.fn(),
          onResizeStart: vi.fn(),
          onOpenFocus: vi.fn(),
          onDelete: vi.fn(),
          onSendPrompt: vi.fn(),
          onCancelTurn: vi.fn(),
          onRespondPermission: vi.fn(),
          onRemoveQueuedPrompt: vi.fn(),
        }),
      ),
    );
    expect(htmlWithoutCallback).not.toContain('data-testid="acp-load-earlier-history-btn"');
  });
});
