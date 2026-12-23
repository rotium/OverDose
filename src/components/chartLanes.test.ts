import { describe, expect, it } from 'vitest';
import { axisTicks, laneLayout, laneRange, scaleRanges, temperatureSeries } from './chartLanes';

describe('lanes', () => {
  // Where a value lands, as a fraction of the plot height from the bottom.
  const frac = (v: number, [lo, hi]: [number, number]) => (v - lo) / (hi - lo);

  it('shared: one 0–12 ruler; temperature 0–120 °C is the old ÷10', () => {
    expect(scaleRanges('shared', true)).toEqual({ y: [0, 12], yf: [0, 12], yt: [0, 120] });
    expect(axisTicks('shared', true).map((t) => t.label)).toEqual(['0', '3', '6', '9', '12']);
  });

  it('a lane\'s range puts its values in its slice of the plot', () => {
    const l = laneLayout(true);
    const r = scaleRanges('separate', true);
    expect(frac(0, r.y)).toBeCloseTo(l.pressure.lo);
    expect(frac(12, r.y)).toBeCloseTo(l.pressure.hi);
    expect(frac(0, r.yf)).toBeCloseTo(l.flow.lo);
    expect(frac(10, r.yf)).toBeCloseTo(l.flow.hi);
    expect(frac(75, r.yt)).toBeCloseTo(0);
    expect(frac(100, r.yt)).toBeCloseTo(l.temp!.hi);
    expect(laneRange({ lo: 0, hi: 1, min: 0, max: 12, ticks: [] })).toEqual([0, 12]);
  });

  it('lanes never overlap, with or without the temperature lane', () => {
    for (const show of [true, false]) {
      const l = laneLayout(show);
      expect(l.flow.hi).toBeLessThan(l.pressure.lo);
      if (l.temp) expect(l.temp.hi).toBeLessThan(l.flow.lo);
    }
    expect(laneLayout(false).temp).toBeNull();
  });

  it('separate: each lane\'s ticks, placed on the shared axis, temperature with °', () => {
    const ticks = axisTicks('separate', true);
    // A lower lane's top tick is left out: it would sit on the lane above's 0.
    expect(ticks.map((t) => t.label)).toEqual(['80°', '90°', '0', '5', '0', '4', '8', '12']);
    const r = scaleRanges('separate', true);
    const five = ticks.find((t) => t.label === '5')!;
    // The flow lane's "5" sits where 5 mL/s is drawn.
    expect(frac(five.at, r.y)).toBeCloseTo(frac(5, r.yf));
    expect(axisTicks('separate', false).some((t) => t.label.endsWith('°'))).toBe(false);
  });
});

describe('temperatureSeries', () => {
  const at = <T,>(xs: T[]) => (i: number) => xs[i];

  it('the coffee pair and the mix pair; a missing or 0 target is a gap', () => {
    const s = temperatureSeries(2, at([86, 88]), at([88, 0]), at([95, 94]), at([98, undefined]));
    expect(s).toEqual({ coffee: [86, 88], coffeeTarget: [88, null], mix: [95, 94], mixTarget: [98, null] });
  });

  it('no coffee reading at all: the mix pair takes the coffee\'s place', () => {
    const s = temperatureSeries(2, at([0, 0]), at([undefined, undefined]), at([95, 94]), at([98, 97]));
    expect(s.coffee).toEqual([95, 94]);
    expect(s.coffeeTarget).toEqual([98, 97]);
    expect(s.mix.every(Number.isNaN)).toBe(true);
    expect(s.mixTarget).toEqual([null, null]);
  });
});
