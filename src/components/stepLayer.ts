import {
  CHART_COLOR,
  HATCH_ALPHA,
  NAME_COLOR,
  UNIT,
  ZONE_ALPHA,
  ZONE_LINE_ALPHA,
  canEndEarly,
  fmtNum,
  limitedKind,
  parseRuleStep,
  type RuleStep,
  type ValueKind,
} from '../profile/rulesChart';
import { TRACE_COLOR } from './chartTraces';

/**
 * The step layer of the shot chart (live during a brew, and shot review), in
 * the profile picker's look: step names in a tinted band above the plot,
 * dashed dividers, and a row under the time axis. With the rules on it adds
 * each step's exit zone and limit, the running step's rules, and what ended
 * each finished step; the simple view shows each step's max time instead.
 *
 * Pure layout (`layoutStepLayer`) in CSS px, plus a canvas painter
 * (`paintStepLayer`) for uPlot's draw hooks. The machine never says which
 * rule ended a step, so `inferStepEnd` works it out from the samples.
 */

// ─── Geometry (CSS px) ────────────────────────────────────────────────

const NAME_SIZE = 12.5;
const NAME_ROW = 15;
/** The names band: two name rows. Fixed, so the plot never jumps. */
export const BAND_H = 8 + 2 * NAME_ROW;
/** Plot padding above the plot when the layer shows: the band plus a gap. */
export const LAYER_PAD_TOP = BAND_H + 6;
/** Time-axis area under the plot: tick numbers, the step row, the shot row. */
const TICK_ROW = 22;
const STEP_ROW = 20;
const SHOT_ROW = 22;
export const LAYER_AXIS_SIZE = TICK_ROW + STEP_ROW + SHOT_ROW;
/** Live, with the rules on: seconds of room the time axis keeps past now, so
 *  it never re-stretches when a step starts and the running step can be drawn
 *  on toward its max time. */
export const AHEAD_SEC = 10;
/** The line ahead of now: the target line's width and dash, faded. */
const AHEAD_ALPHA = 0.3;


const TEXT = '#ddd';
const MUTED = '#999';
const GREY = '#9a9a9a';
/** Trace colours half-mixed with grey: quiet labels for what ended a step. */
const ENDED_COLOR: Record<ValueKind | 'weight', string> = {
  pressure: '#56a774',
  flow: '#6286c0',
  weight: '#bf944a',
};

// ─── Samples and spans ───────────────────────────────────────────────

/** Read access to a shot's samples — live typed buffers or a stored record. */
export interface ShotSamples {
  n: number;
  /** Seconds from shot start. */
  t(i: number): number;
  /** Machine step index (`profileFrame`); undefined when not recorded. */
  frame(i: number): number | undefined;
  pressure(i: number): number;
  flow(i: number): number;
  /** Scale weight in g; NaN without a scale. */
  weight(i: number): number;
  /** The machine was still preparing (`preparingForShot`); absent when the
   *  samples don't say. */
  preparing?(i: number): boolean;
}

/** One step as it ran: machine step `frame` over [t0, t1] seconds, samples
 *  [i0, i1) — i1 is the first sample of the next step (or the end). */
export interface StepSpan {
  frame: number;
  t0: number;
  t1: number;
  i0: number;
  i1: number;
}

/**
 * The steps a shot went through. Forward-only: DE1 steps only advance, so a
 * step index going back is the end-of-shot reset, not a step — except right
 * at the start. A real machine reports the step the PREVIOUS shot ended on
 * while preparing (e.g. 3, 3, 3, then 0, 1, 2…), so when the very first step
 * goes back, it was left over: drop it and start from there. The last step
 * runs to `endSec` (where brewing stopped) when given, else to the last sample.
 */
export const stepSpans = (s: ShotSamples, endSec?: number | null): StepSpan[] => {
  const out: StepSpan[] = [];
  let cur: StepSpan | null = null;
  for (let i = 0; i < s.n; i++) {
    const f = s.frame(i);
    if (f == null) continue;
    if (cur && f < cur.frame && out.length === 1) {
      out.length = 0; // the previous shot's step, reported while preparing
      cur = null;
    }
    if (!cur) {
      cur = { frame: f, t0: s.t(i), t1: s.t(i), i0: i, i1: i + 1 };
      out.push(cur);
      continue;
    }
    if (f > cur.frame) {
      cur.t1 = s.t(i);
      cur.i1 = i;
      cur = { frame: f, t0: s.t(i), t1: s.t(i), i0: i, i1: i + 1 };
      out.push(cur);
    } else if (f === cur.frame) {
      cur.t1 = s.t(i);
      cur.i1 = i + 1;
    }
  }
  if (cur && endSec != null && endSec > cur.t0) cur.t1 = Math.min(cur.t1, endSec);
  return out;
};

/** Step index of the preparing phase's span: not a profile step. */
export const PREP_FRAME = -1;
const PREP_STEP: LayerStep = { name: 'Preparing', rule: null };

/**
 * The machine's preparing phase (heating and steadying the water before the
 * profile's first step) as a span of its own, from the first sample to the
 * first one past it — or the last sample, while it's still going. Null when
 * the samples don't start with it.
 */
export const prepSpan = (s: ShotSamples): StepSpan | null => {
  if (!s.preparing || s.n < 1 || !s.preparing(0)) return null;
  let i = 1;
  while (i < s.n && s.preparing(i)) i++;
  return { frame: PREP_FRAME, t0: s.t(0), t1: s.t(Math.min(i, s.n - 1)), i0: 0, i1: i };
};

/** How long the preparing phase took, for the step row. */
const prepText = (sp: StepSpan): string => `${(sp.t1 - sp.t0).toFixed(1)} s`;

export type EndKind = 'exit' | 'weight' | 'volume' | 'time';

/**
 * Which rule ended a finished step. The machine doesn't report it, so check the
 * step's rules against the samples: its max time when it ran its full length;
 * otherwise its pressure/flow exit (crossed around the step change, with slack
 * for the sample rate and lag), its own weight, then its own volume (flow
 * integrated over the step). Null when none fits (e.g. a skipped step) — then
 * nothing is shown rather than a guess.
 */
export const inferStepEnd = (
  step: RuleStep | null,
  s: ShotSamples,
  span: StepSpan,
): EndKind | null => {
  if (!step) return null;
  // Ran its full time: the time ended it (checked first, because the looser
  // checks below could also match a step the next one pushes past a threshold).
  if (span.t1 - span.t0 >= step.seconds * 0.95 - 0.25) return 'time';
  if (step.exit) {
    const get = step.exit.on === 'pressure' ? s.pressure : s.flow;
    // The machine checks its exit on its own fast readings; the recorded
    // samples are ~0.25 s apart and lag, so the crossing often shows only in
    // the first samples of the next step.
    const from = Math.max(span.i0, span.i1 - 3);
    const to = Math.min(s.n - 1, span.i1 + 2);
    for (let i = from; i <= to; i++) {
      const v = get(i);
      if (!Number.isFinite(v)) continue;
      if (step.exit.over ? v >= step.exit.value * 0.97 : v <= step.exit.value * 1.03) return 'exit';
    }
  }
  if (step.weight > 0) {
    let w0 = NaN;
    for (let i = span.i0; i < span.i1 && !Number.isFinite(w0); i++) w0 = s.weight(i);
    const w1 = s.weight(Math.min(s.n - 1, span.i1));
    if (Number.isFinite(w0) && Number.isFinite(w1) && w1 - w0 >= step.weight * 0.9) return 'weight';
  }
  if (step.volume > 0) {
    let vol = 0;
    for (let i = span.i0; i < span.i1 && i + 1 < s.n; i++) {
      const f = s.flow(i);
      if (Number.isFinite(f)) vol += f * (s.t(i + 1) - s.t(i));
    }
    if (vol >= step.volume * 0.9) return 'volume';
  }
  return null;
};

// ─── Text ────────────────────────────────────────────────────────────

/** A step's rules, short: ">3 bar · 100 mL · 12 s" (time only: "6 s"). */
export const rulesText = (s: RuleStep): string => {
  const parts: string[] = [];
  if (s.exit) parts.push(`${s.exit.over ? '>' : '<'}${fmtNum(s.exit.value)} ${UNIT[s.exit.on]}`);
  if (s.weight > 0) parts.push(`${fmtNum(s.weight)} g`);
  if (s.volume > 0) parts.push(`${fmtNum(s.volume)} mL`);
  parts.push(`${fmtNum(s.seconds)} s`);
  return parts.join(' · ');
};

/** What ended a step: ">3 bar", "3.6 g", "100 mL" or "5 s". */
export const endedText = (s: RuleStep, k: EndKind): string => {
  if (k === 'exit' && s.exit) return `${s.exit.over ? '>' : '<'}${fmtNum(s.exit.value)} ${UNIT[s.exit.on]}`;
  if (k === 'weight') return `${fmtNum(s.weight)} g`;
  if (k === 'volume') return `${fmtNum(s.volume)} mL`;
  return `${fmtNum(s.seconds)} s`;
};

/** Its colour: the watched value's (muted) — pressure, flow or weight; time
 *  and volume have no trace of their own, so grey. */
export const endedColor = (s: RuleStep, k: EndKind): string => {
  if (k === 'exit' && s.exit) return ENDED_COLOR[s.exit.on];
  if (k === 'weight') return ENDED_COLOR.weight;
  return GREY;
};

// ─── Layout ──────────────────────────────────────────────────────────

export type LayerItem =
  | { kind: 'rect'; x: number; y: number; w: number; h: number; fill: string; alpha: number; radius?: number }
  | { kind: 'hatch'; x: number; y: number; w: number; h: number; color: string }
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number; stroke: string; width: number; dash?: number[]; alpha?: number }
  | {
      kind: 'text';
      x: number;
      y: number;
      text: string;
      size: number;
      weight: number;
      fill: string;
      align?: 'left' | 'center' | 'right';
      italic?: boolean;
      alpha?: number;
      halo?: boolean;
      role: 'name' | 'exit' | 'limit' | 'temp' | 'running' | 'ended' | 'time' | 'shot';
    };

/** A profile step as the layer needs it: its name and parsed rules. */
export interface LayerStep {
  name: string;
  rule: RuleStep | null;
}

/** The profile's steps by machine step index (unparseable → rule null). */
export const layerSteps = (steps: unknown): LayerStep[] =>
  Array.isArray(steps)
    ? steps.map((raw) => ({
        name:
          raw && typeof raw === 'object' && typeof (raw as { name?: unknown }).name === 'string'
            ? (raw as { name: string }).name
            : '',
        rule: parseRuleStep(raw),
      }))
    : [];

export interface LayerInput {
  spans: StepSpan[];
  /** Steps by machine step index. */
  steps: LayerStep[];
  /** What ended each span; null/undefined = unknown or not finished. */
  ends: (EndKind | null | undefined)[];
  /** The last span is still running (live). */
  running: boolean;
  /** Span drawn as active (the running step live; the crosshair's in review). */
  active: number;
  /** Rules on, or the simple view. */
  rules: boolean;
  /** Live: the shot's time now, in seconds. */
  now?: number;
  /** Live with rules: the running step is drawn on to here (≤ its max time). */
  aheadEnd?: number;
  /** Live: the machine's target now for the running step's pump. The line
   *  ahead of now carries it on; without it, the profile's value. */
  runTarget?: number;
  /** Review: where brewing stopped — an unlabelled end divider. */
  endSec?: number | null;
  X: (t: number) => number;
  /** Chart value (0–12 ruler) → y. */
  Y: (v: number) => number;
  plot: { left: number; top: number; right: number; bottom: number };
  /** Separate lanes: where pressure and flow are drawn — their exit zones,
   *  limits and the line ahead of now. Absent: the whole plot, on `Y`. */
  lanes?: Partial<Record<ValueKind, Lane>>;
  /** °C → y for the step temperatures. Null: none (the temperature is
   *  hidden). Absent: on the 0–12 ruler at ÷10. */
  tempY?: ((celsius: number) => number) | null;
  /** e.g. "36 g"; '' for none. */
  shotTarget: string;
  measure: (text: string, size: number, weight: number) => number;
}

/** A lane's box (CSS px) and its value → y. */
export interface Lane {
  top: number;
  bottom: number;
  Y: (v: number) => number;
}

export interface StepLayer {
  /** Drawn under the traces. */
  under: LayerItem[];
  /** Drawn over them. */
  over: LayerItem[];
}

export const layoutStepLayer = (inp: LayerInput): StepLayer => {
  const under: LayerItem[] = [];
  const over: LayerItem[] = [];
  const { spans, plot, X, Y, rules } = inp;
  const bandTop = plot.top - LAYER_PAD_TOP + 2;
  const bandBottom = bandTop + BAND_H - 2;
  const stepRowY = plot.bottom + TICK_ROW + 14;
  const shotRowY = plot.bottom + TICK_ROW + STEP_ROW + 16;
  const last = spans.length - 1;
  const stepOf = (sp: StepSpan): LayerStep =>
    sp.frame === PREP_FRAME ? PREP_STEP : (inp.steps[sp.frame] ?? { name: '', rule: null });
  const x0Of = (sp: StepSpan) => Math.max(plot.left, X(sp.t0));
  const x1Of = (sp: StepSpan, k: number) =>
    Math.min(plot.right, X(k === last && inp.running ? (inp.aheadEnd ?? inp.now ?? sp.t1) : sp.t1));
  const text = (t: Omit<Extract<LayerItem, { kind: 'text' }>, 'kind'>) => over.push({ kind: 'text', ...t });
  const laneOf = (k: ValueKind): Lane => inp.lanes?.[k] ?? { top: plot.top, bottom: plot.bottom, Y };

  // Band tint per step: green for pressure steps, blue for flow, grey for the
  // preparing phase; the active one stronger.
  spans.forEach((sp, k) => {
    const active = k === inp.active;
    const pump = stepOf(sp).rule?.pump;
    const tint = pump
      ? { fill: CHART_COLOR[pump], alpha: active ? 0.3 : 0.13 }
      : sp.frame === PREP_FRAME
        ? { fill: GREY, alpha: active ? 0.22 : 0.1 }
        : null;
    if (!tint) return;
    const x0 = x0Of(sp);
    const x1 = x1Of(sp, k);
    under.push({ kind: 'rect', x: x0 + 1, y: bandTop, w: Math.max(0, x1 - x0 - 2), h: bandBottom - bandTop, ...tint, radius: 4 });
  });

  // Rules: exit zones (the region that ends the step, in the watched value's
  // colour) with their threshold, and hatched limits.
  if (rules) {
    // Labels never overlap on a lane (one shared lane, or one per value).
    const labelRight: Record<string, number> = {};
    const track = (role: 'exit' | 'limit', k: ValueKind) => (inp.lanes ? `${role}-${k}` : role);
    spans.forEach((sp, k) => {
      const st = stepOf(sp).rule;
      if (!st) return;
      const x0 = x0Of(sp);
      const x1 = x1Of(sp, k);
      if (x1 - x0 < 1) return;
      if (st.exit) {
        const ln = laneOf(st.exit.on);
        const yy = ln.Y(st.exit.value);
        const c = CHART_COLOR[st.exit.on];
        const y0 = st.exit.over ? ln.top : yy;
        const y1 = st.exit.over ? yy : ln.bottom;
        under.push({ kind: 'rect', x: x0, y: y0, w: x1 - x0, h: Math.max(0, y1 - y0), fill: c, alpha: ZONE_ALPHA });
        under.push({ kind: 'line', x1: x0, x2: x1, y1: yy, y2: yy, stroke: c, width: 1, alpha: ZONE_LINE_ALPHA });
        const txt = `${st.exit.over ? '>' : '<'}${fmtNum(st.exit.value)}`;
        const w = inp.measure(txt, 12.5, 600);
        const id = track('exit', st.exit.on);
        const lx = Math.max(x0 + 5, (labelRight[id] ?? -1e9) + 6);
        if (lx + w <= x1 && lx + w <= plot.right) {
          const ty = st.exit.over ? (yy - 6 < ln.top + 12 ? yy + 15 : yy - 6) : yy + 15;
          text({ x: lx, y: ty, text: txt, size: 12.5, weight: 600, fill: c, halo: true, role: 'exit' });
          labelRight[id] = lx + w;
        }
      }
      if (st.limit > 0 && st.pump) {
        const kd = limitedKind(st);
        const ln = laneOf(kd);
        const yy = ln.Y(st.limit);
        under.push({ kind: 'hatch', x: x0, y: ln.top, w: x1 - x0, h: Math.max(0, yy - ln.top), color: CHART_COLOR[kd] });
        const txt = `max ${fmtNum(st.limit)}`;
        const w = inp.measure(txt, 12, 400);
        const id = track('limit', kd);
        const lx = Math.max(x0 + 5, (labelRight[id] ?? -1e9) + 6);
        if (lx + w <= x1) {
          text({ x: lx, y: ln.top + 14, text: txt, size: 12, weight: 400, fill: CHART_COLOR[kd], italic: true, alpha: 0.85, halo: true, role: 'limit' });
          labelRight[id] = lx + w;
        }
      }
    });
    // Ahead of now: the running step's target, drawn on like the dashed target
    // line but faint. From the machine's own target at now (ramps and adaptive
    // profiles leave it far from the profile's value); a smooth step's target
    // ramps on to the step's value at its max time, a fast one holds.
    const run = inp.running && last >= 0 ? stepOf(spans[last]!).rule : null;
    if (run?.pump && inp.now != null && inp.aheadEnd != null && inp.aheadEnd > inp.now) {
      const value = run.pump === 'pressure' ? run.pressure : run.flow;
      const from = inp.runTarget ?? value;
      if (from !== undefined) {
        const tEnd = spans[last]!.t0 + run.seconds;
        const at = (t: number): number =>
          run.transition !== 'smooth' || value === undefined
            ? from
            : tEnd <= inp.now!
              ? value
              : from + (value - from) * Math.min(1, (t - inp.now!) / (tEnd - inp.now!));
        const LY = laneOf(run.pump).Y;
        const x1 = X(inp.now);
        const xEnd = X(inp.aheadEnd);
        const x2 = Math.min(plot.right, xEnd);
        const y1 = LY(from);
        const yEnd = LY(at(inp.aheadEnd));
        const y2 = xEnd > x1 ? y1 + (yEnd - y1) * ((x2 - x1) / (xEnd - x1)) : y1;
        under.push({ kind: 'line', x1, x2, y1, y2, stroke: CHART_COLOR[run.pump], width: 1, dash: [5, 4], alpha: AHEAD_ALPHA });
      }
    }
  }

  // Dividers through the band and the step row; the review's end-of-brew
  // divider; live with rules, a "now" line before the room ahead.
  const divTop = bandTop + 2;
  const divBottom = stepRowY + 4;
  spans.forEach((sp, k) => {
    if (k === 0) return;
    const x = Math.round(X(sp.t0)) + 0.5;
    if (x < plot.left || x > plot.right) return;
    over.push({ kind: 'line', x1: x, x2: x, y1: divTop, y2: divBottom, stroke: '#777', width: 1, dash: [4, 4], alpha: 0.7 });
  });
  if (inp.endSec != null) {
    const x = Math.round(X(inp.endSec)) + 0.5;
    if (x >= plot.left && x <= plot.right) {
      over.push({ kind: 'line', x1: x, x2: x, y1: plot.top, y2: divBottom, stroke: '#777', width: 1, dash: [4, 4], alpha: 0.7 });
    }
  }
  if (rules && inp.running && inp.now != null && inp.aheadEnd != null && inp.aheadEnd > inp.now) {
    const x = Math.round(X(inp.now)) + 0.5;
    over.push({ kind: 'line', x1: x, x2: x, y1: plot.top, y2: plot.bottom, stroke: '#bbb', width: 1, alpha: 0.5 });
  }

  // Rules: temperature written where it changes.
  const tempY = inp.tempY === undefined ? (c: number) => Y(c / 10) : inp.tempY;
  if (rules && tempY) {
    let prev: number | undefined;
    let right = -1e9;
    spans.forEach((sp, k) => {
      const st = stepOf(sp).rule;
      if (st?.temperature === undefined || st.temperature === prev) return;
      prev = st.temperature;
      const txt = `${fmtNum(st.temperature)}°`;
      const w = inp.measure(txt, 12.5, 400);
      const x = Math.max(x0Of(sp) + 4, right + 6);
      if (x + w > x1Of(sp, k) || x + w > plot.right) return;
      text({ x, y: tempY(st.temperature) - 6, text: txt, size: 12.5, weight: 400, fill: TRACE_COLOR.mixTemperature, halo: true, role: 'temp' });
      right = x + w;
    });
  }

  // Step names: two rows; a name that would run into the previous one moves up
  // a row, then is shortened, then becomes the step's number. The active step
  // always shows in full (a free row first; else the lower row, where names it
  // covers give way).
  const placed: { row: number; x: number; w: number; label: string; fill: string; weight: number }[] = [];
  const rowsEnd = [-1e9, -1e9];
  const nameFill = (sp: StepSpan) => {
    if (sp.frame === PREP_FRAME) return MUTED;
    const pump = stepOf(sp).rule?.pump;
    return pump ? NAME_COLOR[pump] : TEXT;
  };
  spans.forEach((sp, k) => {
    if (k === inp.active) return;
    const full = stepOf(sp).name || '(unnamed)';
    const x = x0Of(sp) + 5;
    const place = (row: number, label: string, gap: number) => {
      const w = inp.measure(label, NAME_SIZE, 600);
      const tx = Math.max(x, rowsEnd[row]! + gap);
      rowsEnd[row] = tx + w;
      placed.push({ row, x: tx, w, label, fill: nameFill(sp), weight: 600 });
    };
    const fw = inp.measure(full, NAME_SIZE, 600);
    const free = rowsEnd.findIndex((r) => x >= r + 8);
    if (free >= 0 && x + fw <= plot.right) return place(free, full, 8);
    const row = free >= 0 ? free : rowsEnd.indexOf(Math.min(...rowsEnd));
    const room = plot.right - Math.max(x, rowsEnd[row]! + 8);
    for (let n = full.length - 1; n >= 4; n--) {
      const label = full.slice(0, n) + '…';
      if (inp.measure(label, NAME_SIZE, 600) <= room) return place(row, label, 8);
    }
    if (sp.frame === PREP_FRAME) return; // not a profile step: no number
    const num = String(sp.frame + 1);
    const nw = inp.measure(num, NAME_SIZE, 600);
    const end = Math.min(x1Of(sp, k), plot.right);
    const nr = rowsEnd.findIndex((r) => Math.max(x, r + 4) + nw <= end);
    if (nr >= 0) place(nr, num, 4);
  });
  const act = spans[inp.active];
  if (act) {
    const label = stepOf(act).name || '(unnamed)';
    const w = inp.measure(label, NAME_SIZE, 700);
    const x = Math.max(plot.left + 2, Math.min(x0Of(act) + 5, plot.right - w));
    const clash = (p: (typeof placed)[number], row: number) => p.row === row && p.x < x + w + 6 && p.x + p.w + 6 > x;
    const row = [0, 1].find((r) => !placed.some((p) => clash(p, r))) ?? 0;
    for (let j = placed.length - 1; j >= 0; j--) if (clash(placed[j]!, row)) placed.splice(j, 1);
    placed.push({ row, x, w, label, fill: '#fff', weight: 700 });
  }
  for (const p of placed) {
    text({ x: p.x, y: bandBottom - 5 - p.row * NAME_ROW, text: p.label, size: NAME_SIZE, weight: p.weight, fill: p.fill, role: 'name' });
  }

  // Step row. Rules: the running step's rules by the now line (after it when
  // there's room, else ending at it), and what ended each finished step,
  // ending at its end. Simple: each step's max time, centred. Text that would
  // run into its neighbour is dropped; the running step's text comes first.
  if (rules) {
    let runL = Infinity;
    const runSt = inp.running && last >= 0 ? stepOf(spans[last]!).rule : null;
    if (runSt && inp.now != null) {
      const txt = rulesText(runSt);
      const w = inp.measure(txt, 12.5, 600);
      const nx = X(inp.now);
      const x = Math.max(plot.left + 2, Math.min(plot.right - nx >= w + 12 ? nx + 6 : nx - 6 - w, plot.right - w));
      text({ x, y: stepRowY, text: txt, size: 12.5, weight: 600, fill: TEXT, role: 'running' });
      runL = x;
    }
    let right = -1e9;
    spans.forEach((sp, k) => {
      if (inp.running && k === last) return;
      const kind = inp.ends[k];
      const st = stepOf(sp).rule;
      const prep = sp.frame === PREP_FRAME;
      if (!prep && (!kind || !st)) return;
      const txt = prep ? prepText(sp) : endedText(st!, kind!);
      const w = inp.measure(txt, 12.5, 600);
      const x = Math.max(plot.left + 2, x1Of(sp, k) - 5 - w);
      if ((prep && w + 5 > x1Of(sp, k) - x0Of(sp)) || x - right < 6 || x + w > runL - 6) return;
      text({ x, y: stepRowY, text: txt, size: 12.5, weight: 600, fill: prep ? MUTED : endedColor(st!, kind!), role: 'ended' });
      right = x + w;
    });
  } else {
    let right = -1e9;
    spans.forEach((sp, k) => {
      const st = stepOf(sp).rule;
      const prep = sp.frame === PREP_FRAME;
      if (prep && inp.running && k === last) return;
      if (!prep && !st) return;
      const early = !prep && canEndEarly(st!);
      const txt = prep ? prepText(sp) : `${early ? '≤' : ''}${fmtNum(st!.seconds)} s`;
      const w = inp.measure(txt, 12.5, 400);
      const mid = (x0Of(sp) + x1Of(sp, k)) / 2;
      const x = Math.max(plot.left + 2, Math.min(mid - w / 2, plot.right - w));
      if (x - right < 6 || (prep && w > x1Of(sp, k) - x0Of(sp))) return;
      text({ x, y: stepRowY, text: txt, size: 12.5, weight: 400, fill: early ? TEXT : MUTED, role: 'time' });
      right = x + w;
    });
  }

  if (inp.shotTarget) {
    text({ x: plot.right, y: shotRowY, text: `shot stops at ${inp.shotTarget}`, size: 13, weight: 400, fill: TEXT, align: 'right', role: 'shot' });
  }
  return { under, over };
};

// ─── Canvas ──────────────────────────────────────────────────────────

const font = (size: number, weight: number, italic?: boolean) =>
  `${italic ? 'italic ' : ''}${weight} ${size}px ui-sans-serif, system-ui, sans-serif`;

/** Text width in CSS px with the layer's font — `measure` for the layout. */
export const canvasMeasure =
  (ctx: CanvasRenderingContext2D) =>
  (text: string, size: number, weight: number): number => {
    ctx.save();
    ctx.font = font(size, weight);
    const w = ctx.measureText(text).width;
    ctx.restore();
    return w;
  };

/** Paint layout items (CSS px) on uPlot's canvas (device px). */
export const paintStepLayer = (ctx: CanvasRenderingContext2D, items: LayerItem[], dpr: number): void => {
  ctx.save();
  ctx.scale(dpr, dpr);
  for (const it of items) {
    ctx.save();
    if (it.kind === 'rect') {
      ctx.globalAlpha = it.alpha;
      ctx.fillStyle = it.fill;
      const rr = (ctx as unknown as { roundRect?: (x: number, y: number, w: number, h: number, r: number) => void }).roundRect;
      if (it.radius && typeof rr === 'function') {
        ctx.beginPath();
        rr.call(ctx, it.x, it.y, it.w, it.h, it.radius);
        ctx.fill();
      } else ctx.fillRect(it.x, it.y, it.w, it.h);
    } else if (it.kind === 'hatch') {
      ctx.beginPath();
      ctx.rect(it.x, it.y, it.w, it.h);
      ctx.clip();
      ctx.strokeStyle = it.color;
      ctx.globalAlpha = HATCH_ALPHA;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let d = -it.h; d < it.w; d += 7) {
        ctx.moveTo(it.x + d, it.y + it.h);
        ctx.lineTo(it.x + d + it.h, it.y);
      }
      ctx.stroke();
    } else if (it.kind === 'line') {
      ctx.globalAlpha = it.alpha ?? 1;
      ctx.strokeStyle = it.stroke;
      ctx.lineWidth = it.width;
      ctx.lineCap = 'round';
      ctx.setLineDash(it.dash ?? []);
      ctx.beginPath();
      ctx.moveTo(it.x1, it.y1);
      ctx.lineTo(it.x2, it.y2);
      ctx.stroke();
    } else {
      ctx.globalAlpha = it.alpha ?? 1;
      ctx.font = font(it.size, it.weight, it.italic);
      ctx.textAlign = it.align ?? 'left';
      ctx.textBaseline = 'alphabetic';
      if (it.halo) {
        ctx.lineWidth = 3;
        ctx.lineJoin = 'round';
        ctx.strokeStyle = '#111';
        ctx.strokeText(it.text, it.x, it.y);
      }
      ctx.fillStyle = it.fill;
      ctx.fillText(it.text, it.x, it.y);
    }
    ctx.restore();
  }
  ctx.restore();
};
