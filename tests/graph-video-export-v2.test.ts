import { describe, expect, it } from 'vitest';
import {
  buildGraphVideoFrameSchedule,
  probeWebCodecsMp4Support,
  resolveGraphVideoEncoderStrategy,
  WEBCODECS_H264_CODECS_HD,
  WEBCODECS_H264_CODECS_SD,
} from '@features/artifacts/video-export/model/graphVideo/encoder';
import {
  computeGlobalGraphCamera,
  computeSmartCameraTarget,
  interpolateCameraTransform,
  interpolateGraphSceneLayout,
  interpolateSampledPaths,
  resolveFrameCameraTransform,
  sampleSvgPath,
  sliceSampledPath,
} from '@features/artifacts/video-export/model/graphVideo/motion';
import {
  buildAvcDecoderConfigurationRecord,
  convertAnnexBToAvcc,
  MinimalMp4Muxer,
} from '@features/artifacts/video-export/model/graphVideo/mp4Muxer';
import { planGraphVideoKeyframes } from '@features/artifacts/video-export/model/graphVideo/planner';
import { DEFAULT_VIDEO_FPS } from '@features/artifacts/video-export/model/graphVideo/types';
import type { GraphArtifactSnapshot, GraphOpRecord } from '@contracts';
import { enUS } from '@shared/i18n/en-US';
import { zhCN } from '@shared/i18n/zh-CN';

function makeMultiStageLargeSnapshot(): GraphArtifactSnapshot {
  const ops: GraphOpRecord[] = [
    {
      seq: 1,
      branchId: 'main',
      ts: 1_700_000_001_000,
      actor: 'Agent',
      op: { op: 'upsert_group', id: 'g-intake', title: '1. Signal Intake', tone: 'info' },
    },
    {
      seq: 2,
      branchId: 'main',
      ts: 1_700_000_001_005,
      actor: 'Agent',
      op: { op: 'upsert_group', id: 'g-hypotheses', title: '2. Hypotheses', tone: 'accent' },
    },
    {
      seq: 3,
      branchId: 'main',
      ts: 1_700_000_001_010,
      actor: 'Agent',
      op: { op: 'upsert_group', id: 'g-experiments', title: '3. Experiments', tone: 'warning' },
    },
    {
      seq: 4,
      branchId: 'main',
      ts: 1_700_000_001_015,
      actor: 'Agent',
      op: { op: 'upsert_group', id: 'g-rollout', title: '4. Resolution', tone: 'success' },
    },
    {
      seq: 5,
      branchId: 'main',
      ts: 1_700_000_002_000,
      actor: 'Agent',
      note: 'Capture tail latency spike',
      op: {
        op: 'add_node',
        id: 'n-alert',
        title: 'P99 Latency Spike',
        summary: 'Checkout latency jumped 4x',
        status: 'exploring',
        groupId: 'g-intake',
        fileRef: 'src/checkout/handler.ts:42',
      },
    },
    {
      seq: 6,
      branchId: 'main',
      ts: 1_700_000_003_000,
      actor: 'Agent',
      note: 'Branch into two hypotheses',
      op: {
        op: 'add_node',
        id: 'n-h1',
        title: 'Redis Hot Key',
        summary: 'Single partition saturation',
        status: 'exploring',
        groupId: 'g-hypotheses',
      },
    },
    {
      seq: 7,
      branchId: 'main',
      ts: 1_700_000_003_010,
      actor: 'Agent',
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
      actor: 'Agent',
      note: 'Add second hypothesis inside same group (causes group expansion)',
      op: {
        op: 'add_node',
        id: 'n-h2',
        title: 'DB Pool Starvation',
        summary: 'Wait queue > 200ms on bursts',
        status: 'active',
        groupId: 'g-hypotheses',
      },
    },
    {
      seq: 9,
      branchId: 'main',
      ts: 1_700_000_004_010,
      actor: 'Agent',
      op: {
        op: 'add_edge',
        from: 'n-alert',
        to: 'n-h2',
        kind: 'spawns',
        label: 'alt',
      },
    },
    {
      seq: 10,
      branchId: 'main',
      ts: 1_700_000_005_000,
      actor: 'Agent',
      note: 'Rule out Redis hypothesis',
      op: {
        op: 'update_node',
        id: 'n-h1',
        status: 'rejected',
        reason: 'Redis CPU stayed under 12%',
      },
    },
    {
      seq: 11,
      branchId: 'main',
      ts: 1_700_000_006_000,
      actor: 'Agent',
      note: 'Run load replay experiment',
      op: {
        op: 'add_node',
        id: 'n-exp',
        title: 'Synthetic Burst Replay',
        summary: 'Reproduced pool wait queue at 60 RPS',
        status: 'verified',
        groupId: 'g-experiments',
      },
    },
    {
      seq: 12,
      branchId: 'main',
      ts: 1_700_000_006_010,
      actor: 'Agent',
      op: {
        op: 'add_edge',
        from: 'n-h2',
        to: 'n-exp',
        kind: 'supports',
        label: 'repro',
      },
    },
    {
      seq: 13,
      branchId: 'main',
      ts: 1_700_000_007_000,
      actor: 'Agent',
      op: {
        op: 'mark_milestone',
        title: 'Root Cause Verified',
        summary: 'Confirmed pool cap bottleneck under burst load',
      },
    },
    {
      seq: 14,
      branchId: 'main',
      ts: 1_700_000_008_000,
      actor: 'Agent',
      note: 'Ship adaptive connection pool & circuit breaker',
      op: {
        op: 'add_node',
        id: 'n-fix',
        title: 'Adaptive Pool + Backpressure',
        summary: 'Dynamic max connections with fast shed',
        status: 'decided',
        groupId: 'g-rollout',
      },
    },
    {
      seq: 15,
      branchId: 'main',
      ts: 1_700_000_008_010,
      actor: 'Agent',
      op: {
        op: 'add_edge',
        from: 'n-exp',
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

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(bytes[offset + i]);
  }
  return out;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

describe('L1: Living Graph Video Export 2.0 — Motion, Smart Camera, WebCodecs & MP4 Muxer', () => {
  it('interpolates adjacent keyframe layouts smoothly without jumps, pops in new nodes, and triggers status ripples', () => {
    const plan = planGraphVideoKeyframes(makeMultiStageLargeSnapshot(), {
      title: 'Checkout Latency',
      locale: 'en-US',
      direction: 'LR',
    });

    // Keyframe adding n-h2 inside g-hypotheses expands g-hypotheses height & shifts layout smoothly
    const expandKf = plan.keyframes.find((kf) => kf.newNodeIds.includes('n-h2'));
    expect(expandKf).toBeDefined();
    expect(expandKf?.prevLayout).not.toBeNull();

    const prevGroup = expandKf!.prevLayout!.groups.find((g) => g.id === 'g-hypotheses')!;
    const nextGroup = expandKf!.layout.groups.find((g) => g.id === 'g-hypotheses')!;
    expect(nextGroup.h).toBeGreaterThan(prevGroup.h);

    const frameStart = interpolateGraphSceneLayout(expandKf!, 0);
    const frameMid = interpolateGraphSceneLayout(expandKf!, 0.5);
    const frameEnd = interpolateGraphSceneLayout(expandKf!, 1);

    // Existing group morphs smoothly from prevGroup.h -> nextGroup.h
    const grpStart = frameStart.groups.find((g) => g.group.id === 'g-hypotheses')!;
    const grpMid = frameMid.groups.find((g) => g.group.id === 'g-hypotheses')!;
    const grpEnd = frameEnd.groups.find((g) => g.group.id === 'g-hypotheses')!;
    expect(grpStart.h).toBeCloseTo(prevGroup.h, 2);
    expect(grpMid.h).toBeGreaterThan(prevGroup.h);
    expect(grpMid.h).toBeLessThan(nextGroup.h);
    expect(grpEnd.h).toBeCloseTo(nextGroup.h, 2);
    expect(grpMid.isMorphed).toBe(true);

    // Newly added node n-h2 starts elastic pop-in at scale ~0.86 and settles cleanly at 1.0
    const nodeStart = frameStart.nodes.find((n) => n.nodeLayout.node.id === 'n-h2')!;
    const nodeMid = frameMid.nodes.find((n) => n.nodeLayout.node.id === 'n-h2')!;
    const nodeEnd = frameEnd.nodes.find((n) => n.nodeLayout.node.id === 'n-h2')!;
    expect(nodeStart.isNew).toBe(true);
    expect(nodeStart.scale).toBeCloseTo(0.86, 2);
    expect(nodeStart.alpha).toBe(0);
    expect(nodeMid.scale).toBeGreaterThan(0.95);
    expect(nodeMid.alpha).toBeGreaterThan(0.5);
    expect(nodeEnd.scale).toBeCloseTo(1.0, 3);
    expect(nodeEnd.alpha).toBeCloseTo(1.0, 3);

    // Status transition keyframe (n-h1 exploring -> rejected) emits expanding semantic ripple
    const statusKf = plan.keyframes.find((kf) => kf.statusChangedNodeIds.includes('n-h1'));
    expect(statusKf).toBeDefined();
    const statusMid = interpolateGraphSceneLayout(statusKf!, 0.45);
    const h1Mid = statusMid.nodes.find((n) => n.nodeLayout.node.id === 'n-h1')!;
    expect(h1Mid.statusChanged).toBe(true);
    expect(h1Mid.prevStatus).toBe('exploring');
    expect(h1Mid.rippleProgress).toBeCloseTo(0.45, 3);
    expect(h1Mid.isNew).toBe(false);
  });

  it('samples Bézier and orthogonal SVG paths accurately, slices progressive edge draw with pulse head, and morphs existing paths', () => {
    const cubicPath = 'M 100 120 C 180 120, 220 260, 320 260';
    const sampled = sampleSvgPath(cubicPath, 24);
    expect(sampled.points.length).toBeGreaterThan(20);
    expect(sampled.totalLength).toBeGreaterThan(250);
    expect(sampled.points[0]).toEqual({ x: 100, y: 120 });
    expect(sampled.points[sampled.points.length - 1]).toEqual({ x: 320, y: 260 });

    // Monotonic cumulative arc lengths
    for (let i = 1; i < sampled.cumulativeLengths.length; i += 1) {
      expect(sampled.cumulativeLengths[i]).toBeGreaterThanOrEqual(sampled.cumulativeLengths[i - 1]);
    }

    const slice0 = sliceSampledPath(sampled, 0);
    const sliceHalf = sliceSampledPath(sampled, 0.5);
    const sliceFull = sliceSampledPath(sampled, 1);

    expect(slice0.headPoint).toEqual({ x: 100, y: 120 });
    expect(sliceHalf.headPoint.x).toBeGreaterThan(150);
    expect(sliceHalf.headPoint.x).toBeLessThan(270);
    expect(sliceHalf.points.length).toBeGreaterThan(2);
    expect(sliceHalf.points.length).toBeLessThan(sliceFull.points.length);
    expect(sliceFull.headPoint).toEqual({ x: 320, y: 260 });

    // Rounded orthogonal path (M/L/Q) sampling
    const orthoPath = 'M 10 20 L 90 20 Q 100 20 100 30 L 100 90';
    const sampledOrtho = sampleSvgPath(orthoPath, 12);
    expect(sampledOrtho.totalLength).toBeGreaterThan(140);
    expect(sampledOrtho.points[sampledOrtho.points.length - 1]).toEqual({ x: 100, y: 90 });

    // Path morphing between two curves produces intermediate midpoint curve
    const shiftedPath = sampleSvgPath('M 100 200 C 180 200, 220 340, 320 340', 24);
    const morphed = interpolateSampledPaths(sampled, shiftedPath, 0.5, 24);
    expect(morphed.points[0].y).toBeCloseTo(160, 1);
    expect(morphed.points[morphed.points.length - 1].y).toBeCloseTo(300, 1);

    // Verify new edge in scene layout exhibits progressive draw + pulse + late arrow reveal
    const plan = planGraphVideoKeyframes(makeMultiStageLargeSnapshot(), {
      locale: 'en-US',
      direction: 'LR',
    });
    const edgeKf = plan.keyframes.find((kf) => kf.newEdgeIds.length > 0)!;
    const edgeId = edgeKf.newEdgeIds[0];

    const earlyEdge = interpolateGraphSceneLayout(edgeKf, 0.15).edges.find(
      (e) => e.edgeLayout.edge.id === edgeId,
    )!;
    const midEdge = interpolateGraphSceneLayout(edgeKf, 0.52).edges.find(
      (e) => e.edgeLayout.edge.id === edgeId,
    )!;
    const doneEdge = interpolateGraphSceneLayout(edgeKf, 1).edges.find(
      (e) => e.edgeLayout.edge.id === edgeId,
    )!;

    expect(earlyEdge.isNew).toBe(true);
    expect(earlyEdge.drawProgress).toBeLessThan(0.2);
    expect(earlyEdge.arrowAlpha).toBe(0);
    expect(midEdge.drawProgress).toBeGreaterThan(0.25);
    expect(midEdge.drawProgress).toBeLessThan(0.85);
    expect(midEdge.pulseAlpha).toBeGreaterThan(0.5);
    expect(doneEdge.drawProgress).toBe(1);
    expect(doneEdge.arrowAlpha).toBe(1);
    expect(doneEdge.pulseAlpha).toBe(0);
  });

  it('focuses early/mid camera tightly on active nodes and executes ending Zoom-Out Reveal to global panorama', () => {
    const plan = planGraphVideoKeyframes(makeMultiStageLargeSnapshot(), {
      locale: 'en-US',
      direction: 'LR',
    });

    const stageW = 960;
    const stageH = 432;
    const globalCam = computeGlobalGraphCamera(plan.worldBounds, stageW, stageH);

    // 4 wide groups make global fit zoomed out well below 0.9
    expect(globalCam.scale).toBeLessThan(0.85);

    const earlyNodeKf = plan.keyframes.find((kf) => kf.newNodeIds.includes('n-alert'))!;
    const finalKf = plan.keyframes[plan.keyframes.length - 1];

    const earlyCam = computeSmartCameraTarget(earlyNodeKf, plan.worldBounds, stageW, stageH);
    const finalFocusCam = computeSmartCameraTarget(finalKf, plan.worldBounds, stageW, stageH);

    // Early focus camera zooms in much closer than global panorama for readable typography
    expect(earlyCam.scale).toBeGreaterThan(globalCam.scale * 1.15);
    expect(earlyCam.scale).toBeLessThanOrEqual(1.12);

    // Camera interpolation moves smoothly in world-center space
    const midCam = interpolateCameraTransform(earlyCam, finalFocusCam, 0.5, stageW, stageH);
    expect(midCam.scale).toBeCloseTo((earlyCam.scale + finalFocusCam.scale) / 2, 2);

    // Ending Zoom-Out Reveal pulls smoothly from finalFocusCam back to globalCam during final hold
    const holdStartCam = resolveFrameCameraTransform({
      prevCamera: earlyCam,
      targetCamera: finalFocusCam,
      globalCamera: globalCam,
      transitionProgress: 1,
      holdProgress: 0,
      isFinalKeyframe: true,
      stageWidth: stageW,
      stageHeight: stageH,
    });
    const holdMidCam = resolveFrameCameraTransform({
      prevCamera: earlyCam,
      targetCamera: finalFocusCam,
      globalCamera: globalCam,
      transitionProgress: 1,
      holdProgress: 0.4,
      isFinalKeyframe: true,
      stageWidth: stageW,
      stageHeight: stageH,
    });
    const holdEndCam = resolveFrameCameraTransform({
      prevCamera: earlyCam,
      targetCamera: finalFocusCam,
      globalCamera: globalCam,
      transitionProgress: 1,
      holdProgress: 1,
      isFinalKeyframe: true,
      stageWidth: stageW,
      stageHeight: stageH,
    });

    expect(holdStartCam).toEqual(finalFocusCam);
    if (finalFocusCam.scale > globalCam.scale + 0.02) {
      expect(holdMidCam.scale).toBeLessThan(finalFocusCam.scale);
      expect(holdMidCam.scale).toBeGreaterThan(globalCam.scale);
    }
    expect(holdEndCam.scale).toBeCloseTo(globalCam.scale, 3);
    expect(holdEndCam.x).toBeCloseTo(globalCam.x, 1);
    expect(holdEndCam.y).toBeCloseTo(globalCam.y, 1);
  });

  it('probes WebCodecs H.264 configs accurately and selects MediaRecorder fallback when unavailable', async () => {
    // 1. Unavailable when VideoEncoder/VideoFrame missing
    const noWc = await probeWebCodecsMp4Support({
      env: { VideoEncoder: null, VideoFrame: null },
    });
    expect(noWc.supported).toBe(false);
    expect(noWc.reason).toBe('webcodecs-unavailable');

    // 2. HD (1920x1080) probes Level 4.0 candidates first
    const hdProbed: string[] = [];
    const FakeFrame = class {
      close() {}
    };
    const FakeHdEncoder = class {
      readonly state = 'configured';
      readonly encodeQueueSize = 0;
      ondequeue = null;
      configure() {}
      encode() {}
      async flush() {}
      reset() {}
      close() {}
      static async isConfigSupported(cfg: { codec: string; avc?: { format: string } }) {
        hdProbed.push(`${cfg.codec}:${cfg.avc?.format ?? 'none'}`);
        return { supported: cfg.codec === 'avc1.4d0028' && cfg.avc?.format === 'avc' };
      }
    };
    const hdRes = await probeWebCodecsMp4Support({
      width: 1920,
      height: 1080,
      fps: 30,
      env: { VideoEncoder: FakeHdEncoder, VideoFrame: FakeFrame },
    });
    expect(hdRes.supported).toBe(true);
    expect(hdRes.codec).toBe('avc1.4d0028');
    expect(hdRes.avcFormat).toBe('avc');
    expect(hdProbed[0]).toBe(`${WEBCODECS_H264_CODECS_HD[0]}:avc`);

    // 3. SD (<=720p) probes avc1.42001f first and falls back to annexb when avc is rejected
    const sdProbed: string[] = [];
    const FakeSdEncoder = class extends FakeHdEncoder {
      static override async isConfigSupported(cfg: { codec: string; avc?: { format: string } }) {
        sdProbed.push(`${cfg.codec}:${cfg.avc?.format ?? 'none'}`);
        return { supported: cfg.codec === 'avc1.42001f' && cfg.avc?.format === 'annexb' };
      }
    };
    const sdRes = await probeWebCodecsMp4Support({
      width: 1280,
      height: 720,
      fps: 30,
      env: { VideoEncoder: FakeSdEncoder, VideoFrame: FakeFrame },
    });
    expect(sdRes.supported).toBe(true);
    expect(sdRes.codec).toBe('avc1.42001f');
    expect(sdRes.avcFormat).toBe('annexb');
    expect(sdProbed[0]).toBe(`${WEBCODECS_H264_CODECS_SD[0]}:avc`);

    // 4. Unified strategy prefers WebCodecs MP4, falls back to MediaRecorder when unsupported
    const preferWc = await resolveGraphVideoEncoderStrategy({
      webCodecsProbe: async () => ({ supported: true, codec: 'avc1.640028', width: 1920, height: 1080 }),
      mediaRecorderProbe: () => ({ mimeType: 'video/webm;codecs=vp9', extension: 'webm' }),
    });
    expect(preferWc?.mode).toBe('webcodecs');

    const fallbackMr = await resolveGraphVideoEncoderStrategy({
      webCodecsProbe: async () => ({ supported: false, reason: 'no-supported-h264-config' }),
      mediaRecorderProbe: () => ({ mimeType: 'video/webm;codecs=vp9', extension: 'webm' }),
    });
    expect(fallbackMr?.mode).toBe('mediarecorder');
    expect(fallbackMr?.mediaRecorderFormat?.extension).toBe('webm');

    const forcedMr = await resolveGraphVideoEncoderStrategy({
      preference: 'mediarecorder',
      webCodecsProbe: async () => ({ supported: true, codec: 'avc1.640028' }),
      mediaRecorderProbe: () => ({ mimeType: 'video/mp4', extension: 'mp4' }),
    });
    expect(forcedMr?.mode).toBe('mediarecorder');

    const neitherSupported = await resolveGraphVideoEncoderStrategy({
      webCodecsProbe: async () => ({ supported: false }),
      mediaRecorderProbe: () => null,
    });
    expect(neitherSupported).toBeNull();
  });

  it('builds a deterministic 30 FPS frame schedule with monotonic timestamps and final zoom-out hold frames', () => {
    const plan = planGraphVideoKeyframes(makeMultiStageLargeSnapshot(), {
      locale: 'en-US',
      speed: 1,
    });
    const schedule = buildGraphVideoFrameSchedule(plan, DEFAULT_VIDEO_FPS, 1);

    expect(DEFAULT_VIDEO_FPS).toBe(30);
    expect(schedule.length).toBeGreaterThan(100);
    expect(schedule[0].frameIndex).toBe(0);
    expect(schedule[0].timestampUs).toBe(0);
    expect(schedule[0].durationUs).toBe(Math.round(1_000_000 / 30));

    for (let i = 1; i < schedule.length; i += 1) {
      expect(schedule[i].timestampUs).toBeGreaterThan(schedule[i - 1].timestampUs);
      expect(schedule[i].totalFrames).toBe(schedule.length);
    }

    const finalHoldFrames = schedule.filter((f) => f.isFinalKeyframe && f.holdProgress > 0);
    expect(finalHoldFrames.length).toBeGreaterThanOrEqual(6);
    expect(finalHoldFrames[finalHoldFrames.length - 1].holdProgress).toBe(1);
  });

  it('muxes valid fast-start ISO-BMFF MP4 containers for both AVCC and Annex-B H.264 streams', () => {
    // 1. AVCC path with explicit avcDecoderConfig
    const avcConfig = new Uint8Array([
      0x01, 0x64, 0x00, 0x28, 0xff,
      0xe1, 0x00, 0x05, 0x67, 0x64, 0x00, 0x28, 0xac,
      0x01, 0x00, 0x04, 0x68, 0xee, 0x3c, 0x80,
    ]);
    const keyChunk = new Uint8Array([0x00, 0x00, 0x00, 0x04, 0x65, 0x88, 0x84, 0x21]);
    const deltaChunk = new Uint8Array([0x00, 0x00, 0x00, 0x04, 0x41, 0x9a, 0x22, 0x10]);

    const muxer = new MinimalMp4Muxer({ width: 1920, height: 1080 });
    muxer.addVideoChunk({
      data: keyChunk,
      isKeyFrame: true,
      timestampUs: 0,
      durationUs: 33_333,
      avcDecoderConfig: avcConfig,
    });
    muxer.addVideoChunk({
      data: deltaChunk,
      isKeyFrame: false,
      timestampUs: 33_333,
      durationUs: 33_333,
    });

    const mp4 = muxer.finalize();
    expect(mp4.byteLength).toBeGreaterThan(200);

    // Top-level boxes must appear in Fast-Start order: ftyp -> moov -> mdat
    const ftypSize = readUint32BE(mp4, 0);
    expect(readAscii(mp4, 4, 4)).toBe('ftyp');
    const moovSize = readUint32BE(mp4, ftypSize);
    expect(readAscii(mp4, ftypSize + 4, 4)).toBe('moov');
    const mdatOffset = ftypSize + moovSize;
    expect(readAscii(mp4, mdatOffset + 4, 4)).toBe('mdat');
    const mdatSize = readUint32BE(mp4, mdatOffset);
    expect(mdatSize).toBe(8 + keyChunk.byteLength + deltaChunk.byteLength);
    expect(mdatOffset + mdatSize).toBe(mp4.byteLength);

    // Verify keyChunk & deltaChunk bytes sit verbatim inside mdat payload
    expect(Array.from(mp4.subarray(mdatOffset + 8, mdatOffset + 16))).toEqual(Array.from(keyChunk));
    expect(Array.from(mp4.subarray(mdatOffset + 16, mdatOffset + 24))).toEqual(
      Array.from(deltaChunk),
    );

    // 2. Annex-B conversion & avcC synthesis
    const annexB = new Uint8Array([
      0x00, 0x00, 0x00, 0x01, 0x67, 0x42, 0xe0, 0x28, 0xda,
      0x00, 0x00, 0x00, 0x01, 0x68, 0xce, 0x3c, 0x80,
      0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x84, 0x21,
    ]);
    const converted = convertAnnexBToAvcc(annexB);
    expect(converted.spsList).toHaveLength(1);
    expect(converted.ppsList).toHaveLength(1);
    expect(readUint32BE(converted.avccData, 0)).toBe(4); // IDR NALU length
    const builtAvcC = buildAvcDecoderConfigurationRecord(converted.spsList, converted.ppsList);
    expect(builtAvcC).not.toBeNull();
    expect(builtAvcC![0]).toBe(1);
    expect(builtAvcC![1]).toBe(0x42);
    expect(builtAvcC![3]).toBe(0x28);

    const annexMuxer = new MinimalMp4Muxer({ width: 1280, height: 720 });
    annexMuxer.addVideoChunk({
      data: annexB,
      isKeyFrame: true,
      timestampUs: 0,
      durationUs: 33_333,
    });
    const annexMp4 = annexMuxer.finalize();
    expect(readAscii(annexMp4, 4, 4)).toBe('ftyp');
  });

  it('keeps new bilingual export progress copy free of internal technical jargon', () => {
    const forbiddenJargon = [
      'WebCodecs',
      'VideoEncoder',
      'MediaRecorder',
      'ISO-BMFF',
      'H.264',
      'avc1',
      'OffscreenCanvas',
      '0 FPS',
      '--ph-',
      'IPC',
    ];
    for (const dict of [zhCN.artifactGraph.videoExport, enUS.artifactGraph.videoExport]) {
      const samples = [
        dict.exportingFrameProgress(42, 120, 285),
        dict.finalizingProgress,
      ];
      for (const text of samples) {
        expect(text.trim().length).toBeGreaterThan(0);
        for (const jargon of forbiddenJargon) {
          expect(text).not.toContain(jargon);
        }
      }
    }
  });
});
