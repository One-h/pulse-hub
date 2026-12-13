export type FpsTier = 0 | 15 | 30 | 60;

export const FRAME_BUDGET_60_MS = 8;
export const FRAME_BUDGET_30_MS = 16;
export const DOWNGRADE_CONSECUTIVE_FRAMES = 3;

export interface FrameBudgetSnapshot {
  fpsTier: FpsTier;
  windowHidden: boolean;
  needsNextFrame: boolean;
  consecutiveSlowFrames: number;
  consecutiveSevereFrames: number;
  performanceWarning: boolean;
}

/**
 * Pure state machine enforcing Pulse Hub's low-resource rendering guardrails:
 * - 0 FPS when window is hidden or render() returns false (On-Demand RAF)
 * - 60fps target (<= 8ms), downgrades to 30fps after 3 consecutive > 8ms frames,
 *   downgrades to 15fps with warning after 3 consecutive > 16ms frames.
 */
export class FrameBudgetController {
  private fpsTier: FpsTier = 60;
  private windowHidden = false;
  private needsNextFrame = false;
  private consecutiveSlowFrames = 0;
  private consecutiveSevereFrames = 0;
  private performanceWarning = false;

  public setWindowHidden(hidden: boolean): void {
    this.windowHidden = hidden;
  }

  public wake(): void {
    this.needsNextFrame = true;
  }

  public shouldScheduleNextFrame(): boolean {
    return !this.windowHidden && this.needsNextFrame;
  }

  public getEffectiveFps(): FpsTier {
    if (!this.shouldScheduleNextFrame()) {
      return 0;
    }
    return this.fpsTier;
  }

  public getMinFrameIntervalMs(): number {
    const fps = this.getEffectiveFps();
    if (fps === 0) return Infinity;
    return 1000 / fps;
  }

  public recordFrame(durationMs: number, needsNextFrame: boolean): FrameBudgetSnapshot {
    this.needsNextFrame = needsNextFrame;

    if (durationMs > FRAME_BUDGET_30_MS) {
      this.consecutiveSevereFrames += 1;
      this.consecutiveSlowFrames += 1;
    } else if (durationMs > FRAME_BUDGET_60_MS) {
      this.consecutiveSlowFrames += 1;
      this.consecutiveSevereFrames = 0;
    } else {
      this.consecutiveSlowFrames = 0;
      this.consecutiveSevereFrames = 0;
    }

    if (this.consecutiveSevereFrames >= DOWNGRADE_CONSECUTIVE_FRAMES) {
      this.fpsTier = 15;
      this.performanceWarning = true;
    } else if (this.consecutiveSlowFrames >= DOWNGRADE_CONSECUTIVE_FRAMES && this.fpsTier > 30) {
      this.fpsTier = 30;
    }

    return this.snapshot();
  }

  public snapshot(): FrameBudgetSnapshot {
    return {
      fpsTier: this.getEffectiveFps(),
      windowHidden: this.windowHidden,
      needsNextFrame: this.needsNextFrame,
      consecutiveSlowFrames: this.consecutiveSlowFrames,
      consecutiveSevereFrames: this.consecutiveSevereFrames,
      performanceWarning: this.performanceWarning,
    };
  }
}
