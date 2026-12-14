import { describe, expect, it } from 'vitest';
import { toPlainRecord } from '@shared/lib/plainRecord';
import type { SketchBlock } from '../src/features/widgets/renderers/schemaBlocks';
import {
  createRichReplayControllerState,
  cycleRichReplaySpeed,
  getActiveRichReplayStep,
  getRichReplayIntervalMs,
  isRichReplayHistorical,
  jumpRichReplayToLatest,
  pauseRichReplay,
  reconcileRichReplayMeta,
  scrubRichReplayToIndex,
  scrubRichReplayToSeq,
  stepRichReplayNext,
  stepRichReplayPrev,
  tickRichReplayPlayback,
  toggleRichReplayPlay,
} from '@features/artifacts/rich/model/richReplay';
import {
  buildRichVideoFilename,
  buildRichVideoFrameSchedule,
  computeRichCameraTarget,
  computeRichFocusBounds,
  interpolateRichCamera,
  layoutRichDocument,
  planRichVideoKeyframes,
  synthesizeSketchVideoSnapshots,
} from '@features/artifacts/video-export/model/richVideo/planner';
import {
  computeStaggeredShapeProgress,
  sliceSketchSubpaths,
  splitAndSampleSketchSvgPath,
} from '@features/artifacts/video-export/model/richVideo/sketchRenderer';
import type { RichArtifactHistoryMeta, RichArtifactStepSnapshot } from '@contracts';

function makeMeta(stepCount = 4): RichArtifactHistoryMeta {
  return {
    artifactId: 'rich-arch-demo',
    widgetId: 'com.pulsehub.artifact.rich-arch-demo',
    totalSteps: stepCount,
    minSeq: stepCount > 0 ? 1 : 0,
    latestSeq: stepCount,
    steps: Array.from({ length: stepCount }, (_, idx) => ({
      seq: idx + 1,
      ts: 1_700_000_000_000 + idx * 1_000,
      note: `Step ${idx + 1} milestone`,
      addedBlockIds: [`b-${idx + 1}`],
      addedShapeIds: idx >= 1 ? [`s-${idx}`, `s-${idx}-edge`] : [],
    })),
  };
}

function makeSnapshots(): RichArtifactStepSnapshot[] {
  const sketchStep2Shapes = [
    {
      id: 's-top',
      kind: 'rect' as const,
      x: 40,
      y: 28,
      w: 180,
      h: 70,
      text: 'Client Edge',
      color: 'blue' as const,
      fill: true,
    },
    {
      id: 's-mid',
      kind: 'rect' as const,
      x: 40,
      y: 260,
      w: 180,
      h: 70,
      text: 'Bus Gateway',
      color: 'teal' as const,
      fill: true,
    },
  ];
  const sketchStep3Shapes = [
    ...sketchStep2Shapes,
    {
      id: 's-arrow-1',
      kind: 'arrow' as const,
      x: 130,
      y: 98,
      w: 0,
      h: 162,
      points: [
        [130, 98],
        [130, 260],
      ] as [number, number][],
      color: 'accent' as const,
    },
    {
      id: 's-bot',
      kind: 'rect' as const,
      x: 40,
      y: 520,
      w: 180,
      h: 70,
      text: 'SQLite Store',
      color: 'green' as const,
      fill: true,
    },
  ];

  const baseHeader = {
    id: 'b-hdr',
    type: 'text',
    text: 'Vertical System Architecture Sketch Walkthrough',
    variant: 'h2',
  };

  return [
    {
      artifactId: 'rich-arch-demo',
      widgetId: 'com.pulsehub.artifact.rich-arch-demo',
      seq: 1,
      ts: 1_700_000_001_000,
      note: '1. Summary header',
      addedBlockIds: ['b-hdr'],
      addedShapeIds: [],
      state: {
        title: 'Architecture Walkthrough',
        blocks: [
          baseHeader,
          { id: 'b-kpi', type: 'kpi', label: 'Latency Target', value: '48 ms' },
        ],
      },
    },
    {
      artifactId: 'rich-arch-demo',
      widgetId: 'com.pulsehub.artifact.rich-arch-demo',
      seq: 2,
      ts: 1_700_000_002_000,
      note: '2. Add top + middle sketch nodes',
      addedBlockIds: ['b-sketch'],
      addedShapeIds: ['s-top', 's-mid'],
      state: {
        title: 'Architecture Walkthrough',
        blocks: [
          baseHeader,
          {
            id: 'b-sketch',
            type: 'sketch',
            title: 'Data Flow',
            width: 480,
            height: 640,
            style: 'clean',
            shapes: sketchStep2Shapes,
          },
        ],
      },
    },
    {
      artifactId: 'rich-arch-demo',
      widgetId: 'com.pulsehub.artifact.rich-arch-demo',
      seq: 3,
      ts: 1_700_000_003_000,
      note: '3. Connect flow to bottom SQLite store',
      addedBlockIds: [],
      addedShapeIds: ['s-arrow-1', 's-bot'],
      state: {
        title: 'Architecture Walkthrough',
        blocks: [
          baseHeader,
          {
            id: 'b-sketch',
            type: 'sketch',
            title: 'Data Flow',
            width: 480,
            height: 640,
            style: 'hand',
            shapes: sketchStep3Shapes,
          },
        ],
      },
    },
    {
      artifactId: 'rich-arch-demo',
      widgetId: 'com.pulsehub.artifact.rich-arch-demo',
      seq: 4,
      ts: 1_700_000_004_000,
      note: '4. Final verification alert',
      addedBlockIds: ['b-alert'],
      addedShapeIds: [],
      state: {
        title: 'Architecture Walkthrough',
        blocks: [
          baseHeader,
          {
            id: 'b-sketch',
            type: 'sketch',
            title: 'Data Flow',
            width: 480,
            height: 640,
            style: 'hand',
            shapes: sketchStep3Shapes,
          },
          {
            id: 'b-alert',
            type: 'alert',
            tone: 'success',
            title: 'All gates green',
            message: 'History persisted cleanly.',
          },
        ],
      },
    },
  ];
}

describe('richReplay state machine', () => {
  it('initializes pinned to latest idle (0 FPS) and rewinds + auto-stops on play completion', () => {
    const meta = makeMeta(4);
    let state = createRichReplayControllerState('rich-arch-demo', meta);

    expect(state.totalSteps).toBe(4);
    expect(state.activeIndex).toBe(3);
    expect(state.pinnedToLatest).toBe(true);
    expect(state.isPlaying).toBe(false);
    expect(state.animateForward).toBe(false);
    expect(state.motionEpoch).toBe(0);
    expect(isRichReplayHistorical(state)).toBe(false);

    // Clicking Play from latest rewinds to Step 1 and begins animating forward
    state = toggleRichReplayPlay(state, false);
    expect(state.isPlaying).toBe(true);
    expect(state.activeIndex).toBe(0);
    expect(state.pinnedToLatest).toBe(false);
    expect(state.animateForward).toBe(true);
    expect(state.motionEpoch).toBe(1);
    expect(state.activeAddedBlockIds).toEqual(['b-1']);
    expect(isRichReplayHistorical(state)).toBe(true);

    // Tick Step 1 -> Step 2 (only Step 2 additions animate)
    state = tickRichReplayPlayback(state, false);
    expect(state.isPlaying).toBe(true);
    expect(state.activeIndex).toBe(1);
    expect(state.animateForward).toBe(true);
    expect(state.motionEpoch).toBe(2);
    expect(state.activeAddedShapeIds).toEqual(['s-1', 's-1-edge']);

    // Tick Step 2 -> Step 3
    state = tickRichReplayPlayback(state, false);
    expect(state.isPlaying).toBe(true);
    expect(state.activeIndex).toBe(2);
    expect(state.motionEpoch).toBe(3);

    // Tick Step 3 -> Step 4 (final step auto-stops playback to maintain strict 0 FPS idle)
    state = tickRichReplayPlayback(state, false);
    expect(state.activeIndex).toBe(3);
    expect(state.pinnedToLatest).toBe(true);
    expect(state.isPlaying).toBe(false);
    expect(state.animateForward).toBe(true);
    expect(state.motionEpoch).toBe(4);
    expect(isRichReplayHistorical(state)).toBe(false);
  });

  it('animates forward steps only and renders backward scrubs statically', () => {
    let state = createRichReplayControllerState('rich-arch-demo', makeMeta(4));

    // Jump back from Step 4 -> Step 2 via scrub (backward -> NO animation)
    state = scrubRichReplayToIndex(state, 1, false);
    expect(state.activeIndex).toBe(1);
    expect(state.animateForward).toBe(false);
    expect(state.motionEpoch).toBe(0);
    expect(state.activeAddedBlockIds).toEqual([]);
    expect(state.activeAddedShapeIds).toEqual([]);

    // Step Prev Step 2 -> Step 1 (backward -> NO animation)
    state = stepRichReplayPrev(state, false);
    expect(state.activeIndex).toBe(0);
    expect(state.animateForward).toBe(false);
    expect(state.motionEpoch).toBe(0);

    // Step Next Step 1 -> Step 2 (forward -> triggers draw-in!)
    state = stepRichReplayNext(state, false);
    expect(state.activeIndex).toBe(1);
    expect(state.animateForward).toBe(true);
    expect(state.motionEpoch).toBe(1);
    expect(state.activeAddedShapeIds).toEqual(['s-1', 's-1-edge']);

    // Scrub directly to seq 4 (forward -> triggers animation and clears playing)
    state = scrubRichReplayToSeq(state, 4, false);
    expect(state.activeIndex).toBe(3);
    expect(state.pinnedToLatest).toBe(true);
    expect(state.animateForward).toBe(true);
    expect(state.motionEpoch).toBe(2);

    // Pause clears active animation flag immediately
    state = toggleRichReplayPlay(state, false);
    expect(state.isPlaying).toBe(true);
    state = pauseRichReplay(state);
    expect(state.isPlaying).toBe(false);
    expect(state.animateForward).toBe(false);
    expect(state.activeAddedShapeIds).toEqual([]);
  });

  it('respects motionDisabled and handles live updates while pinned vs historical', () => {
    let state = createRichReplayControllerState('rich-arch-demo', makeMeta(2));

    // motionDisabled blocks playback & forward animation
    state = toggleRichReplayPlay(state, true);
    expect(state.isPlaying).toBe(false);
    expect(state.animateForward).toBe(false);
    expect(state.motionEpoch).toBe(0);

    // Reconcile when pinned to latest advances cleanly and animates new step
    state = reconcileRichReplayMeta(state, makeMeta(3), false);
    expect(state.totalSteps).toBe(3);
    expect(state.activeIndex).toBe(2);
    expect(state.pinnedToLatest).toBe(true);
    expect(state.animateForward).toBe(true);
    expect(state.motionEpoch).toBe(1);
    expect(getActiveRichReplayStep(state)?.seq).toBe(3);

    // User scrubs to Step 1 (historical); incoming Step 4 preserves user's inspection position
    state = scrubRichReplayToIndex(state, 0, false);
    expect(state.pinnedToLatest).toBe(false);
    state = reconcileRichReplayMeta(state, makeMeta(4), false);
    expect(state.totalSteps).toBe(4);
    expect(state.activeIndex).toBe(0);
    expect(state.pinnedToLatest).toBe(false);

    // Jump back to latest snaps to Step 4
    state = jumpRichReplayToLatest(state, false);
    expect(state.activeIndex).toBe(3);
    expect(state.pinnedToLatest).toBe(true);

    // Speed cycle
    expect(getRichReplayIntervalMs(state.speed)).toBe(1100);
    state = cycleRichReplaySpeed(state);
    expect(state.speed).toBe(1.5);
    expect(getRichReplayIntervalMs(state.speed)).toBe(730);
    state = cycleRichReplaySpeed(state);
    expect(state.speed).toBe(2);
    expect(getRichReplayIntervalMs(state.speed)).toBe(550);
    state = cycleRichReplaySpeed(state);
    expect(state.speed).toBe(1);
  });
});

describe('richVideo planner, auto-camera pan & sketch stroke math', () => {
  it('computes vertical document layout and pans camera down to center newly added tall sketch shapes', () => {
    const snapshots = makeSnapshots();
    const step2Layout = layoutRichDocument(toPlainRecord(snapshots[1].state), 760);
    const step3Layout = layoutRichDocument(toPlainRecord(snapshots[2].state), 760);
    const step4Layout = layoutRichDocument(toPlainRecord(snapshots[3].state), 760);

    expect(step2Layout.totalHeight).toBeGreaterThan(600);
    expect(step3Layout.totalHeight).toBeGreaterThan(680);
    expect(step3Layout.shapeBoundsById['s-top']).toBeDefined();
    expect(step3Layout.shapeBoundsById['s-bot']).toBeDefined();
    expect(step3Layout.shapeBoundsById['s-bot'].minY).toBeGreaterThan(
      step3Layout.shapeBoundsById['s-top'].maxY,
    );
    expect(step4Layout.blockBoundsById['b-alert'].minY).toBeGreaterThan(
      step4Layout.blockBoundsById['b-sketch'].maxY,
    );

    const topFocus = computeRichFocusBounds(step3Layout, [], ['s-top']);
    const bottomFocus = computeRichFocusBounds(step3Layout, [], ['s-bot']);
    expect(bottomFocus.maxY).toBeGreaterThan(topFocus.maxY);

    // Stage height smaller than document height -> camera must pan downward smoothly
    const topCam = computeRichCameraTarget(step3Layout, topFocus, 720, 405);
    const bottomCam = computeRichCameraTarget(step3Layout, bottomFocus, 720, 405);
    expect(bottomCam.scrollY).toBeGreaterThan(topCam.scrollY);
    expect(topCam.scrollY).toBeGreaterThanOrEqual(0);

    const midCam = interpolateRichCamera(topCam, bottomCam, 0.5);
    expect(midCam.scrollY).toBeGreaterThan(topCam.scrollY);
    expect(midCam.scrollY).toBeLessThan(bottomCam.scrollY);
  });

  it('plans keyframes and 30fps schedule with end freeze frame & sanitized filenames', () => {
    const snapshots = makeSnapshots();
    const plan = planRichVideoKeyframes(snapshots, {
      artifactId: 'Rich Arch / Demo v2',
      speed: 1.5,
      locale: 'en-US',
    });

    expect(plan.totalSteps).toBe(4);
    expect(plan.keyframes).toHaveLength(4);
    expect(plan.keyframes[0].caption).toBe('1. Summary header');
    expect(plan.keyframes[1].addedShapeIds).toEqual(['s-top', 's-mid']);
    expect(plan.keyframes[2].addedShapeIds).toEqual(['s-arrow-1', 's-bot']);
    expect(plan.keyframes[3].holdMs).toBeGreaterThan(plan.keyframes[0].holdMs);

    const schedule = buildRichVideoFrameSchedule(plan, 30, 0.5);
    expect(schedule.length).toBeGreaterThan(20);
    expect(schedule[0].frameIndex).toBe(0);
    expect(schedule[0].timestampUs).toBe(0);
    for (let i = 1; i < schedule.length; i += 1) {
      expect(schedule[i].timestampUs).toBeGreaterThan(schedule[i - 1].timestampUs);
    }
    const last = schedule[schedule.length - 1];
    expect(last.isFinalKeyframe).toBe(true);
    expect(last.transitionProgress).toBe(1);
    expect(last.holdProgress).toBe(1);

    expect(buildRichVideoFilename('Rich Arch / Demo!', 'mp4')).toBe('rich-arch-demo-replay.mp4');
    expect(buildRichVideoFilename('demo-replay', 'webm')).toBe('demo-replay.webm');
  });

  it('samples and slices multi-subpath sketch SVG paths cleanly from 0 to 1', () => {
    const multiSubpath = 'M 10 10 L 110 10 Q 120 10 120 20 L 120 70 Z M 20 35 C 50 15 80 55 100 35';
    const sampled = splitAndSampleSketchSvgPath(multiSubpath);
    expect(sampled).toHaveLength(2);
    expect(sampled[0].totalLength).toBeGreaterThan(150);
    expect(sampled[1].totalLength).toBeGreaterThan(60);

    const zero = sliceSketchSubpaths(sampled, 0);
    expect(zero.subpaths).toHaveLength(0);
    expect(zero.headPoint).toBeNull();

    const mid = sliceSketchSubpaths(sampled, 0.5);
    expect(mid.subpaths.length).toBeGreaterThanOrEqual(1);
    expect(mid.headPoint).not.toBeNull();

    const full = sliceSketchSubpaths(sampled, 1);
    expect(full.subpaths).toHaveLength(2);
    expect(full.headPoint).not.toBeNull();

    // Staggered progress across 4 shapes
    expect(computeStaggeredShapeProgress(0, 4, 0)).toBe(0);
    expect(computeStaggeredShapeProgress(3, 4, 1)).toBe(1);
    const pFirst = computeStaggeredShapeProgress(0, 4, 0.35);
    const pLast = computeStaggeredShapeProgress(3, 4, 0.35);
    expect(pFirst).toBeGreaterThan(pLast);
  });

  it('synthesizes progressive step snapshots for a standalone sketch block', () => {
    const sketch: SketchBlock = {
      id: 'standalone-sketch',
      type: 'sketch',
      title: 'Standalone Diagram',
      width: 520,
      height: 360,
      style: 'hand',
      shapes: Array.from({ length: 6 }, (_, i) => ({
        id: `sh-${i + 1}`,
        kind: 'rect',
        x: 30 + (i % 2) * 200,
        y: 20 + Math.floor(i / 2) * 110,
        w: 140,
        h: 64,
        text: `Box ${i + 1}`,
        color: 'blue',
      })),
    };

    const snaps = synthesizeSketchVideoSnapshots(sketch, {
      artifactId: 'Standalone',
      notePrefix: 'Stroke beat',
    });
    expect(snaps.length).toBeGreaterThanOrEqual(2);
    const allAdded = snaps.flatMap((s) => s.addedShapeIds);
    expect(allAdded).toEqual(['sh-1', 'sh-2', 'sh-3', 'sh-4', 'sh-5', 'sh-6']);
    expect(snaps[0].note).toContain('Stroke beat');
    const lastShapes = (toPlainRecord(snaps[snaps.length - 1].state).blocks as SketchBlock[])[0].shapes;
    expect(lastShapes).toHaveLength(6);
  });
});
