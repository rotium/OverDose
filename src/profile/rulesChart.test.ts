import { describe, expect, it } from 'vitest';
import {
  buildRulesChart,
  canEndEarly,
  parseRuleSteps,
  parseShotTargets,
  simpleOptions,
  type ChartItem,
  type TextRole,
} from './rulesChart';
import { DEFAULT_PROFILE_CHART, type ProfileChartOptions } from '../prefs';

// Shaped like the default "Adaptive v2" profile's first steps: a flow fill
// that ends on pressure > 3 (or 100 mL), a pressure step that ends on flow
// < 3 with a flow limit, then two plain timed steps with the same exit.
const STEPS = [
  { name: 'Fill', pump: 'flow', transition: 'fast', seconds: 12, flow: 8, pressure: 3, temperature: 93, volume: 100, weight: 0, exit: { type: 'pressure', condition: 'over', value: 3 }, limiter: { value: 0, range: 0.6 } },
  { name: 'Compress', pump: 'pressure', transition: 'smooth', seconds: 6, pressure: 9, flow: 0, temperature: 93, volume: 100, weight: 4, exit: { type: 'flow', condition: 'under', value: 3 }, limiter: { value: 3.5, range: 0.6 } },
  { name: 'Hold', pump: 'pressure', transition: 'fast', seconds: 20, pressure: 9, temperature: 88, volume: 0, weight: 0, exit: { type: 'flow', condition: 'under', value: 3 } },
  { name: 'Decline', pump: 'pressure', transition: 'smooth', seconds: 30, pressure: 6, temperature: 88 },
];
const TARGETS = { weight: 36, volume: 40 };

const opts = (over: Partial<ProfileChartOptions> = {}): ProfileChartOptions => ({
  ...DEFAULT_PROFILE_CHART,
  ...over,
});
const texts = (items: ChartItem[], role: TextRole) =>
  items.filter((i): i is Extract<ChartItem, { kind: 'text' }> => i.kind === 'text' && i.role === role).map((i) => i.text);
const count = (items: ChartItem[], pred: (i: ChartItem) => boolean) => items.filter(pred).length;

describe('parseRuleSteps', () => {
  it('reads every rule, and numeric strings as numbers', () => {
    const [fill, compress] = parseRuleSteps([
      { ...STEPS[0], seconds: '12.00', volume: '100', exit: { type: 'pressure', condition: 'over', value: '3.00' } },
      STEPS[1],
    ]);
    expect(fill).toMatchObject({ seconds: 12, volume: 100, weight: 0, limit: 0, exit: { on: 'pressure', over: true, value: 3 } });
    expect(compress).toMatchObject({ weight: 4, limit: 3.5, exit: { on: 'flow', over: false, value: 3 } });
  });

  it('ignores an exit with no positive value, and skips 0 s steps', () => {
    const steps = parseRuleSteps([
      { name: 'a', pump: 'flow', flow: 2, seconds: 5, exit: { type: 'pressure', condition: 'over', value: 0 } },
      { name: 'skip', pump: 'flow', flow: 2, seconds: 0 },
    ]);
    expect(steps).toHaveLength(1);
    expect(steps[0]!.exit).toBeUndefined();
    expect(canEndEarly(steps[0]!)).toBe(false);
  });

  it('reads shot targets', () => {
    expect(parseShotTargets({ target_weight: '36', target_volume: 0 })).toEqual({ weight: 36, volume: 0 });
  });
});

describe('buildRulesChart', () => {
  const steps = parseRuleSteps(STEPS);

  it('labels exits and limits, max time and step rules, and the shot target', () => {
    const { items } = buildRulesChart(steps, TARGETS, opts(), 1000);
    // Steps 2 and 3 share "flow < 3" → printed once.
    expect(texts(items, 'exit')).toEqual(['>3', '<3']);
    expect(texts(items, 'limit')).toEqual(['max 3.5']);
    expect(texts(items, 'time')).toEqual(['≤12 s', '≤6 s', '≤20 s', '30 s']);
    expect(texts(items, 'rules')).toEqual(['100 mL', '4 g · 100 mL']);
    expect(texts(items, 'shot')).toEqual(['shot stops at 36 g / 40 mL']);
    expect(texts(items, 'name')).toEqual(['Fill', 'Compress', 'Hold', 'Decline']);
  });

  it('repeat: every step labels each exit; none labels no exits or limits', () => {
    expect(texts(buildRulesChart(steps, TARGETS, opts({ repeat: 'each' }), 1000).items, 'exit')).toEqual(['>3', '<3', '<3']);
    const none = buildRulesChart(steps, TARGETS, opts({ repeat: 'none' }), 1000).items;
    expect(texts(none, 'exit')).toEqual([]);
    expect(texts(none, 'limit')).toEqual([]);
    // The marks still draw.
    expect(count(none, (i) => i.kind === 'line' && i.role === 'exit')).toBe(3);
  });

  it('exits: zones tint the region, lines are dashed, off draws nothing', () => {
    const zones = buildRulesChart(steps, TARGETS, opts(), 1000).items;
    expect(count(zones, (i) => i.kind === 'rect' && i.role === 'zone')).toBe(3);
    const lines = buildRulesChart(steps, TARGETS, opts({ exits: 'lines' }), 1000).items;
    expect(count(lines, (i) => i.kind === 'rect' && i.role === 'zone')).toBe(0);
    expect(count(lines, (i) => i.kind === 'line' && i.role === 'exit' && !!i.dash)).toBe(3);
    const off = buildRulesChart(steps, TARGETS, opts({ exits: 'off' }), 1000).items;
    expect(count(off, (i) => i.kind === 'line' && i.role === 'exit')).toBe(0);
    expect(texts(off, 'exit')).toEqual([]);
  });

  it('limits: hatched cap, dotted line, or off', () => {
    const hatch = buildRulesChart(steps, TARGETS, opts(), 1000).items;
    expect(count(hatch, (i) => i.kind === 'hatch')).toBe(1);
    const dotted = buildRulesChart(steps, TARGETS, opts({ limits: 'dotted' }), 1000).items;
    expect(count(dotted, (i) => i.kind === 'hatch')).toBe(0);
    expect(count(dotted, (i) => i.kind === 'line' && i.role === 'limit')).toBe(1);
    const off = buildRulesChart(steps, TARGETS, opts({ limits: 'off' }), 1000).items;
    expect(count(off, (i) => i.kind === 'hatch' || (i.kind === 'line' && i.role === 'limit'))).toBe(0);
    expect(texts(off, 'limit')).toEqual([]);
  });

  it('limit labels sit at the top of the lane', () => {
    const { items } = buildRulesChart(steps, TARGETS, opts(), 1000);
    const plot = items.find((i) => i.kind === 'rect' && i.role === 'plot') as Extract<ChartItem, { kind: 'rect' }>;
    const limit = items.find((i) => i.kind === 'text' && i.role === 'limit') as Extract<ChartItem, { kind: 'text' }>;
    expect(limit.y).toBe(plot.y + 11);
  });

  it('temperature: line labels changes; row adds a row; off draws none', () => {
    const line = buildRulesChart(steps, TARGETS, opts(), 1000);
    expect(texts(line.items, 'temp')).toEqual(['93°', '88°']);
    expect(count(line.items, (i) => i.kind === 'poly' && i.role === 'temperature')).toBe(1);
    const row = buildRulesChart(steps, TARGETS, opts({ temperature: 'row' }), 1000);
    expect(count(row.items, (i) => i.kind === 'poly' && i.role === 'temperature')).toBe(0);
    expect(row.height).toBe(line.height + 20);
    expect(texts(buildRulesChart(steps, TARGETS, opts({ temperature: 'off' }), 1000).items, 'temp')).toEqual([]);
  });

  it('rows can be turned off, and the chart gets shorter', () => {
    const all = buildRulesChart(steps, TARGETS, opts(), 1000);
    const none = buildRulesChart(steps, TARGETS, opts({ timeRow: false, rulesRow: false, shotTarget: false }), 1000);
    expect(texts(none.items, 'time')).toEqual([]);
    expect(texts(none.items, 'rules')).toEqual([]);
    expect(texts(none.items, 'shot')).toEqual([]);
    expect(none.height).toBeLessThan(all.height);
  });

  it('separate lanes give flow its own scale; minimal axis writes values on lines', () => {
    const sep = buildRulesChart(steps, TARGETS, opts({ lanes: 'separate' }), 1000).items;
    // The temperature line gets a lane of its own too (75–100 °C).
    expect(texts(sep, 'unit')).toEqual(['bar', 'mL/s', '°C']);
    expect(count(sep, (i) => i.kind === 'rect' && i.role === 'plot')).toBe(3);
    // As a number row (or off) it has no line, so no lane.
    const row = buildRulesChart(steps, TARGETS, opts({ lanes: 'separate', temperature: 'row' }), 1000).items;
    expect(texts(row, 'unit')).toEqual(['bar', 'mL/s']);
    const minimal = buildRulesChart(steps, TARGETS, opts({ axis: 'minimal' }), 1000).items;
    expect(texts(minimal, 'tick')).toEqual([]);
    // Hold repeats Compress's 9 bar → printed once.
    expect(texts(minimal, 'value')).toEqual(['8 mL/s', '9 bar', '6 bar']);
  });

  it('column width: true time follows seconds; compressed keeps short steps readable', () => {
    const cols = (o: ProfileChartOptions) =>
      buildRulesChart(steps, TARGETS, o, 1000).items
        .filter((i): i is Extract<ChartItem, { kind: 'line' }> => i.kind === 'line' && i.role === 'divider')
        .map((l) => l.x1);
    const [a, b] = cols(opts({ width: 'time' }));
    const [c, d] = cols(opts());
    // Step 2 (6 s) vs step 1 (12 s): half as wide in true time, wider when compressed.
    const first = a! - 34;
    expect((b! - a!) / first).toBeCloseTo(0.5, 1);
    expect((d! - c!) / (c! - 34)).toBeGreaterThan(0.6);
  });

  it('compressed: a very short step stays visibly short', () => {
    // Baseline • Ultra Low Contact: 30 s, 0.5 s, 90 s.
    const short = parseRuleSteps([30, 0.5, 90].map((seconds) => ({ name: 'x', pump: 'flow', flow: 2, seconds })));
    const xs = buildRulesChart(short, TARGETS, opts(), 1000).items
      .filter((i): i is Extract<ChartItem, { kind: 'line' }> => i.kind === 'line' && i.role === 'divider')
      .map((l) => l.x1);
    const fill = xs[0]! - 34;
    const soak = xs[1]! - xs[0]!;
    expect(soak / fill).toBeLessThan(0.1);
    // Narrow pane: held at the 8 px minimum (to within a pixel: the minimum is
    // set against the total before short columns are widened).
    const narrow = buildRulesChart(short, TARGETS, opts(), 380).items
      .filter((i): i is Extract<ChartItem, { kind: 'line' }> => i.kind === 'line' && i.role === 'divider')
      .map((l) => l.x1);
    expect(narrow[1]! - narrow[0]!).toBeCloseTo(8, 0);
  });

  it('simple view: no rules or temperature numbers; time, shot target and temp line stay', () => {
    const { items } = buildRulesChart(steps, TARGETS, simpleOptions(opts()), 1000);
    for (const role of ['exit', 'limit', 'rules', 'temp'] as const) expect(texts(items, role)).toEqual([]);
    expect(count(items, (i) => i.kind === 'hatch' || (i.kind === 'rect' && i.role === 'zone'))).toBe(0);
    expect(count(items, (i) => i.kind === 'line' && (i.role === 'exit' || i.role === 'limit'))).toBe(0);
    expect(texts(items, 'time')).toEqual(['≤12 s', '≤6 s', '≤20 s', '30 s']);
    expect(texts(items, 'shot')).toHaveLength(1);
    expect(count(items, (i) => i.kind === 'poly' && i.role === 'temperature')).toBe(1);
    // Settings still decide the rows it keeps.
    const off = buildRulesChart(steps, TARGETS, simpleOptions(opts({ timeRow: false, shotTarget: false })), 1000).items;
    expect(texts(off, 'time')).toEqual([]);
    expect(texts(off, 'shot')).toEqual([]);
  });

  it('corner: keeps the top-left corner free, even with the minimal axis', () => {
    const one = parseRuleSteps([{ name: 'Pour', pump: 'pressure', pressure: 9, seconds: 30 }]);
    const header = (o: ProfileChartOptions & { corner?: boolean }) =>
      buildRulesChart(one, TARGETS, o, 600).items.find(
        (i): i is Extract<ChartItem, { kind: 'rect' }> => i.kind === 'rect' && i.role === 'header',
      )!;
    // One name row is 20 px tall; with the corner, at least two rows (32 px).
    expect(header(opts()).h + 4).toBe(20);
    expect(header({ ...opts(), corner: true }).h + 4).toBe(32);
    // Minimal axis: the plot moves right of the 26 px corner.
    expect(header({ ...opts({ axis: 'minimal' }), corner: true }).x).toBeGreaterThanOrEqual(26);
  });

  it('every step keeps a name, even with many narrow steps', () => {
    const many = parseRuleSteps(
      Array.from({ length: 20 }, (_, i) => ({ name: `Scan flow ${i}`, pump: 'flow', flow: 2, seconds: 60 })),
    );
    expect(texts(buildRulesChart(many, TARGETS, opts(), 700).items, 'name')).toHaveLength(20);
  });

  it('a name with no room falls back to its step number, never past the edge', () => {
    const many = parseRuleSteps(
      Array.from({ length: 20 }, (_, i) => ({ name: `Scan flow ${i}`, pump: 'flow', flow: 2, seconds: 60 })),
    );
    const { width, items } = buildRulesChart(many, TARGETS, opts(), 380);
    const names = items.filter((i): i is Extract<ChartItem, { kind: 'text' }> => i.kind === 'text' && i.role === 'name');
    for (const n of names) expect(n.x + n.text.length * 5.7).toBeLessThanOrEqual(width - 8 + 0.01);
    expect(names.some((n) => /^\d+$/.test(n.text))).toBe(true);
    expect(names.every((n) => n.text === '…' || !n.text.endsWith('…') || n.text.length >= 5)).toBe(true);
  });
});
