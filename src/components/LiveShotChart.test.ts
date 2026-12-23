import { describe, expect, it } from 'vitest';
import { liveRunTarget, liveStepSamples, resolveSeriesVisibility } from './LiveShotChart';
import { prepSpan, stepSpans } from './stepLayer';
import { createLiveShotAccumulator } from '../liveShot';
import type { MachineSubstate } from '../snapshot';
import type { TraceVisibility } from '../prefs';

const allOn: TraceVisibility = {
  pressure: true,
  flow: true,
  weightFlow: true,
  weight: true,
  temp: true,
  targets: true,
  steps: true,
};

describe('resolveSeriesVisibility', () => {
  it('shows everything when every flag is on', () => {
    const r = resolveSeriesVisibility(allOn);
    for (const key of [1, 2, 3, 4, 5, 6, 7, 8] as const) {
      expect(r[key]).toBe(true);
    }
  });

  it('hides only the chosen primary (and its target via the AND rule)', () => {
    const r = resolveSeriesVisibility({ ...allOn, pressure: false });
    expect(r[1]).toBe(false); // pressure primary hidden
    expect(r[6]).toBe(false); // target pressure follows primary
    expect(r[2]).toBe(true);
    expect(r[7]).toBe(true); // target flow unaffected
    expect(r[8]).toBe(true); // target mix unaffected
  });

  it('master targets flag hides all three dashed series at once', () => {
    const r = resolveSeriesVisibility({ ...allOn, targets: false });
    expect(r[6]).toBe(false);
    expect(r[7]).toBe(false);
    expect(r[8]).toBe(false);
    // Primaries unchanged.
    expect(r[1]).toBe(true);
    expect(r[2]).toBe(true);
    expect(r[3]).toBe(true);
    expect(r[4]).toBe(true);
    expect(r[5]).toBe(true);
  });

  // The bug report scenario: with the targets master off, toggling a
  // primary off then back on must NOT bring its target back.
  it('re-enabling a primary while targets master is off keeps its target hidden', () => {
    // Step 1 — user turns off the master targets flag.
    const targetsOff: TraceVisibility = { ...allOn, targets: false };
    const r1 = resolveSeriesVisibility(targetsOff);
    expect(r1[6]).toBe(false);

    // Step 2 — user hides pressure.
    const pressureOff: TraceVisibility = { ...targetsOff, pressure: false };
    const r2 = resolveSeriesVisibility(pressureOff);
    expect(r2[1]).toBe(false);
    expect(r2[6]).toBe(false);

    // Step 3 — user re-enables pressure. Target pressure MUST stay hidden.
    const pressureBackOn: TraceVisibility = { ...pressureOff, pressure: true };
    const r3 = resolveSeriesVisibility(pressureBackOn);
    expect(r3[1]).toBe(true); // pressure shown
    expect(r3[6]).toBe(false); // target stays hidden — this is the regression
  });

  // The opposite of the above — when the targets master IS on, toggling
  // a primary off then back on should bring the target back along with it.
  it('re-enabling a primary while targets master is on brings its target back too', () => {
    const pressureOff: TraceVisibility = { ...allOn, pressure: false };
    expect(resolveSeriesVisibility(pressureOff)[6]).toBe(false);

    const pressureBackOn: TraceVisibility = { ...pressureOff, pressure: true };
    const r = resolveSeriesVisibility(pressureBackOn);
    expect(r[1]).toBe(true);
    expect(r[6]).toBe(true);
  });

  it('toggling one primary does not affect other primaries or their targets', () => {
    const r = resolveSeriesVisibility({ ...allOn, weightFlow: false });
    expect(r[5]).toBe(false); // weight flow hidden
    // All others untouched.
    expect(r[1]).toBe(true);
    expect(r[2]).toBe(true);
    expect(r[3]).toBe(true);
    expect(r[4]).toBe(true);
    expect(r[6]).toBe(true);
    expect(r[7]).toBe(true);
    expect(r[8]).toBe(true);
  });
});

describe('resolveSeriesVisibility — temperatures', () => {
  it('shows the coffee pair; the faded mix pair only with "Coffee and mix"', () => {
    const coffee = resolveSeriesVisibility(allOn, 'coffee');
    expect([coffee[4], coffee[8], coffee[9], coffee[10]]).toEqual([true, true, false, false]);
    const mix = resolveSeriesVisibility(allOn, 'mix');
    expect([mix[4], mix[8], mix[9], mix[10]]).toEqual([true, true, true, true]);
  });

  it('the temp toggle hides all four; targets hides both dashed ones', () => {
    const off = resolveSeriesVisibility({ ...allOn, temp: false }, 'mix');
    expect([off[4], off[8], off[9], off[10]]).toEqual([false, false, false, false]);
    const noTargets = resolveSeriesVisibility({ ...allOn, targets: false }, 'mix');
    expect([noTargets[4], noTargets[8], noTargets[9], noTargets[10]]).toEqual([true, false, true, false]);
  });
});

describe('live step layer input', () => {
  const feed = (rows: Array<[number, MachineSubstate, number, number, number]>) => {
    const acc = createLiveShotAccumulator();
    acc.start(null);
    for (const [sec, substate, profileFrame, targetPressure, targetFlow] of rows) {
      acc.append({
        tMs: sec * 1000, pressure: 0, flow: 0, weightFlow: NaN, weight: NaN, mixTemperature: 90,
        targetPressure, targetFlow, targetMixTemperature: 92, groupTemperature: 88, targetGroupTemperature: 88,
        machineTimestamp: '', substate, profileFrame,
      });
    }
    return acc.buffers;
  };

  it('has no step while warming up (a real DE1 reports the last shot\'s step then)', () => {
    const b = feed([
      [0, 'preparingForShot', 6, 0, 2],
      [3, 'preparingForShot', 6, 0, 2],
    ]);
    expect(stepSpans(liveStepSamples(b))).toEqual([]);
  });

  it('starts the steps when the shot does', () => {
    const b = feed([
      [0, 'preparingForShot', 6, 0, 2],
      [6.5, 'preinfusion', 0, 0, 7],
      [11.5, 'preinfusion', 2, 7.3, 0],
    ]);
    expect(stepSpans(liveStepSamples(b)).map((s) => [s.frame, s.t0])).toEqual([[0, 6.5], [2, 11.5]]);
    expect(prepSpan(liveStepSamples(b))).toMatchObject({ t0: 0, t1: 6.5 });
  });

  it('gives the machine\'s latest target for the running pump, none for the one it doesn\'t control', () => {
    const b = feed([
      [0, 'pouring', 4, 3, 0],
      [1, 'pouring', 4, 6.4, 0],
    ]);
    expect(liveRunTarget(b, 'pressure')).toBe(6.4);
    expect(liveRunTarget(b, 'flow')).toBeUndefined();
    expect(liveRunTarget(b, null)).toBeUndefined();
  });
});
