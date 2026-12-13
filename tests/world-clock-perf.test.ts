import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileLogicModule } from '../src/features/widgets/sandbox/logicCompiler';
import { LOGIC_TIMEOUT_MS } from '../src/features/widgets/sandbox/WorkerHost';

interface WorldClockZoneRow {
  zone: string;
  label: string;
  time: string;
  day: string;
  inWorkHours: boolean;
  ok: boolean;
}

function loadWorldClockModule() {
  const logicPath = path.resolve(
    process.cwd(),
    'widgets/com.pulsehub.world-clock/logic.js',
  );
  const code = fs.readFileSync(logicPath, 'utf8');
  return compileLogicModule(code);
}

describe('world-clock logic formatting and sandbox budget (#316)', () => {
  it('formats 24h and 12h clocks, day strings, work-hour flags, and invalid zones accurately', () => {
    const mod = loadWorldClockModule();
    expect(typeof mod.onEvent).toBe('function');

    const utcMidnightTs = Date.parse('2026-12-10T00:05:00Z');
    const res24 = mod.onEvent!(
      { topic: 'clock.world', payload: { nowMs: utcMidnightTs }, ts: utcMidnightTs },
      {},
      {
        zones: 'UTC,America/Los_Angeles,Asia/Tokyo,Invalid/Zone',
        use24Hour: true,
        milestoneLabel: 'v0.1.15',
        milestoneIso: '2026-12-31T16:00:00Z',
      },
      { locale: 'en-US' },
    ) as { zones: WorldClockZoneRow[]; blocks: Array<{ type: string }> };

    expect(res24.blocks.some((b) => b.type === 'table')).toBe(true);
    expect(res24.zones).toEqual([
      {
        zone: 'UTC',
        label: 'UTC',
        time: '00:05',
        day: 'Thu, Dec 10',
        inWorkHours: false,
        ok: true,
      },
      {
        zone: 'America/Los_Angeles',
        label: 'US West (SF)',
        time: '16:05',
        day: 'Wed, Dec 09',
        inWorkHours: true,
        ok: true,
      },
      {
        zone: 'Asia/Tokyo',
        label: 'Tokyo (JST)',
        time: '09:05',
        day: 'Thu, Dec 10',
        inWorkHours: true,
        ok: true,
      },
      {
        zone: 'Invalid/Zone',
        label: 'Zone',
        time: '--:--',
        day: '',
        inWorkHours: false,
        ok: false,
      },
    ]);

    const utcNoonTs = Date.parse('2026-12-10T12:05:00Z');
    const res12 = mod.onEvent!(
      { topic: 'clock.world', payload: { nowMs: utcNoonTs }, ts: utcNoonTs },
      {},
      {
        zones: 'UTC,America/Los_Angeles',
        use24Hour: false,
      },
      { locale: 'en-US' },
    ) as { zones: WorldClockZoneRow[] };

    expect(res12.zones[0]).toMatchObject({
      zone: 'UTC',
      time: '12:05 pm',
      inWorkHours: true,
      ok: true,
    });
    expect(res12.zones[1]).toMatchObject({
      zone: 'America/Los_Angeles',
      time: '04:05 am',
      inWorkHours: false,
      ok: true,
    });
  });

  it('executes well inside LOGIC_TIMEOUT_MS (50ms) across 6 timezones after ICU init', () => {
    const mod = loadWorldClockModule();
    const ts = Date.parse('2026-12-10T14:30:00Z');
    const config = {
      zones:
        'America/Los_Angeles,America/New_York,Europe/London,Europe/Berlin,Asia/Tokyo,Asia/Shanghai',
      use24Hour: true,
    };

    // Warm once (matching logic-sandbox.worker.ts boot pre-warm)
    mod.onEvent!({ topic: 'clock.world', payload: { nowMs: ts }, ts }, {}, config, {
      locale: 'en-US',
    });

    const t0 = performance.now();
    const out = mod.onEvent!(
      { topic: 'clock.world', payload: { nowMs: ts }, ts },
      {},
      config,
      { locale: 'zh-CN' },
    ) as { zones: WorldClockZoneRow[] };
    const elapsedMs = performance.now() - t0;

    expect(out.zones).toHaveLength(6);
    expect(out.zones.every((z) => z.ok)).toBe(true);
    expect(elapsedMs).toBeLessThan(LOGIC_TIMEOUT_MS / 2);
  });
});
