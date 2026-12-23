import { describe, expect, it } from 'vitest';
import {
  endedColor,
  endedText,
  inferStepEnd,
  layerSteps,
  layoutStepLayer,
  PREP_FRAME,
  prepSpan,
  rulesText,
  stepSpans,
  type LayerInput,
  type LayerItem,
  type ShotSamples,
} from './stepLayer';
import { parseRuleStep, type RuleStep } from '../profile/rulesChart';

/** Samples at 10 Hz from per-sample columns. */
const samples = (cols: { frame: (number | undefined)[]; p?: number[]; f?: number[]; w?: number[] }): ShotSamples => ({
  n: cols.frame.length,
  t: (i) => i / 10,
  frame: (i) => cols.frame[i],
  pressure: (i) => cols.p?.[i] ?? 0,
  flow: (i) => cols.f?.[i] ?? 0,
  weight: (i) => cols.w?.[i] ?? NaN,
});

const step = (o: Record<string, unknown>): RuleStep => parseRuleStep({ name: 's', pump: 'flow', flow: 4, seconds: 10, ...o })!;

describe('stepSpans', () => {
  it('splits at each step change, forward only', () => {
    const s = samples({ frame: [0, 0, 0, 1, 1, 2, 2, 0, 0] });
    const sp = stepSpans(s);
    expect(sp.map((x) => [x.frame, x.i0, x.i1])).toEqual([
      [0, 0, 3],
      [1, 3, 5],
      [2, 5, 7],
    ]);
    expect(sp[0]!.t1).toBeCloseTo(0.3);
    expect(sp[2]!.t1).toBeCloseTo(0.6); // the reset to 0 isn't a step
  });

  it('skips samples with no step index and cuts the last step at the end of brewing', () => {
    const s = samples({ frame: [undefined, 0, 0, 1, 1, 1, 1] });
    const sp = stepSpans(s, 0.45);
    expect(sp).toHaveLength(2);
    expect(sp[0]!.i0).toBe(1);
    expect(sp[1]!.t1).toBeCloseTo(0.45);
  });

  it('drops the previous shot\'s step reported while preparing (real DE1 sequence)', () => {
    // From a real shot: 3 ×4 while preparingForShot, then 0, 1, 2, 3.
    const frame = [3, 3, 3, 3, 0, 0, 1, 1, 2, 2, 3, 3];
    const sp = stepSpans(samples({ frame }));
    expect(sp.map((x) => x.frame)).toEqual([0, 1, 2, 3]);
    expect(sp[0]!.i0).toBe(4);
  });

  it('still ignores the end-of-shot reset once the shot has moved on', () => {
    const sp = stepSpans(samples({ frame: [3, 3, 0, 0, 1, 1, 0, 0] }));
    expect(sp.map((x) => x.frame)).toEqual([0, 1]);
    expect(sp[1]!.i1).toBe(6);
  });

  it('is empty when no step was recorded', () => {
    expect(stepSpans(samples({ frame: [undefined, undefined] }))).toEqual([]);
  });
});

describe('prepSpan', () => {
  const prep = (flags: boolean[]): ShotSamples => ({ ...samples({ frame: flags.map(() => 0) }), preparing: (i) => flags[i]! });

  it('spans the preparing samples, up to the first sample past them', () => {
    expect(prepSpan(prep([true, true, true, false, false]))).toEqual({ frame: PREP_FRAME, t0: 0, t1: 0.3, i0: 0, i1: 3 });
  });

  it('runs to the last sample while still preparing', () => {
    expect(prepSpan(prep([true, true]))).toMatchObject({ t0: 0, t1: 0.1 });
  });

  it('is null when the shot does not start preparing, or the samples do not say', () => {
    expect(prepSpan(prep([false, true]))).toBeNull();
    expect(prepSpan(samples({ frame: [0, 0] }))).toBeNull();
  });
});

describe('inferStepEnd', () => {
  it('names the exit when the watched value crossed it at the end of the step', () => {
    const st = step({ pump: 'flow', exit: { type: 'pressure', condition: 'over', value: 3 } });
    const s = samples({ frame: [0, 0, 0, 0, 1], p: [0.5, 1.5, 2.4, 3.1, 3.2] });
    expect(inferStepEnd(st, s, stepSpans(s)[0]!)).toBe('exit');
  });

  it('finds an exit that shows only after the step change (real DE1 lag)', () => {
    // Real shot: "preinfusion" (exit >4 bar, max 18 s) left after 0.6 s here;
    // the recorded pressure reads 3.2 at its last sample, 4.2 one sample later.
    const st = step({ seconds: 18, exit: { type: 'pressure', condition: 'over', value: 4 } });
    const s = samples({ frame: [0, 0, 0, 0, 0, 0, 1, 1, 1], p: [1.7, 1.9, 2.2, 2.4, 2.7, 3.2, 3.7, 4.2, 4.3] });
    expect(inferStepEnd(st, s, stepSpans(s)[0]!)).toBe('exit');
  });

  it('credits the time to a step that ran its full length, even if the next step crosses its exit', () => {
    const st = step({ seconds: 0.5, exit: { type: 'pressure', condition: 'over', value: 4 } });
    const s = samples({ frame: [0, 0, 0, 0, 0, 0, 1, 1], p: [1, 1, 1, 1, 1, 1, 5, 6] });
    expect(inferStepEnd(st, s, stepSpans(s)[0]!)).toBe('time');
  });

  it('handles an "under" exit', () => {
    const st = step({ exit: { type: 'flow', condition: 'under', value: 2.2 } });
    const s = samples({ frame: [0, 0, 0, 1], f: [4, 3, 2.1, 2] });
    expect(inferStepEnd(st, s, stepSpans(s)[0]!)).toBe('exit');
  });

  it('names the step weight when the cup gained it in the step', () => {
    const st = step({ weight: 3.6 });
    const s = samples({ frame: [0, 0, 0, 1], w: [10, 11, 12.5, 13.6] });
    expect(inferStepEnd(st, s, stepSpans(s)[0]!)).toBe('weight');
  });

  it('names the step volume from the flow over the step', () => {
    const st = step({ volume: 2 });
    // 8 mL/s × 0.3 s = 2.4 mL
    const s = samples({ frame: [0, 0, 0, 1], f: [8, 8, 8, 8] });
    expect(inferStepEnd(st, s, stepSpans(s)[0]!)).toBe('volume');
  });

  it('names the time when the step ran its full length', () => {
    const st = step({ seconds: 0.3 });
    const s = samples({ frame: [0, 0, 0, 1] });
    expect(inferStepEnd(st, s, stepSpans(s)[0]!)).toBe('time');
  });

  it('says nothing when no rule fits (e.g. the shot was stopped mid-step)', () => {
    const st = step({ seconds: 30, exit: { type: 'pressure', condition: 'over', value: 9 } });
    const s = samples({ frame: [0, 0, 0, 0], p: [1, 2, 3, 4] });
    expect(inferStepEnd(st, s, stepSpans(s)[0]!)).toBeNull();
    expect(inferStepEnd(null, s, stepSpans(s)[0]!)).toBeNull();
  });
});

describe('text', () => {
  it('writes the rules short, time last', () => {
    expect(rulesText(step({ exit: { type: 'pressure', condition: 'over', value: 3 }, volume: 100, seconds: 12 }))).toBe('>3 bar · 100 mL · 12 s');
    expect(rulesText(step({ exit: { type: 'flow', condition: 'under', value: 2.2 }, seconds: 127 }))).toBe('<2.2 mL/s · 127 s');
    expect(rulesText(step({ weight: 3.6, seconds: 6 }))).toBe('3.6 g · 6 s');
    expect(rulesText(step({ seconds: 6 }))).toBe('6 s');
  });

  it('writes what ended a step, with no "ended" word, in its value colour', () => {
    const st = step({ exit: { type: 'pressure', condition: 'over', value: 3 }, weight: 3.6, volume: 100, seconds: 5 });
    expect(endedText(st, 'exit')).toBe('>3 bar');
    expect(endedText(st, 'weight')).toBe('3.6 g');
    expect(endedText(st, 'volume')).toBe('100 mL');
    expect(endedText(st, 'time')).toBe('5 s');
    expect(endedColor(st, 'exit')).toBe('#56a774');
    expect(endedColor(st, 'weight')).toBe('#bf944a');
    expect(endedColor(st, 'time')).toBe('#9a9a9a');
  });
});

describe('layerSteps', () => {
  it('keeps the machine step index even for steps it cannot parse', () => {
    const steps = layerSteps([{ name: 'a', seconds: 0 }, { name: 'b', pump: 'flow', flow: 4, seconds: 5 }]);
    expect(steps.map((s) => s.name)).toEqual(['a', 'b']);
    expect(steps[0]!.rule).toBeNull();
    expect(steps[1]!.rule?.seconds).toBe(5);
  });
});

describe('layoutStepLayer', () => {
  const profileSteps = layerSteps([
    { name: 'Fill', pump: 'flow', flow: 8, seconds: 12, volume: 100, exit: { type: 'pressure', condition: 'over', value: 3 } },
    { name: 'Pour', pump: 'pressure', pressure: 9, seconds: 30, temperature: 92 },
  ]);
  // 1 s = 10 px from x = 40; values 0–12 over y 50…290.
  const base = (o: Partial<LayerInput>): LayerInput => ({
    spans: [
      { frame: 0, t0: 0, t1: 6, i0: 0, i1: 60 },
      { frame: 1, t0: 6, t1: 15, i0: 60, i1: 150 },
    ],
    steps: profileSteps,
    ends: ['exit', null],
    running: true,
    active: 1,
    rules: true,
    now: 15,
    aheadEnd: 25,
    X: (t) => 40 + t * 10,
    Y: (v) => 290 - v * 20,
    plot: { left: 40, top: 50, right: 640, bottom: 290 },
    shotTarget: '36 g',
    measure: (txt) => txt.length * 7,
    ...o,
  });
  const texts = (items: LayerItem[], role?: string) =>
    items.filter((i): i is Extract<LayerItem, { kind: 'text' }> => i.kind === 'text' && (!role || i.role === role));

  it('rules, live: running rules after now, the ended reason at its step end, no time row', () => {
    const { over, under } = layoutStepLayer(base({}));
    const run = texts(over, 'running');
    expect(run.map((t) => t.text)).toEqual(['30 s']);
    expect(run[0]!.x).toBe(40 + 150 + 6); // just after now
    const ended = texts(over, 'ended');
    expect(ended.map((t) => t.text)).toEqual(['>3 bar']);
    expect(ended[0]!.x + '>3 bar'.length * 7).toBe(40 + 60 - 5); // ends at its step's end
    expect(texts(over, 'time')).toEqual([]);
    expect(texts(over, 'exit').map((t) => t.text)).toEqual(['>3']);
    // Fill's >3 bar zone: a light tint from the top down to 3 bar.
    expect(under.filter((i) => i.kind === 'rect' && !i.radius)).toHaveLength(1);
    expect(texts(over, 'temp').map((t) => t.text)).toEqual(['92°']);
    expect(texts(over, 'shot').map((t) => t.text)).toEqual(['shot stops at 36 g']);
    // the running step's target ahead of now, ending at the room ahead
    // (Pour is a fast step: it holds.)
    const ahead = under.find((i) => i.kind === 'line' && i.alpha === 0.3);
    expect(ahead).toMatchObject({ x1: 190, x2: 290, y1: 290 - 9 * 20, y2: 290 - 9 * 20, width: 1, dash: [5, 4] });
  });

  it('separate lanes: each value\'s zone, limit and line ahead sit in its own lane', () => {
    // Pressure lane y 50…150 (0–12), flow lane y 170…230 (0–10), temperature lane
    // 250…290 (75–100 °C).
    const lanes = {
      pressure: { top: 50, bottom: 150, Y: (v: number) => 150 - (v / 12) * 100 },
      flow: { top: 170, bottom: 230, Y: (v: number) => 230 - (v / 10) * 60 },
    };
    const tempY = (c: number) => 290 - ((c - 75) / 25) * 40;
    const { over, under } = layoutStepLayer(base({ lanes, tempY }));
    // Fill's >3 bar exit: from the pressure lane's top down to 3 bar in it.
    const zone = under.find((i) => i.kind === 'rect' && !i.radius) as Extract<LayerItem, { kind: 'rect' }>;
    expect(zone).toMatchObject({ y: 50, h: 150 - 25 - 50 });
    // Pour holds 9 bar ahead of now: in the pressure lane.
    const ahead = under.find((i) => i.kind === 'line' && i.alpha === 0.3);
    expect(ahead).toMatchObject({ y1: 150 - 75, y2: 150 - 75 });
    // 92° written in the temperature lane.
    expect(texts(over, 'temp')[0]!.y).toBeCloseTo(tempY(92) - 6);
  });

  it('a flow limit hatches the flow lane; no temperature labels when it is hidden', () => {
    const limited = layerSteps([
      { name: 'Pour', pump: 'pressure', pressure: 9, seconds: 30, temperature: 92, limiter: { value: 3.5, range: 0.2 } },
    ]);
    const lanes = {
      pressure: { top: 50, bottom: 150, Y: (v: number) => 150 - (v / 12) * 100 },
      flow: { top: 170, bottom: 230, Y: (v: number) => 230 - (v / 10) * 60 },
    };
    const { over, under } = layoutStepLayer(
      base({ steps: limited, spans: [{ frame: 0, t0: 0, t1: 15, i0: 0, i1: 150 }], ends: [null], active: 0, lanes, tempY: null }),
    );
    const hatch = under.find((i) => i.kind === 'hatch') as Extract<LayerItem, { kind: 'hatch' }>;
    expect(hatch).toMatchObject({ y: 170, h: 230 - 3.5 * 6 - 170 });
    expect(texts(over, 'limit')[0]!.y).toBe(170 + 14);
    expect(texts(over, 'temp')).toEqual([]);
  });

  it('carries the machine\'s target ahead of now, not the profile\'s', () => {
    const { under } = layoutStepLayer(base({ runTarget: 6 }));
    const ahead = under.find((i) => i.kind === 'line' && i.alpha === 0.3);
    expect(ahead).toMatchObject({ y1: 290 - 6 * 20, y2: 290 - 6 * 20 }); // Pour's profile value is 9
  });

  it('a smooth step: ramps from the target at now toward its value at its max time', () => {
    const smooth = layerSteps([
      { name: 'Fill', pump: 'flow', flow: 8, seconds: 12 },
      { name: 'Pour', pump: 'pressure', pressure: 9, seconds: 30, transition: 'smooth' },
    ]);
    // Pour runs 6–36 s; at now = 15 the target is 6, ramping to 9 by 36 s.
    // The window ends at 25 s: 6 + 3 × (10 / 21).
    const { under } = layoutStepLayer(base({ steps: smooth, runTarget: 6 }));
    const ahead = under.find((i) => i.kind === 'line' && i.alpha === 0.3)!;
    expect(ahead).toMatchObject({ x1: 190, x2: 290, y1: 290 - 6 * 20 });
    expect((290 - (ahead as { y2: number }).y2) / 20).toBeCloseTo(6 + 3 * (10 / 21));
  });

  it('the running text ends at now when there is no room after it', () => {
    const { over } = layoutStepLayer(base({ now: 59.5, aheadEnd: 60 }));
    const run = texts(over, 'running')[0]!;
    expect(run.x + run.text.length * 7).toBeLessThanOrEqual(40 + 595 - 6);
  });

  it('simple: max time per step, no zones, temperatures, running text or reasons', () => {
    const { over, under } = layoutStepLayer(base({ rules: false, aheadEnd: undefined }));
    expect(texts(over, 'time').map((t) => t.text)).toEqual(['≤12 s', '30 s']);
    expect(texts(over, 'running')).toEqual([]);
    expect(texts(over, 'ended')).toEqual([]);
    expect(texts(over, 'exit')).toEqual([]);
    expect(texts(over, 'temp')).toEqual([]);
    // Exit zones are the rects without the band's rounded corners.
    expect(under.some((i) => i.kind === 'rect' && !i.radius)).toBe(false);
    expect(texts(over, 'shot')).toHaveLength(1);
  });

  it('shows the active step name in full, white and bold', () => {
    const { over } = layoutStepLayer(base({}));
    const names = texts(over, 'name');
    expect(names.find((n) => n.text === 'Pour')).toMatchObject({ fill: '#fff', weight: 700 });
    expect(names.find((n) => n.text === 'Fill')).toMatchObject({ weight: 600 });
  });

  it('review: every finished reason, nothing running, an end divider', () => {
    const { over } = layoutStepLayer(
      base({ running: false, active: -1, now: undefined, aheadEnd: undefined, ends: ['exit', 'time'], endSec: 15 }),
    );
    expect(texts(over, 'ended').map((t) => t.text)).toEqual(['>3 bar', '30 s']);
    expect(texts(over, 'running')).toEqual([]);
    expect(over.filter((i) => i.kind === 'line')).toHaveLength(2); // one divider + the end
  });

  it('drops an ended reason that would run into the previous one', () => {
    const { over } = layoutStepLayer(
      base({
        running: false,
        active: -1,
        spans: [
          { frame: 0, t0: 0, t1: 0.5, i0: 0, i1: 5 },
          { frame: 1, t0: 0.5, t1: 1, i0: 5, i1: 10 },
        ],
        ends: ['exit', 'time'],
      }),
    );
    expect(texts(over, 'ended')).toHaveLength(1);
  });

  describe('the preparing phase', () => {
    const prepFirst = (o: Partial<LayerInput> = {}) =>
      base({
        spans: [
          { frame: PREP_FRAME, t0: 0, t1: 6.5, i0: 0, i1: 65 },
          { frame: 0, t0: 6.5, t1: 12, i0: 65, i1: 120 },
          { frame: 1, t0: 12, t1: 20, i0: 120, i1: 200 },
        ],
        ends: [null, 'exit', null],
        active: 2,
        now: 20,
        aheadEnd: 30,
        ...o,
      });
    const prepBand = (items: LayerItem[]) => items.find((i) => i.kind === 'rect' && i.radius && i.x === 40 + 1);

    it('gets a grey band, its name in grey and how long it took', () => {
      const { over, under } = layoutStepLayer(prepFirst());
      expect(prepBand(under)).toMatchObject({ fill: '#9a9a9a', alpha: 0.1 });
      expect(texts(over, 'name').find((t) => t.text === 'Preparing')).toMatchObject({ fill: '#999', weight: 600 });
      const took = texts(over, 'ended').find((t) => t.text === '6.5 s')!;
      expect(took.x + '6.5 s'.length * 7).toBe(40 + 65 - 5); // ends at its end
    });

    it('while it is happening: bold white, stronger band, nothing in the step row', () => {
      const { over, under } = layoutStepLayer(
        base({ spans: [{ frame: PREP_FRAME, t0: 0, t1: 3, i0: 0, i1: 30 }], ends: [null], active: 0, now: 3, aheadEnd: undefined }),
      );
      expect(prepBand(under)).toMatchObject({ alpha: 0.22 });
      expect(texts(over, 'name')).toMatchObject([{ text: 'Preparing', fill: '#fff', weight: 700 }]);
      expect(texts(over, 'ended')).toEqual([]);
      expect(texts(over, 'running')).toEqual([]);
    });

    it('simple: how long it took, where the steps show their max time', () => {
      const { over } = layoutStepLayer(prepFirst({ rules: false, aheadEnd: undefined }));
      expect(texts(over, 'time').map((t) => t.text)).toEqual(['6.5 s', '≤12 s', '30 s']);
    });

    it('too narrow: no step number in place of its name, no time that does not fit', () => {
      const { over } = layoutStepLayer(
        prepFirst({
          spans: [
            { frame: PREP_FRAME, t0: 0, t1: 1, i0: 0, i1: 10 },
            { frame: 0, t0: 1, t1: 12, i0: 10, i1: 120 },
            { frame: 1, t0: 12, t1: 20, i0: 120, i1: 200 },
          ],
        }),
      );
      expect(texts(over, 'name').map((t) => t.text)).not.toContain('0');
      expect(texts(over, 'ended').map((t) => t.text)).not.toContain('1.0 s');
    });
  });
});
