import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import {
  Show,
  createEffect,
  onCleanup,
  onMount,
  type Accessor,
  type Component,
} from 'solid-js';
import type { ProfileSnapshot } from '../api';
import type { LiveShotBuffers } from '../liveShot';
import {
  DEFAULT_CHART_SMOOTHING,
  DEFAULT_PROFILE_CHART,
  DEFAULT_SHOT_TEMPERATURE,
  DEFAULT_TRACE_VISIBILITY,
  type ChartSmoothing,
  type ShotTemperature,
  type TraceVisibility,
} from '../prefs';
import { useUserPrefsOptional } from '../UserPrefsContext';
import { TRACE_COLOR, TRACE_TRANSFORM, controlledTarget } from './chartTraces';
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
  AHEAD_SEC,
  LAYER_AXIS_SIZE,
  LAYER_PAD_TOP,
  canvasMeasure,
  inferStepEnd,
  layerSteps,
  layoutStepLayer,
  paintStepLayer,
  prepSpan,
  stepSpans,
  type EndKind,
  type Lane,
  type LayerStep,
  type ShotSamples,
  type StepLayer,
} from './stepLayer';
import { RulesToggle } from './RulesToggle';

/**
 * Streaming uPlot chart for the live brew drawer. Hot path bypasses Solid
 * reactivity: a single createEffect tracks `frameCount`, then slices the
 * caller's typed-array buffers up to the current cursor and calls
 * `chart.setData()` once. Per-frame data never touches Solid signals.
 *
 * With shared lanes everything lands on one ~0–12 ruler: pressure and flow
 * raw, weight ÷10, temperatures ÷10 (their `yt` scale is 0–120 °C). With
 * separate lanes pressure, flow and temperature get a lane each — see
 * `chartLanes.ts`. Which temperatures show is the `ShotTemperature` pref:
 * the coffee pair, or that plus the mix pair faded; separate lanes in
 * `coffee` also shade where the mix water was under its target.
 *
 * Targets paint as dashed siblings. The readouts row in LiveEspressoView
 * carries the real units.
 */
export interface LiveShotChartProps {
  buffers: LiveShotBuffers;
  frameCount: Accessor<number>;
  /** When provided, each step transition gets a label with the matching
   *  step's name from the profile. Null/undefined hides labels but still
   *  draws the vertical boundary lines. */
  profile?: Accessor<ProfileSnapshot | null>;
  /**
   * Line smoothing mode for the solid traces — see `ChartSmoothing` in
   * `src/prefs.ts`. Defaults to `DEFAULT_CHART_SMOOTHING` ('rounded'),
   * which softens corner pixels without modifying the data path.
   */
  smoothing?: ChartSmoothing;
  /**
   * Per-trace visibility. When provided and a flag flips, the matching
   * uPlot series is shown/hidden via `setSeries`. Defaults to
   * `DEFAULT_TRACE_VISIBILITY` (all visible).
   */
  visibility?: Accessor<TraceVisibility>;
  /** Step layer: the rules (default) or the simple view. */
  rules?: Accessor<boolean>;
  /** When set, a corner icon flips `rules`. */
  onRulesChange?: (rules: boolean) => void;
  /** The shot's stop target for "shot stops at …" ("36 g"); '' for none. */
  shotTarget?: Accessor<string>;
}

const X_SCALE = 'x';
const Y_SCALE = 'y';
const YF_SCALE = 'yf';
const YT_SCALE = 'yt';

// Per-trace transforms — shared with ShotMiniChart via `chartTraces.ts`.
// Centralising keeps the live chart and the historical mini chart aligned
// on units and visual scale.
const transform = TRACE_TRANSFORM;

// Pre-allocated scratch arrays for the transformed slices we hand to uPlot.
// uPlot wants AlignedData = number[][] (regular arrays), so we still allocate
// shallow JS arrays per setData() — but only of length `cursor`, not the
// 6000-frame buffer capacity. This is the hottest realistic alloc; we keep
// the typed buffers themselves immutable.
const sliceArray = (src: Float64Array, n: number, f: (x: number) => number): number[] => {
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) out[i] = f(src[i]!);
  return out;
};

// A pressure/flow target, gapped where the step doesn't control it. The gap
// must be null: uPlot gaps only on null and joins across NaN with a line.
const sliceTarget = (src: Float64Array, other: Float64Array, n: number, f: (x: number) => number): (number | null)[] => {
  const out = new Array<number | null>(n);
  for (let i = 0; i < n; i++) {
    const v = controlledTarget(src[i]!, other[i]!);
    out[i] = v == null ? null : f(v);
  }
  return out;
};

const sliceTemp = (src: Float64Array): ((i: number) => number) => (i) => src[i]!;

const sliceXSeconds = (src: Float64Array, n: number): number[] => {
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) out[i] = src[i]! / 1000;
  return out;
};

/**
 * Effective per-series visibility (1-based uPlot indexes; see
 * `SERIES_SCALE`): targets need their primary AND the master `targets` flag,
 * and the mix pair shows only with the `mix` temperature choice. Pure.
 */
export const resolveSeriesVisibility = (
  v: TraceVisibility,
  temperature: ShotTemperature = DEFAULT_SHOT_TEMPERATURE,
): Record<number, boolean> => seriesVisibility(v, temperature);

/** The live buffers as the step layer reads them. While warming up, a real
 *  DE1 still reports the step the previous shot ended on, so those samples
 *  have no step: none is running yet. Exported for testing. */
export const liveStepSamples = (buffers: LiveShotBuffers): ShotSamples => ({
  get n() {
    return buffers.cursor;
  },
  t: (i) => buffers.tMs[i]! / 1000,
  frame: (i) => (buffers.substates[i] === 'preparingForShot' ? undefined : buffers.profileFrame[i]),
  pressure: (i) => buffers.pressure[i]!,
  flow: (i) => buffers.flow[i]!,
  weight: (i) => buffers.weight[i]!,
  preparing: (i) => buffers.substates[i] === 'preparingForShot',
});

/** The machine's latest target for a pump; undefined when it doesn't control
 *  it (the DE1 sends 0) or there are no samples. Exported for testing. */
export const liveRunTarget = (buffers: LiveShotBuffers, pump: 'pressure' | 'flow' | null | undefined): number | undefined => {
  const n = buffers.cursor;
  if (n < 1 || !pump) return undefined;
  const tp = buffers.targetPressure[n - 1]!;
  const tf = buffers.targetFlow[n - 1]!;
  return pump === 'pressure' ? controlledTarget(tp, tf) : controlledTarget(tf, tp);
};

/**
 * The step layer for the live buffers: works out the steps so far and what
 * ended each finished one (cached — a finished step's end never changes), and
 * lays them out for this draw. Null when the layer is off or there's no data.
 */
const createLiveStepLayer = (
  buffers: LiveShotBuffers,
  getProfile: () => ProfileSnapshot | null,
  getRules: () => boolean,
  getShotTarget: () => string,
  getLanes: (u: uPlot) => { lanes?: Partial<Record<'pressure' | 'flow', Lane>>; tempY?: ((c: number) => number) | null },
) => {
  const samples = liveStepSamples(buffers);
  let stepsFor: ProfileSnapshot | null | undefined;
  let steps: LayerStep[] = [];
  const ends = new Map<string, EndKind | null>();
  let lastN = 0;
  return (u: uPlot): StepLayer | null => {
    const n = buffers.cursor;
    if (n < lastN) ends.clear(); // a new shot
    lastN = n;
    if (n < 1) return null;
    const profile = getProfile();
    if (profile !== stepsFor) {
      stepsFor = profile;
      steps = layerSteps(profile?.steps);
    }
    const spans = stepSpans(samples);
    const endKinds = spans.map((sp, k) => {
      if (k === spans.length - 1) return null;
      const key = `${sp.frame}@${sp.i0}`;
      if (!ends.has(key)) ends.set(key, inferStepEnd(steps[sp.frame]?.rule ?? null, samples, sp));
      return ends.get(key);
    });
    const prep = prepSpan(samples);
    if (prep) {
      spans.unshift(prep);
      endKinds.unshift(null);
    }
    if (!spans.length) return null;
    const last = spans.length - 1;
    const rules = getRules();
    const now = samples.t(n - 1);
    const run = steps[spans[last]!.frame]?.rule;
    const dpr = window.devicePixelRatio || 1;
    const bb = u.bbox;
    return layoutStepLayer({
      spans,
      steps,
      ends: endKinds,
      running: true,
      active: last,
      rules,
      now,
      aheadEnd: rules && run ? Math.min(spans[last]!.t0 + run.seconds, now + AHEAD_SEC) : undefined,
      runTarget: liveRunTarget(buffers, run?.pump),
      X: (t) => u.valToPos(t, X_SCALE, true) / dpr,
      Y: (v) => u.valToPos(v, Y_SCALE, true) / dpr,
      plot: {
        left: bb.left / dpr,
        top: bb.top / dpr,
        right: (bb.left + bb.width) / dpr,
        bottom: (bb.top + bb.height) / dpr,
      },
      shotTarget: getShotTarget(),
      measure: canvasMeasure(u.ctx),
      ...getLanes(u),
    });
  };
};

/** Each lane's geometry on this chart (CSS px), for separate lanes. */
const laneGeoms = (u: uPlot, showTemp: boolean): Partial<Record<'pressure' | 'flow' | 'temp', LaneGeom>> => {
  const dpr = window.devicePixelRatio || 1;
  const l = laneLayout(showTemp);
  const left = u.bbox.left / dpr;
  const right = (u.bbox.left + u.bbox.width) / dpr;
  const geom = (scale: string, spec: LaneGeom['spec']): LaneGeom => ({
    left, right, spec, Y: (v) => u.valToPos(v, scale, true) / dpr,
  });
  return {
    pressure: geom(Y_SCALE, l.pressure),
    flow: geom(YF_SCALE, l.flow),
    ...(l.temp ? { temp: geom(YT_SCALE, l.temp) } : {}),
  };
};

/** Step-layer lanes from the lane geometry. */
const layerLanes = (g: Partial<Record<'pressure' | 'flow' | 'temp', LaneGeom>>): Partial<Record<'pressure' | 'flow', Lane>> => {
  const out: Partial<Record<'pressure' | 'flow', Lane>> = {};
  for (const k of ['pressure', 'flow'] as const) {
    const lg = g[k];
    if (lg) out[k] = { top: lg.Y(lg.spec.max), bottom: lg.Y(lg.spec.min), Y: lg.Y };
  }
  return out;
};

/** What a chart needs to know about its lanes and temperatures. */
export interface ChartLook {
  lanes: () => Lanes;
  temperature: () => ShotTemperature;
  showTemp: () => boolean;
}

const buildOptions = (
  width: number,
  height: number,
  buffers: LiveShotBuffers,
  getProfile: () => ProfileSnapshot | null,
  smoothing: ChartSmoothing,
  getSteps: () => boolean,
  getRules: () => boolean,
  getShotTarget: () => string,
  look: ChartLook,
): uPlot.Options => {
  const separate = () => look.lanes() === 'separate';
  const stepLayer = createLiveStepLayer(buffers, getProfile, getRules, getShotTarget, (u) =>
    separate()
      ? { lanes: layerLanes(laneGeoms(u, look.showTemp())), tempY: look.showTemp() ? (c) => u.valToPos(c, YT_SCALE, true) / (window.devicePixelRatio || 1) : null }
      : { tempY: (c) => u.valToPos(c, YT_SCALE, true) / (window.devicePixelRatio || 1) },
  );
  const ranges = () => scaleRanges(look.lanes(), look.showTemp());
  // The axis labels for the ticks the last `splits` call returned.
  let tickLabels = new Map<number, string>();
  // Laid out once per draw (in drawAxes, under the traces), painted over them in `draw`.
  let layer: StepLayer | null = null;
  // For 'spline' we replace the path builder on each solid series. uPlot
  // ships a built-in cubic-spline path that draws a smooth curve through
  // every sample. Targets stay linear regardless — they're piecewise-
  // defined in the profile, and splining them would lie about the profile.
  const solidPaths =
    smoothing === 'spline' && uPlot.paths?.spline
      ? uPlot.paths.spline()
      : undefined;

  // 'rounded' (and 'spline' as a side benefit) sets the canvas line cap +
  // join to round, so trace corners render as small arcs rather than
  // mitered points. Applied via `drawClear` so it persists across each
  // frame — canvas state isn't reset by `clearRect`. Default canvas
  // values are butt/miter, which is what 'linear' falls back to.
  const useRoundJoins = smoothing !== 'linear';

  const solid = (stroke: string, scale: string): uPlot.Series => ({
    stroke,
    width: 2,
    points: { show: false },
    scale,
    ...(solidPaths ? { paths: solidPaths } : {}),
  });
  const dashed = (stroke: string, scale: string): uPlot.Series => ({
    stroke,
    width: 1,
    dash: [5, 4],
    points: { show: false },
    scale,
  });

  return {
    width,
    height,
    legend: { show: false },
    cursor: { drag: { x: false, y: false }, show: false },
    // pxAlign:0 lets stroke coords land on sub-pixel positions so Canvas 2D
    // anti-aliasing actually engages on gentle slopes. The default (pxAlign
    // = 1) floors coords to integer pixels — good for crisp axis lines, but
    // it stair-steps any slope subtler than ~1px per data point. Brew data
    // is mostly slopes; we trade flat-line crispness for diagonal smoothness.
    pxAlign: 0,
    // Room above the plot for the step names band, when the step layer shows.
    padding: [() => (getSteps() ? LAYER_PAD_TOP : 12), null, null, null],
    scales: {
      // From 0; with the rules on, AHEAD_SEC of room past now, so the axis
      // grows smoothly instead of re-stretching when a step starts.
      [X_SCALE]: {
        time: false,
        range: (_u, _min, max) => [
          0,
          Math.max(1, (max ?? 0) + (getSteps() && getRules() ? AHEAD_SEC : 0)),
        ],
      },
      [Y_SCALE]: { range: () => ranges().y },
      [YF_SCALE]: { range: () => ranges().yf },
      [YT_SCALE]: { range: () => ranges().yt },
    },
    axes: [
      {
        scale: X_SCALE,
        stroke: '#888',
        // No vertical grid: the step dividers mark time, as in the picker.
        grid: { show: false },
        ticks: { stroke: '#444', size: 4 },
        // Tick numbers, then the step row and "shot stops at" under them.
        size: () => (getSteps() ? LAYER_AXIS_SIZE : 50),
      },
      {
        scale: Y_SCALE,
        stroke: '#888',
        grid: { stroke: '#2a2a2a', width: 1 },
        ticks: { stroke: '#444', size: 4 },
        size: 36,
        splits: () => {
          const ticks = axisTicks(look.lanes(), look.showTemp());
          tickLabels = new Map(ticks.map((tk) => [tk.at, tk.label]));
          return ticks.map((tk) => tk.at);
        },
        values: (_u, splits) => splits.map((s) => tickLabels.get(s) ?? String(s)),
      },
    ],
    hooks: {
      drawClear: useRoundJoins
        ? [
            (u) => {
              u.ctx.lineCap = 'round';
              u.ctx.lineJoin = 'round';
            },
          ]
        : undefined,
      drawAxes: [
        (u) => {
          const dpr = window.devicePixelRatio || 1;
          const lanes = separate() ? laneGeoms(u, look.showTemp()) : null;
          if (lanes) paintLanes(u.ctx, lanes, dpr);
          layer = getSteps() ? stepLayer(u) : null;
          if (layer) paintStepLayer(u.ctx, layer.under, dpr);
          // Separate lanes, coffee only: shade where the mix water fell short.
          if (lanes?.temp && look.temperature() === 'coffee') {
            const n = buffers.cursor;
            paintShortfall(
              u.ctx, u.data[0], u.data[9] as (number | null)[], u.data[10] as (number | null)[],
              (i) => i < n && buffers.substates[i] === 'preparingForShot',
              (x) => u.valToPos(x, X_SCALE, true) / dpr,
              lanes.temp.Y,
              dpr,
            );
          }
        },
      ],
      draw: [
        (u) => {
          if (layer) paintStepLayer(u.ctx, layer.over, window.devicePixelRatio || 1);
        },
      ],
    },
    series: [
      {},
      // Solid traces.
      solid(TRACE_COLOR.pressure, Y_SCALE),
      solid(TRACE_COLOR.flow, YF_SCALE),
      solid(TRACE_COLOR.weight, Y_SCALE),
      solid(TRACE_COLOR.mixTemperature, YT_SCALE),
      solid(TRACE_COLOR.weightFlow, YF_SCALE),
      // Dashed targets — always linear (no spline). Step-defined paths.
      dashed(TRACE_COLOR.pressure, Y_SCALE),
      dashed(TRACE_COLOR.flow, YF_SCALE),
      dashed(TRACE_COLOR.mixTemperature, YT_SCALE),
      // The mix pair, faded (shown with the `mix` temperature choice).
      solid(MIX_FADED, YT_SCALE),
      dashed(MIX_FADED, YT_SCALE),
    ],
  };
};

export const LiveShotChart: Component<LiveShotChartProps> = (p) => {
  let container!: HTMLDivElement;
  let chart: uPlot | undefined;
  const prefs = useUserPrefsOptional();
  const look: ChartLook = {
    lanes: () => prefs?.profileChart().lanes ?? DEFAULT_PROFILE_CHART.lanes,
    temperature: () => prefs?.shotTemperature() ?? DEFAULT_SHOT_TEMPERATURE,
    showTemp: () => (p.visibility?.() ?? DEFAULT_TRACE_VISIBILITY).temp,
  };

  onMount(() => {
    const w = container.clientWidth || 600;
    const h = container.clientHeight || 320;
    // Empty initial dataset — one X channel + ten Y series (see SERIES_SCALE).
    const empty = SERIES_SCALE.map(() => []) as unknown as uPlot.AlignedData;
    chart = new uPlot(
      buildOptions(
        w,
        h,
        p.buffers,
        () => p.profile?.() ?? null,
        p.smoothing ?? DEFAULT_CHART_SMOOTHING,
        () => p.visibility?.()?.steps ?? true,
        () => p.rules?.() ?? true,
        () => p.shotTarget?.() ?? '',
        look,
      ),
      empty,
      container,
    );

    // Reactive visibility — flips are driven by legend clicks in the
    // parent view, and the temperature choice. Fires once at mount (initial
    // sync) and again on every change. Target traces follow their primary AND
    // the master `targets` flag (see resolveSeriesVisibility).
    createEffect(() => {
      const v = p.visibility?.() ?? DEFAULT_TRACE_VISIBILITY;
      const c = chart;
      if (!c) return;
      const shown = resolveSeriesVisibility(v, look.temperature());
      for (let i = 1; i < SERIES_SCALE.length; i++) c.setSeries(i, { show: shown[i] });
    });

    // The step layer on/off and rules/simple change the plot's padding, the
    // axis height and the time range: re-fit the chart (same size re-runs the
    // layout) and recompute the scales. Skipped on the first run.
    let first = true;
    // Lanes, the temperature (its lane) and its choice re-fit the scales too.
    createEffect(() => {
      p.visibility?.()?.steps;
      p.rules?.();
      look.lanes();
      look.showTemp();
      look.temperature();
      if (first) { first = false; return; }
      const c = chart;
      if (!c) return;
      c.setSize({ width: c.width, height: c.height });
      c.setData(c.data);
    });

    const ro = new ResizeObserver(([entry]) => {
      if (!entry) return;
      chart?.setSize({
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      });
    });
    ro.observe(container);

    onCleanup(() => {
      ro.disconnect();
      chart?.destroy();
    });
  });

  // Hot path. Tracking frameCount alone means Solid wakes us up exactly
  // once per appended frame; everything else runs as untracked reads.
  createEffect(() => {
    const n = p.frameCount();
    if (!chart || n === 0) return;
    const b = p.buffers;
    const temp = temperatureSeries(
      n,
      sliceTemp(b.groupTemperature),
      sliceTemp(b.targetGroupTemperature),
      sliceTemp(b.mixTemperature),
      sliceTemp(b.targetMixTemperature),
    );
    chart.setData([
      sliceXSeconds(b.tMs, n),
      sliceArray(b.pressure, n, transform.pressure),
      sliceArray(b.flow, n, transform.flow),
      sliceArray(b.weight, n, transform.weight),
      temp.coffee,
      sliceArray(b.weightFlow, n, transform.weightFlow),
      sliceTarget(b.targetPressure, b.targetFlow, n, transform.pressure),
      sliceTarget(b.targetFlow, b.targetPressure, n, transform.flow),
      temp.coffeeTarget,
      temp.mix,
      temp.mixTarget,
    ] as uPlot.AlignedData);
  });

  return (
    <div class="shot-chart-wrap">
      <div ref={container} class="live-shot-chart" data-testid="live-shot-chart" />
      <Show when={p.onRulesChange && (p.visibility?.()?.steps ?? true)}>
        <RulesToggle
          rules={p.rules?.() ?? true}
          onChange={(v) => p.onRulesChange?.(v)}
          testId="live-shot-chart-rules-toggle"
        />
      </Show>
    </div>
  );
};
