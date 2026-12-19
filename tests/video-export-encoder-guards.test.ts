import { describe, expect, it } from 'vitest';
import {
  encodeScheduleToVideoBlob,
  probeWebCodecsMp4Support,
  type WebCodecsProbeEnv,
} from '@features/artifacts/video-export/model/graphVideo/encoder';
import type { VideoScheduleFrameBase } from '@features/artifacts/video-export/model/graphVideo/types';

function buildMinimalSchedule(count = 12): VideoScheduleFrameBase[] {
  return Array.from({ length: count }, (_, idx) => ({
    frameIndex: idx,
    totalFrames: count,
    keyframeIndex: 0,
    stepSeq: 1,
    timestampUs: idx * 33_333,
    durationUs: 33_333,
  }));
}

function makeFakeCanvasDom() {
  const fakeCtx = {} as CanvasRenderingContext2D;
  const fakeCanvas = {
    width: 0,
    height: 0,
    getContext: () => fakeCtx,
  } as unknown as HTMLCanvasElement;
  const origDocument = globalThis.document;
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => {
      if (tag === 'canvas') return fakeCanvas;
      throw new Error(`Unexpected tag: ${tag}`);
    },
  };
  return () => {
    (globalThis as unknown as { document: unknown }).document = origDocument;
  };
}

describe('L1: Video Export Encoder Stall, Timeout & Software Fallback Guards (#451)', () => {
  it('times out hung VideoEncoder.isConfigSupported probes and falls back to prefer-software', async () => {
    const FakeFrame = class {
      close() {}
    };
    const seenConfigs: Array<{ codec: string; hardwareAcceleration?: string }> = [];
    const HangingDefaultThenSoftwareEncoder = class {
      readonly state = 'configured';
      readonly encodeQueueSize = 0;
      ondequeue = null;
      configure() {}
      encode() {}
      async flush() {}
      reset() {}
      close() {}
      static isConfigSupported(cfg: { codec: string; hardwareAcceleration?: string }) {
        seenConfigs.push({
          codec: cfg.codec,
          hardwareAcceleration: cfg.hardwareAcceleration,
        });
        if (!cfg.hardwareAcceleration) {
          // Simulate hung hardware probe on broken driver
          return new Promise<{ supported: boolean }>(() => {});
        }
        return Promise.resolve({
          supported: cfg.hardwareAcceleration === 'prefer-software' && cfg.codec === 'avc1.42001f',
        });
      }
    };

    const res = await probeWebCodecsMp4Support({
      width: 1280,
      height: 720,
      fps: 30,
      probeTimeoutMs: 40,
      env: { VideoEncoder: HangingDefaultThenSoftwareEncoder, VideoFrame: FakeFrame },
    });

    expect(res.supported).toBe(true);
    expect(res.codec).toBe('avc1.42001f');
    expect(res.hardwareAcceleration).toBe('prefer-software');
    expect(seenConfigs[0].hardwareAcceleration).toBeUndefined();
    expect(seenConfigs.some((c) => c.hardwareAcceleration === 'prefer-software')).toBe(true);
  });

  it('returns webcodecs-probe-timeout cleanly when every isConfigSupported call hangs', async () => {
    const FakeFrame = class {
      close() {}
    };
    const AlwaysHangingEncoder = class {
      readonly state = 'configured';
      readonly encodeQueueSize = 0;
      ondequeue = null;
      configure() {}
      encode() {}
      async flush() {}
      reset() {}
      close() {}
      static isConfigSupported() {
        return new Promise<{ supported: boolean }>(() => {});
      }
    };

    const res = await probeWebCodecsMp4Support({
      width: 1280,
      height: 720,
      fps: 30,
      probeTimeoutMs: 30,
      env: { VideoEncoder: AlwaysHangingEncoder, VideoFrame: FakeFrame },
    });

    expect(res.supported).toBe(false);
    expect(res.reason).toBe('webcodecs-probe-timeout');
  });

  it('recovers via prefer-software WebCodecs when default VideoEncoder.flush() stalls', async () => {
    const restoreDom = makeFakeCanvasDom();
    const avcConfig = new Uint8Array([
      0x01, 0x42, 0x00, 0x1f, 0xff,
      0xe1, 0x00, 0x05, 0x67, 0x42, 0x00, 0x1f, 0xac,
      0x01, 0x00, 0x04, 0x68, 0xce, 0x3c, 0x80,
    ]);
    const keyChunk = new Uint8Array([0x00, 0x00, 0x00, 0x04, 0x65, 0x88, 0x84, 0x21]);
    const configuredAccelerations: Array<string | undefined> = [];

    const FakeFrame = class {
      close() {}
    };

    const StallingHwThenWorkingSwEncoder = class {
      state = 'unconfigured';
      encodeQueueSize = 0;
      ondequeue: ((ev: Event) => unknown) | null = null;
      private readonly outputCb: (
        chunk: {
          type: 'key' | 'delta';
          timestamp: number;
          duration?: number | null;
          byteLength: number;
          copyTo(dest: AllowSharedBufferSource): void;
        },
        meta?: { decoderConfig?: { description?: AllowSharedBufferSource } },
      ) => void;
      private isSoftware = false;

      constructor(init: {
        output: (
          chunk: {
            type: 'key' | 'delta';
            timestamp: number;
            duration?: number | null;
            byteLength: number;
            copyTo(dest: AllowSharedBufferSource): void;
          },
          meta?: { decoderConfig?: { description?: AllowSharedBufferSource } },
        ) => void;
      }) {
        this.outputCb = init.output;
      }

      configure(cfg: { hardwareAcceleration?: string }) {
        this.state = 'configured';
        this.isSoftware = cfg.hardwareAcceleration === 'prefer-software';
        configuredAccelerations.push(cfg.hardwareAcceleration);
      }

      encode(_frame: unknown, opts?: { keyFrame?: boolean }) {
        if (this.isSoftware) {
          this.outputCb(
            {
              type: opts?.keyFrame ? 'key' : 'delta',
              timestamp: 0,
              duration: 33_333,
              byteLength: keyChunk.byteLength,
              copyTo(dest) {
                new Uint8Array(
                  ArrayBuffer.isView(dest) ? dest.buffer : dest,
                  ArrayBuffer.isView(dest) ? dest.byteOffset : 0,
                  keyChunk.byteLength,
                ).set(keyChunk);
              },
            },
            { decoderConfig: { description: avcConfig } },
          );
        }
      }

      flush() {
        if (!this.isSoftware) {
          // Simulate hung flush() on hardware encoder
          return new Promise<void>(() => {});
        }
        return Promise.resolve();
      }

      reset() {}
      close() {
        this.state = 'closed';
      }

      static async isConfigSupported() {
        return { supported: true };
      }
    };

    const env: WebCodecsProbeEnv = {
      VideoEncoder: StallingHwThenWorkingSwEncoder,
      VideoFrame: FakeFrame,
    };

    try {
      const result = await encodeScheduleToVideoBlob({
        schedule: buildMinimalSchedule(4),
        totalKeyframes: 1,
        totalSteps: 1,
        logicalWidth: 320,
        logicalHeight: 180,
        pixelRatio: 1,
        fps: 30,
        webCodecsEnvOverride: env,
        webCodecsFlushTimeoutMs: 60,
        renderFrame: () => {},
      });

      expect(result.encoder).toBe('webcodecs');
      expect(result.extension).toBe('mp4');
      expect(result.blob.size).toBeGreaterThan(200);
      expect(configuredAccelerations).toEqual([undefined, 'prefer-software']);
    } finally {
      restoreDom();
    }
  });

  it('aborts stalled encodeQueueSize cleanly instead of blocking per-frame indefinitely', async () => {
    const restoreDom = makeFakeCanvasDom();
    const FakeFrame = class {
      close() {}
    };

    const StalledQueueEncoder = class {
      state = 'configured';
      encodeQueueSize = 0;
      ondequeue: ((ev: Event) => unknown) | null = null;
      configure() {
        this.state = 'configured';
      }
      encode() {
        // Queue fills up and never drains
        this.encodeQueueSize += 1;
      }
      flush() {
        return Promise.resolve();
      }
      reset() {}
      close() {
        this.state = 'closed';
      }
      static async isConfigSupported() {
        return { supported: true };
      }
    };

    try {
      await expect(
        encodeScheduleToVideoBlob({
          schedule: buildMinimalSchedule(12),
          totalKeyframes: 1,
          totalSteps: 1,
          logicalWidth: 320,
          logicalHeight: 180,
          pixelRatio: 1,
          fps: 30,
          encoderPreference: 'webcodecs',
          webCodecsEnvOverride: {
            VideoEncoder: StalledQueueEncoder,
            VideoFrame: FakeFrame,
          },
          webCodecsQueueStallTimeoutMs: 60,
          renderFrame: () => {},
        }),
      ).rejects.toThrow(/stalled while draining encode queue/i);
    } finally {
      restoreDom();
    }
  });
});
