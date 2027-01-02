import fs from 'node:fs';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import {
  sleep,
  withHeadlessPage,
  withViteTestServer,
  type HeadlessPageSession,
} from '../helpers/headlessChrome';

async function captureEvidenceIfEnabled(
  page: HeadlessPageSession,
  filename: string,
): Promise<void> {
  if (process.env.CAPTURE_ISSUE_491_EVIDENCE !== '1') return;
  const outDir = path.join(process.cwd(), 'test-results');
  fs.mkdirSync(outDir, { recursive: true });
  const result = await page.cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(outDir, filename), Buffer.from(result.data, 'base64'));
}

describe('Issue #491: Composited ACP Animations, 0 FPS Gating & Offscreen Layer Release', () => {
  browserIt(
    'runs GPU-composited ::after shimmer/opacity animations on active ACP cards, halts all animations in hidden/low-power/offscreen/collapsed modes, and releases idle will-change layers',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 600 });

            await page.evalJson(`(() => {
              const now = Date.now();
              const sessions = [
                {
                  sessionId: 'acp-comp-running',
                  canvasId: 'default',
                  title: 'Claude · compositor-audit',
                  engine: 'claude',
                  cwd: '/tmp/workspace/pulse-hub',
                  archived: false,
                  x: 40,
                  y: 80,
                  w: 400,
                  h: 440,
                  visible: true,
                  zIndex: 1,
                  pinned: false,
                  status: 'running',
                  timeline: [
                    { id: 'u1', kind: 'user', text: 'Replace background-position and box-shadow keyframes with transform/opacity.', ts: now - 4000 },
                    { id: 't1', kind: 'tool', toolCallId: 'tc-1', title: 'Audit acp-session-card.css', status: 'running', ts: now - 1500 }
                  ],
                  archivedAt: null,
                  createdAt: now - 10000,
                  updatedAt: now
                },
                {
                  sessionId: 'acp-comp-waiting',
                  canvasId: 'default',
                  title: 'Codex · layer-budget',
                  engine: 'codex',
                  cwd: '/tmp/workspace/pulse-hub',
                  archived: false,
                  x: 472,
                  y: 80,
                  w: 400,
                  h: 440,
                  visible: true,
                  zIndex: 2,
                  pinned: false,
                  status: 'waiting',
                  timeline: [
                    { id: 'u2', kind: 'user', text: 'Verify zero DisplayLink wakeups in background mode.', ts: now - 5000 },
                    {
                      id: 'p1',
                      kind: 'permission',
                      requestId: 'req-comp-1',
                      title: 'Allow updating canvas-offscreen-perf.css?',
                      options: [
                        { optionId: 'allow_once', name: 'Allow Once', kind: 'allow_once' },
                        { optionId: 'reject', name: 'Deny', kind: 'reject' }
                      ],
                      ts: now - 1200
                    }
                  ],
                  archivedAt: null,
                  createdAt: now - 9000,
                  updatedAt: now
                },
                {
                  sessionId: 'acp-comp-idle',
                  canvasId: 'default',
                  title: 'OpenCode · resting-card',
                  engine: 'opencode',
                  cwd: '/tmp/workspace/pulse-hub',
                  archived: false,
                  x: 904,
                  y: 80,
                  w: 400,
                  h: 440,
                  visible: true,
                  zIndex: 3,
                  pinned: false,
                  status: 'idle',
                  timeline: [
                    { id: 'u3', kind: 'user', text: 'Confirm idle cards remain strictly 0 FPS.', ts: now - 9000 },
                    { id: 'a3', kind: 'assistant', text: 'Idle state verified: zero running animations and no persistent will-change.', ts: now - 8000 }
                  ],
                  archivedAt: null,
                  createdAt: now - 12000,
                  updatedAt: now
                }
              ];
              localStorage.setItem('pulse-hub:preview:acp-sessions', JSON.stringify(sessions));
              localStorage.setItem('pulse-hub:theme-id', 'obsidian');
              return true;
            })()`);

            await page.navigate(baseUrl, { waitAfterLoadMs: 800 });

            // 1. Capture Obsidian dark screenshot while running shimmer & waiting ring are active
            await captureEvidenceIfEnabled(page, 'issue-491-acp-compositor-dark.png');

            const activeState = await page.evalJson<{
              runningBarAnim: string;
              runningBarAfterAnim: string;
              runningBarOverflow: string;
              runningBarContain: string;
              runningDotAnim: string;
              waitingCardAnim: string;
              waitingCardAfterAnim: string;
              waitingCardAfterPointerEvents: string;
              idleCardAnim: string;
              idleBarAfterAnim: string;
              idleDotAnim: string;
              runningKeyframesTransformOnly: boolean;
              waitingKeyframesOpacityOnly: boolean;
              activeAnimCount: number;
            }>(`(() => {
              const runCard = document.querySelector('[data-session-id="acp-comp-running"]');
              const runBar = runCard?.querySelector('[data-testid="acp-status-bar"]');
              const runDot = runCard?.querySelector('.acp-status-dot');
              const waitCard = document.querySelector('[data-session-id="acp-comp-waiting"]');
              const idleCard = document.querySelector('[data-session-id="acp-comp-idle"]');
              const idleBar = idleCard?.querySelector('[data-testid="acp-status-bar"]');
              const idleDot = idleCard?.querySelector('.acp-status-dot');

              const findKeyframeProps = (name) => {
                const props = new Set();
                for (const sheet of document.styleSheets) {
                  let rules;
                  try { rules = sheet.cssRules; } catch { continue; }
                  for (const rule of rules) {
                    if (rule.type === CSSRule.KEYFRAMES_RULE && rule.name === name) {
                      for (const kf of rule.cssRules) {
                        for (let i = 0; i < kf.style.length; i++) {
                          props.add(kf.style[i]);
                        }
                      }
                    }
                  }
                }
                return Array.from(props);
              };

              const runProps = findKeyframeProps('acp-running-shimmer');
              const waitProps = findKeyframeProps('acp-waiting-ring-pulse');
              const runningAnims = document.getAnimations({ subtree: true }).filter((a) => a.playState === 'running');

              return {
                runningBarAnim: runBar ? getComputedStyle(runBar).animationName : '',
                runningBarAfterAnim: runBar ? getComputedStyle(runBar, '::after').animationName : '',
                runningBarOverflow: runBar ? getComputedStyle(runBar).overflow : '',
                runningBarContain: runBar ? getComputedStyle(runBar).contain : '',
                runningDotAnim: runDot ? getComputedStyle(runDot).animationName : '',
                waitingCardAnim: waitCard ? getComputedStyle(waitCard).animationName : '',
                waitingCardAfterAnim: waitCard ? getComputedStyle(waitCard, '::after').animationName : '',
                waitingCardAfterPointerEvents: waitCard ? getComputedStyle(waitCard, '::after').pointerEvents : '',
                idleCardAnim: idleCard ? getComputedStyle(idleCard).animationName : '',
                idleBarAfterAnim: idleBar ? getComputedStyle(idleBar, '::after').animationName : '',
                idleDotAnim: idleDot ? getComputedStyle(idleDot).animationName : '',
                runningKeyframesTransformOnly: runProps.length > 0 && runProps.every((p) => p === 'transform'),
                waitingKeyframesOpacityOnly: waitProps.length > 0 && waitProps.every((p) => p === 'opacity'),
                activeAnimCount: runningAnims.length,
              };
            })()`);

            expect(activeState.runningBarAnim).toBe('none');
            expect(activeState.runningBarAfterAnim).toBe('acp-running-shimmer');
            expect(activeState.runningBarOverflow).toBe('hidden');
            expect(activeState.runningBarContain).toContain('layout');
            expect(activeState.runningBarContain).toContain('paint');
            expect(activeState.runningDotAnim).toBe('acp-dot-pulse');
            expect(activeState.waitingCardAnim).toBe('none');
            expect(activeState.waitingCardAfterAnim).toBe('acp-waiting-ring-pulse');
            expect(activeState.waitingCardAfterPointerEvents).toBe('none');
            expect(activeState.idleCardAnim).toBe('none');
            expect(activeState.idleBarAfterAnim).toBe('none');
            expect(activeState.idleDotAnim).toBe('none');
            expect(activeState.runningKeyframesTransformOnly).toBe(true);
            expect(activeState.waitingKeyframesOpacityOnly).toBe(true);
            expect(activeState.activeAnimCount).toBeGreaterThan(0);

            // 2. Verify zero running animations under hidden, low-power, offscreen-culled, and collapsed modes
            const gated = await page.evalJson<{
              hiddenRunningAnims: number;
              hiddenBarAfter: string;
              hiddenCardAfter: string;
              lowPowerRunningAnims: number;
              lowPowerBarAfter: string;
              lowPowerCardAfter: string;
              offscreenBarAfter: string;
              offscreenCardAfter: string;
              offscreenWillChange: string;
              collapsedBarAfter: string;
              collapsedCardAfter: string;
              collapsedWillChange: string;
            }>(`(() => {
              const runCard = document.querySelector('[data-session-id="acp-comp-running"]');
              const runBar = runCard.querySelector('[data-testid="acp-status-bar"]');
              const waitCard = document.querySelector('[data-session-id="acp-comp-waiting"]');

              const countRunning = () =>
                document.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length;

              document.documentElement.setAttribute('data-window-hidden', 'true');
              const hiddenBarAfter = getComputedStyle(runBar, '::after').animationName;
              const hiddenCardAfter = getComputedStyle(waitCard, '::after').animationName;
              const hiddenRunningAnims = countRunning();
              document.documentElement.removeAttribute('data-window-hidden');

              document.documentElement.setAttribute('data-low-power', 'true');
              const lowPowerBarAfter = getComputedStyle(runBar, '::after').animationName;
              const lowPowerCardAfter = getComputedStyle(waitCard, '::after').animationName;
              const lowPowerRunningAnims = countRunning();
              document.documentElement.removeAttribute('data-low-power');

              const prevRunCulled = runCard.getAttribute('data-offscreen-culled');
              const prevWaitCulled = waitCard.getAttribute('data-offscreen-culled');
              runCard.setAttribute('data-offscreen-culled', 'true');
              waitCard.setAttribute('data-offscreen-culled', 'true');
              const offscreenBarAfter = getComputedStyle(runBar, '::after').animationName;
              const offscreenCardAfter = getComputedStyle(waitCard, '::after').animationName;
              const offscreenWillChange = getComputedStyle(runCard).willChange;
              if (prevRunCulled === null) runCard.removeAttribute('data-offscreen-culled');
              else runCard.setAttribute('data-offscreen-culled', prevRunCulled);
              if (prevWaitCulled === null) waitCard.removeAttribute('data-offscreen-culled');
              else waitCard.setAttribute('data-offscreen-culled', prevWaitCulled);

              runCard.setAttribute('data-zone-collapsed', 'true');
              waitCard.setAttribute('data-zone-collapsed', 'true');
              const collapsedBarAfter = getComputedStyle(runBar, '::after').animationName;
              const collapsedCardAfter = getComputedStyle(waitCard, '::after').animationName;
              const collapsedWillChange = getComputedStyle(runCard).willChange;
              runCard.removeAttribute('data-zone-collapsed');
              waitCard.removeAttribute('data-zone-collapsed');

              return {
                hiddenRunningAnims,
                hiddenBarAfter,
                hiddenCardAfter,
                lowPowerRunningAnims,
                lowPowerBarAfter,
                lowPowerCardAfter,
                offscreenBarAfter,
                offscreenCardAfter,
                offscreenWillChange,
                collapsedBarAfter,
                collapsedCardAfter,
                collapsedWillChange,
              };
            })()`);

            expect(gated.hiddenRunningAnims).toBe(0);
            expect(gated.hiddenBarAfter).toBe('none');
            expect(gated.hiddenCardAfter).toBe('none');
            expect(gated.lowPowerRunningAnims).toBe(0);
            expect(gated.lowPowerBarAfter).toBe('none');
            expect(gated.lowPowerCardAfter).toBe('none');
            expect(gated.offscreenBarAfter).toBe('none');
            expect(gated.offscreenCardAfter).toBe('none');
            expect(gated.offscreenWillChange).toBe('auto');
            expect(gated.collapsedBarAfter).toBe('none');
            expect(gated.collapsedCardAfter).toBe('none');
            expect(gated.collapsedWillChange).toBe('auto');

            // 3. Switch to Paper light theme with full design tokens and capture screenshot
            await page.evalJson(`(() => {
              localStorage.setItem('pulse-hub:theme-id', 'paper');
              return true;
            })()`);
            await page.navigate(baseUrl, { waitAfterLoadMs: 800 });
            await sleep(250);
            await captureEvidenceIfEnabled(page, 'issue-491-acp-compositor-light.png');

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 640 } },
        );
      });
    },
    35000,
  );
});
