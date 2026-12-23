import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import {
  Show,
  createEffect,
  createSignal,
  onCleanup,
  onMount,
  type Accessor,
  type Component,
} from 'solid-js';
import type { GatewayShotRecord } from '../api';
import {
  DEFAULT_PROFILE_CHART,
  DEFAULT_SHOT_CHART_RULES,
  DEFAULT_SHOT_TEMPERATURE,
  DEFAULT_TRACE_VISIBILITY,
  type ShotTemperature,
  type TraceKey,
  type TraceVisibility,
} from '../prefs';
import { useUserPrefsOptional } from '../UserPrefsContext';
import { fmtNum } from '../profile/rulesChart';
import { TRACE_COLOR, TRACE_TRANSFORM, controlledTarget } from './chartTraces';
import { STEP_OVERSHOOT, drawStepLine } from './chartSteps';
import {
  MIX_FADED,
  SERIES_SCALE,
  axisTicks,
  laneLayout,
  paintLanes,
  paintShortfall,
  scaleRanges,
  seriesVisibility,
  temperatureSeries,
  type LaneGeom,
  type Lanes,
} from './chartLanes';
import {
  LAYER_AXIS_SIZE,
  LAYER_PAD_TOP,
  canvasMeasure,
  inferStepEnd,
  layerSteps,
  layoutStepLayer,
  PREP_FRAME,
  paintStepLayer,
  prepSpan,
  stepSpans,
  type EndKind,
  type Lane,
  type LayerStep,
  type ShotSamples,
  type StepLayer,
  type StepSpan,
} from './stepLayer';
import { RulesToggle } from './RulesToggle';

export interface StepBoundary {
  /** Seconds from shot start where the profile step changed. */
  xSec: number;
  /** The step index entered at this boundary (indexes profile.steps). */
  frame: number;
}

/**
 * Step transitions of a recorded shot: the times where `machine.profileFrame`
 * changes, mirroring the live chart's vertical step-boundary lines. Pure;
 * exported for testing. Frames without a recorded index are skipped, so older
 * records (no per-sample frame) simply yield no boundaries.
 */
export const shotStepBoundaries = (rec: GatewayShotRecord): StepBoundary[] => {
  const ms = rec.measurements;
  if (!ms || ms.length < 2) return [];
  const t0 = Date.parse(ms[0]!.machine.timestamp) / 1000;
  const out: StepBoundary[] = [];
  let last: number | undefined;
  for (const m of ms) {
    const f = m.machine.profileFrame;
    if (f == null) continue;
    // Forward-only: a step boundary is a step *entry*, and DE1 frames advance
    // monotonically (skipStep jumps forward). A decrease is the end-of-shot
    // reset toward idle, not a real step — so it never gets a label.
    if (last != null && f > last) {
      out.push({ xSec: Date.parse(m.machine.timestamp) / 1000 - t0, frame: f });
    }
    last = f;
  }
  return out;
};

/**
 * Time (shot-seconds) at which active brewing stopped — the start of the
 * post-stop settling tail the gateway keeps recording (~4 s). Drawn as an
 * unlabelled end divider so the last step's band doesn't visually swallow the
 * tail. Primary signal is the per-sample substate leaving the active-pour set
 * (`pouringDone` / state ≠ `espresso`), matching the counted-volume window;
 * falls back to the `profileFrame` stepping backward on older records that
 * lack per-sample state. Null when no tail is detectable (e.g. the optimistic
 * in-memory record, which freezes before the machine goes idle).
 */
export const shotEndSec = (rec: GatewayShotRecord): number | null => {
  const ms = rec.measurements;
  if (!ms || ms.length < 2) return null;
  const t0 = Date.parse(ms[0]!.machine.timestamp) / 1000;
  const at = (m: (typeof ms)[number]): number =>
    Date.parse(m.machine.timestamp) / 1000 - t0;
  // Primary: first sample where the pour has finished.
  let hasState = false;
  for (const m of ms) {
    const st = m.machine.state;
    if (!st) continue;
    hasState = true;
    if (st.substate === 'pouringDone' || (st.state && st.state !== 'espresso')) {
      return at(m);
    }
  }
  // A record with state but no finished pour has no tail to mark.
  if (hasState) return null;
  // Fallback (no per-sample state): the profileFrame stepping backward. A real
  // DE1 starts the shot still reporting the previous shot's last step, so a
  // step back while only that one step has been seen is the shot's start, not
  // its end (as in `stepSpans`).
  let last: number | undefined;
  let moved = false;
  for (const m of ms) {
    const f = m.machine.profileFrame;
    if (f == null) continue;
    if (last != null && f < last && moved) return at(m);
    if (last != null && f > last) moved = true;
    last = f;
  }
  return null;
};

/** A recorded shot's samples for the step layer. */
export const shotSamples = (rec: GatewayShotRecord): ShotSamples => {
  const ms = rec.measurements ?? [];
  const t0 = ms.length ? Date.parse(ms[0]!.machine.timestamp) / 1000 : 0;
  const ts = ms.map((m) => Date.parse(m.machine.timestamp) / 1000 - t0);
  const preparing = (i: number) => ms[i]!.machine.state?.substate === 'preparingForShot';
  return {
    n: ms.length,
    t: (i) => ts[i]!,
    // While preparing the machine still reports the last shot's step: no step
    // of this shot is running yet.
    frame: (i) => (preparing(i) ? undefined : (ms[i]!.machine.profileFrame ?? undefined)),
    pressure: (i) => ms[i]!.machine.pressure,
    flow: (i) => ms[i]!.machine.flow,
    weight: (i) => ms[i]!.scale?.weight ?? NaN,
    preparing,
  };
};

/** What the recorded shot was set to stop at: its yield when it was weighed,
 *  else the profile's volume; '' for neither. */
export const shotTargetText = (rec: GatewayShotRecord): string => {
  const yieldG = rec.workflow?.context?.targetYield ?? 0;
  const weighed = (rec.measurements ?? []).some((m) => Number.isFinite(m.scale?.weight ?? NaN));
  if (weighed && yieldG > 0) return `${fmtNum(yieldG)} g`;
  const vol = Number(rec.workflow?.profile?.target_volume ?? 0);
  if (!weighed && vol > 0) return `${fmtNum(vol)} mL`;
  return '';
};

/** The step layer worked out once per shot (layout is per draw). */
interface ShotSteps {
  samples: ShotSamples;
  spans: StepSpan[];
  steps: LayerStep[];
  ends: (EndKind | null)[];
  endSec: number | null;
  shotTarget: string;
}

const shotSteps = (rec: GatewayShotRecord): ShotSteps => {
  const samples = shotSamples(rec);
  const endSec = shotEndSec(rec);
  const spans = stepSpans(samples, endSec);
  const steps = layerSteps(rec.workflow?.profile?.steps);
  // The last step ran until the shot stopped; it only gets a reason when one
  // of its own rules fits.
  const ends = spans.map((sp) => inferStepEnd(steps[sp.frame]?.rule ?? null, samples, sp));
  const prep = prepSpan(samples);
  if (prep) {
    spans.unshift(prep);
    ends.unshift(null);
  }
  return { samples, spans, steps, ends, endSec, shotTarget: shotTargetText(rec) };
};

/** The compact Home preview: bare dashed lines at each step change. */
const drawShotStepLines = (u: uPlot, boundaries: StepBoundary[], endSec: number | null): void => {
  const top = u.bbox.top - STEP_OVERSHOOT;
  const bottom = u.bbox.top + u.bbox.height + STEP_OVERSHOOT;
  u.ctx.save();
  for (const b of boundaries) drawStepLine(u.ctx, Math.round(u.valToPos(b.xSec, 'x', true)) + 0.5, top, bottom);
  if (endSec != null) drawStepLine(u.ctx, Math.round(u.valToPos(endSec, 'x', true)) + 0.5, top, bottom);
  u.ctx.restore();
};

/**
 * Frozen-trace chart for a completed shot. Unlike `LiveShotChart` (which
 * streams), this is one-shot: when a shot record arrives, build the data
 * arrays, set them once, and never push again.
 *
 * Renders the same five solid traces as the live chart (pressure, flow,
 * weight flow, weight ÷10, mix temp ÷10) with the same colours via the
 * shared `chartTraces.ts` module, plus the dashed target overlays
 * (target pressure/flow/mix-temp) when the record carries the per-sample
 * setpoints — older records that don't simply render no dashed lines.
 *
 * Size + chrome are configurable: LastShotCard uses the compact default
 * (100px, no axes); the post-brew result screen renders it taller with
 * axes and drives per-trace `visibility` from its own clickable legend
 * (same show/hide UX as the live view). The legend itself lives in the
 * consumer — this component only applies the visibility to the series.
 */

// Which TraceVisibility flags gate each uPlot series index (1-based; 0 is x;
// see SERIES_SCALE) — the same rule as the live chart.
export const seriesShow = (
  v: TraceVisibility,
  temperature: ShotTemperature = DEFAULT_SHOT_TEMPERATURE,
): Record<number, boolean> => seriesVisibility(v, temperature);

// Missing or uncontrolled setpoints → null so uPlot draws a gap, not a
// misleading flat line at 0. It must be null: uPlot gaps only on null and
// joins across NaN with a straight line.
const target = (n: number | undefined, f: (x: number) => number): number | null =>
  n == null ? null : f(n);

/**
 * Walk a record's measurements once into uPlot-shaped AlignedData: 11 arrays —
 * time, then the ten series of SERIES_SCALE (temperatures in °C). Pure;
 * exported for testing.
 */
export const buildShotChartData = (
  rec: GatewayShotRecord,
): uPlot.AlignedData => {
  if (!rec.measurements.length) {
    return SERIES_SCALE.map(() => []) as unknown as uPlot.AlignedData;
  }
  const ms = rec.measurements;
  const t0 = Date.parse(ms[0]!.machine.timestamp) / 1000;
  const ts: number[] = [];
  const pressure: number[] = [];
  const flow: number[] = [];
  const weight: number[] = [];
  const weightFlow: number[] = [];
  const tPressure: (number | null)[] = [];
  const tFlow: (number | null)[] = [];
  for (const m of ms) {
    ts.push(Date.parse(m.machine.timestamp) / 1000 - t0);
    pressure.push(TRACE_TRANSFORM.pressure(m.machine.pressure));
    flow.push(TRACE_TRANSFORM.flow(m.machine.flow));
    weight.push(m.scale ? TRACE_TRANSFORM.weight(m.scale.weight) : NaN);
    const wf = m.scale?.weightFlow;
    weightFlow.push(wf != null ? TRACE_TRANSFORM.weightFlow(wf) : NaN);
    const tp = m.machine.targetPressure;
    const tf = m.machine.targetFlow;
    tPressure.push(target(controlledTarget(tp, tf), TRACE_TRANSFORM.pressure));
    tFlow.push(target(controlledTarget(tf, tp), TRACE_TRANSFORM.flow));
  }
  const temp = temperatureSeries(
    ms.length,
    (i) => ms[i]!.machine.groupTemperature,
    (i) => ms[i]!.machine.targetGroupTemperature,
    (i) => ms[i]!.machine.mixTemperature,
    (i) => ms[i]!.machine.targetMixTemperature,
  );
  return [
    ts, pressure, flow, weight, temp.coffee, weightFlow, tPressure, tFlow,
    temp.coffeeTarget, temp.mix, temp.mixTarget,
  ] as uPlot.AlignedData;
};

export const ShotMiniChart: Component<{
  shot: Accessor<GatewayShotRecord | null>;
  /** Chart height in px. Default 100 (compact). Ignored when `fill`. */
  height?: number;
  /** Fill the parent's height (flex chart area) instead of a fixed
   *  height — the post-brew screen uses this so the chart grows like the
   *  live chart. The container must have a real height (flex:1). */
  fill?: boolean;
  /** Render time (x) + compressed-value (y) axes. Default false. */
  showAxes?: boolean;
  /** Per-trace show/hide. Driven by the consumer's legend. When omitted,
   *  all traces show. */
  visibility?: Accessor<TraceVisibility>;
  /** Draw the profile's steps. With `showAxes`, the full step layer (names
   *  band, what ended each step, the corner rules switch), like the live
   *  chart; without (the compact Home preview), bare lines at each change. */
  stepBoundaries?: boolean;
  /** Enable the interactive crosshair (full-mode review overlay only). Off by
   *  default, so the inline detail and Home preview stay static. */
  cursor?: boolean;
  /** Reports the hovered sample index (or null) as the crosshair scrubs.
   *  Pairs with `cursor` to drive a readout strip. */
  onHover?: (idx: number | null) => void;
  /** Render right-edge value flags that track the crosshair (full-mode only):
   *  each visible solid trace gets a colour-matched pill at its value's height
   *  plus an on-curve dot at the cursor. Requires `cursor`. */
  cursorFlags?: boolean;
}> = (p) => {
  let container!: HTMLDivElement;
  let chart: uPlot | undefined;
  const prefs = useUserPrefsOptional();
  const rules = (): boolean => prefs?.shotChartRules() ?? DEFAULT_SHOT_CHART_RULES;
  // The full step layer: on the larger (axed) charts only.
  const fullLayer = (): boolean => !!p.stepBoundaries && !!p.showAxes;
  const temperature = (): ShotTemperature => prefs?.shotTemperature() ?? DEFAULT_SHOT_TEMPERATURE;
  const showTemp = (): boolean => (p.visibility?.() ?? DEFAULT_TRACE_VISIBILITY).temp;
  // Separate lanes: on the full charts only (the compact preview stays shared).
  const separate = (): boolean => fullLayer() && (prefs?.profileChart().lanes ?? DEFAULT_PROFILE_CHART.lanes) === 'separate';
  const lanesMode = (): Lanes => (separate() ? 'separate' : 'shared');
  // Current shot's steps, read by the uPlot hooks.
  let stepBounds: StepBoundary[] = [];
  let steps: ShotSteps | null = null;
  let layer: StepLayer | null = null;
  const [showSteps, setShowSteps] = createSignal(true); // the `steps` visibility flag
  const [hasSteps, setHasSteps] = createSignal(false); // the shot recorded its steps

  // ─── Right-edge value flags (C3) ──────────────────────────────────────
  // Each solid series maps to its colour, unit and the INVERSE of its plot
  // transform — the pill sits at the compressed plotted value's height but
  // shows the real-unit number. Built imperatively (not via signals) and
  // updated straight from the cursor hook, matching this chart's hot-path
  // "bypass Solid reactivity" pattern.
  interface FlagSpec {
    series: number;
    visKey: TraceKey;
    scale: string;
    /** Extra condition (the mix pair: only with the `mix` choice). */
    when?: () => boolean;
    color: string;
    unit: string;
    digits: number;
    toReal: (plotted: number) => number;
  }
  const FLAG_SPECS: FlagSpec[] = [
    { series: 1, visKey: 'pressure', scale: 'y', color: TRACE_COLOR.pressure, unit: 'bar', digits: 1, toReal: (n) => n },
    { series: 2, visKey: 'flow', scale: 'yf', color: TRACE_COLOR.flow, unit: 'mL/s', digits: 1, toReal: (n) => n },
    { series: 3, visKey: 'weight', scale: 'y', color: TRACE_COLOR.weight, unit: 'g', digits: 1, toReal: (n) => n * 10 },
    { series: 4, visKey: 'temp', scale: 'yt', color: TRACE_COLOR.mixTemperature, unit: '°C', digits: 1, toReal: (n) => n },
    { series: 5, visKey: 'weightFlow', scale: 'yf', color: TRACE_COLOR.weightFlow, unit: 'g/s', digits: 1, toReal: (n) => n },
    { series: 9, visKey: 'temp', scale: 'yt', color: MIX_FADED, unit: '°C mix', digits: 1, toReal: (n) => n, when: () => temperature() === 'mix' },
  ];
  const SVG_NS = 'http://www.w3.org/2000/svg' as const;
  const flagEls = new Map<
    number,
    { pill: HTMLDivElement; num: HTMLSpanElement; dot: HTMLDivElement; line: SVGLineElement }
  >();
  let lastFlagIdx: number | null = null;
  // Which side of the cursor the value column rides on. Sticky (hysteresis) so
  // it doesn't flip-flop while scrubbing past the threshold near the edge.
  let flagSide: 'left' | 'right' = 'right';
  const FLAG_OFFSET = 26; // px gap from cursor to the column's near edge
  const FLAG_RESERVE = 104; // room a side needs before the column flips
  const FLAG_HYSTERESIS = 28;
  const FLAG_GAP = 22; // min vertical spacing between de-collided pills

  // Vertical-position tween: chips (and their leaders' pill-end) ease toward
  // the trace value, so a big jump glides instead of teleporting. Horizontal
  // follow and the on-curve dot stay instant — the column stays locked to the
  // finger and the dot stays truthful on the line while the label catches up.
  const FLAG_TAU = 35; // ms time-constant → ~90ms settle, frame-rate independent
  // A horizontal cursor jump beyond this (a tap far from the last position, vs.
  // a continuous drag) snaps the flags to the new height instead of easing —
  // otherwise they'd slide in from the previous, unrelated Y ("from nowhere").
  const FLAG_JUMP_PX = 80;
  const flagAnim = new Map<number, { curY: number; targetY: number; active: boolean }>();
  let flagRaf: number | null = null;
  let flagRafTs: number | null = null;
  let lastCursorX: number | null = null;
  // Time isn't a trace value — it's the x-position itself — so it rides the
  // foot of the crosshair (by the time axis) rather than sitting in a flag.
  let timeLabelEl: HTMLDivElement | undefined;
  // Step the crosshair is currently in. Drives the active-step highlight on the
  // canvas labels; null when not scrubbing (every label at full weight).
  let activeStepFrame: number | null = null;

  const writeFlagY = (series: number, y: number): void => {
    const els = flagEls.get(series);
    if (!els) return;
    els.pill.style.top = `${y}px`;
    els.line.setAttribute('y2', `${y}`);
  };

  const stepFlagAnim = (ts: number): void => {
    flagRaf = null;
    const dt = flagRafTs == null ? 16 : Math.min(64, ts - flagRafTs);
    flagRafTs = ts;
    const alpha = 1 - Math.exp(-dt / FLAG_TAU);
    let moving = false;
    for (const [series, st] of flagAnim) {
      if (!st.active) continue;
      const diff = st.targetY - st.curY;
      if (Math.abs(diff) < 0.5) {
        if (st.curY !== st.targetY) {
          st.curY = st.targetY;
          writeFlagY(series, st.curY);
        }
        continue;
      }
      st.curY += diff * alpha;
      writeFlagY(series, st.curY);
      moving = true;
    }
    if (moving) flagRaf = requestAnimationFrame(stepFlagAnim);
    else flagRafTs = null;
  };

  const ensureFlagAnim = (): void => {
    if (flagRaf != null) return;
    for (const st of flagAnim.values()) {
      if (st.active && Math.abs(st.targetY - st.curY) >= 0.5) {
        flagRafTs = null;
        flagRaf = requestAnimationFrame(stepFlagAnim);
        return;
      }
    }
  };

  const buildFlags = (): void => {
    const layer = document.createElement('div');
    layer.className = 'chart-flags';
    // Leader lines share one SVG, added first so the pills/dots paint above.
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'chart-flags__leaders');
    layer.append(svg);
    for (const spec of FLAG_SPECS) {
      const line = document.createElementNS(SVG_NS, 'line');
      line.setAttribute('class', 'chart-flag__leader');
      line.setAttribute('stroke', spec.color);
      line.style.display = 'none';
      svg.append(line);

      const pill = document.createElement('div');
      pill.className = 'chart-flag';
      pill.style.setProperty('--flag-color', spec.color);
      pill.style.display = 'none';
      const num = document.createElement('span');
      num.className = 'chart-flag__num';
      const unit = document.createElement('span');
      unit.className = 'chart-flag__unit';
      unit.textContent = spec.unit;
      pill.append(num, unit);

      const dot = document.createElement('div');
      dot.className = 'chart-flag__dot';
      dot.style.setProperty('--flag-color', spec.color);
      dot.style.display = 'none';

      layer.append(dot, pill);
      flagEls.set(spec.series, { pill, num, dot, line });
    }
    const time = document.createElement('div');
    time.className = 'chart-time';
    time.style.display = 'none';
    layer.append(time);
    timeLabelEl = time;
    container.style.position = 'relative';
    container.append(layer);
  };

  const hideAllFlags = (): void => {
    for (const [series, els] of flagEls) {
      els.pill.style.display = 'none';
      els.dot.style.display = 'none';
      els.line.style.display = 'none';
      const st = flagAnim.get(series);
      if (st) st.active = false;
    }
    if (timeLabelEl) timeLabelEl.style.display = 'none';
  };

  const updateFlags = (idx: number | null): void => {
    lastFlagIdx = idx;
    const u = chart;
    if (!u || !flagEls.size) return;
    const t = u.data[0]?.[idx ?? -1];
    if (idx == null || t == null) {
      lastCursorX = null;
      if (activeStepFrame !== null) {
        activeStepFrame = null;
        u.redraw();
      }
      hideAllFlags();
      return;
    }
    // Active-step highlight: redraw the labels only when the step actually
    // changes (a handful of times per scrub), not on every cursor move.
    const machine = p.shot()?.measurements?.[idx]?.machine;
    // While preparing the machine still reports the last shot's step.
    const frame = machine?.state?.substate === 'preparingForShot' ? PREP_FRAME : (machine?.profileFrame ?? null);
    if (frame !== activeStepFrame) {
      activeStepFrame = frame;
      u.redraw();
    }
    const v = p.visibility?.() ?? DEFAULT_TRACE_VISIBILITY;
    const over = u.over;
    const plotLeft = over.offsetLeft;
    const plotTop = over.offsetTop;
    const plotW = over.offsetWidth;
    const plotH = over.offsetHeight;
    const cursorX = plotLeft + u.valToPos(t, 'x');
    // Discontinuous horizontal jump (a far tap) → snap; a continuous drag eases.
    const jump = lastCursorX == null || Math.abs(cursorX - lastCursorX) > FLAG_JUMP_PX;
    lastCursorX = cursorX;

    // Park the column on the side of the cursor with room; stay there until the
    // other side is clearly better, so it doesn't flip-flop mid-scrub.
    const roomRight = plotLeft + plotW - cursorX;
    if (flagSide === 'right' && roomRight < FLAG_RESERVE) flagSide = 'left';
    else if (flagSide === 'left' && roomRight > FLAG_RESERVE + FLAG_HYSTERESIS) flagSide = 'right';
    const nearX = flagSide === 'right' ? cursorX + FLAG_OFFSET : cursorX - FLAG_OFFSET;

    // Collect the visible, finite traces; the rest hide.
    const active: Array<{ spec: FlagSpec; curveY: number; flagY: number; real: number }> = [];
    for (const spec of FLAG_SPECS) {
      const els = flagEls.get(spec.series)!;
      const plotted = u.data[spec.series]?.[idx];
      if (!v[spec.visKey] || (spec.when && !spec.when()) || plotted == null || !Number.isFinite(plotted)) {
        els.pill.style.display = 'none';
        els.dot.style.display = 'none';
        els.line.style.display = 'none';
        const st = flagAnim.get(spec.series);
        if (st) st.active = false;
        continue;
      }
      const curveY = plotTop + u.valToPos(plotted, spec.scale);
      active.push({ spec, curveY, flagY: curveY, real: spec.toReal(plotted) });
    }
    // Vertical de-collision: walk top→bottom, push overlapping pills down.
    active.sort((a, b) => a.curveY - b.curveY);
    let prev = -Infinity;
    for (const a of active) {
      if (a.flagY < prev + FLAG_GAP) a.flagY = prev + FLAG_GAP;
      prev = a.flagY;
    }
    for (const a of active) {
      const els = flagEls.get(a.spec.series)!;
      els.num.textContent = a.real.toFixed(a.spec.digits);
      els.pill.style.display = '';
      els.pill.style.left = `${nearX}px`;
      els.pill.style.transform =
        flagSide === 'right' ? 'translateY(-50%)' : 'translate(-100%, -50%)';
      els.dot.style.display = '';
      els.dot.style.left = `${cursorX}px`;
      els.dot.style.top = `${a.curveY}px`;
      // Faded leader from the on-curve dot (instant) to the pill's near edge.
      els.line.style.display = '';
      els.line.setAttribute('x1', `${cursorX}`);
      els.line.setAttribute('y1', `${a.curveY}`);
      els.line.setAttribute('x2', `${nearX}`);
      // Vertical (pill.top + leader y2) eases toward flagY; snap on (re)appear
      // so a returning flag doesn't slide in from a stale position.
      let st = flagAnim.get(a.spec.series);
      if (!st || !st.active || jump) st = { curY: a.flagY, targetY: a.flagY, active: true };
      else st.targetY = a.flagY;
      st.active = true;
      flagAnim.set(a.spec.series, st);
      writeFlagY(a.spec.series, st.curY);
    }

    // Time label: foot of the crosshair, in the time-axis strip, tracking the
    // cursor horizontally (clamped so it never clips at the plot edges).
    if (timeLabelEl) {
      timeLabelEl.textContent = `${t.toFixed(1)} s`;
      const half = 24;
      const cx = Math.max(plotLeft + half, Math.min(plotLeft + plotW - half, cursorX));
      // Sit the chip exactly on the tick-number row. uPlot draws those near the
      // top of the axis strip (not its centre), so anchor the chip's centre a
      // small fixed distance below the plot rather than at the strip midpoint.
      timeLabelEl.style.left = `${cx}px`;
      timeLabelEl.style.top = `${plotTop + plotH + 20}px`;
      timeLabelEl.style.display = '';
    }
    ensureFlagAnim();
  };
  // Resolve the height uPlot should draw at: the container's measured
  // height when filling, else the fixed prop.
  const chartHeight = (): number =>
    p.fill ? container.clientHeight || 240 : (p.height ?? 100);

  onMount(() => {
    // Cursor-move subscribers: report the hovered index out, and/or refresh
    // the on-chart value flags. Combined into one hook array so both fire.
    const setCursorHooks: Array<(u: uPlot) => void> = [];
    if (p.onHover) setCursorHooks.push((u) => p.onHover!(u.cursor.idx ?? null));
    if (p.cursorFlags) setCursorHooks.push((u) => updateFlags(u.cursor.idx ?? null));

    const axisStroke = '#9aa0aa';
    const gridStroke = 'rgba(255, 255, 255, 0.07)';
    const axis = (label?: string): uPlot.Axis => ({
      show: true,
      stroke: axisStroke,
      grid: { stroke: gridStroke, width: 1 },
      ticks: { stroke: gridStroke, width: 1 },
      font: '11px system-ui, sans-serif',
      ...(label ? { label, labelFont: '11px system-ui, sans-serif' } : {}),
      size: 34,
    });
    const layerOn = (): boolean => fullLayer() && showSteps() && !!steps?.spans.length;
    const ranges = () => scaleRanges(lanesMode(), showTemp());
    let tickLabels = new Map<number, string>();
    // Each lane's geometry (CSS px), with separate lanes.
    const laneGeoms = (u: uPlot): Partial<Record<'pressure' | 'flow' | 'temp', LaneGeom>> => {
      const dpr = window.devicePixelRatio || 1;
      const l = laneLayout(showTemp());
      const left = u.bbox.left / dpr;
      const right = (u.bbox.left + u.bbox.width) / dpr;
      const geom = (scale: string, spec: LaneGeom['spec']): LaneGeom => ({ left, right, spec, Y: (v) => u.valToPos(v, scale, true) / dpr });
      return { pressure: geom('y', l.pressure), flow: geom('yf', l.flow), ...(l.temp ? { temp: geom('yt', l.temp) } : {}) };
    };
    const xAxis = axis('seconds');
    const layerHooks = (): uPlot.Hooks.Arrays => {
      if (!p.stepBoundaries) return {};
      if (!fullLayer()) {
        return {
          draw: [(u: uPlot) => { if (showSteps()) drawShotStepLines(u, stepBounds, steps?.endSec ?? null); }],
        };
      }
      return {
        drawAxes: [
          (u: uPlot) => {
            layer = null;
            const dpr = window.devicePixelRatio || 1;
            const lanes = separate() ? laneGeoms(u) : null;
            if (lanes) paintLanes(u.ctx, lanes, dpr);
            // Separate lanes, coffee only: shade where the mix water fell short.
            if (lanes?.temp && temperature() === 'coffee') {
              const ms = p.shot()?.measurements ?? [];
              paintShortfall(
                u.ctx, u.data[0], u.data[9] as (number | null)[], u.data[10] as (number | null)[],
                (i) => ms[i]?.machine.state?.substate === 'preparingForShot',
                (x) => u.valToPos(x, 'x', true) / dpr,
                lanes.temp.Y,
                dpr,
              );
            }
            const s = steps;
            if (!s || !layerOn()) return;
            const bb = u.bbox;
            const laneOpts: { lanes?: Partial<Record<'pressure' | 'flow', Lane>>; tempY?: ((c: number) => number) | null } = lanes
              ? {
                  lanes: Object.fromEntries(
                    (['pressure', 'flow'] as const).map((k) => [k, { top: lanes[k]!.Y(lanes[k]!.spec.max), bottom: lanes[k]!.Y(lanes[k]!.spec.min), Y: lanes[k]!.Y }]),
                  ),
                  tempY: lanes.temp ? lanes.temp.Y : null,
                }
              : { tempY: (c) => u.valToPos(c, 'yt', true) / dpr };
            const active = activeStepFrame == null ? -1 : s.spans.findIndex((sp) => sp.frame === activeStepFrame);
            layer = layoutStepLayer({
              spans: s.spans,
              steps: s.steps,
              ends: s.ends,
              running: false,
              active,
              rules: rules(),
              endSec: s.endSec,
              X: (t) => u.valToPos(t, 'x', true) / dpr,
              Y: (v) => u.valToPos(v, 'y', true) / dpr,
              plot: { left: bb.left / dpr, top: bb.top / dpr, right: (bb.left + bb.width) / dpr, bottom: (bb.top + bb.height) / dpr },
              shotTarget: s.shotTarget,
              measure: canvasMeasure(u.ctx),
              ...laneOpts,
            });
            paintStepLayer(u.ctx, layer.under, dpr);
          },
        ],
        draw: [(u: uPlot) => { if (layer) paintStepLayer(u.ctx, layer.over, window.devicePixelRatio || 1); }],
      };
    };
    const opts: uPlot.Options = {
      width: container.clientWidth || 280,
      height: chartHeight(),
      legend: { show: false },
      ...(fullLayer()
        ? { padding: [() => (layerOn() ? LAYER_PAD_TOP : 12), null, null, null] as uPlot.Padding }
        : {}),
      // Crosshair only in full-mode (opt-in); never a drag-zoom. Static
      // otherwise, exactly as the inline/preview charts have always been.
      cursor: p.cursor
        ? { show: true, x: true, y: false, drag: { x: false, y: false } }
        : { show: false, drag: { x: false, y: false } },
      // pxAlign:0 matches the live chart — lets canvas AA engage on gentle
      // slopes (otherwise stroke coords floor to integer px and stair-step).
      pxAlign: 0,
      scales: {
        x: { time: false },
        y: { range: () => ranges().y },
        yf: { range: () => ranges().yf },
        yt: { range: () => ranges().yt },
      },
      axes: p.showAxes
        ? [
            fullLayer()
              ? {
                  ...xAxis,
                  // No vertical grid with the step layer: its dividers mark time.
                  grid: { show: false },
                  // Tick numbers, then the step row and "shot stops at".
                  size: () => (layerOn() ? LAYER_AXIS_SIZE : 34),
                }
              : xAxis,
            {
              ...axis(),
              ...(fullLayer()
                ? {
                    splits: () => {
                      const ticks = axisTicks(lanesMode(), showTemp());
                      tickLabels = new Map(ticks.map((tk) => [tk.at, tk.label]));
                      return ticks.map((tk) => tk.at);
                    },
                    values: (_u: uPlot, splits: number[]) => splits.map((sp) => tickLabels.get(sp) ?? String(sp)),
                  }
                : {}),
            },
          ]
        : [{ show: false }, { show: false }],
      series: [
        {},
        { stroke: TRACE_COLOR.pressure, width: 1.5, points: { show: false }, scale: 'y' },
        { stroke: TRACE_COLOR.flow, width: 1.5, points: { show: false }, scale: 'yf' },
        { stroke: TRACE_COLOR.weight, width: 1.5, points: { show: false }, scale: 'y' },
        { stroke: TRACE_COLOR.mixTemperature, width: 1.5, points: { show: false }, scale: 'yt' },
        { stroke: TRACE_COLOR.weightFlow, width: 1.5, points: { show: false }, scale: 'yf' },
        // Dashed setpoint overlays — same colour as their primary trace.
        { stroke: TRACE_COLOR.pressure, width: 1, dash: [5, 4], points: { show: false }, scale: 'y' },
        { stroke: TRACE_COLOR.flow, width: 1, dash: [5, 4], points: { show: false }, scale: 'yf' },
        { stroke: TRACE_COLOR.mixTemperature, width: 1, dash: [5, 4], points: { show: false }, scale: 'yt' },
        // The mix pair, faded (shown with the `mix` temperature choice).
        { stroke: MIX_FADED, width: 1.5, points: { show: false }, scale: 'yt' },
        { stroke: MIX_FADED, width: 1, dash: [5, 4], points: { show: false }, scale: 'yt' },
      ],
      hooks: {
        ...layerHooks(),
        ...(setCursorHooks.length ? { setCursor: setCursorHooks } : {}),
      },
    };
    chart = new uPlot(opts, SERIES_SCALE.map(() => []) as unknown as uPlot.AlignedData, container);

    if (p.cursorFlags) {
      buildFlags();
      onCleanup(() => {
        if (flagRaf != null) cancelAnimationFrame(flagRaf);
      });
    }

    // Touch fix: uPlot tracks the cursor off `mousemove`, which a touch drag
    // never fires — so the crosshair "triggers but doesn't follow" on the
    // tablet. Bridge pointer events (touch/pen) into uPlot's cursor, with
    // `touch-action: none` so the browser doesn't steal the drag as a scroll,
    // and pointer capture so a finger that drifts keeps scrubbing. Mouse is
    // left to uPlot's own handling.
    if (p.cursor) {
      const over = chart.over;
      over.style.touchAction = 'none';
      const moveCursor = (e: PointerEvent): void => {
        if (e.pointerType === 'mouse') return;
        const rect = over.getBoundingClientRect();
        chart?.setCursor({ left: e.clientX - rect.left, top: e.clientY - rect.top });
      };
      const onDown = (e: PointerEvent): void => {
        if (e.pointerType === 'mouse') return;
        over.setPointerCapture?.(e.pointerId);
        moveCursor(e);
      };
      over.addEventListener('pointerdown', onDown);
      over.addEventListener('pointermove', moveCursor);
      onCleanup(() => {
        over.removeEventListener('pointerdown', onDown);
        over.removeEventListener('pointermove', moveCursor);
      });
    }

    const ro = new ResizeObserver(([entry]) => {
      if (!entry) return;
      chart?.setSize({
        width: entry.contentRect.width,
        height: p.fill ? entry.contentRect.height : (p.height ?? 100),
      });
    });
    ro.observe(container);

    onCleanup(() => {
      ro.disconnect();
      chart?.destroy();
    });
  });

  createEffect(() => {
    const rec = p.shot();
    if (!rec || !chart) return;
    if (p.stepBoundaries) {
      stepBounds = shotStepBoundaries(rec);
      steps = shotSteps(rec);
      setHasSteps(steps.spans.length > 0);
    }
    // The layer's padding and axis height depend on the shot (no steps → none):
    // re-fit before the data lands.
    if (fullLayer()) chart.setSize({ width: chart.width, height: chart.height });
    chart.setData(buildShotChartData(rec));
  });

  // The steps toggle and rules/simple re-fit the chart (padding + axis height).
  let firstLayerRun = true;
  // So do the lanes, the temperature (its lane) and its choice.
  createEffect(() => {
    showSteps();
    rules();
    lanesMode();
    showTemp();
    temperature();
    if (firstLayerRun) { firstLayerRun = false; return; }
    if (!chart || !fullLayer()) return;
    chart.setSize({ width: chart.width, height: chart.height });
    // Not redraw(): right after setData uPlot hasn't settled the time range
    // yet, and redraw() would reset it to empty. setData re-derives it.
    chart.setData(chart.data);
  });

  // Apply per-trace visibility (legend show/hide) — same setSeries
  // mechanism the live chart uses. setSeries triggers a redraw, which re-runs
  // the step-boundary draw hook, so toggling `steps` reflects immediately.
  createEffect(() => {
    const v = p.visibility?.();
    if (!chart || !v) return;
    setShowSteps(v.steps ?? true);
    const show = seriesShow(v, temperature());
    for (const idx of Object.keys(show)) {
      chart.setSeries(Number(idx), { show: show[Number(idx)] });
    }
    // Re-evaluate flags at the parked cursor so a just-hidden trace drops its
    // flag (and a re-shown one returns) without needing a fresh pointer move.
    if (p.cursorFlags) updateFlags(lastFlagIdx);
  });

  const chartEl = (
    <div
      ref={container}
      class="mini-chart"
      classList={{ 'mini-chart--fill': p.fill }}
      data-testid="shot-mini-chart"
    />
  );
  // With the full step layer, a positioned box for the corner rules switch.
  if (!fullLayer()) return chartEl;
  return (
    <div
      class="shot-chart-wrap"
      classList={{ 'shot-chart-wrap--fill': p.fill, 'shot-chart-wrap--layer': showSteps() && hasSteps() }}
    >
      {chartEl}
      <Show when={prefs && showSteps() && hasSteps()}>
        <RulesToggle
          rules={rules()}
          onChange={(v) => prefs?.setShotChartRules(v)}
          testId="shot-mini-chart-rules-toggle"
        />
      </Show>
    </div>
  );
};
