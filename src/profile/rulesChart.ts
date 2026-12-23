/**
 * Profile chart with step rules — the profile picker's full-size chart.
 *
 * A DE1 profile step ends on whichever of its rules fires first: its time
 * (`seconds`, a maximum), a pressure/flow `exit` (checked by the machine), a
 * step `weight` (checked by the gateway, needs a scale) or a step `volume`.
 * The shot's own target weight/volume can end the whole shot in any step.
 * `curve.ts` draws only `seconds`, as if every step ran to its maximum; this
 * module draws the rules too.
 *
 * Pure: `parseRuleSteps` reads the gateway's step JSON, `buildRulesChart`
 * lays the chart out at a given pixel width and returns a flat list of SVG
 * primitives. `ProfileRulesChart.tsx` only renders that list. No DOM, no
 * Solid — unit-tested on its own.
 *
 * Text widths are estimated from a per-character width (no DOM to measure),
 * which is enough for collision checks: a label that would collide with the
 * previous one on its row is dropped (or moved to another row, for names).
 */
import { TRACE_COLOR } from '../components/chartTraces';
import type { ProfileChartOptions } from '../prefs';

export type ValueKind = 'pressure' | 'flow';

export interface RuleStep {
  name: string;
  /** What the step controls; null when the profile doesn't say. */
  pump: ValueKind | null;
  transition: 'fast' | 'smooth';
  /** Maximum duration — the step can end earlier on any of its rules. */
  seconds: number;
  pressure?: number;
  flow?: number;
  temperature?: number;
  /** Pressure/flow exit: the step moves on when `on` goes over/under `value`. */
  exit?: { on: ValueKind; over: boolean; value: number };
  /** Step weight exit in grams (needs a scale). 0 = none. */
  weight: number;
  /** Step volume exit in mL. 0 = none. */
  volume: number;
  /** Limiter on the value the step does NOT control (flow steps cap pressure,
   *  pressure steps cap flow). Can't be passed; the step keeps running. 0 = none. */
  limit: number;
}

export interface ShotTargets {
  /** Profile target weight in grams (scale). 0 = none. */
  weight: number;
  /** Profile target volume in mL (no-scale fallback). 0 = none. */
  volume: number;
}

/** Gateway JSON carries numbers, but profile files use numeric strings
 *  ("3.00"); accept both. */
const num = (v: unknown): number | undefined => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
};
const positive = (v: unknown): number => {
  const n = num(v);
  return n !== undefined && n > 0 ? n : 0;
};

/** One raw profile step as a RuleStep; null when it isn't an object or has no
 *  positive `seconds`. */
export const parseRuleStep = (raw: unknown): RuleStep | null => {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const seconds = positive(o.seconds);
  if (seconds === 0) return null;
  const pump = o.pump === 'pressure' || o.pump === 'flow' ? o.pump : null;
  const ex = o.exit && typeof o.exit === 'object' ? (o.exit as Record<string, unknown>) : null;
  const exValue = ex ? positive(ex.value) : 0;
  const exit =
    ex && exValue > 0 && (ex.type === 'pressure' || ex.type === 'flow')
      ? { on: ex.type as ValueKind, over: ex.condition !== 'under', value: exValue }
      : undefined;
  const lim = o.limiter && typeof o.limiter === 'object' ? (o.limiter as Record<string, unknown>) : null;
  return {
    name: typeof o.name === 'string' ? o.name : '',
    pump,
    transition: o.transition === 'smooth' ? 'smooth' : 'fast',
    seconds,
    pressure: num(o.pressure),
    flow: num(o.flow),
    temperature: positive(o.temperature) || undefined,
    exit,
    weight: positive(o.weight),
    volume: positive(o.volume),
    limit: lim ? positive(lim.value) : 0,
  };
};

/** Steps with no positive `seconds` are skipped, as in `curve.ts`. */
export const parseRuleSteps = (steps: unknown): RuleStep[] => {
  if (!Array.isArray(steps)) return [];
  const out: RuleStep[] = [];
  for (const raw of steps) {
    const s = parseRuleStep(raw);
    if (s) out.push(s);
  }
  return out;
};

export const parseShotTargets = (profile: {
  target_weight?: unknown;
  target_volume?: unknown;
} | null | undefined): ShotTargets => ({
  weight: positive(profile?.target_weight),
  volume: positive(profile?.target_volume),
});

/** True when anything besides its time can end the step. */
export const canEndEarly = (s: RuleStep): boolean =>
  !!s.exit || s.weight > 0 || s.volume > 0;

/** The value a step's limiter caps: the one it doesn't control. */
export const limitedKind = (s: RuleStep): ValueKind =>
  s.pump === 'pressure' ? 'flow' : 'pressure';

export const UNIT: Record<ValueKind, string> = { pressure: 'bar', flow: 'mL/s' };

/** One decimal at most: 3 → "3", 8.75 → "8.8". */
export const fmtNum = (v: number): string => (Math.round(v * 10) / 10).toString();

// ─── Layout ────────────────────────────────────────────────────────────

/** Role of a text item — used for test ids and styling. */
export type TextRole =
  | 'tick'
  | 'unit'
  | 'exit'
  | 'limit'
  | 'value'
  | 'temp'
  | 'name'
  | 'time'
  | 'rules'
  | 'shot';

export type ChartItem =
  | { kind: 'rect'; x: number; y: number; w: number; h: number; fill: string; fillOpacity: number; stroke?: string; role?: 'header' | 'plot' | 'zone' }
  | { kind: 'hatch'; x: number; y: number; w: number; h: number; on: ValueKind }
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number; stroke: string; width: number; dash?: string; opacity?: number; role?: 'grid' | 'divider' | 'exit' | 'limit' | 'tick' }
  | { kind: 'poly'; points: string; stroke: string; width: number; opacity?: number; role: 'pressure' | 'flow' | 'temperature' }
  | { kind: 'text'; x: number; y: number; text: string; size: number; fill: string; anchor?: 'start' | 'middle' | 'end'; weight?: number; italic?: boolean; opacity?: number; halo?: boolean; role: TextRole };

export interface RulesChart {
  width: number;
  height: number;
  items: ChartItem[];
}

export const CHART_COLOR = {
  pressure: TRACE_COLOR.pressure,
  flow: TRACE_COLOR.flow,
  temperature: TRACE_COLOR.mixTemperature,
} as const;
/** Lighter tints for small step-name text on the dark header tint. */
export const NAME_COLOR: Record<ValueKind, string> = { pressure: '#7ee2a2', flow: '#9cc2ff' };

/** Rules backgrounds, kept light so they don't crowd the traces; shared by
 *  the picker chart and the shot chart's step layer. The exit zone's tint and
 *  its line at the exit value, and the limit's hatching (1.5 px lines). */
export const ZONE_ALPHA = 0.06;
export const ZONE_LINE_ALPHA = 0.22;
export const HATCH_ALPHA = 0.18;
const MUTED = '#999';
const TEXT = '#ddd';
const GRID = '#2a2a2a';

/** Approx px per character, per font size (sans-serif, mixed case). */
const charW = (size: number): number => size * 0.57;

/** Compressed mode: a column is max time ^ COL_POWER wide (0.5 would be √,
 *  1 true time), with no floor, so a 0.5 s step stays visibly short next to a
 *  30 s one. Tuned on the default profiles (mock "Compressed column width"). */
const COL_POWER = 0.65;
/** Minimum column width in compressed mode, in px — just enough for a divider
 *  gap; labels that don't fit a column are dropped. */
const MIN_COL_PX = 8;

interface Lane {
  top: number;
  h: number;
  max: number;
  /** The lane's floor value (0 unless said: the temperature lane's is 75 °C). */
  min?: number;
}

/** The temperature lane's scale, °C — the same as the shot chart's. */
const TEMP_LANE: { min: number; max: number } = { min: 75, max: 100 };

/** Layout options: the Display settings, plus two the chart sets itself. */
export interface ChartOptions extends ProfileChartOptions {
  /** Write temperature values on the chart (default true). */
  tempLabels?: boolean;
  /** Keep the top-left corner free for a control: a left gutter even with
   *  the minimal axis, and a header at least two name rows tall. */
  corner?: boolean;
}

/** Corner control size in px; `corner` keeps a CORNER_PX square free. */
export const CORNER_PX = 26;

/**
 * The simple view: the same chart with the rules hidden — no exit zones,
 * limits or their labels, no temperature numbers (the line stays), no
 * weight/volume row. Max time and "shot stops at" follow the settings.
 */
export const simpleOptions = (o: ProfileChartOptions): ChartOptions => ({
  ...o,
  exits: 'off',
  limits: 'off',
  repeat: 'none',
  rulesRow: false,
  temperature: o.temperature === 'off' ? 'off' : 'line',
  tempLabels: false,
});

export const buildRulesChart = (
  steps: RuleStep[],
  targets: ShotTargets,
  o: ChartOptions,
  width: number,
): RulesChart => {
  const W = Math.max(240, Math.round(width));
  const L = o.axis === 'minimal' ? (o.corner ? CORNER_PX + 4 : 8) : 34;
  const R = 8;
  const items: ChartItem[] = [];
  const text = (t: Omit<Extract<ChartItem, { kind: 'text' }>, 'kind'>) =>
    items.push({ kind: 'text', ...t });

  // Column widths: compressed (max time ^ COL_POWER, at least MIN_COL_PX) or true time.
  const w0 = steps.map((s) =>
    o.width === 'compressed' ? Math.pow(s.seconds, COL_POWER) : s.seconds,
  );
  if (o.width === 'compressed') {
    const raw = w0.reduce((a, b) => a + b, 0) || 1;
    const min = (raw * MIN_COL_PX) / (W - L - R);
    for (let i = 0; i < w0.length; i++) w0[i] = Math.max(w0[i]!, min);
  }
  const total = w0.reduce((a, b) => a + b, 0) || 1;
  const X = (t: number) => L + (t / total) * (W - L - R);
  const cols: [number, number][] = [];
  {
    let t = 0;
    for (const w of w0) {
      const x0 = X(t);
      t += w;
      cols.push([x0, X(t)]);
    }
  }

  // Following steps with the same key form a span; with `repeat: once` its
  // label is printed only at the span's start.
  const spanEnd = (i: number, key: (s: RuleStep) => string | null) => {
    const kv = key(steps[i]!);
    if (o.repeat !== 'once' || kv === null) return { first: true, x1: cols[i]![1] };
    const first = i === 0 || key(steps[i - 1]!) !== kv;
    let j = i;
    while (j + 1 < steps.length && key(steps[j + 1]!) === kv) j++;
    return { first, x1: cols[j]![1] };
  };
  const exitKey = (s: RuleStep) => (s.exit ? `${s.exit.on}${s.exit.over}${s.exit.value}` : null);
  const limitKey = (s: RuleStep) => (s.limit > 0 ? `${s.pump}${s.limit}` : null);
  const valueKey = (s: RuleStep) =>
    s.pump ? `${s.pump}${s.pump === 'pressure' ? s.pressure : s.flow}` : null;

  // Step names: up to three rows above the chart, the first row next to it. A
  // name that would run into the previous one on a row moves up a row, and is
  // shortened only when no row has room. The header is as tall as the rows used.
  const NAME_SIZE = 10;
  const NAME_ROW = 12;
  // When even a shortened name has no room, the step's number stands in for
  // it (the step list below is numbered to match); failing that, nothing.
  const nameRows = [-1e9, -1e9, -1e9];
  const MIN_CHARS = 4;
  const names: { step: number; row: number; label: string; tx: number }[] = [];
  cols.forEach(([x0, x1], i) => {
    const full = steps[i]!.name || '(unnamed)';
    const x = x0 + 4;
    const place = (row: number, label: string, gap: number) => {
      const tx = Math.max(x, nameRows[row]! + gap);
      nameRows[row] = tx + label.length * charW(NAME_SIZE);
      names.push({ step: i, row, label, tx });
    };
    const free = nameRows.findIndex((r) => x >= r + 8);
    if (free >= 0 && x + full.length * charW(NAME_SIZE) <= W - R) return place(free, full, 8);
    const row = free >= 0 ? free : nameRows.indexOf(Math.min(...nameRows));
    const fits = Math.floor((W - R - Math.max(x, nameRows[row]! + 8)) / charW(NAME_SIZE)) - 1;
    if (fits >= MIN_CHARS) return place(row, full.slice(0, fits) + '…', 8);
    const num = String(i + 1);
    const numRow = nameRows.findIndex(
      (r) => Math.max(x, r + 4) + num.length * charW(NAME_SIZE) <= Math.min(x1, W - R),
    );
    if (numRow >= 0) place(numRow, num, 4);
  });
  const nameRowsUsed = Math.max(o.corner ? 2 : 1, ...names.map((n) => n.row + 1));
  const hdr = steps.length ? 8 + nameRowsUsed * NAME_ROW : 0;

  // Lanes: one shared 0–12 scale (temperature on it at ÷10), or pressure
  // (0–12) above flow (0–10) above temperature (75–100 °C, when drawn as a
  // line) — as on the shot chart.
  const top = hdr + 6;
  const PH = W < 600 ? 150 : 180;
  const LP: Lane =
    o.lanes === 'separate' ? { top, h: Math.round(PH * 0.62), max: 12 } : { top, h: PH, max: 12 };
  const LF: Lane =
    o.lanes === 'separate' ? { top: LP.top + LP.h + 16, h: Math.round(PH * 0.45), max: 10 } : LP;
  const LT: Lane | null =
    o.lanes === 'separate' && o.temperature === 'line'
      ? { top: LF.top + LF.h + 16, h: Math.round(PH * 0.3), min: TEMP_LANE.min, max: TEMP_LANE.max }
      : null;
  const lane = (k: ValueKind | 'temperature') => (k === 'flow' ? LF : k === 'temperature' && LT ? LT : LP);
  const Y = (k: ValueKind | 'temperature', v: number) => {
    const ln = lane(k);
    const val = k === 'temperature' && !LT ? v / 10 : v;
    const lo = ln.min ?? 0;
    return ln.top + ln.h - ((Math.min(Math.max(val, lo), ln.max) - lo) / (ln.max - lo)) * ln.h;
  };
  const plotBottom = (LT ?? LF).top + (LT ?? LF).h;

  // Rows under the chart.
  let y = plotBottom;
  let tempRowY = 0;
  let timeRowY = 0;
  let rulesRowY = 0;
  let shotRowY = 0;
  const stepRules = (s: RuleStep) =>
    [s.weight > 0 ? `${fmtNum(s.weight)} g` : '', s.volume > 0 ? `${fmtNum(s.volume)} mL` : '']
      .filter(Boolean)
      .join(' · ');
  if (o.temperature === 'row') { tempRowY = y + 16; y += 20; }
  if (o.timeRow) { timeRowY = y + 16; y += 18; }
  if (o.rulesRow && steps.some((s) => stepRules(s))) { rulesRowY = y + 15; y += 17; }
  const shot = [targets.weight > 0 ? `${fmtNum(targets.weight)} g` : '', targets.volume > 0 ? `${fmtNum(targets.volume)} mL` : '']
    .filter(Boolean)
    .join(' / ');
  if (o.shotTarget && shot) { shotRowY = y + 17; y += 20; }
  const H = y + 6;

  // Header tint per step: green for pressure steps, blue for flow steps.
  cols.forEach(([x0, x1], i) => {
    const k = steps[i]!.pump;
    if (!k) return;
    items.push({ kind: 'rect', x: x0 + 1, y: 4, w: Math.max(0, x1 - x0 - 2), h: hdr - 4, fill: CHART_COLOR[k], fillOpacity: 0.13, role: 'header' });
  });

  // Frame, grid and scale — or just a baseline.
  const lanes: [ValueKind | 'temperature', Lane, number[]][] =
    o.lanes === 'separate'
      ? [['pressure', LP, [0, 3, 6, 9, 12]], ['flow', LF, [0, 5, 10]], ...(LT ? [['temperature', LT, [80, 90, 100]] as [ValueKind | 'temperature', Lane, number[]]] : [])]
      : [['pressure', LP, [0, 3, 6, 9, 12]]];
  for (const [k, ln, ticks] of lanes) {
    if (o.axis === 'grid') {
      items.push({ kind: 'rect', x: L, y: ln.top, w: W - L - R, h: ln.h, fill: '#ffffff', fillOpacity: 0.02, stroke: GRID, role: 'plot' });
      for (const tk of ticks) {
        const ty = Y(k, tk);
        items.push({ kind: 'line', x1: L, x2: W - R, y1: ty, y2: ty, stroke: '#262626', width: 0.6, role: 'grid' });
        text({ x: L - 5, y: ty + 3, text: String(tk), size: 10, fill: '#777', anchor: 'end', role: 'tick' });
      }
      if (o.lanes === 'separate') {
        // The temperature's unit sits at the right: its first step's ° label is at the left.
        if (k === 'temperature') text({ x: W - R - 4, y: ln.top + 11, text: '°C', size: 10, fill: CHART_COLOR[k], weight: 600, anchor: 'end', role: 'unit' });
        else text({ x: L + 4, y: ln.top + 11, text: UNIT[k], size: 10, fill: CHART_COLOR[k], weight: 600, role: 'unit' });
      }
    } else {
      items.push({ kind: 'line', x1: L, x2: W - R, y1: ln.top + ln.h, y2: ln.top + ln.h, stroke: '#444', width: 1, role: 'grid' });
    }
  }

  // Step dividers, through the header and the rows below.
  const dividerBottom = y - (shotRowY ? 20 : 0);
  cols.forEach(([x0], i) => {
    if (i > 0) items.push({ kind: 'line', x1: x0, x2: x0, y1: 4, y2: dividerBottom, stroke: '#555', width: 1, dash: '4 4', opacity: 0.55, role: 'divider' });
  });

  // Exit zones: the region that ends the step, tinted in the watched value's colour.
  if (o.exits === 'zones') {
    steps.forEach((s, i) => {
      if (!s.exit) return;
      const [x0, x1] = cols[i]!;
      const ln = lane(s.exit.on);
      const yy = Y(s.exit.on, s.exit.value);
      const y0 = s.exit.over ? ln.top : yy;
      const y1 = s.exit.over ? yy : ln.top + ln.h;
      items.push({ kind: 'rect', x: x0, y: y0, w: x1 - x0, h: Math.max(0, y1 - y0), fill: CHART_COLOR[s.exit.on], fillOpacity: ZONE_ALPHA, role: 'zone' });
    });
  }

  // Lines: one run per stretch of following steps that carry the value; a
  // smooth step ramps from the previous value, a fast step jumps.
  const runs = (pick: (s: RuleStep) => number | undefined): [number, number][][] => {
    const out: [number, number][][] = [];
    let open = false;
    steps.forEach((s, i) => {
      const [x0, x1] = cols[i]!;
      const v = pick(s);
      if (v === undefined) { open = false; return; }
      if (open) {
        const run = out[out.length - 1]!;
        if (s.transition === 'smooth') run.push([x1, v]);
        else run.push([x0, v], [x1, v]);
      } else out.push([[x0, v], [x1, v]]);
      open = true;
    });
    return out;
  };
  const toPoints = (k: ValueKind | 'temperature', run: [number, number][]) =>
    run.map(([x, v]) => `${x},${Y(k, v)}`).join(' ');
  if (o.temperature === 'line') {
    for (const r of runs((s) => s.temperature)) {
      items.push({ kind: 'poly', points: toPoints('temperature', r), stroke: CHART_COLOR.temperature, width: 1.8, opacity: 0.85, role: 'temperature' });
    }
  }
  for (const k of ['flow', 'pressure'] as const) {
    for (const r of runs((s) => (s.pump === k ? s[k] : undefined))) {
      items.push({ kind: 'poly', points: toPoints(k, r), stroke: CHART_COLOR[k], width: 2.6, role: k });
    }
  }

  // Exit thresholds and limits, with their labels. Labels on one lane never
  // overlap: a label that would is dropped (the mark still draws). Limit
  // labels sit at the top of their step, on their own track.
  const lastRight: Record<string, number> = {};
  const label = (k: ValueKind, x0: number, x1: number, yy: number, txt: string, below: boolean, isExit: boolean) => {
    const id = (o.lanes === 'separate' ? k : 'pressure') + (isExit ? '' : '-top');
    const lx = Math.max(x0 + 4, (lastRight[id] ?? -1e9) + 6);
    const w = txt.length * 5.8;
    if (lx >= x1 || lx + w > W - R - 2) return;
    const ln = lane(k);
    const ty = !isExit ? ln.top + 11 : below || yy - 5 < ln.top + 9 ? yy + 12 : yy - 5;
    if (isExit) text({ x: lx, y: ty, text: txt, size: 10.5, fill: CHART_COLOR[k], weight: 600, halo: true, role: 'exit' });
    else text({ x: lx, y: ty, text: txt, size: 10, fill: CHART_COLOR[k], italic: true, opacity: 0.85, halo: true, role: 'limit' });
    lastRight[id] = lx + w;
  };
  steps.forEach((s, i) => {
    const [x0, x1] = cols[i]!;
    if (s.exit && o.exits !== 'off') {
      const k = s.exit.on;
      const yy = Y(k, s.exit.value);
      items.push(
        o.exits === 'zones'
          ? { kind: 'line', x1: x0, x2: x1, y1: yy, y2: yy, stroke: CHART_COLOR[k], width: 1, opacity: ZONE_LINE_ALPHA, role: 'exit' }
          : { kind: 'line', x1: x0, x2: x1, y1: yy, y2: yy, stroke: CHART_COLOR[k], width: 1.5, dash: '4 3', role: 'exit' },
      );
      const sp = spanEnd(i, exitKey);
      if (sp.first && o.repeat !== 'none') {
        label(k, x0, sp.x1, yy, `${s.exit.over ? '>' : '<'}${fmtNum(s.exit.value)}`, !s.exit.over && o.exits === 'zones', true);
      }
    }
    if (s.limit > 0 && s.pump && o.limits !== 'off') {
      const k = limitedKind(s);
      const yy = Y(k, s.limit);
      const ln = lane(k);
      if (o.limits === 'hatch') items.push({ kind: 'hatch', x: x0, y: ln.top, w: x1 - x0, h: Math.max(0, yy - ln.top), on: k });
      else items.push({ kind: 'line', x1: x0, x2: x1, y1: yy, y2: yy, stroke: CHART_COLOR[k], width: 1.5, dash: '1 3', opacity: 0.75, role: 'limit' });
      const sp = spanEnd(i, limitKey);
      if (sp.first && o.repeat !== 'none') label(k, x0, sp.x1, yy, `max ${fmtNum(s.limit)}`, false, false);
    }
  });

  // Minimal axis: each target written on its line instead of a scale.
  if (o.axis === 'minimal') {
    const right: Record<string, number> = {};
    steps.forEach((s, i) => {
      const k = s.pump;
      const v = k ? s[k] : undefined;
      if (!k || v === undefined) return;
      const sp = spanEnd(i, valueKey);
      if (!sp.first) return;
      const id = o.lanes === 'separate' ? k : 'pressure';
      const txt = `${fmtNum(v)} ${UNIT[k]}`;
      const x = Math.max(cols[i]![0] + 3, (right[id] ?? -1e9) + 6);
      const w = txt.length * 5.8;
      if (x + w > sp.x1 + 20 || x + w > W - R) return;
      text({ x, y: Math.min(Y(k, v) + 14, lane(k).top + lane(k).h - 4), text: txt, size: 10.5, fill: CHART_COLOR[k], weight: 700, halo: true, role: 'value' });
      right[id] = x + w;
    });
  }

  // Temperature, labelled where it changes: on its line, or in its own row.
  if (o.temperature !== 'off' && o.tempLabels !== false) {
    let prev: number | undefined;
    let right = -1e9;
    steps.forEach((s, i) => {
      if (s.temperature === undefined || s.temperature === prev) return;
      prev = s.temperature;
      const [x0, x1] = cols[i]!;
      const txt = `${fmtNum(s.temperature)}°`;
      const x = Math.max(x0 + 3, right + 6);
      if (x >= x1 || x + txt.length * 6 > W - R) return;
      const ty = o.temperature === 'line' ? Y('temperature', s.temperature) - 5 : tempRowY;
      text({ x, y: ty, text: txt, size: 10.5, fill: CHART_COLOR.temperature, halo: true, role: 'temp' });
      right = x + txt.length * 6;
    });
  }

  // Step names, coloured by what the step controls.
  names.forEach((n) => {
    const k = steps[n.step]!.pump;
    text({ x: n.tx, y: hdr - 5 - n.row * NAME_ROW, text: n.label, size: NAME_SIZE, fill: k ? NAME_COLOR[k] : TEXT, weight: 600, role: 'name' });
  });

  // Max time per step ("≤" when a rule can end it sooner), then the step's
  // own weight/volume rules. Never merged: each step counts its own.
  let timeRight = -1e9;
  let rulesRight = -1e9;
  steps.forEach((s, i) => {
    const [x0, x1] = cols[i]!;
    const mid = (x0 + x1) / 2;
    if (timeRowY) {
      const tt = `${canEndEarly(s) ? '≤' : ''}${fmtNum(s.seconds)} s`;
      const tw = tt.length * 5.8;
      if (mid - tw / 2 - timeRight >= 4 && mid + tw / 2 <= W - R + 4) {
        text({ x: mid, y: timeRowY, text: tt, size: 10.5, fill: canEndEarly(s) ? TEXT : MUTED, anchor: 'middle', role: 'time' });
        timeRight = mid + tw / 2;
      }
    }
    const rl = stepRules(s);
    if (rulesRowY && rl) {
      const rw = rl.length * 5.6;
      if (mid - rw / 2 - rulesRight >= 4) {
        text({ x: mid, y: rulesRowY, text: rl, size: 10, fill: MUTED, anchor: 'middle', role: 'rules' });
        rulesRight = mid + rw / 2;
      }
    }
  });
  if (shotRowY) text({ x: W - R, y: shotRowY, text: `shot stops at ${shot}`, size: 11, fill: TEXT, anchor: 'end', role: 'shot' });

  return { width: W, height: H, items };
};
