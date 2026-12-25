import { describe, expect, it } from 'vitest';
import {
  buildShotChartData,
  seriesShow,
  shotEndSec,
  shotSamples,
  shotStepBoundaries,
} from './ShotMiniChart';
import { prepSpan, stepSpans } from './stepLayer';
import { DEFAULT_TRACE_VISIBILITY } from '../prefs';
import type { GatewayShotMeasurement, GatewayShotRecord } from '../api';

const measure = (
  over: Partial<GatewayShotMeasurement['machine']> & {
    weight?: number;
    weightFlow?: number;
  } = {},
): GatewayShotMeasurement => ({
  machine: {
    timestamp: over.timestamp ?? '2026-06-14T09:00:00.000Z',
    flow: over.flow ?? 0,
    pressure: over.pressure ?? 0,
    mixTemperature: over.mixTemperature ?? 90,
    groupTemperature: over.groupTemperature ?? 0,
    targetGroupTemperature: over.targetGroupTemperature,
    profileFrame: over.profileFrame,
    targetFlow: over.targetFlow,
    targetPressure: over.targetPressure,
    targetMixTemperature: over.targetMixTemperature,
    state: over.state,
  },
  scale: over.weight != null ? { weight: over.weight, weightFlow: over.weightFlow } : undefined,
});

const rec = (measurements: GatewayShotMeasurement[]): GatewayShotRecord =>
  ({ id: 's', timestamp: '', measurements }) as GatewayShotRecord;

describe('buildShotChartData', () => {
  it('returns 11 aligned arrays (time + 5 solid + 3 dashed targets + the mix pair)', () => {
    const data = buildShotChartData(rec([measure()]));
    expect(data).toHaveLength(11);
  });

  it('returns 11 empty arrays for a record with no measurements', () => {
    const data = buildShotChartData(rec([]));
    expect(data).toHaveLength(11);
    expect(data.every((a) => (a as number[]).length === 0)).toBe(true);
  });

  it('extracts target setpoints with the same transforms as their primary', () => {
    const data = buildShotChartData(
      rec([
        measure({
          pressure: 9,
          flow: 2,
          mixTemperature: 93,
          targetPressure: 8.5,
          targetFlow: 2.2,
          targetMixTemperature: 92,
        }),
      ]),
    ) as number[][];
    // idx 6 = target pressure (raw), 7 = target flow (raw), 8 = the coffee
    // target (°C) — here the mix target, as the record has no coffee reading.
    expect(data[6]![0]).toBe(8.5);
    expect(data[7]![0]).toBeCloseTo(2.2);
    expect(data[8]![0]).toBe(92);
  });

  it('draws the coffee pair (°C), with the mix pair alongside', () => {
    const data = buildShotChartData(
      rec([measure({ mixTemperature: 95, targetMixTemperature: 98, groupTemperature: 87.5, targetGroupTemperature: 88 })]),
    ) as (number | null)[][];
    expect([data[4]![0], data[8]![0], data[9]![0], data[10]![0]]).toEqual([87.5, 88, 95, 98]);
  });

  it('without any coffee reading (older records) the mix pair stands in for it', () => {
    const data = buildShotChartData(rec([measure({ mixTemperature: 95, targetMixTemperature: 98 })])) as (number | null)[][];
    expect([data[4]![0], data[8]![0]]).toEqual([95, 98]);
    expect(data[9]![0]).toBeNaN();
    expect(data[10]![0]).toBeNull();
  });

  // null, not NaN: uPlot gaps only on null and joins across NaN with a line.
  it('emits null for missing target setpoints (older records) so the line gaps', () => {
    const data = buildShotChartData(rec([measure({ pressure: 9 })]));
    expect(data[6]![0]).toBeNull();
    expect(data[7]![0]).toBeNull();
    expect(data[8]![0]).toBeNull();
  });

  it('gaps the target a step does not control (the DE1 sends 0 for it)', () => {
    const data = buildShotChartData(
      rec([
        measure({ targetPressure: 0, targetFlow: 8 }), // flow step
        measure({ targetPressure: 6, targetFlow: 0 }), // pressure step
        measure({ targetPressure: 0, targetFlow: 0 }), // really holds 0
      ]),
    );
    expect(data[6]![0]).toBeNull();
    expect(data[7]![0]).toBe(8);
    expect(data[6]![1]).toBe(6);
    expect(data[7]![1]).toBeNull();
    expect(data[6]![2]).toBe(0);
    expect(data[7]![2]).toBe(0);
  });

  it('emits NaN weight when a frame had no scale', () => {
    const data = buildShotChartData(rec([measure({ pressure: 9 })])) as number[][];
    expect(Number.isNaN(data[3]![0]!)).toBe(true);
  });
});

describe('shotStepBoundaries', () => {
  const at = (sec: number, frame: number) =>
    measure({
      timestamp: new Date(2026, 5, 14, 9, 0, sec).toISOString(),
      profileFrame: frame,
    });

  it('returns a boundary at each profileFrame transition, in shot-seconds', () => {
    const b = shotStepBoundaries(
      rec([at(0, 0), at(5, 0), at(10, 1), at(20, 2), at(25, 2)]),
    );
    expect(b.map((x) => x.frame)).toEqual([1, 2]);
    expect(b[0]!.xSec).toBeCloseTo(10);
    expect(b[1]!.xSec).toBeCloseTo(20);
  });

  it('is empty when no frame ever changes', () => {
    expect(shotStepBoundaries(rec([at(0, 0), at(5, 0), at(10, 0)]))).toEqual([]);
  });

  it('skips measurements without a recorded frame', () => {
    // No profileFrame on any sample → no boundaries.
    expect(
      shotStepBoundaries(rec([measure(), measure(), measure()])),
    ).toEqual([]);
  });

  it('ignores a backward frame jump (the end-of-shot reset → idle)', () => {
    // 0→1→2 then a reset to 0: only the two forward entries are boundaries,
    // never the backward → so no bogus "step 0" label at the end.
    const b = shotStepBoundaries(
      rec([at(0, 0), at(10, 1), at(20, 2), at(26, 0)]),
    );
    expect(b.map((x) => x.frame)).toEqual([1, 2]);
  });
});

describe('shotEndSec', () => {
  const iso = (sec: number) => new Date(2026, 5, 14, 9, 0, sec).toISOString();
  const sample = (sec: number, frame: number, substate?: string, state = 'espresso') =>
    measure({
      timestamp: iso(sec),
      profileFrame: frame,
      ...(substate
        ? { state: { state, substate } as GatewayShotMeasurement['machine']['state'] }
        : {}),
    });

  it('returns the first pouringDone time (substate, primary signal)', () => {
    const r = rec([
      sample(0, 0, 'preinfusion'),
      sample(10, 1, 'pouring'),
      sample(25, 1, 'pouringDone'),
      sample(28, 0, 'idle', 'idle'),
    ]);
    expect(shotEndSec(r)).toBeCloseTo(25);
  });

  it('returns the time the machine left espresso when there is no pouringDone', () => {
    const r = rec([
      sample(0, 0, 'preinfusion'),
      sample(10, 1, 'pouring'),
      sample(24, 0, 'idle', 'idle'),
    ]);
    expect(shotEndSec(r)).toBeCloseTo(24);
  });

  it('falls back to the backward profileFrame jump when samples carry no state', () => {
    const r = rec([
      measure({ timestamp: iso(0), profileFrame: 0 }),
      measure({ timestamp: iso(10), profileFrame: 1 }),
      measure({ timestamp: iso(20), profileFrame: 2 }),
      measure({ timestamp: iso(26), profileFrame: 0 }),
    ]);
    expect(shotEndSec(r)).toBeCloseTo(26);
  });

  it('a real DE1 shot that never logged its end: no end, not the leftover step', () => {
    // The first samples still carry the previous shot's last step (6).
    const r = rec([
      sample(0, 6, 'preparingForShot'),
      sample(6.5, 0, 'preinfusion'),
      sample(11.5, 2, 'preinfusion'),
      sample(12.5, 3, 'pouring'),
      sample(22.8, 6, 'pouring'),
    ]);
    expect(shotEndSec(r)).toBeNull();
  });

  it('without state, ignores the step back from the leftover first step', () => {
    const r = rec([
      measure({ timestamp: iso(0), profileFrame: 6 }),
      measure({ timestamp: iso(6), profileFrame: 0 }),
      measure({ timestamp: iso(12), profileFrame: 2 }),
      measure({ timestamp: iso(30), profileFrame: 0 }),
    ]);
    expect(shotEndSec(r)).toBeCloseTo(30);
  });

  it('returns null when the shot only advances (no detectable tail)', () => {
    const r = rec([
      measure({ timestamp: iso(0), profileFrame: 0 }),
      measure({ timestamp: iso(10), profileFrame: 1 }),
      measure({ timestamp: iso(20), profileFrame: 2 }),
    ]);
    expect(shotEndSec(r)).toBeNull();
  });
});

describe('shotSamples', () => {
  const iso = (sec: number) => new Date(2026, 5, 14, 9, 0, sec).toISOString();
  const sample = (sec: number, frame: number, substate: string) =>
    measure({ timestamp: iso(sec), profileFrame: frame, state: { state: 'espresso', substate } as GatewayShotMeasurement['machine']['state'] });

  it('has no step while preparing, and the preparing phase as its own span', () => {
    const s = shotSamples(
      rec([sample(0, 0, 'preparingForShot'), sample(3, 0, 'preparingForShot'), sample(6, 0, 'preinfusion'), sample(9, 1, 'pouring')]),
    );
    expect(stepSpans(s).map((sp) => [sp.frame, sp.t0])).toEqual([[0, 6], [1, 9]]);
    expect(prepSpan(s)).toMatchObject({ t0: 0, t1: 6 });
  });
});

describe('seriesShow', () => {
  it('shows every series (solid + targets) by default', () => {
    const s = seriesShow(DEFAULT_TRACE_VISIBILITY);
    for (let i = 1; i <= 8; i++) expect(s[i]).toBe(true);
  });

  it('hides all dashed targets when the targets master is off', () => {
    const s = seriesShow({ ...DEFAULT_TRACE_VISIBILITY, targets: false });
    // Solids stay on…
    expect(s[1]).toBe(true);
    expect(s[2]).toBe(true);
    expect(s[4]).toBe(true);
    // …targets (6 pressure, 7 flow, 8 mix) go off.
    expect(s[6]).toBe(false);
    expect(s[7]).toBe(false);
    expect(s[8]).toBe(false);
  });

  it('hides a target when its primary trace is hidden', () => {
    const s = seriesShow({ ...DEFAULT_TRACE_VISIBILITY, pressure: false });
    expect(s[1]).toBe(false); // primary pressure
    expect(s[6]).toBe(false); // its target follows, even with targets master on
    expect(s[7]).toBe(true); // flow target unaffected
  });
});
