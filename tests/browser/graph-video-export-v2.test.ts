import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

function buildMultiGroupRichSnapshot() {
  const ops = [
    {
      seq: 1,
      branchId: 'main',
      ts: 1_700_000_001_000,
      actor: 'Antigravity',
      op: { op: 'upsert_group', id: 'g-intake', title: '1. Signal Intake', tone: 'info' },
    },
    {
      seq: 2,
      branchId: 'main',
      ts: 1_700_000_001_005,
      actor: 'Antigravity',
      op: { op: 'upsert_group', id: 'g-hypotheses', title: '2. Hypotheses', tone: 'accent' },
    },
    {
      seq: 3,
      branchId: 'main',
      ts: 1_700_000_001_010,
      actor: 'Antigravity',
      op: { op: 'upsert_group', id: 'g-verify', title: '3. Verification', tone: 'warning' },
    },
    {
      seq: 4,
      branchId: 'main',
      ts: 1_700_000_001_015,
      actor: 'Antigravity',
      op: { op: 'upsert_group', id: 'g-rollout', title: '4. Resolution', tone: 'success' },
    },
    {
      seq: 5,
      branchId: 'main',
      ts: 1_700_000_002_000,
      actor: 'Antigravity',
      note: 'Detect P99 latency surge in checkout pipeline',
      op: {
        op: 'add_node',
        id: 'n-alert',
        title: 'P99 Latency Spike',
        summary: 'Tail latency jumped 4x during traffic burst',
        status: 'exploring',
        groupId: 'g-intake',
        fileRef: 'src/checkout/handler.ts:42',
      },
    },
    {
      seq: 6,
      branchId: 'main',
      ts: 1_700_000_003_000,
      actor: 'Antigravity',
      note: 'Investigate Redis hot key hypothesis',
      op: {
        op: 'add_node',
        id: 'n-h1',
        title: 'Redis Hot Key',
        summary: 'Suspected single shard contention',
        status: 'exploring',
        groupId: 'g-hypotheses',
      },
    },
    {
      seq: 7,
      branchId: 'main',
      ts: 1_700_000_003_010,
      actor: 'Antigravity',
      op: {
        op: 'add_edge',
        from: 'n-alert',
        to: 'n-h1',
        kind: 'leads_to',
        label: 'suspect',
      },
    },
    {
      seq: 8,
      branchId: 'main',
      ts: 1_700_000_004_000,
      actor: 'Antigravity',
      note: 'Add DB pool exhaustion hypothesis',
      op: {
        op: 'add_node',
        id: 'n-h2',
        title: 'DB Pool Starvation',
        summary: 'Wait queue > 200ms under burst load',
        status: 'active',
        groupId: 'g-hypotheses',
        fileRef: 'src/db/pool.rs:118',
      },
    },
    {
      seq: 9,
      branchId: 'main',
      ts: 1_700_000_004_010,
      actor: 'Antigravity',
      op: {
        op: 'add_edge',
        from: 'n-alert',
        to: 'n-h2',
        kind: 'spawns',
        label: 'parallel',
      },
    },
    {
      seq: 10,
      branchId: 'main',
      ts: 1_700_000_005_000,
      actor: 'Antigravity',
      note: 'Rule out Redis hot key',
      op: {
        op: 'update_node',
        id: 'n-h1',
        status: 'rejected',
        reason: 'Redis CPU stayed below 12%',
      },
    },
    {
      seq: 11,
      branchId: 'main',
      ts: 1_700_000_006_000,
      actor: 'Antigravity',
      note: 'Verify DB pool exhaustion under load replay',
      op: {
        op: 'add_node',
        id: 'n-repro',
        title: 'Burst Load Replay',
        summary: 'Reproduced wait queue spike at 60 RPS',
        status: 'verified',
        groupId: 'g-verify',
      },
    },
    {
      seq: 12,
      branchId: 'main',
      ts: 1_700_000_006_010,
      actor: 'Antigravity',
      op: {
        op: 'add_edge',
        from: 'n-h2',
        to: 'n-repro',
        kind: 'supports',
        label: 'verified',
      },
    },
    {
      seq: 13,
      branchId: 'main',
      ts: 1_700_000_007_000,
      actor: 'Antigravity',
      op: {
        op: 'mark_milestone',
        title: 'Root Cause Confirmed',
        summary: 'Pool cap bottleneck verified under replay',
      },
    },
    {
      seq: 14,
      branchId: 'main',
      ts: 1_700_000_008_000,
      actor: 'Antigravity',
      note: 'Ship adaptive pool sizing and fast backpressure',
      op: {
        op: 'add_node',
        id: 'n-fix',
        title: 'Adaptive Pool Cap',
        summary: 'Dynamic concurrency cap + fast load shed',
        status: 'decided',
        groupId: 'g-rollout',
      },
    },
    {
      seq: 15,
      branchId: 'main',
      ts: 1_700_000_008_010,
      actor: 'Antigravity',
      op: {
        op: 'add_edge',
        from: 'n-repro',
        to: 'n-fix',
        kind: 'evolves_to',
        label: 'rollout',
      },
    },
  ];

  return {
    artifactId: 'checkout-latency-v2',
    activeBranchId: 'main',
    branches: [{ branchId: 'main', title: 'main', createdAt: 1_700_000_000_000 }],
    opsByBranch: { main: ops },
    projection: {
      artifactId: 'checkout-latency-v2',
      branchId: 'main',
      stepSeq: 0,
      totalSteps: 0,
      groups: [],
      nodes: [],
      edges: [],
      milestones: [],
      lastStep: null,
      changedNodeIds: [],
      changedEdgeIds: [],
      changedGroupIds: [],
    },
  };
}

describe('L3: Living Graph Video Export 2.0 — WebCodecs Fast Offline MP4, Fallback, Cancellation & Continuous Frames', () => {
  browserIt(
    'exports playable HD MP4 via WebCodecs offline pipeline (or auto-falls back cleanly), verifies MediaRecorder fallback, cancellation cleanup, and distinct 30 FPS transition frames',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 250 });
            const snapshot = buildMultiGroupRichSnapshot();

            // 1. Verify WebCodecs fast offline encoding (if H.264 supported in this Chrome build) + real <video> decode
            const fastExportResult = await page.evalJson<{
              webCodecsSupported: boolean;
              encoder: string;
              extension: string;
              mimeType: string;
              size: number;
              width: number;
              height: number;
              durationMs: number;
              elapsedMs: number;
              renderedFrameCount: number;
              stages: string[];
              maxPercent: number;
              decodedVideoWidth: number;
              decodedVideoHeight: number;
              decodedDurationSec: number;
              decodedNonBlankPixels: number;
            }>(`(async () => {
              const mod = await import('/src/features/artifacts/video-export/model/graphVideoExport.ts');
              const snapshot = ${JSON.stringify(snapshot)};
              const palette = mod.resolveGraphVideoPalette(document.documentElement, 'obsidian');
              const plan = mod.planGraphVideoKeyframes(snapshot, {
                title: 'Checkout Latency Root Cause',
                speed: 1,
                locale: 'en-US',
                direction: 'LR',
              });
              const probe = await mod.probeWebCodecsMp4Support({ width: 1280, height: 720, fps: 30 });
              const stages = [];
              let maxPercent = 0;

              const result = await mod.exportGraphReplayVideo({
                plan,
                palette,
                locale: 'en-US',
                logicalWidth: 640,
                logicalHeight: 360,
                pixelRatio: 2,
                fps: 30,
                timingScale: probe.supported ? 1 : 0.25,
                onProgress: (p) => {
                  if (stages[stages.length - 1] !== p.stage) stages.push(p.stage);
                  if (p.percent > maxPercent) maxPercent = p.percent;
                },
              });

              // Verify browser-native <video> can decode metadata & pixels of the generated Blob
              const url = URL.createObjectURL(result.blob);
              let decodedVideoWidth = 0;
              let decodedVideoHeight = 0;
              let decodedDurationSec = 0;
              let decodedNonBlankPixels = 0;
              try {
                const video = document.createElement('video');
                video.muted = true;
                video.playsInline = true;
                video.preload = 'auto';
                video.src = url;
                await new Promise((resolve, reject) => {
                  const timer = setTimeout(() => reject(new Error('video metadata timeout')), 8000);
                  video.onloadeddata = () => {
                    clearTimeout(timer);
                    resolve(true);
                  };
                  video.onerror = () => {
                    clearTimeout(timer);
                    reject(new Error('video decode error'));
                  };
                });
                decodedVideoWidth = video.videoWidth;
                decodedVideoHeight = video.videoHeight;
                decodedDurationSec = Number.isFinite(video.duration) ? video.duration : 0;

                // Paint decoded frame to probe non-blank visual content
                const probeCanvas = document.createElement('canvas');
                probeCanvas.width = 160;
                probeCanvas.height = 90;
                const pctx = probeCanvas.getContext('2d');
                pctx.drawImage(video, 0, 0, 160, 90);
                const img = pctx.getImageData(0, 0, 160, 90).data;
                for (let i = 0; i < img.length; i += 4) {
                  if (img[i] + img[i + 1] + img[i + 2] > 20) decodedNonBlankPixels += 1;
                }
                probeCanvas.width = 0;
                probeCanvas.height = 0;
              } finally {
                URL.revokeObjectURL(url);
              }

              return {
                webCodecsSupported: probe.supported,
                encoder: result.encoder,
                extension: result.extension,
                mimeType: result.mimeType,
                size: result.blob.size,
                width: result.width,
                height: result.height,
                durationMs: result.durationMs,
                elapsedMs: result.elapsedMs,
                renderedFrameCount: result.renderedFrameCount,
                stages,
                maxPercent,
                decodedVideoWidth,
                decodedVideoHeight,
                decodedDurationSec,
                decodedNonBlankPixels,
              };
            })()`);

            expect(fastExportResult.size).toBeGreaterThan(2000);
            expect(fastExportResult.width).toBe(1280);
            expect(fastExportResult.height).toBe(720);
            expect(fastExportResult.renderedFrameCount).toBeGreaterThan(15);
            expect(fastExportResult.stages).toContain('rendering');
            expect(fastExportResult.stages).toContain('finalizing');
            expect(fastExportResult.maxPercent).toBe(100);
            expect(fastExportResult.decodedVideoWidth).toBe(1280);
            expect(fastExportResult.decodedVideoHeight).toBe(720);
            expect(fastExportResult.decodedNonBlankPixels).toBeGreaterThan(100);

            if (fastExportResult.webCodecsSupported) {
              expect(fastExportResult.encoder).toBe('webcodecs');
              expect(fastExportResult.extension).toBe('mp4');
              expect(fastExportResult.mimeType).toBe('video/mp4');
              // Pure offline encoding completes well faster than the full replay playback duration
              expect(fastExportResult.elapsedMs).toBeLessThan(fastExportResult.durationMs);
              expect(fastExportResult.decodedDurationSec).toBeGreaterThan(1);
            } else {
              expect(fastExportResult.encoder).toBe('mediarecorder');
              expect(fastExportResult.mimeType).toMatch(/^video\/(mp4|webm)/);
            }

            // 2. Verify automatic MediaRecorder fallback when WebCodecs probe reports unsupported
            const fallbackResult = await page.evalJson<{
              encoder: string;
              extension: string;
              size: number;
            }>(`(async () => {
              const mod = await import('/src/features/artifacts/video-export/model/graphVideoExport.ts');
              const snapshot = ${JSON.stringify(snapshot)};
              const palette = mod.resolveGraphVideoPalette(document.documentElement, 'obsidian');
              const plan = mod.planGraphVideoKeyframes(snapshot, {
                title: 'Fallback Verification',
                speed: 2,
                locale: 'en-US',
                direction: 'LR',
              });
              const res = await mod.exportGraphReplayVideo({
                plan,
                palette,
                locale: 'en-US',
                logicalWidth: 480,
                logicalHeight: 270,
                pixelRatio: 1,
                fps: 20,
                timingScale: 0.15,
                webCodecsProbeOverride: async () => ({ supported: false, reason: 'forced-fallback-test' }),
              });
              return {
                encoder: res.encoder,
                extension: res.extension,
                size: res.blob.size,
              };
            })()`);

            expect(fallbackResult.encoder).toBe('mediarecorder');
            expect(['mp4', 'webm']).toContain(fallbackResult.extension);
            expect(fallbackResult.size).toBeGreaterThan(400);

            // 3. Verify cancellation aborts cleanly and releases every VideoFrame & VideoEncoder without leaks
            const cancelCheck = await page.evalJson<{
              cancelled: boolean;
              openVideoFrames: number;
              openEncoders: number;
            }>(`(async () => {
              const mod = await import('/src/features/artifacts/video-export/model/graphVideoExport.ts');
              const snapshot = ${JSON.stringify(snapshot)};
              const palette = mod.resolveGraphVideoPalette(document.documentElement, 'obsidian');
              const plan = mod.planGraphVideoKeyframes(snapshot, {
                title: 'Cancel Resource Test',
                speed: 1,
                locale: 'en-US',
              });

              let openVideoFrames = 0;
              let openEncoders = 0;
              const OrigVideoFrame = window.VideoFrame;
              const OrigVideoEncoder = window.VideoEncoder;

              if (typeof OrigVideoFrame === 'function') {
                window.VideoFrame = class TrackedVideoFrame extends OrigVideoFrame {
                  constructor(...args) {
                    super(...args);
                    openVideoFrames += 1;
                    this.__closed = false;
                  }
                  close() {
                    if (!this.__closed) {
                      this.__closed = true;
                      openVideoFrames -= 1;
                    }
                    return super.close();
                  }
                };
              }
              if (typeof OrigVideoEncoder === 'function') {
                window.VideoEncoder = class TrackedVideoEncoder extends OrigVideoEncoder {
                  constructor(...args) {
                    super(...args);
                    openEncoders += 1;
                    this.__closed = false;
                  }
                  close() {
                    if (!this.__closed) {
                      this.__closed = true;
                      openEncoders -= 1;
                    }
                    return super.close();
                  }
                };
              }

              const ac = new AbortController();
              let cancelled = false;
              try {
                await mod.exportGraphReplayVideo({
                  plan,
                  palette,
                  locale: 'en-US',
                  logicalWidth: 640,
                  logicalHeight: 360,
                  pixelRatio: 2,
                  fps: 30,
                  signal: ac.signal,
                  onProgress: (p) => {
                    if (p.renderedFrames >= 8) {
                      ac.abort();
                    }
                  },
                });
              } catch (err) {
                cancelled = err instanceof mod.GraphVideoExportCancelledError;
              } finally {
                if (OrigVideoFrame) window.VideoFrame = OrigVideoFrame;
                if (OrigVideoEncoder) window.VideoEncoder = OrigVideoEncoder;
              }

              return { cancelled, openVideoFrames, openEncoders };
            })()`);

            expect(cancelCheck.cancelled).toBe(true);
            expect(cancelCheck.openVideoFrames).toBe(0);
            expect(cancelCheck.openEncoders).toBe(0);

            // 4. Verify continuous 30 FPS transition rendering produces distinct animated pixels across t=0.25, t=0.55, t=1.0 and final zoom-out
            const frameDiffCheck = await page.evalJson<{
              diffMidVsStart: number;
              diffEndVsMid: number;
              diffZoomOutVsFocus: number;
            }>(`(async () => {
              const mod = await import('/src/features/artifacts/video-export/model/graphVideoExport.ts');
              const snapshot = ${JSON.stringify(snapshot)};
              const palette = mod.resolveGraphVideoPalette(document.documentElement, 'obsidian');
              const plan = mod.planGraphVideoKeyframes(snapshot, {
                title: 'Motion Frame Check',
                speed: 1,
                locale: 'en-US',
                direction: 'LR',
              });

              const canvas = document.createElement('canvas');
              canvas.width = 640;
              canvas.height = 360;
              const ctx = canvas.getContext('2d');

              const capture = (kf, opts) => {
                mod.renderGraphVideoFrame(ctx, plan, kf, palette, {
                  logicalWidth: 640,
                  logicalHeight: 360,
                  pixelRatio: 1,
                  locale: 'en-US',
                  ...opts,
                });
                return new Uint8ClampedArray(ctx.getImageData(0, 0, 640, 360).data);
              };

              const countDiff = (a, b) => {
                let changed = 0;
                for (let i = 0; i < a.length; i += 4) {
                  if (
                    Math.abs(a[i] - b[i]) +
                      Math.abs(a[i + 1] - b[i + 1]) +
                      Math.abs(a[i + 2] - b[i + 2]) >
                    18
                  ) {
                    changed += 1;
                  }
                }
                return changed;
              };

              // Keyframe with new node + new edge + group expansion
              const morphKf = plan.keyframes.find((kf) => kf.newNodeIds.includes('n-h2'));
              const fEarly = capture(morphKf, { transitionProgress: 0.2 });
              const fMid = capture(morphKf, { transitionProgress: 0.55 });
              const fDone = capture(morphKf, { transitionProgress: 1.0 });

              // Final keyframe Zoom-Out Reveal comparison
              const lastKf = plan.keyframes[plan.keyframes.length - 1];
              const fFocus = capture(lastKf, { transitionProgress: 1, holdProgress: 0, isFinalKeyframe: true });
              const fPanorama = capture(lastKf, { transitionProgress: 1, holdProgress: 1, isFinalKeyframe: true });

              canvas.width = 0;
              canvas.height = 0;

              return {
                diffMidVsStart: countDiff(fEarly, fMid),
                diffEndVsMid: countDiff(fMid, fDone),
                diffZoomOutVsFocus: countDiff(fFocus, fPanorama),
              };
            })()`);

            expect(frameDiffCheck.diffMidVsStart).toBeGreaterThan(200);
            expect(frameDiffCheck.diffEndVsMid).toBeGreaterThan(200);
            expect(frameDiffCheck.diffZoomOutVsFocus).toBeGreaterThan(400);
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1280, height: 820 } },
        );
      });
    },
    60_000,
  );
});
